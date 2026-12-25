/**
 * Draws a design into pages of ink that lie in the memory of the kernel: `kernel/paint.ts` changes the
 * pixels, and this tells it what to paint. All that is see-through as a whole is painted in the same way,
 * be it a clip, a mask or a faded group: what was there is kept, the art is painted over it as if it were
 * solid, and then the two are mixed. That is exact, and takes no page of its own for the group. Only art
 * that blends as one piece needs that.
 */
import type { ScreenColors } from './color.js';
import type { DeviceFont } from './fonts.js';
import { pictureOf } from './handover.js';
import { Heap } from './heap.js';
import { CLOSED, Inks, PAPER, RAMP, type PageKind } from './inks.js';
import type { Traced } from './letters.js';
import { paintPatches, type GridPainter } from './mesh.js';
import { GRID, WORK } from './meshgrid.js';
import { opensOut, straightness } from './mixing.js';
import { knocking, mixesWithin, only, shrunkIn, tellsPaper, type Placed } from './nodes.js';
import { inksOf } from './overprint.js';
import type { DrawOptions, Page, Painter as Contract, Steps } from './painting.js';
import { rgbToPress } from './press.js';
import type { Look, View } from './protocol.js';
import { reductionFor, type Kept } from './reduce.js';
import type { PixelBox, Reuse } from './reuse.js';
import {
  BLENDS,
  boundsThrough,
  CLOSE,
  intersect,
  invert,
  LINE,
  MOVE,
  multiply,
  PATCH_SIZE,
  type Blend,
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
  type Stroke,
  type TextNode,
  type TextRun,
  type Tile,
  type TilesNode,
} from './scene.js';
import { Sheets } from './sheets.js';
import { mixed, mixedMesh, mixedPaint, usesSpots } from './spots.js';
import { boxOf, coverageOf, totalsFor, type Measured } from './summary.js';
import { setRun, type Fits } from './typed.js';
import { tilesIn, type Tiling } from './tiling.js';

type Clip = NonNullable<GroupNode['clip']>;

/** Objects smaller than this many pixels cannot change the picture. */
const TINY = 0.12;
/** So much work, in objects or in blocks of pixels, is done before the caller can look at the clock. */
const BATCH = 256;
const BLOCK = 1 << 12;
/** Orders that wait for the kernel at most, on each page, and the numbers in each. */
const ORDERS = 1024;
const ORDER = 12;
const EVEN_ODD = 1;
const MORE = 2;
/** Room for the styles of the lines among them. */
const STYLES = 1 << 14;
/** A whole colour, in parts. A shape whose half cover counts as whole is given twice what a mask holds. */
const FULL = 256;
const TWICE = 510;
/** What `fill` in the kernel can lay down, in its order. */
const [SOLID, LINEAR, RADIAL, SMOOTH, HARD, LAYER] = [0, 1, 2, 3, 4, 5];
/** Room for what tells it how: 8 numbers of 8 bytes and 6 of 4. */
const SPEC = 96;
/** What the kernel needs to turn ink into screen colours, beside the table. */
const LOOKS = 37376;
const EVERY = 0xffffffff;

/** A page that is painted on: the places of its pixel (0, 0), wherever it begins. */
interface Leaf {
  kind: PageKind;
  color: number;
  /** That of its veil, for a layer that is not solid all over; else 0. */
  veil: number;
  /** The page has white paper where its veil says that nothing covers it. */
  papered?: boolean;
  /** No named ink of its three has been painted yet, so it is paper all over. */
  bare?: boolean;
}
/** What art is painted on: some pages, and the part of them it may change. */
interface Surface extends PixelBox {
  leaves: Leaf[];
  stride: number;
  /** The place of the first and the last pixel to paint in row 0, or 0 where the box says it all. */
  rows: number;
}
interface Layer extends Surface {
  /** Where its memory begins. */
  at: number;
}
/** A finished picture, or one being drawn. */
interface Sheet extends Page {
  layer?: Layer;
  /** The ink pages in screen colours: where they lie, as what look, and the boxes that have changed since. */
  seen?: { at: number; as: string; stale: PixelBox[] };
}

/** One picture being drawn. Two can be under way at once, each with its own view. */
interface Job {
  view: View;
  options: DrawOptions;
  /** Above zero while drawing art that is only read for how light it is, so named inks are mixed from the press inks. */
  mixing: number;
  /** Above zero while an object is drawn only to learn its shape: all of it is white and solid. */
  shaping: number;
  /** Above zero while art lies on the page that will let through what is under it. */
  hiding: number;
  /** Where the shared art being drawn sits on the page: the matrices of everything it is in, as one. */
  placed?: Matrix;
  /** The group being drawn is a knockout group, by its own word or by that of the group around it. */
  knockout?: boolean;
}
/** What a picture says of its colours, beside its samples. */
type Drawable = Pick<ImageNode, 'tint' | 'named' | 'overprint'>;
/** One tile of a pattern as a small picture. */
interface Stamp {
  key: string;
  layer: Layer;
}

const UNIT: Matrix = [1, 0, 0, 1, 0, 0];
const WHITE: Paint = { kind: 'solid', color: [0, 0, 0, 0] };
/** A design with fewer numbers than this in its outlines is painted in a millisecond or two. */
const SMALL = 1 << 15;
const upright = (m: Matrix) => (m[1] === 0 && m[2] === 0) || (m[0] === 0 && m[3] === 0);

export class InkPainter implements Contract {
  readonly suits: Contract['suits'];
  readonly small: boolean;
  private readonly heap = new Heap();
  private readonly inks: Inks;
  private readonly sheets: Sheets;
  private readonly kinds: PageKind[];
  private readonly rgb: boolean;
  private readonly tellsPaper: boolean;
  /** Fixed places: the outlines, with one of the painter's own behind them, orders and styles, what `fill` needs, named inks. */
  private readonly coords: number;
  private readonly ownOutline: Outline;
  private readonly orders: number[];
  private readonly styles: number;
  private readonly spec: number;
  private readonly ramp: number;
  private readonly names: number;
  /** Grow as larger ones are needed. */
  private cells = { at: 0, bytes: 0 };
  private work = { at: 0, bytes: 0 };
  private grid = 0;

  /** Orders that wait: for which surface and place of the art, how many on each page, and the cells they need. */
  private on?: Surface;
  private onPlaced?: Matrix;
  private readonly waiting: number[];
  private need = 0;
  private styled = 0;
  private readonly styleAt = new Map<Stroke, number>();

  private readonly mixes = new WeakMap<Paint, Paint>();
  private readonly mixedMeshes = new WeakMap<MeshNode, MeshNode>();
  private readonly squares = new WeakMap<Clip, boolean>();
  private readonly fits: Fits = new WeakMap();
  private readonly stamps = new Map<Tile, Stamp>();
  /** The pictures that were drawn coarser than they should be, each with the step it is wanted at. */
  private readonly coarse = new Map<ImageNode, number>();
  /** The last picture that was painted in screen colours, and what of it was needed. */
  private large?: Parameters<Sheets['widen']>;
  private canvas?: OffscreenCanvasRenderingContext2D;
  private shrunk?: Placed[];
  private job!: Job;
  private done = 0;
  private hasColors = false;

