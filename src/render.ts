import { inkTable, toInks } from './color.js';
import { bandsOf, cutOf, trim, type Cut } from './cut.js';
import { cssFont, fitOf, type DeviceFont, type Fit } from './fonts.js';
import type { Traced } from './letters.js';
import { meshPixels, paintPatches } from './mesh.js';
import { carried, overprintOn, type Carried } from './overprint.js';
import {
  around,
  openBy,
  blendOn,
  css,
  gradientFor,
  leavesPaper,
  newContext,
  platesFor,
  SurfacePool,
  type Laid,
  type PlateKind,
  type Surface,
} from './plates.js';
import { rgbToPress } from './press.js';
import { reduced, reductionFor, type Samples } from './reduce.js';
import { mixedPaint, usesSpots } from './spots.js';
import {
  boundsThrough,
  intersect,
  invert,
  multiply,
  type Bounds,
  type Channels,
  type GroupNode,
  type ImageNode,
  type Mask,
  type Matrix,
  type MeshNode,
  type Node,
  type Outline,
  type Paint,
  type PathNode,
  type Scene,
  type TextNode,
  type TextRun,
  type Tile,
  type TilesNode,
} from './scene.js';
import type { View } from './protocol.js';
import type { PixelBox, Reuse } from './reuse.js';

type Clip = NonNullable<GroupNode['clip']>;

export interface DrawOptions {
  hidden: ReadonlySet<number>;
  overprint: boolean;
  /** Bare outlines, like Illustrator's Outline mode. */
  outline: boolean;
}

/** Objects smaller than this many pixels cannot change the picture. */
const TINY = 0.12;
/** Yield after about this many drawing calls so the caller can check the clock. */
const BATCH = 24;
/** The places of this many objects of a knockout group are compared one by one. */
const MOST_PLACES = 500;
/** A pattern's tiles are drawn one by one while that takes no more than this many objects, and no more than this many tiles. */
const MOST_TILE_OBJECTS = 4000;
const MOST_TILES = 4096;
/** Past that, one tile is drawn as a picture of at most this many pixels a side, and the browser lays the copies. */
const STAMP_MOST = 512;
/** Pixels of that picture to one pixel of the screen, so the copies come out smooth. */
const STAMP_FINER = 2;

export const plateKinds = (scene: Scene): PlateKind[] => platesFor(scene.colorMode === 'rgb', scene.spots.length);

/** One picture being drawn. Two can be under way at once, each with its own view. */
interface Job {
  view: View;
  options: DrawOptions;
  /** Above zero while drawing art that is only read for how light it is, so named inks are mixed from the press inks. */
  mixing: number;
  /** Where the shared art being drawn sits on the page: the matrices of everything it is in, as one. */
  placed?: Matrix;
  /** The group being drawn is a knockout group, by its own word or by that of the group around it. */
  knockout?: boolean;
}
type PicturePlate = 'cmy' | 'k' | 'rgb' | 'bare';
/** A placed picture with every `by` × `by` samples as one, and the plates made of that so far. */
interface Picture {
  by: number;
  from: Samples;
  plates: Partial<Record<PicturePlate, OffscreenCanvas>>;
}
/** One tile of a pattern as a small picture on each plate. */
interface Stamp {
  key: string;
  surface: Surface;
}
type Style = string | CanvasGradient | CanvasPattern;
/** The blend modes in which a colour over bare paper comes out as it does over nothing at all. */
const AS_ON_NOTHING: ReadonlySet<string> = new Set(['source-over', 'multiply', 'darken']);

/** A run's fit, and how far above its baseline the middle of this font's small letters lies, for a rule through them. */
type Fitted = Fit & { middle: number };

/** What a shape is cut out with: any paint that hides everything. */
const HOLE: Paint = { kind: 'solid', color: [0, 0, 0, 1] };
/** A shape with a fill or a line, which can be cut out and put in its place in two strokes of the brush. */
const replaces = (node: Node): node is PathNode =>
  node.type === 'path' && !node.mask && node.blend === 'source-over' && !(node.fill && node.stroke) && node.stroke?.paint.kind !== 'radial';
