/**
 * The loops of the kernel in plain TypeScript, for where a site's rules or an old browser rule WebAssembly out. Only there
 * is this part loaded, and `plainLoops` in `kernel.ts` hands it out. What `CanvasPainter` needs beside the canvas is here too.
 */
import { lookUp } from './color.js';
import type { GridPainter } from './mesh.js';
import { CELL, GRID, SIDES, SLOPES, VALUES, WORK } from './meshgrid.js';
import { weights, type Weights } from './meshflow.js';
import type { MeshPixels } from './meshrun.js';
import type { ProofOptions } from './proof.js';
import { ascii85 } from './ps/filters.js';
import type { Kept } from './reduce.js';
import type { Channels } from './scene.js';
import { laidOver } from './spots.js';
import { artBoxFrom, coverageOf, totalsFor, wordsOf, type Measured } from './summary.js';
import type { Coverage } from './protocol.js';
import type { Unpacker } from './zstd.js';

// ---- ASCII85 in comment lines ----

/** Each line begins with a `%` that is not part of the data. */
export function commented85(b: Uint8Array, from: number, to: number): Uint8Array {
  const packed = new Uint8Array(Math.max(0, to - from));
  let n = 0;
  for (let i = from; i < to; i++) if (b[i] !== 37 || (i > 0 && b[i - 1] !== 10 && b[i - 1] !== 13)) packed[n++] = b[i]!;
  return ascii85(packed.subarray(0, n)).data;
}

// ---- zstd (RFC 8878) ----

/** No block unpacks to more than this. */
const BLOCK_MAX = 1 << 17;
/** Copies shorter than this are quicker byte by byte than through the platform. */
const SHORT = 16;

const damaged = (): never => {
  throw new Error('zstd: damaged data');
};

/** Bits still to read when a stream of bits ends at `end`: its last byte holds a final 1 above the data. */
function bitsIn(b: Uint8Array, start: number, end: number): number {
  const last = end > start ? b[end - 1]! : 0;
  if (!last) damaged();
  return (end - start) * 8 - Math.clz32(last) + 23;
}

/**
 * The `n` bits (25 at most) below bit `left` of a stream that is read from its end towards
 * `start`. Bits past the start count as zeros, as the format requires.
 */
function peek(b: Uint8Array, start: number, left: number, n: number): number {
  if (left < n) return left <= 0 ? 0 : peek(b, start, left, left) << (n - left);
  const top = left - 1;
  const hi = start + (top >> 3);
  return ((b[hi - 3]! | (b[hi - 2]! << 8) | (b[hi - 1]! << 16) | (b[hi]! << 24)) >>> (25 + (top & 7) - n)) & ((1 << n) - 1);
}

/** What each state of an FSE table decodes to. */
interface Fse {
  log: number;
  /** For each state: where the next one starts in the high half, the bits to add to it, then the value's own extra bits. */
  step: Uint32Array;
  /** The value a state stands for, before its extra bits. */
  base: Uint32Array;
}

/** `counts`: how often each symbol occurs; -1 marks one that is rarer than once. A symbol decodes to `base` and `extra` bits. */
function buildFse(counts: readonly number[], log: number, base?: readonly number[], extra?: readonly number[]): Fse {
  const size = 1 << log;
  const symbol = new Uint8Array(size);
  const next = new Uint16Array(counts.length);
  let high = size - 1;
  counts.forEach((c, s) => {
    if (c === -1) {
      symbol[high--] = s;
      next[s] = 1;
    } else next[s] = c;
  });
  const stride = (size >> 1) + (size >> 3) + 3;
  let pos = 0;
  counts.forEach((c, s) => {
    for (let i = 0; i < c; i++) {
      symbol[pos] = s;
      do pos = (pos + stride) & (size - 1);
      while (pos > high);
    }
  });
  const table: Fse = { log, step: new Uint32Array(size), base: new Uint32Array(size) };
  for (let i = 0; i < size; i++) {
    const s = symbol[i]!;
    const x = next[s]!++;
    const bits = log - (31 - Math.clz32(x));
    table.step[i] = ((((x << bits) - size) << 16) | (bits << 8) | (extra ? extra[s]! : 0)) >>> 0;
    table.base[i] = base ? base[s]! : s;
  }
  return table;
}

