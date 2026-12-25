/** Paths worked out anew: laid flat, turned round, cut into dashes, and the outline of a line, which paints what drawing the line does. */
import { CLOSE, CURVE, LINE, mapPoint, MOVE, type Matrix } from '../scene.js';
import { arcCurves, type Segment } from './state.js';

type Point = readonly [number, number];
export interface Pen {
  width: number;
  /** 0 butt, 1 round, 2 square. */
  cap: number;
  /** 0 miter, 1 round, 2 bevel. */
  join: number;
  miter: number;
  dash: readonly number[];
  dashOffset: number;
}
/** A subpath as points joined by straight lines. */
interface Trace {
  points: Point[];
  closed: boolean;
}

/** How far the straight pieces of a curve may lie from it, in points, and how many there may be. */
const NEAR = 0.01;
const MOST_PIECES = 256;
/** A line that would fall apart into more dashes is left whole. */
const MOST_DASHES = 20_000;
/** A dash of no length still runs one way, for its ends to stand square to. */
const NO_LENGTH = 1e-6;

/** Every subpath with something drawn in it. A lone move leaves no mark. */
function traced(path: readonly Segment[]): Trace[] {
  const all: Trace[] = [];
  let now: Trace | undefined;
  let start: Point = [0, 0];
  const add = (x: number, y: number) => {
    const last = now!.points.at(-1)!;
    if (last[0] !== x || last[1] !== y) now!.points.push([x, y]);
  };
  for (const s of path) {
    if (s[0] === MOVE) {
      start = [s[1]!, s[2]!];
      now = undefined;
      continue;
    }
    if (!now) all.push((now = { points: [start], closed: false }));
    if (s[0] === LINE) add(s[1]!, s[2]!);
    else if (s[0] === CURVE) {
      const [x0, y0] = now.points.at(-1)!;
      const [, x1, y1, x2, y2, x3, y3] = s as unknown as readonly [number, number, number, number, number, number, number];
      const bend = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
      const pieces = Math.max(1, Math.min(MOST_PIECES, Math.ceil(Math.sqrt((0.75 * bend) / NEAR))));
      for (let i = 1; i <= pieces; i++) {
        const t = i / pieces;
        const [a, b, c, d] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        add(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3);
      }
    } else {
      const [first, last] = [now.points[0]!, now.points.at(-1)!];
      if (now.points.length > 1 && first[0] === last[0] && first[1] === last[1]) now.points.pop();
      // What is drawn next without a move goes on from where the closed subpath began.
      now.closed = true;
      now = undefined;
    }
  }
  return all;
}

/** The path with straight lines for its curves. */
export const flattened = (path: readonly Segment[]): Segment[] =>
  traced(path).flatMap(({ points, closed }): Segment[] => [
    [MOVE, ...points[0]!],
    // A subpath that stays in one place still makes a dot of a round pen.
    ...points.slice(points.length > 1 ? 1 : 0).map((point): Segment => [LINE, ...point]),
    ...(closed ? [[CLOSE] as const] : []),
  ]);

/** The path with every subpath run from its end to its start. */
export function reversed(path: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  let start: Point = [0, 0];
  let run: Segment[] = [];
  const turn = (closed: boolean) => {
    const ends = [start, ...run.map((s): Point => [s.at(-2)!, s.at(-1)!])];
    if (run.length || closed) out.push([MOVE, ...ends.at(-1)!]);
    for (let i = run.length - 1; i >= 0; i--) {
      const [verb, x1, y1, x2, y2] = run[i]!;
      out.push(verb === CURVE ? [CURVE, x2!, y2!, x1!, y1!, ...ends[i]!] : [LINE, ...ends[i]!]);
    }
    if (closed) out.push([CLOSE]);
    run = [];
  };
  for (const s of path) {
    if (s[0] === MOVE) {
      turn(false);
      start = [s[1]!, s[2]!];
    } else if (s[0] === CLOSE) turn(true);
    else run.push(s);
  }
  turn(false);
  return out;
}

