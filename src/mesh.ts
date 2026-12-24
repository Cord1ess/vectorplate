import { after, sharedKernel, type Kernel } from './kernel.js';
import { ALONG, inside, rates, SLOPES_SIZE, TWISTS, UPWARD, weights, type EdgeCurve, type GridPatch, type Weights } from './meshflow.js';
import { emptyBounds, include, PATCH_SIZE, type Matrix, type MeshNode } from './scene.js';

/** A block of pixels, one RGBA buffer per plate canvas. */
export interface MeshPixels {
  cmy: Uint8ClampedArray;
  k: Uint8ClampedArray;
  width: number;
  height: number;
  /** For each row, the first pixel that will be seen and the one after the last. No other needs painting. */
  rows?: Int32Array;
  /** Where all this lies in the memory of the kernel, which then paints. */
  inKernel?: { calls: Kernel['calls']; work: number; grid: number; cmy: number; k: number; rows: number };
}

/** Clear pixels to paint on. They are good until this is called again, as all share one place. */
export function meshPixels(width: number, height: number, rows?: Int32Array): MeshPixels {
  const bytes = width * height * 4;
  const kernel = sharedKernel();
  if (!kernel) return { cmy: new Uint8ClampedArray(bytes), k: new Uint8ClampedArray(bytes), width, height, ...(rows && { rows }) };
  const work = after(kernel.calls.freeAt.value, 0);
  const grid = after(work, WORK * 8);
  const rowsAt = after(grid, GRID * 8);
  const cmy = after(rowsAt, height * 8);
  const k = cmy + bytes;
  const memory = kernel.room(k + bytes);
  if (rows) new Int32Array(memory, rowsAt, height * 2).set(rows);
  return {
    cmy: new Uint8ClampedArray(memory, cmy, bytes).fill(0),
    k: new Uint8ClampedArray(memory, k, bytes).fill(0),
    width,
    height,
    ...(rows && { rows }),
    inKernel: { calls: kernel.calls, work, grid, cmy, k, rows: rows ? rowsAt : 0 },
  };
}

/** The same with each pixel as one number, which is much quicker to write: red in the lowest byte, as every browser's computer has it. */
interface Pixels {
  cmy: Uint32Array;
  k: Uint32Array;
  width: number;
  height: number;
  rows?: Int32Array;
}
const whole = (bytes: Uint8ClampedArray) => new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const level = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0);

const cubic = (a: number, b: number, c: number, d: number, t: number) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

/** Moves every point of the patches through `m`, where they are. */
export function movePatches(patches: Float32Array, m: Matrix): void {
  for (let at = 0; at < patches.length; at += PATCH_SIZE) {
    for (let i = at; i < at + 24; i += 2) {
      const [x, y] = [patches[i]!, patches[i + 1]!];
      patches[i] = m[0] * x + m[2] * y + m[4];
      patches[i + 1] = m[1] * x + m[3] * y + m[5];
    }
  }
}

/** Numbers kept for a corner of a patch's grid. */
const CELL = 7;
/** The most pieces a patch's side is painted in. */
const FINEST = 128;
/** How far a side painted in straight pieces may lie from its curve, in pixels. */
const OFF = 0.25;

/** Room to work in, made once: a design can hold tens of thousands of meshes, most of them tiny. */
const px = new Float64Array(24);
/**
 * What the grid of a patch is worked out from, in this order: `px`, `sides`, the four inks and the
 * opacity of each corner in turn, and the slopes.
 */
const SIDES = 24;
const VALUES = SIDES + (FINEST + 1) * 8;
const SLOPES = VALUES + 20;
const WORK = SLOPES + SLOPES_SIZE;
const ownWork = new Float64Array(WORK);
/** For each corner of the grid a patch is cut into: x, y, four colours and how opaque. */
const GRID = (FINEST + 1) * (FINEST + 1) * CELL;
const ownGrid = new Float64Array(GRID);
/** The four sides at each step along them: bottom and top by u, left and right by v, each x then y. */
const sides = new Float64Array((FINEST + 1) * 8);

/** How far the point of `px` numbered `i` lies from the middle between its neighbours `before` and `after`, twice over. */
const bendAt = (before: number, i: number, after: number) =>
  Math.hypot(px[before * 2]! - 2 * px[i * 2]! + px[after * 2]!, px[before * 2 + 1]! - 2 * px[i * 2 + 1]! + px[after * 2 + 1]!);

