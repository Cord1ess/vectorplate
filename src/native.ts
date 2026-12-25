import { breathe, indexOfBytes, inflate, inflating, joined, lineStartOf, markIn, sameBytes, toLatin, type ByteSource } from './bytes.js';
import { nativeInFront, NoNativeData, Shell, sizeOf } from './container.js';
import { startHelper, type Helper } from './helper.js';
import { giveBack, lendKernel, sharedKernel } from './kernel.js';
import { gatherFonts, type Gathered } from './ownfonts.js';
import { epsPart } from './parts.js';
import { commented85, parts85 } from './ps/filters.js';
import { Finder, Sieve, SURE, type Shrunk } from './sieve.js';
import { ZstdReader } from './zstd.js';

export type FileKind = 'ai' | 'postscript';

/**
 * Takes a document part by part as it is unpacked, each only good until it returns. `times`: how many times what
 * was unpacked so far the whole will be. `shrunk` grows, and names a picture before any of its samples come.
 */
export type Taker = (part: Uint8Array, shrunk: ReadonlyMap<number, Shrunk>) => void;

/**
 * Unwraps whichever compression this Illustrator version used around its document text. Of data that
 * is cut off or damaged comes the text before that point: the document then stops short of its end.
 * It is unpacked while more is on its way. `size`: about how much there will be. With `take` the
 * document goes there, and what comes back has none.
 */
export async function unwrapNative(parts: AsyncIterable<Uint8Array>, size: number, room: number, near: boolean, take?: Taker): Promise<Unwrapped> {
  const { packing, rest } = await packingOf(parts);
  if (packing === 'zstd') return thinned(rest, size, room, near, true, take);
  const all: Uint8Array[] = [];
  const none = new Map<number, Shrunk>();
  for await (const part of packing ? inflating(rest) : rest) {
    if (take) take(part, none);
    else all.push(part);
  }
  return { data: joined(all) };
}

/** Finds the line that names the packing, and gives what comes behind it. */
async function packingOf(parts: AsyncIterable<Uint8Array>): Promise<{ packing?: 'zstd' | 'deflate'; rest: AsyncIterable<Uint8Array> }> {
  const more = parts[Symbol.asyncIterator]();
  const first: Uint8Array[] = [];
  for (let length = 0; length < HEAD;) {
    const { value, done } = await more.next();
    if (done) break;
    first.push(value);
    length += value.length;
  }
  const head = joined(first);
  const from = async function* (start: number) {
    yield head.subarray(start);
    yield* { [Symbol.asyncIterator]: () => more };
  };
  const z = indexOfBytes(head, '%AI24_ZStandard_Data', 0, Math.min(head.length, HEAD));
  if (z >= 0) return { packing: 'zstd', rest: from(z + 20) };
  const c = indexOfBytes(head, '%AI12_CompressedData', 0, Math.min(head.length, HEAD));
  if (c >= 0) return { packing: 'deflate', rest: from(c + 20) };
  return { rest: from(0) };
}

/** Unpacks a document whose very large pictures are shrunk when it would not fit in `room`. Without `near` the packed data is then kept for `finer`. */
async function thinned(
  parts: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  size: number,
  room: number,
  near: boolean,
  loose = true,
  take?: Taker,
): Promise<Unwrapped> {
  const sieve: Sieve = new Sieve(room, take && ((part) => take(part, sieve.shrunk)));
  const reader: ZstdReader = new ZstdReader({ loose, size, watcher: sieve, ahead: take ? PASSING : room });
  let kept: Uint8Array[] | undefined = near ? undefined : [];
  for await (const part of parts) {
    kept?.push(part);
    reader.push(part);
    // It fits as it is, going by enough of it. If that turns out wrong, the file is read again.
    if (reader.total > SURE && reader.likely <= room) kept = undefined;
  }
  const data = reader.finish();
  if (take) sieve.finish(reader);
  const { shrunk, marks } = sieve;
  const all = { data: take ? new Uint8Array(0) : data };
  if (!shrunk.size) return all;
  const packed = kept;
  return { ...all, shrunk, marks, ...(packed && { packed }) };
}
/** Room for the output where it is handed on. */
const PASSING = 1 << 23;