  /**
   * `press`: the screen colours of the document's press. `fonts`: the scene's fonts as this device has them, in the
   * same order. `toInk`: the inks that press is asked for to print a screen colour. `traced`: the shapes of the text runs
   * whose font file is known.
   */
  constructor(
    private readonly scene: Scene,
    private readonly press: ScreenColors,
    private readonly fonts: readonly DeviceFont[] = [],
    toInk: (rgb: readonly number[]) => Channels = rgbToPress,
    private readonly traced: Traced = new Map(),
  ) {
    const { heap } = this;
    this.suits = straightness(scene);
    this.small = scene.geometry.coordCount < SMALL && !scene.counts.images && !scene.counts.meshes;
    this.rgb = scene.colorMode === 'rgb';
    this.tellsPaper = scene.layers.some((layer) => tellsPaper(layer.nodes));
    this.kinds = this.rgb ? ['rgb'] : ['ink', ...Array.from({ length: Math.ceil(scene.spots.length / 3) }, (_, canvas) => canvas)];
    this.inks = new Inks(scene.spots, press);
    this.sheets = new Sheets(heap, toInk);
    const { verbs, coords, verbCount, coordCount } = scene.geometry;
    this.coords = heap.take((coordCount + 8) * 4);
    const verbsAt = heap.take(verbCount + 5);
    const count = this.kinds.length;
    this.orders = this.kinds.map(() => heap.take(ORDERS * ORDER * 4));
    this.waiting = this.kinds.map(() => 0);
    this.styles = heap.take(STYLES);
    this.spec = heap.take(SPEC);
    this.ramp = heap.take(RAMP * 8);
    this.names = heap.take(count * 52);
    heap.f32.set(coords.subarray(0, coordCount), this.coords >> 2);
    heap.u8.set(verbs.subarray(0, verbCount), verbsAt);
    heap.u8.set([MOVE, LINE, LINE, LINE, CLOSE], verbsAt + verbCount);
    this.ownOutline = { from: verbCount, to: verbCount + 5, coords: coordCount };
    heap.calls.outlinesAt(verbsAt, this.coords);
  }

  /** Gives the kernel the screen colours of the press, once, before it first turns ink into those. */
  private colored(): void {
    if (this.hasColors) return;
    this.hasColors = true;
    const { heap } = this;
    const table = this.press.whole();
    const at = heap.take(table.length);
    heap.u8.set(table, at);
    heap.calls.useColors(at, heap.take(LOOKS));
  }

  // ---- pages ----

  page(straight: boolean): Page {
    return { straight };
  }
  free(page: Sheet): void {
    if (page.layer) this.heap.give(page.layer.at);
    if (page.seen) this.heap.give(page.seen.at);
    delete page.layer;
    delete page.seen;
  }
  end(): void {
    this.heap.leave();
  }

  /** Fills pages with one colour. White and nothing are the same byte throughout, which is laid twice as fast. */
  private flood(color: number, at: number, bytes: number): void {
    const { u8, u32 } = this.heap;
    if (color === 0 || color === EVERY) u8.fill(color & 255, at, at + bytes);
    else u32.fill(color, at >> 2, (at + bytes) >> 2);
  }
  /** Pages for a box of the picture, each filled with one colour, or left as they are. `veiled`: they can be seen through. */
  private layer(kinds: readonly PageKind[], { x, y, width, height }: PixelBox, paper: number | undefined, veiled = false, stride = width): Layer {
    const size = stride * height * 4;
    const each = veiled ? 2 : 1;
    const at = this.heap.take(size * kinds.length * each);
    if (paper !== undefined) this.flood(paper, at, size * kinds.length * each);
    const first = (y * stride + x) * 4;
    const leaves = kinds.map((kind, i) => {
      const color = at + i * each * size - first;
      return { kind, color, veil: veiled ? color + size : 0, ...(typeof kind === 'number' && !veiled && { bare: true }) };
    });
    return { x, y, width, height, stride, rows: 0, leaves, at };
  }

  // ---- drawing a view ----

  draw(page: Sheet, view: View, options: DrawOptions): Steps {
    return this.steps({ view, options, mixing: 0, shaping: 0, hiding: 0 }, () => this.whole(page, view));
  }
  move(page: Sheet, view: View, options: DrawOptions, reuse: Reuse): Steps {
    return this.steps({ view, options, mixing: 0, shaping: 0, hiding: 0 }, () => this.moved(page, view, reuse));
  }

  /** Runs one picture's steps, putting its own job back before each, as another picture may have run in between. */
  private *steps(job: Job, start: () => Generator<void, void>): Steps {
    const steps = start();
    try {
      for (;;) {
        this.job = job;
        const { done } = steps.next();
        this.flush();
        if (done) return;
        yield job.hiding === 0;
      }
    } finally {
      steps.return();
      this.waiting.fill(0);
      this.on = undefined;
    }
  }
  /** Counts work, and tells when it is time to pause. */
  private worked(much: number): boolean {
    this.done += much;
    if (this.done < BATCH) return false;
    this.done = 0;
    return true;
  }

  private paperOf = (page: Sheet) => (page.straight ? this.inks.light({ color: [0, 0, 0, 0] }, 'screen') : PAPER);
  private kindsOf = (page: Sheet): PageKind[] => (page.straight ? ['screen'] : this.kinds);

  private *whole(page: Sheet, { width, height }: View): Generator<void, void> {
    const box = { x: 0, y: 0, width, height };
    const clean = page.blank && page.layer!.width === width && page.layer!.height === height;
    if (!clean) this.free(page);
    const layer = (page.layer ??= this.layer(this.kindsOf(page), box, page.straight && this.buried(box) ? undefined : this.paperOf(page)));
    page.blank = false;
    for (const _ of this.layers(layer)) {
      // What was shown of it so far is no longer right.
      this.unseen(page);
      yield;
    }
    this.unseen(page);
  }

  /** Whether the first thing that is painted straight on a box hides all of it. Then its paper need not be laid. */
  private buried(box: PixelBox): boolean {
    let node = this.scene.layers.find((_, i) => !this.job.options.hidden.has(i))?.nodes[0];
    while (node?.type === 'group' && node.opacity >= 1 && !node.clip && !node.matrix) node = node.children[0];
    if (node?.type !== 'image' || node.opacity < 1) return false;
    const toPixels = multiply(node.matrix, this.toPixels());
    const [l, t, r, d] = boundsThrough(toPixels, [0, 0, 1, 1]).map(Math.round) as unknown as Bounds;
    return upright(toPixels) && l <= box.x && t <= box.y && r >= box.x + box.width && d >= box.y + box.height;
  }

  private unseen({ seen }: Sheet): void {
    if (seen) seen.as = '';
  }

  private *moved(page: Sheet, view: View, { from, to, missing }: Reuse): Generator<void, void> {
    const strips: Layer[] = [];
    try {
      for (const box of missing) {
        const strip = this.layer(this.kindsOf(page), box, page.straight && this.buried(box) ? undefined : this.paperOf(page));
        strips.push(strip);
        yield* this.layers(strip);
      }
      this.flush();
      const old = page.layer!;
      const same = view.width === old.stride && view.height === old.height;
      const layer = same ? old : this.layer(this.kindsOf(page), { x: 0, y: 0, width: view.width, height: view.height }, this.paperOf(page));
      const shift = (a: number, b: number) => this.copy(a, old.stride, from, b, layer.stride, to);
      old.leaves.forEach((leaf, i) => {
        shift(leaf.color, layer.leaves[i]!.color);
        if (layer.leaves[i]!.bare) layer.leaves[i]!.bare = leaf.bare!;
      });
      if (page.seen && same) {
        shift(page.seen.at, page.seen.at);
        // What had not been shown yet moves too, and what comes in is new.
        page.seen.stale = [...page.seen.stale.map((box) => ({ ...box, x: box.x + to.x - from.x, y: box.y + to.y - from.y })), ...missing];
      } else if (page.seen) {
        this.heap.give(page.seen.at);
        delete page.seen;
      }
      for (const [n, box] of missing.entries())
        strips[n]!.leaves.forEach((leaf, i) => {
          const own = layer.leaves[i]!;
          if (leaf.bare && own.bare) return;
          own.bare = false;
          this.copy(leaf.color, strips[n]!.stride, box, own.color, layer.stride, box);
        });
      if (!same) this.heap.give(old.at);
      page.layer = layer;
    } finally {
      strips.forEach(({ at }) => this.heap.give(at));
    }
  }
  /** Copies a box of pixels, also onto itself. */
  private copy(from: number, stride: number, a: PixelBox, to: number, wide: number, b: PixelBox): void {
    const { u8 } = this.heap;
    const down = b.y > a.y;
    for (let i = 0; i < a.height; i++) {
      const row = down ? a.height - 1 - i : i;
      const at = from + ((a.y + row) * stride + a.x) * 4;
      u8.copyWithin(to + ((b.y + row) * wide + b.x) * 4, at, at + a.width * 4);
    }
  }

