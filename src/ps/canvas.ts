import {
  CLOSE,
  CURVE,
  emptyBounds,
  Geometry,
  intersect,
  LINE,
  measure,
  MOVE,
  withLine,
  type Bounds,
  type FontUse,
  type GroupNode,
  type ImageNode,
  type Matrix,
  type MeshNode,
  type Node,
  type Outline,
  type Paint,
  type PathNode,
  type Scene,
  type Stroke,
  type TextRun,
  type Tile,
  type Unsupported,
  unite,
} from '../scene.js';
import { NODE, SEGMENT, type Room } from './limits.js';
import type { PrintedFonts } from './letters.js';
import type { Mesh } from './meshes.js';
import type { Picture } from './picture.js';
import type { Clip, Segment } from './state.js';

const plain = { opacity: 1, blend: 'source-over' } as const;
/**
 * A shape painted again just as the one before it darkens its soft edge a little, and after this
 * many times no more. A program that goes round in circles paints one shape without end.
 */
const MOST_REPEATS = 8;
const flat = (a: Paint | undefined, b: Paint | undefined): boolean => (a?.kind ?? 'solid') === 'solid' && JSON.stringify(a) === JSON.stringify(b);

/** Collects what a program paints as scene nodes, nesting groups to follow the clip. */
export class SceneWriter {
  readonly geometry = new Geometry();
  readonly counts: Scene['counts'] = { paths: 0, gradients: 0, meshes: 0, images: 0, masks: 0, texts: 0 };
  readonly unsupported: Partial<Record<Unsupported, number>> = {};
  roots: Node[] = [];
  /** Fonts the page names but does not bring. */
  readonly fonts: FontUse[] = [];
  /** The letters it painted in fonts it brings, by the name of the font. */
  readonly printed: PrintedFonts = new Map();
  private open: { clip: Clip; group: GroupNode }[] = [];
  /** How many times in a row the last shape has been painted the same. */
  private repeats = 0;

  constructor(
    public page: Bounds,
    /** What the program may still draw. */
    private readonly room: Room,
  ) {}

  outline(path: readonly Segment[]): Outline[] {
    const g = this.geometry;
    // A curve is six numbers of four bytes and a verb.
    this.room.take(25 * path.length);
    const from = g.verbCount;
    const coords = g.coordCount;
    for (const [verb, ...xy] of path) g.add(verb, ...xy);
    return [{ from, to: g.verbCount, coords }];
  }
  rectangle([l, b, r, t]: Bounds): Outline[] {
    return this.outline([[MOVE, l, b], [LINE, r, b], [LINE, r, t], [LINE, l, t], [CLOSE]]);
  }
  clip(path: readonly Segment[], evenOdd: boolean, parent?: Clip): Clip {
    const outlines = this.outline(path);
    const own = path.length ? this.geometry.bounds(outlines) : ([0, 0, 0, 0] as Bounds);
    return { outlines, evenOdd, bounds: intersect(own, parent?.bounds ?? this.page), ...(parent && { parent }) };
  }
  /** A clip that has no outline to cut to: what is painted in it shows where its art, all in paper white, would paint. */
  through(art: Node[], parent?: Clip): Clip {
    const box = emptyBounds();
    for (const { bounds } of art) unite(box, bounds);
    return { outlines: [], evenOdd: false, bounds: intersect(box, parent?.bounds ?? this.page), art, ...(parent && { parent }) };
  }
  /** The outline of a clip where one shape makes it, and the box around it where several do. */
  clipped(clip?: Clip): Segment[] {
    const box = clip?.bounds ?? this.page;
    const g = this.geometry;
    // A frame that holds all the rest cuts nothing off.
    const frames = ({ art, outlines }: Clip) =>
      !art && g.squared(outlines) && outlines.every(({ from, to }) => to - from <= 6) && String(intersect(g.bounds(outlines), box)) === String(box);
    const shapes: Clip[] = [];
    for (let c = clip; c; c = c.parent) if (!frames(c)) shapes.push(c);
    const [only, more] = shapes;
    const [l, b, r, t] = box;
    if (!only || more || only.art || String(g.bounds(only.outlines)) !== String(box)) return [[MOVE, l, b], [LINE, r, b], [LINE, r, t], [LINE, l, t], [CLOSE]];
    const path: Segment[] = [];
    g.trace(only.outlines, {
      moveTo: (...at) => void path.push([MOVE, ...at]),
      lineTo: (...at) => void path.push([LINE, ...at]),
      bezierCurveTo: (...at) => void path.push([CURVE, ...at]),
      closePath: () => void path.push([CLOSE]),
    });
    this.room.take(SEGMENT * path.length);
    return path;
  }
  private reach(outlines: Outline[], line: Stroke): Bounds {
    return withLine(this.geometry.bounds(outlines), line);
  }