/** What it takes to read the pictures that were shrunk again. */
export interface Again {
  /** Where to unpack on from to find them. */
  marks: Sieve['marks'];
  /** The packed data, where it was kept. */
  packed?: Uint8Array[];
}
/** How they are read again. `again` reads the packed data once more, for when it was not kept. */
export const finerOf =
  ({ marks, packed }: Again, again: (read: (parts: AsyncIterable<Uint8Array>) => Promise<void>) => Promise<unknown>): Finer =>
  async (wanted, found) =>
    void (packed
      ? await findPictures(packed, marks, wanted, found)
      : await again(async (parts) => findPictures((await packingOf(parts)).rest, marks, wanted, found)));

/**
 * Unpacks a document once more for the pictures in `wanted`, and lets other work go on in between.
 * It starts at the last of `marks` before each, and passes over what lies in between.
 */
async function findPictures(
  parts: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  marks: Sieve['marks'],
  wanted: ReadonlyMap<number, number>,
  found: PictureFound,
): Promise<void> {
  const left = new Map(wanted);
  let finder: Finder;
  let reader: ZstdReader | undefined;
  /** The packed bytes that came by, and those before the place that is read next. */
  let [passed, from] = [0, 0];
  let since = performance.now();
  for await (const part of parts) {
    for (let at = 0; at < part.length;) {
      const next = Math.min(...left.keys());
      if (next === Infinity) return;
      const mark = marks.findLast((mark) => mark.at <= next)?.mark;
      if (!reader || (mark && mark.used > passed + at)) {
        finder = new Finder(left, found);
        reader = new ZstdReader({ loose: true, watcher: finder, ahead: 1 << 26, ...(mark && { from: mark }) });
        from = mark?.used ?? 0;
      }
      at = Math.max(at, Math.min(part.length, from - passed));
      const end = Math.min(part.length, at + STEP);
      if (end > at) reader.push(part.subarray(at, end));
      at = end;
      if (performance.now() - since < 12) continue;
      await breathe();
      since = performance.now();
    }
    passed += part.length;
  }
}
/** How much packed data is unpacked in one go. */
const STEP = 1 << 18;
type PictureFound = (at: number, samples: Uint8Array) => void;
/** Reads pictures again: `wanted` tells for each, by where its samples start in the whole document, how far to average it. */
export type Finer = (wanted: ReadonlyMap<number, number>, found: PictureFound) => Promise<void>;
/** A document, and what is known of the pictures in it that were shrunk. */
export interface Unwrapped extends Partial<Again> {
  data: Uint8Array;
  /** By where the samples start in `data`. */
  shrunk?: ReadonlyMap<number, Shrunk>;
  finer?: Finer;
}
/** The line that says how the data is packed lies in so many bytes from its start. */
const HEAD = 1 << 16;

export interface DesignFile extends Unwrapped {
  kind: FileKind;
  /** Reads the press profile of the PDF copy around the document. Old versions keep it only there. */
  copyProfile?: () => Promise<Uint8Array | undefined>;
  /** The PDF copy itself, for the fonts and the linked pictures it holds. */
  copy?: Shell;
  /** The fonts in it that are being read already. */
  fonts?: Gathered;
  /** The document while a helper still sends it: `data` is empty then. */
  arriving?: Helper;
  /** In an EPS: Illustrator's data that was unpacked while the file came in, and where it starts. */
  early?: Promise<Early | undefined>;
  /** Reads the document without the helper, when that did not get on. */
  alone?: () => Promise<DesignFile>;
}
type Early = { from: number; art: Unwrapped };
/** A larger file is given a helper: starting one takes about as long as unpacking a few megabytes. */
const HELPED = 8 << 20;

/**
 * `room`: how many bytes the document may unpack to before its very large pictures are shrunk.
 * `expect` is told about how much more will be read, as soon as that is known.
 */