  private *layers(on: Layer): Generator<void, void> {
    if (this.tellsPaper && !this.job.options.outline && on.leaves[0]!.kind !== 'screen') return yield* this.papered(on, (surface) => this.allOf(surface));
    yield* this.allOf(on);
  }
  /** Draws on white paper, and knows until then how far each pixel is covered: art may blend with other art, but not with the paper. */
  private *papered(on: Layer, draw: (on: Surface) => Generator<void, void>): Generator<void, void> {
    const size = on.stride * on.height * 4;
    const veils = this.heap.take(size * on.leaves.length);
    this.flood(0, veils, size * on.leaves.length);
    const first = (on.y * on.stride + on.x) * 4;
    const leaves = on.leaves.map(({ kind, color }, i) => ({ kind, color, veil: veils + i * size - first, papered: true }));
    try {
      yield* draw({ ...on, leaves });
      this.flush();
      for (const leaf of on.leaves) leaf.bare = false;
    } finally {
      this.heap.give(veils);
    }
  }
  private *allOf(surface: Surface): Generator<void, void> {
    const { hidden, outline } = this.job.options;
    for (const [i, layer] of this.scene.layers.entries()) {
      if (hidden.has(i)) continue;
      yield* outline ? this.outlines(layer.nodes, surface) : this.nodes(layer.nodes, surface);
    }
  }

  // ---- where things are ----

  /** Maps the art being drawn onto the pixels of the picture. */
  private toPixels(): Matrix {
    const { view, placed } = this.job;
    const page: Matrix = [view.scale, 0, 0, -view.scale, -view.x * view.scale, view.top * view.scale];
    return placed ? multiply(placed, page) : page;
  }
  /** Pixels to a point of the art being drawn. */
  private get zoom(): number {
    const { view, placed } = this.job;
    return placed ? view.scale * Math.sqrt(Math.abs(placed[0] * placed[3] - placed[1] * placed[2])) : view.scale;
  }
  /** The pixels an object can touch, or nothing when it is off screen or invisibly small. */
  private box(b: Bounds, s: PixelBox): PixelBox | undefined {
    const { scale, x, top } = this.job.view;
    if (this.job.placed) b = boundsThrough(this.job.placed, b);
    const [l, r] = [(b[0] - x) * scale, (b[2] - x) * scale];
    const [t, d] = [(top - b[3]) * scale, (top - b[1]) * scale];
    if (!(r >= l && d >= t) || (r - l < TINY && d - t < TINY)) return undefined;
    return within(s, Math.floor(l) - 1, Math.floor(t) - 1, Math.ceil(r) + 1, Math.ceil(d) + 1);
  }
  /** Draws shared art where `matrix` puts it. */
  private *placedBy(matrix: Matrix | undefined, draw: () => Generator<void, void>): Generator<void, void> {
    if (!matrix) return yield* draw();
    const job = this.job;
    const before = job.placed;
    job.placed = before ? multiply(matrix, before) : matrix;
    try {
      yield* draw();
    } finally {
      job.placed = before;
    }
  }

  // ---- the kernel ----

  /** From here on the kernel paints on a page, in a box of the surface. */
  private onto({ stride, rows }: Surface, page: number, { x, y, width, height }: PixelBox): void {
    this.heap.calls.onto(page, stride, rows, x, y, x + width, y + height);
  }
  /** Memory that grows with what is asked of it, and does not keep what is in it. */
  private grown(room: { at: number; bytes: number }, bytes: number): number {
    if (bytes > room.bytes) {
      if (room.at) this.heap.give(room.at);
      Object.assign(room, { at: this.heap.take(bytes), bytes });
      this.heap.u8.fill(0, room.at, room.at + bytes);
    }
    return room.at;
  }
  private cellsFor = ({ width, height }: PixelBox) => (width + 2) * height * 4;

  /** Has the kernel paint all orders that wait. Everything else that touches a page calls this first. */
  private flush(): void {
    const { on, waiting, heap } = this;
    if (!on) return;
    this.on = undefined;
    const room = this.grown(this.cells, this.need);
    heap.calls.through(...(this.onPlaced ? multiply(this.onPlaced, this.toPage()) : this.toPage()));
    on.leaves.forEach(({ color, veil }, i) => {
      if (!waiting[i]) return;
      this.onto(on, color, on);
      heap.calls.shapes(this.orders[i]!, waiting[i], room, veil && veil - color, 0, 0);
      waiting[i] = 0;
    });
    this.need = this.styled = 0;
    this.styleAt.clear();
  }
  private toPage(): Matrix {
    const { scale, x, top } = this.job.view;
    return [scale, 0, 0, -scale, -x * scale, top * scale];
  }

  /** Writes down a shape for a page: one order for each stretch of its outlines. */
  private order(at: number, outlines: readonly Outline[], evenOdd: boolean, style: number, box: PixelBox, ink: number, alpha: number, mine: number): number {
    const { i32, u32 } = this.heap;
    let to = at >> 2;
    for (let i = 0; i < outlines.length; i++) {
      const { from, to: end, coords } = outlines[i]!;
      i32[to] = from;
      i32[to + 1] = end;
      i32[to + 2] = coords;
      i32[to + 3] = (evenOdd ? EVEN_ODD : 0) | (i < outlines.length - 1 ? MORE : 0);
      u32[to + 4] = ink;
      i32[to + 5] = alpha;
      u32[to + 6] = mine;
      i32[to + 7] = style;
      i32[to + 8] = box.x;
      i32[to + 9] = box.y;
      i32[to + 10] = box.x + box.width;
      i32[to + 11] = box.y + box.height;
      to += ORDER;
    }
    return outlines.length;
  }
  /** The place of a line's style, or -1 where there is no room left for it. A line of no width still prints as a dot of the device. */
  private style(stroke: Stroke): number {
    const known = this.styleAt.get(stroke);
    if (known !== undefined) return known;
    const { heap } = this;
    // Too many dashes to tell apart come to a line that is not dashed.
    const dash = stroke.dash.length <= 64 && stroke.dash.reduce((sum, d) => sum + d, 0) * this.zoom > TINY ? stroke.dash : [];
    const dashes = dash.length % 2 ? [...dash, ...dash] : dash;
    const bytes = 40 + dashes.length * 8;
    if (this.styled + bytes > STYLES) return -1;
    const at = this.styles + this.styled;
    this.styled += bytes;
    const round = dashes.reduce((sum, d) => sum + d, 0);
    const offset = round ? ((stroke.dashOffset % round) + round) % round : 0;
    heap.f64.set([Math.max(stroke.width, 0.75 / this.zoom), Math.max(1, stroke.miter), offset], at >> 3);
    heap.i32.set([stroke.cap, stroke.join, dashes.length], (at + 24) >> 2);
    heap.f64.set(dashes, (at + 40) >> 3);
    this.styleAt.set(stroke, at);
    return at;
  }

  // ---- shapes ----

  /** What an object may change of a page: a byte of ones for each ink, none at all where it leaves the page alone. */
  private mine(paint: Paint, kind: PageKind, overprints: boolean, blend: Blend): number {
    if (!overprints || !this.job.options.overprint || blend !== 'source-over' || this.job.shaping || kind === 'rgb' || kind === 'screen') return EVERY;
    return inksOf(paint, kind);
  }
  /** A blend mode as a page takes it. In a document of screen colours an overprinting object darkens. */
  private modeOn(kind: PageKind, blend: Blend, overprints: boolean): number {
    if (kind === 'rgb' && overprints && this.job.options.overprint && blend === 'source-over' && !this.job.shaping) blend = 'darken';
    const mode = BLENDS.indexOf(blend);
    // A named ink takes part only in the modes that work on one ink at a time and leave paper as it is. In any other it is laid plainly, as PDF rules.
    return typeof kind === 'number' && mode >= BLENDS.indexOf('difference') ? 0 : mode;
  }
  /** The paint as the pages being drawn can hold it. */
  private shown(paint: Paint): Paint {
    if (this.job.shaping) return WHITE;
    if (!this.job.mixing || !usesSpots(paint)) return paint;
    let mix = this.mixes.get(paint);
    if (!mix) this.mixes.set(paint, (mix = mixedPaint(paint, this.scene.spots)));
    return mix;
  }
  /** Tells that a page of named inks has to be painted, unless it is paper and is to be painted white. */
  private touches(leaf: Leaf, ink: number): boolean {
    if (!leaf.bare) return true;
    if (ink === PAPER) return false;
    leaf.bare = false;
    return true;
  }

