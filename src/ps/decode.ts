/** The filters that only PostScript data uses, and the choice among all of them by name. */
import { ascii85, hexDigit, Output, type Decoded } from './filters.js';
import { inflateSync } from './inflate.js';
import type { jpeg } from './jpeg.js';

/** The decoder for JPEG pictures is loaded only for files that have some. */
let jpegs: typeof jpeg | undefined;
export const useJpeg = (decoder: typeof jpeg): void => void (jpegs = decoder);
/** Whether a program had a JPEG picture before there was a decoder for it. */
let lacked = false;
export const lackedJpeg = (): boolean => lacked;

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13) || c === 0;

export function asciiHex(b: Uint8Array, start = 0): Decoded {
  const out = new Output();
  let high = -1;
  let i = start;
  for (; i < b.length; i++) {
    if (b[i] === 62) {
      i++;
      break;
    }
    const d = hexDigit(b[i]!);
    if (d < 0) {
      if (isSpace(b[i]!)) continue;
      break;
    }
    if (high < 0) high = d;
    else {
      out.push(high * 16 + d);
      high = -1;
    }
  }
  if (high >= 0) out.push(high * 16);
  return { data: out.done(), end: i };
}

export function runLength(b: Uint8Array, start = 0, most?: number): Decoded {
  const out = new Output(most);
  let i = start;
  while (i < b.length) {
    const c = b[i++]!;
    if (c === 128) break;
    if (c < 128) {
      const run = b.subarray(i, i + c + 1);
      out.roomFor(run.length).set(run, out.length);
      out.length += run.length;
      i += run.length;
    } else {
      out.roomFor(257 - c).fill(b[i++] ?? 0, out.length, out.length + 257 - c);
      out.length += 257 - c;
    }
  }
  return { data: out.done(), end: i };
}

const LZW_CLEAR = 256;
const LZW_END = 257;
const LZW_MOST = 4096;

export function lzw(b: Uint8Array, start = 0, early = 1, most?: number): Decoded {
  const out = new Output(most);
  // Each code is the code before it and one more byte.
  const before = new Uint16Array(LZW_MOST);
  const byte = new Uint8Array(LZW_MOST);
  const first = new Uint8Array(LZW_MOST);
  const size = new Uint16Array(LZW_MOST);
  for (let c = 0; c < 256; c++) {
    byte[c] = first[c] = c;
    size[c] = 1;
  }
  let next = LZW_END + 1;
  let width = 9;
  let hold = 0;
  let held = 0;
  let i = start;
  let previous = -1;
  for (;;) {
    while (held < width && i < b.length) {
      hold = ((hold << 8) | b[i++]!) & 0xffffff;
      held += 8;
    }
    if (held < width) break;
    const code = (hold >> (held - width)) & ((1 << width) - 1);
    held -= width;
    if (code === LZW_END) break;
    if (code === LZW_CLEAR) {
      next = LZW_END + 1;
      width = 9;
      previous = -1;
      continue;
    }
    let entry = code;
    if (previous >= 0 && next < LZW_MOST) {
      // A code not yet in the table is the one being made: the last entry and its first byte again.
      const known = code < next;
      before[next] = previous;
      byte[next] = first[known ? code : previous]!;
      first[next] = first[previous]!;
      size[next] = size[previous]! + 1;
      if (!known) entry = next;
      next++;
    } else if (code >= next) break;
    const n = size[entry]!;
    const data = out.roomFor(n);
    for (let c = entry, at = out.length + n; at > out.length; c = before[c]!) data[--at] = byte[c]!;
    out.length += n;
    previous = entry;
    const count = next + early;
    width = count >= 2048 ? 12 : count >= 1024 ? 11 : count >= 512 ? 10 : 9;
  }
  return { data: out.done(), end: i };
}

/** Decodes with the named filter, giving up once the result passes `most` bytes. */
export function decodeWith(
  name: string,
  b: Uint8Array,
  start: number,
  options: { early?: number; transform?: number; most?: number } = {},
): Decoded | undefined {
  switch (name) {
    case 'ASCII85Decode':
      return ascii85(b, start);
    case 'ASCIIHexDecode':
      return asciiHex(b, start);
    case 'RunLengthDecode':
      return runLength(b, start, options.most);
    case 'LZWDecode':
      return lzw(b, start, options.early ?? 1, options.most);
    case 'FlateDecode':
      return inflateSync(b, start, options.most);
    case 'DCTDecode':
      lacked ||= !jpegs;
      return jpegs?.(b, start, options.transform, options.most);
    default:
      return undefined;
  }
}