export async function readDesign(source: ByteSource, room = Infinity, expect?: (bytes: number) => void, start = startHelper): Promise<DesignFile> {
  const head = await source.read(0, 1024);
  const pdf = indexOfBytes(head, '%PDF-');
  if (pdf >= 0) {
    const helper = source.size > HELPED && source.place && sharedKernel() ? start() : undefined;
    const unwrapped = (parts: AsyncIterable<Uint8Array>, size: number): Promise<Unwrapped> => {
      expect?.(size);
      return unwrapNative(parts, size, room, !!source.near);
    };
    const early = source.arrived ? nativeInFront(source, unwrapped).catch(() => undefined) : undefined;
    try {
      const shell = await Shell.open(source, pdf);
      const about = { kind: 'ai' as const, copyProfile: () => shell.pressProfile().catch(() => undefined), copy: shell, fonts: gatherFonts(shell) };
      const alone = async (): Promise<DesignFile> => {
        const front = await early;
        const document = front && (await shell.confirms(front.starts)) ? front.result : await shell.nativeData(unwrapped);
        return { ...about, ...document, ...(document.marks && { finer: finerOf({ ...document, marks: document.marks }, (again) => shell.nativeData(again)) }) };
      };
      const plan = helper && (await shell.plan());
      if (!plan) {
        helper?.end();
        return await alone();
      }
      expect?.(sizeOf(plan.spans));
      helper.begin(source, plan, room);
      return { ...about, data: new Uint8Array(0), arriving: helper, alone };
    } catch (error) {
      helper?.end();
      throw error;
    }
  }
  const dos = head[0] === 0xc5 && head[1] === 0xd0 && head[2] === 0xd3 && head[3] === 0xc6;
  if (!dos && indexOfBytes(head, '%!') < 0) throw new NoNativeData('This is not an Illustrator or EPS file', 'not-a-design');
  // An EPS of Illustrator's own that names no fonts mostly does without this part. Whoever needs it is told if it cannot be loaded.
  source.read(0, 1 << 16).then(
    (front) => {
      if (!/%%DocumentFonts:\s*%%/.test(toLatin(front))) epsPart().catch(() => undefined);
    },
    () => undefined,
  );
  // A DOS EPS starts with a small index: PostScript offset and length, then a preview picture.
  if (dos) {
    const view = new DataView(head.buffer, head.byteOffset);
    const start = view.getUint32(4, true);
    expect?.(view.getUint32(8, true));
    return { kind: 'postscript', data: await source.read(start, start + view.getUint32(8, true)) };
  }
  expect?.(source.size);
  const early = source.arrived ? nativeInComing(source, room).catch(() => undefined) : undefined;
  return { kind: 'postscript', data: await source.read(0, source.size), ...(early && { early }) };
}

/**
 * Illustrator can keep its editing data inside an EPS, after the printable
 * PostScript: plain in old versions, packed as text in newer ones. Returns
 * nothing when the file has none, so the PostScript itself must be run.
 */
export async function nativeInEps(eps: Uint8Array, room = Infinity, early?: Early): Promise<Unwrapped | undefined> {
  // The first mention is in the printable part's own code; the data starts a line.
  let stream = -1;
  for (const mark of DATA_STARTS) {
    for (let at = lineOf(eps, mark); at >= 0; at = lineOf(eps, mark, at + 1)) stream = at + mark.length;
  }
  if (stream < 0) return isPlainDocument(eps) ? { data: eps } : undefined;
  const end = markIn(eps, '%AI9_PrivateDataEnd', stream);
  const data = () => parts85(eps, stream, end < 0 ? eps.length : end);
  const art = early?.from === stream ? early.art : await unpacked(data(), room);
  if (markIn(art.data, '%AI5_BeginLayer') < 0) return undefined;
  const { marks } = art;
  return { ...art, ...(marks && { finer: (wanted, found) => findPictures(data(), marks, wanted, found) }) };
}
async function unpacked(data: Uint8Array[], room: number): Promise<Unwrapped> {
  const size = data.reduce((n, part) => n + part.length, 0);
  return isZstd(data[0]) ? thinned(data, size, room, true, false) : { data: await inflate(joined(data)) };
}
const isZstd = (data?: Uint8Array) => data?.[0] === 0x28 && data[1] === 0xb5;

