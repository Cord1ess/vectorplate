/** A font file, read far enough to draw a letter by its number in the font. */
import { Cff } from './cff.js';
import type { Segment } from './ps/state.js';
import { TrueType } from './ps/truetype.js';
import { BASELINE } from './textdoc.js';

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const tagAt = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));
/** Letters with colours or pictures of their own, which an outline does not show. */
const COLOURED = ['COLR', 'CBDT', 'sbix', 'SVG '];
/** Tables that name characters: Unicode in full first, then its first 65,536, then what symbol fonts use. */
const MAPS = [
  [3, 10],
  [0, 6],
  [0, 4],
  [3, 1],
  [0, 3],
  [0, 2],
  [0, 1],
  [0, 0],
  [3, 0],
];
/** Any font for Chinese or Japanese has it: "one". */
const IDEOGRAPH = '一';
const NAME = 6;
const VERSION = 5;

export class FontFile {
  /** Which edition of the font this is, in the font's own words. */
  readonly version: string;
  readonly count: number;
  private readonly tables: TrueType;
  private readonly cff?: Cff;
  private readonly map: (code: number) => number;
  private readonly outlines = new Map<number, readonly Segment[]>();

  private constructor(tables: TrueType) {
    this.tables = tables;
    this.version = nameIn(tables, VERSION);
    const cff = tables.find('CFF ');
    if (cff) this.cff = new Cff(cff);
    else if (!tables.find('glyf') || !tables.find('loca')) throw new RangeError('The font has no outlines');
    this.count = this.cff?.count ?? view(tables.table('maxp')).getUint16(4);
    this.map = characterMap(tables.find('cmap'));
  }

  /**
   * The font called `name` in a file, which may be a collection of several. Nothing when the file
   * does not hold it, or not as plain outlines: a packed web font, a font in colours, a font whose
   * weight can be varied and that is asked for in another weight than its own.
   */
  static open(data: Uint8Array, name: string): FontFile | undefined {
    try {
      const starts = tagAt(data, 0) === 'ttcf' ? Array.from({ length: view(data).getUint32(8) }, (_, i) => view(data).getUint32(12 + 4 * i)) : [0];
      for (const start of starts) {
        if (!['\0\x01\0\0', 'OTTO', 'true'].includes(tagAt(data, start))) continue;
        const tables = new TrueType([data], start);
        if ((starts.length > 1 || tables.find('fvar')) && nameIn(tables, NAME) !== name) continue;
        if (COLOURED.some((tag) => tables.find(tag))) continue;
        return new FontFile(tables);
      }
    } catch {
      // A damaged font is no font: the browser may still know what to do with it.
    }
    return undefined;
  }

  /** The number of the letter a character has when nothing is joined or replaced; 0 when the font lacks it. */
  glyph(char: string): number {
    return this.map(char.codePointAt(0) ?? 0);
  }
  /** How high a small letter is, in ems: an x, as it is drawn. */
  get small(): number {
    return Math.max(0, ...this.outline(this.glyph('x')).flatMap(([, ...xy]) => xy.filter((_, i) => i % 2)));
  }
  /** Whether the font says which character each letter draws. A copy that is cut down may not. */
  get mapped(): boolean {
    return !!this.tables.find('cmap');
  }
  /** How high a small letter and a capital are, in ems, by the font's own word. */
  get heights(): { small: number; capital: number } | undefined {
    const table = this.tables.find('OS/2');
    if (!table || table.length < 90 || view(table).getUint16(0) < 2) return undefined;
    const em = view(this.tables.table('head')).getUint16(18) || 1000;
    return { small: view(table).getInt16(86) / em, capital: view(table).getInt16(88) / em };
  }
  /** In a line that runs downwards: how far a letter's baseline lies below the top of its square, in ems. */
  get standing(): number {
    if (this.glyph(IDEOGRAPH)) return BASELINE;
    // A font without such characters has its capitals in the middle.
    const capital = this.outline(this.glyph('H')).flatMap(([, ...xy]) => xy.filter((_, i) => i % 2));
    return capital.length ? 0.5 + Math.max(...capital) / 2 : BASELINE;
  }
  /** How far the pen moves after a letter, in ems. */
  advance(glyph: number): number {
    return this.tables.advance(glyph);
  }
  /** A letter's outline in ems, y up. */
  outline(glyph: number): readonly Segment[] {
    let path = this.outlines.get(glyph);
    if (!path) this.outlines.set(glyph, (path = this.cff ? this.cff.outline(glyph) : this.tables.outline(glyph, () => undefined)));
    return path;
  }
}

/** One of the names a font gives itself. */
function nameIn(tables: TrueType, wanted: number): string {
  const b = tables.find('name');
  if (!b) return '';
  const v = view(b);
  const texts = v.getUint16(4);
  let found = '';
  for (let i = 0, p = 6; i < v.getUint16(2); i++, p += 12) {
    if (v.getUint16(p + 6) !== wanted) continue;
    const from = texts + v.getUint16(p + 10);
    const bytes = b.subarray(from, from + v.getUint16(p + 8));
    const [platform, language] = [v.getUint16(p), v.getUint16(p + 4)];
    const wide = platform !== 1;
    let text = '';
    for (let k = 0; k < bytes.length; k += wide ? 2 : 1) text += String.fromCharCode(wide ? (bytes[k]! << 8) | (bytes[k + 1] ?? 0) : bytes[k]!);
    // English as Windows has it is what Illustrator writes down; any other will do without it.
    if (platform === 3 && language === 0x409) return text;
    found ||= text;
  }
  return found;
}

function characterMap(b: Uint8Array | undefined): (code: number) => number {
  if (!b) return () => 0;
  const v = view(b);
  const kept = new Map<string, number>();
  for (let i = 0, p = 4; i < v.getUint16(2); i++, p += 8) kept.set(`${v.getUint16(p)},${v.getUint16(p + 2)}`, v.getUint32(p + 4));
  for (const kind of MAPS) {
    const at = kept.get(kind.join());
    if (at === undefined) continue;
    const format = v.getUint16(at);
    if (format === 12) {
      const groups = v.getUint32(at + 12);
      return (code) => {
        let [low, high] = [0, groups - 1];
        while (low <= high) {
          const middle = (low + high) >> 1;
          const p = at + 16 + 12 * middle;
          if (code < v.getUint32(p)) high = middle - 1;
          else if (code > v.getUint32(p + 4)) low = middle + 1;
          else return v.getUint32(p + 8) + code - v.getUint32(p);
        }
        return 0;
      };
    }
    if (format === 4) {
      const twice = v.getUint16(at + 6);
      const [ends, begins] = [at + 14, at + 16 + twice];
      return (code) => {
        if (code > 0xffff) return 0;
        for (let i = 0; i < twice; i += 2) {
          if (code > v.getUint16(ends + i)) continue;
          const first = v.getUint16(begins + i);
          if (code < first) return 0;
          const shift = v.getUint16(begins + twice + i);
          const place = begins + 2 * twice + i;
          const list = v.getUint16(place);
          if (!list) return (code + shift) & 0xffff;
          const p = place + list + 2 * (code - first);
          const glyph = p + 1 < b.length ? v.getUint16(p) : 0;
          return glyph && (glyph + shift) & 0xffff;
        }
        return 0;
      };
    }
  }
  return () => 0;
}
