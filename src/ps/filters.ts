import { inflateSync } from './inflate.js';
import { jpeg } from './jpeg.js';
import { TooMuchWork } from './limits.js';

export interface Decoded {
  data: Uint8Array;
  /** Where the encoded data stopped. */
  end: number;
}

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13) || c === 0;

/** Bytes that grow as they are written, as far as `most`. */
export class Output {
  private data = new Uint8Array(4096);
  length = 0;
  constructor(private readonly most = Infinity) {}

  /** The bytes, with room for `extra` more after `length`. */
  roomFor(extra: number): Uint8Array {
    const want = this.length + extra;
    if (want > this.data.length) {
      if (want > this.most) throw new TooMuchWork('The file unpacks to more than a browser can hold');
      const grown = new Uint8Array(Math.max(this.data.length * 2, want));
      grown.set(this.data.subarray(0, this.length));
      this.data = grown;
    }
    return this.data;
  }
  push(byte: number): void {
    this.roomFor(1)[this.length++] = byte;
  }
  done(): Uint8Array {
    return this.data.subarray(0, this.length);
  }
}

export function ascii85(b: Uint8Array, start = 0): Decoded {
  // Five characters make four bytes, and a `z` makes four as well.
  const out = new Output();
  let value = 0;
  let count = 0;
  let i = start;
  const four = (keep: number) => {
    const data = out.roomFor(4);
    const n = out.length;
    data[n] = (value / 2 ** 24) & 255;
    data[n + 1] = (value >>> 16) & 255;
    data[n + 2] = (value >>> 8) & 255;
    data[n + 3] = value & 255;
    out.length += keep;
    value = count = 0;
  };
  for (; i < b.length; i++) {
    const c = b[i]!;
    if (c === 126) {
      i += b[i + 1] === 62 ? 2 : 1;
      break;
    }
    if (c === 122 && !count) four(4);
    else if (c >= 33 && c <= 117) {
      value = value * 85 + (c - 33);
      if (++count === 5) four(4);
    }
  }
  if (count > 1) {
    const keep = count - 1;
    for (; count < 5; count++) value = value * 85 + 84;
    four(keep);
  }
  return { data: out.done(), end: i };
}

/** ASCII85 kept in comment lines: each line begins with a `%` that is not part of the data. */
export function commented85(b: Uint8Array, from: number, to: number): Uint8Array {
  const packed = new Uint8Array(Math.max(0, to - from));
  let n = 0;
  for (let i = from; i < to; i++) if (b[i] !== 37 || (i > 0 && b[i - 1] !== 10 && b[i - 1] !== 13)) packed[n++] = b[i]!;
  return ascii85(packed.subarray(0, n)).data;
}

export const hexDigit = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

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

export interface Predictor {
  /** 2: each sample is kept as its difference from the one before. 10 and up: each row says how it is kept. */
  kind: number;
  colors: number;
  bits: number;
  columns: number;
}

/** Undoes the differencing that Flate and LZW data may be kept with. */
export function unpredict(data: Uint8Array, { kind, colors, bits, columns }: Predictor): Uint8Array {
  const row = Math.ceil((colors * bits * columns) / 8);
  const step = Math.max(1, Math.ceil((colors * bits) / 8));
  if (kind === 2) {
    const out = data.slice();
    if (bits === 8) {
      for (let from = 0; from < out.length; from += row)
        for (let i = from + colors; i < Math.min(from + row, out.length); i++) out[i] = (out[i]! + out[i - colors]!) & 255;
    } else if (bits === 16) {
      for (let from = 0; from < out.length; from += row) {
        for (let i = from + colors * 2; i + 1 < Math.min(from + row, out.length); i += 2) {
          const sum = ((out[i]! << 8) | out[i + 1]!) + ((out[i - colors * 2]! << 8) | out[i - colors * 2 + 1]!);
          out[i] = (sum >> 8) & 255;
          out[i + 1] = sum & 255;
        }
      }
    } else {
      // Samples of one, two or four bits: taken out of their bytes, added up, and put back.
      const [top, perByte] = [(1 << bits) - 1, 8 / bits];
      const at = (i: number) => (out[i >> 3]! >> (8 - bits - (i & 7))) & top;
      for (let from = 0; from < out.length; from += row) {
        for (let n = colors; n < colors * columns && from + n / perByte < out.length; n++) {
          const [i, before] = [from * 8 + n * bits, from * 8 + (n - colors) * bits];
          const sum = (at(i) + at(before)) & top;
          out[i >> 3] = (out[i >> 3]! & ~(top << (8 - bits - (i & 7)))) | (sum << (8 - bits - (i & 7)));
        }
      }
    }
    return out;
  }
  if (kind < 10) return data;
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let y = 0; y < rows; y++) {
    const how = data[y * (row + 1)]!;
    const [from, to] = [y * (row + 1) + 1, y * row];
    for (let i = 0; i < row; i++) {
      const left = i >= step ? out[to + i - step]! : 0;
      const up = y ? out[to + i - row]! : 0;
      const corner = y && i >= step ? out[to + i - row - step]! : 0;
      const [nearLeft, nearUp, nearCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const guess =
        how === 1
          ? left
          : how === 2
            ? up
            : how === 3
              ? (left + up) >> 1
              : how === 4
                ? nearLeft <= nearUp && nearLeft <= nearCorner
                  ? left
                  : nearUp <= nearCorner
                    ? up
                    : corner
                : 0;
      out[to + i] = (data[from + i]! + guess) & 255;
    }
  }
  return out;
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
      return jpeg(b, start, options.transform, options.most);
    default:
      return undefined;
  }
}
