import { indexOfBytes, toLatin } from '../bytes.js';

/** PostScript values. Plain numbers, booleans and null stand for themselves. */
export type PsValue = number | boolean | null | Name | Str | Arr | Dict | File | Operator | Mark;

export class Name {
  constructor(
    readonly text: string,
    readonly exec: boolean,
  ) {}
}
/** A string shares its bytes with the strings cut from it. */
export class Str {
  exec = false;
  constructor(public bytes: Uint8Array) {}
  toString(): string {
    return toLatin(this.bytes);
  }
}
export class Arr {
  constructor(
    public items: PsValue[],
    public exec = false,
    /** The array this is a stretch of, and where it starts there. */
    private readonly whole?: { from: Arr; at: number },
  ) {}
  /** A stretch of this array. Writing to it writes to this array too. */
  part(at: number, length: number): Arr {
    return new Arr(this.items.slice(at, at + length), this.exec, { from: this, at });
  }
  /** The same storage, as data or as a program. */
  as(exec: boolean): Arr {
    return new Arr(this.items, exec, this.whole);
  }
  set(i: number, v: PsValue): void {
    this.items[i] = v;
    this.whole?.from.set(this.whole.at + i, v);
  }
}
export type Key = string | number | boolean | object | null;
export class Dict {
  readonly map = new Map<Key, PsValue>();
  /** Global dictionaries keep their contents through `restore`. */
  constructor(readonly global = false) {}
  get(key: Key): PsValue | undefined {
    return this.map.get(key);
  }
}
export class Mark {
  readonly isMark = true;
}
export type OperatorFn = () => void;
export class Operator {
  constructor(
    readonly name: string,
    readonly run: OperatorFn,
  ) {}
}

/** A readable stream. Filtered streams decode when first read, not when made. */
export class File {
  exec = false;
  pos = 0;
  private data?: Uint8Array;
  /** Its data was passed over, and nothing is known of it. */
  passed = false;
  constructor(
    private readonly load: Uint8Array | (() => Uint8Array),
    /** Moves the file that this one reads from behind the data, and tells whether it could without decoding any. */
    private readonly skim?: () => boolean,
  ) {}
  get bytes(): Uint8Array {
    return (this.data ??= typeof this.load === 'function' ? this.load() : this.load);
  }
  /** Reads to the end for nothing but what comes behind it. */
  pass(): void {
    if (this.canPass && this.skim!()) {
      this.data = new Uint8Array(0);
      this.passed = true;
    }
    this.pos = this.bytes.length;
  }
  get canPass(): boolean {
    return !this.data && !!this.skim;
  }
  /** Goes behind the data of a filter on top of this one, when that needs no decoding. */
  passFor(mark?: string): boolean {
    if (this.canPass) {
      this.pass();
      return true;
    }
    if (!mark) return false;
    const end = indexOfBytes(this.bytes, mark, this.pos);
    this.pos = end < 0 ? this.bytes.length : end + mark.length;
    return true;
  }
}

export const isProc = (v: PsValue | undefined): v is Arr => v instanceof Arr && v.exec;
export function keyOf(v: PsValue): Key {
  if (v instanceof Name) return v.text;
  if (v instanceof Str) return v.toString();
  return v as Key;
}
export class PsError extends Error {
  constructor(
    readonly code: string,
    detail?: string,
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`);
  }
}
