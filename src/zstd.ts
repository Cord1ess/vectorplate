/**
 * Zstandard decoder (RFC 8878). Illustrator 2020 and later compress their native
 * data with it, and browsers have no built-in decoder everywhere yet.
 * Dictionaries are not supported: Illustrator does not use them.
 *
 * The input may come in parts, which are let go of as they are unpacked. Illustrator does not
 * say how large its data is, so the room for the output grows with what comes out. Blocks are
 * unpacked by the compiled kernel where it can run, and else by the same steps in TypeScript.
 */
import { joined } from './bytes.js';
import { FRAME, startKernel, type Kernel } from './kernel.js';
import { TooMuchWork } from './ps/limits.js';

const MAGIC = 0xfd2fb528;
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

interface Frame {
  /** Where the first block starts. */
  blocks: number;
  /** The unpacked size, when the frame states it. */
  size?: number;
  /** How far back its blocks may copy from. */
  window: number;
  checksum: boolean;
}

const windowOf = (frame: Frame) => Math.max(BLOCK_MAX * 2, frame.window);

/** Reads a frame's header, or nothing when `p` is not at a frame. */
function frameAt(b: Uint8Array, p: number): Frame | undefined {
  if (p + 6 > b.length || (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0 !== MAGIC) return undefined;
  const desc = b[p + 4]!;
  const single = (desc >> 5) & 1;
  let at = p + 5 + (single ? 0 : 1);
  const idBytes = [0, 1, 2, 4][desc & 3]!;
  for (let i = 0; i < idBytes; i++) if (b[at + i]) throw new Error('zstd: dictionaries are not supported');
  at += idBytes;
  const sizeBytes = [single, 2, 4, 8][desc >> 6]!;
  let size: number | undefined;
  if (sizeBytes) {
    size = 0;
    for (let i = sizeBytes - 1; i >= 0; i--) size = size * 256 + b[at + i]!;
    if (sizeBytes === 2) size += 256;
  }
  const exponent = b[p + 5]!;
  const window = single ? (size ?? Infinity) : 2 ** (10 + (exponent >> 3)) * (1 + (exponent & 7) / 8);
  return { blocks: at + sizeBytes, window, checksum: (desc & 4) !== 0, ...(size !== undefined && { size }) };
}

/** A frame that carries no data, which a reader skips: its length, or nothing when `p` is not at one. */
const skippable = (b: Uint8Array, p: number): number | undefined =>
  p + 8 <= b.length && (b[p]! & 0xf0) === 0x50 && b[p + 1] === 0x2a && b[p + 2] === 0x4d && b[p + 3] === 0x18
    ? 8 + ((b[p + 4]! | (b[p + 5]! << 8) | (b[p + 6]! << 16) | (b[p + 7]! << 24)) >>> 0)
    : undefined;

/** The header of the block at `p`, or nothing when it is not all there. A block of no known kind is an error. `length`: its data, as packed. */
function blockAt(b: Uint8Array, p: number): { last: boolean; type: number; size: number; length: number } | undefined {
  if (p + 3 > b.length) return undefined;
  const head = b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16);
  const type = (head >> 1) & 3;
  const size = head >> 3;
  if (type === 3 || size > BLOCK_MAX) damaged();
  return { last: (head & 1) === 1, type, size, length: type === 1 ? 1 : size };
}

const tooLarge = () => new TooMuchWork('The file unpacks to more than a browser can hold');

function room(bytes: number): Uint8Array {
  try {
    return new Uint8Array(bytes);
  } catch {
    throw tooLarge();
  }
}

/** Holds what is unpacked, and unpacks compressed blocks into it. */
interface Unpacker {
  out: Uint8Array;
  /** Makes `out` larger; what it holds stays. */
  grow(bytes: number): void;
  /** A frame begins, which knows nothing of the one before. */
  frame(): void;
  /** What the frame has said so far, and going on from that. */
  save(): unknown;
  load(saved: unknown): void;
  /** Tells what lies in `[start, end)` of the output from anything else. */
  fingerprint(start: number, end: number): string;
  /** Unpacks the block at `[p, end)` of `b` to `n` and gives where its output ends. */
  block(b: Uint8Array, p: number, end: number, n: number): number;
}

