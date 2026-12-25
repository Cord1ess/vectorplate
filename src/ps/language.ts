/** Operators for numbers, stacks, collections, control flow and files. */
import { fromLatin, toLatin } from '../bytes.js';
import { cidInit, identityMap } from './cmap.js';
import { decodeWith } from './decode.js';
import { hexDigit, Output, unpredict } from './filters.js';
import type { Interpreter } from './interpreter.js';
import { ENTRY, MOST_DICTIONARIES, OBJECT, SLOT } from './limits.js';
import { Arr, Dict, File, Held, isProc, keyOf, Mark, Name, Operator, PsError, Str, type PsValue } from './objects.js';
import { scan } from './scanner.js';

export const equal = (a: PsValue, b: PsValue): boolean => {
  if ((a instanceof Name || a instanceof Str) && (b instanceof Name || b instanceof Str)) return keyOf(a) === keyOf(b);
  if (a instanceof Mark) return b instanceof Mark;
  return a === b;
};

function typeName(v: PsValue): string {
  if (typeof v === 'number') return Number.isInteger(v) ? 'integertype' : 'realtype';
  if (typeof v === 'boolean') return 'booleantype';
  if (v === null) return 'nulltype';
  if (v instanceof Name) return 'nametype';
  if (v instanceof Str) return 'stringtype';
  if (v instanceof Arr) return 'arraytype';
  if (v instanceof Held) return v.type;
  if (v instanceof Dict) return 'dicttype';
  if (v instanceof File) return 'filetype';
  return v instanceof Mark ? 'marktype' : 'operatortype';
}

function textOf(v: PsValue): string {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(7)));
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Name || v instanceof Str) return String(keyOf(v));
  return v instanceof Operator ? v.name : '--nostringval--';
}

/** The characters that end the data of a filter whose data is text: `~>` and `>`. */
const END_OF_TEXT: Record<string, readonly number[] | undefined> = { ASCII85Decode: [126, 62], ASCIIHexDecode: [62] };
function marked(data: Uint8Array, from: number, to: number, mark: readonly number[]): boolean {
  for (let i = from; i + mark.length <= to; i++) if (mark.every((c, n) => data[i + n] === c)) return true;
  return false;
}

