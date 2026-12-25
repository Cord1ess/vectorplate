import { CELL, FINEST, SIDES, SLOPES, VALUES } from './meshgrid.js';
import { ALONG, inside, rates, SLOPES_SIZE, TWISTS, UPWARD, weights, type EdgeCurve, type GridPatch } from './meshflow.js';
import type { PixelBox } from './reuse.js';
import { emptyBounds, include, PATCH_SIZE, type Matrix, type MeshNode } from './scene.js';

/** What works out the grid of a patch from the numbers at `work`, and paints it: `meshgrid.ts` tells how both lie. */
export interface GridPainter {
  work: Float64Array;
  grid: Float64Array;
  fill(n: number, sloped: boolean, additive: boolean): void;
  paint(n: number): void;
}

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

/** How far a side painted in straight pieces may lie from its curve, in pixels. */
const OFF = 0.25;

/** Room to work in, made once: a design can hold tens of thousands of meshes, most of them tiny. */
const px = new Float64Array(24);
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
 * their points onto the pixels, of which only those in `box` count. Colours are ink amounts 0–1 and are written
 * as light left over (1 − ink); for RGB pass `additive`. `opacities` and `slopes` are as a mesh node keeps them.
 */
export function paintPatches(
  patches: Float32Array,
  toPixels: Matrix,
  box: PixelBox,
  { work, grid, fill, paint }: GridPainter,
  additive = false,
  { opacities, slopes }: Pick<MeshNode, 'opacities' | 'slopes'> = {},
): void {
  const [ma, mb, mc, md, me, mf] = toPixels;
  const [endX, endY] = [box.x + box.width, box.y + box.height];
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
    if (x1 < box.x || y1 < box.y || x0 > endX || y0 > endY) continue;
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
      fill(n, slopes !== undefined, additive);
    }
    paint(n);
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