/** A table written into the data: `symbols` is how many the alphabet has. */
function readFse(b: Uint8Array, at: number, maxLog: number, symbols: number, base?: readonly number[], extra?: readonly number[]): { table: Fse; end: number } {
  let bit = at * 8;
  const read = (n: number) => {
    const i = bit >> 3;
    const v = ((b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)) >>> (bit & 7)) & ((1 << n) - 1);
    bit += n;
    return v;
  };
  const log = read(4) + 5;
  if (log > maxLog) damaged();
  let remaining = (1 << log) + 1;
  const counts: number[] = [];
  while (remaining > 1 && counts.length <= symbols) {
    const n = 32 - Math.clz32(remaining);
    let v = read(n);
    const lower = (1 << (n - 1)) - 1;
    const threshold = (1 << n) - 1 - remaining;
    if ((v & lower) < threshold) {
      bit -= 1;
      v &= lower;
    } else if (v > lower) v -= threshold;
    const count = v - 1;
    counts.push(count);
    remaining -= Math.abs(count);
    if (count === 0) {
      let repeat: number;
      do {
        repeat = read(2);
        for (let i = 0; i < repeat; i++) counts.push(0);
      } while (repeat === 3 && counts.length <= symbols);
    }
  }
  if (remaining !== 1 || counts.length > symbols) damaged();
  return { table: buildFse(counts, log, base, extra), end: (bit + 7) >> 3 };
}

/** For every `log` bits of the stream: how many of them the next symbol takes, then the symbol. */
interface Huffman {
  log: number;
  table: Uint16Array;
}

function buildHuffman(weights: number[]): Huffman {
  let sum = 0;
  for (const w of weights) if (w) sum += 1 << (w - 1);
  const log = 32 - Math.clz32(sum);
  const rest = (1 << log) - sum;
  // The last symbol's weight is not written: it is what completes the table.
  if (!sum || log > 11 || rest & (rest - 1)) damaged();
  weights.push(32 - Math.clz32(rest));
  const table = new Uint16Array(1 << log);
  let at = 0;
  for (let w = 1; w <= log; w++) {
    const span = 1 << (w - 1);
    const bits = (log + 1 - w) << 8;
    for (let s = 0; s < weights.length; s++) {
      if (weights[s] !== w) continue;
      table.fill(bits | s, at, at + span);
      at += span;
    }
  }
  return { log, table };
}

function readHuffman(b: Uint8Array, at: number): { huffman: Huffman; end: number } {
  const head = b[at++]!;
  const weights: number[] = [];
  if (head >= 128) {
    const n = head - 127;
    for (let i = 0; i < n; i++) weights.push(i & 1 ? b[at + (i >> 1)]! & 15 : b[at + (i >> 1)]! >> 4);
    return { huffman: buildHuffman(weights), end: at + ((n + 1) >> 1) };
  }
  const end = at + head;
  const { table: t, end: start } = readFse(b, at, 6, 256);
  let left = bitsIn(b, start, end);
  // Two states take turns; each gives a weight and then needs fresh bits.
  let a = peek(b, start, left, t.log);
  left -= t.log;
  let z = peek(b, start, left, t.log);
  left -= t.log;
  while (weights.length < 255) {
    weights.push(t.base[a]!);
    const bits = (t.step[a]! >> 8) & 255;
    if (left < bits) {
      weights.push(t.base[z]!);
      break;
    }
    a = (t.step[a]! >>> 16) + peek(b, start, left, bits);
    left -= bits;
    [a, z] = [z, a];
  }
  return { huffman: buildHuffman(weights), end };
}

/** Decodes one stream of Huffman symbols into `out[from, to)`. */
function huffmanStream(b: Uint8Array, start: number, end: number, { log, table }: Huffman, out: Uint8Array, from: number, to: number): void {
  let left = bitsIn(b, start, end);
  const shift = 32 - log;
  let i = from;
  // Twice a symbol's 11 bits at most fit in the 25 that one look at the stream gives.
  for (const last = to - 1; i < last && left >= 25;) {
    const top = left - 1;
    const hi = start + (top >> 3);
    let word = (b[hi - 3]! | (b[hi - 2]! << 8) | (b[hi - 1]! << 16) | (b[hi]! << 24)) << (7 - (top & 7));
    const first = table[word >>> shift]!;
    word <<= first >> 8;
    const second = table[word >>> shift]!;
    out[i++] = first;
    out[i++] = second;
    left -= (first >> 8) + (second >> 8);
  }
  for (; i < to; i++) {
    const entry = table[peek(b, start, left, log)]!;
    out[i] = entry;
    left -= entry >> 8;
  }
  if (left !== 0) damaged();
}

