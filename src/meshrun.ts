/**
 * Meshes painted together. A canvas takes far longer to be called than to fill the few pixels of a small
 * mesh, and one sheet can hold ten thousand of them. So art that is nothing but meshes is painted, cut to
 * its clips and laid over one another in memory, and comes on the canvases in one piece.
 */
import { bandsOf, cutOf } from './cut.js';
import { painter } from './plainloops.js';
import { paintPatches } from './mesh.js';
import { blendOn, isBare, type Laid, type PlateKind, type Surface, type SurfacePool } from './plates.js';
import { around, meets, type PixelBox } from './reuse.js';
import type { Bounds, GroupNode, Matrix, MeshNode, NamedPatches, Node, Scene } from './scene.js';
import { mixedMesh } from './spots.js';

/** Art of more meshes than this is not painted in one step, so that newer wishes are heard in time. */
const MOST = 64;
/** Meshes are gathered on an area this wide and high. Larger ones are laid down one by one, and take their time anyway. */
const SIDE = 1024;
/** So many bare pixels between two meshes are handled as quickly as another call. */
const APART = 1 << 15;

/** A block of pixels, one RGBA plate for cyan, magenta and yellow and one for black. */
export interface MeshPixels {
  cmy: Uint8ClampedArray;
  k: Uint8ClampedArray;
  width: number;
  height: number;
  /** For each row the first pixel that may be painted and the one after the last, where not all may. */
  rows?: Int32Array;
}
/** Memory for such blocks. It grows as they need it, and keeps what is there. */
class Room {
  private bytes = new Uint8ClampedArray(0);

  /** Where the memory behind a block begins. */
  readonly end = (at: number, width: number, height: number): number => at + width * height * 8;
  pixels(at: number, width: number, height: number, rows?: Int32Array): MeshPixels {
    const middle = at + width * height * 4;
    const end = this.end(at, width, height);
    if (end > this.bytes.length) {
      const larger = new Uint8ClampedArray(Math.max(end, this.bytes.length * 2));
      larger.set(this.bytes);
      this.bytes = larger;
    }
    return { cmy: this.bytes.subarray(at, middle), k: this.bytes.subarray(middle, end), width, height, ...(rows && { rows }) };
  }
}

/** What painting asks of the renderer, about the picture that is being drawn. */
export interface Placing {
  box(bounds: Bounds, on: PixelBox): PixelBox | undefined;
  /** Maps the art being drawn onto the pixels, counted from the one at (x, y). */
  toPixels(x: number, y: number): Matrix;
  /** Runs something for art that a matrix puts in its place. */
  within(matrix: Matrix, draw: () => void): void;
  squared(clip: NonNullable<GroupNode['clip']>): boolean;
  /** An overprinting mesh leaves this plate alone. */
  skips(mesh: MeshNode, kind: PlateKind, blend: GlobalCompositeOperation): boolean;
  mixing(): boolean;
}

/** Pixels in memory for a box of the picture. */
interface Held extends PixelBox {
  at: number;
  /** For each row the first pixel in use and the one after the last. In a clip no other may be painted. */
  rows: Int32Array;
  clip: boolean;
  /** Nothing has been painted here yet. */
  fresh: boolean;
}
/** Meshes that wait to be laid down, for as long as nothing else is painted where they lie. */
interface Run {
  on: Surface;
  job: object;
  held: Held;
  box: PixelBox;
}
type Inks = Pick<NamedPatches, 'patches' | 'slopes'>;

const words = (bytes: Uint8ClampedArray) => new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const isPlain = (node: Node) => node.opacity >= 1 && node.blend === 'source-over' && !node.mask;
const size = (box: PixelBox) => box.width * box.height;

export class Meshes {
  private known = new WeakMap<Node, number>();
  private readonly mixes = new WeakMap<MeshNode, Inks>();
  private readonly memory = new Room();
  private run?: Run;

  constructor(
    private readonly scene: Scene,
    private readonly placing: Placing,
    private readonly pool: SurfacePool,
    private readonly laid: WeakMap<Surface, Laid>,
  ) {}

