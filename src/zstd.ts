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
import { FRAME, lendKernel, plainLoops, startKernel, type Kernel } from './kernel.js';
import { TooMuchWork } from './ps/limits.js';

const MAGIC = 0xfd2fb528;
/** No block unpacks to more than this. */
const BLOCK_MAX = 1 << 17;
const damaged = (): never => {
  throw new Error('zstd: damaged data');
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
export interface Unpacker {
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
/** Data up to this size leaves its memory to the next design. */
const LENDS = 1 << 21;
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
    const kernel = plain ? undefined : size <= LENDS ? lendKernel() : startKernel();
    const start = Math.min(most, ahead, Math.max(BLOCK_MAX * 2, size * 4, (from?.tail.length ?? 0) * 2));
    this.to = kernel ? kernelUnpacker(start, kernel) : plainLoops().plainUnpacker(start, room);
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
    while (!this.over && part.length) {
      // What was left is only joined with what completes it, and the rest is read where it lies.
      const missing = this.held ? Math.max(1, this.needs - this.held) : part.length;
      const whole = part.length >= missing;
      const next = part.subarray(0, missing);
      part = part.subarray(next.length);
      if (whole) {
        const b = joined([...this.rest, next]);
        this.rest = [];
        this.held = 0;
        this.keep(b.subarray(this.read(b, false)));
      } else this.keep(next);
    }
  }

  /** Holds on to what is not read yet. It is a copy, as whoever gave it may let go of it or use its place again. */
  private keep(part: Uint8Array): void {
    if (part.length) this.rest.push(part.slice());
    this.held += part.length;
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
