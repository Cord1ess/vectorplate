/**
 * The loops that take the longest, compiled to WebAssembly by `pnpm kernel`: here unpacking zstd and ASCII85 and averaging
 * pictures, in `outlines.ts` reading the shapes, and in `paint.ts` painting. `src/plainloops.ts` does the same where a site
 * does not allow WebAssembly, but for the painting: the browser's canvas does that there.
 * Addresses are bytes in the memory the page hands in.
 */

export * from './outlines';
export * from './paint';

// ---- ASCII85 in comment lines ----

// What the characters so far that make no four bytes yet come to, and how many they are.
let value85: u32;
let count85: i32;

// @ts-ignore: decorator
@inline
function times85(four: v128, more: v128): v128 {
  return i32x4.add(i32x4.mul(four, i32x4.splat(85)), v128.and(more, i32x4.splat(255)));
}

/**
 * Unpacks what lies in [from, end) and tells where the bytes it wrote from `to` on end. The byte
 * before `from` is looked at too. Data may come in pieces, the last of which is `last`.
 */
export function commented85(from: usize, end: usize, to: usize, last: bool): usize {
  let value = value85;
  let count = count85;
  for (let at = from; at < end; at++) {
    const c: u32 = load<u8>(at);
    if (c - 33 <= 84) {
      if (c == 37) {
        const before: u32 = load<u8>(at - 1);
        if (before == 10 || before == 13) continue;
      }
      if (!count) {
        // Four groups at once while a line has so many characters left.
        const start = at;
        for (; at + 20 <= end; at += 20) {
          const a = i8x16.sub(v128.load(at), i8x16.splat(33));
          const b = i8x16.sub(v128.load(at + 4), i8x16.splat(33));
          if (v128.any_true(i8x16.gt_u(i8x16.max_u(a, b), i8x16.splat(84)))) break;
          let four = times85(v128.and(i8x16.shuffle(a, b, 0, 0, 0, 0, 5, 5, 5, 5, 10, 10, 10, 10, 15, 15, 15, 15), i32x4.splat(255)), i8x16.shuffle(a, b, 1, 1, 1, 1, 6, 6, 6, 6, 11, 11, 11, 11, 28, 28, 28, 28));
          four = times85(four, i8x16.shuffle(a, b, 2, 2, 2, 2, 7, 7, 7, 7, 12, 12, 12, 12, 29, 29, 29, 29));
          four = times85(four, i8x16.shuffle(a, b, 3, 3, 3, 3, 8, 8, 8, 8, 13, 13, 13, 13, 30, 30, 30, 30));
          four = times85(four, i8x16.shuffle(a, b, 4, 4, 4, 4, 9, 9, 9, 9, 14, 14, 14, 14, 31, 31, 31, 31));
          v128.store(to, i8x16.shuffle(four, four, 3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8, 15, 14, 13, 12));
          to += 16;
        }
        if (at != start) {
          at--;
          continue;
        }
      }
      value = value * 85 + (c - 33);
      if (++count < 5) continue;
    } else if (c != 122 || count) continue;
    store<u32>(to, bswap(value));
    to += 4;
    value = count = 0;
  }
  if (last) {
    if (count > 1) {
      const kept = count - 1;
      for (; count < 5; count++) value = value * 85 + 84;
      store<u32>(to, bswap(value));
      to += kept;
    }
    value = count = 0;
  }
  value85 = value;
  count85 = count;
  return to;
}

// ---- text ----

/** Where the `length` bytes at `text` first lie wholly in [from, end), or 0. A few bytes behind the end are looked at too. */
export function find(from: usize, end: usize, text: usize, length: usize): usize {
  const first = i8x16.splat(load<i8>(text));
  const last = i8x16.splat(load<i8>(text + length - 1));
  for (; from + length <= end; from += 16) {
    let hits = i8x16.bitmask(v128.and(i8x16.eq(v128.load(from), first), i8x16.eq(v128.load(from + length - 1), last)));
    for (; hits; hits &= hits - 1) {
      const at = from + ctz(hits);
      if (at + length > end) return 0;
      let k: usize = 1;
      while (k < length && load<u8>(at + k) == load<u8>(text + k)) k++;
      if (k >= length) return at;
    }
  }
  return 0;
}