/** How many straight pieces keep a curve that bends this much within `OFF` of itself. */
const piecesOf = (bend: number) => Math.sqrt((0.75 * bend) / OFF);

/**
 * In how many straight pieces the side from corner `corner` to the next is painted. This rests on the
 * side alone, so two patches that share one paint the same line and leave no gap. The nearest power
 * of two, so that one grid can hold the pieces of all four sides.
 */
function sidePieces(corner: number): number {
  const from = corner * 3;
  const pieces = piecesOf(Math.max(bendAt(from, from + 1, from + 2), bendAt(from + 1, from + 2, (from + 3) % 12)));
  let count = 1;
  while (count * Math.SQRT2 < pieces && count < FINEST) count *= 2;
  return count;
}

/** Puts a side's points into `sides` from `to` on, at each of `n` steps: on the curve where a piece ends, on a straight line between. */
function laySide(p0: number, p1: number, p2: number, p3: number, pieces: number, n: number, to: number): void {
  const each = n / pieces;
  for (let a = 0; a < 2; a++) {
    let start = px[p0 * 2 + a]!;
    sides[to + a] = start;
    for (let piece = 1; piece <= pieces; piece++) {
      const end = cubic(px[p0 * 2 + a]!, px[p1 * 2 + a]!, px[p2 * 2 + a]!, px[p3 * 2 + a]!, piece / pieces);
      for (let i = 1; i <= each; i++) sides[((piece - 1) * each + i) * 8 + to + a] = start + ((end - start) * i) / each;
      start = end;
    }
  }
}

/**
 * How many pieces each way a patch is painted in: enough for its shape, given its twelve points in
 * `px`, for its colours, which change by `range` (0–1) at most, to run on without steps, and a
 * multiple of `most`, the pieces of its most bent side.
 */
function piecesFor(size: number, range: number, most: number): number {
  const twist = Math.hypot(px[0]! - px[6]! + px[12]! - px[18]!, px[1]! - px[7]! + px[13]! - px[19]!) / 3;
  // A colour painted in n straight pieces is off by a quarter of its range / n²: this keeps it within half a level of 255.
  const color = Math.sqrt(range * 128);
  const pieces = Math.min(Math.max(piecesOf(twist), color), size / 1.5);
  return Math.min(FINEST, Math.max(1, Math.round(pieces / most)) * most);
}

/** The most any of `channels` values differs between the four corners kept from `at`, or `least`. */
function rangeOf(values: Float32Array, at: number, channels: number, least: number): number {
  let range = least;
  for (let k = at; k < at + channels; k++) {
    const [a, b, c, d] = [values[k]!, values[k + channels]!, values[k + 2 * channels]!, values[k + 3 * channels]!];
    range = Math.max(range, Math.max(a, b, c, d) - Math.min(a, b, c, d));
  }
  return range;
}

/**
 * Paints Coons patches with smoothly blended corner colours. `toPixels` maps
 * their points onto the pixels. Colours are ink amounts 0–1 and are written
 * as light left over (1 − ink); for RGB pass `additive`. `opacities` and `slopes` are as a mesh node keeps them.
 */