const baseline = (extra: readonly number[], first: number) => {
  let v = first;
  return extra.map((n) => {
    const at = v;
    v += 2 ** n;
    return at;
  });
};
const LL_BITS = [...Array<number>(16).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const ML_BITS = [...Array<number>(32).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const OF_BITS = Array.from({ length: 32 }, (_, code) => code);
const LL_BASE = baseline(LL_BITS, 0);
const ML_BASE = baseline(ML_BITS, 3);
const OF_BASE = OF_BITS.map((code) => 2 ** code);

/** The three codes of a sequence: how the data writes each, and the table used when it writes none. */
const CODES = {
  ll: {
    maxLog: 9,
    base: LL_BASE,
    extra: LL_BITS,
    preset: [4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1],
    presetLog: 6,
  },
  of: {
    maxLog: 8,
    base: OF_BASE,
    extra: OF_BITS,
    preset: [1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1],
    presetLog: 5,
  },
  ml: { maxLog: 9, base: ML_BASE, extra: ML_BITS, preset: [1, 4, 3, 2, 2, 2, 2, 2, 2, ...Array<number>(37).fill(1), -1, -1, -1, -1, -1, -1, -1], presetLog: 6 },
} as const;
type Code = keyof typeof CODES;
const PRESET = {
  ll: buildFse(CODES.ll.preset, CODES.ll.presetLog, LL_BASE, LL_BITS),
  of: buildFse(CODES.of.preset, CODES.of.presetLog, OF_BASE, OF_BITS),
  ml: buildFse(CODES.ml.preset, CODES.ml.presetLog, ML_BASE, ML_BITS),
};

/** `room` makes the place for so many bytes. */
export function plainUnpacker(bytes: number, room: (bytes: number) => Uint8Array): Unpacker {
  const scratch = new Uint8Array(BLOCK_MAX);
  let known: Known = { repeats: new Uint32Array(3) };
  return {
    out: room(bytes),
    grow(more) {
      const larger = room(more);
      larger.set(this.out);
      this.out = larger;
    },
    frame: () => void (known = { repeats: new Uint32Array([1, 4, 8]) }),
    save: () => ({ ...known, repeats: known.repeats.slice() }),
    load: (saved) => void (known = { ...(saved as Known), repeats: (saved as Known).repeats.slice() }),
    fingerprint(start, end) {
      let [a, z] = [end - start, 0];
      for (let i = start; i < end; i++) {
        a = Math.imul(a ^ this.out[i]!, 0x01000193);
        z = Math.imul(z ^ this.out[i]! ^ (z >>> 15), 0x5bd1e995);
      }
      return `${a},${z}`;
    },
    block(b, p, end, n) {
      return block(b, p, end, this.out, n, known, scratch);
    },
  };
}

/** What a block may use of those before it in its frame: their tables and the three offsets used last. */
interface Known {
  huffman?: Huffman;
  ll?: Fse;
  of?: Fse;
  ml?: Fse;
  repeats: Uint32Array;
}

/** Unpacks one compressed block into `out` at `n`; gives back where the output now ends. */
function block(b: Uint8Array, p: number, end: number, out: Uint8Array, n: number, tables: Known, scratch: Uint8Array): number {
  const { repeats } = tables;
  // Literals: the bytes that sequences copy from, in order.
  const h0 = b[p]!;
  const kind = h0 & 3;
  const format = (h0 >> 2) & 3;
  let literals = scratch;
  let lit = 0;
  let size: number;
  if (kind < 2) {
    if (format === 1) {
      size = (h0 >> 4) | (b[p + 1]! << 4);
      p += 2;
    } else if (format === 3) {
      size = (h0 >> 4) | (b[p + 1]! << 4) | (b[p + 2]! << 12);
      p += 3;
    } else {
      size = h0 >> 3;
      p += 1;
    }
    if (size > BLOCK_MAX) damaged();
    if (kind === 0) {
      // Plain literals are used where they lie.
      literals = b;
      lit = p;
      p += size;
    } else scratch.fill(b[p++]!, 0, size);
  } else {
    const low = (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;
    let packed: number;
    if (format < 2) {
      size = (low >>> 4) & 0x3ff;
      packed = (low >>> 14) & 0x3ff;
      p += 3;
    } else if (format === 2) {
      size = (low >>> 4) & 0x3fff;
      packed = low >>> 18;
      p += 4;
    } else {
      size = (low >>> 4) & 0x3ffff;
      packed = (low >>> 22) | (b[p + 4]! << 10);
      p += 5;
    }
    const stop = p + packed;
    if (size > BLOCK_MAX || stop > end) damaged();
    if (kind === 2) {
      const read = readHuffman(b, p);
      tables.huffman = read.huffman;
      p = read.end;
    }
    const huffman = tables.huffman ?? damaged();
    if (format === 0) huffmanStream(b, p, stop, huffman, scratch, 0, size);
    else {
      // Four streams of equal length, the last taking what is left.
      const part = (size + 3) >> 2;
      let at = p + 6;
      for (let i = 0; i < 4; i++) {
        const next = i < 3 ? at + (b[p + i * 2]! | (b[p + i * 2 + 1]! << 8)) : stop;
        if (next > stop) damaged();
        huffmanStream(b, at, next, huffman, scratch, Math.min(size, i * part), i < 3 ? Math.min(size, (i + 1) * part) : size);
        at = next;
      }
    }
    p = stop;
  }
  if (p >= end) damaged();
  const litEnd = lit + size;

  // Sequences: so many literals, then a copy of what was written `offset` bytes back.
  let count = b[p++]!;
  if (count >= 128) {
    if (count === 255) {
      count = (b[p]! | (b[p + 1]! << 8)) + 0x7f00;
      p += 2;
    } else count = ((count - 128) << 8) + b[p++]!;
  }
  if (count > 0) {
    const modes = b[p++]!;
    const table = (code: Code, mode: number): Fse => {
      const { maxLog, base, extra } = CODES[code];
      if (mode === 0) return PRESET[code];
      if (mode === 1) {
        const symbol = b[p++]!;
        if (symbol >= base.length) damaged();
        return { log: 0, step: Uint32Array.of(extra[symbol]!), base: Uint32Array.of(base[symbol]!) };
      }
      if (mode === 2) {
        const read = readFse(b, p, maxLog, base.length, base, extra);
        p = read.end;
        return read.table;
      }
      return tables[code] ?? damaged();
    };
    const ll = (tables.ll = table('ll', modes >> 6));
    const of = (tables.of = table('of', (modes >> 4) & 3));
    const ml = (tables.ml = table('ml', (modes >> 2) & 3));
    if (p >= end) damaged();
    const [llStep, ofStep, mlStep] = [ll.step, of.step, ml.step];
    const [llBase, ofBase, mlBase] = [ll.base, of.base, ml.base];
    let left = bitsIn(b, p, end);
    let sl = peek(b, p, left, ll.log);
    left -= ll.log;
    let so = peek(b, p, left, of.log);
    left -= of.log;
    let sm = peek(b, p, left, ml.log);
    left -= ml.log;
    let r1 = repeats[0]!;
    let r2 = repeats[1]!;
    let r3 = repeats[2]!;
    const room = out.length;
    for (let i = count; i > 0; i--) {
      const el = llStep[sl]!;
      const eo = ofStep[so]!;
      const em = mlStep[sm]!;
      let raw = ofBase[so]!;
      let length = mlBase[sm]!;
      let run = llBase[sl]!;
      // The offset's extra bits come first, then the match length's, then the literal length's.
      const ob = eo & 255;
      const mb = em & 255;
      const lb = el & 255;
      const extras = ob + mb + lb;
      if (extras <= 25) {
        // Nearly always they fit in one look at the stream: 25 bits from the top of `word`.
        const top = left - 1;
        const hi = p + (top >> 3);
        let word = (b[hi - 3]! | (b[hi - 2]! << 8) | (b[hi - 1]! << 16) | (b[hi]! << 24)) << (7 - (top & 7));
        raw += (word >>> 1) >>> (31 - ob);
        word <<= ob;
        length += (word >>> 1) >>> (31 - mb);
        word <<= mb;
        run += (word >>> 1) >>> (31 - lb);
      } else {
        raw += ob > 25 ? peek(b, p, left, ob - 16) * 65536 + peek(b, p, left - ob + 16, 16) : peek(b, p, left, ob);
        length += peek(b, p, left - ob, mb);
        run += peek(b, p, left - ob - mb, lb);
      }
      left -= extras;
      // Then each state takes the bits that lead to its next one, except after the last sequence.
      if (i > 1) {
        const sb = (el >> 8) & 255;
        const tb = (em >> 8) & 255;
        const ub = (eo >> 8) & 255;
        if (sb + tb + ub <= 25) {
          const top = left - 1;
          const hi = p + (top >> 3);
          let word = (b[hi - 3]! | (b[hi - 2]! << 8) | (b[hi - 1]! << 16) | (b[hi]! << 24)) << (7 - (top & 7));
          sl = (el >>> 16) + ((word >>> 1) >>> (31 - sb));
          word <<= sb;
          sm = (em >>> 16) + ((word >>> 1) >>> (31 - tb));
          word <<= tb;
          so = (eo >>> 16) + ((word >>> 1) >>> (31 - ub));
        } else {
          sl = (el >>> 16) + peek(b, p, left, sb);
          sm = (em >>> 16) + peek(b, p, left - sb, tb);
          so = (eo >>> 16) + peek(b, p, left - sb - tb, ub);
        }
        left -= sb + tb + ub;
      }
      let offset: number;
      if (raw > 3) {
        offset = raw - 3;
        r3 = r2;
        r2 = r1;
        r1 = offset;
      } else {
        // The three offsets used last can be named again; without literals the names shift by one.
        const pick = raw + (run === 0 ? 1 : 0);
        if (pick === 1) offset = r1;
        else {
          offset = pick === 2 ? r2 : pick === 3 ? r3 : r1 - 1;
          if (pick !== 2) r3 = r2;
          r2 = r1;
          r1 = offset;
        }
      }
      let from = n + run - offset;
      if (left < 0 || lit + run > litEnd || from < 0 || offset === 0 || n + run + length > room) damaged();
      if (run < SHORT) for (const stop = n + run; n < stop;) out[n++] = literals[lit++]!;
      else {
        out.set(literals.subarray(lit, lit + run), n);
        n += run;
        lit += run;
      }
      if (length < SHORT) {
        // In order, four at a time: a short copy may still reach into itself.
        const stop = n + length;
        for (const four = stop - 3; n < four; n += 4, from += 4) {
          out[n] = out[from]!;
          out[n + 1] = out[from + 1]!;
          out[n + 2] = out[from + 2]!;
          out[n + 3] = out[from + 3]!;
        }
        while (n < stop) out[n++] = out[from++]!;
      } else {
        // A copy that reaches into itself repeats what it has just written, so it grows by doubling.
        let done = Math.min(offset, length);
        out.copyWithin(n, from, from + done);
        while (done < length) {
          const more = Math.min(done, length - done);
          out.copyWithin(n + done, n, n + more);
          done += more;
        }
        n += length;
      }
    }
    if (left !== 0) damaged();
    repeats[0] = r1;
    repeats[1] = r2;
    repeats[2] = r3;
  }
  // Literals no sequence asked for end the block.
  if (n + litEnd - lit > out.length) damaged();
  out.set(literals.subarray(lit, litEnd), n);
  return n + litEnd - lit;
}

// ---- pictures ----

export function average(picture: Kept, by: number, out: Uint8Array): void {
  const { samples, sheer, alpha, channels } = picture;
  /** From one pixel to the next in what is read, and in what is made. */
  const pace = channels + (alpha && !sheer ? 1 : 0);
  const step = channels + (alpha ? 1 : 0);
  const [width, height] = [Math.ceil(picture.width / by), Math.ceil(picture.height / by)];
  const row = width * step;
  const sums = new Float64Array(row);
  const shift = Math.log2(by);
  for (let y = 0, to = 0; y < height; y++, to += row) {
    const rows = Math.min(by, picture.height - y * by);
    sums.fill(0);
    let i = y * by * picture.width;
    for (let j = 0; j < rows; j++) {
      for (let x = 0; x < picture.width; x++, i++) {
        const p = i * pace;
        const at = (x >> shift) * step;
        const weight = sheer ? sheer[i]! : alpha ? samples[p + channels]! : 1;
        if (weight === 0) continue;
        sums[at] = sums[at]! + samples[p]! * weight;
        if (channels > 1) {
          sums[at + 1] = sums[at + 1]! + samples[p + 1]! * weight;
          sums[at + 2] = sums[at + 2]! + samples[p + 2]! * weight;
          if (channels === 4) sums[at + 3] = sums[at + 3]! + samples[p + 3]! * weight;
        }
        if (alpha) sums[at + channels] = sums[at + channels]! + weight;
      }
    }
    for (let x = 0; x < width; x++) {
      const at = x * step;
      const count = rows * Math.min(by, picture.width - x * by);
      const weight = alpha ? sums[at + channels]! : count;
      if (!weight) continue;
      for (let c = 0; c < channels; c++) out[to + at + c] = sums[at + c]! / weight + 0.5;
      if (alpha) out[to + at + channels] = weight / count + 0.5;
    }
  }
}

// ---- meshes ----

/** The same with each pixel as one number, which is much quicker to write: red in the lowest byte, as every browser's computer has it. */
interface Pixels {
  cmy: Uint32Array;
  k: Uint32Array;
  width: number;
  height: number;
  rows?: Int32Array;
}
const level = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0);

const work = new Float64Array(WORK);
const grid = new Float64Array(GRID);
/** Paints patches on `out`. */
export function painter(out: MeshPixels): GridPainter {
  const pixels: Pixels = { cmy: wordsOf(out.cmy), k: wordsOf(out.k), width: out.width, height: out.height, ...(out.rows && { rows: out.rows }) };
  return {
    work,
    grid,
    fill: fillGrid,
    paint(n) {
      const row = (n + 1) * CELL;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = j * row + i * CELL;
          triangle(grid, a, a + CELL, a + row, [false, i === 0, j === 0], pixels);
          triangle(grid, a + CELL, a + row + CELL, a + row, [j === n - 1, false, i === n - 1], pixels);
        }
      }
    },
  };
}