  /**
   * How many meshes art comes down to that holds nothing else and lays them plainly, whatever is done with
   * all of it; 0 for any other art. It is -1 for a mesh that cannot be painted together with others.
   */
  count(node: Node): number {
    if (node.type === 'mesh') return node.named || node.overprint ? -1 : 1;
    if (node.type !== 'group') return 0;
    let count = this.known.get(node);
    if (count === undefined) {
      count = 0;
      const { children } = node;
      for (const child of children) {
        const one = isPlain(child) ? this.count(child) : 0;
        count += one;
        if (one > 0 && count <= MOST) continue;
        if (one >= 0 || children.length > 1) count = 0;
        break;
      }
      if (node.knockout && count > 1) count = 0;
      this.known.set(node, count);
    }
    return count;
  }

  /** Paints meshes that will be laid down together with what comes next. */
  add(node: Node, on: Surface, box: PixelBox, job: object): void {
    if (box.width > SIDE || box.height > SIDE) {
      this.settle(on, box);
      this.alone(node, on, 1, 'source-over', box);
      return;
    }
    const { run } = this;
    if (run) {
      const { held } = run;
      const all = around(run.box, box);
      const fits = box.x >= held.x && box.y >= held.y && box.x + box.width <= held.x + held.width && box.y + box.height <= held.y + held.height;
      if (run.on === on && run.job === job && fits && size(all) - size(run.box) - size(box) <= APART) run.box = all;
      else this.settle();
    }
    if (!this.run) {
      const [width, height] = [Math.min(SIDE, on.width), Math.min(SIDE, on.height)];
      const start = (from: number, length: number, least: number, room: number, side: number) =>
        Math.max(least, Math.min(least + room - side, from + ((length - side) >> 1)));
      const [x, y] = [start(box.x, box.width, on.x, on.width, width), start(box.y, box.height, on.y, on.height, height)];
      this.run = { on, job, box, held: { x, y, width, height, at: 0, rows: rowsOf(width, height), clip: false, fresh: true } };
    }
    this.paint(node, this.run.held);
  }

  /** Lays down what waits on a surface, if anything of it lies in the box: before anything is done there. */
  settle(on?: Surface, box?: PixelBox): void {
    const { run } = this;
    if (!run || (on && run.on !== on) || (box && !meets(run.box, box))) return;
    this.lay(run.held, run.box, run.on, 1, 'source-over');
    this.empty();
  }
  /** Forgets what waits for a picture that was given up. */
  drop(job: object): void {
    if (this.run?.job === job) this.empty();
  }
  private empty(): void {
    this.clear(this.run!.held);
    this.run = undefined;
  }

  /** Paints meshes and lays them down at once, as one piece. Of each pixel stays as much as the alpha of `light` says, the pixels of a mask. */
  alone(node: Node, on: Surface, opacity: number, blend: GlobalCompositeOperation, box: PixelBox, light?: Uint8ClampedArray): void {
    let mesh: Node | undefined = node;
    while (mesh?.type === 'group') mesh = mesh.children.length === 1 ? mesh.children[0] : undefined;
    const hold = (inks?: Inks) => {
      const held = this.hold(node, box, this.memory.end(0, SIDE, SIDE), inks);
      if (held && light) trim(this.pixels(held), held.rows, (i) => light[i * 4 + 3]!);
      return held;
    };
    const held = hold(mesh?.type === 'mesh' && mesh.named && this.placing.mixing() ? this.mixed(mesh) : undefined);
    if (held) this.lay(held, box, on, opacity, blend, mesh as MeshNode | undefined, hold);
  }

  private mixed(mesh: MeshNode): Inks {
    let mix = this.mixes.get(mesh);
    if (!mix) this.mixes.set(mesh, (mix = mixedMesh(mesh, this.scene.spots)));
    return mix;
  }

  private pixels({ at, width, height, rows, clip }: Held): MeshPixels {
    return this.memory.pixels(at, width, height, clip ? rows : undefined);
  }

  /** Paints art on clear pixels at a place in memory: cut to its clip, or on all of its box. Nothing when the clip leaves nothing of it. */
  private hold(node: Node, box: PixelBox, at: number, inks?: Inks): Held | undefined {
    while (node.type === 'group' && !node.clip && !node.matrix && node.children.length === 1) node = node.children[0]!;
    if (node.type === 'group' && node.clip && !node.matrix) return this.cut(node, node.clip, box, at, inks);
    const held: Held = { ...box, at, rows: rowsOf(box.width, box.height, box.width), clip: false, fresh: true };
    this.clear(held);
    this.paint(node, held, inks);
    return held;
  }

