/**
 * The PostScript language itself: stacks, dictionaries, control flow. Drawing
 * operators are added by `graphics.ts`; nothing here knows about pictures.
 */
import { ENTRY, limitsFor, MOST_OPERANDS, OBJECT, Room, SLOT, TooMuchWork, type Limits } from './limits.js';
import { Arr, Dict, File, isProc, Mark, Name, Operator, PsError, Str, type Key, type OperatorFn, type PsValue } from './objects.js';
import { scan } from './scanner.js';

const EXIT = Symbol('exit');
const STOP = Symbol('stop');
const QUIT = Symbol('quit');
/** A program that calls itself too deep uses up the browser's own stack, for which each browser has its own words. */
const isTooDeep = (error: unknown): boolean => error instanceof RangeError || (error instanceof Error && error.name === 'InternalError');

export class Interpreter {
  readonly stack: PsValue[] = [];
  readonly systemdict = new Dict(true);
  readonly userdict = new Dict();
  readonly globaldict = new Dict(true);
  readonly dicts: Dict[] = [this.systemdict, this.globaldict, this.userdict];
  /** Whether new dictionaries are global. */
  global = false;
  /** For each open `save`, what every changed entry held when it was made. */
  private readonly saves: Map<Dict, Map<Key, PsValue | undefined>>[] = [];
  /** What the running operator has taken off the stack so far. */
  private readonly taken: PsValue[] = [];
  private readonly files: File[] = [];
  private steps = 0;
  private readonly deadline: number;
  /** When the program last got somewhere: the step, how far it had read in its file and what it could still make. */
  private moved = { step: 0, read: 0, free: 0 };
  /** What the program may still make. */
  readonly room: Room;

  constructor(private readonly limits: Limits = limitsFor(0)) {
    this.deadline = Date.now() + limits.ms;
    this.room = new Room(limits.bytes);
    this.systemdict.map.set('systemdict', this.systemdict).set('userdict', this.userdict).set('globaldict', this.globaldict);
  }

  define(name: string, run: OperatorFn): void {
    this.systemdict.map.set(name, new Operator(name, run));
  }

  /** Change a dictionary entry (or remove it) in a way `restore` can undo. */
  put(dict: Dict, key: Key, value: PsValue | undefined): void {
    const changes = this.saves.at(-1);
    if (changes && !dict.global) {
      let before = changes.get(dict);
      if (!before) changes.set(dict, (before = new Map()));
      if (!before.has(key)) before.set(key, dict.map.get(key));
    }
    if (value === undefined) dict.map.delete(key);
    else {
      if (!dict.map.has(key)) this.room.take(ENTRY);
      dict.map.set(key, value);
    }
  }
  /** Returns the level to give back to `restore`. */
  save(): number {
    return this.saves.push(new Map());
  }
  restore(level: number): void {
    while (this.saves.length >= Math.max(1, level)) {
      for (const [dict, before] of this.saves.pop()!) {
        for (const [key, value] of before) {
          if (value === undefined) dict.map.delete(key);
          else dict.map.set(key, value);
        }
      }
    }
  }

  // Operand helpers

  push(...values: PsValue[]): void {
    for (const v of values) this.stack.push(v);
  }
  pop(): PsValue {
    if (!this.stack.length) throw new PsError('stackunderflow');
    const v = this.stack.pop()!;
    this.taken.push(v);
    return v;
  }
  number(): number {
    const v = this.pop();
    if (typeof v !== 'number') throw new PsError('typecheck');
    return v;
  }
  /** The top n numbers, in the order they were written. */
  numbers(n: number): number[] {
    const out = new Array<number>(n);
    for (let i = n - 1; i >= 0; i--) out[i] = this.number();
    return out;
  }
  bool(): boolean {
    const v = this.pop();
    if (typeof v !== 'boolean') throw new PsError('typecheck');
    return v;
  }
  as<T extends PsValue>(type: abstract new (...args: never[]) => T): T {
    const v = this.pop();
    if (!(v instanceof type)) throw new PsError('typecheck');
    return v;
  }
  proc(): Arr {
    const v = this.pop();
    if (!isProc(v)) throw new PsError('typecheck');
    return v;
  }
  key(): Key {
    const v = this.pop();
    return v instanceof Name ? v.text : v instanceof Str ? v.toString() : (v as Key);
  }
  lookUp(key: Key): PsValue {
    for (let i = this.dicts.length - 1; i >= 0; i--) {
      const v = this.dicts[i]!.map.get(key);
      if (v !== undefined) return v;
    }
    throw new PsError('undefined', String(key));
  }
  /** Set while a program hands over samples that nobody wants: a filter it reads from is then passed over, and `true` once one was. */
  skimming?: boolean;
  get currentFile(): File {
    return this.files.at(-1) ?? new File(new Uint8Array(0));
  }

