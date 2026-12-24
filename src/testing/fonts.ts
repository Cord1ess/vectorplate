/** Tiny made-up fonts for the engine's tests, and the PostScript that brings them into a file. */

/** Bytes as PostScript writes them in a program. */
export const hex = (data: Uint8Array): string => `<${Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')}>`;

/** A point of a letter: where it is, and whether the outline runs through it (the default) or is only pulled by it. */
export type FontPoint = readonly [x: number, y: number, on?: boolean];
export interface GlyphSource {
  advance: number;
  /** The rings of points the letter is drawn with. */
  contours?: FontPoint[][];
  /** Or other letters of the font it is made of, each moved by (dx, dy). */
  parts?: (readonly [glyph: number, dx: number, dy: number])[];
}

const twoBytes = (out: number[], ...values: number[]) => values.forEach((v) => out.push((v >> 8) & 255, v & 255));
const fourBytes = (out: number[], ...values: number[]) => values.forEach((v) => out.push((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255));

/** One letter as TrueType stores it. A letter without a shape is no bytes at all. */
export function trueTypeGlyph({ contours = [], parts = [] }: GlyphSource): Uint8Array {
  const out: number[] = [];
  if (parts.length) {
    twoBytes(out, 0xffff, 0, 0, 0, 0);
    // Each part: its numbers are words and a distance, and more parts may follow.
    parts.forEach(([glyph, dx, dy], i) => twoBytes(out, 3 | (i + 1 < parts.length ? 0x20 : 0), glyph, dx, dy));
  } else if (contours.length) {
    twoBytes(out, contours.length, 0, 0, 0, 0);
    let end = -1;
    for (const ring of contours) twoBytes(out, (end += ring.length));
    twoBytes(out, 0);
    const points = contours.flat();
    for (const [, , on = true] of points) out.push(on ? 1 : 0);
    for (const axis of [0, 1] as const) points.forEach((point, i) => twoBytes(out, point[axis] - (points[i - 1]?.[axis] ?? 0)));
  }
  return Uint8Array.from(out.length % 2 ? [...out, 0] : out);
}

/**
 * A TrueType font of the given letters, 1000 units to the em. With `apart` the letters' shapes
 * are left out of it, as when a file hands them over one by one.
 */
export function trueType(glyphs: GlyphSource[], apart = false, more: FontTable[] = []): Uint8Array {
  const shapes = glyphs.map(trueTypeGlyph);
  const loca: number[] = [];
  let at = 0;
  for (const shape of shapes) {
    fourBytes(loca, at);
    at += shape.length;
  }
  fourBytes(loca, at);
  const glyf = apart ? [] : shapes.flatMap((shape) => [...shape]);
  return sfnt(0x00010000, [['glyf', glyf], ...restOf(glyphs.map(({ advance }) => advance)), ['loca', loca], ...more]);
}

function restOf(advances: number[]): FontTable[] {
  const head = new Array<number>(54).fill(0);
  [head[18], head[19], head[51]] = [1000 >> 8, 1000 & 255, 1];
  const hhea = new Array<number>(36).fill(0);
  hhea[35] = advances.length;
  const hmtx: number[] = [];
  for (const advance of advances) twoBytes(hmtx, advance, 0);
  return [
    ['head', head],
    ['hhea', hhea],
    ['hmtx', hmtx],
  ];
}
type FontTable = [tag: string, data: readonly number[]];
function sfnt(kind: number, tables: FontTable[]): Uint8Array {
  const out: number[] = [];
  fourBytes(out, kind);
  twoBytes(out, tables.length, 0, 0, 0);
  let at = 12 + 16 * tables.length;
  for (const [tag, data] of tables) {
    out.push(...Array.from(tag, (c) => c.charCodeAt(0)));
    fourBytes(out, 0, at, data.length);
    at += data.length;
  }
  for (const [, data] of tables) out.push(...data);
  return Uint8Array.from(out);
}

/** The tables that make a font a file of its own: its name, its edition, how many letters it has and which character each draws. */
export function namesOf(name: string, version: string, chars: readonly string[]): FontTable[] {
  const names: number[] = [];
  const texts: number[] = [];
  twoBytes(names, 0, 2, 6 + 2 * 12);
  for (const [id, text] of [
    [5, version],
    [6, name],
  ] as const) {
    twoBytes(names, 3, 1, 0x409, id, 2 * text.length, texts.length);
    twoBytes(texts, ...Array.from(text, (c) => c.charCodeAt(0)));
  }
  const map: number[] = [];
  twoBytes(map, 0, 1, 3, 10, 0, 12, 12, 0);
  const known = chars.map((char, glyph) => [char.codePointAt(0) ?? 0, glyph] as const).filter(([code]) => code);
  fourBytes(map, 16 + 12 * known.length, 0, known.length);
  for (const [code, glyph] of known.sort(([a], [b]) => a - b)) fourBytes(map, code, code, glyph);
  const most: number[] = [];
  fourBytes(most, 0x00010000);
  twoBytes(most, chars.length);
  return [
    ['cmap', map],
    ['maxp', most],
    ['name', [...names, ...texts]],
  ];
}

const listOf = (items: readonly (readonly number[])[]): number[] => {
  const out: number[] = [];
  twoBytes(out, items.length);
  if (!items.length) return out;
  out.push(2);
  let at = 1;
  twoBytes(out, at, ...items.map((item) => (at += item.length)));
  return [...out, ...items.flat()];
};
const offset = (v: number) => {
  const out = [29];
  fourBytes(out, v);
  return out;
};
/**
 * A CFF table: each letter's program, the pieces all letters share and those of its part of the
 * font. With `parts` it is a font in parts, as large ones are, and says which one each letter is in. `called` gives the letters
 * after the first a name, or in a font in parts the number each had in the full font.
 */
export function cffTable(
  letters: string[],
  { shared = [], own = [], parts, called }: { shared?: string[]; own?: string[]; parts?: number[]; called?: (string | number)[] } = {},
): number[] {
  const programs = (list: string[]) => listOf(list.map((program) => [...charString(program, false)]));
  const start = [1, 0, 4, 2, ...listOf([[65]])];
  const names = (called ?? []).filter((name) => typeof name === 'string');
  const rest = [...listOf(names.map((name) => Array.from(name, (c) => c.charCodeAt(0)))), ...programs(shared)];
  // Names of a font's own are numbered on from the 391 that every reader knows.
  const charset: number[] = [];
  if (called) twoBytes(charset, ...called.map((name) => (typeof name === 'string' ? 391 + names.indexOf(name) : name)));
  if (called) charset.unshift(0);
  const shapes = programs(letters);
  // Its own pieces lie right behind the dictionary that says so.
  const dictionary = [139 + 2, 19];
  const pieces = [...dictionary, ...programs(own)];
  const end = () => shapes.length + pieces.length + (parts ? 1 + parts.length + listOf([[], [139 + 2, ...offset(0), 18]]).length : 0);
  const top = (at: number) => {
    const list = called ? [...offset(at + end()), 15] : [];
    const inside = at + shapes.length;
    const place = [...[139 + 2], ...offset(inside), 18];
    if (!parts) return [...list, ...offset(at), 17, ...place];
    const chosen = inside + pieces.length;
    // Part 0 has no pieces of its own, part 1 has them all.
    return [139, 139, 139, 12, 30, ...list, ...offset(at), 17, ...offset(chosen), 12, 37, ...offset(chosen + 1 + parts.length), 12, 36];
  };
  const at = start.length + listOf([top(0)]).length + rest.length;
  const place = [139 + 2, ...offset(at + shapes.length), 18];
  return [...start, ...listOf([top(at)]), ...rest, ...shapes, ...pieces, ...(parts ? [0, ...parts, ...listOf([[], place])] : []), ...charset];
}
/** An OpenType font whose letters are a CFF table. */
export const openType = (cff: number[], advances: number[], more: FontTable[]): Uint8Array => sfnt(0x4f54544f, [['CFF ', cff], ...restOf(advances), ...more]);

const COMMANDS: Record<string, number[]> = {
  hsbw: [13],
  sbw: [12, 7],
  rmoveto: [21],
  hmoveto: [22],
  vmoveto: [4],
  rlineto: [5],
  hlineto: [6],
  vlineto: [7],
  rrcurveto: [8],
  vhcurveto: [30],
  hvcurveto: [31],
  closepath: [9],
  callsubr: [10],
  return: [11],
  endchar: [14],
  seac: [12, 6],
  div: [12, 12],
  callothersubr: [12, 16],
  pop: [12, 17],
  setcurrentpoint: [12, 33],
  hstem: [1],
  // Type 2 only, as in a CFF table.
  hstemhm: [18],
  vstemhm: [23],
  hintmask: [19],
  rcurveline: [24],
  rlinecurve: [25],
  vvcurveto: [26],
  hhcurveto: [27],
  callgsubr: [29],
  hflex: [12, 34],
  flex: [12, 35],
  hflex1: [12, 36],
  flex1: [12, 37],
};

/**
 * A letter's program as a Type 1 font stores it, from its numbers and commands in words:
 * scrambled behind four bytes of noise, or plain when `scrambled` is false.
 */
export function charString(program: string, scrambled = true): Uint8Array {
  const plain: number[] = scrambled ? [0, 0, 0, 0] : [];
  for (const word of program.trim().split(/\s+/)) {
    const command = COMMANDS[word];
    const v = Number(word);
    if (command) plain.push(...command);
    // The bytes behind a hint mask are neither.
    else if (word.startsWith('#')) plain.push(parseInt(word.slice(1), 16));
    else if (v >= -107 && v <= 107) plain.push(v + 139);
    else if (v >= 108 && v <= 1131) plain.push(247 + ((v - 108) >> 8), (v - 108) & 255);
    else if (v >= -1131 && v <= -108) plain.push(251 + ((-v - 108) >> 8), (-v - 108) & 255);
    else {
      plain.push(255);
      fourBytes(plain, v);
    }
  }
  if (!scrambled) return Uint8Array.from(plain);
  let key = 4330;
  return Uint8Array.from(plain, (byte) => {
    const coded = byte ^ (key >> 8);
    key = ((coded + key) * 52845 + 22719) & 0xffff;
    return coded;
  });
}

const codes = (letters: readonly string[]) =>
  `/Encoding 256 array def 0 1 255 { Encoding exch /.notdef put } for ${letters
    .filter((letter) => letter.length === 1 || letter === 'space')
    .map((letter) => `Encoding ${letter === 'space' ? 32 : letter.charCodeAt(0)} /${letter} put`)
    .join(' ')}`;

/** PostScript that defines a Type 1 font: each letter's program by its name, and the pieces the letters share. */
export const type1Font = (name: string, letters: Record<string, string>, pieces: string[] = []): string =>
  `/${name} 8 dict dup begin /FontName /${name} def /FontType 1 def /FontMatrix [0.001 0 0 0.001 0 0] def /FontBBox [0 0 1000 1000] def ${codes(Object.keys(letters))}
/CharStrings 8 dict dup begin ${Object.entries(letters)
    .map(([letter, program]) => `/${letter} ${hex(charString(program))} def`)
    .join(' ')} end def
/Private 2 dict dup begin /Subrs [${pieces.map((piece) => hex(charString(piece))).join(' ')}] def end def end definefont pop`;

/** PostScript that defines a TrueType font (Type 42): the letters by name, in the order of the font's glyphs. */
export const type42Font = (name: string, letters: readonly string[], font: Uint8Array, extra = ''): string =>
  `/${name} 9 dict dup begin /FontName /${name} def /FontType 42 def /FontMatrix [1 0 0 1 0 0] def /FontBBox [0 0 1 1] def /PaintType 0 def ${codes(letters)}
/CharStrings 8 dict dup begin ${letters.map((letter, glyph) => `/${letter} ${glyph} def`).join(' ')} end def
/sfnts [${hex(Uint8Array.from([...font, 0]))}] def ${extra} end definefont pop`;