export function paintPatches(
  patches: Float32Array,
  toPixels: Matrix,
  out: MeshPixels,
  additive = false,
  { opacities, slopes }: Pick<MeshNode, 'opacities' | 'slopes'> = {},
): void {
  const [ma, mb, mc, md, me, mf] = toPixels;
  const { inKernel } = out;
  const work = inKernel ? new Float64Array(out.cmy.buffer, inKernel.work, WORK) : ownWork;
  const grid = inKernel ? new Float64Array(out.cmy.buffer, inKernel.grid, GRID) : ownGrid;
  const pixels: Pixels = { cmy: whole(out.cmy), k: whole(out.k), width: out.width, height: out.height, ...(out.rows && { rows: out.rows }) };
  for (let at = 0; at < patches.length; at += PATCH_SIZE) {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 24; i += 2) {
      const [u, v] = [patches[at + i]!, patches[at + i + 1]!];
      const x = (px[i] = ma * u + mc * v + me);
      const y = (px[i + 1] = mb * u + md * v + mf);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x1 < 0 || y1 < 0 || x0 > out.width || y0 > out.height) continue;
    const [bottom, right, top, left] = [sidePieces(0), sidePieces(1), sidePieces(2), sidePieces(3)];
    const range = rangeOf(patches, at + 24, 4, opacities ? rangeOf(opacities, (at / PATCH_SIZE) * 4, 1, 0) : 0);
    const n = piecesFor(Math.max(x1 - x0, y1 - y0), range, Math.max(bottom, right, top, left));
    const row = (n + 1) * CELL;
    const c = at + 24;
    const o = (at / PATCH_SIZE) * 4;
    const from = (at / PATCH_SIZE) * SLOPES_SIZE;
    if (n === 1) {
      // Small on screen: the patch is its four corners, which are every third point round it.
      for (let corner = 0; corner < 4; corner++) {
        const g = corner === 0 ? 0 : corner === 1 ? CELL : corner === 2 ? row + CELL : row;
        grid[g] = px[corner * 6]!;
        grid[g + 1] = px[corner * 6 + 1]!;
        for (let k = 0; k < 4; k++) {
          const ink = patches[c + corner * 4 + k]!;
          grid[g + 2 + k] = 255 * (additive ? ink : 1 - ink);
        }
        grid[g + 6] = opacities ? 255 * opacities[o + corner]! : 255;
      }
    } else {
      // Sides run 0→1 (u), 1→2 (v), 2→3 (u back), 3→0 (v back); point k of the twelve is at px[k * 2].
      laySide(0, 1, 2, 3, bottom, n, 0);
      laySide(9, 8, 7, 6, top, n, 2);
      laySide(0, 11, 10, 9, left, n, 4);
      laySide(3, 4, 5, 6, right, n, 6);
      work.set(px);
      for (let i = 0; i < (n + 1) * 8; i++) work[SIDES + i] = sides[i]!;
      for (let corner = 0; corner < 4; corner++) {
        for (let k = 0; k < 4; k++) work[VALUES + corner * 5 + k] = patches[c + corner * 4 + k]!;
        work[VALUES + corner * 5 + 4] = opacities ? opacities[o + corner]! : 1;
      }
      if (slopes) for (let i = 0; i < SLOPES_SIZE; i++) work[SLOPES + i] = slopes[from + i]!;
      if (inKernel) inKernel.calls.fillGrid(inKernel.work, inKernel.grid, n, slopes !== undefined, additive);
      else fillGrid(work, grid, n, slopes !== undefined, additive);
    }
    if (inKernel) {
      inKernel.calls.paintGrid(inKernel.grid, n, inKernel.cmy, inKernel.k, out.width, out.height, inKernel.rows);
      continue;
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * row + i * CELL;
        triangle(grid, a, a + CELL, a + row, pixels);
        triangle(grid, a + CELL, a + row + CELL, a + row, pixels);
      }
    }
  }
}

/** Works out the corners of the grid. `sloped`: the colours run by their slopes, else straight. */
function fillGrid(work: Float64Array, grid: Float64Array, n: number, sloped: boolean, additive: boolean): void {
  const way = (t: number): Weights => (sloped ? weights(t) : [1 - t, t, 0, 0]);
  const across = Array.from({ length: n + 1 }, (_, i) => way(i / n));
  /** For each channel, what its value takes from the four weights across. The same all along a row. */
  const row = new Float64Array(20);
  let g = 0;
  for (let j = 0; j <= n; j++) {
    const v = j / n;
    const [v0, v1, v2, v3] = across[j]!;
    for (let k = 0; k < 5; k++) {
      const c = VALUES + k;
      const s = SLOPES + k;
      row[k] = v0 * work[c]! + v1 * work[c + 15]!;
      row[k + 5] = v0 * work[c + 5]! + v1 * work[c + 10]!;
      if (!sloped) continue;
      row[k] = row[k]! + (v2 * work[s + 30]! + v3 * work[s + 35]!);
      row[k + 5] = row[k + 5]! + (v2 * work[s + 10]! + v3 * work[s + 15]!);
      row[k + 10] = v0 * work[s]! + v1 * work[s + 20]! + (v2 * work[s + 40]! + v3 * work[s + 55]!);
      row[k + 15] = v0 * work[s + 5]! + v1 * work[s + 25]! + (v2 * work[s + 45]! + v3 * work[s + 50]!);
    }
    for (let i = 0; i <= n; i++, g += CELL) {
      const u = i / n;
      for (let a = 0; a < 2; a++) {
        const flat = (1 - v) * ((1 - u) * work[a]! + u * work[6 + a]!) + v * ((1 - u) * work[18 + a]! + u * work[12 + a]!);
        const [bottom, top] = [work[SIDES + i * 8 + a]!, work[SIDES + i * 8 + 2 + a]!];
        const [left, right] = [work[SIDES + j * 8 + 4 + a]!, work[SIDES + j * 8 + 6 + a]!];
        grid[g + a] = (1 - v) * bottom + v * top + (1 - u) * left + u * right - flat;
      }
      const [u0, u1, u2, u3] = across[i]!;
      for (let k = 0; k < 5; k++) {
        const value = u0 * row[k]! + u1 * row[k + 5]! + (u2 * row[k + 10]! + u3 * row[k + 15]!);
        grid[g + 2 + k] = 255 * (additive || k === 4 ? value : 1 - value);
      }
    }
  }
}