  // Execution

  run(program: Uint8Array): void {
    try {
      this.runFile(new File(program));
    } catch (error) {
      if (isTooDeep(error)) throw new PsError('execstackoverflow');
      if (error !== QUIT && error !== STOP && error !== EXIT) throw error;
    }
  }

  runFile(file: File): void {
    this.files.push(file);
    try {
      const find = (name: string) => this.lookUp(name);
      for (let v = scan(file, find); v !== undefined; v = scan(file, find)) this.token(v);
    } finally {
      this.files.pop();
    }
  }

  /** A token met in a program: names run, procedures wait on the stack. */
  private token(v: PsValue): void {
    if (v instanceof Name && v.exec) {
      this.tick();
      this.exec(this.lookUp(v.text));
    } else if (v instanceof Operator) {
      this.tick();
      this.operate(v);
    } else this.stack.push(v);
  }

  private operate(op: Operator): void {
    this.taken.length = 0;
    op.run();
  }

  /** Runs any value the way `exec` does. */
  exec(v: PsValue): void {
    while (isProc(v) && v.items.length) {
      const { items } = v;
      const last = items.length - 1;
      for (let i = 0; i < last; i++) this.token(items[i]!);
      const next = items[last]!;
      if (!(next instanceof Name && next.exec)) return this.token(next);
      // The last name of a procedure takes its place, so one that ends by calling itself can go on without end.
      this.tick();
      v = this.lookUp(next.text);
    }
    if (isProc(v)) return;
    if (v instanceof Operator) this.operate(v);
    else if (v instanceof Name && v.exec) this.exec(this.lookUp(v.text));
    else if (v instanceof File && v.exec) this.runFile(v);
    else if (v instanceof Str && v.exec) this.runFile(new File(v.bytes));
    else this.stack.push(v);
  }

  private tick(): void {
    // Whatever fails next, the operands of the operator before it are not its own.
    this.taken.length = 0;
    if (this.stack.length > MOST_OPERANDS) {
      // As the language has it: the whole stack becomes one array, so a program that catches the error can go on.
      this.room.take(OBJECT + SLOT * this.stack.length);
      this.stack.push(new Arr(this.stack.splice(0)));
      throw new PsError('stackoverflow');
    }
    if (++this.steps % 65536) return;
    if (this.steps > this.limits.steps || Date.now() > this.deadline) throw new TooMuchWork('The file takes too long to draw', 'too-slow');
    const read = this.files[0]?.pos ?? 0;
    const free = this.room.free;
    if (read !== this.moved.read || free !== this.moved.free) this.moved = { step: this.steps, read, free };
    else if (this.steps - this.moved.step >= this.limits.idle) throw new TooMuchWork('The program in this file never ends', 'too-slow');
  }

  /** Runs `body` until it returns false or the program says `exit`. */
  loop(body: () => boolean | void): void {
    try {
      for (;;) {
        this.tick();
        if (body() === false) return;
      }
    } catch (error) {
      if (error !== EXIT) throw error;
    }
  }

  /** Runs a value; true when it stopped with an error. */
  stopped(v: PsValue): boolean {
    const files = this.files.length;
    try {
      this.exec(v);
      return false;
    } catch (error) {
      if (error !== STOP && !(error instanceof PsError) && !isTooDeep(error)) throw error;
      this.files.length = files;
      // An operator that fails gives its operands back.
      if (error instanceof PsError) this.stack.push(...this.taken.reverse());
      this.taken.length = 0;
      const record = this.systemdict.map.get('$error');
      if (record instanceof Dict && error !== STOP) {
        record.map.set('newerror', true).set('errorname', new Name(error instanceof PsError ? error.code : 'execstackoverflow', false));
      }
      return true;
    }
  }
  exit(): never {
    throw EXIT;
  }
  stop(): never {
    throw STOP;
  }
  quit(): never {
    throw QUIT;
  }

  countToMark(): number {
    for (let i = this.stack.length - 1, n = 0; i >= 0; i--, n++) if (this.stack[i] instanceof Mark) return n;
    throw new PsError('unmatchedmark');
  }

  /** Swaps operator names in a procedure for the operators themselves. */
  bind(proc: Arr): Arr {
    proc.items.forEach((v, i) => {
      if (v instanceof Name && v.exec) {
        let found: PsValue | undefined;
        for (let d = this.dicts.length - 1; d >= 0 && found === undefined; d--) found = this.dicts[d]!.map.get(v.text);
        if (found instanceof Operator) proc.items[i] = found;
      } else if (isProc(v)) this.bind(v);
    });
    return proc;
  }
}