  private shape(node: PathNode, s: Surface, opacity: number, blend: Blend, box: PixelBox): void {
    const { stroke } = node;
    if (node.fill) this.lay(s, node.outlines, node.evenOdd, undefined, node.fill, node.fillOverprint, opacity, blend, box);
    if (stroke) this.lay(s, node.outlines, false, stroke, stroke.paint, stroke.overprint, opacity, blend, box);
  }
  private lay(
    s: Surface,
    outlines: readonly Outline[],
    evenOdd: boolean,
    stroke: Stroke | undefined,
    given: Paint,
    overprints: boolean,
    opacity: number,
    blend: Blend,
    box: PixelBox,
  ): void {
    const paint = this.shown(given);
    const plain = paint.kind === 'solid' && blend === 'source-over' && !(this.rgb && overprints && this.job.options.overprint);
    if (!plain || outlines.length > ORDERS) {
      const mask = this.maskOf(s, box, (at) => this.outlined(outlines, evenOdd, stroke, box, at));
      this.coat(s, box, mask, paint, overprints, opacity, blend);
      this.heap.give(mask);
      return;
    }
    if (this.on !== s || this.onPlaced !== this.job.placed || this.waiting.some((n) => n + outlines.length > ORDERS)) this.flush();
    let style = stroke ? this.style(stroke) : 0;
    if (style < 0) {
      this.flush();
      style = this.style(stroke!);
    }
    this.on = s;
    this.onPlaced = this.job.placed;
    this.need = Math.max(this.need, this.cellsFor(box));
    const alpha = Math.round(opacity * FULL);
    s.leaves.forEach((leaf, i) => {
      const mine = this.mine(paint, leaf.kind, overprints, blend);
      if (!mine) return;
      const ink = this.job.shaping ? PAPER : this.inks.light(paint, leaf.kind);
      if (!this.touches(leaf, ink)) return;
      this.waiting[i]! += this.order(this.orders[i]! + this.waiting[i]! * ORDER * 4, outlines, evenOdd, style, box, ink, alpha, mine);
    });
  }

  /** A mask over a box, a byte a pixel, that `draw` fills. It stays until it is given back. */
  private maskOf(s: Surface, box: PixelBox, draw: (at: number) => void): number {
    this.flush();
    const at = this.heap.take(box.width * box.height);
    this.heap.u8.fill(0, at, at + box.width * box.height);
    this.heap.calls.onto(0, s.stride, 0, box.x, box.y, box.x + box.width, box.y + box.height);
    draw(at);
    return at;
  }
  /** Where the pixel (0, 0) of a mask over a box would be. */
  private zero = (mask: number, { x, y, width }: PixelBox) => mask - y * width - x;

  /** Fills a mask with outlines, `gain` of 255 where they cover all. */
  private outlined(
    outlines: readonly Outline[],
    evenOdd: boolean,
    stroke: Stroke | undefined,
    box: PixelBox,
    mask: number,
    gain = 255,
    matrix = this.toPixels(),
  ): void {
    const { heap } = this;
    const room = this.grown(this.cells, this.cellsFor(box));
    const orders = heap.take(outlines.length * ORDER * 4);
    const count = this.order(orders, outlines, evenOdd, stroke ? this.style(stroke) : 0, box, 0, gain, 0);
    heap.calls.through(...matrix);
    heap.calls.shapes(orders, count, room, 0, this.zero(mask, box), box.width);
    heap.give(orders);
    this.styled = 0;
    this.styleAt.clear();
  }

  /** Lays a paint over every page through a mask. */
  private coat(s: Surface, box: PixelBox, mask: number, paint: Paint, overprints: boolean, opacity: number, blend: Blend): void {
    const { heap } = this;
    const back = paint.kind === 'solid' ? UNIT : invert(multiply(paint.matrix, this.toPixels()));
    if (!back) return;
    for (const leaf of s.leaves) {
      const mine = this.mine(paint, leaf.kind, overprints, blend);
      if (!mine) continue;
      if (paint.kind === 'solid') {
        const ink = this.job.shaping ? PAPER : this.inks.light(paint, leaf.kind);
        if (this.touches(leaf, ink)) this.fill(leaf, s, box, SOLID, back, ink, 0, mask, opacity, mine, this.modeOn(leaf.kind, blend, overprints));
        continue;
      }
      const { colors, veil, raw } = this.inks.ramp(paint, leaf.kind);
      if (leaf.bare && !paint.stops.some((stop) => stop.spots?.length)) continue;
      leaf.bare = false;
      const { ramp } = this;
      heap.u32.set(colors, ramp >> 2);
      const focus = paint.kind === 'radial' ? paint.focus : undefined;
      const clear = veil || opensOut(paint);
      if (veil) heap.u32.set(veil, (ramp >> 2) + RAMP);
      else if (clear) heap.u32.fill(EVERY, (ramp >> 2) + RAMP, (ramp >> 2) + RAMP * 2);
      if (raw) {
        heap.calls.onto(ramp, RAMP, 0, 0, 0, RAMP, 1);
        this.colored();
        heap.calls.show(ramp, 0, 0, RAMP, 1, EVERY);
      }
      const mode = this.modeOn(leaf.kind, blend, overprints);
      this.fill(leaf, s, box, focus ? RADIAL : LINEAR, back, ramp, clear ? ramp + RAMP * 4 : 0, mask, opacity, mine, mode, focus);
    }
  }
  /** Calls the kernel's `fill`. `back` maps the pixels into the space of what is laid down. */
  private fill(
    leaf: Leaf,
    s: Surface,
    box: PixelBox,
    source: number,
    back: Matrix,
    colors: number,
    veil: number,
    mask: number,
    opacity: number,
    mine: number,
    mode: number,
    focus: readonly [number, number] = [0, 0],
    [width, height, repeats] = [0, 0, 0],
  ): void {
    this.flush();
    const { heap, spec } = this;
    const work = this.grown(this.work, (box.width + 8) * 40);
    heap.f64.set(back, spec >> 3);
    heap.f64.set(focus, (spec + 48) >> 3);
    heap.i32.set([colors, veil, width, height, repeats], (spec + 64) >> 2);
    this.onto(s, leaf.color, s);
    const [x1, y1] = [box.x + box.width, box.y + box.height];
    // Over screen colours the last byte is no ink.
    if (leaf.kind === 'rgb' && mode) mine &= 0xffffff;
    heap.calls.fill(
      source,
      spec,
      box.x,
      box.y,
      x1,
      y1,
      mask && this.zero(mask, box),
      box.width,
      Math.round(opacity * FULL),
      mine,
      mode,
      leaf.veil,
      !!leaf.papered,
      work,
    );
  }

  // ---- objects and groups ----

  private *nodes(nodes: readonly Node[], s: Surface): Generator<void, void> {
    const { job } = this;
    for (const node of nodes) {
      const box = this.box(node.bounds, s);
      if (!box || node.opacity <= 0) continue;
      if (this.worked(node.type === 'path' ? 1 : 1 + (box.width * box.height) / BLOCK)) yield;
      const opacity = job.shaping ? 1 : node.opacity;
      const blend = job.shaping ? 'source-over' : node.blend;
      const plain = opacity >= 1 && blend === 'source-over';
      if (node.mask) yield* this.apart(node, s, box, opacity, blend);
      else if (node.type === 'image') this.image(node, s, opacity, blend, box);
      else if (node.type === 'mesh') this.mesh(node, s, opacity, blend, box);
      else if (node.type === 'path' && (plain || !(node.fill && node.stroke))) this.shape(node, s, opacity, blend, box);
      else if (plain && !(node.type === 'group' && node.isolated && mixesWithin(node.children))) yield* this.content(node, s, box);
      else yield* this.apart(node, s, box, opacity, blend);
    }
  }

  /** What an object holds, as if it were neither see-through nor blended. */
  private *content(node: Node, s: Surface, box: PixelBox): Generator<void, void> {
    if (node.type === 'group') yield* this.placedBy(node.matrix, () => this.clipped(node, s));
    else if (node.type === 'tiles') yield* this.tiles(node, s, box);
    else if (node.type === 'text') this.text(node, s, box);
    else if (node.type === 'image') this.image(node, s, 1, 'source-over', box);
    else if (node.type === 'mesh') this.mesh(node, s, 1, 'source-over', box);
    else this.shape(node, s, 1, 'source-over', box);
  }