/** Half a level, and a hair more: a colour that lies between two levels all over must not flicker between them. */
const HALF = 0.5 + 1e-9;
/** Neighbours share edges; a hair of overlap keeps pinholes out. */
const SLACK = -1e-3;

/** Paints one triangle. Most are a few pixels large, so what can be worked out once for all its rows is. */
function triangle(g: Float64Array, a: number, b: number, c: number, out: Pixels): void {
  const ax = g[a]!;
  const ay = g[a + 1]!;
  const bx = g[b]! - ax;
  const by = g[b + 1]! - ay;
  const cx = g[c]! - ax;
  const cy = g[c + 1]! - ay;
  const area = bx * cy - cx * by;
  if (area < 1e-9 && area > -1e-9) return;
  const { cmy, k, width, rows } = out;
  const left = Math.max(0, Math.floor(ax + Math.min(0, bx, cx) - 0.5));
  const right = Math.min(width - 1, Math.ceil(ax + Math.max(0, bx, cx) - 0.5));
  const [x0, x1] = [left + 0.5 - ax, right + 0.5 - ax];
  const [above, below] = [Math.min(0, by, cy), Math.max(0, by, cy)];
  const hair = (above - below) * 2 * SLACK + 1e-9;
  let y0 = Math.max(0, Math.ceil(ay + above - 0.5 - hair));
  let y1 = Math.min(out.height - 1, Math.floor(ay + below - 0.5 + hair));
  if (rows) {
    while (y0 <= y1 && (rows[y0 * 2]! > right || rows[y0 * 2 + 1]! <= left)) y0++;
    while (y0 <= y1 && (rows[y1 * 2]! > right || rows[y1 * 2 + 1]! <= left)) y1--;
  }
  if (y1 < y0 || x1 < x0) return;
  const over = 1 / area;
  const stepB = cy * over;
  const stepC = -by * over;
  const stepA = -stepB - stepC;
  const [perA, perB, perC] = [1 / stepA, 1 / stepB, 1 / stepC];
  const [downB, downC] = [-cx * over, bx * over];
  // Every value runs on evenly: from corner a, so much for a pixel to the right and so much for one down.
  const a0 = g[a + 2]!;
  const a1 = g[a + 3]!;
  const a2 = g[a + 4]!;
  const a3 = g[a + 5]!;
  const a4 = g[a + 6]!;
  const [b0, b1, b2, b3, b4] = [g[b + 2]! - a0, g[b + 3]! - a1, g[b + 4]! - a2, g[b + 5]! - a3, g[b + 6]! - a4];
  const [e0, e1, e2, e3, e4] = [g[c + 2]! - a0, g[c + 3]! - a1, g[c + 4]! - a2, g[c + 5]! - a3, g[c + 6]! - a4];
  const [d0, d1, d2, d3, d4] = [stepB * b0 + stepC * e0, stepB * b1 + stepC * e1, stepB * b2 + stepC * e2, stepB * b3 + stepC * e3, stepB * b4 + stepC * e4];
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    const rowB = downB * py;
    const rowC = downC * py;
    // The stretch of the row where all three weights are above zero, measured from corner a.
    let low = x0;
    let high = x1;
    const atA = (SLACK - 1 + rowB + rowC) * perA;
    if (stepA > 0) low = Math.max(low, atA);
    else if (stepA < 0) high = Math.min(high, atA);
    else if (1 - rowB - rowC < SLACK) continue;
    const atB = (SLACK - rowB) * perB;
    if (stepB > 0) low = Math.max(low, atB);
    else if (stepB < 0) high = Math.min(high, atB);
    else if (rowB < SLACK) continue;
    const atC = (SLACK - rowC) * perC;
    if (stepC > 0) low = Math.max(low, atC);
    else if (stepC < 0) high = Math.min(high, atC);
    else if (rowC < SLACK) continue;
    let x = Math.ceil(low + ax - 0.5 - 1e-9);
    let end = Math.floor(high + ax - 0.5) + 1;
    if (rows) {
      x = Math.max(x, rows[y * 2]!);
      end = Math.min(end, rows[y * 2 + 1]!);
    }
    if (end <= x) continue;
    const px = x + 0.5 - ax;
    const wb = rowB + px * stepB;
    const wc = rowC + px * stepC;
    // Half a level more, as whole numbers are cut off below.
    let c0 = a0 + wb * b0 + wc * e0 + HALF;
    let c1 = a1 + wb * b1 + wc * e1 + HALF;
    let c2 = a2 + wb * b2 + wc * e2 + HALF;
    let c3 = a3 + wb * b3 + wc * e3 + HALF;
    let c4 = a4 + wb * b4 + wc * e4 + HALF;
    for (let i = y * width + x, stop = y * width + end; i < stop; i++) {
      const alpha = level(c4) << 24;
      cmy[i] = alpha | (level(c2) << 16) | (level(c1) << 8) | level(c0);
      k[i] = alpha | (level(c3) * 0x010101);
      c0 += d0;
      c1 += d1;
      c2 += d2;
      c3 += d3;
      c4 += d4;
    }
  }
}

