/** Shadings that are kept as meshes: patches, triangles, and a function over the plane. */
import { emptyBounds, include, mapPoint, multiply, type Bounds, type Matrix, type NamedPatches, type Tone } from '../scene.js';
import { BitReader, bytesOf, numbersIn, type Fn } from './functions.js';
import { Arr, type Dict } from './objects.js';
import type { Space } from './spaces.js';

type Colours = Pick<Space, 'size' | 'toInk' | 'toTone'>;

export interface Mesh {
  kind: 'mesh';
  patches: Float32Array;
  named?: NamedPatches[];
  bounds: Bounds;
}

type Point = readonly [number, number];
interface Vertex {
  at: Point;
  color: Tone;
}

/** Numbers of patches a mesh may hold. */
const MOST = 4e6;
/** Squares along each side that a function over the plane is cut into. */
const CELLS = 32;

export const toneOf = ({ toTone, toInk }: Colours, v: readonly number[]): Tone => toTone?.(v) ?? { color: toInk(v) };

/** Flags, points and colours from a list of numbers or from packed bits. */
function source(dict: Dict, space: Colours, ctm: Matrix, fn?: Fn) {
  const data = dict.get('DataSource');
  const comps = fn ? 1 : space.size;
  const tone = (v: number[]) => toneOf(space, fn ? fn(v) : v);
  if (data instanceof Arr) {
    let at = 0;
    const take = () => Number(data.items[at++] ?? 0);
    return {
      done: () => at >= data.items.length,
      flag: take,
      point: (): Point => mapPoint(ctm, take(), take()),
      color: () => tone(Array.from({ length: comps }, take)),
      next: () => undefined,
    };
  }
  const bits = new BitReader(bytesOf(data));
  const [bc, bv, bf] = ['BitsPerCoordinate', 'BitsPerComponent', 'BitsPerFlag'].map((k) => Number(dict.get(k) ?? 8)) as [number, number, number];
  const decode = numbersIn(dict.get('Decode'));
  const scaled = (n: number, i: number) => decode[i * 2]! + (bits.read(n) / (2 ** n - 1)) * (decode[i * 2 + 1]! - decode[i * 2]!);
  return {
    done: () => bits.done,
    flag: () => bits.read(bf) & 3,
    point: (): Point => mapPoint(ctm, scaled(bc, 0), scaled(bc, 1)),
    color: () => tone(Array.from({ length: comps }, (_, i) => scaled(bv, 2 + i))),
    /** Each patch or corner starts on a whole byte. */
    next: () => bits.align(),
  };
}

class Patches {
  private readonly out: number[] = [];
  /** The same patches in the named inks of each canvas that they have any of. */
  private readonly named = new Map<number, number[]>();
  private readonly bounds = emptyBounds();

  get full(): boolean {
    return this.out.length >= MOST;
  }
  /** Twelve points around the patch, then the colours of its four corners. */
  add(ring: readonly Point[], colors: readonly Tone[]): void {
    const before = this.out.length;
    for (const [x, y] of ring) {
      this.out.push(x, y);
      include(this.bounds, x, y);
    }
    for (const { color } of colors) this.out.push(...color);
    // A colour lists every named ink of its space, also one it has nothing of, so none is missing from the first patch on.
    const named = new Set(colors.flatMap(({ spots = [] }) => spots.map(([ink]) => Math.floor(ink / 3))));
    for (const canvas of named) {
      const own = this.named.get(canvas) ?? [];
      this.named.set(canvas, own);
      for (let i = before; i < before + 24; i++) own.push(this.out[i]!);
      for (const { spots = [] } of colors) {
        const three = [0, 0, 0, 0];
        for (const [ink, amount] of spots) if (Math.floor(ink / 3) === canvas) three[ink % 3] = amount;
        own.push(...three);
      }
    }
  }
  /** A patch with straight sides. With two corners in one place it is a triangle, blended exactly as one. */
  flat(a: Vertex, b: Vertex, c: Vertex, d: Vertex): void {
    const corners = [a, b, c, d];
    const ring = corners.flatMap(({ at: [x, y] }, i) => {
      const [nx, ny] = corners[(i + 1) % 4]!.at;
      return [0, 1 / 3, 2 / 3].map((t): Point => [x + (nx - x) * t, y + (ny - y) * t]);
    });
    this.add(
      ring,
      corners.map((corner) => corner.color),
    );
  }
  done(): Mesh | undefined {
    if (!this.out.length) return undefined;
    const named = [...this.named].map(([canvas, patches]) => ({ canvas, patches: Float32Array.from(patches) }));
    return { kind: 'mesh', patches: Float32Array.from(this.out), ...(named.length && { named }), bounds: this.bounds };
  }
}

