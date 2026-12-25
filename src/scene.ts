/**
 * What a design file turns into: a compact display list in points, y up, with
 * colours kept exactly as the file stores them. Renderers never see file syntax.
 */
import type { Artboard, Channels, Counts, Unsupported } from './protocol.js';

export type { Artboard, Channels, Unsupported } from './protocol.js';

export type Matrix = readonly [number, number, number, number, number, number];
export type Bounds = [left: number, bottom: number, right: number, top: number];

/** A font as a design names it, the PostScript way: `MyriadPro-BoldIt`. */
export interface FontUse {
  name: string;
  /** The style in words, when the design stores it apart from the name. */
  style?: string;
  /** The edition of the font the design was made with, in the font's own words. */
  version?: string;
}

/** A named ink that prints on a plate of its own. */
export interface SpotInk {
  name: string;
  /** The file's nearest match at full strength, in the document's own colours. */
  looksLike: Channels;
}
/** How much of each named ink a colour lays down: the ink's place in `Scene.spots`, then an amount 0–1. */
export type SpotMix = readonly (readonly [ink: number, amount: number])[];
/** A colour as the press prints it: the four press inks in `color`, plus any named inks. */
export interface Tone {
  color: Channels;
  spots?: SpotMix;
}

export interface GradientStop extends Tone {
  at: number;
  alpha: number;
}
export type Paint =
  | ({ kind: 'solid' } & Tone)
  /** `matrix` maps the unit x axis (linear) or the unit circle (radial) onto the page. */
  | { kind: 'linear'; stops: GradientStop[]; matrix: Matrix }
  | { kind: 'radial'; stops: GradientStop[]; matrix: Matrix; focus: readonly [number, number] };

export interface Stroke {
  paint: Paint;
  width: number;
  cap: number;
  join: number;
  miter: number;
  dash: readonly number[];
  dashOffset: number;
  overprint: boolean;
}

