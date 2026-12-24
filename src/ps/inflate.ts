/** Synchronous DEFLATE (RFC 1951) with a zlib wrapper, for streams read in the middle of a PostScript program. */
import { TooMuchWork } from './limits.js';

interface Codes {
  counts: Uint16Array;
  symbols: Uint16Array;
}

function codes(lengths: ArrayLike<number>): Codes {
  const counts = new Uint16Array(16);
  const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]!]!++;
  counts[0] = 0;
  const next = new Uint16Array(16);
  for (let i = 1; i < 16; i++) next[i] = next[i - 1]! + counts[i - 1]!;
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[next[lengths[i]!]!++] = i;
  return { counts, symbols };
}

const LENGTHS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCES = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const FIXED_LITERALS = codes(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
const FIXED_DISTANCES = codes(new Array<number>(30).fill(5));

/** Unpacks until the stream ends, giving up once the result passes `most` bytes. */
export function inflateSync(b: Uint8Array, start = 0, most = Infinity): { data: Uint8Array; end: number } {
  let p = start;
  const wrapped = (b[p]! & 15) === 8 && ((b[p]! << 8) | b[p + 1]!) % 31 === 0;
  if (wrapped) p += 2;
  // The stream may be a small part of a large file, so the size of what follows says nothing.
  let out = new Uint8Array(1 << 16);
  let n = 0;
  let hold = 0;
  let held = 0;
  const bits = (count: number) => {
    while (held < count) {
      if (p >= b.length) throw new Error('inflate: data ended early');
      hold |= b[p++]! << held;
      held += 8;
    }
    const v = hold & ((1 << count) - 1);
    hold >>>= count;
    held -= count;
    return v;
  };
  const decode = ({ counts, symbols }: Codes) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length < 16; length++) {
      code |= bits(1);
      const count = counts[length]!;
      if (code - count < first) return symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('inflate: bad code');
  };
  const room = (extra: number) => {
    if (n + extra <= out.length) return;
    if (n + extra > most) throw new TooMuchWork('The file unpacks to more than a browser can hold');
    const grown = new Uint8Array(Math.max(out.length * 2, n + extra));
    grown.set(out);
    out = grown;
  };
  for (let last = 0; !last;) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      hold = held = 0;
      const size = b[p]! | (b[p + 1]! << 8);
      p += 4;
      room(size);
      out.set(b.subarray(p, p + size), n);
      n += size;
      p += size;
      continue;
    }
    if (type === 3) throw new Error('inflate: bad block');
    let literals = FIXED_LITERALS;
    let distances = FIXED_DISTANCES;
    if (type === 2) {
      const [hl, hd, hc] = [bits(5) + 257, bits(5) + 1, bits(4) + 4];
      const lengths = new Uint8Array(320);
      for (let i = 0; i < hc; i++) lengths[ORDER[i]!] = bits(3);
      const meta = codes(lengths.subarray(0, 19));
      const all = new Uint8Array(hl + hd);
      for (let i = 0; i < all.length;) {
        const s = decode(meta);
        if (s < 16) all[i++] = s;
        else {
          const value = s === 16 ? all[i - 1]! : 0;
          let repeat = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
          while (repeat-- && i < all.length) all[i++] = value;
        }
      }
      literals = codes(all.subarray(0, hl));
      distances = codes(all.subarray(hl));
    }
    for (;;) {
      const s = decode(literals);
      if (s === 256) break;
      if (s < 256) {
        room(1);
        out[n++] = s;
        continue;
      }
      const length = LENGTHS[s - 257]! + bits(LENGTH_BITS[s - 257]!);
      const d = decode(distances);
      const distance = DISTANCES[d]! + bits(d < 2 ? 0 : (d >> 1) - 1);
      if (distance > n) throw new Error('inflate: bad distance');
      room(length);
      for (let i = 0; i < length; i++, n++) out[n] = out[n - distance]!;
    }
  }
  // Whole bytes still held were not part of the stream; then skip the zlib checksum.
  p -= held >> 3;
  return { data: out.subarray(0, n), end: Math.min(b.length, wrapped ? p + 4 : p) };
}
