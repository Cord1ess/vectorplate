import { lookUp } from './color.js';
import { after, sharedKernel, type Kernel } from './kernel.js';
import { around, type Plate, type Surface } from './plates.js';
import type { PixelBox } from './reuse.js';
import type { Channels } from './scene.js';
import { laidOver } from './spots.js';
import { boxOf, coverageOf, measure, totalsFor, type Measured } from './summary.js';

/** How finished plates are shown. Changing it never redraws the artwork. */
export interface ProofOptions {
  /** Which plates to show: C, M, Y, K, then each named ink. One that is not listed is shown. */
  plates: readonly boolean[];
  /** Highlight everything above this total ink, in percent. */
  inkLimit?: number;
}

/** About how many pixels go through the kernel at once: whole rows, one at least. */
const BAND = 1 << 14;
/** The room the kernel asks for beside them, in bytes. */
const WORK = 4608;

/** Turns ink plates into screen colour. */
export class Proofer {
  private readonly ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;

  /** `table`: the screen colours of the document's press. `spots`: for each named ink, the mix of press inks that shows it at full strength. */
  constructor(
    private readonly table: Uint8Array,
    private readonly spots: readonly Channels[] = [],
    private readonly kernel: Kernel | undefined = sharedKernel(),
  ) {}

  /** `measuring`: also measure the ink, which takes little while the plates are at hand. Only what was painted is read from them. */
  proof({ plates, laid }: Surface, options: ProofOptions, measuring = false): { bitmap: ImageBitmap; measured?: Measured } {
    const { ctx } = this;
    const { kind, ctx: light } = plates[0]!;
    const { width, height } = light.canvas;
    Object.assign(ctx.canvas, { width, height });
    let measured: Measured | undefined;
    if (kind === 'rgb') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(light.canvas, 0, 0);
      if (measuring) measured = measure([light.getImageData(0, 0, width, height).data], width, height);
    } else if (this.kernel) {
      const part = laid
        ? within(
            laid.reduce((all, box) => (box ? around(all, box) : all), undefined),
            width,
            height,
          )
        : { x: 0, y: 0, width, height };
      if (!part || part.width < width || part.height < height) {
        const paper = new Uint8ClampedArray(4);
        proofInKernel(this.kernel, [paper, ...plates.slice(1).map(() => undefined)], 1, this.table, this.spots, options);
        ctx.fillStyle = `rgb(${paper[0]} ${paper[1]} ${paper[2]})`;
        ctx.fillRect(0, 0, width, height);
      }
      if (part) {
        const { x, y } = part;
        const read = (plate: Plate) => plate.ctx.getImageData(x, y, part.width, part.height);
        const first = read(plates[0]!);
        const others = plates.slice(1).map((plate, i) => (!laid || laid[i + 1] ? read(plate).data : undefined));
        const place = measuring ? { x, y, width, height } : undefined;
        measured = proofInKernel(this.kernel, [first.data, ...others], part.width, this.table, this.spots, options, place);
        ctx.putImageData(first, x, y);
      } else if (measuring) measured = { coverage: { max: 0, heavy: 0 } };
    } else {
      const pixels = plates.map((plate) => plate.ctx.getImageData(0, 0, width, height));
      const data = pixels.map((image) => image.data);
      if (measuring) measured = measure(data, width, height);
      proofPixels(data, this.table, this.spots, options);
      ctx.putImageData(pixels[0]!, 0, 0);
    }
    return { bitmap: ctx.canvas.transferToImageBitmap(), ...(measured && { measured }) };
  }
}

