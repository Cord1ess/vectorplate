import { toLatin } from '../bytes.js';
import { ascii85, hexDigit } from './filters.js';
import { Arr, Name, PsError, Str, type File, type PsValue } from './objects.js';

const enum Kind {
  regular,
  space,
  special,
}
const KINDS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) KINDS[c] = Kind.space;
for (const c of '()<>[]{}/%') KINDS[c.charCodeAt(0)] = Kind.special;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const RADIX = /^(\d{1,2})#([0-9a-zA-Z]+)$/;
const names = new Map<string, Name>();
const MOST_NAMES = 10_000;
const name = (text: string): Name => {
  let n = names.get(text);
  if (!n) {
    // They only save making the same one again, and a program may have any number.
    if (names.size >= MOST_NAMES) names.clear();
    names.set(text, (n = new Name(text, true)));
  }
  return n;
};

/** The next token of a file; `undefined` at the end. Procedures come back whole. */
export function scan(file: File, lookUp: (name: string) => PsValue): PsValue | undefined {
  const b = file.bytes;
  let i = file.pos;
  for (;;) {
    while (i < b.length && KINDS[b[i]!] === Kind.space) i++;
    if (i >= b.length) {
      file.pos = i;
      return undefined;
    }
    if (b[i] !== 37) break;
    while (i < b.length && b[i] !== 10 && b[i] !== 13) i++;
  }
  const c = b[i]!;
  if (KINDS[c] === Kind.regular) {
    const from = i;
    while (i < b.length && KINDS[b[i]!] === Kind.regular) i++;
    // One white space after a token belongs to it: binary data may start right behind.
    file.pos = i;
    if (i < b.length && KINDS[b[i]!] === Kind.space) file.pos += b[i] === 13 && b[i + 1] === 10 ? 2 : 1;
    const text = toLatin(b.subarray(from, i));
    if ((c >= 48 && c <= 57) || c === 45 || c === 46 || c === 43) {
      if (NUMBER.test(text)) return Number(text);
      const r = RADIX.exec(text);
      if (r) return parseInt(r[2]!, Number(r[1])) | 0;
    }
    return name(text);
  }
  if (c === 47) {
    const immediate = b[i + 1] === 47;
    const from = (i += immediate ? 2 : 1);
    while (i < b.length && KINDS[b[i]!] === Kind.regular) i++;
    file.pos = i;
    const text = toLatin(b.subarray(from, i));
    return immediate ? lookUp(text) : new Name(text, false);
  }
  if (c === 40) return text(file, b, i + 1);
  if (c === 60) {
    if (b[i + 1] === 60) {
      file.pos = i + 2;
      return name('<<');
    }
    if (b[i + 1] === 126) {
      const { data, end } = ascii85(b, i + 2);
      file.pos = end;
      return new Str(data);
    }
    const out: number[] = [];
    let high = -1;
    for (i++; i < b.length && b[i] !== 62; i++) {
      const d = hexDigit(b[i]!);
      if (d < 0) continue;
      if (high < 0) high = d;
      else {
        out.push(high * 16 + d);
        high = -1;
      }
    }
    if (high >= 0) out.push(high * 16);
    file.pos = i + 1;
    return new Str(Uint8Array.from(out));
  }
  if (c === 62 && b[i + 1] === 62) {
    file.pos = i + 2;
    return name('>>');
  }
  file.pos = i + 1;
  if (c === 123) {
    const items: PsValue[] = [];
    for (;;) {
      const v = scan(file, lookUp);
      if (v === undefined) throw new PsError('syntaxerror');
      if (v instanceof Name && v.exec && v.text === '}') return new Arr(items, true);
      items.push(v);
    }
  }
  return name(String.fromCharCode(c));
}

const ESCAPES: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };

function text(file: File, b: Uint8Array, i: number): Str {
  const out: number[] = [];
  for (let depth = 1; i < b.length; i++) {
    let c = b[i]!;
    if (c === 40) depth++;
    else if (c === 41 && --depth === 0) break;
    else if (c === 92) {
      c = b[++i]!;
      if (c >= 48 && c <= 55) {
        let v = c - 48;
        for (let k = 0; k < 2 && b[i + 1]! >= 48 && b[i + 1]! <= 55; k++) v = v * 8 + b[++i]! - 48;
        c = v & 255;
      } else if (c === 13 || c === 10) {
        if (c === 13 && b[i + 1] === 10) i++;
        continue;
      } else c = ESCAPES[c] ?? c;
    }
    out.push(c);
  }
  file.pos = i + 1;
  return new Str(Uint8Array.from(out));
}
