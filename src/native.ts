import { indexOfBytes, inflate, lineStartOf, toLatin, type ByteSource } from './bytes.js';
import { NoNativeData, Shell } from './container.js';
import { commented85 } from './ps/filters.js';
import { zstdDecode, zstdSalvage } from './zstd.js';

export type FileKind = 'ai' | 'postscript';

/**
 * Unwraps whichever compression this Illustrator version used around its document text. Of data that
 * is cut off or damaged comes the text before that point: the document then stops short of its end.
 */
async function unwrapNative(data: Uint8Array): Promise<Uint8Array> {
  const head = Math.min(data.length, 1 << 16);
  const z = indexOfBytes(data, '%AI24_ZStandard_Data', 0, head);
  if (z >= 0) return zstdSalvage(data.subarray(z + 20));
  const c = indexOfBytes(data, '%AI12_CompressedData', 0, head);
  if (c >= 0) return inflate(data.subarray(c + 20));
  return data;
}

export interface DesignFile {
  kind: FileKind;
  data: Uint8Array;
  /** Reads the press profile of the PDF copy around the document. Old versions keep it only there. */
  copyProfile?: () => Promise<Uint8Array | undefined>;
  /** The PDF copy itself, for the fonts and the linked pictures it holds. */
  copy?: Shell;
}

export async function readDesign(source: ByteSource): Promise<DesignFile> {
  const head = await source.read(0, 1024);
  const pdf = indexOfBytes(head, '%PDF-');
  if (pdf >= 0) {
    const shell = await Shell.open(source, pdf);
    return { kind: 'ai', data: await shell.nativeData().then(unwrapNative), copyProfile: () => shell.pressProfile().catch(() => undefined), copy: shell };
  }
  // A DOS EPS starts with a small index: PostScript offset and length, then a preview picture.
  if (head[0] === 0xc5 && head[1] === 0xd0 && head[2] === 0xd3 && head[3] === 0xc6) {
    const view = new DataView(head.buffer, head.byteOffset);
    const start = view.getUint32(4, true);
    return { kind: 'postscript', data: await source.read(start, start + view.getUint32(8, true)) };
  }
  if (indexOfBytes(head, '%!') < 0) throw new NoNativeData('This is not an Illustrator or EPS file');
  return { kind: 'postscript', data: await source.read(0, source.size) };
}

/**
 * Illustrator can keep its editing data inside an EPS, after the printable
 * PostScript: plain in old versions, packed as text in newer ones. Returns
 * nothing when the file has none, so the PostScript itself must be run.
 */
export async function nativeInEps(eps: Uint8Array): Promise<Uint8Array | undefined> {
  // The first mention is in the printable part's own code; the data starts a line.
  let stream = -1;
  for (const mark of DATA_STARTS) {
    for (let at = lineStartOf(eps, mark); at >= 0; at = lineStartOf(eps, mark, at + 1)) stream = at + mark.length;
  }
  if (stream < 0) return isPlainDocument(eps) ? eps : undefined;
  const end = indexOfBytes(eps, '%AI9_PrivateDataEnd', stream);
  const data = commented85(eps, stream, end < 0 ? eps.length : end);
  const zstd = data[0] === 0x28 && data[1] === 0xb5;
  const art = zstd ? zstdDecode(data) : await inflate(data);
  return lineStartOf(art, '%AI5_BeginLayer') >= 0 ? art : undefined;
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
  const profile = commented85(native, from + PACKED.length, name);
  // An RGB document keeps its screen profile here; only a press profile is of use.
  return toLatin(profile.subarray(16, 20)) === 'CMYK' ? profile : undefined;
}
const PACKED = '/ASCII85Decode ,';