  private target(clip?: Clip): Node[] {
    const chain: Clip[] = [];
    for (let c = clip; c; c = c.parent) chain.unshift(c);
    let shared = 0;
    while (shared < chain.length && this.open[shared]?.clip === chain[shared]) shared++;
    this.open.length = shared;
    for (const c of chain.slice(shared)) {
      this.room.take(NODE);
      const group: GroupNode = {
        type: 'group',
        children: [],
        bounds: emptyBounds(),
        ...plain,
        isolated: false,
        // Art in paper white is a mask that lets through what lies under it.
        ...(c.art ? { mask: { nodes: c.art, clipping: true, inverted: false } } : { clip: { outlines: c.outlines, evenOdd: c.evenOdd, bounds: c.bounds } }),
      };
      (this.open.at(-1)?.group.children ?? this.roots).push(group);
      this.open.push({ clip: c, group });
    }
    return this.open.at(-1)?.group.children ?? this.roots;
  }

  fill(path: readonly Segment[], paint: Paint, evenOdd: boolean, overprint: boolean, clip?: Clip): void {
    if (path.length) this.fillOutline(this.outline(path), paint, evenOdd, overprint, clip);
  }
  fillOutline(outlines: Outline[], paint: Paint, evenOdd: boolean, overprint: boolean, clip?: Clip): void {
    this.add(this.shape(outlines, paint, evenOdd, overprint), clip);
    if (paint.kind !== 'solid') this.counts.gradients++;
  }
  shape(outlines: Outline[], paint: Paint, evenOdd: boolean, overprint = false): PathNode {
    return { type: 'path', outlines, bounds: this.geometry.bounds(outlines), ...plain, evenOdd, fill: paint, fillOverprint: overprint };
  }
  stroke(path: readonly Segment[], stroke: Stroke, clip?: Clip): void {
    if (path.length) this.add(this.line(this.outline(path), stroke), clip);
  }
  line(outlines: Outline[], stroke: Stroke): PathNode {
    return { type: 'path', outlines, bounds: this.reach(outlines, stroke), ...plain, evenOdd: false, fillOverprint: false, stroke };
  }
  /** Text that a font of the device draws. */
  text(run: TextRun, bounds: Bounds): Node {
    this.room.take(NODE + 2 * run.text.length + 8 * (run.starts?.length ?? 0));
    return { type: 'text', runs: [run], bounds, ...plain };
  }
  write(run: TextRun, bounds: Bounds, clip?: Clip): void {
    this.counts.texts++;
    this.target(clip).push(this.text(run, bounds));
  }
  /** The place of a font in the list of fonts the page names. */
  font(name: string): number {
    const at = this.fonts.findIndex((font) => font.name === name);
    return at < 0 ? this.fonts.push({ name }) - 1 : at;
  }
  mesh({ patches, named, bounds }: Mesh, overprint: boolean, clip?: Clip): void {
    const node: MeshNode = { type: 'mesh', patches, ...(named && { named }), ...(overprint && { overprint }), bounds, ...plain };
    this.room.take(NODE + patches.byteLength * (1 + (named?.length ?? 0)));
    this.counts.meshes++;
    this.target(clip).push(node);
  }
  picture(picture: Picture, width: number, height: number, matrix: Matrix, bounds: Bounds): ImageNode {
    this.room.take(NODE);
    return { type: 'image', width, height, ...picture, matrix, bounds, ...plain };
  }
  image(node: ImageNode, overprint: boolean, clip?: Clip): void {
    this.counts.images++;
    this.target(clip).push(overprint ? { ...node, overprint } : node);
  }
  /** What `run` draws in a space of its own that shows `page`, instead of adding it to the page. */
  aside(page: Bounds, run: () => void): Node[] {
    const outer = [this.roots, this.open, this.page] as const;
    [this.roots, this.open, this.page] = [[], [], page];
    try {
      run();
      return this.roots;
    } finally {
      [this.roots, this.open, this.page] = outer;
    }
  }
  /** Lays one tile side by side over all that a clip leaves. */
  tiles(tile: Tile, matrix: Matrix, clip: Clip): void {
    this.room.take(NODE);
    this.target(clip).push({ type: 'tiles', tile, matrix, bounds: clip.bounds, ...plain });
  }
  private add(node: PathNode, clip?: Clip): void {
    const target = this.target(clip);
    const before = target.at(-1);
    this.repeats = before?.type === 'path' && this.repeated(before, node) ? this.repeats + 1 : 0;
    if (this.repeats >= MOST_REPEATS) {
      // Its outline was the last thing written, and goes again.
      const g = this.geometry;
      const [last] = node.outlines;
      if (node.outlines.length === 1 && last!.to === g.verbCount) [g.verbCount, g.coordCount] = [last!.from, last!.coords];
      return;
    }
    this.room.take(NODE);
    this.counts.paths++;
    target.push(node);
  }
  /** True for a shape in flat colour that is the one before it once more: the same outline, paint and line. */
  private repeated(a: PathNode, b: PathNode): boolean {
    const [one, two] = [a.stroke, b.stroke];
    return (
      a.evenOdd === b.evenOdd &&
      a.fillOverprint === b.fillOverprint &&
      flat(a.fill, b.fill) &&
      flat(one?.paint, two?.paint) &&
      JSON.stringify(one) === JSON.stringify(two) &&
      this.geometry.same(a.outlines, b.outlines)
    );
  }
  warn(kind: Unsupported): void {
    this.unsupported[kind] = (this.unsupported[kind] ?? 0) + 1;
  }
  finish(): Node[] {
    this.geometry.trim();
    this.roots.forEach(measure);
    return this.roots;
  }
}