/** Works out the corners of the grid. `sloped`: the colours run by their slopes, else straight. */
function fillGrid(n: number, sloped: boolean, additive: boolean): void {
  const way = (t: number): Weights => (sloped ? weights(t) : [1 - t, t, 0, 0]);
  const across = Array.from({ length: n + 1 }, (_, i) => way(i / n));
  /** For each channel, what its value takes from the four weights across. The same all along a row. */
  const row = new Float64Array(20);
  let g = 0;
  for (let j = 0; j <= n; j++) {
    const v = j / n;
    const [v0, v1, v2, v3] = across[j]!;
    for (let k = 0; k < 5; k++) {
      const c = VALUES + k;
      const s = SLOPES + k;
      row[k] = v0 * work[c]! + v1 * work[c + 15]!;
      row[k + 5] = v0 * work[c + 5]! + v1 * work[c + 10]!;
      if (!sloped) continue;
      row[k] = row[k]! + (v2 * work[s + 30]! + v3 * work[s + 35]!);
      row[k + 5] = row[k + 5]! + (v2 * work[s + 10]! + v3 * work[s + 15]!);
      row[k + 10] = v0 * work[s]! + v1 * work[s + 20]! + (v2 * work[s + 40]! + v3 * work[s + 55]!);
      row[k + 15] = v0 * work[s + 5]! + v1 * work[s + 25]! + (v2 * work[s + 45]! + v3 * work[s + 50]!);
    }
    for (let i = 0; i <= n; i++, g += CELL) {
      const u = i / n;
      for (let a = 0; a < 2; a++) {
        const flat = (1 - v) * ((1 - u) * work[a]! + u * work[6 + a]!) + v * ((1 - u) * work[18 + a]! + u * work[12 + a]!);
        const [bottom, top] = [work[SIDES + i * 8 + a]!, work[SIDES + i * 8 + 2 + a]!];
        const [left, right] = [work[SIDES + j * 8 + 4 + a]!, work[SIDES + j * 8 + 6 + a]!];
        grid[g + a] = (1 - v) * bottom + v * top + (1 - u) * left + u * right - flat;
      }
      const [u0, u1, u2, u3] = across[i]!;
      for (let k = 0; k < 5; k++) {
        const value = u0 * row[k]! + u1 * row[k + 5]! + (u2 * row[k + 10]! + u3 * row[k + 15]!);
        grid[g + 2 + k] = 255 * (additive || k === 4 ? value : 1 - value);
      }
    }
  }
}