export const BLENDS = [
  'source-over',
  'multiply',
  'screen',
  'overlay',
  'soft-light',
  'hard-light',
  'color-dodge',
  'color-burn',
  'darken',
  'lighten',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export type Blend = (typeof BLENDS)[number];

export interface Mask {
  nodes: Node[];
  /** True hides everything outside the mask art; false leaves it visible. */
  clipping: boolean;
  inverted: boolean;
}

interface Item {
  bounds: Bounds;
  opacity: number;
  blend: Blend;
  mask?: Mask;
}
/** A slice of the shared geometry: segments [from, to) whose coordinates start at `coords`. */
export interface Outline {
  from: number;
  to: number;
  coords: number;
}
export interface PathNode extends Item {
  type: 'path';
  outlines: Outline[];
  evenOdd: boolean;
  fill?: Paint;
  fillOverprint: boolean;
  stroke?: Stroke;
}
export interface GroupNode extends Item {
  type: 'group';
  children: Node[];
  clip?: { outlines: Outline[]; evenOdd: boolean; bounds: Bounds };
  isolated: boolean;
  /**
   * A knockout group: where one of its objects lies, it takes the place of the group's objects
   * beneath it, however see-through it is. Left out: as the group around it.
   */
  knockout?: boolean;
  /**
   * Set on art that is kept once and used in many places, such as a symbol: it maps the space
   * the children and the clip are in onto the page. `bounds` is on the page, like any other.
   */
  matrix?: Matrix;
}
/** Coons patches: 12 boundary points (x, y) then four corner colours, per patch. */
export interface MeshNode extends Item {
  type: 'mesh';
  patches: Float32Array;
  /** How opaque each corner is, four for each patch. Left out when all are solid. */
  opacities?: Float32Array;
  /** How the colours leave each corner, 60 for each patch as `meshflow.ts` orders them. Left out when they run straight. */
  slopes?: Float32Array;
  /** The same patches in the named inks the mesh has, for each canvas of three such inks that it has one of. */
  named?: readonly NamedPatches[];
  /** Left out when it knocks out. */
  overprint?: boolean;
}
/** The patches of a mesh with the amounts of three named inks, and nothing, where the press inks would be. */
export interface NamedPatches {
  /** Which canvas of three: named inks 0 to 2 are on the first. */
  canvas: number;
  patches: Float32Array;
  slopes?: Float32Array;
}
export interface ImageNode extends Item {
  type: 'image';
  width: number;
  height: number;
  /** Interleaved 8-bit samples: 1 grey, 3 RGB or 4 CMYK, plus alpha when `alpha` and it is not in `sheer`. */
  samples: Uint8Array;
  /** How opaque each pixel is, where the file keeps that apart: it can be hundreds of megabytes, so it is used where it lies. */
  sheer?: Uint8Array;
  channels: 1 | 3 | 4;
  alpha: boolean;
  /** The colour that a picture of one channel is in tints of: all of it where a sample is 0, none of it where it is 255. */
  tint?: Tone;
  /**
   * The named inks of the picture, by canvas of three: three bytes a pixel, 255 where there is no ink.
   * How opaque each pixel is, if it says so, is then in `sheer`.
   */
  named?: Readonly<Record<number, Uint8Array>>;
  /** Left out when it knocks out. */
  overprint?: boolean;
  /** Line art of one bit a pixel: shown larger, its pixels keep their edges. */
  hard?: boolean;
  /** Set on the small copy of a picture kept in a file of its own: that file, and the size of the whole picture. */
  linked?: { file: string; width: number; height: number };
  /**
   * Set when `samples` hold the picture averaged, `by` × `by` to one, as a very large one is kept.
   * `width` and `height` stay those of the whole. `at` tells which picture of the document it is.
   */
  shrunk?: { by: number; at: number };
  /** Maps the unit square (y up) onto the page. */
  matrix: Matrix;
}
/** The letters of a run by their numbers in the font it was made with, as Illustrator chose and placed them. */
export interface Glyphs {
  ids: readonly number[];
  /** Where each stands along the baseline, when the design stores it. */
  xs?: readonly number[];
  /** How far each is raised above the baseline, when they are not all on it. */
  ys?: readonly number[];
  /** The character each draws; empty for a further piece of the one before. Left out where letters and characters do not go one by one. */
  chars?: readonly string[];
  /** For a mark in a line that runs downwards: how it stands when the font has a letter of its own for that, already turned or moved. */
  upright?: Matrix;
}
/** Characters set along one baseline in one font, size and paint. */
export interface TextRun {
  text: string;
  /** Place in `Scene.fonts`. */
  font: number;
  /** In points, before `matrix`. */
  size: number;
  /** Maps the run's own space onto the page: it starts at (0, 0), x runs along the baseline and y points up. */
  matrix: Matrix;
  /**
   * Where each character of `text` starts along the baseline, when the design stores it.
   * Characters that share a start are set together: a ligature, or a letter and its accent.
   */
  starts?: readonly number[];
  /**
   * How far the run reaches along the baseline. With `starts` it is where the last character ends;
   * without, it is all the design stores and the characters are set to fit.
   */
  width?: number;
  /** Space the design adds after each character, in points. `starts` and `width` already include it. */
  tracking?: number;
  /** Lines under or through the run, drawn in its fill. */
  rules?: readonly TextRule[];
  /** The text is set with its middle at (0, 0) instead of starting there, as an upright letter of a line that runs downwards is. */
  centred?: boolean;
  glyphs?: Glyphs;
  /** Only these of `glyphs` are drawn, from the first number up to the second: the line goes on in other colours. */
  part?: readonly [number, number];
  /** Only the shapes of its letters say how the run looks: set from its characters it comes out otherwise. */
  rough?: true;
  smallCaps?: boolean;
  fill?: Paint;
  fillOverprint: boolean;
  stroke?: Stroke;
}
/** A straight line along a run of text, in the run's own space. */
export interface TextRule {
  from: number;
  to: number;
  thickness: number;
  /** How far above the baseline its upper edge lies. Without it the rule runs through the middle of the small letters. */
  top?: number;
}
export interface TextNode extends Item {
  type: 'text';
  runs: TextRun[];
}
/** One tile of a pattern, kept once however many shapes it fills. */
export interface Tile {
  /** Clips to the box when some of the art reaches past it. */
  art: GroupNode;
  /** The tile's own edges: it is laid again every width and every height of this box. */
  box: Bounds;
}
/** The fill of a pattern: one tile laid side by side over all of `bounds`. A clip around it gives it its shape. */
export interface TilesNode extends Item {
  type: 'tiles';
  tile: Tile;
  /** Maps the tile's space onto the page. */
  matrix: Matrix;
}
export type Node = PathNode | GroupNode | MeshNode | ImageNode | TextNode | TilesNode;
export const PATCH_SIZE = 24 + 16;

export interface Layer {
  name: string;
  visible: boolean;
  locked: boolean;
  color: string;
  nodes: Node[];
}

export interface Scene {
  colorMode: 'cmyk' | 'rgb';
  artboards: Artboard[];
  layers: Layer[];
  geometry: Geometry;
  /** Named inks the artwork uses. An RGB document lists them but has no plates. */
  spots: SpotInk[];
  /** Fonts of the live text, by the names the design gives them. */
  fonts: FontUse[];
  /** The names of pictures and other files the design shows but does not hold. */
  links: string[];
  creator?: string;
  counts: Counts;
  /** Things in the file this engine cannot draw, with how many there are. */
  unsupported: Partial<Record<Unsupported, number>>;
  /** The file stops partway, cut off or damaged, or its program failed: only the artwork before that is here. */
  incomplete?: true;
  /** The document is on the large canvas: what each layer holds lies in one group that enlarges it. */
  enlarged?: true;
}

export const MOVE = 0;
export const LINE = 1;
export const CURVE = 2;
export const CLOSE = 3;

/** Points this close, in points, are one place: files round what they write. */
const SAME_PLACE = 1e-3;

/** Every outline of a document in two flat arrays. */
export class Geometry {
  verbs = new Uint8Array(1 << 14);
  coords = new Float32Array(1 << 16);
  verbCount = 0;
  coordCount = 0;

  /** Adds a segment: two numbers for a move or a line, six for a curve, none to close. */
  add(verb: number, x1?: number, y1?: number, x2?: number, y2?: number, x3?: number, y3?: number): void {
    if (this.verbCount === this.verbs.length) {
      const verbs = new Uint8Array(Math.max(64, this.verbs.length * 2));
      verbs.set(this.verbs);
      this.verbs = verbs;
    }
    if (this.coordCount + 6 > this.coords.length) {
      const coords = new Float32Array(Math.max(64, this.coords.length * 2));
      coords.set(this.coords);
      this.coords = coords;
    }
    this.verbs[this.verbCount++] = verb;
    if (verb === CLOSE) return;
    const c = this.coords;
    let i = this.coordCount;
    c[i++] = x1!;
    c[i++] = y1!;
    if (verb === CURVE) {
      c[i++] = x2!;
      c[i++] = y2!;
      c[i++] = x3!;
      c[i++] = y3!;
    }
    this.coordCount = i;
  }

  /** Adds the first so many of `verbs` and of `coords`, which lie elsewhere. */
  append(verbs: Uint8Array, verbCount: number, coords: Float32Array, coordCount: number): void {
    const [verb, coord] = [this.verbCount + verbCount, this.coordCount + coordCount];
    if (verb > this.verbs.length) {
      const larger = new Uint8Array(Math.max(verb, this.verbs.length * 2));
      larger.set(this.verbs);
      this.verbs = larger;
    }
    if (coord > this.coords.length) {
      const larger = new Float32Array(Math.max(coord, this.coords.length * 2));
      larger.set(this.coords);
      this.coords = larger;
    }
    this.verbs.set(verbs.subarray(0, verbCount), this.verbCount);
    this.coords.set(coords.subarray(0, coordCount), this.coordCount);
    this.verbCount = verb;
    this.coordCount = coord;
  }

  trim(): void {
    this.verbs = this.verbs.slice(0, this.verbCount);
    this.coords = this.coords.slice(0, this.coordCount);
  }

  trace(outlines: readonly Outline[], to: Pick<Path2D, 'moveTo' | 'lineTo' | 'bezierCurveTo' | 'closePath'>): void {
    const c = this.coords;
    for (const { from, to: end, coords } of outlines) {
      let i = coords;
      for (let v = from; v < end; v++) {
        const verb = this.verbs[v];
        if (verb === CURVE) {
          to.bezierCurveTo(c[i]!, c[i + 1]!, c[i + 2]!, c[i + 3]!, c[i + 4]!, c[i + 5]!);
          i += 6;
        } else if (verb === LINE) {
          to.lineTo(c[i]!, c[i + 1]!);
          i += 2;
        } else if (verb === MOVE) {
          to.moveTo(c[i]!, c[i + 1]!);
          i += 2;
        } else to.closePath();
      }
    }
  }

  /** True when every line of these outlines, also the one that closes each, runs straight across or straight up. */
  squared(outlines: readonly Outline[]): boolean {
    let [x, y, startX, startY] = [0, 0, 0, 0];
    let squared = true;
    const line = (toX: number, toY: number) => {
      squared &&= Math.abs(toX - x) <= SAME_PLACE || Math.abs(toY - y) <= SAME_PLACE;
      [x, y] = [toX, toY];
    };
    const close = () => line(startX, startY);
    this.trace(outlines, {
      moveTo: (toX, toY) => {
        close();
        [x, y, startX, startY] = [toX, toY, toX, toY];
      },
      lineTo: line,
      bezierCurveTo: (x1, y1, x2, y2, toX, toY) => {
        const [fromX, fromY] = [x, y];
        const along = (a: number, b: number, c: number, d: number) => Math.max(a, b, c, d) - Math.min(a, b, c, d) <= SAME_PLACE;
        squared &&= along(fromX, x1, x2, toX) || along(fromY, y1, y2, toY);
        [x, y] = [toX, toY];
      },
      closePath: close,
    });
    close();
    return squared;
  }

  /** True when two sets of outlines trace one shape, point for point. */
  same(a: readonly Outline[], b: readonly Outline[]): boolean {
    return (
      a.length === b.length &&
      a.every((one, n) => {
        const two = b[n]!;
        if (two.to - two.from !== one.to - one.from) return false;
        let coords = 0;
        for (let v = one.from, w = two.from; v < one.to; v++, w++) {
          const verb = this.verbs[v];
          if (verb !== this.verbs[w]) return false;
          coords += verb === CURVE ? 6 : verb === CLOSE ? 0 : 2;
        }
        for (let i = 0; i < coords; i++) if (!(Math.abs(this.coords[one.coords + i]! - this.coords[two.coords + i]!) <= SAME_PLACE)) return false;
        return true;
      })
    );
  }

  bounds(outlines: readonly Outline[]): Bounds {
    const box = emptyBounds();
    for (const o of outlines) {
      let end = o.coords;
      for (let v = o.from; v < o.to; v++) end += this.verbs[v] === CURVE ? 6 : this.verbs[v] === CLOSE ? 0 : 2;
      for (let i = o.coords; i < end; i += 2) include(box, this.coords[i]!, this.coords[i + 1]!);
    }
    return box;
  }
}

export const emptyBounds = (): Bounds => [Infinity, Infinity, -Infinity, -Infinity];
export function include(box: Bounds, x: number, y: number): void {
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (x > box[2]) box[2] = x;
  if (y > box[3]) box[3] = y;
}
/** Widens `box` to hold `other`. An empty `other`, as of a group with nothing in it, adds nothing. */
export function unite(box: Bounds, other: Bounds): void {
  if (other[0] > other[2] || other[1] > other[3]) return;
  include(box, other[0], other[1]);
  include(box, other[2], other[3]);
}
export const intersect = (a: Bounds, b: Bounds): Bounds => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

/** The box of a shape with its line. */
export const withLine = ([l, b, r, t]: Bounds, line: Stroke): Bounds => {
  const reach = strokeReach(line);
  return [l - reach, b - reach, r + reach, t + reach];
};
/** How far a stroke can reach past its outline. */
export const strokeReach = (s: Stroke): number => (s.width / 2) * (s.join === 0 ? Math.max(1, Math.min(s.miter, 10)) : 1) * 1.42;

/** Fills in group bounds from their contents, clipped where the group clips. */
export function measure(node: Node): Bounds {
  // Shared art was measured when it was read, and is not measured again for every place it is used.
  if (node.type !== 'group' || node.matrix) return node.bounds;
  const box = emptyBounds();
  for (const child of node.children) unite(box, measure(child));
  node.bounds = node.clip ? intersect(box, node.clip.bounds) : box;
  return node.bounds;
}

/** The box around `b` once `m` has moved it. An empty box stays empty. */
export function boundsThrough(m: Matrix, b: Bounds): Bounds {
  const box = emptyBounds();
  if (!(b[2] >= b[0] && b[3] >= b[1])) return box;
  include(box, ...mapPoint(m, b[0], b[1]));
  include(box, ...mapPoint(m, b[2], b[1]));
  include(box, ...mapPoint(m, b[0], b[3]));
  include(box, ...mapPoint(m, b[2], b[3]));
  return box;
}

export const mapPoint = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** a then b. */
export const multiply = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
export function invert(m: Matrix): Matrix | undefined {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(1 / det)) return undefined;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
