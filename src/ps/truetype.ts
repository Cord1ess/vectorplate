/**
 * Letter shapes from a TrueType font: a font file, or a font as PostScript carries it (Type 42),
 * with its tables in `sfnts` and each glyph either in the `glyf` table or handed over one by one.
 */
import { joined } from '../bytes.js';
import { CLOSE, CURVE, LINE, MOVE, multiply, type Matrix } from '../scene.js';
import type { Segment } from './state.js';

/** A glyph made of other glyphs may nest this deep and have this many parts. No real font comes near. */
const DEEPEST = 6;
const MOST_PARTS = 64;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** How high a small letter and a capital are, in ems. */
export interface Heights {
  small: number;
  capital: number;
}

export class TrueType {
  private readonly data: Uint8Array;
  private readonly tables = new Map<string, Uint8Array>();
  private readonly unitsPerEm: number;
  private readonly wideOffsets: boolean;
  /** How many glyphs have an advance of their own. The rest share the last one. */
  private readonly advances: number;

  /** `start`: where the font's list of tables lies, which is not at the front when a file holds several fonts. */
  constructor(sfnts: readonly Uint8Array[], start = 0) {
    // A string of odd length ends in a byte that only pads it.
    const parts = sfnts.map((part) => (part.length % 2 ? part.subarray(0, -1) : part));
    this.data = joined(parts);
    const all = view(this.data);
    for (let i = 0, p = start + 12; i < all.getUint16(start + 4); i++, p += 16) {
      const tag = String.fromCharCode(...this.data.subarray(p, p + 4));
      this.tables.set(tag, this.data.subarray(all.getUint32(p + 8), all.getUint32(p + 8) + all.getUint32(p + 12)));
    }
    const head = this.table('head');
    this.unitsPerEm = view(head).getUint16(18) || 1000;
    this.wideOffsets = view(head).getInt16(50) !== 0;
    this.advances = this.tables.has('hhea') ? view(this.table('hhea')).getUint16(34) : 0;
  }

  find(tag: string): Uint8Array | undefined {
    return this.tables.get(tag);
  }
  table(tag: string): Uint8Array {
    const found = this.tables.get(tag);
    if (!found) throw new RangeError(`The font has no ${tag} table`);
    return found;
  }

  /** By the font's own word. */
  get heights(): Heights | undefined {
    const table = this.tables.get('OS/2');
    if (!table || table.length < 90 || view(table).getUint16(0) < 2) return undefined;
    return { small: view(table).getInt16(86) / this.unitsPerEm, capital: view(table).getInt16(88) / this.unitsPerEm };
  }

  /** How far the pen moves after a glyph, in ems. */
  advance(glyph: number): number {
    const widths = this.tables.get('hmtx');
    if (!widths || !this.advances) return 0;
    return view(widths).getUint16(4 * Math.min(glyph, this.advances - 1)) / this.unitsPerEm;
  }

  /** A glyph as the font's own tables hold it. */
  private stored(glyph: number): Uint8Array | undefined {
    const [places, shapes] = [this.tables.get('loca'), this.tables.get('glyf')];
    if (!places || !shapes) return undefined;
    const at = (i: number) => (this.wideOffsets ? view(places).getUint32(4 * i) : 2 * view(places).getUint16(2 * i));
    return shapes.subarray(at(glyph), at(glyph + 1));
  }