/** What of a box lies on a page, if anything does. */
function within(box: PixelBox | undefined, width: number, height: number): PixelBox | undefined {
  if (!box) return undefined;
  const [x, y] = [Math.max(0, box.x), Math.max(0, box.y)];
  const [right, bottom] = [Math.min(width, box.x + box.width), Math.min(height, box.y + box.height)];
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

type Pixels = Uint8ClampedArray;
const isShown = ({ plates }: ProofOptions, plate: number) => plates[plate] !== false;

/**
 * `proofPixels`, some rows at a time in the compiled kernel, over the first of the plates. Another that
 * is missing is bare. With `place` it does the work of `measure` too: that tells the size of the page
 * and where on it these pixels are, with nothing around them.
 */
export function proofInKernel(
  { calls, room }: Kernel,
  plates: readonly [Pixels, ...(Pixels | undefined)[]],
  width: number,
  table: Uint8Array,
  spots: readonly Channels[],
  options: ProofOptions,
  place?: PixelBox,
): Measured | undefined {
  const canvases = plates.length - 2;
  const height = plates[0].length / 4 / width;
  const rows = Math.max(1, Math.floor(BAND / width));
  const work = after(calls.freeAt.value, 0);
  const looks = after(work, WORK);
  const box = after(looks, canvases * 48);
  const counts = after(box, 16);
  const colors = after(counts, totalsFor(canvases) * 4);
  const from = after(colors, table.length);
  const memory = room(from + rows * width * 4 * plates.length);
  const bytes = new Uint8Array(memory);
  const shown = [0, 1, 2, 3].reduce((bits, plate) => (isShown(options, plate) ? bits | (255 << (plate * 8)) : bits), 0);
  // A hidden named ink keeps its place in the total but adds no colour.
  const numbers = new Float32Array(memory, looks, canvases * 12).fill(0);
  spots.forEach((look, i) => isShown(options, 4 + i) && numbers.set(look, i * 4));
  bytes.set(table, colors);
  const edges = new Uint32Array(memory, box, 4);
  edges.set([width, 0, height, 0]);
  const totals = new Uint32Array(memory, counts, totalsFor(canvases)).fill(0);
  for (let y = 0; y < height; y += rows) {
    const high = Math.min(rows, height - y);
    const size = high * width * 4;
    const start = y * width * 4;
    plates.forEach((plate, i) => {
      if (plate) bytes.set(plate.subarray(start, start + size), from + i * size);
      else bytes.fill(0, from + i * size, from + (i + 1) * size);
    });
    if (place) calls.countInk(from, width, high, canvases, counts, box, y);
    calls.proofPixels(from, size / 4, canvases, colors, looks, shown, options.inkLimit ?? 0, work);
    plates[0].set(bytes.subarray(from, from + size), start);
  }
  if (!place) return undefined;
  totals[0]! += place.width * place.height - width * height;
  const [x0, x1, y0, y1] = edges as unknown as [number, number, number, number];
  const art = x1 < x0 ? undefined : boxOf(x0 + place.x, x1 + place.x, y0 + place.y, y1 + place.y, place.width, place.height);
  return { coverage: coverageOf(totals), ...(art && { art }) };
}

/** Writes how the plates look on screen over the first of them: the light of cyan, magenta and yellow, that of black, then of three named inks each. */
export function proofPixels(plates: readonly Pixels[], table: Uint8Array, spots: readonly Channels[], options: ProofOptions): void {
  const [cmy, k, ...named] = plates as [Pixels, Pixels, ...Pixels[]];
  const words = plates.map((plate) => new Uint32Array(plate.buffer, plate.byteOffset, plate.length / 4));
  const out = words[0]!;
  const limit = options.inkLimit ?? 0;
  let was = 0;
  for (let i = 0; i < out.length; i++) {
    // Neighbours are mostly alike: what they share is worked out once.
    const pixel = out[i]!;
    if (i && pixel === was && words.every((plate, p) => !p || plate[i] === plate[i - 1])) {
      out[i] = out[i - 1]!;
      continue;
    }
    was = pixel;
    const at = i * 4;
    const ink = inkAt(cmy, k, at);
    let total = ink[0] + ink[1] + ink[2] + ink[3];
    const seen: [number, number, number, number] = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) if (isShown(options, c)) seen[c] = ink[c]!;
    spots.forEach((look, n) => {
      const amount = inkAt(named[Math.floor(n / 3)]!, undefined, at)[n % 3]!;
      total += amount;
      if (amount && isShown(options, 4 + n)) look.forEach((v, c) => (seen[c] = laidOver(seen[c]!, v * amount)));
    });
    cmy.set(limit ? overLimit(lookUp(table, seen), total * 100, limit) : lookUp(table, seen), at);
    cmy[at + 3] = 255;
  }
}

/** What is above the ink limit in orange to red, and the rest in pale grey. */
function overLimit([r, g, b]: readonly [number, number, number], total: number, limit: number): number[] {
  if (total <= limit) {
    const grey = Math.round((r * 0.3 + g * 0.59 + b * 0.11) * 0.45 + 255 * 0.55);
    return [grey, grey, grey];
  }
  const t = Math.min(1, (total - limit) / 40);
  const over = t * t * (3 - 2 * t);
  return [1 + (0.87 - 1) * over, 0.62 + (0.07 - 0.62) * over, 0.1 + (0.16 - 0.1) * over].map((v) => Math.round(v * 255));
}

/**
 * Ink amounts of one pixel, 0–1, from unpremultiplied plate data: three from the first
 * plate and black from the second. A canvas of named inks is read as a first plate.
 */
export function inkAt(cmy: ArrayLike<number>, k: ArrayLike<number> | undefined, i = 0): [number, number, number, number] {
  const a = cmy[i + 3]! / 255;
  const ink = (v: number, alpha: number) => (1 - v / 255) * alpha;
  return [ink(cmy[i]!, a), ink(cmy[i + 1]!, a), ink(cmy[i + 2]!, a), k ? ink(k[i]!, k[i + 3]! / 255) : 0];
}
