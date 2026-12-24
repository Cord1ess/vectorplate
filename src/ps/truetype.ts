/**
 * Letter shapes from a TrueType font: a font file, or a font as PostScript carries it (Type 42),
 * with its tables in `sfnts` and each glyph either in the `glyf` table or handed over one by one.
 */
import { CLOSE, CURVE, LINE, MOVE, mapPoint, multiply, type Matrix } from '../scene.js';
import type { Segment } from './state.js';

/** A glyph made of other glyphs may nest this deep and have this many parts. No real font comes near. */
const DEEPEST = 6;
const MOST_PARTS = 64;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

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
    this.data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      this.data.set(part, at);
      at += part.length;
    }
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
    type Point = readonly [x: number, y: number, on: boolean];
    const point = (i: number): Point => [...mapPoint(matrix, xs[i]!, ys[i]!), (flags[i]! & 1) !== 0];
    const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, true];
    for (let c = 0, first = 0; c < contours; first = ends[c++]! + 1) {
      const ring = Array.from({ length: ends[c]! + 1 - first }, (_, i) => point(first + i));
      if (ring.length < 2) continue;
      // Start from a point on the curve: the first, the last, or halfway between them when both only pull.
      const [head, tail] = [ring[0]!, ring.at(-1)!];
      const start = head[2] ? head : tail[2] ? tail : middle(head, tail);
      const rest = head[2] ? ring.slice(1) : tail[2] ? ring.slice(0, -1) : ring;
      path.push([MOVE, start[0], start[1]]);
      let [from, pull]: [Point, Point | undefined] = [start, undefined];
      // A curve pulled by one point, written as one pulled by two.
      const curve = (to: Point, by: Point) => {
        path.push([
          CURVE,
          from[0] + ((by[0] - from[0]) * 2) / 3,
          from[1] + ((by[1] - from[1]) * 2) / 3,
          to[0] + ((by[0] - to[0]) * 2) / 3,
          to[1] + ((by[1] - to[1]) * 2) / 3,
          to[0],
          to[1],
        ]);
        from = to;
      };
      for (const next of [...rest, start]) {
        if (next[2]) {
          if (pull) curve(next, pull);
          else {
            path.push([LINE, next[0], next[1]]);
            from = next;
          }
          pull = undefined;
        } else {
          // Two pulling points in a row have a point on the curve halfway between them.
          if (pull) curve(middle(pull, next), pull);
          pull = next;
        }
      }
      path.push([CLOSE]);
    }
  }
}