/** Whether the bytes in [a, end) are those from `b` on. A few behind the end are looked at too, and have to be the same as well. */
export function same(a: usize, end: usize, b: usize): bool {
  for (; a < end; a += 16, b += 16) if (v128.any_true(v128.xor(v128.load(a), v128.load(b)))) return false;
  return true;
}

// ---- zstd: one compressed block (RFC 8878) ----

const BLOCK_MAX: u32 = 1 << 17;
/** Fixed places: tables first, then the literals of a block, then room for the block itself. */
const LL: usize = 1024;
const ML: usize = LL + 512 * 8;
const OF: usize = ML + 512 * 8;
const LL_PRESET: usize = OF + 256 * 8;
const ML_PRESET: usize = LL_PRESET + 64 * 8;
const OF_PRESET: usize = ML_PRESET + 64 * 8;
const WEIGHTS_FSE: usize = OF_PRESET + 32 * 8;
const HUFFMAN: usize = WEIGHTS_FSE + 64 * 8;
const COUNTS: usize = HUFFMAN + 2048 * 2;
const SYMBOLS: usize = COUNTS + 260 * 4;
const NEXT: usize = SYMBOLS + 512;
const WEIGHTS: usize = NEXT + 260 * 4;
/** For each distance under 16: how far 16 bytes that repeat at it may be moved on, then (16 bytes each) which bytes they are made of. */
const SPREAD: usize = WEIGHTS + 512;
/** Every Huffman table is made for so many bits, whatever its longest code. */
const HUFFMAN_LOG = 11;
export const literalsAt: usize = 32768;
const LITERALS: usize = literalsAt;
/** Where the page puts a packed block. */
export const packedAt: usize = LITERALS + BLOCK_MAX + 64;
/** The first byte that the page may use for anything else. */
export const freeAt: usize = packedAt + BLOCK_MAX + 64;