/** Half a level, and a hair more: a colour that lies between two levels all over must not flicker between them. */
const HALF = 0.5 + 1e-9;
/** Neighbours share edges; a hair of overlap keeps pinholes out. */
const SLACK = 1e-3;
/** How far a patch reaches past its own sides, in pixels, and for no more than what part of a triangle's height: `kernel/paint.ts` tells why. */
const REACH = 0.25;
const FARTHEST = 0.25;

/**
 * Paints one triangle. Most are a few pixels large, so what can be worked out once for all its rows is. `rim`: for each
 * of its corners, whether the side across from it is a side of the patch.
 */
function triangle(g: Float64Array, a: number, b: number, c: number, rim: readonly [boolean, boolean, boolean], out: Pixels): void {
  const ax = g[a]!;
  const ay = g[a + 1]!;
  const bx = g[b]! - ax;
  const by = g[b + 1]! - ay;
  const cx = g[c]! - ax;
  const cy = g[c + 1]! - ay;
  const area = bx * cy - cx * by;
  if (area < 1e-9 && area > -1e-9) return;
  const { cmy, k, width, rows } = out;
  const atRim = rim[0] || rim[1] || rim[2];
  const reachOver = (x: number, y: number) => Math.min(FARTHEST, (REACH * Math.hypot(x, y)) / Math.abs(area));
  // How far below zero the weight of each corner may go, and how far above one: past a tip no farther than past a side.
  const [overA, overB, overC] = atRim ? [reachOver(cx - bx, cy - by), reachOver(cx, cy), reachOver(bx, by)] : [0, 0, 0];
  const [slackA, slackB, slackC] = [rim[0] ? -overA : -SLACK, rim[1] ? -overB : -SLACK, rim[2] ? -overC : -SLACK];
  const left = Math.max(0, Math.floor(ax + Math.min(0, bx, cx) - 0.5));
  const right = Math.min(width - 1, Math.ceil(ax + Math.max(0, bx, cx) - 0.5));
  const [x0, x1] = [left + 0.5 - ax, right + 0.5 - ax];
  const [above, below] = [Math.min(0, by, cy), Math.max(0, by, cy)];
  const hair = atRim ? REACH : (below - above) * 2 * SLACK + 1e-9;
  let y0 = Math.max(0, Math.ceil(ay + above - 0.5 - hair));
  let y1 = Math.min(out.height - 1, Math.floor(ay + below - 0.5 + hair));
  if (rows) {
    while (y0 <= y1 && (rows[y0 * 2]! > right || rows[y0 * 2 + 1]! <= left)) y0++;
    while (y0 <= y1 && (rows[y1 * 2]! > right || rows[y1 * 2 + 1]! <= left)) y1--;
  }
  if (y1 < y0 || x1 < x0) return;
  const over = 1 / area;
  const stepB = cy * over;
  const stepC = -by * over;
  const stepA = -stepB - stepC;
  const [perA, perB, perC] = [1 / stepA, 1 / stepB, 1 / stepC];
  const [downB, downC] = [-cx * over, bx * over];
  // Every value runs on evenly: from corner a, so much for a pixel to the right and so much for one down.
  const a0 = g[a + 2]!;
  const a1 = g[a + 3]!;
  const a2 = g[a + 4]!;
  const a3 = g[a + 5]!;
  const a4 = g[a + 6]!;
  const [b0, b1, b2, b3, b4] = [g[b + 2]! - a0, g[b + 3]! - a1, g[b + 4]! - a2, g[b + 5]! - a3, g[b + 6]! - a4];
  const [e0, e1, e2, e3, e4] = [g[c + 2]! - a0, g[c + 3]! - a1, g[c + 4]! - a2, g[c + 5]! - a3, g[c + 6]! - a4];
  const [d0, d1, d2, d3, d4] = [stepB * b0 + stepC * e0, stepB * b1 + stepC * e1, stepB * b2 + stepC * e2, stepB * b3 + stepC * e3, stepB * b4 + stepC * e4];
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    const rowB = downB * py;
    const rowC = downC * py;
    // The stretch of the row where all three weights are high enough, measured from corner a.
    let low = x0;
    let high = x1;
    /** Keeps to where a weight, `weight` at corner a's column and `step` more for each pixel, is above `least` and below `most`. False where that is nowhere. */
    const keep = (weight: number, step: number, per: number, least: number, most: number): boolean => {
      if (step === 0) return weight >= least;
      const [from, to] = [(least - weight) * per, atRim ? (most - weight) * per : step * Infinity];
      low = Math.max(low, step > 0 ? from : to);
      high = Math.min(high, step > 0 ? to : from);
      return true;
    };
    if (!keep(1 - rowB - rowC, stepA, perA, slackA, 1 + overA) || !keep(rowB, stepB, perB, slackB, 1 + overB) || !keep(rowC, stepC, perC, slackC, 1 + overC))
      continue;
    let x = Math.ceil(low + ax - 0.5 - 1e-9);
    let end = Math.floor(high + ax - 0.5) + 1;
    if (rows) {
      x = Math.max(x, rows[y * 2]!);
      end = Math.min(end, rows[y * 2 + 1]!);
    }
    if (end <= x) continue;
    const px = x + 0.5 - ax;
    const wb = rowB + px * stepB;
    const wc = rowC + px * stepC;
    // Half a level more, as whole numbers are cut off below.
    let c0 = a0 + wb * b0 + wc * e0 + HALF;
    let c1 = a1 + wb * b1 + wc * e1 + HALF;
    let c2 = a2 + wb * b2 + wc * e2 + HALF;
    let c3 = a3 + wb * b3 + wc * e3 + HALF;
    let c4 = a4 + wb * b4 + wc * e4 + HALF;
    for (let i = y * width + x, stop = y * width + end; i < stop; i++) {
      const alpha = level(c4) << 24;
      cmy[i] = alpha | (level(c2) << 16) | (level(c1) << 8) | level(c0);
      k[i] = alpha | (level(c3) * 0x010101);
      c0 += d0;
      c1 += d1;
      c2 += d2;
      c3 += d3;
      c4 += d4;
    }
  }
}