/** Between two cuts, a side is one curve: where it starts and ends, and how it leaves and arrives there, each x then y. */
interface Piece {
  from: [number, number];
  to: [number, number];
  leaves: [number, number];
  arrives: [number, number];
}

/** A side of a patch made of one or more curves, each taking the share of the way along that its length gives it. */
class Side {
  /** Where its curves start and end along the way, from 0 to 1. */
  readonly stops: number[] = [0];

  constructor(private readonly edge: EdgeCurve) {
    const lengths: number[] = [];
    for (let i = 0; i + 7 < edge.length; i += 6) lengths.push(Math.hypot(edge[i + 6]! - edge[i]!, edge[i + 7]! - edge[i + 1]!));
    const whole = lengths.reduce((a, b) => a + b, 0);
    let gone = 0;
    lengths.forEach((length, i) => {
      gone += length;
      this.stops.push(i === lengths.length - 1 ? 1 : whole ? gone / whole : (i + 1) / lengths.length);
    });
  }

  /** The part from `start` to `end` of the way, with no stop between them. */
  piece(start: number, end: number): Piece {
    const middle = (start + end) / 2;
    const curve = Math.max(
      0,
      this.stops.findLastIndex((stop, i) => stop <= middle && i < this.stops.length - 1),
    );
    const first = this.stops[curve]!;
    const share = this.stops[curve + 1]! - first;
    const [s, t] = [(start - first) / share, (end - first) / share];
    const at = (n: number, a: number) => this.edge[curve * 6 + n * 2 + a]!;
    const point = (x: number, a: number) => cubic(at(0, a), at(1, a), at(2, a), at(3, a), x);
    const pace = (x: number, a: number) =>
      3 * (t - s) * ((1 - x) ** 2 * (at(1, a) - at(0, a)) + 2 * (1 - x) * x * (at(2, a) - at(1, a)) + x * x * (at(3, a) - at(2, a)));
    return { from: [point(s, 0), point(s, 1)], to: [point(t, 0), point(t, 1)], leaves: [pace(s, 0), pace(s, 1)], arrives: [pace(t, 0), pace(t, 1)] };
  }
}

/** Where two facing sides have their stops, together. */
function cutsOf(a: Side, b: Side): number[] {
  return [...a.stops, ...b.stops].sort((x, y) => x - y).filter((stop, i, all) => i === 0 || stop - all[i - 1]! > 1e-6);
}

const SOLID = [1, 1, 1, 1];