  /** Draws an object that is see-through, masked or blended as one piece. */
  private *apart(node: Node, s: Surface, box: PixelBox, opacity: number, blend: Blend): Generator<void, void> {
    if (!node.mask) {
      const one = only(node);
      if (one) {
        if (one.node.type === 'image') this.image(one.node, s, one.opacity, blend, box);
        else this.shape(one.node, s, one.opacity, blend, box);
        return;
      }
      if (blend === 'source-over' && node.type === 'group' && this.scattered(node, s)) {
        // None of its objects touches another, so each can be as see-through as the group.
        for (const child of node.children as PathNode[]) {
          const place = this.box(child.bounds, s);
          if (place) this.shape(child, s, child.opacity * opacity, 'source-over', place);
        }
        return;
      }
    }
    const { mask } = node;
    if (mask?.clipping && !mask.inverted) {
      const art = mask.nodes.reduce<Bounds>(
        (b, { bounds: n }) => [Math.min(b[0], n[0]), Math.min(b[1], n[1]), Math.max(b[2], n[2]), Math.max(b[3], n[3])],
        [Infinity, Infinity, -Infinity, -Infinity],
      );
      const smaller = this.box(intersect(node.bounds, art), s);
      if (!smaller) return;
      box = smaller;
    }
    const cover = mask ? yield* this.light(mask, box) : 0;
    try {
      if (blend === 'source-over' && !(node.type === 'group' && node.isolated && mixesWithin(node.children)))
        yield* this.faded(s, box, cover, opacity, true, (on) => this.content(node, on, box));
      else yield* this.blended(node, s, box, cover, opacity, blend);
    } finally {
      if (cover) this.heap.give(cover);
    }
  }

  /** Whether a group holds nothing but plain shapes of one colour that do not touch each other. */
  private scattered(group: GroupNode, s: Surface): boolean {
    if (group.clip || group.matrix || (group.knockout ?? this.job.knockout)) return false;
    const boxes: number[] = [];
    for (const node of group.children) {
      if (node.type !== 'path' || node.mask || node.blend !== 'source-over' || (node.fill && node.stroke)) return false;
      const box = this.box(node.bounds, s);
      // The margin of a pixel that the box has around it is taken off again.
      if (box) boxes.push(box.x + (box.x > s.x ? 1 : 0), box.y + (box.y > s.y ? 1 : 0), box.x + box.width, box.y + box.height);
    }
    const { heap } = this;
    const { view } = this.job;
    this.flush();
    for (let i = 0; i < boxes.length; i += 4) {
      if (boxes[i + 2]! < s.x + s.width) boxes[i + 2]!--;
      if (boxes[i + 3]! < s.y + s.height) boxes[i + 3]!--;
    }
    const words = Math.ceil(view.width / 64);
    const bits = heap.take(words * 8 * view.height);
    const at = heap.take(boxes.length * 4);
    heap.u8.fill(0, bits, bits + words * 8 * view.height);
    heap.i32.set(boxes, at >> 2);
    const apart = heap.calls.apart(at, boxes.length / 4, bits, words);
    heap.give(at);
    heap.give(bits);
    return !!apart;
  }

  /** Paints over what is there, and then lets that through again: by a mask, and by how see-through all of it is. `hides`: until then the page cannot be shown. */
  private *faded(
    s: Surface,
    box: PixelBox,
    mask: number,
    opacity: number,
    hides: boolean,
    draw: (on: Surface) => Generator<void, void>,
  ): Generator<void, void> {
    this.flush();
    const { heap, job } = this;
    const { x, y, width, height } = box;
    const [x1, y1] = [x + width, y + height];
    const cover = mask && this.zero(mask, box);
    const planes = s.leaves.flatMap(({ color, veil }) => (veil ? [color, veil] : [color]));
    const size = width * height * 4;
    const kept = heap.take(size * planes.length);
    let on: Surface = { ...s, ...box };
    let rows = 0;
    if (mask) {
      rows = heap.take(height * 8);
      this.onto(s, 0, s);
      heap.calls.rowsOf(cover, width, x, y, x1, y1, rows - y * 8);
      on = { ...on, rows: rows - y * 8 };
    }
    const from = (i: number) => kept + i * size - (y * width + x) * 4;
    planes.forEach((plane, i) => {
      this.onto(on, plane, on);
      heap.calls.keep(from(i), width, x, y, x1, y1, opacity < 1 ? 0 : cover, width);
    });
    if (hides) job.hiding++;
    try {
      yield* draw(on);
      this.flush();
      planes.forEach((plane, i) => {
        this.onto(on, plane, on);
        heap.calls.fade(from(i), width, x, y, x1, y1, cover, width, Math.round(opacity * FULL));
      });
    } finally {
      if (hides) job.hiding--;
      heap.give(kept);
      if (rows) heap.give(rows);
    }
  }

  /** Draws an object on clear pages first, then blends them in. */
  private *blended(node: Node, s: Surface, box: PixelBox, mask: number, opacity: number, blend: Blend): Generator<void, void> {
    this.flush();
    const own = this.layer(
      s.leaves.map((leaf) => leaf.kind),
      box,
      0,
      true,
    );
    try {
      yield* this.content(node, own, box);
      this.flush();
      s.leaves.forEach((leaf, i) => {
        const { color, veil } = own.leaves[i]!;
        leaf.bare = false;
        this.fill(leaf, s, box, LAYER, UNIT, color, veil, mask, opacity, EVERY, this.modeOn(leaf.kind, blend, false), undefined, [own.stride, 0, 0]);
      });
    } finally {
      this.heap.give(own.at);
    }
  }

  /** Draws mask art over a box and works out how far it opens each pixel. */
  private *light(mask: Mask, box: PixelBox): Generator<void, number> {
    this.flush();
    const { heap, job } = this;
    const art = this.layer([this.rgb ? 'rgb' : 'ink'], box, mask.clipping ? CLOSED : PAPER);
    const { knockout, shaping } = job;
    job.mixing++;
    job.shaping = 0;
    job.knockout = false;
    try {
      if (!mask.clipping && tellsPaper(mask.nodes)) yield* this.papered(art, (on) => this.nodes(mask.nodes, on));
      else yield* this.nodes(mask.nodes, art);
      this.flush();
      return this.opened(art, box, mask.inverted);
    } finally {
      job.mixing--;
      Object.assign(job, { knockout, shaping });
      heap.give(art.at);
    }
  }
  private opened(art: Surface, box: PixelBox, inverted: boolean): number {
    const at = this.heap.take(box.width * box.height);
    this.onto(art, art.leaves[0]!.color, box);
    this.heap.calls.openMask(this.zero(at, box), box.width, box.x, box.y, box.x + box.width, box.y + box.height, inverted);
    return at;
  }

  private *clipped(node: GroupNode, s: Surface): Generator<void, void> {
    const { clip } = node;
    if (!clip) return yield* this.children(node, s);
    const box = this.box(node.matrix ? clip.bounds : intersect(clip.bounds, node.bounds), s);
    if (!box) return;
    if (this.squared(clip)) {
      // Its edges run along the pixels: those whose middle is inside are painted.
      const [l, b, r, t] = boundsThrough(this.toPixels(), clip.bounds);
      const inside = within(s, Math.round(l), Math.round(b), Math.round(r), Math.round(t));
      if (inside) yield* this.children(node, { ...s, ...inside });
      return;
    }
    // A pixel that is half inside counts as wholly inside. So where two clips meet along a line, one of them
    // always fills the pixel, and what lies behind both cannot shine through.
    const mask = this.maskOf(s, box, (at) => this.outlined(clip.outlines, clip.evenOdd, undefined, box, at, TWICE));
    try {
      yield* this.faded(s, box, mask, 1, false, (on) => this.children(node, on));
    } finally {
      this.heap.give(mask);
    }
  }
  /** True for a clip that is one rectangle along the rows and columns of pixels. */
  private squared(clip: Clip): boolean {
    const { placed } = this.job;
    if (placed && !upright(placed)) return false;
    let squared = this.squares.get(clip);
    if (squared === undefined) {
      const [one, more] = clip.outlines;
      squared = !!one && !more && one.to - one.from <= 6 && this.scene.geometry.squared(clip.outlines);
      this.squares.set(clip, squared);
    }
    return squared;
  }

