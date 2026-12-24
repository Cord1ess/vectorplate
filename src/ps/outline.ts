/** The outline of a line, for `strokepath`: what filling it paints is what drawing the line paints. */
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
}

/** Straight pieces a curve is cut into. */
const PIECES = 24;

/** Each subpath as points joined by straight lines. */
function flatten(path: readonly Segment[]): { points: Point[]; closed: boolean }[] {
  const all: { points: Point[]; closed: boolean }[] = [];
  let now: { points: Point[]; closed: boolean } | undefined;
  const add = (x: number, y: number) => {
    const last = now!.points.at(-1);
    if (!last || last[0] !== x || last[1] !== y) now!.points.push([x, y]);
  };
  for (const s of path) {
    if (s[0] === MOVE || !now || now.closed) all.push((now = { points: [], closed: false }));
    if (s[0] === MOVE || s[0] === LINE) add(s[1]!, s[2]!);
    else if (s[0] === CURVE) {
      const [x0, y0] = now.points.at(-1) ?? [s[1]!, s[2]!];
      for (let i = 1; i <= PIECES; i++) {
        const t = i / PIECES;
        const [a, b, c, d] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        add(a * x0 + b * s[1]! + c * s[3]! + d * s[5]!, a * y0 + b * s[2]! + c * s[4]! + d * s[6]!);
      }
    } else if (s[0] === CLOSE) {
      const [first, last] = [now.points[0], now.points.at(-1)];
      if (first && last && now.points.length > 1 && first[0] === last[0] && first[1] === last[1]) now.points.pop();
      now.closed = true;
    }
  }
  return all;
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
  const inPen = path.map(([verb, ...xy]): Segment => [verb, ...xy.flatMap((x, i) => (i % 2 ? [] : mapPoint(back, x, xy[i + 1]!)))]);
  for (const { points, closed } of flatten(inPen)) {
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