/** Unpacks that data while the file comes in. It goes by the first mention, so whoever takes it looks at the whole file too. */
async function nativeInComing(source: ByteSource, room: number): Promise<Early | undefined> {
  const kernel = lendKernel();
  if (!kernel) return undefined;
  // Whoever had it before may have stopped halfway.
  kernel.calls.commented85(0, 0, kernel.calls.freeAt.value, true);
  let from = -1;
  for (let at = 0; from < 0; at += STEP / 4) {
    if (at >= source.size) return undefined;
    // A marker may lie across two pieces, and the byte before it tells whether it starts a line.
    const start = Math.max(0, at - 32);
    const piece = await source.read(start, Math.min(source.size, at + STEP / 4));
    for (const mark of DATA_STARTS) {
      const found = lineOf(piece, mark);
      if (found >= 0) from = start + found + mark.length;
    }
  }
  const parts = async function* (): AsyncGenerator<Uint8Array> {
    for (let at = from, ended = false; at < source.size && !ended; at += STEP / 4) {
      const piece = await source.read(at - 1, Math.min(source.size, at + STEP / 4));
      ended = piece.includes(126);
      const data = parts85(piece, 1, piece.length, kernel, at + STEP / 4 >= source.size);
      if (at === from && !isZstd(data[0])) throw new NoNativeData('Packed in another way');
      yield* data;
    }
  };
  const art = await thinned(parts(), (source.size - from) * 0.8, room, true, false);
  giveBack(kernel.room(0));
  return { from, art };
}

/** Where one of Illustrator's markers first starts a line, from a place on. */
const lineOf = (file: Uint8Array, mark: string, from = 0) => lineStartOf(file, mark, from, file.length, markIn);
/** Illustrator 24 gave the line in front of the packed data a new name. */
const DATA_STARTS = ['%AI9_DataStream', '%AI24_DataStream'];

/**
 * Up to version 8 a file is the document itself in plain text, with or without the code that prints
 * it: in layers since version 5, and before that as one run of art after the setup. Such a file
 * names the code it is written for, which is Illustrator's own and not that of a later printable part.
 */
function isPlainDocument(file: Uint8Array): boolean {
  if (lineOf(file, '%AI5_BeginLayer') >= 0) return true;
  return /procset Adobe_Illustrator/.test(toLatin(file.subarray(0, 1 << 14))) && lineStartOf(file, '%%EndSetup') >= 0;
}

/**
 * The CMYK press profile a document keeps among its own settings. It is there
 * with or without a PDF copy around the document, and in an EPS as well.
 */
export function pressProfileIn(native: Uint8Array): Uint8Array | undefined {
  const art = markIn(native, '%AI5_BeginLayer');
  const end = art < 0 ? native.length : art;
  // Among the settings of the document, which are only a part of all that comes before the art.
  const settings = Math.max(0, markIn(native, '%AI9_BeginDocumentData', 0, end));
  const name = indexOfBytes(native, '(AI12 Document Profile Data)', settings, end);
  if (name < 0) return undefined;
  // The value comes before its name: the last packed block that starts ahead of it.
  let from = -1;
  for (let at = indexOfBytes(native, PACKED, settings, name); at >= 0; at = indexOfBytes(native, PACKED, at + 1, name)) from = at;
  if (from < 0) return undefined;
  const packed = native.subarray(from + PACKED.length, name);
  // Designs of one house mostly share a profile, and unpacking it takes longer than reading a small design.
  if (!last || !sameBytes(last.packed, packed)) last = { packed: packed.slice(), profile: commented85(packed, 0, packed.length) };
  // An RGB document keeps its screen profile here; only a press profile is of use.
  return toLatin(last.profile.subarray(16, 20)) === 'CMYK' ? last.profile : undefined;
}
let last: { packed: Uint8Array; profile: Uint8Array } | undefined;
const PACKED = '/ASCII85Decode ,';
