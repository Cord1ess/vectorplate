/** Tiny made-up files for the engine's tests. */
import { constants, deflateSync, zstdCompressSync } from 'node:zlib';

export const bytes = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

export function join(...parts: (Uint8Array | string)[]): Uint8Array {
  const all = parts.map((p) => (typeof p === 'string' ? bytes(p) : p));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Repeats like text but not all the same, so compressors use every trick. */
export function sample(length: number): Uint8Array {
  const out = new Uint8Array(length);
  let seed = 7;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    out[i] = i > 200 && seed % 5 ? out[i - 1 - (seed % 190)]! : 32 + (seed % 90);
  }
  return out;
}

/** Text that packs to a good part of its size, so each stretch of the packed data holds its own share of the whole. */
export function noise(length: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = 2463534242;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = i > 64 && x % 3 ? out[i - 1 - ((x >>> 8) % 64)]! : 32 + ((x >>> 16) % 90);
  }
  return out;
}

export interface LayerSource {
  name: string;
  visible?: boolean;
  body: string;
}

/** An Illustrator document: a 200 × 100 pt artboard and the given layers. */
export function pgf(layers: LayerSource[], setup = '', rgb = false): Uint8Array {
  const all = layers.map(
    ({ name, visible = true, body }) =>
      `%AI5_BeginLayer\n${visible ? 1 : 0} 1 1 1 0 0 1 0 79 128 255 0 50 0 Lb\n(${name}) Ln\n0 A\n${body}\nLB\n%AI5_EndLayer--\n`,
  );
  return bytes(
    `%!PS-Adobe-3.0\n%%AI8_CreatorVersion: 30.1.0\n%%HiResBoundingBox: 0 0 200 100\n%AI5_ArtSize: 200 100\n%AI9_ColorModel: ${rgb ? 1 : 2}\n${setup}%%EndSetup\n${all.join('')}%%PageTrailer\n`,
  );
}

/**
 * A document as Illustrator wrote it before version 5: no layers, the art follows the setup and
 * runs on to the trailer. The file knows the box around its art and the middle of its page.
 */
export const plainDocument = (art: string, setup = ''): Uint8Array =>
  bytes(
    [
      '%!PS-Adobe-3.0',
      '%%Creator: Adobe Illustrator(R) 3.2',
      '%%BoundingBox: 10 20 150 90',
      '%AI3_TemplateBox: 100 50 100 50',
      '%%EndComments',
      '%%BeginProlog',
      '%%IncludeResource: procset Adobe_Illustrator_AI3 1.0 1',
      '%%EndProlog',
      '%%BeginSetup',
      `${setup}%%EndSetup`,
      art,
      '%%PageTrailer',
      'gsave annotatepage grestore showpage',
      '%%Trailer',
      '%%EOF',
      '',
    ].join('\n'),
  );

/**
 * Text set from a point as versions 9 and 10 wrote it: where it starts, its colour, then its
 * font and its words. `settings` are more lines in front of the words.
 */
export const oldText = (x: number, y: number, words: string, { kind = 0, size = 12, settings = '' } = {}): string =>
  [
    `${kind} To`,
    `1 0 0 1 ${x} ${y} 0 Tp`,
    '0 Tv',
    'TP',
    '0 Tr',
    `1 0 0 1 ${x} ${y} Tm`,
    `/_Arial-BoldMT ${size} ${size * 0.9} ${size * -0.2} Tf`,
    '100 100 Tz',
    '0 Tt',
    '%_ 0 XL',
    '0 0 Tl',
    ...(settings ? [settings] : []),
    words,
    'TO',
  ].join('\n');

export interface BoardSource {
  name?: string;
  /** Two opposite corners. */
  one: [number, number];
  two: [number, number];
}

/**
 * A document's artboard list, for the `setup` of `pgf`. Illustrator has changed the order of the
 * keys over time: `nameFirst` writes them as CS5 did, and `extra` adds lines to every artboard.
 */