/** Coons patches (type 6) and tensor patches (type 7), whose four inner points are left out. */
export function patchMesh(dict: Dict, space: Colours, ctm: Matrix, type: 6 | 7, fn?: Fn): Mesh | undefined {
  const read = source(dict, space, ctm, fn);
  const mesh = new Patches();
  let ring: Point[] = [];
  let colors: Tone[] = [];
  const total = type === 6 ? 12 : 16;
  while (!read.done() && !mesh.full) {
    const flag = read.flag();
    // A patch can reuse one edge of the patch before it.
    const points: Point[] = flag && ring.length ? [0, 1, 2, 3].map((i) => ring[(flag * 3 + i) % 12]!) : [];
    const nextColors = flag && colors.length ? [colors[flag]!, colors[(flag + 1) % 4]!] : [];
    while (points.length < total) points.push(read.point());
    while (nextColors.length < 4) nextColors.push(read.color());
    read.next();
    ring = points.slice(0, 12);
    colors = nextColors;
    mesh.add(ring, colors);
  }
  return mesh.done();
}

/** Triangles with a colour at each corner: one by one (type 4) or as rows of a net (type 5). */
export function triangleMesh(dict: Dict, space: Colours, ctm: Matrix, type: 4 | 5, fn?: Fn): Mesh | undefined {
  const read = source(dict, space, ctm, fn);
  const mesh = new Patches();
  const corner = (): Vertex => {
    const vertex = { at: read.point(), color: read.color() };
    read.next();
    return vertex;
  };
  const triangle = (a: Vertex, b: Vertex, c: Vertex) => mesh.flat(a, b, c, c);
  if (type === 4) {
    let last: Vertex[] = [];
    while (!read.done() && !mesh.full) {
      const flag = read.flag();
      const next = [corner()];
      if (flag === 0 || last.length < 3) {
        // A new triangle brings all three corners; the flags of the other two mean nothing.
        while (next.length < 3 && !read.done()) {
          read.flag();
          next.push(corner());
        }
        if (next.length < 3) break;
        last = next;
      } else last = [last[flag === 1 ? 1 : 0]!, last[2]!, next[0]!];
      triangle(last[0]!, last[1]!, last[2]!);
    }
  } else {
    const perRow = Math.max(2, Number(dict.get('VerticesPerRow') ?? 2));
    let above: Vertex[] = [];
    while (!read.done() && !mesh.full) {
      const row: Vertex[] = [];
      while (row.length < perRow && !read.done()) row.push(corner());
      if (row.length < perRow) break;
      for (let i = 0; above.length && i + 1 < perRow; i++) {
        triangle(above[i]!, above[i + 1]!, row[i]!);
        triangle(above[i + 1]!, row[i]!, row[i + 1]!);
      }
      above = row;
    }
  }
  return mesh.done();
}

/** A colour for every point of a rectangle (type 1), as a net of small squares. */
export function functionMesh(dict: Dict, space: Colours, ctm: Matrix, fn: Fn): Mesh | undefined {
  const [x0 = 0, x1 = 1, y0 = 0, y1 = 1] = numbersIn(dict.get('Domain'));
  const own = numbersIn(dict.get('Matrix'));
  const matrix = own.length === 6 ? multiply(own as unknown as Matrix, ctm) : ctm;
  const rows = Array.from({ length: CELLS + 1 }, (_, j) =>
    Array.from({ length: CELLS + 1 }, (_, i): Vertex => {
      const [x, y] = [x0 + (i / CELLS) * (x1 - x0), y0 + (j / CELLS) * (y1 - y0)];
      return { at: mapPoint(matrix, x, y), color: toneOf(space, fn([x, y])) };
    }),
  );
  const mesh = new Patches();
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) mesh.flat(rows[j]![i]!, rows[j]![i + 1]!, rows[j + 1]![i + 1]!, rows[j + 1]![i]!);
  return mesh.done();
}