const LL_BITS = memory.data<u8>([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
const ML_EXTRA = memory.data<u8>([1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
const LL_COUNTS = memory.data<i8>([4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1]);
const OF_COUNTS = memory.data<i8>([1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1]);

const enum Kind {
  Plain,
  Run,
  Match,
  Offset,
}

// What a frame has said so far, with the tables below the literals. The page may keep all of it, to go on from there later.
export let llAt: usize, mlAt: usize, ofAt: usize;
export let llLog: i32, mlLog: i32, ofLog: i32;
export let huffman: i32;
export let r1: u32, r2: u32, r3: u32;
/** Where the last table read ended. */
let readTo: usize;
let ready: bool;

function extraOf(kind: Kind, symbol: i32): u32 {
  if (kind == Kind.Run) return load<u8>(LL_BITS + symbol);
  if (kind == Kind.Offset) return symbol;
  return kind == Kind.Match && symbol >= 32 ? load<u8>(ML_EXTRA + symbol - 32) : 0;
}

function baseOf(kind: Kind, symbol: i32): u32 {
  if (kind == Kind.Plain) return symbol;
  if (kind == Kind.Offset) return 1 << symbol;
  let base: u32 = kind == Kind.Match ? 3 : 0;
  for (let i = 0; i < symbol; i++) base += 1 << extraOf(kind, i);
  return base;
}

/** An entry: extra bits, bits to the next state, that state (16 bits); then the value. The counts lie at COUNTS. */
function buildFse(symbols: i32, log: i32, kind: Kind, to: usize): void {
  const size = 1 << log;
  let high = size - 1;
  for (let s = 0; s < symbols; s++) {
    const count = load<i32>(COUNTS + (<usize>s << 2));
    if (count == -1) {
      store<u8>(SYMBOLS + high--, s);
      store<i32>(NEXT + (<usize>s << 2), 1);
    } else store<i32>(NEXT + (<usize>s << 2), count);
  }
  const stride = (size >> 1) + (size >> 3) + 3;
  let pos = 0;
  for (let s = 0; s < symbols; s++) {
    for (let i = 0, count = load<i32>(COUNTS + (<usize>s << 2)); i < count; i++) {
      store<u8>(SYMBOLS + pos, s);
      do pos = (pos + stride) & (size - 1);
      while (pos > high);
    }
  }
  let known = -1;
  let base: u32 = 0;
  for (let i = 0; i < size; i++) {
    const s: i32 = load<u8>(SYMBOLS + i);
    const at = NEXT + (<usize>s << 2);
    const x = load<i32>(at);
    store<i32>(at, x + 1);
    const bits = log - (31 - clz(x));
    if (s != known) base = baseOf(kind, (known = s));
    const entry = to + (<usize>i << 3);
    store<u32>(entry, (((x << bits) - size) << 16) | (bits << 8) | extraOf(kind, s));
    store<u32>(entry, base, 4);
  }
}

function preset(counts: usize, symbols: i32, log: i32, kind: Kind, to: usize): void {
  for (let i = 0; i < symbols; i++) store<i32>(COUNTS + (<usize>i << 2), counts ? <i32>load<i8>(counts + i) : i == 0 ? 1 : i == 1 ? 4 : i == 2 ? 3 : i < 9 ? 2 : i < 46 ? 1 : -1);
  buildFse(symbols, log, kind, to);
}

/** `n` bits from bit `bit` of the memory on, the first one lowest. */
function bitsAt(bit: u64, n: i32): i32 {
  return (load<u32>(<usize>(bit >> 3)) >>> <u32>(bit & 7)) & ((1 << n) - 1);
}

/** Reads a table's counts from the data and builds it. Gives how many bits a state has, or -1. */
function readFse(at: usize, end: usize, maxLog: i32, symbols: i32, kind: Kind, to: usize): i32 {
  let bit: u64 = <u64>at * 8;
  const log = bitsAt(bit, 4) + 5;
  bit += 4;
  if (log > maxLog) return -1;
  let remaining = (1 << log) + 1;
  let count = 0;
  while (remaining > 1 && count <= symbols) {
    const n = 32 - clz(remaining);
    let v = bitsAt(bit, n);
    bit += n;
    const lower = (1 << (n - 1)) - 1;
    const threshold = (1 << n) - 1 - remaining;
    if ((v & lower) < threshold) {
      bit -= 1;
      v &= lower;
    } else if (v > lower) v -= threshold;
    const c = v - 1;
    store<i32>(COUNTS + (<usize>count << 2), c);
    count++;
    remaining -= abs(c);
    if (c == 0) {
      let repeat: i32;
      do {
        repeat = bitsAt(bit, 2);
        bit += 2;
        for (let i = 0; i < repeat && count <= symbols; i++, count++) store<i32>(COUNTS + (<usize>count << 2), 0);
      } while (repeat == 3 && count <= symbols);
    }
  }
  if (remaining != 1 || count > symbols) return -1;
  readTo = <usize>((bit + 7) >> 3);
  if (readTo > end) return -1;
  buildFse(count, log, kind, to);
  return log;
}

/** The bits below bit `left` of a stream that starts at `start`, the first one highest. 57 of them are sound. */
// @ts-ignore: decorator
@inline
function bitsBelow(start: usize, left: i32): u64 {
  return load<u64>(start + ((left - 1) >> 3) - 7) << (7 - ((left - 1) & 7));
}

/** The top `n` bits. */
// @ts-ignore: decorator
@inline
function top(word: u64, n: u32): u32 {
  return <u32>((word >> 1) >> (63 - n));
}


/** Bits in a stream that ends at `end`, or -1. */
function bitsIn(start: usize, end: usize): i32 {
  const last: u32 = end > start ? load<u8>(end - 1) : 0;
  return last ? <i32>(end - start) * 8 - clz(last) + 23 : -1;
}

/** Reads a Huffman table. Gives false for a damaged one. */
function readHuffman(at: usize, stop: usize): bool {
  const head: i32 = load<u8>(at++);
  let count = 0;
  let end: usize;
  if (head >= 128) {
    const n = head - 127;
    end = at + ((n + 1) >> 1);
    if (end > stop) return false;
    for (; count < n; count++) store<u8>(WEIGHTS + count, count & 1 ? load<u8>(at + (count >> 1)) & 15 : load<u8>(at + (count >> 1)) >> 4);
  } else {
    end = at + head;
    if (end > stop) return false;
    const log = readFse(at, end, 6, 256, Kind.Plain, WEIGHTS_FSE);
    if (log < 0) return false;
    const start = readTo;
    let left = bitsIn(start, end);
    if (left < log * 2) return false;
    let a = top(bitsBelow(start, left), log);
    left -= log;
    let z = top(bitsBelow(start, left), log);
    left -= log;
    // Two states take turns; each gives a weight and then needs fresh bits.
    while (count < 255) {
      const entry = WEIGHTS_FSE + (<usize>a << 3);
      store<u8>(WEIGHTS + count++, load<u32>(entry, 4));
      const step = load<u32>(entry);
      const bits: i32 = (step >> 8) & 255;
      if (left < bits) {
        store<u8>(WEIGHTS + count++, load<u32>(WEIGHTS_FSE + (<usize>z << 3), 4));
        break;
      }
      a = z;
      z = (step >>> 16) + (left ? top(bitsBelow(start, left), bits) : 0);
      left -= bits;
    }
  }
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const w: i32 = load<u8>(WEIGHTS + i);
    if (w > 12) return false;
    if (w) sum += 1 << (w - 1);
  }
  const log = 32 - clz(sum);
  const rest = (1 << log) - sum;
  // The last symbol's weight is not written: it is what completes the table.
  if (!sum || log > 11 || rest & (rest - 1)) return false;
  store<u8>(WEIGHTS + count++, 32 - clz(rest));
  // Sorted by weight, each symbol fills a stretch of the table. Copies spill into the stretch after it, which is filled next.
  memory.fill(NEXT, 0, 14 * 4);
  for (let i = 0; i < count; i++) {
    const at = NEXT + 4 + (<usize>load<u8>(WEIGHTS + i) << 2);
    store<i32>(at, load<i32>(at) + 1);
  }
  for (let at = NEXT + 4; at < NEXT + 13 * 4; at += 4) store<i32>(at, load<i32>(at) + load<i32>(at - 4));
  const first = load<i32>(NEXT + 4);
  for (let i = 0; i < count; i++) {
    const at = NEXT + (<usize>load<u8>(WEIGHTS + i) << 2);
    const place = load<i32>(at);
    store<i32>(at, place + 1);
    store<u8>(SYMBOLS + place, i);
  }
  let to = HUFFMAN;
  for (let i = first; i < count; i++) {
    const s: i32 = load<u8>(SYMBOLS + i);
    const w: i32 = load<u8>(WEIGHTS + s);
    const entry = i16x8.splat(<i16>((s << 8) | (log + 1 - w)));
    const stop = to + (<usize>1 << (w + HUFFMAN_LOG - log));
    for (let at = to; at < stop; at += 16) v128.store(at, entry);
    to = stop;
  }
  huffman = 1;
  readTo = end;
  return true;
}

/** Decodes the symbol at the top of `word` and moves it out. An entry has the bits it takes lowest, which is all that a shift looks at. */
// @ts-ignore: decorator
@inline
function symbol(word: u64, to: usize): u64 {
  const entry: u32 = load<u16>(<usize>(word >> (64 - HUFFMAN_LOG)) << 1, HUFFMAN);
  store<u8>(to, entry >> 8);
  return word << entry;
}

/** The eight bytes at `at` without their top `skip` bits. The lowest bit is set, so the zeros below it tell how many bits were moved out. */
// @ts-ignore: decorator
@inline
function fresh(at: usize, skip: u64): u64 {
  return (load<u64>(at) | 1) << skip;
}

/** Decodes the four streams that start behind their lengths at `p`, side by side while each has enough left. */
function fourStreams(p: usize, stop: usize, to: usize, size: u32): bool {
  const part = (size + 3) >> 2;
  if (part * 3 > size) return false;
  const s1 = p + 6;
  const s2 = s1 + load<u16>(p);
  const s3 = s2 + load<u16>(p, 2);
  const s4 = s3 + load<u16>(p, 4);
  if (s4 > stop) return false;
  const e1: u32 = load<u8>(s2 - 1);
  const e2: u32 = load<u8>(s3 - 1);
  const e3: u32 = load<u8>(s4 - 1);
  const e4: u32 = load<u8>(stop - 1);
  if (s1 == s2 || s2 == s3 || s3 == s4 || s4 == stop || !e1 || !e2 || !e3 || !e4) return false;
  let p1 = s2 - 8;
  let p2 = s3 - 8;
  let p3 = s4 - 8;
  let p4 = stop - 8;
  let w1 = fresh(p1, clz(e1) - 23);
  let w2 = fresh(p2, clz(e2) - 23);
  let w3 = fresh(p3, clz(e3) - 23);
  let w4 = fresh(p4, clz(e4) - 23);
  let o1 = to;
  let o2 = o1 + part;
  let o3 = o2 + part;
  let o4 = o3 + part;
  // Five symbols take 55 bits at most. Damaged streams may run past their start: that is within the memory, and noticed in the end.
  for (const last = to + (size - part * 3) / 5 * 5; o1 < last; ) {
    w1 = symbol(w1, o1);
    w2 = symbol(w2, o2);
    w3 = symbol(w3, o3);
    w4 = symbol(w4, o4);
    w1 = symbol(w1, o1 + 1);
    w2 = symbol(w2, o2 + 1);
    w3 = symbol(w3, o3 + 1);
    w4 = symbol(w4, o4 + 1);
    w1 = symbol(w1, o1 + 2);
    w2 = symbol(w2, o2 + 2);
    w3 = symbol(w3, o3 + 2);
    w4 = symbol(w4, o4 + 2);
    w1 = symbol(w1, o1 + 3);
    w2 = symbol(w2, o2 + 3);
    w3 = symbol(w3, o3 + 3);
    w4 = symbol(w4, o4 + 3);
    w1 = symbol(w1, o1 + 4);
    w2 = symbol(w2, o2 + 4);
    w3 = symbol(w3, o3 + 4);
    w4 = symbol(w4, o4 + 4);
    o1 += 5;
    o2 += 5;
    o3 += 5;
    o4 += 5;
    const z1 = ctz(w1);
    p1 -= <usize>(z1 >> 3);
    w1 = fresh(p1, z1 & 7);
    const z2 = ctz(w2);
    p2 -= <usize>(z2 >> 3);
    w2 = fresh(p2, z2 & 7);
    const z3 = ctz(w3);
    p3 -= <usize>(z3 >> 3);
    w3 = fresh(p3, z3 & 7);
    const z4 = ctz(w4);
    p4 -= <usize>(z4 >> 3);
    w4 = fresh(p4, z4 & 7);
  }
  return (
    huffmanStream(s1, leftAt(s1, p1, w1), o1, to + part) &&
    huffmanStream(s2, leftAt(s2, p2, w2), o2, to + part * 2) &&
    huffmanStream(s3, leftAt(s3, p3, w3), o3, to + part * 3) &&
    huffmanStream(s4, leftAt(s4, p4, w4), o4, to + size)
  );
}

/** How many bits of a stream from `start` on are left when `word` came from the eight bytes at `at`. */
function leftAt(start: usize, at: usize, word: u64): i32 {
  return <i32>(at + 8 - start) * 8 - <i32>ctz(word);
}

/** Decodes the `left` bits of a stream of Huffman symbols to `to` and on, up to `stop`. */
function huffmanStream(start: usize, left: i32, to: usize, stop: usize): bool {
  for (; to < stop && left > 0; to++) {
    const entry: u32 = load<u16>(<usize>(bitsBelow(start, left) >> (64 - HUFFMAN_LOG)) << 1, HUFFMAN);
    store<u8>(to, entry >> 8);
    left -= entry & 255;
  }
  return to == stop && left == 0;
}

/** A frame begins: nothing of the one before it is known. */
export function startFrame(): void {
  if (!ready) {
    preset(LL_COUNTS, 36, 6, Kind.Run, LL_PRESET);
    preset(0, 53, 6, Kind.Match, ML_PRESET);
    preset(OF_COUNTS, 29, 5, Kind.Offset, OF_PRESET);
    for (let offset = 1; offset < 16; offset++) {
      store<u8>(SPREAD + offset, 16 - (16 % offset));
      for (let i = 0; i < 16; i++) store<u8>(SPREAD + (offset << 4) + i, i % offset);
    }
    ready = true;
  }
  llAt = mlAt = ofAt = 0;
  huffman = 0;
  r1 = 1;
  r2 = 4;
  r3 = 8;
}

/** Reads which table a block uses for one of its three codes: `at` and `log` go to `readAt` and the result. */
let tableAt: usize;
function tableFor(mode: i32, end: usize, kind: Kind, own: usize, preset: usize, presetLog: i32, before: usize, logBefore: i32, maxLog: i32, symbols: i32): i32 {
  tableAt = own;
  if (mode == 0) {
    tableAt = preset;
    return presetLog;
  }
  if (mode == 1) {
    const symbol: i32 = load<u8>(readTo++);
    if (symbol >= symbols) return -1;
    store<u32>(own, extraOf(kind, symbol));
    store<u32>(own, baseOf(kind, symbol), 4);
    return 0;
  }
  if (mode == 2) return readFse(readTo, end, maxLog, symbols, kind, own);
  tableAt = before;
  return before ? logBefore : -1;
}

/**
 * Unpacks the block of `size` bytes at `packedAt` to `out`. Copies may reach back to `first`, and the
 * output may not pass `room`, behind which 32 bytes more must be free. Gives where the output ends, or 0 for a damaged block.
 */
export function unpackBlock(size: u32, out: usize, first: usize, room: usize): usize {
  let p = packedAt;
  const end = p + size;
  // Bits past the start of a stream may be looked at, never used.
  store<u64>(end, 0);
  const h0: u32 = load<u8>(p);
  const kind = h0 & 3;
  const format = (h0 >> 2) & 3;
  let lit = LITERALS;
  let literals: u32;
  if (kind < 2) {
    if (format == 1) {
      literals = <u32>load<u16>(p) >> 4;
      p += 2;
    } else if (format == 3) {
      literals = (load<u32>(p) & 0xffffff) >> 4;
      p += 3;
    } else {
      literals = h0 >> 3;
      p += 1;
    }
    if (literals > BLOCK_MAX) return 0;
    if (kind == 0) {
      lit = p;
      p += literals;
    } else memory.fill(LITERALS, load<u8>(p++), literals);
  } else {
    const low = load<u64>(p);
    let packed: u32;
    if (format < 2) {
      literals = <u32>(low >> 4) & 0x3ff;
      packed = <u32>(low >> 14) & 0x3ff;
      p += 3;
    } else if (format == 2) {
      literals = <u32>(low >> 4) & 0x3fff;
      packed = <u32>(low >> 18) & 0x3fff;
      p += 4;
    } else {
      literals = <u32>(low >> 4) & 0x3ffff;
      packed = <u32>(low >> 22) & 0x3ffff;
      p += 5;
    }
    const stop = p + packed;
    if (literals > BLOCK_MAX || stop > end) return 0;
    if (kind == 2) {
      if (!readHuffman(p, stop)) return 0;
      p = readTo;
    } else if (!huffman) return 0;
    if (!(format == 0 ? huffmanStream(p, bitsIn(p, stop), LITERALS, LITERALS + literals) : fourStreams(p, stop, LITERALS, literals))) return 0;
    p = stop;
  }
  if (p >= end) return 0;
  const litEnd = lit + literals;

  let count: u32 = load<u8>(p++);
  if (count >= 128) {
    if (count == 255) {
      count = <u32>load<u16>(p) + 0x7f00;
      p += 2;
    } else count = ((count - 128) << 8) + load<u8>(p++);
  }
  if (count > 0) {
    const modes: i32 = load<u8>(p);
    readTo = p + 1;
    llLog = tableFor(modes >> 6, end, Kind.Run, LL, LL_PRESET, 6, llAt, llLog, 9, 36);
    if (llLog < 0) return 0;
    llAt = tableAt;
    ofLog = tableFor((modes >> 4) & 3, end, Kind.Offset, OF, OF_PRESET, 5, ofAt, ofLog, 8, 32);
    if (ofLog < 0) return 0;
    ofAt = tableAt;
    mlLog = tableFor((modes >> 2) & 3, end, Kind.Match, ML, ML_PRESET, 6, mlAt, mlLog, 9, 53);
    if (mlLog < 0) return 0;
    mlAt = tableAt;
    p = readTo;
    if (p >= end) return 0;
    const ll = llAt;
    const off = ofAt;
    const ml = mlAt;
    let left = bitsIn(p, end);
    if (left < llLog + ofLog + mlLog) return 0;
    let word = bitsBelow(p, left);
    let sl = top(word, llLog);
    word <<= llLog;
    let so = top(word, ofLog);
    word <<= ofLog;
    let sm = top(word, mlLog);
    left -= llLog + ofLog + mlLog;
    let a = r1;
    let b = r2;
    let c = r3;
    for (let i = count; i > 0; i--) {
      // An entry's lowest bits say how many bits to take, which is all that a shift looks at.
      const el = load<u64>(ll + (<usize>sl << 3));
      const eo = load<u64>(off + (<usize>so << 3));
      const em = load<u64>(ml + (<usize>sm << 3));
      // The offset's extra bits come first, then the match length's, then the literal length's.
      const extras = (<u32>eo & 255) + (<u32>em & 255) + (<u32>el & 255);
      if (left < <i32>extras) return 0;
      word = bitsBelow(p, left);
      const raw = <u32>(eo >> 32) + top(word, <u32>eo & 255);
      word <<= eo;
      if (extras > 57) word = bitsBelow(p, left - (<i32>eo & 255));
      const length = <u32>(em >> 32) + top(word, <u32>em & 255);
      word <<= em;
      const run = <u32>(el >> 32) + top(word, <u32>el & 255);
      word <<= el;
      left -= extras;
      // Then each state takes the bits that lead to its next one, except after the last sequence.
      if (i > 1) {
        const sb = (<u32>el >> 8) & 255;
        const tb = (<u32>em >> 8) & 255;
        const ub = (<u32>eo >> 8) & 255;
        const next = sb + tb + ub;
        if (left < <i32>next) return 0;
        if (extras + next > 57) word = bitsBelow(p, left);
        sl = (<u32>el >>> 16) + top(word, sb);
        word <<= sb;
        sm = (<u32>em >>> 16) + top(word, tb);
        word <<= tb;
        so = (<u32>eo >>> 16) + top(word, ub);
        left -= next;
      }
      let offset: u32;
      if (raw > 3) {
        offset = raw - 3;
        c = b;
        b = a;
        a = offset;
      } else {
        // The three offsets used last can be named again; without literals the names shift by one.
        const pick = raw + (run == 0 ? 1 : 0);
        if (pick == 1) offset = a;
        else {
          offset = pick == 2 ? b : pick == 3 ? c : a - 1;
          if (pick != 2) c = b;
          b = a;
          a = offset;
        }
      }
      if (<usize>run > litEnd - lit || offset == 0 || <usize>offset > out + run - first || <u64>out + run + length > <u64>room) return 0;
      // Copies run on for up to 31 bytes past their end: what they spill is written over next. Most are of 16 bytes or fewer.
      v128.store(out, v128.load(lit));
      if (run > 16) for (let i: usize = 16; i < run; i += 16) v128.store(out + i, v128.load(lit + i));
      out += run;
      lit += run;
      const from = out - offset;
      if (offset >= 16) {
        v128.store(out, v128.load(from));
        for (let i: usize = 16; i < length; i += 32) {
          v128.store(out + i, v128.load(from + i));
          v128.store(out + i, v128.load(from + i, 16), 16);
        }
      } else {
        const repeated = i8x16.swizzle(v128.load(from), v128.load(SPREAD + (<usize>offset << 4)));
        const step: usize = load<u8>(SPREAD + offset);
        for (let i: usize = 0; i < length; i += step) v128.store(out + i, repeated);
      }
      out += length;
    }
    if (left != 0) return 0;
    r1 = a;
    r2 = b;
    r3 = c;
  }
  // Literals no sequence asked for end the block.
  if (<u64>out + (litEnd - lit) > <u64>room) return 0;
  memory.copy(out, lit, litEnd - lit);
  return out + (litEnd - lit);
}

// ---- pictures ----

// @ts-ignore: decorator
@inline
function stirred(mixed: v128, at: usize): v128 {
  mixed = i32x4.mul(v128.xor(mixed, v128.load(at)), i32x4(0x01000193, 0x5bd1e995, 0x1b873593, 0x2545f491));
  return v128.xor(mixed, i32x4.shr_u(mixed, 15));
}

/** Four numbers at `to` that tell the `length` bytes at `from` (16 at least) from any others, to find a picture that is there twice. */
export function fingerprint(from: usize, length: usize, to: usize): void {
  // Four rows of numbers in turns, as each multiplication has to wait for the one before it in its row.
  let a = i32x4.splat(length as i32), b = a, c = a, d = a;
  const end = from + length;
  for (; from + 64 <= end; from += 64) {
    a = stirred(a, from);
    b = stirred(b, from + 16);
    c = stirred(c, from + 32);
    d = stirred(d, from + 48);
  }
  for (; from + 16 <= end; from += 16) a = stirred(a, from);
  let mixed = stirred(a, end - 16);
  mixed = i32x4.mul(v128.xor(mixed, b), i32x4.splat(0x1b873593));
  mixed = i32x4.mul(v128.xor(v128.xor(mixed, i32x4.shr_u(mixed, 13)), c), i32x4.splat(0x5bd1e995));
  mixed = i32x4.mul(v128.xor(v128.xor(mixed, i32x4.shr_u(mixed, 15)), d), i32x4.splat(0x2545f491));
  v128.store(to, mixed);
}

/**
 * Averages `rows` rows of `width` pixels at `from` into one row at `to`, `by` pixels to one. `see` is
 * where the transparency lies when the file keeps it apart, else 0; `woven` says that it follows each pixel's colours.
 */
export function averageRows(from: usize, see: usize, woven: bool, width: u32, rows: u32, by: u32, channels: u32, to: usize): void {
  const pace = channels + (woven ? 1 : 0);
  const clear = woven || see != 0;
  const line = width * pace;
  const pairs = channels == 4 && !woven && by == 2 && rows == 2;
  for (let x: u32 = 0; x < width; x += by) {
    const wide = min(by, width - x);
    if (pairs && wide == 2) {
      // By far the most: four pixels in inks that are all solid, or none of them there.
      const cover: u32 = see ? <u32>load<u16>(see + x) | (<u32>load<u16>(see + width + x) << 16) : 0xffffffff;
      if (cover == 0 || cover == 0xffffffff) {
        const at = from + x * 4;
        const two = i16x8.add(v128.load8x8_u(at), v128.load8x8_u(at + line));
        const one = i16x8.shr_u(i16x8.add(i16x8.add(two, i64x2.shuffle(two, two, 1, 1)), i16x8.splat(2)), 2);
        store<u32>(to, i32x4.extract_lane(i8x16.narrow_i16x8_u(one, one), 0) & cover);
        if (see) store<u8>(to, <u8>cover, 4);
        to += see ? 5 : 4;
        continue;
      }
    }
    const count = rows * wide;
    let sum = i32x4.splat(0);
    let weight: u32 = 0;
    if (channels == 4 && !clear) {
      for (let y: u32 = 0; y < rows; y++) {
        let at = from + y * line + x * 4;
        let pairs = i16x8.splat(0);
        let i: u32 = 0;
        for (; i + 4 <= wide; i += 4, at += 16) {
          const four = v128.load(at);
          pairs = i16x8.add(pairs, i16x8.add(i16x8.extend_low_i8x16_u(four), i16x8.extend_high_i8x16_u(four)));
        }
        for (; i + 2 <= wide; i += 2, at += 8) pairs = i16x8.add(pairs, v128.load8x8_u(at));
        if (i < wide) pairs = i16x8.add(pairs, i16x8.extend_low_i8x16_u(v128.load32_zero(at)));
        sum = i32x4.add(sum, i32x4.add(i32x4.extend_low_i16x8_u(pairs), i32x4.extend_high_i16x8_u(pairs)));
      }
      weight = count;
    } else {
      for (let y: u32 = 0; y < rows; y++) {
        let at = from + y * line + x * pace;
        let seen = see + y * width + x;
        for (let i: u32 = 0; i < wide; i++, at += pace, seen++) {
          const w: u32 = clear ? load<u8>(woven ? at + channels : seen) : 1;
          if (w == 0) continue;
          weight += w;
          const pixel = channels == 1 ? i32x4.splat(load<u8>(at)) : i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(at)));
          sum = i32x4.add(sum, i32x4.mul(pixel, i32x4.splat(w)));
        }
      }
    }
    const step = channels + (clear ? 1 : 0);
    if (weight == 0) {
      for (let c: u32 = 0; c < step; c++) store<u8>(to + c, 0);
    } else {
      const over = f64x2.splat(weight);
      const half = f64x2.splat(0.5);
      const low = i32x4.trunc_sat_f64x2_u_zero(f64x2.add(f64x2.div(f64x2.convert_low_i32x4_u(sum), over), half));
      const high = i32x4.trunc_sat_f64x2_u_zero(f64x2.add(f64x2.div(f64x2.convert_low_i32x4_u(i8x16.shuffle(sum, sum, 8, 9, 10, 11, 12, 13, 14, 15, 8, 9, 10, 11, 12, 13, 14, 15)), over), half));
      store<u8>(to, i32x4.extract_lane(low, 0));
      if (channels > 1) {
        store<u8>(to, i32x4.extract_lane(low, 1), 1);
        store<u8>(to, i32x4.extract_lane(high, 0), 2);
        if (channels == 4) store<u8>(to, i32x4.extract_lane(high, 1), 3);
      }
      if (clear) store<u8>(to + channels, <u32>(<f64>weight / <f64>count + 0.5));
    }
    to += step;
  }
}