export function artboardList(boards: BoardSource[], nameFirst = false, extra = ''): string {
  const point = ([x, y]: [number, number], key: string) => `%_${x} ${y} /RealPointRelToROrigin\n%_ (${key}) ,\n`;
  const all = boards.map(({ name, one, two }) => {
    const label = name === undefined ? '' : `%_(${written(name)}) /UnicodeString (Name) ,\n`;
    const corners = `${point(two, 'PositionPoint2')}%_7991 8041 /RealPoint\n%_ (RulerOrigin) ,\n${extra}${point(one, 'PositionPoint1')}`;
    return `%_/Dictionary :\n${nameFirst ? label + corners : corners + label}%_1 /Real (PAR) ,\n%_; ,\n`;
  });
  return `%AI9_BeginDocumentData\n%_/Document :\n%_/Array :\n${all.join('')}%_; (ArtboardArray) ,\n%_; \n%AI9_EndDocumentData\n`;
}

/** A name as Illustrator writes it: UTF-8, with a backslash before brackets and backslashes. */
const written = (name: string): string => String.fromCharCode(...new TextEncoder().encode(name)).replace(/[()\\]/g, '\\$&');

/** A layer inside a layer. Its own look, when it has one, is written at its end. */
export const sublayer = (name: string, body: string, look = ''): string =>
  `%AI5_BeginLayer\n1 1 1 1 0 0 1 1 255 79 79 0 50 0 Lb\n(${name}) Ln\n0 A\n${body}\n${look && `${look}\n7 () XW\n`}LB\n%AI5_EndLayer--`;

/** A path and its paint operator. */
export const square = (x: number, y: number, size: number, paint = 'f') =>
  `${x} ${y} m\n${x + size} ${y} L\n${x + size} ${y + size} L\n${x} ${y + size} L\n${x} ${y} L\n${paint}`;

/**
 * Art as Illustrator keeps it for editing only: `%_` in front of every line. The samples of a
 * picture are the one thing kept as they are, and the line after them follows at once.
 */
export const behind = (art: string): string =>
  art
    .split('\n')
    .map((line, i, lines) => {
      const samples = lines[i - 1] === 'XI' && lines[i - 2]?.startsWith('%%BeginData');
      if (samples) return line.replace(/%%EndData$/, '%_%%EndData');
      return line === 'XI' && lines[i - 1]?.startsWith('%%BeginData') ? line : `%_${line}`;
    })
    .join('\n');

/** The lines that give the object before them an opacity mask made of `art`. */
export const opacityMask = (art: string, { clipping = false, inverted = false } = {}): string =>
  behind(
    [
      '/ArtDictionary :',
      '/Mask :',
      '0 /Bool (Disabled) ,',
      `${+clipping} /Bool (Clipping) ,`,
      `${+inverted} /Bool (Inverted) ,`,
      'X=',
      art,
      'X+',
      ' (Art) ,',
      '; (AI9_Mask) ,',
      ';',
    ].join('\n'),
  );

/** The setup lines that keep a symbol: its art around the symbol's own origin, where y points down. */
export const symbol = (name: string, art: string): string =>
  `%AI5_Begin_NonPrinting\nNp\n%AI14_BeginSymbol\n(${name})\n0 A\n${art}\n%AI10_EndSymbol\n%AI5_End_NonPrinting--\n`;

/** The lines that set a symbol down. Its look follows them, as it follows a group. */
export const symbolInstance = (name: string, matrix: readonly number[], look = '9 () XW'): string =>
  `/SymbolInstance :\n(${name})  /SymbolRef ,\n${matrix.join(' ')} /RTransformMatrix\n;\n\n${look}`;

/** The setup lines that keep a pattern: the box of its tile, then the tile's art, kept for editing only. */
export const pattern = (name: string, box: readonly number[], art: string): string =>
  `%AI3_BeginPattern: (${name})\n(${name}) ${box.join(' ')}\n${behind(art)}\nE\n%AI3_EndPattern\n`;

/** A fill (`p`) or a line (`P`) of a pattern. Current versions place the tile by the matrix alone. */
export const patternPaint = (name: string, matrix: readonly number[], op: 'p' | 'P' = 'p'): string => `(${name}) 0 0 1 1 0 0 0 0 0 [${matrix.join(' ')}] ${op}`;

