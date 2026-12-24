/**
 * The loops that take the longest, compiled to WebAssembly by `pnpm kernel`: unpacking zstd, averaging
 * pictures, painting the triangles of a mesh and turning plates into screen colours. Each does what its
 * namesake in `src/zstd.ts`, `src/reduce.ts`, `src/mesh.ts` and `src/proof.ts` does, and those take over
 * where a site does not allow WebAssembly. Addresses are bytes in the memory the page hands in.
 */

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
export let huffmanLog: i32;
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
  let to = HUFFMAN;
  for (let w = 1; w <= log; w++) {
    for (let s = 0; s < count; s++) {
      if (load<u8>(WEIGHTS + s) != w) continue;
      const entry: u16 = <u16>(((log + 1 - w) << 8) | s);
      for (const stop = to + (<usize>2 << (w - 1)); to < stop; to += 2) store<u16>(to, entry);
    }
  }
  huffmanLog = log;
  readTo = end;
  return true;
}

/** Decodes five symbols, which take 11 bits at most each and so fit in one look at the stream. Gives the bits they took. */
// @ts-ignore: decorator
@inline
function fiveSymbols(start: usize, left: i32, to: usize, shift: u64): i32 {
  let word = bitsBelow(start, left);
  const a: u32 = load<u16>(HUFFMAN + (<usize>(word >> shift) << 1));
  word <<= a >> 8;
  const b: u32 = load<u16>(HUFFMAN + (<usize>(word >> shift) << 1));
  word <<= b >> 8;
  const c: u32 = load<u16>(HUFFMAN + (<usize>(word >> shift) << 1));
  word <<= c >> 8;
  const d: u32 = load<u16>(HUFFMAN + (<usize>(word >> shift) << 1));
  word <<= d >> 8;
  const e: u32 = load<u16>(HUFFMAN + (<usize>(word >> shift) << 1));
  store<u8>(to, a);
  store<u8>(to, b, 1);
  store<u8>(to, c, 2);
  store<u8>(to, d, 3);
  store<u8>(to, e, 4);
  return (a >> 8) + (b >> 8) + (c >> 8) + (d >> 8) + (e >> 8);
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
  let l1 = bitsIn(s1, s2);
  let l2 = bitsIn(s2, s3);
  let l3 = bitsIn(s3, s4);
  let l4 = bitsIn(s4, stop);
  const shift: u64 = 64 - huffmanLog;
  let i: u32 = 0;
  for (const last = size - part * 3; i + 5 <= last && l1 >= 57 && l2 >= 57 && l3 >= 57 && l4 >= 57; i += 5) {
    l1 -= fiveSymbols(s1, l1, to + i, shift);
    l2 -= fiveSymbols(s2, l2, to + part + i, shift);
    l3 -= fiveSymbols(s3, l3, to + part * 2 + i, shift);
    l4 -= fiveSymbols(s4, l4, to + part * 3 + i, shift);
  }
  return (
    huffmanStream(s1, l1, to + i, to + part) &&
    huffmanStream(s2, l2, to + part + i, to + part * 2) &&
    huffmanStream(s3, l3, to + part * 2 + i, to + part * 3) &&
    huffmanStream(s4, l4, to + part * 3 + i, to + size)
  );
}

/** Decodes the `left` bits of a stream of Huffman symbols to `to` and on, up to `stop`. */
function huffmanStream(start: usize, left: i32, to: usize, stop: usize): bool {
  if (left < 0) return false;
  const shift: u64 = 64 - huffmanLog;
  for (; to + 5 <= stop && left >= 57; to += 5) left -= fiveSymbols(start, left, to, shift);
  for (; to < stop; to++) {
    if (left <= 0) return false;
    const entry: u32 = load<u16>(HUFFMAN + (<usize>(bitsBelow(start, left) >> shift) << 1));
    store<u8>(to, entry);
    left -= entry >> 8;
  }
  return left == 0;
}

