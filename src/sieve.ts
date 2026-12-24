/**
 * Keeps the very large pictures of a design from filling the memory. It looks at the document while
 * that is unpacked, and puts each such picture down as the smaller copy the overview is drawn from:
 * the renderer averages pictures by the same steps, so the overview comes out the same. Where a closer
 * look needs more, the document is unpacked once more and that picture is taken from it.
 */
import { readArtboards } from './artboards.js';
import { indexOfBytes, lineStartOf, toLatin } from './bytes.js';
import { rasterBytes } from './pictures.js';
import { partOf, reduced, shownPart, type Part } from './reduce.js';
import type { ZstdMark, ZstdReader } from './zstd.js';

/** A picture whose samples stand in the document averaged, `by` × `by` to one, transparency woven in. */
export interface Shrunk {
  by: number;
  /** Where its samples start in the whole document, which tells it from every other. The same picture placed again has the place of the first. */
  at: number;
  /** Set when only this part of it is kept, as nothing else of it shows. */
  shown?: Part;
  /** The bytes its samples take now. */
  length: number;
  /** Where the document goes on behind them. */
  end: number;
}

/** Pictures of fewer bytes stay whole. */
const LARGE = 8 << 20;
/** The longest side of an overview that pictures stay sharp for, in pixels. */
const OVERVIEW = 2048;
/** Once the room is used up, no picture keeps more pixels than this. */
const FEW = 1 << 22;
/** A picture is never taken down further than this. */
const MOST_BY = 64;
/** How far ahead of the samples their sizes are looked for, and how far behind them the line that ends them. */
const HEAD = 4000;
const TAIL = 32;
/** While looking for a picture again, what has gone by is let go of in steps of this. */
const PASSED = 32 << 20;
/** Marks to unpack on from lie at least so far apart. Each holds a few megabytes. */
const APART = 64 << 20;
const BEGIN = '%%BeginData:';

interface Found {
  /** Where the samples start in the output. */
  start: number;
  need: number;
  inks: number;
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  see: boolean;
  /** Points between two pixels, along whichever side they lie closer. */
  pace: number;
}

/** What the lines before `%%BeginData:` at `i` say of the picture, when it is one of plain samples that can be averaged. */
function pictureAt(b: Uint8Array, i: number): Found | undefined {
  const head = toLatin(b.subarray(Math.max(0, i - HEAD), i));
  const from = head.lastIndexOf('%AI5_BeginRaster');
  const line = from < 0 ? undefined : [...head.slice(from).matchAll(/\[([^\]]*)\]\s+((?:-?[\d.]+\s+){9,})/g)].at(-1);
  if (!line) return undefined;
  const [a = 0, c = 0, d = 0, e = 0] = line[1]!.trim().split(/\s+/).map(Number);
  const shape = line[2]!.trim().split(/\s+/).map(Number);
  const [, , , , width = 0, height = 0, bits, channels, extra = 0, , plain, coloured] = shape;
  if (bits !== 8 || plain !== 1 || coloured || extra > 1 || (channels !== 1 && channels !== 3 && channels !== 4)) return undefined;
  const { inks, see } = rasterBytes(shape);
  let start = i;
  while (b[start] !== 10 && b[start] !== 13) start++;
  while (b[start] === 10 || b[start] === 13) start++;
  if (b[start] === 88 && b[start + 1] === 73) start += b[start + 2] === 13 && b[start + 3] === 10 ? 4 : 3;
  return { start, need: inks + see, inks, width, height, channels, see: see > 0, pace: Math.max(Math.hypot(a, c), Math.hypot(d, e)) };
}

/** The part of a picture that holds all that shows of it, when that is little of it. */
const shownOf = (b: Uint8Array, { start, inks, need, width, height, see }: Found): Part | undefined =>
  see ? shownPart(b.subarray(start + inks, start + need), width, height) : undefined;

function averaged(b: Uint8Array, { start, inks, need, width, height, channels, see }: Found, by: number, shown: Part | undefined): Uint8Array {
  const cut = (samples: Uint8Array, step: number) => (shown ? partOf(samples, width, step, shown) : samples);
  const samples = cut(b.subarray(start, start + inks), channels);
  const sheer = see ? cut(b.subarray(start + inks, start + need), 1) : undefined;
  return reduced({ width, height, ...shown, samples, channels, alpha: see, ...(sheer && { sheer }) }, by).samples;
}

/** The largest power of two up to `spare`. */
function stepsIn(spare: number): number {
  let by = 1;
  while (by < MOST_BY && by * 2 <= spare) by *= 2;
  return by;
}

/** What the unpacker shows its output to after each block. */
abstract class Watcher {
  /** Where the look for the next picture goes on. */
  protected scanned = 0;
  protected open?: Found;