const meets = (a: PixelBox, b: PixelBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

interface LoneMesh {
  mesh: MeshNode;
  clip: Clip;
}
function loneMeshOf(group: GroupNode): LoneMesh | undefined {
  let clip: Clip | undefined;
  for (let node: Node = group; ; node = node.children[0]!) {
    if (node.mask || (node !== group && (node.opacity < 1 || node.blend !== 'source-over'))) return undefined;
    if (node.type === 'mesh') return clip && { mesh: node, clip };
    if (node.type !== 'group' || node.matrix || node.children.length !== 1 || (clip && node.clip)) return undefined;
    clip ??= node.clip;
  }
}

/** A shrunk picture where it is used, on a layer and in shared art that is put somewhere. */
interface Placed {
  node: ImageNode;
  layer: number;
  placed?: Matrix;
}
function shrunkIn({ layers }: Scene): Placed[] {
  const found: Placed[] = [];
  const walk = (nodes: readonly Node[], layer: number, placed?: Matrix): void => {
    for (const node of nodes) {
      if (node.type === 'image' && node.shrunk) found.push({ node, layer, ...(placed && { placed }) });
      else if (node.type === 'group') walk(node.children, layer, node.matrix ? (placed ? multiply(node.matrix, placed) : node.matrix) : placed);
    }
  };
  layers.forEach(({ nodes }, layer) => walk(nodes, layer));
  return found;
}

export class Renderer {
  private readonly pool = new SurfacePool();
  private readonly paths = new WeakMap<readonly Outline[], Path2D>();
  private readonly shaped = new WeakMap<Paint, WeakMap<readonly Outline[], Path2D>>();
  private readonly paints = new WeakMap<Paint, Partial<Record<PlateKind, string | CanvasGradient>>>();
  private readonly mixes = new WeakMap<Paint, Paint>();
  /** By their samples, which copies of a picture share. */
  private readonly pictures = new WeakMap<Uint8Array, Picture>();
  private readonly greyMasks = new WeakMap<Mask, boolean>();
  private readonly blending = new WeakMap<GroupNode, boolean>();
  private readonly solids = new WeakMap<Node, boolean>();
  private readonly fits = new WeakMap<TextRun, Fitted>();
  private stamps = new WeakMap<Tile, Stamp>();
  /** The pictures that were drawn coarser than they should be, each with the step it is wanted at. */
  private readonly coarse = new Map<ImageNode, number>();
  private readonly weights = new WeakMap<Tile, number>();
  private readonly laid = new WeakMap<Surface, Laid>();
  private readonly square = new WeakMap<Clip, boolean>();
  private readonly mixing = new WeakMap<readonly Node[], boolean>();
  private readonly lone = new WeakMap<GroupNode, LoneMesh | null>();
  private spares?: boolean;
  private shrunk?: Placed[];
  private job!: Job;
  private drawn = 0;

  private inks?: Uint8Array;

  /**
   * `fonts`: the scene's fonts as this device has them, in the same order.
   * `toInk`: the inks the document's press is asked for to print a screen colour (sRGB, 0–1).
   * `traced`: the shapes of the text runs whose font file is known.
   */
  constructor(
    private readonly scene: Scene,
    private readonly fonts: readonly DeviceFont[] = [],
    private readonly toInk: (rgb: readonly number[]) => Channels = rgbToPress,
    private readonly traced: Traced = new Map(),
  ) {}

  /** Draws the page in small steps. Stop early by calling `return()` on the generator. */
  draw(surface: Surface, view: View, options: DrawOptions): Generator<void, void> {
    return this.steps({ view, options, mixing: 0 }, () => this.whole(surface, view));
  }

  /**
   * Moves a finished picture and draws only what came into sight. The surface
   * changes in one go at the end, so stopping early leaves the old picture whole.
   */
  move(surface: Surface, view: View, options: DrawOptions, reuse: Reuse): Generator<void, void> {
    return this.steps({ view, options, mixing: 0 }, () => this.moved(surface, view, reuse));
  }

  /** The shrunk pictures that a view needs finer, found without drawing it. Those in patterns and masks only show as they are drawn. */
  wanting({ x, top, scale, width, height }: View, hidden: ReadonlySet<number>): Map<ImageNode, number> {
    const wanted = new Map<ImageNode, number>();
    const pixels: Matrix = [scale, 0, 0, -scale, -x * scale, top * scale];
    for (const { node, layer, placed } of (this.shrunk ??= shrunkIn(this.scene))) {
      if (hidden.has(layer)) continue;
      const [left, low, right, high] = placed ? boundsThrough(placed, node.bounds) : node.bounds;
      if (left > x + width / scale || right < x || low > top || high < top - height / scale) continue;
      const by = reductionFor(node, multiply(node.matrix, placed ? multiply(placed, pixels) : pixels));
      if (by < node.shrunk!.by) wanted.set(node, Math.min(by, wanted.get(node) ?? by));
    }
    return wanted;
  }
  /** The pictures that have been drawn too coarse since this was last asked, for want of finer samples. */
  takeCoarse(): Map<ImageNode, number> {
    const found = new Map([...this.coarse].filter(([node, by]) => node.shrunk && node.shrunk.by > by));
    this.coarse.clear();
    return found;
  }
  /** Gives a shrunk picture other samples, averaged `by` × `by` to one. */
  resample(node: ImageNode, by: number, samples: Uint8Array): void {
    node.samples = samples;
    node.shrunk = { by, at: node.shrunk!.at };
    // A tile may have it on it.
    this.stamps = new WeakMap();
  }

  /** Runs one picture's steps, putting its own job back before each, as another picture may have run in between. */
  private *steps(job: Job, start: () => Generator<void, void>): Generator<void, void> {
    const steps = start();
    try {
      for (;;) {
        this.job = job;
        if (steps.next().done) return;
        yield;
      }
    } finally {
      steps.return();
    }
  }

  private *whole(surface: Surface, view: View): Generator<void, void> {
    for (const { ctx } of surface.plates) {
      ctx.reset();
      ctx.canvas.width = view.width;
      ctx.canvas.height = view.height;
    }
    yield* this.layers(surface);
  }

  private *moved(surface: Surface, view: View, { from, to, missing }: Reuse): Generator<void, void> {
    const kinds = surface.plates.map((p) => p.kind);
    const strips: Surface[] = [];
    try {
      for (const { x, y, width, height } of missing) {
        const strip = this.pool.take(kinds, x, y, width, height);
        strips.push(strip);
        yield* this.layers(strip);
      }
      const kept = this.pool.take(kinds, 0, 0, to.width, to.height);
      strips.push(kept);
      surface.plates.forEach(({ ctx }, i) => {
        const keep = kept.plates[i]!.ctx;
        keep.setTransform(1, 0, 0, 1, 0, 0);
        keep.drawImage(ctx.canvas, from.x, from.y, to.width, to.height, 0, 0, to.width, to.height);
        ctx.reset();
        ctx.canvas.width = view.width;
        ctx.canvas.height = view.height;
        ctx.drawImage(keep.canvas, 0, 0, to.width, to.height, to.x, to.y, to.width, to.height);
        missing.forEach(({ x, y, width, height }, n) => ctx.drawImage(strips[n]!.plates[i]!.ctx.canvas, 0, 0, width, height, x, y, width, height));
      });
      Object.assign(surface, { width: view.width, height: view.height, laid: undefined });
    } finally {
      strips.forEach((s) => this.pool.give(s));
    }
  }

  private *layers(surface: Surface): Generator<void, void> {
    const { hidden, outline } = this.job.options;
    // A page starts as bare paper on every plate.
    surface.laid = undefined;
    if (!outline && (this.spares ??= sparing(this.scene))) this.laid.set(surface, (surface.laid = surface.plates.map(() => undefined)));
    try {
      for (const [i, layer] of this.scene.layers.entries()) {
        if (hidden.has(i)) continue;
        if (outline) yield* this.outlines(layer.nodes, surface, layer.color);
        else yield* this.nodes(layer.nodes, surface);
      }
    } finally {
      this.laid.delete(surface);
    }
  }

  /** Counts a plate, or every plate, of a page as painted over a box. */
  private lay(laid: Laid, box: PixelBox, at?: number): void {
    for (let i = at ?? 0; i <= (at ?? laid.length - 1); i++) laid[i] = around(laid[i], box);
  }

  /**
   * True when painting would change nothing: a colour without ink for the plate, laid plainly where
   * the plate is still bare paper. A shape of one ink need then not be drawn on every other plate.
   * Otherwise the plate counts as painted over the box.
   */
  private spared(laid: Laid | undefined, at: number, kind: PlateKind, paint: Paint, blend: GlobalCompositeOperation, box: PixelBox): boolean {
    if (!laid) return false;
    const on = laid[at];
    const clear = !on || box.x >= on.x + on.width || on.x >= box.x + box.width || box.y >= on.y + on.height || on.y >= box.y + box.height;
    if (clear && blend === 'source-over' && paint.kind === 'solid' && leavesPaper(paint, kind)) return true;
    this.lay(laid, box, at);
    return false;
  }

  private toPage(ctx: OffscreenCanvasRenderingContext2D, s: Surface): void {
    const { scale, x, top } = this.job.view;
    ctx.setTransform(scale, 0, 0, -scale, -x * scale - s.x, top * scale - s.y);
    if (this.job.placed) ctx.transform(...this.job.placed);
  }
  /** Maps the art being drawn onto the pixels of the picture, counted from the pixel at (x, y). */
  private toPixels(x = 0, y = 0): Matrix {
    const { view, placed } = this.job;
    const page: Matrix = [view.scale, 0, 0, -view.scale, -view.x * view.scale - x, view.top * view.scale - y];
    return placed ? multiply(placed, page) : page;
  }
  /** Pixels to a point of the art being drawn. */
  private get zoom(): number {
    const { view, placed } = this.job;
    return placed ? view.scale * Math.sqrt(Math.abs(placed[0] * placed[3] - placed[1] * placed[2])) : view.scale;
  }

  /** Draws shared art where `matrix` puts it. */
  private *placedBy(matrix: Matrix, draw: () => Generator<void, void>): Generator<void, void> {
    const job = this.job;
    const before = job.placed;
    job.placed = before ? multiply(matrix, before) : matrix;
    try {
      yield* draw();
    } finally {
      job.placed = before;
    }
  }

  /** The pixels an object can touch, or nothing when it is off screen or invisibly small. */
  private box(b: Bounds, s: Surface): PixelBox | undefined {
    const { scale, x, top } = this.job.view;
    if (this.job.placed) b = boundsThrough(this.job.placed, b);
    const [l, r] = [(b[0] - x) * scale, (b[2] - x) * scale];
    const [t, d] = [(top - b[3]) * scale, (top - b[1]) * scale];
    if (!(r >= l && d >= t) || (r - l < TINY && d - t < TINY)) return undefined;
    const x0 = Math.max(s.x, Math.floor(l) - 1);
    const y0 = Math.max(s.y, Math.floor(t) - 1);
    const x1 = Math.min(s.x + s.width, Math.ceil(r) + 1);
    const y1 = Math.min(s.y + s.height, Math.ceil(d) + 1);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : undefined;
  }

  private path(outlines: readonly Outline[]): Path2D {
    let p = this.paths.get(outlines);
    if (!p) {
      p = new Path2D();
      this.scene.geometry.trace(outlines, p);
      this.paths.set(outlines, p);
    }
    return p;
  }

  private *nodes(nodes: readonly Node[], s: Surface): Generator<void, void> {
    const laid = this.laid.get(s);
    for (const node of nodes) {
      const box = this.box(node.bounds, s);
      if (!box || node.opacity <= 0) continue;
      if (++this.drawn % BATCH === 0) yield;
      const lone = this.loneMesh(node);
      if (lone) {
        const within = this.box(intersect(lone.clip.bounds, node.bounds), s);
        if (!within) continue;
        if (laid) this.lay(laid, within);
        this.mesh(lone.mesh, s, node.opacity, node.blend, within, lone.clip);
        continue;
      }
      const plain = node.opacity >= 1 && node.blend === 'source-over' && !node.mask;
      const apart =
        node.type === 'group' ? !plain || node.isolated : node.mask || (!plain && (node.type === 'text' || (node.type === 'path' && node.fill && node.stroke)));
      // A shape or text says plate by plate what it lays, and a plain group leaves that to what it holds. All else may ink every plate.
      const wide = node.type === 'text' ? this.aroundText(node, box, s) : box;
      if (laid && (apart || (node.type !== 'path' && node.type !== 'group' && node.type !== 'text'))) this.lay(laid, wide);
      if (apart) yield* this.apart(node, s, box);
      else if (node.type === 'group') yield* this.group(node, s);
      else if (node.type === 'tiles') yield* this.tiles(node, s, node.opacity, node.blend, box);
      else this.leaf(node, s, node.opacity, node.blend, wide);
    }
  }

  /** The box of some text and two letters' height around it: a letter may reach past the box that is kept for its line. */
  private aroundText(node: TextNode, box: PixelBox, s: Surface): PixelBox {
    const reach = Math.ceil(
      2 * Math.max(0, ...node.runs.map((run) => run.size * Math.hypot(run.matrix[0], run.matrix[1], run.matrix[2], run.matrix[3]))) * this.zoom,
    );
    const [x, y] = [Math.max(s.x, box.x - reach), Math.max(s.y, box.y - reach)];
    return { x, y, width: Math.min(s.x + s.width, box.x + box.width + reach) - x, height: Math.min(s.y + s.height, box.y + box.height + reach) - y };
  }

  private *group(node: GroupNode, s: Surface): Generator<void, void> {
    if (node.matrix) yield* this.placedBy(node.matrix, () => this.clipped(node, s));
    else yield* this.clipped(node, s);
  }

  private *clipped(node: GroupNode, s: Surface): Generator<void, void> {
    const clip = node.clip;
    if (!clip) {
      yield* this.children(node, s);
      return;
    }
    const box = this.box(node.matrix ? clip.bounds : intersect(clip.bounds, node.bounds), s);
    if (!box) return;
    if (!this.squared(clip)) {
      yield* this.cutOut(node, clip, s, box);
      return;
    }
    for (const { ctx } of s.plates) {
      ctx.save();
      this.toPage(ctx, s);
      ctx.clip(this.path(clip.outlines), clip.evenOdd ? 'evenodd' : 'nonzero');
    }
    try {
      yield* this.children(node, s);
    } finally {
      // Also when the picture is given up half way: a scratch canvas must not keep the clip.
      for (const { ctx } of s.plates) ctx.restore();
    }
  }

  /**
   * The mesh of a group that holds nothing else, however deep, and the one shape it is clipped to.
   * Sheets of labels have thousands. Such a mesh is cut and laid down in one go, without a canvas for each group.
   */
  private loneMesh(node: Node): LoneMesh | undefined {
    if (node.type !== 'group') return undefined;
    let lone = this.lone.get(node);
    if (lone === undefined) this.lone.set(node, (lone = loneMeshOf(node) ?? null));
    return lone && !this.squared(lone.clip) ? lone : undefined;
  }

  /** True for a clip whose edges all run along the rows and columns of pixels. */
  private squared(clip: Clip): boolean {
    const placed = this.job.placed;
    if (placed && (placed[1] !== 0 || placed[2] !== 0)) return false;
    let squared = this.square.get(clip);
    if (squared === undefined) this.square.set(clip, (squared = this.scene.geometry.squared(clip.outlines)));
    return squared;
  }

  /**
   * Draws the art of a clip on canvases of its own and lays it down through the clip's shape. A
   * browser's own clip has stepped edges on a canvas that is not part of a page. Art that mixes with
   * what lies behind it is drawn on a copy of that, and then takes its place.
   *
   * A pixel that is half inside counts as wholly inside. So where two clips meet along a line, one
   * of them always fills the pixel, and what lies behind both cannot shine through.
   */
  private *cutOut(node: GroupNode, clip: Clip, s: Surface, box: PixelBox): Generator<void, void> {
    const { x, y, width, height } = box;
    const kinds = s.plates.map((p) => p.kind);
    const own = this.pool.take(kinds, x, y, width, height);
    const shape = this.pool.take(['k'], x, y, width, height);
    try {
      const laid = this.laid.get(s);
      if (laid) this.lay(laid, box);
      const mixes = this.mixesWithin(node.children);
      if (mixes) s.plates.forEach(({ ctx }, i) => own.plates[i]!.ctx.drawImage(ctx.canvas, x - s.x, y - s.y, width, height, 0, 0, width, height));
      yield* this.children(node, own);
      const mask = shape.plates[0]!.ctx;
      this.toPage(mask, shape);
      mask.fillStyle = '#000';
      mask.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 2; i++) mask.fill(this.path(clip.outlines), clip.evenOdd ? 'evenodd' : 'nonzero');
      mask.globalCompositeOperation = 'source-over';
      s.plates.forEach(({ ctx }, i) => {
        const art = own.plates[i]!.ctx;
        art.setTransform(1, 0, 0, 1, 0, 0);
        art.globalCompositeOperation = 'destination-in';
        art.drawImage(mask.canvas, 0, 0, width, height, 0, 0, width, height);
        art.globalCompositeOperation = 'source-over';
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (mixes) {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.drawImage(mask.canvas, 0, 0, width, height, x - s.x, y - s.y, width, height);
          ctx.globalCompositeOperation = 'lighter';
        }
        ctx.drawImage(art.canvas, 0, 0, width, height, x - s.x, y - s.y, width, height);
        ctx.globalCompositeOperation = 'source-over';
      });
    } finally {
      this.pool.give(own);
      this.pool.give(shape);
    }
  }

  private *children(group: GroupNode, s: Surface): Generator<void, void> {
    const job = this.job;
    const before = job.knockout;
    job.knockout = group.knockout ?? before;
    try {
      if (job.knockout) yield* this.knockedOut(group, s);
      else yield* this.nodes(group.children, s);
    } finally {
      job.knockout = before;
    }
  }

  /**
   * A knockout group. Each of its objects is blended with what lay under the whole group, not with
   * the objects of the group beneath it: where it lies it takes their place, however see-through it is.
   * An object that hides all that is under it does so drawn plainly too, and keeps its smooth edges that way.
   */
  private *knockedOut(group: GroupNode, s: Surface): Generator<void, void> {
    const all = this.box(group.bounds, s);
    if (!all) return;
    const knocking = this.knocking(group.children, s);
    if (!knocking.size) {
      yield* this.nodes(group.children, s);
      return;
    }
    const laid = this.laid.get(s);
    if (laid) this.lay(laid, all);
    const kinds = s.plates.map((p) => p.kind);
    if (!this.mixesWithin(group.children) && group.children.every((node) => this.solid(node) || replaces(node))) {
      yield* this.replacing(group, s, all);
      return;
    }
    const under = this.pool.take(kinds, all.x, all.y, all.width, all.height);
    try {
      s.plates.forEach(({ ctx }, i) =>
        under.plates[i]!.ctx.drawImage(ctx.canvas, all.x - s.x, all.y - s.y, all.width, all.height, 0, 0, all.width, all.height),
      );
      for (const node of group.children) {
        const box = knocking.get(node);
        if (!box) {
          yield* this.nodes([node], s);
          continue;
        }
        const { x, y, width, height } = box;
        // The object on what lay under the group, and the object alone, which shows where it lies.
        const over = this.pool.take(kinds, x, y, width, height);
        const where = this.pool.take(kinds, x, y, width, height);
        try {
          under.plates.forEach(({ ctx }, i) => over.plates[i]!.ctx.drawImage(ctx.canvas, x - all.x, y - all.y, width, height, 0, 0, width, height));
          yield* this.nodes([node], over);
          yield* this.asShape(node, where, box);
          s.plates.forEach(({ ctx }, i) => {
            const [mixed, shape] = [over.plates[i]!.ctx, where.plates[i]!.ctx];
            mixed.setTransform(1, 0, 0, 1, 0, 0);
            mixed.globalCompositeOperation = 'destination-in';
            mixed.drawImage(shape.canvas, 0, 0, width, height, 0, 0, width, height);
            mixed.globalCompositeOperation = 'source-over';
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalCompositeOperation = 'destination-out';
            ctx.drawImage(shape.canvas, 0, 0, width, height, x - s.x, y - s.y, width, height);
            ctx.globalCompositeOperation = 'lighter';
            ctx.drawImage(mixed.canvas, 0, 0, width, height, x - s.x, y - s.y, width, height);
            ctx.globalCompositeOperation = 'source-over';
          });
        } finally {
          this.pool.give(over);
          this.pool.give(where);
        }
      }
    } finally {
      this.pool.give(under);
    }
  }

  /**
   * A knockout group whose objects do not mix with what is under it, such as the steps of a blend
   * that fades out: they are drawn on a clear canvas. Each one's shape is cut out of what is there and
   * the object added in its place, and what comes of it is laid down once.
   */
  private *replacing(group: GroupNode, s: Surface, { x, y, width, height }: PixelBox): Generator<void, void> {
    const kinds = s.plates.map((p) => p.kind);
    const own = this.pool.take(kinds, x, y, width, height);
    try {
      for (const node of group.children) {
        const box = this.box(node.bounds, own);
        if (!box || node.opacity <= 0) continue;
        if (!replaces(node) || this.solid(node)) {
          yield* this.nodes([node], own);
          continue;
        }
        if (++this.drawn % BATCH === 0) yield;
        const { fill, stroke } = node;
        this.shape({ ...node, ...(fill && { fill: HOLE }), ...(stroke && { stroke: { ...stroke, paint: HOLE } }) }, own, 1, 'destination-out', box);
        this.shape(node, own, node.opacity, 'lighter', box);
      }
      s.plates.forEach(({ ctx }, i) => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(own.plates[i]!.ctx.canvas, 0, 0, width, height, x - s.x, y - s.y, width, height);
      });
    } finally {
      this.pool.give(own);
    }
  }

  /**
   * The see-through objects of a knockout group that lie on others of the group, each with its place.
   * What lies on none of them meets nothing but what is under the group, however it is drawn.
   */
  private knocking(nodes: readonly Node[], s: Surface): Map<Node, PixelBox> {
    const knocking = new Map<Node, PixelBox>();
    if (nodes.every((node) => this.solid(node))) return knocking;
    const earlier: PixelBox[] = [];
    for (const node of nodes) {
      const box = node.opacity > 0 ? this.box(node.bounds, s) : undefined;
      if (!box) continue;
      if (!this.solid(node) && earlier.some((other) => meets(box, other))) knocking.set(node, box);
      // Past a number of objects their places are no longer told apart one by one.
      if (earlier.length < MOST_PLACES) earlier.push(box);
      else earlier[MOST_PLACES - 1] = around(earlier[MOST_PLACES - 1]!, box);
    }
    return knocking;
  }

  /** Draws an object as if it were neither see-through nor blended: all of it, where it lies. */
  private *asShape(node: Node, s: Surface, box: PixelBox): Generator<void, void> {
    if (node.mask) yield* this.apart(node, s, box, true);
    else if (node.type === 'group') yield* this.group(node, s);
    else if (node.type === 'tiles') yield* this.tiles(node, s, 1, 'source-over', box);
    else this.leaf(node, s, 1, 'source-over', box);
  }

  /** True when an object hides all that lies under it, wherever it lies. */
  private solid(node: Node): boolean {
    let solid = this.solids.get(node);
    if (solid === undefined) {
      solid = node.opacity >= 1 && node.blend === 'source-over' && !node.mask && this.solidInside(node);
      this.solids.set(node, solid);
    }
    return solid;
  }
  private solidInside(node: Node): boolean {
    switch (node.type) {
      case 'path':
        return opaque(node.fill) && opaque(node.stroke?.paint);
      case 'text':
        return node.runs.every((run) => opaque(run.fill) && opaque(run.stroke?.paint));
      case 'image':
        return !node.alpha;
      case 'mesh':
        return !node.opacities;
      case 'tiles':
        return this.solid(node.tile.art);
      case 'group':
        return node.children.every((child) => this.solid(child));
    }
  }

  /** True when any of this art blends with, or prints over, what lies behind all of it. */
  private mixesWithin(nodes: readonly Node[]): boolean {
    let mixes = this.mixing.get(nodes);
    if (mixes === undefined) {
      mixes = nodes.some((node) => {
        if (node.blend !== 'source-over') return true;
        if (node.type === 'path') return node.fillOverprint || !!node.stroke?.overprint;
        if (node.type === 'text') return node.runs.some((run) => run.fillOverprint || !!run.stroke?.overprint);
        if (node.type === 'tiles') return this.mixesWithin(node.tile.art.children);
        return node.type === 'group' && !node.isolated && this.mixesWithin(node.children);
      });
      this.mixing.set(nodes, mixes);
    }
    return mixes;
  }

  private blendsWithin(group: GroupNode): boolean {
    let blends = this.blending.get(group);
    if (blends === undefined) {
      blends = group.children.some((n) => n.blend !== 'source-over' || (n.type === 'group' && !n.isolated && this.blendsWithin(n)));
      this.blending.set(group, blends);
    }
    return blends;
  }

  /** Draws an object on its own surface first, then blends it in as one piece: `whole`, as if it were neither see-through nor blended. */
  private *apart(node: Node, s: Surface, box: PixelBox, whole = false): Generator<void, void> {
    if (node.mask?.clipping) {
      const m = node.mask.nodes.reduce<Bounds>(
        (b, n) => [Math.min(b[0], n.bounds[0]), Math.min(b[1], n.bounds[1]), Math.max(b[2], n.bounds[2]), Math.max(b[3], n.bounds[3])],
        [Infinity, Infinity, -Infinity, -Infinity],
      );
      const smaller = node.mask.inverted ? box : this.box(intersect(node.bounds, m), s);
      if (!smaller) return;
      box = smaller;
    }
    const kinds = s.plates.map((p) => p.kind);
    const own = this.pool.take(kinds, box.x, box.y, box.width, box.height);
    try {
      // Blend modes inside a group that is not isolated act on what lies behind the group.
      if (node.type === 'group' && !node.isolated && node.blend === 'source-over' && this.blendsWithin(node)) {
        s.plates.forEach(({ ctx }, i) =>
          own.plates[i]!.ctx.drawImage(ctx.canvas, box.x - s.x, box.y - s.y, box.width, box.height, 0, 0, box.width, box.height),
        );
      }
      if (node.type === 'group') yield* this.group(node, own);
      else if (node.type === 'tiles') yield* this.tiles(node, own, 1, 'source-over', box);
      else this.leaf(node, own, 1, 'source-over', box);
      if (node.mask) yield* this.mask(node.mask, own);
      s.plates.forEach(({ ctx, kind }, i) => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = whole ? 1 : node.opacity;
        ctx.globalCompositeOperation = whole ? 'source-over' : blendOn(kind, node.blend);
        ctx.drawImage(own.plates[i]!.ctx.canvas, 0, 0, box.width, box.height, box.x - s.x, box.y - s.y, box.width, box.height);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      });
    } finally {
      this.pool.give(own);
    }
  }

  /** Keeps as much of `target` as the mask art is light. */
  private *mask(mask: Mask, target: Surface): Generator<void, void> {
    const rgb = this.scene.colorMode === 'rgb';
    let grey = this.greyMasks.get(mask);
    if (grey === undefined) this.greyMasks.set(mask, (grey = !rgb && mask.nodes.every(isGrey)));
    // A grey mask lives on the black plate alone.
    const kinds: PlateKind[] = rgb ? ['rgb'] : grey ? ['k'] : ['cmy', 'k'];
    const { width, height } = target;
    const art = this.pool.take(kinds, target.x, target.y, width, height);
    try {
      if (!mask.clipping) {
        for (const { ctx } of art.plates) {
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, width, height);
        }
      }
      const job = this.job;
      job.mixing++;
      try {
        yield* this.nodes(mask.nodes, art);
      } finally {
        job.mixing--;
      }
      const first = art.plates[0]!.ctx;
      const pixels = first.getImageData(0, 0, width, height);
      const black = kinds.length > 1 ? art.plates[1]!.ctx.getImageData(0, 0, width, height).data : undefined;
      openBy(pixels.data, black, grey, mask.inverted);
      first.putImageData(pixels, 0, 0);
      for (const { ctx } of target.plates) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(first.canvas, 0, 0, width, height, 0, 0, width, height);
        ctx.globalCompositeOperation = 'source-over';
      }
    } finally {
      this.pool.give(art);
    }
  }

  private leaf(node: Exclude<Node, GroupNode | TilesNode>, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox): void {
    if (node.type === 'mesh') this.mesh(node, s, opacity, blend, box);
    else if (node.type === 'image') this.image(node, s, opacity, blend);
    else if (node.type === 'text') this.text(node, s, opacity, blend, box);
    else this.shape(node, s, opacity, blend, box);
  }

  private text(node: TextNode, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox): void {
    for (const run of node.runs) {
      const shapes = this.traced.get(run);
      if (shapes) for (const shape of shapes) this.shape(shape, s, opacity, blend, box);
      else this.typed(run, s, opacity, blend, box);
    }
  }

  /** Text set by the browser, in a font it knows by name. */
  private typed(run: TextRun, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox): void {
    const laid = this.laid.get(s);
    const fill = run.fill && this.shown(run.fill);
    const line = run.stroke && this.shown(run.stroke.paint);
    // An emoji has colours of its own, whatever ink it is set in, so no plate can be left alone.
    if (laid) this.lay(laid, box);
    for (const { ctx, kind } of s.plates) {
      const font = this.fonts[run.font];
      this.toPage(ctx, s);
      ctx.transform(...run.matrix);
      ctx.font = font ? cssFont(font.look, font.family, run.size) : `${run.size}px sans-serif`;
      ctx.fontVariantCaps = run.smallCaps ? 'small-caps' : 'normal';
      ctx.textRendering = 'geometricPrecision';
      const fit = this.fit(ctx, run, !font?.family);
      // Canvas text hangs below its baseline, while the page's y points up.
      ctx.scale(1, -1);
      ctx.wordSpacing = `${fit.word}px`;
      ctx.textAlign = run.centred ? 'center' : 'start';
      const set = (one: (text: string, x: number) => void) => {
        let spaced = NaN;
        for (const [text, x, letter, stretch] of fit.pieces) {
          if (letter !== spaced) ctx.letterSpacing = `${(spaced = letter)}px`;
          if (stretch === 1) one(text, x);
          else {
            ctx.scale(stretch, 1);
            one(text, x / stretch);
            ctx.scale(1 / stretch, 1);
          }
        }
      };
      const { stroke } = run;
      if (fill) {
        this.inked(ctx, s, kind, fill, run.fillOverprint, opacity, blend, box, (style) => {
          ctx.fillStyle = style;
          set((text, x) => ctx.fillText(text, x, 0));
          for (const rule of run.rules ?? []) ctx.fillRect(rule.from, -(rule.top ?? fit.middle + rule.thickness / 2), rule.to - rule.from, rule.thickness);
        });
      }
      if (line && stroke) {
        this.inked(ctx, s, kind, line, stroke.overprint, opacity, blend, box, (style) => {
          ctx.strokeStyle = style;
          ctx.lineWidth = stroke.width;
          ctx.lineJoin = (['miter', 'round', 'bevel'] as const)[stroke.join] ?? 'miter';
          ctx.miterLimit = Math.max(1, stroke.miter);
          ctx.setLineDash(stroke.dash as number[]);
          ctx.lineDashOffset = stroke.dashOffset;
          set((text, x) => ctx.strokeText(text, x, 0));
        });
      }
      ctx.letterSpacing = ctx.wordSpacing = '0px';
      ctx.fontVariantCaps = 'normal';
      ctx.textAlign = 'start';
    }
  }

  /** Measured once for each run, with the context's font already set. */
  private fit(ctx: OffscreenCanvasRenderingContext2D, run: TextRun, standIn: boolean): Fitted {
    let fit = this.fits.get(run);
    if (!fit) {
      ctx.letterSpacing = ctx.wordSpacing = '0px';
      const middle = run.rules?.some((rule) => rule.top === undefined) ? ctx.measureText('x').actualBoundingBoxAscent / 2 : 0;
      this.fits.set(run, (fit = { ...fitOf(run, (text) => ctx.measureText(text).width, standIn), middle }));
    }
    return fit;
  }

  private shape(node: PathNode, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox): void {
    const laid = this.laid.get(s);
    const fill = node.fill && this.shown(node.fill);
    const line = node.stroke && this.shown(node.stroke.paint);
    const { stroke } = node;
    for (const [at, { ctx, kind }] of s.plates.entries()) {
      const fills = fill && !this.spared(laid, at, kind, fill, blend, box);
      const strokes = line && !this.spared(laid, at, kind, line, blend, box);
      if (!fills && !strokes) continue;
      this.toPage(ctx, s);
      if (fills) {
        // A radial blend is filled in its own space, where it is a unit circle.
        const shaped = fill.kind === 'radial' ? this.shapeIn(fill, node.outlines) : this.path(node.outlines);
        if (shaped) {
          if (fill.kind === 'radial') ctx.transform(...fill.matrix);
          this.inked(ctx, s, kind, fill, node.fillOverprint, opacity, blend, box, (style) => {
            ctx.fillStyle = style;
            ctx.fill(shaped, node.evenOdd ? 'evenodd' : 'nonzero');
          });
          if (fill.kind === 'radial') this.toPage(ctx, s);
        }
      }
      if (strokes && stroke) {
        const draw = (style: Style) => {
          ctx.strokeStyle = style;
          // A zero-width line still prints as one device dot.
          ctx.lineWidth = Math.max(stroke.width, 0.75 / this.zoom);
          ctx.lineCap = (['butt', 'round', 'square'] as const)[stroke.cap] ?? 'butt';
          ctx.lineJoin = (['miter', 'round', 'bevel'] as const)[stroke.join] ?? 'miter';
          ctx.miterLimit = Math.max(1, stroke.miter);
          ctx.setLineDash(stroke.dash as number[]);
          ctx.lineDashOffset = stroke.dashOffset;
          ctx.stroke(this.path(node.outlines));
        };
        this.inked(ctx, s, kind, line, stroke.overprint, opacity, blend, box, draw, true);
      }
    }
  }

  /** The paint as the plates being drawn can hold it. */
  private shown(paint: Paint): Paint {
    if (!this.job.mixing || !usesSpots(paint)) return paint;
    let mix = this.mixes.get(paint);
    if (!mix) this.mixes.set(paint, (mix = mixedPaint(paint, this.scene.spots)));
    return mix;
  }

  /**
   * Paints with the right ink on one plate, or leaves the plate alone when overprinting without ink for it.
   * `onPage`: the painting is done in the page's space. A canvas keeps a radial blend in the blend's
   * own space, where a line would come out of shape, so the blend is laid flat and the line drawn with that.
   */
  private inked(
    ctx: OffscreenCanvasRenderingContext2D,
    s: Surface,
    kind: PlateKind,
    paint: Paint,
    overprints: boolean,
    opacity: number,
    blend: GlobalCompositeOperation,
    box: PixelBox,
    paintWith: (style: Style) => void,
    onPage = false,
  ): void {
    const how = this.job.options.overprint && overprints && blend === 'source-over' ? overprintOn(kind, paint, this.scene.spots.length) : 'replace';
    if (how === 'skip') return;
    ctx.globalAlpha = opacity;
    ctx.globalCompositeOperation = how === 'darken' ? how : blendOn(kind, blend);
    if (how === 'some') this.keepingInks(ctx, s, kind, paint, carried(paint, kind), box, paintWith);
    else if (onPage && paint.kind === 'radial') {
      const flat = this.spare(kind, box);
      this.flood(flat, paint);
      this.withSpare(ctx, s, flat, paintWith);
    } else paintWith(this.style(paint, kind, ctx));
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** A scratch canvas for one plate, clear all over: the whole of it becomes a paint. */
  private spare(kind: PlateKind, { x, y, width, height }: PixelBox): Surface {
    const spare = this.pool.take([kind], x, y, width, height);
    const { ctx } = spare.plates[0]!;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    return spare;
  }

  /** Covers a scratch canvas with a paint, a blend through the mapping of its own space. */
  private flood(spare: Surface, paint: Paint): void {
    const { width, height } = spare;
    const { ctx, kind } = spare.plates[0]!;
    ctx.fillStyle = this.style(paint, kind, ctx);
    if (paint.kind === 'solid') {
      ctx.fillRect(0, 0, width, height);
      return;
    }
    this.toPage(ctx, spare);
    if (paint.kind === 'radial') ctx.transform(...paint.matrix);
    const back = ctx.getTransform().inverse();
    const corners = [back.transformPoint({ x: 0, y: 0 }), back.transformPoint({ x: width, y: 0 }), back.transformPoint({ x: 0, y: height })];
    ctx.beginPath();
    ctx.moveTo(corners[0]!.x, corners[0]!.y);
    ctx.lineTo(corners[1]!.x, corners[1]!.y);
    ctx.lineTo(corners[1]!.x + corners[2]!.x - corners[0]!.x, corners[1]!.y + corners[2]!.y - corners[0]!.y);
    ctx.lineTo(corners[2]!.x, corners[2]!.y);
    ctx.fill();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Paints with what a scratch canvas holds, pixel for pixel, and hands the canvas back. */
  private withSpare(ctx: OffscreenCanvasRenderingContext2D, s: Surface, spare: Surface, paintWith: (style: Style) => void): void {
    const pattern = ctx.createPattern(spare.plates[0]!.ctx.canvas, 'no-repeat');
    if (pattern) {
      pattern.setTransform(
        ctx
          .getTransform()
          .inverse()
          .translate(spare.x - s.x, spare.y - s.y),
      );
      ctx.imageSmoothingEnabled = false;
      paintWith(pattern);
    }
    this.pool.give(spare);
  }

  /**
   * Overprints some of a plate's three inks. The paint is a copy of what is already
   * there with only the object's own inks changed, so soft edges stay exact.
   */
  private keepingInks(
    ctx: OffscreenCanvasRenderingContext2D,
    s: Surface,
    kind: PlateKind,
    paint: Paint,
    own: Carried,
    box: PixelBox,
    paintWith: (style: Style) => void,
  ): void {
    const { x, y, width, height } = box;
    const copy = this.spare(kind, box);
    const under = copy.plates[0]!.ctx;
    under.drawImage(ctx.canvas, x - s.x, y - s.y, width, height, 0, 0, width, height);
    under.globalCompositeOperation = 'destination-over';
    under.fillStyle = '#fff';
    under.fillRect(0, 0, width, height);
    // Clear the object's inks, then lay its paint over everything: other inks have full light in it and stay.
    under.globalCompositeOperation = 'lighten';
    under.fillStyle = `rgb(${own.map((mine) => (mine ? 255 : 0)).join(' ')})`;
    under.fillRect(0, 0, width, height);
    under.globalCompositeOperation = 'multiply';
    this.flood(copy, paint);
    this.withSpare(ctx, s, copy, paintWith);
  }

  private style(paint: Paint, kind: PlateKind, ctx: OffscreenCanvasRenderingContext2D): string | CanvasGradient {
    let known = this.paints.get(paint);
    if (!known) this.paints.set(paint, (known = {}));
    return (known[kind] ??= paint.kind === 'solid' ? css(paint, kind) : gradientFor(paint, kind, ctx));
  }

  /** The outline in a radial gradient's own space, where the gradient is a unit circle. */
  private shapeIn(paint: Extract<Paint, { kind: 'radial' }>, outlines: readonly Outline[]): Path2D | undefined {
    let byShape = this.shaped.get(paint);
    if (!byShape) this.shaped.set(paint, (byShape = new WeakMap()));
    let p = byShape.get(outlines);
    if (!p) {
      const inverse = invert(paint.matrix);
      if (!inverse) return undefined;
      p = new Path2D();
      p.addPath(this.path(outlines), new DOMMatrix([...inverse]));
      byShape.set(outlines, p);
    }
    return p;
  }

  private mesh(node: MeshNode, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox, clip?: Clip): void {
    const { x, y, width, height } = box;
    const cut = clip && this.cut(clip, box);
    const bands = cut ? bandsOf(cut) : [{ x: 0, y: 0, width, height }];
    if (!bands.length) return;
    const pixels = meshPixels(width, height, cut?.rows);
    const cmy = pixels.cmy as Uint8ClampedArray<ArrayBuffer>;
    const k = pixels.k as Uint8ClampedArray<ArrayBuffer>;
    paintPatches(node.patches, this.toPixels(x, y), pixels, this.scene.colorMode === 'rgb', node);
    if (cut) for (const plate of [cmy, k]) trim(plate, cut);
    // On the plates of named inks a mesh leaves bare paper, wherever it covers.
    const bare = s.plates.length > 2 ? cmy.map((v, i) => (i % 4 === 3 ? v : 255)) : cmy;
    const own = this.pool.take(
      s.plates.map((p) => p.kind),
      x,
      y,
      width,
      height,
    );
    s.plates.forEach(({ ctx, kind }, i) => {
      const from = own.plates[i]!.ctx;
      const pixels = new ImageData(kind === 'k' ? k : typeof kind === 'number' ? bare : cmy, width, height);
      for (const band of bands) from.putImageData(pixels, 0, 0, band.x, band.y, band.width, band.height);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = blendOn(kind, blend);
      for (const b of bands) ctx.drawImage(from.canvas, b.x, b.y, b.width, b.height, x - s.x + b.x, y - s.y + b.y, b.width, b.height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    });
    this.pool.give(own);
  }

  /** Which pixels of a box a clip keeps, by the same rule as `cutOut`. */
  private cut(clip: Clip, { x, y, width, height }: PixelBox): Cut {
    const shape = this.pool.take(['k'], x, y, width, height);
    const { ctx } = shape.plates[0]!;
    this.toPage(ctx, shape);
    ctx.fillStyle = '#000';
    ctx.fill(this.path(clip.outlines), clip.evenOdd ? 'evenodd' : 'nonzero');
    const cut = cutOf(ctx.getImageData(0, 0, width, height).data, width, height);
    this.pool.give(shape);
    return cut;
  }

  private image(node: ImageNode, s: Surface, opacity: number, blend: GlobalCompositeOperation): void {
    // Kept as fine as it was ever needed: the overview and a close look are drawn in turns.
    const wanted = reductionFor(node, multiply(node.matrix, this.toPixels()));
    const least = node.shrunk?.by ?? 1;
    if (wanted < least) this.coarse.set(node, Math.min(wanted, this.coarse.get(node) ?? wanted));
    const by = Math.max(wanted, least);
    let known = this.pictures.get(node.samples);
    if (!known || known.by > by) {
      const held = least > 1 ? { ...node, width: Math.ceil(node.width / least), height: Math.ceil(node.height / least) } : node;
      this.pictures.set(node.samples, (known = { by, from: reduced(held, by / least), plates: {} }));
    }
    const { from, plates } = known;
    for (const { ctx, kind } of s.plates) {
      // Plates of named inks all get the same bare paper in the picture's shape.
      const which = typeof kind === 'number' ? 'bare' : kind;
      if (!plates[which] && node.channels === 3 && (which === 'cmy' || which === 'k')) {
        // A screen-colour picture in a press document: its inks are what the press profile asks for.
        const inks = { ...from, channels: 4 as const, samples: toInks((this.inks ??= inkTable(this.toInk)), from.samples, node.alpha ? 4 : 3) };
        plates.cmy = picturePlate(inks, 'cmy');
        plates.k = picturePlate(inks, 'k');
      }
      const picture = (plates[which] ??= picturePlate(from, which));
      this.toPage(ctx, s);
      ctx.transform(...node.matrix);
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = blendOn(kind, blend);
      ctx.imageSmoothingQuality = 'high';
      // Past 4x, show honest pixels instead of a blur. Line art is never blurred.
      ctx.imageSmoothingEnabled = (this.zoom * (node.bounds[2] - node.bounds[0])) / node.width < (node.hard ? 1 : 4);
      // A height below zero moves the picture without turning it over, so the canvas is turned instead.
      ctx.transform(1, 0, 0, -1, 0, 1);
      ctx.drawImage(picture, 0, 0, node.width / known.by, node.height / known.by, 0, 0, 1, 1);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  /**
   * A pattern: its tile laid side by side over what is in sight of it. Each tile is drawn as the
   * art it is while that is little work. A fine pattern seen from afar has more tiles than can
   * be drawn, and then one tile becomes a small picture that the browser repeats.
   */
  private *tiles(node: TilesNode, s: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox): Generator<void, void> {
    const { tile, matrix } = node;
    const [l, b, r, t] = tile.box;
    const [w, h] = [r - l, t - b];
    const toPixels = multiply(matrix, this.toPixels());
    const back = invert(toPixels);
    if (!back || !(w > 0 && h > 0)) return;
    // What can be seen of the pattern, in the tile's own space.
    const seen = boundsThrough(back, [box.x, box.y, box.x + box.width, box.y + box.height]);
    const [i0, i1] = [Math.floor((seen[0] - r) / w) + 1, Math.ceil((seen[2] - l) / w)];
    const [j0, j1] = [Math.floor((seen[1] - t) / h) + 1, Math.ceil((seen[3] - b) / h)];
    const count = (i1 - i0) * (j1 - j0);
    const side = Math.max(Math.hypot(toPixels[0], toPixels[1]) * w, Math.hypot(toPixels[2], toPixels[3]) * h);
    const each = count <= MOST_TILES && (side > STAMP_MOST || count * this.weight(tile) <= MOST_TILE_OBJECTS);
    if (!each) {
      this.stamped(node, s, opacity, blend, toPixels, seen);
      return;
    }
    // One by one they blend like the art around them, so a see-through pattern is drawn apart first.
    const draw = function* (this: Renderer, on: Surface) {
      for (let j = j0; j < j1; j++) {
        for (let i = i0; i < i1; i++) {
          const [x, y] = [i * w, j * h];
          const there: Matrix = [
            matrix[0],
            matrix[1],
            matrix[2],
            matrix[3],
            matrix[4] + matrix[0] * x + matrix[2] * y,
            matrix[5] + matrix[1] * x + matrix[3] * y,
          ];
          yield* this.placedBy(there, () => this.nodes([tile.art], on));
        }
      }
    }.bind(this);
    if (opacity >= 1 && blend === 'source-over') {
      yield* draw(s);
      return;
    }
    const own = this.pool.take(
      s.plates.map((p) => p.kind),
      box.x,
      box.y,
      box.width,
      box.height,
    );
    try {
      yield* draw(own);
      s.plates.forEach(({ ctx, kind }, i) => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = opacity;
        ctx.globalCompositeOperation = blendOn(kind, blend);
        ctx.drawImage(own.plates[i]!.ctx.canvas, 0, 0, box.width, box.height, box.x - s.x, box.y - s.y, box.width, box.height);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      });
    } finally {
      this.pool.give(own);
    }
  }

  /** How many objects one tile takes to draw, counted no further than matters. */
  private weight(tile: Tile): number {
    let weight = this.weights.get(tile);
    if (weight === undefined) {
      const count = (nodes: readonly Node[], sofar: number): number => {
        for (const node of nodes) {
          if (sofar > MOST_TILE_OBJECTS) break;
          sofar = node.type === 'group' ? count(node.children, sofar) : sofar + 1;
        }
        return sofar;
      };
      this.weights.set(tile, (weight = Math.max(1, count(tile.art.children, 0))));
    }
    return weight;
  }

  private stamped(node: TilesNode, s: Surface, opacity: number, blend: GlobalCompositeOperation, toPixels: Matrix, seen: Bounds): void {
    const { tile } = node;
    const [l, b, r, t] = tile.box;
    const [w, h] = [r - l, t - b];
    const size = (pixels: number) => Math.max(1, Math.min(STAMP_MOST, Math.round(pixels * STAMP_FINER)));
    const [width, height] = [size(Math.hypot(toPixels[0], toPixels[1]) * w), size(Math.hypot(toPixels[2], toPixels[3]) * h)];
    const outer = this.job;
    const kinds = s.plates.map((p) => p.kind);
    const key = [width, height, outer.mixing > 0, outer.options.overprint, ...kinds].join();
    let stamp = this.stamps.get(tile);
    if (stamp?.key !== key) {
      // Exactly the tile and no wider, as all of the canvas is repeated.
      stamp = { key, surface: { x: 0, y: 0, width, height, plates: kinds.map((kind) => ({ kind, ctx: newContext(width, height) })) } };
      this.stamps.set(tile, stamp);
      // The tile fills the picture: its left edge at pixel 0, its top edge at the top.
      const fill: Matrix = [width / w, 0, 0, height / h, (-l * width) / w, (-t * height) / h];
      this.job = { view: { x: 0, top: 0, scale: 1, width, height }, options: outer.options, mixing: outer.mixing, placed: fill };
      try {
        // In one go: it is one tile, drawn once for every size it is seen at.
        const steps = this.nodes([tile.art], stamp.surface);
        while (!steps.next().done);
      } finally {
        this.job = outer;
      }
    }
    stamp.surface.plates.forEach(({ ctx: from }, i) => {
      const { ctx, kind } = s.plates[i]!;
      const pattern = ctx.createPattern(from.canvas, 'repeat');
      if (!pattern) return;
      this.toPage(ctx, s);
      ctx.transform(...node.matrix);
      pattern.setTransform(new DOMMatrix([w / width, 0, 0, -h / height, l, t]));
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = blendOn(kind, blend);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = pattern;
      ctx.fillRect(seen[0], seen[1], seen[2] - seen[0], seen[3] - seen[1]);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    });
  }

  private *outlines(nodes: readonly Node[], s: Surface, color: string): Generator<void, void> {
    for (const node of nodes) {
      if (!this.box(node.bounds, s)) continue;
      if (++this.drawn % BATCH === 0) yield;
      if (node.type === 'group') {
        const within = function* (this: Renderer) {
          yield* this.outlines(node.children, s, color);
          if (node.clip) this.hairline(this.path(node.clip.outlines), s);
        }.bind(this);
        if (node.matrix) yield* this.placedBy(node.matrix, within);
        else yield* within();
      } else if (node.type === 'path') this.hairline(this.path(node.outlines), s);
      else {
        const p = new Path2D();
        p.rect(node.bounds[0], node.bounds[1], node.bounds[2] - node.bounds[0], node.bounds[3] - node.bounds[1]);
        this.hairline(p, s);
      }
    }
  }
  private hairline(path: Path2D, s: Surface): void {
    for (const { ctx, kind } of s.plates) {
      this.toPage(ctx, s);
      ctx.lineWidth = 1 / this.zoom;
      ctx.strokeStyle = kind === 'k' || kind === 'rgb' ? '#000' : '#fff';
      ctx.stroke(path);
    }
  }
}

/** True when a paint lets nothing through. */
const opaque = (p?: Paint): boolean => !p || p.kind === 'solid' || p.stops.every((stop) => stop.alpha >= 1);
const greyPaint = (p?: Paint): boolean =>
  !p || (p.kind === 'solid' ? [p] : p.stops).every(({ color, spots }) => color[0] === 0 && color[1] === 0 && color[2] === 0 && !spots?.length);
function isGrey(node: Node): boolean {
  if (node.type === 'group') return node.children.every(isGrey);
  if (node.type === 'text') return node.runs.every((run) => greyPaint(run.fill) && greyPaint(run.stroke?.paint));
  return node.type === 'path' && greyPaint(node.fill) && greyPaint(node.stroke?.paint);
}

/**
 * One plate of a placed picture, as a canvas the size of its pixels. `bare` is paper in the picture's shape.
 * Screen colours have no ink plates of their own: they come here as inks.
 */
function picturePlate(node: Samples, kind: PicturePlate): OffscreenCanvas {
  const { width, height, samples, channels, alpha } = node;
  const step = channels + (alpha ? 1 : 0);
  const ctx = newContext(width, height);
  const pixels = ctx.createImageData(width, height);
  const d = pixels.data;
  for (let i = 0, p = 0; i < d.length; i += 4, p += step) {
    const a = samples[p]!;
    const b = channels > 1 ? samples[p + 1]! : a;
    const c = channels > 1 ? samples[p + 2]! : a;
    if (kind === 'bare') d[i] = d[i + 1] = d[i + 2] = 255;
    else if (channels === 4) {
      const k = samples[p + 3]!;
      if (kind === 'k') d[i] = d[i + 1] = d[i + 2] = 255 - k;
      else {
        const keep = kind === 'rgb' ? (255 - k) / 255 : 1;
        d[i] = (255 - a) * keep;
        d[i + 1] = (255 - b) * keep;
        d[i + 2] = (255 - c) * keep;
      }
    } else if (kind === 'rgb') [d[i], d[i + 1], d[i + 2]] = [a, b, c];
    else d[i] = d[i + 1] = d[i + 2] = kind === 'k' ? a : 255;
    d[i + 3] = alpha ? samples[p + step - 1]! : 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return ctx.canvas;
}

/**
 * True when no art of a scene is blended in a way that tells bare paper from nothing at all. Only
 * then may a plate be left alone where a colour would paint paper on paper: a later object in such
 * a blend mode would come out differently over the two.
 */
function sparing(scene: Scene): boolean {
  const seen = new Set<readonly Node[]>();
  const plain = (nodes: readonly Node[]): boolean => {
    if (seen.has(nodes)) return true;
    seen.add(nodes);
    return nodes.every(
      (node) => AS_ON_NOTHING.has(node.blend) && (node.type === 'group' ? plain(node.children) : node.type !== 'tiles' || plain(node.tile.art.children)),
    );
  };
  return scene.layers.every((layer) => plain(layer.nodes));
}