/** The dashes of a line, each a short line of its own. */
function dashes({ points, closed }: Trace, { dash, dashOffset }: Pen): Trace[] {
  const corners = closed ? [...points, points[0]!] : points;
  const long = corners.reduce((sum, [x, y], i) => sum + (i ? Math.hypot(x - corners[i - 1]![0], y - corners[i - 1]![1]) : 0), 0);
  // An odd number of lengths swaps lines and gaps at each round.
  const lengths = dash.length % 2 ? [...dash, ...dash] : dash;
  const round = lengths.reduce((sum, length) => sum + length, 0);
  if (!(round > 0) || !(long > 0) || dash.some((length) => length < 0) || (long / round) * lengths.length > MOST_DASHES) return [{ points, closed }];
  let left = ((dashOffset % round) + round) % round;
  let at = 0;
  while (left > 0 && left >= lengths[at]!) {
    left -= lengths[at]!;
    at = (at + 1) % lengths.length;
  }
  left = lengths[at]! - left;
  const out: Trace[] = [];
  let now: Point[] | undefined = at % 2 ? undefined : [corners[0]!];
  for (let i = 1; i < corners.length; i++) {
    const [[ax, ay], [bx, by]] = [corners[i - 1]!, corners[i]!];
    const length = Math.hypot(bx - ax, by - ay);
    const on = (far: number): Point => [ax + ((bx - ax) * far) / length, ay + ((by - ay) * far) / length];
    let done = 0;
    while (left <= length - done) {
      done += left;
      if (now) {
        now.push(lengths[at]! > 0 ? on(done) : on(done + NO_LENGTH));
        out.push({ points: now, closed: false });
      }
      at = (at + 1) % lengths.length;
      left = lengths[at]!;
      now = at % 2 ? undefined : [on(done)];
    }
    left -= length - done;
    if (now && done < length) now.push([bx, by]);
  }
  if (now && now.length > 1) out.push({ points: now, closed: false });
  return out;
}

/**
 * The pieces a line is made of, in the space the pen is round in: a box for each straight stretch,
 * and what its joins and ends add. They overlap, and all run the same way round, so filled
 * together they are the line. `back` and `ctm` lead from the page to that space and back.
 */
export function strokeOutline(path: readonly Segment[], pen: Pen, back: Matrix, ctm: Matrix): Segment[] {
  const half = pen.width / 2;
  const out: Segment[] = [];
  const shape = (corners: readonly Point[]) => {
    let area = 0;
    corners.forEach(([x, y], i) => {
      const [nx, ny] = corners[(i + 1) % corners.length]!;
      area += x * ny - nx * y;
    });
    const round = area < 0 ? [...corners].reverse() : corners;
    round.forEach(([x, y], i) => out.push([i ? LINE : MOVE, ...mapPoint(ctm, x, y)]));
    out.push([CLOSE]);
  };
  const dot = ([x, y]: Point) => {
    out.push([MOVE, ...mapPoint(ctm, x + half, y)]);
    for (const c of arcCurves(x, y, half, 0, 2 * Math.PI))
      out.push([CURVE, ...mapPoint(ctm, c[0]!, c[1]!), ...mapPoint(ctm, c[2]!, c[3]!), ...mapPoint(ctm, c[4]!, c[5]!)]);
    out.push([CLOSE]);
  };
  const lines = traced(path).map(({ points, closed }): Trace => ({ points: points.map(([x, y]) => mapPoint(back, x, y)), closed }));
  for (const { points, closed } of pen.dash.length ? lines.flatMap((line) => dashes(line, pen)) : lines) {
    const n = points.length;
    if (n === 1) {
      if (pen.cap === 1) dot(points[0]!);
      continue;
    }
    const stretches = closed ? n : n - 1;
    // The way each stretch runs, as a step of one unit.
    const ways = Array.from({ length: stretches }, (_, i): Point => {
      const [a, b] = [points[i]!, points[(i + 1) % n]!];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    });
    ways.forEach(([dx, dy], i) => {
      const [a, b] = [points[i]!, points[(i + 1) % n]!];
      // A square end reaches half the width past the first and the last point of an open line.
      const [before, after] = [!closed && pen.cap === 2 && i === 0 ? half : 0, !closed && pen.cap === 2 && i === stretches - 1 ? half : 0];
      const [ax, ay, bx, by] = [a[0] - dx * before, a[1] - dy * before, b[0] + dx * after, b[1] + dy * after];
      shape([
        [ax + dy * half, ay - dx * half],
        [bx + dy * half, by - dx * half],
        [bx - dy * half, by + dx * half],
        [ax - dy * half, ay + dx * half],
      ]);
    });
    for (let i = closed ? 0 : 1; i < stretches; i++) {
      const [at, [px, py], [qx, qy]] = [points[i]!, ways[(i + stretches - 1) % stretches]!, ways[i]!];
      if (pen.join === 1) {
        dot(at);
        continue;
      }
      // The gap opens on the outside of the turn.
      const side = px * qy - py * qx > 0 ? 1 : -1;
      const [first, second]: [Point, Point] = [
        [at[0] + side * py * half, at[1] - side * px * half],
        [at[0] + side * qy * half, at[1] - side * qx * half],
      ];
      const along = px * qx + py * qy;
      const pointed = pen.join === 0 && along > -1 && Math.sqrt(2 / (1 + along)) <= pen.miter;
      const tip: Point = [at[0] + (side * (py + qy) * half) / (1 + along), at[1] - (side * (px + qx) * half) / (1 + along)];
      shape(pointed ? [at, first, tip, second] : [at, first, second]);
    }
    if (!closed && pen.cap === 1) {
      dot(points[0]!);
      dot(points[n - 1]!);
    }
  }
  return out;
}
