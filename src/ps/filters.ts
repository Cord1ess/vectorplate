import { joined } from '../bytes.js';
import { after, plainLoops, sharedKernel, type Kernel } from '../kernel.js';
import { TooMuchWork } from './limits.js';

export interface Decoded {
  data: Uint8Array;
  /** Where the encoded data stopped. */
  end: number;
}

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

/** How much of it goes through the compiled kernel at once. */
const PIECE = 1 << 18;

/** ASCII85 kept in comment lines: each line begins with a `%` that is not part of the data. */
export const commented85 = (b: Uint8Array, from: number, to: number, kernel?: Kernel | null): Uint8Array => joined(parts85(b, from, to, kernel));

/** The same data in parts. Without `last` it goes on in the next call, which has to be given the same kernel. */
export function parts85(b: Uint8Array, from: number, to: number, kernel: Kernel | null | undefined = sharedKernel(), last = true): Uint8Array[] {
  if (!kernel) return [plainLoops().commented85(b, from, to)];
  const { calls, room } = kernel;
  const stop = b.subarray(from, to).indexOf(126);
  const end = stop < 0 ? to : from + stop;
  // The byte before the data goes along: it tells whether a line begins there.
  const packed = after(calls.freeAt.value, 0) + 1;
  const out = after(packed, PIECE);
  const parts: Uint8Array[] = [];
  for (let at = from; at < end; at += PIECE) {
    const next = Math.min(at + PIECE, end);
    // A `z` makes four bytes of one.
    const bytes = new Uint8Array(room(out + PIECE * 4 + 8));
    bytes[packed - 1] = at > 0 ? b[at - 1]! : 0;
    bytes.set(b.subarray(at, next), packed);
    parts.push(bytes.slice(out, calls.commented85(packed, packed + next - at, out, next === end && (last || stop >= 0))));
  }
  return parts;
}

const HEX = new Int8Array(256).fill(-1);
for (const [i, c] of [...'0123456789abcdefABCDEF'].entries()) HEX[c.charCodeAt(0)] = i < 16 ? i : i - 6;
/** What a byte stands for as a digit, or -1. */
export const hexDigit = (c: number): number => HEX[c]!;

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
