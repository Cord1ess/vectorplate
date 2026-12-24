import type { Bounds, Channels, Matrix, Outline, Stroke } from '../scene.js';
import type { Dict } from './objects.js';
import type { Space } from './spaces.js';

/** One more clipping outline inside its parent's. */
export interface Clip {
  parent?: Clip;
  outlines: Outline[];
  evenOdd: boolean;
  bounds: Bounds;
  /** Set when the clip is the line drawn along the outlines with this pen, not their inside. */
  line?: Stroke;
}
export interface Tile {
  dict: Dict;
  matrix: Matrix;
  /** Colour for patterns that come without their own. */
  color?: Channels;
}

export interface GState {
  ctm: Matrix;
  /** Current path in page points. */
  path: Segment[];
  clip?: Clip;
  space: Space;
  values: number[];
  tile?: Tile;
  overprint: boolean;
  width: number;
  cap: number;
  join: number;
  miter: number;
  dash: number[];
  dashOffset: number;
  flatness: number;
  font?: Dict;
}
/** Verb followed by its coordinates. */
export type Segment = readonly [verb: number, ...xy: number[]];

const KAPPA_STEP = Math.PI / 2;

/** Curves for an arc on the unit circle scaled to r, in user space. */
export function arcCurves(cx: number, cy: number, r: number, from: number, to: number): number[][] {
  const steps = Math.max(1, Math.ceil(Math.abs(to - from) / KAPPA_STEP - 1e-9));
  const d = (to - from) / steps;
  const k = (4 / 3) * Math.tan(d / 4) * r;
  return Array.from({ length: steps }, (_, i) => {
    const a = from + d * i;
    const b = a + d;
    const [x0, y0] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    const [x1, y1] = [cx + r * Math.cos(b), cy + r * Math.sin(b)];
    return [x0 - k * Math.sin(a), y0 + k * Math.cos(a), x1 + k * Math.sin(b), y1 - k * Math.cos(b), x1, y1];
  });
}