/** A frame begins: nothing of the one before it is known. */
export function startFrame(): void {
  if (!ready) {
    preset(LL_COUNTS, 36, 6, Kind.Run, LL_PRESET);
    preset(0, 53, 6, Kind.Match, ML_PRESET);
    preset(OF_COUNTS, 29, 5, Kind.Offset, OF_PRESET);
    ready = true;
  }
  llAt = mlAt = ofAt = 0;
  huffmanLog = 0;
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
    } else if (!huffmanLog) return 0;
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
    let word = left ? bitsBelow(p, left) : 0;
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
      const el = load<u32>(ll + (<usize>sl << 3));
      const eo = load<u32>(off + (<usize>so << 3));
      const em = load<u32>(ml + (<usize>sm << 3));
      let raw = load<u32>(off + (<usize>so << 3), 4);
      let length = load<u32>(ml + (<usize>sm << 3), 4);
      let run = load<u32>(ll + (<usize>sl << 3), 4);
      // The offset's extra bits come first, then the match length's, then the literal length's.
      const ob = eo & 255;
      const mb = em & 255;
      const lb = el & 255;
      const extras = ob + mb + lb;
      if (left < <i32>extras) return 0;
      word = left ? bitsBelow(p, left) : 0;
      raw += top(word, ob);
      word <<= ob;
      if (extras > 57) word = bitsBelow(p, left - ob);
      length += top(word, mb);
      word <<= mb;
      run += top(word, lb);
      word <<= lb;
      left -= extras;
      // Then each state takes the bits that lead to its next one, except after the last sequence.
      if (i > 1) {
        const sb = (el >> 8) & 255;
        const tb = (em >> 8) & 255;
        const ub = (eo >> 8) & 255;
        const next = sb + tb + ub;
        if (left < <i32>next) return 0;
        if (extras + next > 57) word = bitsBelow(p, left);
        sl = (el >>> 16) + top(word, sb);
        word <<= sb;
        sm = (em >>> 16) + top(word, tb);
        word <<= tb;
        so = (eo >>> 16) + top(word, ub);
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
      // Copies run on for up to 15 bytes past their end: what they spill is written over next.
      for (let i: usize = 0; i < run; i += 16) v128.store(out + i, v128.load(lit + i));
      out += run;
      lit += run;
      const from = out - offset;
      if (offset >= 16) for (let i: usize = 0; i < length; i += 16) v128.store(out + i, v128.load(from + i));
      else if (offset >= 8) for (let i: usize = 0; i < length; i += 8) store<u64>(out + i, load<u64>(from + i));
      else if (offset == 1) memory.fill(out, load<u8>(from), length);
      else for (let i: usize = 0; i < length; i++) store<u8>(out + i, load<u8>(from + i));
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
  for (let x: u32 = 0; x < width; x += by) {
    const wide = min(by, width - x);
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

// ---- meshes ----

const SLACK: f64 = -1e-3;
const HALF: f64 = 0.5 + 1e-9;
const CELL: usize = 7 * 8;

/** Places in the numbers a patch's grid is worked out from: see `Work` in `src/mesh.ts`. */
const SIDES: usize = 24 * 8;
const VALUES: usize = SIDES + 129 * 8 * 8;
const SLOPES: usize = VALUES + 20 * 8;

/** Works out the corners of the grid. `sloped`: the colours run by their slopes, else straight. */
export function fillGrid(work: usize, grid: usize, n: u32, sloped: bool, additive: bool): void {
  const one = f64x2.splat(1);
  const zero = f64x2.splat(0);
  const full = f64x2.splat(255);
  const p0 = v128.load(work);
  const p1 = v128.load(work + 48);
  const p2 = v128.load(work + 96);
  const p3 = v128.load(work + 144);
  for (let j: u32 = 0; j <= n; j++) {
    const v = <f64>j / <f64>n;
    const t2 = v * v;
    const t3 = v * v * v;
    const end = sloped ? 3 * t2 - 2 * t3 : v;
    const v0 = f64x2.splat(1 - end);
    const v1 = f64x2.splat(end);
    const v2 = f64x2.splat(t3 - 2 * t2 + v);
    const v3 = f64x2.splat(t3 - t2);
    const up = f64x2.splat(v);
    const down = f64x2.splat(1 - v);
    const sideRow = work + SIDES + (<usize>j << 6);
    const left = v128.load(sideRow, 32);
    const right = v128.load(sideRow, 48);
    // What stays the same along the row: two channels side by side, then the fifth.
    let a0 = zero, a1 = zero, a2 = zero, a3 = zero;
    let b0 = zero, b1 = zero, b2 = zero, b3 = zero;
    let c0 = zero, c1 = zero, c2 = zero, c3 = zero;
    for (let pair: usize = 0; pair < 3; pair++) {
      const at = work + VALUES + pair * 16;
      const s = work + SLOPES + pair * 16;
      let k0 = f64x2.add(f64x2.mul(v0, v128.load(at)), f64x2.mul(v1, v128.load(at, 120)));
      let k1 = f64x2.add(f64x2.mul(v0, v128.load(at, 40)), f64x2.mul(v1, v128.load(at, 80)));
      let k2 = zero;
      let k3 = zero;
      if (sloped) {
        k0 = f64x2.add(k0, f64x2.add(f64x2.mul(v2, v128.load(s, 240)), f64x2.mul(v3, v128.load(s, 280))));
        k1 = f64x2.add(k1, f64x2.add(f64x2.mul(v2, v128.load(s, 80)), f64x2.mul(v3, v128.load(s, 120))));
        k2 = f64x2.add(f64x2.add(f64x2.mul(v0, v128.load(s)), f64x2.mul(v1, v128.load(s, 160))), f64x2.add(f64x2.mul(v2, v128.load(s, 320)), f64x2.mul(v3, v128.load(s, 440))));
        k3 = f64x2.add(f64x2.add(f64x2.mul(v0, v128.load(s, 40)), f64x2.mul(v1, v128.load(s, 200))), f64x2.add(f64x2.mul(v2, v128.load(s, 360)), f64x2.mul(v3, v128.load(s, 400))));
      }
      if (pair == 0) {
        a0 = k0, a1 = k1, a2 = k2, a3 = k3;
      } else if (pair == 1) {
        b0 = k0, b1 = k1, b2 = k2, b3 = k3;
      } else {
        c0 = k0, c1 = k1, c2 = k2, c3 = k3;
      }
    }
    for (let i: u32 = 0; i <= n; i++, grid += CELL) {
      const u = <f64>i / <f64>n;
      const across = f64x2.splat(u);
      const back = f64x2.splat(1 - u);
      const side = work + SIDES + (<usize>i << 6);
      const flat = f64x2.add(
        f64x2.mul(down, f64x2.add(f64x2.mul(back, p0), f64x2.mul(across, p1))),
        f64x2.mul(up, f64x2.add(f64x2.mul(back, p3), f64x2.mul(across, p2))),
      );
      const curved = f64x2.add(
        f64x2.add(f64x2.add(f64x2.mul(down, v128.load(side)), f64x2.mul(up, v128.load(side, 16))), f64x2.mul(back, left)),
        f64x2.mul(across, right),
      );
      v128.store(grid, f64x2.sub(curved, flat));
      const s2 = u * u;
      const s3 = u * u * u;
      const e = sloped ? 3 * s2 - 2 * s3 : u;
      const u0 = f64x2.splat(1 - e);
      const u1 = f64x2.splat(e);
      const u2 = f64x2.splat(s3 - 2 * s2 + u);
      const u3 = f64x2.splat(s3 - s2);
      let ab = f64x2.add(f64x2.add(f64x2.mul(u0, a0), f64x2.mul(u1, a1)), f64x2.add(f64x2.mul(u2, a2), f64x2.mul(u3, a3)));
      let cd = f64x2.add(f64x2.add(f64x2.mul(u0, b0), f64x2.mul(u1, b1)), f64x2.add(f64x2.mul(u2, b2), f64x2.mul(u3, b3)));
      const ef = f64x2.add(f64x2.add(f64x2.mul(u0, c0), f64x2.mul(u1, c1)), f64x2.add(f64x2.mul(u2, c2), f64x2.mul(u3, c3)));
      if (!additive) {
        ab = f64x2.sub(one, ab);
        cd = f64x2.sub(one, cd);
      }
      v128.store(grid, f64x2.mul(full, ab), 16);
      v128.store(grid, f64x2.mul(full, cd), 32);
      store<f64>(grid, 255 * f64x2.extract_lane(ef, 0), 48);
    }
  }
}

/**
 * Paints the triangles of a patch cut into `n` by `n` pieces, whose corners lie at `grid`: x, y, four
 * colours and how opaque. `rows`, when not 0, holds the first and last pixel wanted of each row.
 */
export function paintGrid(grid: usize, n: u32, cmy: usize, k: usize, width: i32, height: i32, rows: usize): void {
  const row = <usize>(n + 1) * CELL;
  for (let j: u32 = 0; j < n; j++) {
    for (let i: u32 = 0; i < n; i++) {
      const a = grid + <usize>j * row + <usize>i * CELL;
      triangle(a, a + CELL, a + row, cmy, k, width, height, rows);
      triangle(a + CELL, a + row + CELL, a + row, cmy, k, width, height, rows);
    }
  }
}

function triangle(a: usize, b: usize, c: usize, cmy: usize, k: usize, width: i32, height: i32, rows: usize): void {
  const ax = load<f64>(a);
  const ay = load<f64>(a, 8);
  const bx = load<f64>(b) - ax;
  const by = load<f64>(b, 8) - ay;
  const cx = load<f64>(c) - ax;
  const cy = load<f64>(c, 8) - ay;
  const area = bx * cy - cx * by;
  if (area < 1e-9 && area > -1e-9) return;
  const left = max(0, i32(Math.floor(ax + min(0, min(bx, cx)) - 0.5)));
  const right = min(width - 1, i32(Math.ceil(ax + max(0, max(bx, cx)) - 0.5)));
  const x0 = <f64>left + 0.5 - ax;
  const x1 = <f64>right + 0.5 - ax;
  const above: f64 = min(0, min(by, cy));
  const below: f64 = max(0, max(by, cy));
  const hair = (above - below) * 2 * SLACK + 1e-9;
  let y0 = max(0, i32(Math.ceil(ay + above - 0.5 - hair)));
  let y1 = min(height - 1, i32(Math.floor(ay + below - 0.5 + hair)));
  if (rows) {
    while (y0 <= y1 && (load<i32>(rows + (y0 << 3)) > right || load<i32>(rows + (y0 << 3), 4) <= left)) y0++;
    while (y0 <= y1 && (load<i32>(rows + (y1 << 3)) > right || load<i32>(rows + (y1 << 3), 4) <= left)) y1--;
  }
  if (y1 < y0 || x1 < x0) return;
  const over = 1 / area;
  const stepB = cy * over;
  const stepC = -by * over;
  const stepA = -stepB - stepC;
  const perA = 1 / stepA;
  const perB = 1 / stepB;
  const perC = 1 / stepC;
  const downB = -cx * over;
  const downC = bx * over;
  // Every value runs on evenly: from corner a, so much for a pixel to the right and so much for one down.
  const a01 = v128.load(a, 16);
  const a23 = v128.load(a, 32);
  const a4 = load<f64>(a, 48);
  const b01 = f64x2.sub(v128.load(b, 16), a01);
  const b23 = f64x2.sub(v128.load(b, 32), a23);
  const b4 = load<f64>(b, 48) - a4;
  const e01 = f64x2.sub(v128.load(c, 16), a01);
  const e23 = f64x2.sub(v128.load(c, 32), a23);
  const e4 = load<f64>(c, 48) - a4;
  const alongB = f64x2.splat(stepB);
  const alongC = f64x2.splat(stepC);
  const d01 = f64x2.add(f64x2.mul(alongB, b01), f64x2.mul(alongC, e01));
  const d23 = f64x2.add(f64x2.mul(alongB, b23), f64x2.mul(alongC, e23));
  const d4 = stepB * b4 + stepC * e4;
  const half = f64x2.splat(HALF);
  for (let y = y0; y <= y1; y++) {
    const py = <f64>y + 0.5 - ay;
    const rowB = downB * py;
    const rowC = downC * py;
    // The stretch of the row where all three weights are above zero, measured from corner a.
    let low = x0;
    let high = x1;
    const atA = (SLACK - 1 + rowB + rowC) * perA;
    if (stepA > 0) low = max(low, atA);
    else if (stepA < 0) high = min(high, atA);
    else if (1 - rowB - rowC < SLACK) continue;
    const atB = (SLACK - rowB) * perB;
    if (stepB > 0) low = max(low, atB);
    else if (stepB < 0) high = min(high, atB);
    else if (rowB < SLACK) continue;
    const atC = (SLACK - rowC) * perC;
    if (stepC > 0) low = max(low, atC);
    else if (stepC < 0) high = min(high, atC);
    else if (rowC < SLACK) continue;
    let x = i32(Math.ceil(low + ax - 0.5 - 1e-9));
    let end = i32(Math.floor(high + ax - 0.5)) + 1;
    if (rows) {
      x = max(x, load<i32>(rows + (y << 3)));
      end = min(end, load<i32>(rows + (y << 3), 4));
    }
    if (end <= x) continue;
    const px = <f64>x + 0.5 - ax;
    const wb = rowB + px * stepB;
    const wc = rowC + px * stepC;
    const shareB = f64x2.splat(wb);
    const shareC = f64x2.splat(wc);
    // Half a level more, as whole numbers are cut off below.
    let c01 = f64x2.add(f64x2.add(f64x2.add(a01, f64x2.mul(shareB, b01)), f64x2.mul(shareC, e01)), half);
    let c23 = f64x2.add(f64x2.add(f64x2.add(a23, f64x2.mul(shareB, b23)), f64x2.mul(shareC, e23)), half);
    let c4 = a4 + wb * b4 + wc * e4 + HALF;
    const start = <usize>(y * width) << 2;
    for (let i = start + (<usize>x << 2), stop = start + (<usize>end << 2); i < stop; i += 4) {
      // Four levels side by side; packing them into bytes also holds them between 0 and 255.
      const four = i8x16.shuffle(i32x4.trunc_sat_f64x2_s_zero(c01), i32x4.trunc_sat_f64x2_s_zero(c23), 0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23);
      const inks: u32 = i32x4.extract_lane(i8x16.narrow_i16x8_u(i16x8.narrow_i32x4_s(four, four), four), 0);
      const alpha: u32 = <u32>min(255, max(0, i32(c4))) << 24;
      store<u32>(cmy + i, alpha | (inks & 0xffffff));
      store<u32>(k + i, alpha | ((inks >>> 24) * 0x010101));
      c01 = f64x2.add(c01, d01);
      c23 = f64x2.add(c23, d23);
      c4 += d4;
    }
  }
}

// ---- plates to screen colours ----

/** How many bytes further the next step of an ink lies in the colour table, which has 17 of each: `TABLE_SIZE` in `src/color.ts`. */
const M_STEP: usize = 17 * 4;
const Y_STEP: usize = M_STEP * 17;
const K_STEP: usize = Y_STEP * 17;

/** Ink amounts 0 to 1 of a pixel, times its cover: paper adds the light that art does not cover. */
@inline
function inkOf(pixel: u32): v128 {
  const parts = f32x4.convert_i32x4_u(i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(i32x4.replace_lane(i32x4.splat(0), 0, pixel))));
  return f32x4.mul(f32x4.sub(f32x4.splat(255), parts), f32x4.splat(<f32>(pixel >>> 24) / 65025));
}

/** Between two entries of the table, both ends of a step of cyan at once. */
@inline
function between(a: v128, b: v128, part: v128): v128 {
  return i16x8.add(a, i16x8.q15mulr_sat_s(i16x8.sub(b, a), part));
}
@inline
function pairAt(at: usize): v128 {
  return i16x8.shl(v128.load8x8_u(at), 7);
}

/** The table's colour at `at`, blended towards the next step of each ink by its share there: red, green, blue and full cover. */
@inline
function blended(at: usize, c: v128, m: v128, y: v128, k: v128): u32 {
  const none = between(pairAt(at), pairAt(at + K_STEP), k);
  const magenta = between(pairAt(at + M_STEP), pairAt(at + M_STEP + K_STEP), k);
  const yellow = between(pairAt(at + Y_STEP), pairAt(at + Y_STEP + K_STEP), k);
  const both = between(pairAt(at + Y_STEP + M_STEP), pairAt(at + Y_STEP + M_STEP + K_STEP), k);
  const ends = between(between(none, yellow, y), between(magenta, both, y), m);
  const color = between(ends, i64x2.shuffle(ends, ends, 1, 1), c);
  const bytes = i16x8.shr_u(i16x8.add(color, i16x8.splat(64)), 7);
  return i32x4.extract_lane(i8x16.narrow_i16x8_u(bytes, bytes), 0) | 0xff000000;
}

/** For each of 256 amounts of ink, its share of the way to the next step of the table (2 bytes); then for each ink how far into the table its step lies (4 bytes). */
const PARTS: usize = 256 * 2;
function fillSteps(work: usize): void {
  for (let v: u32 = 0; v < 256; v++) {
    const step = min<u32>((v * 16) / 255, 15);
    store<u16>(work + (<usize>v << 1), <u16>(((v * 16 - step * 255) * 32767 + 127) / 255));
    let pace: u32 = 4;
    for (let c: usize = 0; c < 4; c++, pace *= 17) store<u32>(work + PARTS + ((c * 256 + v) << 2), step * pace);
  }
}
/** The colour of four amounts of ink in a byte each, cyan lowest. */
@inline
function ofBytes(table: usize, work: usize, ink: u32): u32 {
  const c: usize = ink & 255;
  const m: usize = (ink >> 8) & 255;
  const y: usize = (ink >> 16) & 255;
  const k: usize = ink >>> 24;
  const steps = work + PARTS;
  const at = table + load<u32>(steps + (c << 2)) + load<u32>(steps + (m << 2), 1024) + load<u32>(steps + (y << 2), 2048) + load<u32>(steps + (k << 2), 3072);
  return blended(at, v128.load16_splat(work + (c << 1)), v128.load16_splat(work + (m << 1)), v128.load16_splat(work + (y << 1)), v128.load16_splat(work + (k << 1)));
}
/** The same for amounts from 0 to 1. */
function ofParts(table: usize, ink: v128): u32 {
  const x = f32x4.mul(f32x4.min(f32x4.max(ink, f32x4.splat(0)), f32x4.splat(1)), f32x4.splat(16));
  const low = f32x4.min(f32x4.floor(x), f32x4.splat(15));
  const parts = i32x4.trunc_sat_f32x4_u(f32x4.mul(f32x4.sub(x, low), f32x4.splat(32767)));
  const step = i32x4.trunc_sat_f32x4_u(low);
  const at = ((<usize>i32x4.extract_lane(step, 3) * 17 + i32x4.extract_lane(step, 2)) * 17 + i32x4.extract_lane(step, 1)) * 17 + i32x4.extract_lane(step, 0);
  return blended(
    table + (at << 2),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 0)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 1)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 2)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 3)),
  );
}
/** The ink in the three colours of a pixel that is not solid, in a byte each. */
function thinned(pixel: u32): u32 {
  const cover = pixel >>> 24;
  let ink: u32 = 0;
  for (let at: u32 = 0; at < 24; at += 8) ink |= (((255 - ((pixel >> at) & 255)) * cover + 127) / 255) << at;
  return ink;
}
@inline
function bytesOf(pixel: u32): u32 {
  return pixel >>> 24 == 255 ? ~pixel & 0xffffff : thinned(pixel);
}