export function addLanguage(ps: Interpreter): void {
  const on = (name: string, run: () => void) => ps.define(name, run);
  const sys = ps.systemdict.map;
  const { stack } = ps;

  // Stack
  on('pop', () => void ps.pop());
  on('exch', () => {
    const [b, a] = [ps.pop(), ps.pop()];
    ps.push(b, a);
  });
  on('dup', () => {
    const v = ps.pop();
    ps.push(v, v);
  });
  on('copy', () => {
    const v = ps.pop();
    if (typeof v === 'number') {
      if (v < 0 || v > stack.length) throw new PsError('rangecheck');
      if (v) ps.push(...stack.slice(-v));
      return;
    }
    const from = ps.pop();
    if (v instanceof Arr && from instanceof Arr) {
      from.items.forEach((x, i) => v.set(i, x));
      ps.push(v.part(0, from.items.length));
    } else if (v instanceof Str && from instanceof Str) {
      v.bytes.set(from.bytes);
      ps.push(new Str(v.bytes.subarray(0, from.bytes.length)));
    } else if (v instanceof Dict && from instanceof Dict) {
      for (const [k, x] of from.map) ps.put(v, k, x);
      ps.push(v);
    } else throw new PsError('typecheck');
  });
  on('index', () => {
    const v = stack.at(-1 - ps.number());
    if (v === undefined) throw new PsError('rangecheck');
    ps.push(v);
  });
  on('roll', () => {
    const [n, j] = ps.numbers(2) as [number, number];
    if (n < 0 || n > stack.length) throw new PsError('rangecheck');
    if (n === 0) return;
    const part = stack.splice(stack.length - n, n);
    const shift = ((j % n) + n) % n;
    ps.push(...part.slice(n - shift), ...part.slice(0, n - shift));
  });
  on('clear', () => void (stack.length = 0));
  on('count', () => ps.push(stack.length));
  on('mark', () => ps.push(new Mark()));
  on('[', () => ps.push(new Mark()));
  on('<<', () => ps.push(new Mark()));
  on('cleartomark', () => void stack.splice(stack.length - ps.countToMark() - 1));
  on('counttomark', () => ps.push(ps.countToMark()));
  on(']', () => {
    const items = stack.splice(stack.length - ps.countToMark());
    ps.pop();
    ps.room.take(OBJECT + SLOT * items.length);
    ps.push(new Arr(items));
  });
  on('>>', () => {
    const items = stack.splice(stack.length - ps.countToMark());
    ps.pop();
    ps.room.take(OBJECT + (ENTRY * items.length) / 2);
    const d = new Dict(ps.global);
    for (let i = 0; i + 1 < items.length; i += 2) d.map.set(keyOf(items[i]!), items[i + 1]!);
    ps.push(d);
  });

  // Numbers
  const one = (name: string, f: (a: number) => number) => on(name, () => ps.push(f(ps.number())));
  const two = (name: string, f: (a: number, b: number) => number) =>
    on(name, () => {
      const [a, b] = ps.numbers(2) as [number, number];
      const v = f(a, b);
      if (!Number.isFinite(v)) throw new PsError('undefinedresult');
      ps.push(v);
    });
  const rad = Math.PI / 180;
  two('add', (a, b) => a + b);
  two('sub', (a, b) => a - b);
  two('mul', (a, b) => a * b);
  two('div', (a, b) => a / b);
  two('idiv', (a, b) => Math.trunc(a / b));
  two('mod', (a, b) => a % b);
  two('exp', (a, b) => a ** b);
  two('atan', (a, b) => (Math.atan2(a, b) / rad + 360) % 360);
  two('bitshift', (a, b) => (b >= 0 ? a << b : a >>> -b));
  one('neg', (a) => -a || 0);
  one('abs', Math.abs);
  one('ceiling', Math.ceil);
  one('floor', Math.floor);
  one('round', (a) => Math.floor(a + 0.5));
  one('truncate', Math.trunc);
  one('sqrt', Math.sqrt);
  one('ln', Math.log);
  one('log', Math.log10);
  // Whole angles come out exact, as programs that test for 0 expect.
  one('sin', (a) => (a % 180 === 0 ? 0 : Math.sin(a * rad)));
  one('cos', (a) => ((a - 90) % 180 === 0 ? 0 : Math.cos(a * rad)));
  let seed = 1;
  on('rand', () => ps.push((seed = (seed * 16807) % 2147483647)));
  on('srand', () => void (seed = Math.max(1, Math.abs(ps.number()) % 2147483647)));
  on('rrand', () => ps.push(seed));

  // Comparison and logic
  on('eq', () => ps.push(equal(ps.pop(), ps.pop())));
  on('ne', () => ps.push(!equal(ps.pop(), ps.pop())));
  const compare = (name: string, f: (a: number | string, b: number | string) => boolean) =>
    on(name, () => {
      const [b, a] = [ps.pop(), ps.pop()];
      if (typeof a === 'number' && typeof b === 'number') ps.push(f(a, b));
      else if (a instanceof Str && b instanceof Str) ps.push(f(a.toString(), b.toString()));
      else throw new PsError('typecheck');
    });
  compare('gt', (a, b) => a > b);
  compare('ge', (a, b) => a >= b);
  compare('lt', (a, b) => a < b);
  compare('le', (a, b) => a <= b);
  const logic = (name: string, bits: (a: number, b: number) => number, truth: (a: boolean, b: boolean) => boolean) =>
    on(name, () => {
      const [b, a] = [ps.pop(), ps.pop()];
      if (typeof a === 'boolean' && typeof b === 'boolean') ps.push(truth(a, b));
      else if (typeof a === 'number' && typeof b === 'number') ps.push(bits(a, b));
      else throw new PsError('typecheck');
    });
  logic(
    'and',
    (a, b) => a & b,
    (a, b) => a && b,
  );
  logic(
    'or',
    (a, b) => a | b,
    (a, b) => a || b,
  );
  logic(
    'xor',
    (a, b) => a ^ b,
    (a, b) => a !== b,
  );
  on('not', () => {
    const v = ps.pop();
    ps.push(typeof v === 'number' ? ~v : !v);
  });
  sys.set('true', true).set('false', false).set('null', null);

  // Collections
  const span = (v: PsValue): PsValue[] | Uint8Array => {
    if (v instanceof Arr) return v.items;
    if (v instanceof Str) return v.bytes;
    throw new PsError('typecheck');
  };
  /** A length a program asks for, once there is room for that many of `each`. */
  const roomFor = (each: number): number => {
    const n = ps.number();
    if (!Number.isInteger(n)) throw new PsError('typecheck');
    if (n < 0) throw new PsError('rangecheck');
    ps.room.take(OBJECT + each * n);
    return n;
  };
  on('array', () => ps.push(new Arr(new Array<PsValue>(roomFor(SLOT)).fill(null))));
  on('packedarray', () => {
    const n = roomFor(SLOT);
    if (n > stack.length) throw new PsError('stackunderflow');
    ps.push(new Arr(stack.splice(stack.length - n)));
  });
  on('string', () => ps.push(new Str(new Uint8Array(roomFor(1)))));
  on('dict', () => {
    ps.number();
    ps.room.take(OBJECT);
    ps.push(new Dict(ps.global));
  });
  on('length', () => {
    const v = ps.pop();
    if (v instanceof Dict) ps.push(v.map.size);
    else if (v instanceof Name) ps.push(v.text.length);
    else ps.push(span(v).length);
  });
  on('maxlength', () => ps.push(ps.as(Dict).map.size + 64));
  on('get', () => {
    const k = ps.pop();
    const from = ps.pop();
    const v = from instanceof Dict ? from.map.get(keyOf(k)) : span(from)[k as number];
    if (v === undefined) throw new PsError(from instanceof Dict ? 'undefined' : 'rangecheck', textOf(k));
    ps.push(v);
  });
  on('put', () => {
    const [v, k, to] = [ps.pop(), ps.pop(), ps.pop()];
    if (to instanceof Dict) ps.put(to, keyOf(k), v);
    else if (typeof k !== 'number' || k < 0 || k >= span(to).length) throw new PsError('rangecheck');
    else if (to instanceof Arr) to.set(k, v);
    else span(to)[k] = v as never;
  });
  on('getinterval', () => {
    const [at, n] = ps.numbers(2) as [number, number];
    const from = ps.pop();
    if (at < 0 || n < 0 || at + n > span(from).length) throw new PsError('rangecheck');
    if (from instanceof Str) ps.push(new Str(from.bytes.subarray(at, at + n)));
    else {
      ps.room.take(OBJECT + SLOT * n);
      ps.push((from as Arr).part(at, n));
    }
  });
  on('putinterval', () => {
    const from = ps.pop();
    const at = ps.number();
    const to = ps.pop();
    if (at < 0 || at + span(from).length > span(to).length) throw new PsError('rangecheck');
    if (to instanceof Str && from instanceof Str) to.bytes.set(from.bytes, at);
    else (from as Arr).items.forEach((v, i) => (to as Arr).set(at + i, v));
  });
  on('aload', () => {
    const a = ps.as(Arr);
    ps.push(...a.items, a);
  });
  on('astore', () => {
    const a = ps.as(Arr);
    const items = stack.splice(stack.length - a.items.length);
    items.forEach((v, i) => a.set(i, v));
    ps.push(a);
  });
  on('forall', () => {
    const body = ps.proc();
    const over = ps.pop();
    const each: PsValue[][] =
      over instanceof Dict
        ? [...over.map].map(([k, v]) => [typeof k === 'string' ? new Name(k, false) : (k as PsValue), v])
        : Array.from(span(over) as PsValue[], (v) => [v]);
    let i = 0;
    ps.loop(() => {
      if (i >= each.length) return false;
      ps.push(...each[i++]!);
      ps.exec(body);
      return true;
    });
  });
  on('search', () => search(false));
  on('anchorsearch', () => search(true));
  function search(anchored: boolean): void {
    const seek = ps.as(Str);
    const all = ps.as(Str);
    const at = all.toString().indexOf(seek.toString());
    if (at < 0 || (anchored && at > 0)) {
      ps.push(all, false);
      return;
    }
    const [a, b] = [at, at + seek.bytes.length];
    ps.push(new Str(all.bytes.subarray(b)), new Str(all.bytes.subarray(a, b)));
    if (!anchored) ps.push(new Str(all.bytes.subarray(0, a)));
    ps.push(true);
  }

  // Dictionaries
  on('begin', () => {
    if (ps.dicts.length >= MOST_DICTIONARIES) throw new PsError('dictstackoverflow');
    ps.dicts.push(ps.as(Dict));
  });
  on('end', () => {
    if (ps.dicts.length <= 3) throw new PsError('dictstackunderflow');
    ps.dicts.pop();
  });
  on('def', () => {
    const [v, k] = [ps.pop(), ps.pop()];
    ps.put(ps.dicts.at(-1)!, keyOf(k), v);
  });
  on('undef', () => {
    const k = ps.key();
    ps.put(ps.as(Dict), k, undefined);
  });
  on('load', () => ps.push(ps.lookUp(ps.key())));
  on('store', () => {
    const [v, k] = [ps.pop(), ps.key()];
    const home = [...ps.dicts].reverse().find((d) => d.map.has(k)) ?? ps.dicts.at(-1)!;
    ps.put(home, k, v);
  });
  on('known', () => {
    const k = ps.key();
    const d = ps.pop();
    ps.push(d instanceof Dict && d.map.has(k));
  });
  on('where', () => {
    const k = ps.key();
    const home = [...ps.dicts].reverse().find((d) => d.map.has(k));
    if (home) ps.push(home, true);
    else ps.push(false);
  });
  on('currentdict', () => ps.push(ps.dicts.at(-1)!));
  on('countdictstack', () => ps.push(ps.dicts.length));
  on('cleardictstack', () => void (ps.dicts.length = 3));
  on('dictstack', () => {
    const a = ps.as(Arr);
    ps.dicts.forEach((d, i) => a.set(i, d));
    ps.push(a.part(0, ps.dicts.length));
  });
  for (const name of ['$error', 'errordict', 'statusdict', 'FontDirectory', 'GlobalFontDirectory', 'SharedFontDirectory']) sys.set(name, new Dict());
  (sys.get('errordict') as Dict).map.set('handleerror', new Operator('handleerror', () => undefined));
  (sys.get('$error') as Dict).map.set('newerror', false).set('errorname', null);

  // Control
  on('exec', () => ps.exec(ps.pop()));
  on('if', () => {
    const [body, test] = [ps.proc(), ps.bool()];
    if (test) ps.exec(body);
  });
  on('ifelse', () => {
    const [no, yes, test] = [ps.proc(), ps.proc(), ps.bool()];
    ps.exec(test ? yes : no);
  });
  on('for', () => {
    const body = ps.proc();
    const [from, by, to] = ps.numbers(3) as [number, number, number];
    let i = from;
    ps.loop(() => {
      if (by >= 0 ? i > to : i < to) return false;
      ps.push(i);
      i += by;
      ps.exec(body);
      return true;
    });
  });
  on('repeat', () => {
    const body = ps.proc();
    let n = ps.number();
    ps.loop(() => {
      if (n-- <= 0) return false;
      ps.exec(body);
      return true;
    });
  });
  on('loop', () => {
    const body = ps.proc();
    ps.loop(() => ps.exec(body));
  });
  on('exit', () => ps.exit());
  on('stop', () => ps.stop());
  on('stopped', () => ps.push(ps.stopped(ps.pop())));
  on('quit', () => ps.quit());
  on('countexecstack', () => ps.push(1));
  on('execstack', () => undefined);

  // Types
  on('type', () => ps.push(new Name(typeName(ps.pop()), true)));
  on('cvx', () => setExec(true));
  on('cvlit', () => setExec(false));
  function setExec(exec: boolean): void {
    const v = ps.pop();
    if (v instanceof Name) ps.push(new Name(v.text, exec));
    else if (v instanceof Arr) ps.push(v.as(exec));
    else if (v instanceof Str) {
      const twin = new Str(v.bytes);
      twin.exec = exec;
      ps.push(twin);
    } else {
      if (v instanceof File) v.exec = exec;
      ps.push(v);
    }
  }
  on('xcheck', () => {
    const v = ps.pop();
    ps.push(v instanceof Operator || ((v instanceof Name || v instanceof Arr || v instanceof Str || v instanceof File) && v.exec));
  });
  on('gcheck', () => {
    const v = ps.pop();
    ps.push(!(v instanceof Dict) || v.global);
  });
  for (const name of ['rcheck', 'wcheck', 'scheck'])
    on(name, () => {
      ps.pop();
      ps.push(true);
    });
  for (const name of ['readonly', 'executeonly', 'noaccess']) on(name, () => undefined);
  const toNumber = () => {
    const v = ps.pop();
    const n = v instanceof Str ? Number(v.toString().trim()) : v;
    if (typeof n !== 'number' || Number.isNaN(n)) throw new PsError('typecheck');
    return n;
  };
  on('cvi', () => ps.push(Math.trunc(toNumber())));
  on('cvr', () => ps.push(toNumber()));
  on('cvn', () => {
    const s = ps.as(Str);
    ps.push(new Name(s.toString(), s.exec));
  });
  const write = (into: Str, text: string) => {
    if (text.length > into.bytes.length) throw new PsError('rangecheck');
    into.bytes.set(fromLatin(text));
    ps.push(new Str(into.bytes.subarray(0, text.length)));
  };
  on('cvs', () => {
    const into = ps.as(Str);
    write(into, textOf(ps.pop()));
  });
  on('cvrs', () => {
    const into = ps.as(Str);
    const [v, radix] = ps.numbers(2) as [number, number];
    write(into, radix === 10 ? textOf(v) : (Math.trunc(v) >>> 0).toString(radix).toUpperCase());
  });
  on('bind', () => {
    const v = ps.pop();
    ps.push(isProc(v) ? ps.bind(v) : v);
  });

  // Files
  const readInto = (f: File, into: Uint8Array): number => {
    const part = f.bytes.subarray(f.pos, f.pos + into.length);
    into.set(part);
    f.pos += part.length;
    return part.length;
  };
  on('currentfile', () => ps.push(ps.currentFile));
  on('closefile', () => {
    const f = ps.as(File);
    f.pos = f.bytes.length;
  });
  on('flushfile', () => {
    const f = ps.as(File);
    f.pos = f.bytes.length;
  });
  on('status', () => {
    const v = ps.pop();
    ps.push(v instanceof File);
  });
  on('bytesavailable', () => {
    const f = ps.as(File);
    ps.push(f.bytes.length - f.pos);
  });
  on('read', () => {
    const f = ps.as(File);
    if (f.pos < f.bytes.length) ps.push(f.bytes[f.pos++]!, true);
    else ps.push(false);
  });
  on('readstring', () => {
    const s = ps.as(Str);
    const f = ps.as(File);
    const n = readInto(f, s.bytes);
    ps.push(new Str(s.bytes.subarray(0, n)), n === s.bytes.length);
  });
  on('readhexstring', () => {
    const s = ps.as(Str);
    const f = ps.as(File);
    const b = f.bytes;
    let n = 0;
    let high = -1;
    while (n < s.bytes.length && f.pos < b.length) {
      const d = hexDigit(b[f.pos++]!);
      if (d < 0) continue;
      if (high < 0) high = d;
      else {
        s.bytes[n++] = high * 16 + d;
        high = -1;
      }
    }
    ps.push(new Str(s.bytes.subarray(0, n)), n === s.bytes.length);
  });
  on('readline', () => {
    const s = ps.as(Str);
    const f = ps.as(File);
    const b = f.bytes;
    const from = f.pos;
    let i = from;
    while (i < b.length && b[i] !== 10 && b[i] !== 13) i++;
    const line = b.subarray(from, Math.min(i, from + s.bytes.length));
    s.bytes.set(line);
    const found = i < b.length;
    f.pos = i + (b[i] === 13 && b[i + 1] === 10 ? 2 : 1);
    ps.push(new Str(s.bytes.subarray(0, line.length)), found);
  });
  on('token', () => {
    const v = ps.pop();
    const f = v instanceof Str ? new File(v.bytes) : v;
    if (!(f instanceof File)) throw new PsError('typecheck');
    const t = scan(f, (name) => ps.lookUp(name));
    if (t === undefined) {
      ps.push(false);
      return;
    }
    if (v instanceof Str) ps.push(new Str(v.bytes.subarray(f.pos)));
    ps.push(t, true);
  });
  on('filter', () => {
    const name = String(ps.key());
    let options = ps.pop();
    // The parameter dictionary is optional, and SubFileDecode brings two values of its own.
    let source: PsValue;
    if (name === 'SubFileDecode') {
      if (options instanceof Dict) {
        source = ps.pop();
        ps.push(subFile(asFile(source), Number(options.get('EODCount') ?? 0), options.get('EODString') ?? new Str(new Uint8Array(0))));
      } else {
        const count = ps.number();
        source = ps.pop();
        if (source instanceof Dict) source = ps.pop();
        ps.push(subFile(asFile(source), count, options));
      }
      return;
    }
    if (options instanceof Dict) source = ps.pop();
    else {
      source = options;
      options = null;
    }
    const from = asFile(source, END_OF_TEXT[name]);
    const option = (key: string, otherwise: number) => (options instanceof Dict ? Number(options.get(key) ?? otherwise) : otherwise);
    const early = option('EarlyChange', 1);
    const transform = option('ColorTransform', -1);
    const predictor = { kind: option('Predictor', 1), colors: option('Colors', 1), bits: option('BitsPerComponent', 8), columns: option('Columns', 1) };
    const predicted = predictor.kind > 1 && (name === 'FlateDecode' || name === 'LZWDecode');
    ps.push(
      new File(() => {
        const decoded = decodeWith(name, from.bytes, from.pos, { early, ...(transform >= 0 && { transform }), most: ps.room.free });
        if (!decoded) throw new PsError('undefined');
        ps.room.take(decoded.data.length * (predicted ? 2 : 1));
        from.pos = decoded.end;
        return predicted ? unpredict(decoded.data, predictor) : decoded.data;
      }),
    );
  });
  /** A source of data as a file. A procedure is asked for more until it has none, or until the mark that ends the data has come. */
  function asFile(v: PsValue, end?: readonly number[]): File {
    if (v instanceof File) return v;
    if (v instanceof Str) return new File(v.bytes);
    if (!isProc(v)) throw new PsError('typecheck');
    return new File(() => {
      const out = new Output(ps.room.free);
      for (;;) {
        ps.exec(v);
        const s = ps.as(Str);
        if (!s.bytes.length) break;
        const data = out.roomFor(s.bytes.length);
        data.set(s.bytes, out.length);
        // The mark may lie across two pieces.
        const from = Math.max(0, out.length - (end?.length ?? 1) + 1);
        out.length += s.bytes.length;
        if (end && marked(data, from, out.length, end)) break;
      }
      ps.room.take(out.length);
      return out.done();
    });
  }
  function subFile(from: File, count: number, marker: PsValue): File {
    const eod = marker instanceof Str ? marker.toString() : '';
    return new File(() => {
      const start = from.pos;
      if (!eod) {
        from.pos = count > 0 ? Math.min(from.bytes.length, start + count) : from.bytes.length;
        return from.bytes.subarray(start, from.pos);
      }
      const text = toLatin(from.bytes.subarray(start));
      let at = -eod.length;
      let end = -1;
      for (let i = 0; i <= count; i++) {
        at = text.indexOf(eod, at + eod.length);
        if (at < 0) break;
        // Count 0 stops before the marker; otherwise the counted markers are data.
        end = count === 0 || i < count ? at : end;
        if (i === count - 1) break;
      }
      const stop = at < 0 ? text.length : count > 0 ? end + eod.length : end;
      from.pos = Math.min(from.bytes.length, start + stop + (count === 0 && at >= 0 ? eod.length : 0));
      return from.bytes.subarray(start, start + stop);
    });
  }
  // Nothing outside the file itself can be opened, written or deleted.
  const refuse = (name: string) =>
    on(name, () => {
      throw new PsError('invalidfileaccess');
    });
  for (const name of ['file', 'run', 'deletefile', 'renamefile', 'filenameforall']) refuse(name);
  for (const name of ['write', 'writestring', 'writehexstring', 'setfileposition'])
    on(name, () => {
      ps.pop();
      ps.pop();
    });
  on('fileposition', () => ps.push(ps.as(File).pos));
  on('echo', () => void ps.pop());
  on('eexec', () => {
    const v = ps.pop();
    const f = v instanceof Str ? new File(v.bytes) : v;
    if (!(f instanceof File)) throw new PsError('typecheck');
    ps.dicts.push(ps.systemdict);
    try {
      ps.runFile(new File(eexec(f)));
    } finally {
      if (ps.dicts.at(-1) === ps.systemdict && ps.dicts.length > 3) ps.dicts.pop();
    }
  });
  for (const name of ['print', '=', '==', 'flushpage', 'resetfile']) on(name, () => void ps.pop());
  for (const name of ['flush', 'pstack', 'handleerror', 'prompt']) on(name, () => undefined);
  on('stack', () => undefined);

  // Resources
  const resources = new Map<string, Dict>();
  const category = (name: string): Dict => {
    let d = resources.get(name);
    if (!d) resources.set(name, (d = new Dict()));
    return d;
  };
  category('ProcSet').map.set('CIDInit', cidInit(ps));
  for (const down of [false, true]) category('CMap').map.set(down ? 'Identity-V' : 'Identity-H', identityMap(down));
  on('defineresource', () => {
    const cat = String(ps.key());
    const v = ps.pop();
    category(cat).map.set(ps.key(), v);
    ps.push(v);
  });
  on('undefineresource', () => {
    const cat = String(ps.key());
    category(cat).map.delete(ps.key());
  });
  on('findresource', () => {
    const cat = String(ps.key());
    const k = ps.key();
    if (cat === 'Font') {
      ps.push(new Name(String(k), false));
      ps.exec(ps.lookUp('findfont'));
      return;
    }
    const v = category(cat).map.get(k) ?? (cat === 'Category' ? new Dict() : undefined);
    if (v === undefined) throw new PsError('undefinedresource', `${cat} ${String(k)}`);
    ps.push(v);
  });
  on('resourcestatus', () => {
    const cat = String(ps.key());
    if (category(cat).map.has(ps.key())) ps.push(0, 0, true);
    else ps.push(false);
  });
  on('resourceforall', () => {
    ps.pop();
    ps.pop();
    ps.pop();
    ps.pop();
  });

  // Environment
  sys
    .set('languagelevel', 3)
    .set('product', new Str(fromLatin('vectorplate')))
    .set('version', new Str(fromLatin('3010')))
    .set('revision', 0)
    .set('serialnumber', 0);
  const constant = (name: string, v: PsValue) => on(name, () => ps.push(v));
  on('currentglobal', () => ps.push(ps.global));
  on('setglobal', () => void (ps.global = ps.bool()));
  // What Level 2 first called them.
  for (const [old, name] of [
    ['currentshared', 'currentglobal'],
    ['setshared', 'setglobal'],
    ['shareddict', 'globaldict'],
  ] as const)
    sys.set(old, sys.get(name)!);
  constant('currentpacking', false);
  constant('currentobjectformat', 0);
  on('vmreclaim', () => void ps.pop());
  const internal = new Dict();
  internal.map.set('superexec', new Operator('superexec', () => ps.exec(ps.pop())));
  on('internaldict', () => {
    ps.pop();
    ps.push(internal);
  });
  on('vmstatus', () => ps.push(1, 1_000_000, 100_000_000));
  on('usertime', () => ps.push(Date.now() % 1_000_000));
  on('realtime', () => ps.push(Date.now() % 1_000_000));
  for (const name of ['setpacking', 'setobjectformat', 'setuserparams', 'setsystemparams', 'setvmthreshold']) on(name, () => void ps.pop());
  const limits = new Dict();
  for (const name of ['MaxPatternCache', 'MaxPatternItem', 'MaxFormCache', 'MaxFormItem', 'MaxFontCache', 'MaxFontItem', 'MaxScreenStorage'])
    limits.map.set(name, 1_000_000);
  for (const name of ['currentuserparams', 'currentsystemparams']) on(name, () => ps.push(limits));
}

/** Type 1 font encryption: binary or hex, with four random bytes in front. */
function eexec(f: File): Uint8Array {
  const b = f.bytes;
  while (f.pos < b.length && (b[f.pos] === 32 || b[f.pos] === 10 || b[f.pos] === 13 || b[f.pos] === 9)) f.pos++;
  const hex = [0, 1, 2, 3].every((i) => hexDigit(b[f.pos + i] ?? 0) >= 0);
  const out: number[] = [];
  let key = 55665;
  const next = () => {
    if (!hex) return b[f.pos++];
    let v = 0;
    for (let n = 0; n < 2 && f.pos < b.length;) {
      const d = hexDigit(b[f.pos++]!);
      if (d < 0) continue;
      v = v * 16 + d;
      n++;
    }
    return f.pos < b.length ? v : undefined;
  };
  for (let c = next(); c !== undefined; c = next()) {
    out.push(c ^ (key >> 8));
    key = ((c + key) * 52845 + 22719) & 0xffff;
    const n = out.length;
    // "closefile" ends the encrypted part.
    if (c !== undefined && n > 9 && out[n - 1] === 101 && toLatin(Uint8Array.from(out.slice(-9))) === 'closefile') break;
  }
  return Uint8Array.from(out.slice(4));
}