  private cut({ children }: GroupNode, clip: NonNullable<GroupNode['clip']>, box: PixelBox, at: number, inks?: Inks): Held | undefined {
    const { x, y, width, height } = box;
    const { placing, scene } = this;
    const cut = cutOf((to) => scene.geometry.trace(clip.outlines, to), placing.toPixels(x, y), width, height, clip.evenOdd, placing.squared(clip));
    const held: Held = { ...box, at, rows: cut.rows, clip: true, fresh: true };
    if (!this.clear(held)) return undefined;
    for (const child of children) this.paint(child, held, inks);
    trim(this.pixels(held), cut.rows, (i) => cut.kept[i]!);
    return held;
  }

  /** Paints art over what is held already. */
  private paint(node: Node, on: Held, inks?: Inks): void {
    const box = this.placing.box(node.bounds, on);
    if (!box) return;
    const above = () => this.memory.end(on.at, on.width, on.height);
    let held: Held | undefined;
    if (node.type === 'group') {
      const inside = () => {
        if (node.clip) held = this.cut(node, node.clip, box, above(), inks);
        else for (const child of node.children) this.paint(child, on, inks);
      };
      if (node.matrix) this.placing.within(node.matrix, inside);
      else inside();
    } else if (node.type === 'mesh') {
      // What hides all that is under it, or has nothing under it, needs no place of its own.
      if (node.opacities && !on.fresh) held = this.hold(node, box, above(), inks);
      else {
        const { patches, slopes } = inks ?? node;
        const page = { x: 0, y: 0, width: on.width, height: on.height };
        paintPatches(patches, this.placing.toPixels(on.x, on.y), page, painter(this.pixels(on)), this.scene.colorMode === 'rgb', {
          ...(node.opacities && { opacities: node.opacities }),
          ...(slopes && { slopes }),
        });
        if (!on.clip) for (let row = box.y - on.y; row < box.y - on.y + box.height; row++) reach(on, row, box.x - on.x, box.x - on.x + box.width);
      }
    }
    if (held) this.over(held, on);
    on.fresh = false;
  }

  /** Clears what is in use of some pixels. False when nothing is. */
  private clear(held: Held): boolean {
    const boxes = bandsOf(held);
    const { cmy, k } = this.pixels(held);
    for (const plate of [words(cmy), words(k)]) {
      for (const { x, y, width, height } of boxes) {
        for (let from = y * held.width + x, end = from + height * held.width; from < end; from += held.width) plate.fill(0, from, from + width);
      }
    }
    return boxes.length > 0;
  }

  /** Lays some pixels over others. */
  private over(top: Held, on: Held): void {
    const under = this.pixels(on);
    const from = this.pixels(top);
    const [cmy, k, toCmy, toK] = [words(from.cmy), words(from.k), words(under.cmy), words(under.k)];
    for (let y = 0; y < top.height; y++) {
      const row = y + top.y - on.y;
      const aside = top.x - on.x;
      let first = top.rows[y * 2]! + aside;
      let end = top.rows[y * 2 + 1]! + aside;
      if (on.clip) [first, end] = [Math.max(first, on.rows[row * 2]!), Math.min(end, on.rows[row * 2 + 1]!)];
      else if (end > first) reach(on, row, first, end);
      for (let x = first, i = y * top.width + first - aside, to = row * on.width + first; x < end; x++, i++, to++) {
        const ink = cmy[i]!;
        const a = ink >>> 24;
        if (!a) continue;
        const below = toCmy[to]!;
        if (a === 255 || !(below >>> 24)) {
          toCmy[to] = ink;
          toK[to] = k[i]!;
          continue;
        }
        const left = ((below >>> 24) * (255 - a)) / 255;
        const all = a + left;
        const mix = (one: number, other: number) => ((one & 255) * a + (other & 255) * left) / all + 0.5;
        const alpha = (all + 0.5) << 24;
        toCmy[to] = alpha | (mix(ink >> 16, below >> 16) << 16) | (mix(ink >> 8, below >> 8) << 8) | mix(ink, below);
        toK[to] = alpha | ((mix(k[i]!, toK[to]!) | 0) * 0x010101);
      }
    }
  }