/** What is above the ink limit in orange to red, and the rest in pale grey. */
function overLimit(color: u32, total: f32, limit: f32): u32 {
  if (total <= limit) {
    const grey = <u32>((<f32>(color & 255) * 0.3 + <f32>((color >> 8) & 255) * 0.59 + <f32>((color >> 16) & 255) * 0.11) * 0.45 + 255 * 0.55 + 0.5);
    return 0xff000000 | (grey << 16) | (grey << 8) | grey;
  }
  const t = min<f32>(1, (total - limit) / 40);
  const over = t * t * (3 - 2 * t);
  return 0xff000000 | (levelAt(0.1, 0.16, over) << 16) | (levelAt(0.62, 0.07, over) << 8) | levelAt(1, 0.87, over);
}
function levelAt(from: f32, to: f32, part: f32): u32 {
  return <u32>((from + (to - from) * part) * 255 + 0.5);
}

/**
 * `count` pixels of plates as they look on screen, written over the first plate. The plates lie behind
 * each other from `plates` on, `count` pixels each: the light of cyan, magenta and yellow, that of black,
 * then `canvases` of three named inks each. `looks`: four numbers for each named ink, the press inks it
 * looks like. `shown`: which press inks to show, a byte of 255 or 0 for each. `limit`: the ink limit in
 * percent, or 0. `work`: 4608 bytes of room.
 */