  look(reader: ZstdReader): void {
    for (;;) {
      if (this.open) {
        const end = this.open.start + this.open.need;
        if (reader.length < end + TAIL) return this.waiting(reader);
        const picture = this.open;
        this.open = undefined;
        // The sizes are believed only when the samples end where they say.
        if (indexOfBytes(reader.bytes, '%%EndData', end, end + TAIL) < 0) this.scanned = Math.max(0, picture.start);
        else this.scanned = this.take(reader, picture) ?? end;
        continue;
      }
      const at = indexOfBytes(reader.bytes, BEGIN, this.scanned, reader.length);
      if (at < 0) {
        this.scanned = Math.max(this.scanned, reader.length - BEGIN.length + 1);
        return this.waiting(reader);
      }
      if (reader.length < at + TAIL * 2) {
        this.scanned = at;
        return;
      }
      this.scanned = at + BEGIN.length;
      const picture = pictureAt(reader.bytes, at);
      if (picture && picture.need >= LARGE) {
        this.open = picture;
        this.met(reader, picture);
      }
    }
  }
  /** The samples of a picture begin. */
  protected met(_reader: ZstdReader, _picture: Found): void {}
  /** More is needed before anything can be told. */
  protected waiting(_reader: ZstdReader): void {}
  /** Handles a picture that is all there, and gives where to go on when that is not right behind it. */
  protected abstract take(reader: ZstdReader, picture: Found): number | undefined;
}

/** The first time through: shrinks what the overview has no use for, when the design is too large for `room` bytes. */
export class Sieve extends Watcher {
  /** By where the samples start in the document as it is kept. */
  readonly shrunk = new Map<number, Shrunk>();
  /** Where to unpack on from for a picture: for each, the last one before its samples. */
  readonly marks: { at: number; mark: ZstdMark }[] = [];
  /** Pictures by their size and samples, with where each averaged copy was put down first. */
  private readonly seen = new Map<string, { at: number; put: Map<number, number> }>();
  /** Pixels to a point in the overview, once a layer has begun. */
  private scale?: number;

  constructor(private readonly room: number) {
    super();
  }

  protected override met(reader: ZstdReader, { start }: Found): void {
    const at = reader.total - (reader.length - start);
    if (Math.max(reader.likely, reader.total) <= this.room || at < (this.marks.at(-1)?.at ?? 0) + APART) return;
    const mark = reader.mark();
    // What it keeps of the output must reach back to the lines before the samples.
    if (mark && mark.total - mark.tail.length <= at - HEAD) this.marks.push({ at, mark });
  }

  protected take(reader: ZstdReader, picture: Found): number | undefined {
    const by = this.stepsFor(reader, picture);
    if (by === 1) return undefined;
    const { start, need, width, height, channels, see } = picture;
    const shown = shownOf(reader.bytes, picture);
    const length = Math.ceil((shown?.width ?? width) / by) * Math.ceil((shown?.height ?? height) / by) * (channels + (see ? 1 : 0));
    const tail = reader.length - (start + need);
    if (!reader.canRewind(start + length)) return undefined;
    const key = [width, height, channels, see, reader.fingerprint(start, start + need)].join();
    const known = this.seen.get(key) ?? { at: reader.total - (reader.length - start), put: new Map<number, number>() };
    this.seen.set(key, known);
    const { at, put } = known;
    const before = put.get(by);
    if (before === undefined) {
      put.set(by, start);
      reader.bytes.set(averaged(reader.bytes, picture, by, shown), start);
    } else reader.bytes.copyWithin(start, before, before + length);
    reader.rewind(start + length);
    const end = reader.length - tail;
    this.shrunk.set(start, { by, at, length, end, ...(shown && { shown }) });
    return end;
  }

  private stepsFor(reader: ZstdReader, { start, width, height, pace }: Found): number {
    if (Math.max(reader.likely, reader.total) <= this.room) return 1;
    let by = 1;
    // Art before the first layer is placed by others, at any size.
    if (!this.scale) {
      const layers = lineStartOf(reader.bytes, '%AI5_BeginLayer', 0, start);
      if (layers >= 0) this.scale = OVERVIEW / Math.min(...readArtboards(reader.bytes, layers).map((board) => Math.max(board.width, board.height)));
    }
    if (this.scale) by = stepsIn(1 / (pace * this.scale));
    if (start > this.room) while (by < MOST_BY && (width * height) / (by * by) > FEW) by *= 2;
    return by;
  }
}

/** Another time through: takes out the pictures in `wanted`, each averaged as asked, and keeps nothing else. */
export class Finder extends Watcher {
  constructor(
    private readonly wanted: Map<number, number>,
    private readonly found: (at: number, samples: Uint8Array) => void,
  ) {
    super();
  }

  private at(reader: ZstdReader, picture: Found): number {
    return reader.total - (reader.length - picture.start);
  }
  protected override waiting(reader: ZstdReader): void {
    if (reader.length < PASSED || (this.open && this.wanted.has(this.at(reader, this.open))) || !reader.canRewind(0)) return;
    const before = reader.length;
    reader.rewind(0);
    const passed = before - reader.length;
    if (this.open) this.open.start -= passed;
    this.scanned = Math.max(0, this.scanned - passed);
  }
  protected take(reader: ZstdReader, picture: Found): undefined {
    const at = this.at(reader, picture);
    const by = this.wanted.get(at);
    if (by === undefined) return;
    this.wanted.delete(at);
    // Averaged by one, the samples may still be the unpacker's own.
    this.found(at, averaged(reader.bytes, picture, by, shownOf(reader.bytes, picture)).slice());
  }
}