export interface PictureSource {
  /** One byte a channel, pixel after pixel from the top row down. Break no line: leave 10 and 13 out. */
  samples: number[];
  /** One byte a pixel, kept after the colours as Illustrator keeps it. */
  transparency?: number[];
  /** As versions up to 10 wrote the samples: hex digits on lines that start with `%`. */
  hex?: boolean;
  /** As the oldest versions wrote it: `XI` ends the line of sizes. */
  early?: boolean;
  /**
   * Painted in the fill. 1: one bit a pixel, each row in whole bytes, where a 0 leaves the
   * colour. 2: a grey picture in tints of it.
   */
  coloured?: 1 | 2;
}

/** A picture of `width` by `height` pixels, one point each, with its top left corner at (x, y). */
export function picture(x: number, y: number, width: number, height: number, channels: 1 | 3 | 4, source: PictureSource): string {
  const { samples, transparency = [], hex = false, early = false, coloured = 0 } = source;
  const matrix = `[ 1 0 0 1 ${x} ${y} ]`;
  const sizes = `${matrix} 0 0 ${width} ${height} ${width} ${height} ${coloured === 1 ? 1 : 8} ${channels} ${transparency.length ? 1 : 0} 0 ${hex ? 0 : 1} ${coloured}`;
  const all = [...samples, ...transparency];
  const data = hex ? `%${all.map((v) => v.toString(16).padStart(2, '0')).join('')}\n` : String.fromCharCode(...all);
  // Illustrator's count covers `XI`, the colours and one byte more, and never the transparency.
  const counted = hex ? data.length + 3 : samples.length + 4;
  return [
    '%AI5_File:',
    '%AI5_BeginRaster',
    '() 1 XG',
    `${matrix} ${width} ${height} 0 Xh`,
    early ? `${sizes} XI` : sizes,
    `%%BeginData: ${counted}`,
    `${early ? '' : 'XI\n'}${data}%%EndData`,
    'XH',
    '%AI5_EndRaster',
    'F',
  ].join('\n');
}

export interface PreviewSource {
  width: number;
  height: number;
  /** Red, green and blue for each pixel, from the top row down. */
  pixels: number[];
}

/**
 * A picture that is kept in a file of its own, shown in `box` as `matrix` places it. `preview`
 * is the small copy of it that version 26 began to keep: four bytes a pixel, the first for how much of it shows.
 */
export function linkedPicture(file: string, matrix: readonly number[], box: readonly number[], preview?: PreviewSource): string {
  const copy = preview
    ? [
        '%AI26_BeginPlacedObjectPreview',
        `${preview.width} ${preview.height} ${preview.width * 4} 32 17 ${String.fromCharCode(...preview.pixels.flatMap((v, i) => (i % 3 ? [v] : [255, v])))}`,
        '%AI26_EndPlacedObjectPreview',
      ]
    : [];
  return [
    '%AI5_BeginPlace',
    '%%FileType: 1',
    `[${matrix.join(' ')}] ${box.join(' ')} 4 4 0`,
    `(${file})\``,
    `%%IncludeFile:${file}`,
    ...copy,
    '~',
    '%AI5_EndPlace',
  ].join('\n');
}

/** A font as the PDF copy in an .ai holds it. */
export interface BroughtFont {
  name: string;
  data: Uint8Array;
  /** One byte a letter, or two that are the letter's number in the full font. */
  kind: 'TrueType' | 'Type1' | 'Type0';
  /** The list of widths of a font with numbers, which names every letter that is used. */
  widths?: string;
  /** Used only by a see-through group on the page. */
  inGroup?: boolean;
}