// ---- plates ----

/**
 * Ink amounts of one pixel, 0–1, from unpremultiplied plate data: three from the first
 * plate and black from the second. A canvas of named inks is read as a first plate.
 */
export function inkAt(cmy: ArrayLike<number>, k: ArrayLike<number> | undefined, i = 0): [number, number, number, number] {
  const a = cmy[i + 3]! / 255;
  const ink = (v: number, alpha: number) => (1 - v / 255) * alpha;
  return [ink(cmy[i]!, a), ink(cmy[i + 1]!, a), ink(cmy[i + 2]!, a), k ? ink(k[i]!, k[i + 3]! / 255) : 0];
}

type Plate = Uint8ClampedArray;
/** Paper that nothing covers, or that is painted white. */
const isBare = (word: number) => word === 0xffffffff || word >>> 24 === 0;

/** `named`: the canvases of named inks, three inks each, which add to the total like any other plate. */
export function coverageFrom(cmy: Uint8ClampedArray, k: Uint8ClampedArray, named: readonly Uint8ClampedArray[] = []): Coverage {
  const totals = new Uint32Array(totalsFor(named.length));
  const [colours, black, others] = [wordsOf(cmy), wordsOf(k), named.map(wordsOf)];
  /** The three inks of a canvas together, 0–3. */
  const inks = (word: number) => {
    const alpha = (word >>> 24) / 255;
    return (1 - (word & 255) / 255) * alpha + (1 - ((word >> 8) & 255) / 255) * alpha + (1 - ((word >> 16) & 255) / 255) * alpha;
  };
  /** Neighbours are mostly alike, so the last answer is kept. */
  let [lastColour, lastBlack, last] = [0, 0, 0];
  for (let i = 0; i < colours.length; i++) {
    const [colour, dark] = [colours[i]!, black[i]!];
    if (colour !== lastColour || dark !== lastBlack) {
      [lastColour, lastBlack] = [colour, dark];
      last = isBare(colour) && isBare(dark) ? 0 : inks(colour) + (1 - (dark & 255) / 255) * ((dark >>> 24) / 255);
    }
    let sum = last;
    for (const canvas of others) if (!isBare(canvas[i]!)) sum += inks(canvas[i]!);
    totals[Math.round(sum * 100)]!++;
  }
  return coverageOf(totals);
}