  /** Puts pixels on the canvases of a surface. `hold` paints them anew in other inks, for the plates of the named ones. */
  private lay(
    held: Held,
    box: PixelBox,
    on: Surface,
    opacity: number,
    blend: GlobalCompositeOperation,
    mesh?: MeshNode,
    hold?: (inks: Inks) => Held | undefined,
  ): void {
    const { x, y, width, height } = held;
    const laid = this.laid.get(on);
    const boxes = bandsOf(held);
    const plain = opacity >= 1 && blend === 'source-over' && !on.clips;
    const own: Surface[] = [];
    let paper = false;
    on.plates.forEach(({ ctx, kind }, i) => {
      if (mesh && this.placing.skips(mesh, kind, blend)) return;
      const bare = laid ? isBare(laid[i], box) : on.fresh;
      let inks: Inks | undefined;
      if (typeof kind === 'number') {
        inks = mesh?.named?.find((part) => part.canvas === kind);
        // Without ink for a plate it leaves bare paper wherever it covers, and paper that is bare is so already.
        if (!inks && laid && bare) return;
        // Made in named inks alone, there is paper where black would be.
        if (inks) hold!(inks);
        else if (!paper) {
          const k = words(this.pixels(held).k);
          for (const b of boxes)
            for (let row = b.y; row < b.y + b.height; row++) for (let i = row * width + b.x, end = i + b.width; i < end; i++) k[i]! |= 0xffffff;
        }
        paper = true;
      }
      if (laid) laid[i] = around(laid[i], box);
      const pixels = this.pixels(held);
      const image = new ImageData(
        (kind === 'k' || (typeof kind === 'number' && !inks) ? pixels.k : pixels.cmy) as Uint8ClampedArray<ArrayBuffer>,
        width,
        height,
      );
      if (plain && bare) {
        for (const b of boxes) ctx.putImageData(image, x - on.x, y - on.y, b.x, b.y, b.width, b.height);
        return;
      }
      const spare = this.pool.take([kind], box.x, box.y, box.width, box.height, false);
      own.push(spare);
      const from = spare.plates[0]!.ctx;
      const [left, top] = [box.x - x, box.y - y];
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = blendOn(kind, blend);
      for (const b of boxes) from.putImageData(image, -left, -top, b.x, b.y, b.width, b.height);
      for (const b of boxes) ctx.drawImage(from.canvas, b.x - left, b.y - top, b.width, b.height, x - on.x + b.x, y - on.y + b.y, b.width, b.height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    });
    own.forEach((spare) => this.pool.give(spare));
    on.fresh = false;
  }
}

/** Rows of which nothing is in use, or all up to `end`. */
function rowsOf(width: number, height: number, end = 0): Int32Array {
  const rows = new Int32Array(height * 2);
  for (let i = 0; i < rows.length; i += 2) {
    rows[i] = end ? 0 : width;
    rows[i + 1] = end;
  }
  return rows;
}
function reach({ rows }: Held, row: number, first: number, end: number): void {
  if (first < rows[row * 2]!) rows[row * 2] = first;
  if (end > rows[row * 2 + 1]!) rows[row * 2 + 1] = end;
}

/** Keeps so much of each pixel in use, of 255, on both plates: they are as see-through as each other. */
function trim(pixels: MeshPixels, rows: Int32Array, kept: (i: number) => number): void {
  const { width, height } = pixels;
  const [cmy, k] = [words(pixels.cmy), words(pixels.k)];
  for (let row = 0; row < height; row++) {
    for (let i = row * width + rows[row * 2]!, end = row * width + rows[row * 2 + 1]!; i < end; i++) {
      const keep = kept(i);
      if (keep === 255) continue;
      const alpha = (((cmy[i]! >>> 24) * keep) / 255 + 0.5) << 24;
      cmy[i] = alpha | (cmy[i]! & 0xffffff);
      k[i] = alpha | (k[i]! & 0xffffff);
    }
  }
}