/**
 * The patches of one mesh while it is read: a list that grows as numbers, since a
 * design can hold hundreds of thousands, and the box around them.
 */
export class PatchList {
  readonly bounds = emptyBounds();
  private data = new Float32Array(PATCH_SIZE * 64);
  private used = 0;
  /** Of every corner so far, from the first patch that is not solid. */
  private seen?: number[];
  /** Of every patch so far, from the first whose colours do not run straight. */
  private slopes?: Float32Array;

  get count(): number {
    return this.used / PATCH_SIZE;
  }

  /** Room for `count` more patches after the ones already there. */
  private room(count: number): Float32Array {
    const need = this.used + count * PATCH_SIZE;
    if (need > this.data.length) {
      const larger = new Float32Array(Math.max(need, this.data.length * 2));
      larger.set(this.data.subarray(0, this.used));
      this.data = larger;
      if (this.slopes) {
        const more = new Float32Array((larger.length / PATCH_SIZE) * SLOPES_SIZE);
        more.set(this.slopes.subarray(0, this.count * SLOPES_SIZE));
        this.slopes = more;
      }
    }
    return this.data;
  }

  /** Where to keep how opaque the next corners are, once any corner is not solid. */
  private see(opacities: ArrayLike<number>): number[] | undefined {
    if (opacities[0]! < 1 || opacities[1]! < 1 || opacities[2]! < 1 || opacities[3]! < 1) this.seen ??= new Array<number>(this.count * 4).fill(1);
    return this.seen;
  }

  /**
   * Adds a patch. `edges` run 0→1, 1→2, 3→2 and 0→3; `colors` holds four inks for each of corners
   * 0 to 3, `opacities` one, `slopes` as `meshSlopes` gives them. Edges can carry extra anchor points:
   * such a patch is cut at them.
   */
  add(edges: GridPatch['edges'], colors: ArrayLike<number>, opacities: ArrayLike<number> = SOLID, slopes?: Float32Array): void {
    if (edges[0].length > 8 || edges[1].length > 8 || edges[2].length > 8 || edges[3].length > 8) this.cut(edges, colors, opacities, slopes);
    else this.keep(edges, colors, opacities, slopes);
  }

  private keep([bottom, right, top, left]: GridPatch['edges'], colors: ArrayLike<number>, opacities: ArrayLike<number>, slopes?: Float32Array): void {
    this.see(opacities)?.push(opacities[0]!, opacities[1]!, opacities[2]!, opacities[3]!);
    const data = this.room(1);
    if (slopes) (this.slopes ??= new Float32Array((data.length / PATCH_SIZE) * SLOPES_SIZE)).set(slopes, this.count * SLOPES_SIZE);
    const at = this.used;
    // The points go round the patch, so the top and the left are written backwards.
    for (let i = 0; i < 6; i++) {
      data[at + i] = bottom[i]!;
      data[at + 6 + i] = right[i]!;
      const back = i % 2 === 0 ? 6 - i : 8 - i;
      data[at + 12 + i] = top[back]!;
      data[at + 18 + i] = left[back]!;
    }
    for (let i = at; i < at + 24; i += 2) include(this.bounds, data[i]!, data[i + 1]!);
    for (let i = 0; i < 16; i++) data[at + 24 + i] = colors[i]!;
    this.used += PATCH_SIZE;
  }