export function proofPixels(plates: usize, count: u32, canvases: u32, table: usize, looks: usize, shown: u32, limit: f32, work: usize): void {
  const next = <usize>count << 2;
  const bytes = canvases == 0 && limit == 0;
  const on = i32x4.ne(v128.and(i32x4.splat(shown), i32x4(255, 0xff00, 0xff0000, 0xff000000)), i32x4.splat(0));
  const one = f32x4.splat(1);
  if (bytes) fillSteps(work);
  let color: u32 = 0;
  for (let i: u32 = 0; i < count; i++, plates += 4) {
    // Neighbours are mostly alike: what they share is worked out once, and looked for four at a time.
    if (i > 0) {
      while (i + 4 <= count && !v128.any_true(v128.xor(v128.load(plates), i32x4.splat(was))) && fourAlike(plates + next, next, canvases)) {
        v128.store(plates, i32x4.splat(color));
        plates += 16;
        i += 4;
      }
      if (i == count) break;
      if (load<u32>(plates) == was && oneAlike(plates + next, next, canvases)) {
        store<u32>(plates, color);
        continue;
      }
    }
    was = load<u32>(plates);
    if (bytes) {
      color = ofBytes(table, work, (bytesOf(was) | (bytesOf(load<u32>(plates + next)) << 24)) & shown);
      store<u32>(plates, color);
      continue;
    }
    let ink = f32x4.replace_lane(inkOf(was), 3, f32x4.extract_lane(inkOf(load<u32>(plates + next)), 0));
    let total: f32 = f32x4.extract_lane(ink, 0) + f32x4.extract_lane(ink, 1) + f32x4.extract_lane(ink, 2) + f32x4.extract_lane(ink, 3);
    ink = v128.and(ink, on);
    for (let c: usize = 0; c < <usize>canvases; c++) {
      const pixel = load<u32>(plates + (c + 2) * next);
      if (pixel >>> 24 == 0) continue;
      const named = inkOf(pixel);
      const look = looks + c * 48;
      total += f32x4.extract_lane(named, 0) + f32x4.extract_lane(named, 1) + f32x4.extract_lane(named, 2);
      let left = f32x4.sub(one, ink);
      left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look), f32x4.splat(f32x4.extract_lane(named, 0)))));
      left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look + 16), f32x4.splat(f32x4.extract_lane(named, 1)))));
      left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look + 32), f32x4.splat(f32x4.extract_lane(named, 2)))));
      ink = f32x4.sub(one, left);
    }
    color = ofParts(table, ink);
    if (limit > 0) color = overLimit(color, total * 100, limit);
    store<u32>(plates, color);
  }
}
/** Whether a pixel shows on paper: painted white is paper too, and so is what hardly covers it. */
@inline
function shows(pixel: u32): bool {
  return pixel != 0xffffffff && pixel >>> 24 >= 8;
}
@inline
function showsAt(at: usize, next: usize, canvases: u32): bool {
  for (let p: u32 = 0; p < canvases + 2; p++, at += next) if (shows(load<u32>(at))) return true;
  return false;
}
/** The three inks of a pixel together, 0 to 3. */
@inline
function inksOf(pixel: u32): f64 {
  const cover = <f64>(pixel >>> 24) / 255;
  return (1 - <f64>(pixel & 255) / 255) * cover + (1 - <f64>((pixel >> 8) & 255) / 255) * cover + (1 - <f64>((pixel >> 16) & 255) / 255) * cover;
}