  private *children(group: GroupNode, s: Surface): Generator<void, void> {
    const { job } = this;
    const before = job.knockout;
    job.knockout = group.knockout ?? before;
    try {
      if (job.knockout && !job.shaping) yield* this.knockedOut(group, s);
      else yield* this.nodes(group.children, s);
    } finally {
      job.knockout = before;
    }
  }

  /**
   * A knockout group. Each of its objects is blended with what lay under the whole group, not with the objects of the
   * group beneath it: where it lies it takes their place, however see-through it is. So the object is painted on
   * a copy of what was there, and takes its place on the page by its shape. One that hides all that is under it does so painted plainly too.
   */
  private *knockedOut(group: GroupNode, s: Surface): Generator<void, void> {
    const all = this.box(group.bounds, s);
    if (!all) return;
    const places = knocking(group.children, (node) => this.box(node.bounds, s));
    if (!places.size) return yield* this.nodes(group.children, s);
    this.flush();
    const under = this.copyOf(s, all);
    try {
      for (const node of group.children) {
        const box = places.get(node);
        if (!box) {
          yield* this.nodes([node], s);
          continue;
        }
        this.flush();
        const over = this.copyOf(under, box);
        const shape = this.layer([this.rgb ? 'rgb' : 'ink'], box, CLOSED);
        let mask = 0;
        try {
          yield* this.nodes([node], over);
          this.job.shaping++;
          try {
            yield* this.nodes([node], shape);
            this.flush();
          } finally {
            this.job.shaping--;
          }
          mask = this.opened(shape, box, false);
          s.leaves.forEach((leaf, i) => {
            const [painted, before] = [over.leaves[i]!, under.leaves[i]!];
            leaf.bare = false;
            for (const plane of leaf.veil ? (['color', 'veil'] as const) : (['color'] as const)) {
              this.onto(s, leaf[plane], s);
              const { x, y, width, height } = box;
              this.heap.calls.knock(painted[plane], over.stride, before[plane], under.stride, x, y, x + width, y + height, this.zero(mask, box), width);
            }
          });
        } finally {
          for (const at of [over.at, shape.at, mask]) if (at) this.heap.give(at);
        }
      }
    } finally {
      this.heap.give(under.at);
    }
  }
  /** A copy of a box of a surface. */
  private copyOf(s: Surface, box: PixelBox): Layer {
    const veiled = s.leaves[0]!.veil !== 0;
    const copy = this.layer(
      s.leaves.map((leaf) => leaf.kind),
      box,
      veiled ? 0 : PAPER,
      veiled,
    );
    if (s.leaves[0]!.papered) for (const leaf of copy.leaves) leaf.papered = true;
    s.leaves.forEach((leaf, i) => {
      const to = copy.leaves[i]!;
      if (leaf.bare) return;
      to.bare = false;
      this.copy(leaf.color, s.stride, box, to.color, copy.stride, box);
      if (veiled) this.copy(leaf.veil, s.stride, box, to.veil, copy.stride, box);
    });
    return copy;
  }

  // ---- text ----