  /** The outline of a glyph in ems, y up. `given` holds the glyphs that were handed over apart from the tables. */
  outline(glyph: number, given: (glyph: number) => Uint8Array | undefined): Segment[] {
    const path: Segment[] = [];
    const add = (index: number, matrix: Matrix, depth: number): void => {
      const bytes = given(index) ?? this.stored(index);
      // A glyph without a shape, such as a space, has no bytes at all.
      if (!bytes || bytes.length < 10) return;
      const v = view(bytes);
      const contours = v.getInt16(0);
      if (contours >= 0) return this.simple(bytes, contours, matrix, path);
      if (depth >= DEEPEST) return;
      for (let p = 10, parts = 0, more = true; more && parts < MOST_PARTS; parts++) {
        const flags = v.getUint16(p);
        const part = v.getUint16(p + 2);
        p += 4;
        const wide = (flags & 1) !== 0;
        const [one, two] = wide ? [v.getInt16(p), v.getInt16(p + 2)] : [v.getInt8(p), v.getInt8(p + 1)];
        p += wide ? 4 : 2;
        // Without the second flag the two numbers name points to lay on each other, which no font seen here does.
        const [dx, dy] = flags & 2 ? [one, two] : [0, 0];
        const fixed = (at: number) => v.getInt16(at) / 16384;
        let [a, b, c, d] = [1, 0, 0, 1];
        if (flags & 8) {
          a = d = fixed(p);
          p += 2;
        } else if (flags & 0x40) {
          [a, d] = [fixed(p), fixed(p + 2)];
          p += 4;
        } else if (flags & 0x80) {
          [a, b, c, d] = [fixed(p), fixed(p + 2), fixed(p + 4), fixed(p + 6)];
          p += 8;
        }
        add(part, multiply([a, b, c, d, dx, dy], matrix), depth + 1);
        more = (flags & 0x20) !== 0;
      }
    };
    add(glyph, [1 / this.unitsPerEm, 0, 0, 1 / this.unitsPerEm, 0, 0], 0);
    return path;
  }

  /** A glyph drawn with its own points: each contour is a ring of points on its curve and points that pull it. */
  private simple(bytes: Uint8Array, contours: number, matrix: Matrix, path: Segment[]): void {
    const v = view(bytes);
    let p = 10;
    const ends: number[] = [];
    for (let i = 0; i < contours; i++, p += 2) ends.push(v.getUint16(p));
    const count = contours ? ends[contours - 1]! + 1 : 0;
    p += 2 + v.getUint16(p);
    const flags = new Uint8Array(count);
    for (let i = 0; i < count;) {
      const flag = v.getUint8(p++);
      for (let repeat = flag & 8 ? v.getUint8(p++) + 1 : 1; repeat > 0 && i < count; repeat--) flags[i++] = flag;
    }
    // Each coordinate is a step from the one before: one byte with its sign in a flag, two bytes, or no step.
    const read = (short: number, same: number): number[] => {
      const values: number[] = [];
      for (let i = 0, value = 0; i < count; i++) {
        const flag = flags[i]!;
        if (flag & short) value += flag & same ? v.getUint8(p++) : 0 - v.getUint8(p++);
        else if (!(flag & same)) {
          value += v.getInt16(p);
          p += 2;
        }
        values.push(value);
      }
      return values;
    };
    const xs = read(2, 16);
    const ys = read(4, 32);
    const [a, b, c, d, e, f] = matrix;
    for (let contour = 0, first = 0; contour < contours; first = ends[contour++]! + 1) {
      const last = ends[contour]!;
      if (last <= first) continue;
      const on = (i: number) => (flags[i]! & 1) !== 0;
      const place = (i: number): [number, number] => [a * xs[i]! + c * ys[i]! + e, b * xs[i]! + d * ys[i]! + f];
      // Start from a point on the curve: the first, the last, or halfway between them when both only pull.
      let [startX, startY] = place(on(first) || !on(last) ? first : last);
      if (!on(first) && !on(last)) {
        const [x, y] = place(last);
        [startX, startY] = [(startX + x) / 2, (startY + y) / 2];
      }
      path.push([MOVE, startX, startY]);
      let [fromX, fromY, pullX, pullY] = [startX, startY, 0, 0];
      let pulled = false;
      // A curve pulled by one point, written as one pulled by two.
      const curve = (x: number, y: number) => {
        path.push([CURVE, fromX + ((pullX - fromX) * 2) / 3, fromY + ((pullY - fromY) * 2) / 3, x + ((pullX - x) * 2) / 3, y + ((pullY - y) * 2) / 3, x, y]);
        fromX = x;
        fromY = y;
      };
      const stop = on(first) || !on(last) ? last : last - 1;
      for (let i = on(first) ? first + 1 : first; i <= stop + 1; i++) {
        const [x, y] = i > stop ? [startX, startY] : place(i);
        if (i > stop || on(i)) {
          if (pulled) curve(x, y);
          else {
            path.push([LINE, x, y]);
            fromX = x;
            fromY = y;
          }
          pulled = false;
        } else {
          // Two pulling points in a row have a point on the curve halfway between them.
          if (pulled) curve((pullX + x) / 2, (pullY + y) / 2);
          pullX = x;
          pullY = y;
          pulled = true;
        }
      }
      path.push([CLOSE]);
    }
  }
}