/** The objects of the fonts, numbered on from `first`, and what the page says about them. */
function fontObjects(fonts: readonly BroughtFont[], first: number): { page: string; objects: (Uint8Array | string)[] } {
  if (!fonts.length) return { page: '', objects: [] };
  const list = (inGroup: boolean) =>
    `/Font << ${fonts.map((font, i) => ((font.inGroup ?? false) === inGroup ? `/F${i} ${first + 1 + i * 4} 0 R` : '')).join(' ')} >>`;
  const group = `<< /Type /XObject /Subtype /Form /Resources << ${list(true)} >> /Length 0 >>\nstream\n\nendstream`;
  const objects = fonts.flatMap(({ name, data, kind, widths = '[]' }, i) => {
    const at = first + 1 + i * 4;
    const base = `/BaseFont /ABCDEF+${name}`;
    const inner = `/FontDescriptor ${at + 2} 0 R`;
    return [
      kind === 'Type0'
        ? `<< /Type /Font /Subtype /Type0 ${base} /Encoding /Identity-H /DescendantFonts [${at + 1} 0 R] >>`
        : `<< /Type /Font /Subtype /${kind} ${base} ${inner} >>`,
      `<< /Type /Font /Subtype /CIDFontType2 ${base} /CIDToGIDMap /Identity /W ${widths} ${inner} >>`,
      `<< /Type /FontDescriptor /${kind === 'TrueType' || data[1] === 1 ? 'FontFile2' : 'FontFile3'} ${at + 3} 0 R >>`,
      join(`<< /Length ${data.length} >>\nstream\n`, data, '\nendstream'),
    ];
  });
  return { page: `/Resources << ${list(false)} /XObject << /X0 ${first} 0 R >> >>`, objects: [group, ...objects] };
}

/** A stream of the PDF copy in an .ai: what its dictionary says besides its length, and its data. */
export interface CopyStream {
  dict: string;
  data: Uint8Array;
}

/** Wraps a document the way Illustrator saves an .ai file: compressed, cut into pieces, behind a PDF index. */
export function aiFile(
  document: Uint8Array,
  packing: 'zstd' | 'deflate' | 'none' = 'zstd',
  pieces = 2,
  pagePicture = 0,
  fonts: readonly BroughtFont[] = [],
  /** On the page as pictures when there are no fonts. In a dictionary, `@1` is the first of them, `@2` the second. */
  pictures: readonly CopyStream[] = [],
): Uint8Array {
  const packed =
    packing === 'zstd'
      ? join('%AI24_ZStandard_Data', zstdCompressSync(document, { params: { [constants.ZSTD_c_contentSizeFlag]: 0 } }))
      : packing === 'deflate'
        ? join('%AI12_CompressedData', deflateSync(document))
        : document;
  const cut = Math.ceil(packed.length / pieces);
  const parts = Array.from({ length: pieces }, (_, i) => packed.subarray(i * cut, (i + 1) * cut));
  const { page: fontsOfPage, objects: more } = fontObjects(fonts, pieces + 7);
  const numbered = (text: string) => text.replace(/@(\d+)/g, (_, i) => `${pieces + 6 + Number(i)} 0 R`);
  const page = pictures.length ? `/Resources << /XObject << ${numbered(pictures.map((_, i) => `/Im${i} @${i + 1}`).join(' '))} >> >>` : fontsOfPage;
  more.push(...pictures.map(({ dict, data }) => join(`<< ${numbered(dict)} /Length ${data.length} >>\nstream\n`, data, '\nendstream')));
  const refs = parts.map((_, i) => `/AIPrivateData${i + 1} ${i + 6} 0 R`).join(' ');
  const objects: (Uint8Array | string)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R ${page} /PieceInfo << /Illustrator 4 0 R >> >>`,
    '<< /LastModified (D:2026) /Private 5 0 R >>',
    `<< /NumBlock ${pieces} ${refs} >>`,
    ...parts.map((p) => join(`<< /Length ${p.length} >>\nstream\n`, p, '\nendstream')),
    join(`<< /Length ${pagePicture} >>\nstream\n`, new Uint8Array(pagePicture), '\nendstream'),
    ...more,
  ];
  let file = bytes('%PDF-1.6\n');
  const offsets = objects.map((body, i) => {
    const at = file.length;
    file = join(file, `${i + 1} 0 obj\n`, body, '\nendobj\n');
    return at;
  });
  const table = offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  const size = objects.length + 1;
  return join(file, `xref\n0 ${size}\n0000000000 65535 f \n${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`);
}

export const eps = (body: string, box = '0 0 100 100') =>
  bytes(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: ${box}\n%%Creator: Tests\n%%EndComments\n${body}\n%%EOF\n`);

/**
 * An EPS as Illustrator saves it: the printable part, which names the line it looks for and draws
 * with `printable`, then the document itself, packed and written as text behind that line.
 */
export const epsWithDocument = (document: Uint8Array, mark: string, printable = ''): Uint8Array =>
  eps(`/find (${mark}) def\n${printable}\n%AI9_PrivateDataBegin\n${mark}\n${commented85(zstdCompressSync(document))}\n%AI9_PrivateDataEnd`);

/**
 * The setup lines in which a document keeps its colour profile. Illustrator writes the size
 * before the profile in some files and after it in others.
 */
export const documentProfile = (profile: Uint8Array, sizeFirst = true): string => {
  const size = `%_${profile.length} /Int (AI12 Document Profile Size) ,`;
  const data = `%_/Binary : /ASCII85Decode ,\n${commented85(profile)}\n%_; (AI12 Document Profile Data) ,`;
  return `%AI9_BeginDocumentData\n%_/Document :\n${sizeFirst ? `${size}\n${data}` : `${data}\n${size}`}\n%_;\n%AI9_EndDocumentData\n`;
};

/** Text as the text document writes it: two bytes a character behind a marker, with brackets and backslashes escaped. */
const wide = (text: string): string => {
  let out = '\u00fe\u00ff';
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    for (const byte of [unit >> 8, unit & 255]) out += (byte === 40 || byte === 41 || byte === 92 ? '\\' : '') + String.fromCharCode(byte);
  }
  return `(${out})`;
};

