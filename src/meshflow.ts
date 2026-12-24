/**
 * How the colours of an Illustrator mesh run between its points. They do not run straight:
 * along each side, every ink and the opacity follow a cubic whose slope passes unbroken through
 * the points, is flat where a point is higher or lower than both its neighbours, and never
 * overshoots. Measured on Illustrator's own output, which this meets to within its rounding.
 */

/** A side of a patch: end points and handles as x, y pairs; 3n + 1 points for n curves. */
export type EdgeCurve = readonly number[];

/** A patch of a mesh as the file has it, with its place in the mesh. */
export interface GridPatch {
  column: number;
  row: number;
  /** From corner 0 to 1, 1 to 2, 3 to 2 and 0 to 3. */
  edges: readonly [EdgeCurve, EdgeCurve, EdgeCurve, EdgeCurve];
  /** Four inks for each corner. */
  colors: Float64Array;
  opacities: Float64Array;
}

/** What runs from point to point: four inks and the opacity. */
const CHANNELS = 5;
/**
 * Slopes of a patch: for each side in the order of `edges`, all channels at its start, then at its
 * end; then for each corner how the one slope changes along the other. A patch of a mesh as the
 * file has it has none of the last: only a part cut out of one does.
 */
export const SLOPES_SIZE = (4 * 2 + 4) * CHANNELS;
/** Where the slopes of corners 0 to 3 are: along the bottom or top, up the left or right, and the last kind. */
export const ALONG = [0, 5, 25, 20];
export const UPWARD = [30, 10, 15, 35];
export const TWISTS = 40;
/** The corners each side starts and ends at. */
const ENDS = [
  [0, 1],
  [1, 2],
  [3, 2],
  [0, 3],
] as const;
/** The steepest a side may leave a point, in times its own step: beyond it the cubic would overshoot. */
const STEEPEST = 3;

/** More columns than a mesh has. */
const WIDEST = 2 ** 26;

/** How much a channel changes from one corner to another. */
const stepOf = ({ colors, opacities }: GridPatch, from: number, to: number, channel: number) =>
  channel < 4 ? colors[to * 4 + channel]! - colors[from * 4 + channel]! : opacities[to]! - opacities[from]!;

/** True when all four corners look the same. */
function plain({ colors, opacities }: GridPatch): boolean {
  for (let i = 4; i < 16; i++) if (colors[i] !== colors[i - 4]) return false;
  return opacities[0] === opacities[1] && opacities[1] === opacities[2] && opacities[2] === opacities[3];
}

/** How long a side is by its handles, which say how fast it runs through its end points. */
function reach(edge: EdgeCurve): number {
  let sum = 0;
  for (let i = 0; i + 7 < edge.length; i += 6)
    sum += Math.hypot(edge[i + 2]! - edge[i]!, edge[i + 3]! - edge[i + 1]!) + Math.hypot(edge[i + 6]! - edge[i + 4]!, edge[i + 7]! - edge[i + 5]!);
  return Math.max(sum, 1e-6);
}

/** The slope of a side with step `step` and length `length` at the point it shares with its neighbour on the same line. */
function through(step: number, length: number, otherStep: number, otherLength: number): number {
  if (step * otherStep <= 0) return 0;
  const mean = (step / length + otherStep / otherLength) / 2;
  return mean * length * Math.min(1, (STEEPEST * step) / (mean * length), (STEEPEST * otherStep) / (mean * otherLength));
}

/** At the rim of the mesh there is no neighbour: the side runs out as a plain parabola. */
function runOut(step: number, other: number): number {
  const slope = 2 * step - other;
  return slope * step > 0 ? slope : 0;
}

/** The slopes of every patch of a mesh, or nothing for a mesh of one colour. */
export function meshSlopes(patches: readonly GridPatch[]): Float32Array[] | undefined {
  // A design can hold hundreds of thousands of patches, most of them in one colour: nothing is made for a mesh of those.
  if (patches.every(plain)) return undefined;
  const key = (column: number, row: number) => row * WIDEST + column;
  const places = new Map<number, number>();
  const lengths = new Float64Array(patches.length * 4);
  patches.forEach((patch, i) => {
    places.set(key(patch.column, patch.row), i);
    for (let side = 0; side < 4; side++) lengths[i * 4 + side] = reach(patch.edges[side]!);
  });
  return patches.map((patch, i) => {
    const out = new Float32Array(SLOPES_SIZE);
    for (let side = 0; side < 4; side++) {
      const [from, to] = ENDS[side]!;
      const [right, up] = side % 2 === 0 ? [1, 0] : [0, 1];
      const before = places.get(key(patch.column - right, patch.row - up));
      const after = places.get(key(patch.column + right, patch.row + up));
      const length = lengths[i * 4 + side]!;
      for (let channel = 0; channel < CHANNELS; channel++) {
        const step = stepOf(patch, from, to, channel);
        if (step === 0) continue;
        let start = before === undefined ? undefined : through(step, length, stepOf(patches[before]!, from, to, channel), lengths[before * 4 + side]!);
        const end =
          after === undefined ? runOut(step, start ?? step) : through(step, length, stepOf(patches[after]!, from, to, channel), lengths[after * 4 + side]!);
        start ??= runOut(step, end);
        out[side * 2 * CHANNELS + channel] = start;
        out[(side * 2 + 1) * CHANNELS + channel] = end;
      }
    }
    return out;
  });
}

/** The weights `t` of the way along a side: of the values at its start and end, then of the slopes there. */
export type Weights = readonly [number, number, number, number];

export function weights(t: number): Weights {
  const [t2, t3] = [t * t, t * t * t];
  const end = 3 * t2 - 2 * t3;
  return [1 - end, end, t3 - 2 * t2 + t, t3 - t2];
}

/** The same for how fast a value changes there. */
export function rates(t: number): Weights {
  const end = 6 * t - 6 * t * t;
  return [-end, end, 3 * t * t - 4 * t + 1, 3 * t * t - 2 * t];
}

/** One channel inside a patch, from its four corner values and the patch's slopes, which start at `at`. */
export function inside(c0: number, c1: number, c2: number, c3: number, slopes: ArrayLike<number>, at: number, u: Weights, v: Weights): number {
  return (
    v[0] * (u[0] * c0 + u[1] * c1 + u[2] * slopes[at]! + u[3] * slopes[at + 5]!) +
    v[1] * (u[0] * c3 + u[1] * c2 + u[2] * slopes[at + 20]! + u[3] * slopes[at + 25]!) +
    u[1] * (v[2] * slopes[at + 10]! + v[3] * slopes[at + 15]!) +
    u[0] * (v[2] * slopes[at + 30]! + v[3] * slopes[at + 35]!) +
    v[2] * (u[2] * slopes[at + 40]! + u[3] * slopes[at + 45]!) +
    v[3] * (u[3] * slopes[at + 50]! + u[2] * slopes[at + 55]!)
  );
}
