import { indexOfBytes, inflate, inflateParts, joined, lineStartOf, sameBytes, toLatin, type ByteSource } from './bytes.js';
import { NoNativeData, Shell } from './container.js';
import { commented85 } from './ps/filters.js';
import { Finder, Sieve, type Shrunk } from './sieve.js';
import { ZstdReader } from './zstd.js';

export type FileKind = 'ai' | 'postscript';

/**
 * Unwraps whichever compression this Illustrator version used around its document text. Of data that
 * is cut off or damaged comes the text before that point: the document then stops short of its end.
 * It is unpacked while more is on its way. `size`: about how much there will be.
 */
async function unwrapNative(parts: AsyncIterable<Uint8Array>, size: number, room: number, near: boolean): Promise<Unwrapped> {
  const { packing, rest } = await packingOf(parts);
  if (packing === 'deflate') return { data: await inflateParts(rest) };
  if (packing === 'zstd') return thinned(rest, size, room, near);
  const all: Uint8Array[] = [];
  for await (const part of rest) all.push(part);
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

/** Unpacks a document whose very large pictures are shrunk when it would not fit in `room`. Without `near` the packed data is kept for `finer`. */
async function thinned(parts: AsyncIterable<Uint8Array>, size: number, room: number, near: boolean, loose = true): Promise<Unwrapped> {
  const sieve = new Sieve(room);
  const reader = new ZstdReader({ loose, size, watcher: sieve, ahead: room });
  const kept: Uint8Array[] = [];
  for await (const part of parts) {
    if (!near) kept.push(part);
    reader.push(part);
  }
  const data = reader.finish();
  const { shrunk, marks } = sieve;
  if (!shrunk.size) return { data };
  return { data, shrunk, marks, ...(!near && { finer: (wanted, found) => findPictures(kept, marks, wanted, found) }) };
}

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
      await new Promise((done) => setTimeout(done));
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
export interface Unwrapped {
  data: Uint8Array;
  /** By where the samples start in `data`. */
  shrunk?: ReadonlyMap<number, Shrunk>;
  /** Where to unpack on from to find them again. */
  marks?: Sieve['marks'];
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
}

/**
 * `room`: how many bytes the document may unpack to before its very large pictures are shrunk.
 * `expect` is told about how much more will be read, as soon as that is known.
 */
export async function readDesign(source: ByteSource, room = Infinity, expect?: (bytes: number) => void): Promise<DesignFile> {
  const head = await source.read(0, 1024);
  const pdf = indexOfBytes(head, '%PDF-');
  if (pdf >= 0) {
    const shell = await Shell.open(source, pdf);
    const document = await shell.nativeData((parts, size) => {
      expect?.(size);
      return unwrapNative(parts, size, room, !!source.near);
    });
    // A file on this device is read again rather than kept.
    if (document.shrunk)
      document.finer ??= (wanted, found) => shell.nativeData(async (parts) => findPictures((await packingOf(parts)).rest, document.marks!, wanted, found));
    return { kind: 'ai', ...document, copyProfile: () => shell.pressProfile().catch(() => undefined), copy: shell };
  }
  // A DOS EPS starts with a small index: PostScript offset and length, then a preview picture.
  if (head[0] === 0xc5 && head[1] === 0xd0 && head[2] === 0xd3 && head[3] === 0xc6) {
    const view = new DataView(head.buffer, head.byteOffset);
    const start = view.getUint32(4, true);
    expect?.(view.getUint32(8, true));
    return { kind: 'postscript', data: await source.read(start, start + view.getUint32(8, true)) };
  }
  if (indexOfBytes(head, '%!') < 0) throw new NoNativeData('This is not an Illustrator or EPS file', 'not-a-design');
  expect?.(source.size);
  return { kind: 'postscript', data: await source.read(0, source.size) };
}

/**
 * Illustrator can keep its editing data inside an EPS, after the printable
 * PostScript: plain in old versions, packed as text in newer ones. Returns
 * nothing when the file has none, so the PostScript itself must be run.
 */
export async function nativeInEps(eps: Uint8Array, room = Infinity): Promise<Unwrapped | undefined> {
  // The first mention is in the printable part's own code; the data starts a line.
  let stream = -1;
  for (const mark of DATA_STARTS) {
    for (let at = lineStartOf(eps, mark); at >= 0; at = lineStartOf(eps, mark, at + 1)) stream = at + mark.length;
  }
  if (stream < 0) return isPlainDocument(eps) ? { data: eps } : undefined;
  const end = indexOfBytes(eps, '%AI9_PrivateDataEnd', stream);
  const data = commented85(eps, stream, end < 0 ? eps.length : end);
  const zstd = data[0] === 0x28 && data[1] === 0xb5;
  const art = zstd ? await thinned(inOne(data), data.length, room, false, false) : { data: await inflate(data) };
  return lineStartOf(art.data, '%AI5_BeginLayer') >= 0 ? art : undefined;
}
async function* inOne(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}
/** Illustrator 24 gave the line in front of the packed data a new name. */
const DATA_STARTS = ['%AI9_DataStream', '%AI24_DataStream'];

/**
 * Up to version 8 a file is the document itself in plain text, with or without the code that prints
 * it: in layers since version 5, and before that as one run of art after the setup. Such a file
 * names the code it is written for, which is Illustrator's own and not that of a later printable part.
 */
function isPlainDocument(file: Uint8Array): boolean {
  if (lineStartOf(file, '%AI5_BeginLayer') >= 0) return true;
  return /procset Adobe_Illustrator/.test(toLatin(file.subarray(0, 1 << 14))) && lineStartOf(file, '%%EndSetup') >= 0;
}

/**
 * The CMYK press profile a document keeps among its own settings. It is there
 * with or without a PDF copy around the document, and in an EPS as well.
 */
export function pressProfileIn(native: Uint8Array): Uint8Array | undefined {
  const art = indexOfBytes(native, '%AI5_BeginLayer');
  const name = indexOfBytes(native, '(AI12 Document Profile Data)', 0, art < 0 ? native.length : art);
  if (name < 0) return undefined;
  // The value comes before its name: the last packed block that starts ahead of it.
  let from = -1;
  for (let at = indexOfBytes(native, PACKED, 0, name); at >= 0; at = indexOfBytes(native, PACKED, at + 1, name)) from = at;
  if (from < 0) return undefined;
  const packed = native.subarray(from + PACKED.length, name);
  // Designs of one house mostly share a profile, and unpacking it takes longer than reading a small design.
  if (!last || !sameBytes(last.packed, packed)) last = { packed: packed.slice(), profile: commented85(packed, 0, packed.length) };
  // An RGB document keeps its screen profile here; only a press profile is of use.
  return toLatin(last.profile.subarray(16, 20)) === 'CMYK' ? last.profile : undefined;
}
let last: { packed: Uint8Array; profile: Uint8Array } | undefined;
const PACKED = '/ASCII85Decode ,';