/** ASCII85 the way the text document is packed: each line behind a `%`. */
export function commented85(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 4) {
    let value = 0;
    for (let k = 0; k < 4; k++) value = value * 256 + (data[i + k] ?? 0);
    let group = '';
    for (let k = 0; k < 5; k++) {
      group = String.fromCharCode(33 + (value % 85)) + group;
      value = Math.floor(value / 85);
    }
    out += group.slice(0, Math.min(4, data.length - i) + 1);
  }
  return `${(out.match(/.{1,60}/g) ?? []).map((line) => `%${line}`).join('\n')}~>`;
}

/** What newer files keep for a run of glyphs on top of where each one starts. */
export interface GlyphPlaces {
  /** The upper left of the run's box on the text's canvas. With it the places count from there. */
  corner?: [number, number];
  /** How far below the top of the box each glyph stands, or all of them with one value. */
  down?: number[];
  /** Six numbers for each glyph of text on a path. */
  turns?: number[][];
  /** Where each glyph's room starts, when that is not where the glyph stands. */
  ends?: number[];
  /** Stretches of glyphs set smaller: how many, and how much smaller across and up. */
  sizes?: [count: number, across: number, up: number][];
  /** The letters' numbers in the font: 1, 2, … when left out. */
  letters?: number[];
}

/** One run of glyphs: where it starts in its segment, how wide it is, and where each glyph sits when the file keeps that. */
export const glyphRun = (
  x: number,
  width: number,
  glyphs: number,
  places?: number[],
  { corner, down, turns, ends, sizes, letters }: GlyphPlaces = {},
): string => {
  const ids = (letters ?? Array.from({ length: glyphs }, (_, i) => i + 1)).join(' ');
  const more = [
    corner && `/8 [ ${corner.join(' ')} ${corner[0] + width} ${corner[1] + 10} ]`,
    sizes && `/10 << /0 [ ${sizes.map(([, across, up]) => `<< /2 [ ${across} ${up} ] >>`).join(' ')} ] /1 [ ${sizes.map(([count]) => count).join(' ')} ] >>`,
  ];
  const kept = [
    `/0 [ ${ids} ]`,
    `/1 [ ${(places ?? []).join(' ')} ]`,
    down && `/2 [ ${down.join(' ')} ]`,
    turns && `/3 [ ${turns.flat().join(' ')} ]`,
    ends && `/4 [ ${ends.join(' ')} ]`,
  ];
  const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join(' ');
  return `<< /99 /G /0 << /0 [ ${x} 0 ] >> /1 [ 0 -8 ${width} 2 ] ${join(more)} ${places ? `/21 << ${join(kept)} >>` : `/5 [ ${ids} ]`} >>`;
};