/**
 * Counts the pixels of `rows` rows by their total ink in whole percent, in the numbers at `totals`. The
 * plates lie as for `proofPixels` and stay as they are. `box`: the first and the last column that show
 * anything but paper, then the first and the last such row; `top` is the number of the first row here.
 */
export function countInk(plates: usize, width: u32, rows: u32, canvases: u32, totals: usize, box: usize, top: u32): void {
  const next = (<usize>width * rows) << 2;
  let slot = totals;
  let same: u32 = 0;
  for (let y: u32 = 0; y < rows; y++) {
    const row = plates + ((<usize>y * width) << 2);
    let first: u32 = width;
    let last: u32 = 0;
    let shown = false;
    for (let x: u32 = 0; x < width; x++) {
      const at = row + (<usize>x << 2);
      if (x > 0) {
        // Neighbours are mostly alike, on every plate.
        const from = x;
        while (x + 4 <= width && !v128.any_true(v128.xor(v128.load(row + (<usize>x << 2)), i32x4.splat(load<u32>(at - 4)))) && fourAlike(row + (<usize>x << 2) + next, next, canvases)) x += 4;
        same += x - from;
        if (x > from) {
          if (shown) last = x - 1;
          x--;
          continue;
        }
        if (load<u32>(at) == load<u32>(at - 4) && oneAlike(at + next, next, canvases)) {
          same++;
          if (shown) last = x;
          continue;
        }
      }
      store<u32>(slot, load<u32>(slot) + same);
      let sum: f64 = inksOf(load<u32>(at));
      const dark = load<u32>(at + next);
      sum += (1 - <f64>(dark & 255) / 255) * (<f64>(dark >>> 24) / 255);
      for (let c: usize = 0; c < <usize>canvases; c++) sum += inksOf(load<u32>(at + (c + 2) * next));
      slot = totals + (<usize>(<u32>(sum * 100 + 0.5)) << 2);
      same = 1;
      shown = showsAt(at, next, canvases);
      if (shown) {
        first = min(first, x);
        last = x;
      }
    }
    if (first == width) continue;
    store<u32>(box, min(load<u32>(box), first));
    store<u32>(box, max(load<u32>(box, 4), last), 4);
    store<u32>(box, min(load<u32>(box, 8), top + y), 8);
    store<u32>(box, top + y, 12);
  }
  store<u32>(slot, load<u32>(slot) + same);
}
/** Whether the pixels at `at` are as the one before them, on the plate of black and on those of named inks. */
@inline
function fourAlike(at: usize, next: usize, canvases: u32): bool {
  for (let c: u32 = 0; c <= canvases; c++, at += next) if (v128.any_true(v128.xor(v128.load(at), i32x4.splat(load<u32>(at - 4))))) return false;
  return true;
}
@inline
function oneAlike(at: usize, next: usize, canvases: u32): bool {
  for (let c: u32 = 0; c <= canvases; c++, at += next) if (load<u32>(at) != load<u32>(at - 4)) return false;
  return true;
}
/** The last pixel of the first plate, which its colour has taken the place of. */
let was: u32 = 0;
