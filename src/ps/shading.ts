import { CLOSE, CURVE, invert, LINE, mapPoint, MOVE, multiply, type Bounds, type GradientStop, type Matrix, type Paint } from '../scene.js';
import { numbersIn, type Fn } from './functions.js';
import { functionMesh, patchMesh, triangleMesh, type Mesh } from './meshes.js';
import { Arr, type Dict } from './objects.js';
import type { Space } from './spaces.js';
import { arcCurves, type Segment } from './state.js';

/** The part of the page a blend covers when it does not go on past its ends. */
export interface Reach {
  path: Segment[];
  evenOdd: boolean;
}
export type Shaded = { kind: 'paint'; paint: Paint; reach?: Reach } | Mesh;

type Circle = readonly [x: number, y: number, r: number];

const STEPS = 48;

function stops(fn: Fn, space: Space, [d0 = 0, d1 = 1]: number[], place = (t: number) => t): GradientStop[] {
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS;
    const v = fn([d0 + t * (d1 - d0)]);
    return { at: place(t), alpha: 1, ...(space.toTone?.(v) ?? { color: space.toInk(v) }) };
  });
}

const onPage = (ctm: Matrix, path: readonly Segment[]): Segment[] =>
  path.map(([verb, ...xy]): Segment => [verb, ...xy.flatMap((x, i) => (i % 2 ? [] : mapPoint(ctm, x, xy[i + 1]!)))]);
const arc = ([x, y, r]: Circle, from: number, to: number): Segment[] => arcCurves(x, y, r, from, to).map((c): Segment => [CURVE, ...c]);
const round = (circle: Circle): Segment[] => [[MOVE, circle[0] + circle[2], circle[1]], ...arc(circle, 0, 2 * Math.PI), [CLOSE]];
const boxPath = ([l, b, r, t]: Bounds): Segment[] => [[MOVE, l, b], [LINE, r, b], [LINE, r, t], [LINE, l, t], [CLOSE]];

/** All that lies between a small circle and a large one that does not hold it: both, and the cone from one to the other. */
function hull(small: Circle, big: Circle): Segment[] {
  const along = Math.atan2(big[1] - small[1], big[0] - small[0]);
  // Where the lines that touch both circles meet them, measured from the far side of the small one.
  const open = Math.acos(Math.min(1, (big[2] - small[2]) / Math.hypot(big[0] - small[0], big[1] - small[1])));
  const from = along + Math.PI - open;
  return [
    [MOVE, small[0] + small[2] * Math.cos(from), small[1] + small[2] * Math.sin(from)],
    ...arc(small, from, from + 2 * open),
    [LINE, big[0] + big[2] * Math.cos(from + 2 * open), big[1] + big[2] * Math.sin(from + 2 * open)],
    ...arc(big, from + 2 * open, from + 2 * Math.PI),
    [CLOSE],
  ];
}

/** A blend along a line (type 2). */
function axial(coords: number[], list: GradientStop[], ctm: Matrix, box: Bounds, before: boolean, after: boolean): Shaded {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = coords;
  const [dx, dy] = [x1 - x0, y1 - y0];
  const matrix = multiply([dx, dy, -dy, dx, x0, y0], ctm);
  const paint: Paint = { kind: 'linear', stops: list, matrix };
  if (before && after) return { kind: 'paint', paint };
  // Only the band between its two ends, as far as the area to paint goes.
  const back = invert(matrix);
  const corners = back ? boxPath(box).flatMap(([, x, y]) => (x === undefined || y === undefined ? [] : [mapPoint(back, x, y)])) : [];
  const [along, across] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
  const from = before ? Math.min(...along) : Math.max(0, Math.min(...along));
  const to = after ? Math.max(...along) : Math.min(1, Math.max(...along));
  const band: Segment[] = from < to ? boxPath([from, Math.min(...across), to, Math.max(...across)]) : [];
  return { kind: 'paint', paint, reach: { path: onPage(matrix, band), evenOdd: false } };
}

/** A blend from one circle to another (type 3), as one that opens from a point towards the larger circle. */
function radial(coords: number[], fn: Fn, space: Space, domain: number[], ctm: Matrix, box: Bounds, before: boolean, after: boolean): Shaded | undefined {
  const [x0 = 0, y0 = 0, r0 = 0, x1 = 0, y1 = 0, given = 0] = coords;
  // Two circles of one size have no point to open from; one a thousand times further off looks the same.
  const r1 = given === r0 ? r0 * 1.001 : given;
  if (Math.max(r0, r1) <= 0) return undefined;
  const outward = r1 > r0;
  const [big, small]: [Circle, Circle] = outward
    ? [
        [x1, y1, r1],
        [x0, y0, r0],
      ]
    : [
        [x0, y0, r0],
        [x1, y1, r1],
      ];
  const inner = small[2] / big[2];
  // The point where the circles would shrink to nothing.
  const s = r0 / (r0 - r1);
  const tip: Circle = [x0 + s * (x1 - x0), y0 + s * (y1 - y0), 0];
  const list = stops(fn, space, domain, (t) => inner + (outward ? t : 1 - t) * (1 - inner)).sort((a, b) => a.at - b.at);
  const paint: Paint = {
    kind: 'radial',
    stops: list,
    matrix: multiply([big[2], 0, 0, big[2], big[0], big[1]], ctm),
    focus: [(tip[0] - big[0]) / big[2], (tip[1] - big[1]) / big[2]],
  };
  const [inwards, outwards] = outward ? [before, after] : [after, before];
  const nested = Math.hypot(small[0] - big[0], small[1] - big[1]) + small[2] <= big[2] * (1 + 1e-9);
  const hole = nested && !inwards && small[2] > 0;
  if (outwards && !hole) return { kind: 'paint', paint };
  const outside = outwards ? undefined : nested ? round(big) : hull(inwards ? tip : small, big);
  const inPage = invert(ctm);
  const all = outside ?? (inPage ? onPage(inPage, boxPath(box)) : []);
  return { kind: 'paint', paint, reach: { path: onPage(ctm, hole ? [...all, ...round(small)] : all), evenOdd: hole } };
}

/** Turns a shading dictionary into a gradient or a mesh, or nothing if it cannot be read. `box`: the area to paint, on the page. */
export function readShading(dict: Dict, space: Space, ctm: Matrix, box: Bounds, fn: Fn | undefined): Shaded | undefined {
  const type = dict.get('ShadingType');
  const coords = numbersIn(dict.get('Coords'));
  const domain = dict.get('Domain') ? numbersIn(dict.get('Domain')) : [0, 1];
  const extend = dict.get('Extend');
  const [before, after] = extend instanceof Arr ? [extend.items[0] === true, extend.items[1] === true] : [false, false];
  if (type === 1 && fn) return functionMesh(dict, space, ctm, fn);
  if (type === 2 && fn) return axial(coords, stops(fn, space, domain), ctm, box, before, after);
  if (type === 3 && fn) return radial(coords, fn, space, domain, ctm, box, before, after);
  if (type === 4 || type === 5) return triangleMesh(dict, space, ctm, type, fn);
  if (type === 6 || type === 7) return patchMesh(dict, space, ctm, type, fn);
  return undefined;
}