/**
 * A stretch of a line at (x, y) on the text's own canvas, where y points down: its first
 * character, how many it has, its glyph runs, and `[kind, character, count]` for every place
 * that is not one glyph per character. `under`: the box of the line under its text.
 * `composed`: Illustrator joined and ordered its letters as their script asks.
 */
export const segment = (
  x: number,
  y: number,
  start: number,
  count: number,
  runs: string[],
  exceptions: [number, number, number][] = [],
  { under, composed = false }: { under?: number[]; composed?: boolean } = {},
): string =>
  `<< /99 /S /0 << /0 [ ${x} ${y} ] >> /20 ${start} /15 << /0 ${count} /1 [ ${exceptions.map(([kind, char, n]) => `<< /0 ${kind} /1 ${char} /2 ${n} >>`).join(' ')} ] /5 ${composed} >> ` +
  `${under ? `/18 [ ${under.join(' ')} ] ` : ''}/6 [ ${runs.join(' ')} ] >>`;

export interface StorySource {
  text: string;
  /** How many characters each look covers, and its features as the file writes them. One plain look when left out. */
  looks?: [length: number, features: string][];
  /** How many characters each paragraph has, and its tab stops: where each is and what leads up to it. */
  paragraphs?: [length: number, stops: [at: number, leader: string][]][];
  /** The frame's data as written: its kind and matrix. */
  frame?: string;
  segments: string[];
}

/**
 * The setup lines that hold a text document: stories of one frame each, set in 12 pt black of
 * the first font unless a look says otherwise. `ruler` is the artwork's origin on the text's canvas.
 */
export function textDocument(stories: StorySource[], { fonts = ['Sample-Regular'], version = '', ruler = '0 100', styles = '' } = {}): string {
  const each = (items: string[]) => `<< /0 [ ${items.map((item) => `<< /0 ${item} >>`).join(' ')} ] >>`;
  const resources = [
    `/1 ${each(fonts.map((name) => `<< /0 << /0 ${wide(name)} /2 0 ${version && `/5 (${version})`} >> >>`))}`,
    `/5 ${each(['<< /0 (Normal) /6 << /0 0 /1 12 /53 << /0 << /0 2 /1 [ 1 0 0 0 1 ] >> >> >> >>'])}`,
    `/8 ${each(stories.map(({ frame = '/2 [ 1 0 0 1 0 0 ]' }) => `<< /0 [ 0 0 ] /2 << ${frame} >> >>`))}`,
  ];
  const objects = stories.map(({ text, looks = [[text.length, '']], paragraphs = [], segments }, i) => {
    const runs = looks.map(([length, features]) => `<< /0 << /0 << /5 0 /6 << ${features} >> >> >> /1 ${length} >>`);
    const stopped = paragraphs.map(([length, stops]) => {
      const each = stops.map(([at, leader]) => `<< /0 ${at} /1 0 /2 (${leader}) /3 (.) >>`);
      return `<< /0 << /0 << /5 << /30 << /0 [ ${each.join(' ')} ] >> >> >> >> /1 ${length} >>`;
    });
    const strikes = `<< /99 /PC /6 [ << /99 /F /10 ${i} /6 [ << /99 /R /6 [ << /99 /L /6 [ ${segments.join(' ')} ] >> ] >> ] >> ] >>`;
    return `<< /0 << /0 ${wide(text)} /5 << /0 [ ${stopped.join(' ')} ] >> /6 << /0 [ ${runs.join(' ')} ] >> >> /1 << /0 [ << /0 ${i} >> ] /2 [ ${strikes} ] >> >>`;
  });
  return styles + textSetup(`/98 << /0 13 >> /0 << ${resources.join(' ')} >> /1 << /0 << /1 0 >> /1 [ ${objects.join(' ')} ] >>`, ruler);
}