function plainUnpacker(bytes: number): Unpacker {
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

interface Saved {
  tables: Uint8Array;
  values: number[];
}

/** The kernel looks and writes up to so far past the end of the output. */
const SPILL = 64;

function kernelUnpacker(bytes: number, { calls, room: memory }: Kernel): Unpacker {
  const first = calls.freeAt.value;
  const packed = calls.packedAt.value;
  const tables = calls.literalsAt.value;
  const view = (bytes: number) => {
    try {
      return new Uint8Array(memory(first + bytes + SPILL), first, bytes);
    } catch {
      throw tooLarge();
    }
  };
  return {
    out: view(bytes),
    grow(more) {
      this.out = view(more);
    },
    frame: () => calls.startFrame(),
    save: (): Saved => ({ tables: new Uint8Array(memory(0), 0, tables).slice(), values: FRAME.map((name) => calls[name].value) }),
    load(saved) {
      const { tables: before, values } = saved as Saved;
      // Makes the tables that never change, as a frame of its own would.
      calls.startFrame();
      new Uint8Array(memory(0)).set(before);
      FRAME.forEach((name, i) => (calls[name].value = values[i]!));
    },
    fingerprint(start, end) {
      // The place for a packed block is free between blocks.
      calls.fingerprint(first + start, end - start, packed);
      return new Uint32Array(memory(0), packed, 4).join();
    },
    block(b, p, end, n) {
      new Uint8Array(this.out.buffer, packed).set(b.subarray(p, end));
      // A place past 2 GB comes back as a number below zero.
      return (calls.unpackBlock(end - p, first + n, first, first + this.out.length) >>> 0 || damaged()) - first;
    },
  };
}

/** The reader keeps places in the data as 32-bit numbers. */
const MOST = 2 ** 31 - 1;
/** The longest header of a frame. */
const HEADER = 18;

/** A place between two blocks of packed data, with all that is needed to unpack on from there. */
export interface ZstdMark {
  /** The packed bytes before it, and what they unpack to. */
  used: number;
  total: number;
  /** The last of the output before it, which blocks after it may copy from. */
  tail: Uint8Array;
  frame: Frame;
  known: unknown;
}

export interface ZstdOptions {
  /** Goes on from here: the first part is then the one that starts at `used`. */
  from?: ZstdMark;
  /** About how much packed data there will be, to make fitting room for what comes out. */
  size?: number;
  /** The most it may unpack to. */
  most?: number;
  /**
   * Of data that is cut off or damaged, give all that comes before the first block that cannot be read.
   * Nothing after such a block can be trusted, since each block builds on the ones before.
   */
  loose?: boolean;
  /** Leaves the kernel out. */
  plain?: boolean;
  /** Looks at the output after each block, and may take some of it back. */
  watcher?: { look(reader: ZstdReader): void };
  /** Room for the output is made ahead of need up to here, in bytes. */
  ahead?: number;
}

/** Unpacks data that comes in parts: each `push` as far as whole blocks have come. */
export class ZstdReader {
  private readonly most: number;
  private readonly size: number;
  private readonly loose: boolean;
  private readonly to: Unpacker;
  /** What came in and is not unpacked yet. */
  private rest: Uint8Array[] = [];
  private held = 0;
  /** How many bytes the next step takes, header and all. */
  private needs = 0;
  /** Bytes to pass over before anything else is read. */
  private skip = 0;
  private frame?: Frame;
  private started = false;
  /** What follows is not read: it is no packed data, or behind damage. */
  private over = false;
  /** Bytes unpacked, and the packed bytes they came from. */
  private n = 0;
  private used = 0;
  /** Bytes that were unpacked and taken back. */
  private taken = 0;
  private window = 0;
  private readonly watcher: ZstdOptions['watcher'];
  private readonly ahead: number;

  constructor({ size = 0, most = MOST, loose = false, plain = false, watcher, ahead = Infinity, from }: ZstdOptions = {}) {
    [this.size, this.most, this.loose, this.watcher, this.ahead] = [size, most, loose, watcher, ahead];
    const kernel = plain ? undefined : startKernel();
    const start = Math.min(most, ahead, Math.max(BLOCK_MAX * 2, size * 4, (from?.tail.length ?? 0) * 2));
    this.to = kernel ? kernelUnpacker(start, kernel) : plainUnpacker(start);
    if (!from) return;
    this.to.load(from.known);
    this.to.out.set(from.tail);
    this.started = true;
    this.frame = from.frame;
    this.window = windowOf(from.frame);
    [this.n, this.used, this.taken] = [from.tail.length, from.used, from.total - from.tail.length];
  }

  /** The output so far, in `bytes` up to `length`. */
  get bytes(): Uint8Array {
    return this.to.out;
  }
  get length(): number {
    return this.n;
  }
  /** How much was unpacked in all, with what was taken back. */
  get total(): number {
    return this.n + this.taken;
  }
  /** How much there will be in all, going by what came out so far for what went in. */
  get likely(): number {
    return this.used ? (this.total * this.size) / this.used : 0;
  }
  /** This place to go on from later, or nothing where a frame ends. */
  mark(): ZstdMark | undefined {
    const { frame, used, total, n } = this;
    return frame && { used, total, frame, known: this.to.save(), tail: this.to.out.slice(Math.max(0, n - this.window), n) };
  }
  /** Tells part of the output from any other. */
  fingerprint(start: number, end: number): string {
    return this.to.fingerprint(start, end);
  }
  canRewind(to: number): boolean {
    return to + this.window < this.n;
  }
  /** Puts the end of the output back to `to`. Behind it stays what later blocks may copy from, and the output goes on after that. */
  rewind(to: number): void {
    this.to.out.copyWithin(to, this.n - this.window, this.n);
    this.taken += this.n - (to + this.window);
    this.n = to + this.window;
  }

  push(part: Uint8Array): void {
    if (this.over || !part.length) return;
    this.held += part.length;
    // What stays is a copy, as whoever gave the part may let go of it or use its place again.
    if (this.held < this.needs) return void this.rest.push(part.slice());
    const b = joined([...this.rest, part]);
    const rest = b.slice(this.read(b, false));
    this.rest = [rest];
    this.held = rest.length;
  }

  /** All that was unpacked. The data ends here. */
  finish(): Uint8Array {
    if (!this.over) this.read(joined(this.rest), true);
    if (!this.started) throw new Error('zstd: not a zstd frame');
    return this.to.out.subarray(0, this.n);
  }

  /** Reads as much of `b` as is there in whole blocks and gives where that ends. `last`: nothing follows. */
  private read(b: Uint8Array, last: boolean): number {
    let p = 0;
    const from = this.used;
    try {
      for (; !this.over; this.used = from + p) {
        if (this.skip) {
          const passed = Math.min(this.skip, b.length - p);
          this.skip -= passed;
          p += passed;
          this.needs = 0;
          if (this.skip) break;
        }
        if (this.frame) {
          const block = blockAt(b, p);
          if (!block || p + 3 + block.length > b.length) {
            if (last) throw new Error('zstd: truncated');
            this.needs = block ? 3 + block.length : 3;
            break;
          }
          this.block(b, p + 3, block);
          p += 3 + block.length;
          this.used = from + p;
          if (block.last) {
            this.skip = this.frame.checksum ? 4 : 0;
            this.frame = undefined;
          }
          this.watcher?.look(this);
          continue;
        }
        this.needs = HEADER;
        if (p === b.length || (!last && b.length - p < HEADER)) break;
        const skip = skippable(b, p);
        this.frame = skip === undefined ? frameAt(b, p) : undefined;
        if (skip === undefined && !this.frame) this.over = true;
        else this.started = true;
        if (this.frame) {
          this.window = windowOf(this.frame);
          this.to.frame();
        }
        this.skip = skip ?? (this.frame ? this.frame.blocks - p : 0);
      }
    } catch (error) {
      if (error instanceof TooMuchWork || this.isFull()) throw tooLarge();
      if (!this.loose || !this.started) throw error;
      // What the blocks before the bad one unpacked to is sound: `n` only moves on after a whole block.
      this.over = true;
    }
    return p;
  }

  /** There is not room for any block, and there can be no more. */
  private isFull(): boolean {
    return this.to.out.length >= this.most && this.to.out.length - this.n < BLOCK_MAX;
  }

  private block(b: Uint8Array, p: number, { type, size, length }: { type: number; size: number; length: number }): void {
    const { to, n } = this;
    const want = n + (type === 2 ? BLOCK_MAX : size);
    if (want > to.out.length && to.out.length < this.most) {
      const likely = this.taken ? 0 : Math.min(this.ahead, this.likely * 1.05);
      to.grow(Math.min(this.most, Math.ceil(Math.max(want, to.out.length * (this.ahead < Infinity ? 1.1 : 1.25), likely))));
    }
    if (type === 2) this.n = to.block(b, p, p + length, n);
    else {
      if (n + size > to.out.length) damaged();
      if (type === 0) to.out.set(b.subarray(p, p + size), n);
      else to.out.fill(b[p]!, n, n + size);
      this.n += size;
    }
  }
}

/** Unpacks data that is all there. */
export function zstdDecode(b: Uint8Array, options: ZstdOptions = {}): Uint8Array {
  const reader = new ZstdReader({ size: b.length, ...options });
  reader.push(b);
  return reader.finish();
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