  /**
   * Between the anchors of its sides a Coons patch is itself made of Coons patches with plain
   * curves for sides, so cutting it there loses nothing.
   */
  private cut(edges: GridPatch['edges'], colors: ArrayLike<number>, opacities: ArrayLike<number>, slopes?: Float32Array): void {
    const [bottom, right, top, left] = edges.map((edge) => new Side(edge)) as [Side, Side, Side, Side];
    const across = cutsOf(bottom, top);
    const up = cutsOf(left, right);
    const pieces = (side: Side, cuts: number[]) => cuts.slice(1).map((end, i) => side.piece(cuts[i]!, end));
    const [low, high] = [pieces(bottom, across), pieces(top, across)];
    const [near, far] = [pieces(left, up), pieces(right, up)];
    const corners = [low[0]!.from, low.at(-1)!.to, high.at(-1)!.to, high[0]!.from] as const;
    /** The curve inside the patch that runs along `one` and `other`, `t` of the way from the one to the other. */
    const between = (one: Piece, other: Piece, t: number, start: number, end: number, first: number[], last: number[], c: readonly number[][]): EdgeCurve => {
      const curve = [0, 0, 0, 0, 0, 0, 0, 0];
      const mix = (x: number, y: number) => (1 - t) * x + t * y;
      for (let a = 0; a < 2; a++) {
        const off0 = first[a]! - mix(c[0]![a]!, c[3]![a]!);
        const off1 = last[a]! - mix(c[1]![a]!, c[2]![a]!);
        const turn = (end - start) * (off1 - off0);
        const from = mix(one.from[a]!, other.from[a]!) + (1 - start) * off0 + start * off1;
        const to = mix(one.to[a]!, other.to[a]!) + (1 - end) * off0 + end * off1;
        curve[a] = from;
        curve[2 + a] = from + (mix(one.leaves[a]!, other.leaves[a]!) + turn) / 3;
        curve[4 + a] = to - (mix(one.arrives[a]!, other.arrives[a]!) + turn) / 3;
        curve[6 + a] = to;
      }
      return curve;
    };
    const ends = (list: Piece[]) => [list[0]!.from, ...list.map((piece) => piece.to)];
    const [atLow, atHigh, atNear, atFar] = [ends(low), ends(high), ends(near), ends(far)];
    const flipped = [corners[0], corners[3], corners[2], corners[1]];
    const along = (i: number, j: number) => between(low[i]!, high[i]!, up[j]!, across[i]!, across[i + 1]!, atNear[j]!, atFar[j]!, corners);
    const upward = (i: number, j: number) => between(near[j]!, far[j]!, across[i]!, up[j]!, up[j + 1]!, atLow[i]!, atHigh[i]!, flipped);
    const channels = [0, 1, 2, 3, 4].map((k) =>
      k < 4
        ? ([colors[k]!, colors[4 + k]!, colors[8 + k]!, colors[12 + k]!] as const)
        : ([opacities[0]!, opacities[1]!, opacities[2]!, opacities[3]!] as const),
    );
    const [weightsU, ratesU, weightsV, ratesV] = [across.map(weights), across.map(rates), up.map(weights), up.map(rates)];
    for (let j = 0; j + 1 < up.length; j++) {
      for (let i = 0; i + 1 < across.length; i++) {
        const [inks, solid] = [new Float64Array(16), new Float64Array(4)];
        const own = slopes && new Float32Array(SLOPES_SIZE);
        const [du, dv] = [across[i + 1]! - across[i]!, up[j + 1]! - up[j]!];
        for (let corner = 0; corner < 4; corner++) {
          const column = corner === 1 || corner === 2 ? i + 1 : i;
          const row = corner > 1 ? j + 1 : j;
          const u = across[column]!;
          const v = up[row]!;
          const wu = weightsU[column]!;
          const wv = weightsV[row]!;
          const ru = ratesU[column]!;
          const rv = ratesV[row]!;
          for (let k = 0; k < 5; k++) {
            const four = channels[k]!;
            const c0 = four[0];
            const c1 = four[1];
            const c2 = four[2];
            const c3 = four[3];
            const value = slopes ? inside(c0, c1, c2, c3, slopes, k, wu, wv) : (1 - v) * ((1 - u) * c0 + u * c1) + v * ((1 - u) * c3 + u * c2);
            if (k < 4) inks[corner * 4 + k] = value;
            else solid[corner] = value;
            if (!own) continue;
            own[ALONG[corner]! + k] = du * inside(c0, c1, c2, c3, slopes, k, ru, wv);
            own[UPWARD[corner]! + k] = dv * inside(c0, c1, c2, c3, slopes, k, wu, rv);
            own[TWISTS + corner * 5 + k] = du * dv * inside(c0, c1, c2, c3, slopes, k, ru, rv);
          }
        }
        this.keep([along(i, j), upward(i + 1, j), along(i, j + 1), upward(i, j)], inks, solid, own);
      }
    }
  }

  finish(): Pick<MeshNode, 'patches' | 'opacities' | 'slopes'> {
    return {
      patches: this.data.slice(0, this.used),
      ...(this.seen && { opacities: Float32Array.from(this.seen) }),
      ...(this.slopes && { slopes: this.slopes.slice(0, this.count * SLOPES_SIZE) }),
    };
  }
}