  private text(node: TextNode, s: Surface, box: PixelBox): void {
    for (const run of node.runs) {
      const shapes = this.traced.get(run);
      if (shapes) for (const shape of shapes) this.shape(shape, s, 1, 'source-over', this.box(shape.bounds, s) ?? box);
      else this.typed(run, s, box);
    }
  }
  /** Text set by the browser. A letter may reach past the box that is kept for its line, by two letters' height at most. */
  private typed(run: TextRun, s: Surface, box: PixelBox): void {
    const reach = Math.ceil(2 * run.size * Math.hypot(run.matrix[0], run.matrix[1], run.matrix[2], run.matrix[3]) * this.zoom);
    const wide = within(s, box.x - reach, box.y - reach, box.x + box.width + reach, box.y + box.height + reach);
    if (!wide) return;
    const ctx = (this.canvas ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!);
    Object.assign(ctx.canvas, { width: wide.width, height: wide.height });
    const toBox = multiply(this.toPixels(), [1, 0, 0, 1, -wide.x, -wide.y]);
    const clear = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, wide.width, wide.height);
      ctx.restore();
    };
    ctx.setTransform(...toBox);
    ctx.transform(...run.matrix);
    setRun(ctx, run, this.fonts[run.font], this.fits, (what, draw) => {
      clear();
      draw();
      const { data } = ctx.getImageData(0, 0, wide.width, wide.height);
      const pixels = new Uint32Array(data.buffer);
      let colored = false;
      // Letters are black here. An emoji brings colours of its own, and is laid down as the picture it is.
      const mask = this.maskOf(s, wide, (at) => {
        const { u8 } = this.heap;
        for (const pixel of pixels) {
          if (pixel & 0xffffff) colored = true;
          else u8[at] = pixel >>> 24;
          at++;
        }
      });
      const [paint, overprints] = what === 'fill' ? [run.fill!, run.fillOverprint] : [run.stroke!.paint, run.stroke!.overprint];
      this.coat(s, wide, mask, this.shown(paint), overprints, 1, 'source-over');
      this.heap.give(mask);
      if (colored) this.emoji(pixels, s, wide);
    });
  }

  private emoji(pixels: Uint32Array, s: Surface, box: PixelBox): void {
    const { width, height } = box;
    const samples = new Uint8Array(pixels.map((pixel) => (pixel & 0xffffff ? pixel : 0)).buffer);
    const picture: Kept & Drawable = { width, height, channels: 3, alpha: true, samples };
    const whole = { x: 0, y: 0, width, height };
    for (const leaf of s.leaves) this.pictureOn(leaf, picture, picture, 1, [1, 0, 0, 1, -box.x, -box.y], whole, true, s, box, 0, 1, 'source-over', this.job);
    this.sheets.forget(samples);
  }

  // ---- meshes ----

  /**
   * What works out the grid of a patch and paints it on a page, in a box of a surface. `always`: bits that every pixel
   * has set. `white`: pages on which it is white meanwhile, if it is solid.
   */
  private painterFor(s: Surface, box: PixelBox, { color, veil }: Pick<Leaf, 'color' | 'veil'>, always: number, white: readonly Leaf[]): GridPainter {
    this.grid ||= this.heap.take((WORK + GRID) * 8);
    const { heap, grid } = this;
    const points = grid + WORK * 8;
    this.onto(s, color, box);
    const whites = white.flatMap((leaf) => (leaf.veil ? [leaf.color, leaf.veil] : [leaf.color]));
    heap.u32.set(whites, this.names >> 2);
    return {
      work: new Float64Array(heap.u8.buffer, grid, WORK),
      grid: new Float64Array(heap.u8.buffer, points, GRID),
      fill: (n, sloped, additive) => heap.calls.fillGrid(grid, points, n, sloped, additive),
      paint: (n) => heap.calls.paintGrid(points, n, always, veil, this.names, whites.length),
    };
  }
  private mesh(given: MeshNode, s: Surface, opacity: number, blend: Blend, box: PixelBox): void {
    this.flush();
    const { job } = this;
    let node = given;
    if (job.mixing && given.named) {
      const known = this.mixedMeshes.get(given);
      this.mixedMeshes.set(given, (node = known ?? mixedMesh(given, this.scene.spots)));
    }
    this.worked(node.patches.length / PATCH_SIZE / 8);
    const toPixels = this.toPixels();
    /** The part of the mesh in the inks of a page, or all of it in one colour. */
    const partFor = (kind: PageKind) => (typeof kind === 'number' ? node.named?.find((part) => part.canvas === kind) : node);
    const paint = (kind: PageKind, on: Surface, page: Pick<Leaf, 'color' | 'veil'>, always: number, white: readonly Leaf[] = []) => {
      const part = partFor(kind) ?? node;
      const { opacities } = node;
      const look = { ...(opacities && { opacities }), ...(part.slopes && { slopes: part.slopes }) };
      paintPatches(part.patches, toPixels, box, this.painterFor(on, box, page, always, white), kind === 'rgb', look);
    };
    // A mesh carries all four press inks, zero or not. It leaves named inks alone only where it overprints.
    const leaves = s.leaves.filter((leaf) => {
      if (job.shaping || partFor(leaf.kind)) return true;
      return !leaf.bare && !(node.overprint && job.options.overprint && blend === 'source-over');
    });
    const inked = (leaf: Leaf) => !job.shaping && !!partFor(leaf.kind);
    for (const leaf of leaves) leaf.bare = false;
    // Without inks of its own on a page it is paper in the shape of the mesh, which is the same on every such page.
    const white = leaves.filter((leaf) => !inked(leaf));
    if (opacity >= 1 && blend === 'source-over' && !node.opacities && !job.shaping) {
      for (const leaf of leaves.filter(inked)) paint(leaf.kind, s, leaf, leaf.kind === 'ink' ? 0 : CLOSED, leaf === leaves[0] ? white : []);
      return;
    }
    let shape: Layer | undefined;
    for (const leaf of [...leaves.filter(inked), ...white]) {
      const own = inked(leaf);
      const layer = (!own && shape) || this.layer([leaf.kind], box, 0, true);
      const { color, veil } = layer.leaves[0]!;
      if (layer !== shape) paint(leaf.kind, layer, { color, veil }, own && leaf.kind === 'ink' ? 0 : CLOSED);
      this.fill(leaf, s, box, LAYER, UNIT, own ? color : veil, veil, 0, opacity, EVERY, this.modeOn(leaf.kind, blend, false), undefined, [layer.stride, 0, 0]);
      if (!shape) shape = layer;
      else if (layer !== shape) this.heap.give(layer.at);
    }
    if (shape) this.heap.give(shape.at);
  }

  // ---- pictures ----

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
  takeCoarse(): Map<ImageNode, number> {
    const found = new Map([...this.coarse].filter(([node, by]) => node.shrunk && node.shrunk.by > by));
    this.coarse.clear();
    return found;
  }
  /** Lays the paper of a small design, or turns more of the large picture in sight into screen colours, around what is seen of it. */
  ahead(page: Sheet): boolean {
    if (!this.small || !page.straight || page.blank || !page.layer) return !!this.large && this.sheets.widen(...this.large);
    // It is drawn anew for every view.
    const { at, stride, height } = page.layer;
    this.flood(this.paperOf(page), at, stride * height * 4);
    return (page.blank = true);
  }
  resample(node: ImageNode, by: number, samples: Uint8Array): void {
    delete this.large;
    this.sheets.forget(node.samples);
    node.samples = samples;
    node.shrunk = { by, at: node.shrunk!.at };
    // A tile may have it on it.
    this.stamps.forEach((stamp) => this.heap.give(stamp.layer.at));
    this.stamps.clear();
  }

  private image(node: ImageNode, s: Surface, opacity: number, blend: Blend, box: PixelBox): void {
    this.flush();
    const { job, heap } = this;
    const toPixels = multiply(node.matrix, this.toPixels());
    const back = invert(toPixels);
    if (!back) return;
    const wanted = reductionFor(node, toPixels);
    const least = node.shrunk?.by ?? 1;
    if (wanted < least) this.coarse.set(node, Math.min(wanted, this.coarse.get(node) ?? wanted));
    const by = Math.max(wanted, least);
    const held: Kept = least > 1 ? { ...node, width: Math.ceil(node.width / least), height: Math.ceil(node.height / least) } : node;
    // Along the pixels a picture has no soft edge: it takes those whose middle it covers. So pictures cut in strips show no seam.
    let mask = 0;
    let place: PixelBox | undefined = box;
    const [l, t, r, d] = boundsThrough(toPixels, [0, 0, 1, 1]);
    if (upright(toPixels) && Math.min(r - l, d - t) >= 1) place = within(s, Math.round(l), Math.round(t), Math.round(r), Math.round(d));
    else {
      const { coords } = this.ownOutline;
      mask = this.maskOf(s, box, (at) => {
        const corners = [0, 0, 1, 0, 1, 1, 0, 1].map((_, i, all) => {
          const [x, y] = [all[i & ~1]!, all[i | 1]!];
          return i & 1 ? toPixels[1] * x + toPixels[3] * y + toPixels[5] : toPixels[0] * x + toPixels[2] * y + toPixels[4];
        });
        heap.f32.set(corners, (this.coords >> 2) + coords);
        this.outlined([this.ownOutline], false, undefined, box, at, 255, UNIT);
      });
    }
    if (place) {
      // From pixels to samples, whose rows are counted from the top.
      const [w, h] = [node.width / by, node.height / by];
      const seen = multiply(back, [w, 0, 0, -h, 0, h]);
      const [x0, y0, x1, y1] = boundsThrough(seen, [place.x, place.y, place.x + place.width, place.y + place.height]);
      const [width, height] = this.sheets.size(held, by / least);
      const need = within({ x: 0, y: 0, width, height }, Math.floor(x0) - 1, Math.floor(y0) - 1, Math.ceil(x1) + 1, Math.ceil(y1) + 1);
      // Past 4x, show honest pixels instead of a blur. Line art is never blurred.
      const hard = (this.zoom * (node.bounds[2] - node.bounds[0])) / node.width >= (node.hard ? 1 : 4);
      if (need) for (const leaf of s.leaves) this.pictureOn(leaf, node, held, by / least, seen, need, hard, s, place, mask, opacity, blend, job);
    }
    if (mask) heap.give(mask);
  }
  private pictureOn(
    leaf: Leaf,
    node: Drawable,
    held: Kept,
    by: number,
    seen: Matrix,
    need: PixelBox,
    hard: boolean,
    s: Surface,
    box: PixelBox,
    mask: number,
    opacity: number,
    blend: Blend,
    job: Job,
  ): void {
    const { kind } = leaf;
    const tint = node.tint && (job.mixing ? { color: mixed(node.tint, this.scene.spots) } : node.tint);
    const overprints = !!node.overprint;
    const named = typeof kind === 'number' ? node.named?.[kind] : undefined;
    const inked = typeof kind !== 'number' || named || tint;
    // Only a picture in tints of one colour can leave a press ink alone. Any other leaves alone only the named inks it does not have.
    const over = overprints && job.options.overprint && blend === 'source-over' && !job.shaping && kind !== 'rgb';
    const mine = !over ? EVERY : tint ? this.mine({ kind: 'solid', ...tint }, kind, true, blend) : inked ? EVERY : 0;
    if (!mine) return;
    const ink = kind === 'screen' ? 'ink' : kind;
    const full = tint
      ? this.inks.light(tint.spots?.length && kind === 'screen' ? { color: mixed(tint, this.scene.spots) } : tint, ink)
      : held.channels > 1
        ? 0
        : kind === 'rgb'
          ? CLOSED
          : 0xffffff;
    const paper = job.shaping > 0 || !inked || (typeof kind === 'number' && !named && full === PAPER);
    if (leaf.bare && paper && !job.shaping) return;
    leaf.bare = false;
    const mode = this.modeOn(kind, blend, overprints && !!tint);
    if (paper && !held.alpha) return this.fill(leaf, s, box, SOLID, UNIT, PAPER, 0, mask, opacity, mine, mode);
    const source: Kept = named ? { ...held, samples: named, channels: 3 } : held;
    if (kind === 'screen') this.colored();
    const sheet = this.sheets.get(source, by, kind, full, need);
    if (kind === 'screen') this.large = [source, by, kind, full, need];
    const back = multiply(seen, [1, 0, 0, 1, -sheet.x, -sheet.y]);
    this.fill(leaf, s, box, hard ? HARD : SMOOTH, back, paper ? sheet.veil : sheet.colors, sheet.veil, mask, opacity, mine, mode, undefined, [
      sheet.width,
      sheet.height,
      0,
    ]);
  }

  // ---- patterns ----

  /**
   * A pattern: its tile laid side by side over what is in sight of it. Each tile is drawn as the art it is while
   * that is little work. A fine pattern seen from afar has more tiles than can be drawn, and then one tile becomes a small
   * picture that is repeated.
   */
  private *tiles(node: TilesNode, s: Surface, box: PixelBox): Generator<void, void> {
    const { tile, matrix } = node;
    const toPixels = multiply(matrix, this.toPixels());
    const seen = tilesIn(tile, toPixels, box);
    if (!seen) return;
    const { i0, i1, j0, j1, width, height } = seen;
    if (!seen.each) {
      this.stamped(tile, s, box, toPixels, seen);
      return;
    }
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++) yield* this.placedBy(multiply([1, 0, 0, 1, i * width, j * height], matrix), () => this.nodes([tile.art], s));
  }
  private stamped(tile: Tile, s: Surface, box: PixelBox, toPixels: Matrix, seen: Tiling): void {
    this.flush();
    const [l, , , t] = tile.box;
    const { across: width, down: height } = seen;
    const outer = this.job;
    const kinds = s.leaves.map((leaf) => leaf.kind);
    const key = [width, height, outer.mixing > 0, outer.shaping > 0, outer.options.overprint, ...kinds].join();
    let stamp = this.stamps.get(tile);
    if (stamp?.key !== key) {
      if (stamp) this.heap.give(stamp.layer.at);
      const whole = { x: 0, y: 0, width, height };
      const layer = this.layer(kinds, { ...whole, height: height + 1 }, 0, true, width + 1);
      this.stamps.set(tile, (stamp = { key, layer }));
      // The tile fills the picture: its left edge at pixel 0, its top edge at the top.
      const fill: Matrix = [width / seen.width, 0, 0, height / seen.height, (-l * width) / seen.width, (-t * height) / seen.height];
      const { mixing, shaping, options } = outer;
      this.job = { view: { x: 0, top: 0, scale: 1, width, height }, options, mixing, shaping, hiding: 0, placed: fill };
      try {
        // In one go: it is one tile, drawn once for every size it is seen at.
        for (const _ of this.nodes([tile.art], { ...layer, ...whole }));
        this.flush();
      } finally {
        this.job = outer;
      }
      for (const { color, veil } of layer.leaves) for (const plane of [color, veil]) firstAgain(this.heap, plane, width, height);
    }
    const back = invert(multiply([seen.width / width, 0, 0, -seen.height / height, l, t], toPixels));
    if (!back) return;
    s.leaves.forEach((leaf, i) => {
      const { color, veil } = stamp.layer.leaves[i]!;
      leaf.bare = false;
      this.fill(leaf, s, box, SMOOTH, back, color, veil, 0, 1, EVERY, 0, undefined, [width, height, 1]);
    });
  }

  // ---- outline mode ----

  private *outlines(nodes: readonly Node[], s: Surface): Generator<void, void> {
    for (const node of nodes) {
      const box = this.box(node.bounds, s);
      if (!box) continue;
      if (this.worked(1)) yield;
      if (node.type === 'group')
        yield* this.placedBy(
          node.matrix,
          function* (this: InkPainter) {
            yield* this.outlines(node.children, s);
            if (node.clip) this.hairline(node.clip.outlines, node.clip.bounds, s);
          }.bind(this),
        );
      else if (node.type === 'path') this.hairline(node.outlines, node.bounds, s);
      else {
        const [l, b, r, t] = node.bounds;
        this.flush();
        this.heap.f32.set([l, b, r, b, r, t, l, t], (this.coords >> 2) + this.ownOutline.coords);
        this.hairline([this.ownOutline], node.bounds, s);
        this.flush();
      }
    }
  }
  private hairline(outlines: readonly Outline[], bounds: Bounds, s: Surface): void {
    const box = this.box(bounds, s);
    const paint: Paint = { kind: 'solid', color: this.rgb ? [0, 0, 0, 0] : [0, 0, 0, 1] };
    const line: Stroke = { paint, width: 1 / this.zoom, cap: 0, join: 0, miter: 10, dash: [], dashOffset: 0, overprint: false };
    if (box) this.lay(s, outlines, false, line, paint, false, 1, 'source-over', box);
  }

  // ---- finished pages ----

  show(page: Sheet, { plates, inkLimit = 0 }: Pick<Look, 'plates' | 'inkLimit'>): ImageBitmap {
    const { heap } = this;
    const layer = page.layer!;
    const { width, height, stride } = layer;
    let at = layer.at;
    if (layer.leaves[0]!.kind === 'ink') {
      this.colored();
      const as = [inkLimit, ...plates].join();
      page.seen ??= { at: heap.take(width * height * 4), as: '', stale: [] };
      const { seen } = page;
      const boxes = seen.as === as ? seen.stale : [layer];
      Object.assign(seen, { as, stale: [] });
      at = seen.at;
      const shown = [0, 1, 2, 3].reduce((bits, plate) => (plates[plate] !== false ? bits | (255 << (plate * 8)) : bits), 0);
      const { places, count } = this.named(layer, plates);
      for (const { x, y, width: w, height: h } of boxes) {
        this.heap.calls.onto(layer.at, stride, 0, 0, 0, width, height);
        if (count > 1 || inkLimit) heap.calls.showNamed(places, count, stride, at, x, y, x + w, y + h, shown, (places + count * 4 + 12) & ~15, inkLimit);
        else heap.calls.show(at, x, y, x + w, y + h, shown);
      }
    }
    return pictureOf(new Uint8ClampedArray(heap.u8.buffer, at, width * height * 4), width, height);
  }
  /** The places of the pages that hold any ink, the first always, and behind them what the named inks look like. A hidden one keeps its place in the total but adds no colour. */
  private named({ leaves }: Layer, plates: readonly boolean[]): { places: number; count: number } {
    const { heap, names } = this;
    const used = leaves.filter((leaf) => !leaf.bare);
    heap.i32.set(
      used.map((leaf) => leaf.color),
      names >> 2,
    );
    const looks = used.slice(1).flatMap(({ kind }) =>
      [0, 1, 2].flatMap((n) => {
        const ink = (kind as number) * 3 + n;
        const spot = this.scene.spots[ink];
        return spot && plates[4 + ink] !== false ? spot.looksLike : [0, 0, 0, 0];
      }),
    );
    heap.f32.set(looks, ((names + used.length * 4 + 12) & ~15) >> 2);
    return { places: names, count: used.length };
  }

  inkAt(page: Sheet, x: number, y: number): number[] {
    const { u8 } = this.heap;
    const { leaves, stride } = page.layer!;
    return leaves.flatMap(({ kind, color }) => {
      const at = color + (y * stride + x) * 4;
      return Array.from({ length: kind === 'ink' ? 4 : 3 }, (_, ink) => 1 - u8[at + ink]! / 255);
    });
  }

  measure(page: Sheet): Measured {
    const { heap } = this;
    const layer = page.layer!;
    const { width, height } = layer;
    const { places, count } = this.named(layer, []);
    const size = totalsFor(count - 1);
    const totals = heap.take(size * 4);
    const box = heap.take(16);
    heap.u32.fill(0, totals >> 2, (totals >> 2) + size);
    heap.calls.countInk(places, count, width, height, totals, box);
    const [x0, x1, y0, y1] = heap.i32.subarray(box >> 2, (box >> 2) + 4) as unknown as [number, number, number, number];
    const art = boxOf(x0, x1, y0, y1, width, height);
    const coverage = this.rgb ? undefined : coverageOf(heap.u32.slice(totals >> 2, (totals >> 2) + size));
    heap.give(totals);
    heap.give(box);
    return { ...(coverage && { coverage }), ...(art && { art }) };
  }
}

/** Copies the first column and row of a page that repeats into those behind the last ones. */
function firstAgain({ u32 }: Heap, at: number, width: number, height: number): void {
  const [stride, from] = [width + 1, at >> 2];
  for (let y = 0, row = from; y < height; y++, row += stride) u32[row + width] = u32[row]!;
  u32.copyWithin(from + height * stride, from, from + stride);
}
/** The part of a box between two places across and two down, if there is any. */
function within(s: PixelBox, l: number, t: number, r: number, d: number): PixelBox | undefined {
  const [x, y] = [Math.max(s.x, l), Math.max(s.y, t)];
  const [right, bottom] = [Math.min(s.x + s.width, r), Math.min(s.y + s.height, d)];
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