/** The setup lines around a text document written out by hand. */
export const textSetup = (document: string, ruler = '0 100'): string =>
  `%AI11_BeginTextDocument\n/AI11TextDocument : /ASCII85Decode ,\n${commented85(bytes(document))}\n${ruler} /RulerOrigin ,\n;\n%AI11_EndTextDocument\n`;

/** The lines in the artwork that show one frame of a story. */
export const textObject = (story: number, frame = 0): string =>
  `/AI11Text :\n0 /FreeUndo ,\n${frame} /FrameIndex ,\n${story} /StoryIndex ,\n2 /TextAntialiasing ,\n;`;

/**
 * A press profile file whose tables have two steps and a byte a value. `printed`: the Lab of each of
 * the sixteen mixes of no ink and full ink, as a profile keeps it (L 0–255, a and b around 128), C
 * slowest and K fastest. `asked`: the inks at each of the eight corners of Lab, L slowest.
 */
export function pressProfile(printed: readonly number[], asked?: readonly number[]): Uint8Array {
  const number = (v: number) => Uint8Array.of(v >>> 24, v >>> 16, v >>> 8, v);
  const ramp = Uint8Array.from({ length: 256 }, (_, i) => i);
  const table = (ins: number, outs: number, cells: readonly number[]) =>
    join(
      'mft1',
      new Uint8Array(4),
      Uint8Array.of(ins, outs, 2, 0),
      new Uint8Array(36),
      ...Array<Uint8Array>(ins).fill(ramp),
      Uint8Array.from(cells),
      ...Array<Uint8Array>(outs).fill(ramp),
    );
  const tags: [string, Uint8Array][] = [['A2B1', table(4, 3, printed)], ...(asked ? [['B2A1', table(3, 4, asked)] as [string, Uint8Array]] : [])];
  const head = join(new Uint8Array(16), 'CMYK', 'Lab ', new Uint8Array(12), 'acsp', new Uint8Array(88), number(tags.length));
  let at = head.length + tags.length * 12;
  const list = tags.map(([name, data]) => {
    const entry = join(name, number(at), number(data.length));
    at += data.length;
    return entry;
  });
  return join(head, ...list, ...tags.map(([, data]) => data));
}

/** A triangle with a colour at each corner: a flag, a place in two bytes, then a byte for each ink. */
export const corners = (inks: number) =>
  Uint8Array.from(
    [
      [0, 0, 0, 255, 0, 0, 0],
      [0, 100, 0, 0, 255, 0, 0],
      [0, 0, 50, 0, 0, 255, 0],
    ].flatMap(([flag, x, y, ...color]) => [flag!, 0, x!, 0, y!, ...color.slice(0, inks)]),
  );

export interface Piece {
  contents?: string;
  space?: string;
  data?: Uint8Array;
  extra?: string;
}
/** A piece of PDF with one shading on its page, as Illustrator writes a freeform gradient. */
export function piece({ contents = '0 0 100 50 re\nW n\nq\nBX /Sh0 sh EX Q', space = 'CMYK', data = corners(4), extra = '' }: Piece = {}): Uint8Array {
  const range = `[0 65535 0 65535 ${'0 1 '.repeat(space === 'CMYK' ? 4 : space === 'RGB' ? 3 : 1)}]`;
  return join(
    '%PDF-1.5\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Count 1/Kids[4 0 R]>>\nendobj\n',
    `4 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 50]/Contents 5 0 R/Resources<</Shading<</Sh0 6 0 R>>>>>>\nendobj\n`,
    `5 0 obj\n<</Length ${contents.length}>>stream\n${contents}\nendstream\nendobj\n`,
    `6 0 obj\n<</ShadingType 4/BitsPerCoordinate 16/BitsPerComponent 8/BitsPerFlag 8/ColorSpace/Device${space}/Decode${range}${extra}/Length ${data.length}>>stream\n`,
    data,
    '\nendstream\nendobj\n',
  );
}
