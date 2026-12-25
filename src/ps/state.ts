import type { Bounds, Matrix, Node, Outline, TextRun } from '../scene.js';
import type { Dict } from './objects.js';
import type { Space } from './spaces.js';

/** One more clipping outline inside its parent's. */
export interface Clip {
  parent?: Clip;
  outlines: Outline[];
  evenOdd: boolean;
  bounds: Bounds;
  /** Set when the clip is where this art paints and not an outline: a line, text that a font of the device draws, a stencil. */
  art?: Node[];
}
/** What `cliprestore` goes back to, the last `clipsave` first. */
export interface Kept {
  clip: Clip | undefined;
  before: Kept | undefined;
}
/** Text in a path. Only a font of the device knows its outline. */
export interface Lettering {
  run: Omit<TextRun, 'fill' | 'fillOverprint'>;
  /** Roomy, for how far the font reaches is not known here. */
  bounds: Bounds;
  /** About where its capitals stand. */
  body: Bounds;
}
export interface Tile {
  dict: Dict;
  matrix: Matrix;
  /** The colour in force, for a pattern that comes without its own. */
  tint?: { space: Space; values: number[] };
}

export interface GState {
  ctm: Matrix;
  /** Current path in page points. */
  path: Segment[];
  /** The text that is part of the path. */
  letters: readonly Lettering[];
  /** The box a program says its path stays in, on the page. */
  box: Bounds | undefined;
  clip?: Clip;
  kept?: Kept;
  /** Nothing is painted: the program or a font only measures. */
  hidden?: boolean;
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