export function measure(plates: readonly Uint8ClampedArray[], width: number, height: number): Measured {
  const [cmy, k, ...named] = plates;
  const art = artBoxFrom(plates, width, height);
  return { ...(k && { coverage: coverageFrom(cmy!, k, named) }), ...(art && { art }) };
}

/** Writes how the plates look on screen over the first of them: the light of cyan, magenta and yellow, that of black, then of three named inks each. */
export function proofPixels(plates: readonly Plate[], table: Uint8Array, spots: readonly Channels[], options: ProofOptions): void {
  const [cmy, k, ...named] = plates as [Plate, Plate, ...Plate[]];
  const words = plates.map((plate) => new Uint32Array(plate.buffer, plate.byteOffset, plate.length / 4));
  const out = words[0]!;
  const limit = options.inkLimit ?? 0;
  let was = 0;
  for (let i = 0; i < out.length; i++) {
    // Neighbours are mostly alike: what they share is worked out once.
    const pixel = out[i]!;
    if (i && pixel === was && words.every((plate, p) => !p || plate[i] === plate[i - 1])) {
      out[i] = out[i - 1]!;
      continue;
    }
    was = pixel;
    const at = i * 4;
    const ink = inkAt(cmy, k, at);
    let total = ink[0] + ink[1] + ink[2] + ink[3];
    const seen: [number, number, number, number] = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) if (options.plates[c] !== false) seen[c] = ink[c]!;
    spots.forEach((look, n) => {
      const amount = inkAt(named[Math.floor(n / 3)]!, undefined, at)[n % 3]!;
      total += amount;
      if (amount && options.plates[4 + n] !== false) look.forEach((v, c) => (seen[c] = laidOver(seen[c]!, v * amount)));
    });
    cmy.set(limit ? overLimit(lookUp(table, seen), total * 100, limit) : lookUp(table, seen), at);
    cmy[at + 3] = 255;
  }
}

/** What is above the ink limit in orange to red, and the rest in pale grey. */
function overLimit([r, g, b]: readonly [number, number, number], total: number, limit: number): number[] {
  if (total <= limit) {
    const grey = Math.round((r * 0.3 + g * 0.59 + b * 0.11) * 0.45 + 255 * 0.55);
    return [grey, grey, grey];
  }
  const t = Math.min(1, (total - limit) / 40);
  const over = t * t * (3 - 2 * t);
  return [1 + (0.87 - 1) * over, 0.62 + (0.07 - 0.62) * over, 0.1 + (0.16 - 0.1) * over].map((v) => Math.round(v * 255));
}

/** Where a bundler put this file. */
export const address = import.meta.url;
