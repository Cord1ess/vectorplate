import { after, sharedKernel, type Kernel } from './kernel.js';
import type { ImageNode, Matrix } from './scene.js';

export type Samples = Pick<ImageNode, 'width' | 'height' | 'samples' | 'channels' | 'alpha'>;
type Kept = Samples & Pick<ImageNode, 'sheer'>;

/** A picture is never taken down further than this: it is small by then. */
const MOST = 64;

/**
 * How many samples each way can become one and still leave a sample for every pixel, as a power of
 * two. `toPixels` maps the picture's unit square onto the pixels.
 */
export function reductionFor({ width, height }: Samples, toPixels: Matrix): number {
  const spare = Math.min(width / Math.hypot(toPixels[0], toPixels[1]), height / Math.hypot(toPixels[2], toPixels[3]));
  let by = 1;
  while (by < MOST && by * 2 <= spare) by *= 2;
  return by;
}

/** Finds the first byte that is not 0 from one place to another, else gives the end. Zeros are stepped over four at a time. */
function finder(bytes: Uint8Array): (from: number, to: number) => number {
  const lead = -bytes.byteOffset & 3;
  const words = bytes.length < lead + 4 ? new Uint32Array(0) : new Uint32Array(bytes.buffer, bytes.byteOffset + lead, (bytes.length - lead) >> 2);
  return (from, to) => {
    let i = from;
    while (i < to) {
      if (((i - lead) & 3) === 0 && i >= lead && i + 4 <= to) {
        let word = (i - lead) >> 2;
        const end = (to - lead) >> 2;
        while (word < end && words[word] === 0) word++;
        i = word * 4 + lead;
        for (const stop = Math.min(to, i + 4); i < stop; i++) if (bytes[i] !== 0) return i;
      } else if (bytes[i] !== 0) return i;
      else i++;
    }
    return to;
  };
}

/** Part of a picture: a box of its pixels, rows counted from the top. */
export interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of a picture that holds all that shows, or nothing when that is more than half of it. It
 * begins and ends where any reduction does, so the part is averaged as it was in the whole, and has
 * clear pixels around it, so its edge is smoothed as before.
 */
export function shownPart(sheer: Uint8Array, width: number, height: number): Part | undefined {
  let [left, right, top, bottom] = [width, 0, height, 0];
  const find = finder(sheer);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const first = find(row, row + width) - row;
    if (first === width) continue;
    let last = width - 1;
    while (last >= right && sheer[row + last] === 0) last--;
    left = Math.min(left, first);
    right = Math.max(right, last + 1);
    top = Math.min(top, y);
    bottom = y + 1;
    if ((right - left) * (bottom - top) * 2 > width * height) return undefined;
  }
  if (right === 0) [left, right, top, bottom] = [0, 1, 0, 1];
  const down = (v: number) => Math.max(0, (Math.floor(v / MOST) - 1) * MOST);
  const up = (v: number, most: number) => Math.min(most, (Math.ceil(v / MOST) + 1) * MOST);
  const part = { x: down(left), y: down(top), width: up(right, width) - down(left), height: up(bottom, height) - down(top) };
  return part.width * part.height * 2 <= width * height ? part : undefined;
}

/** A copy of part of a block of samples, `step` bytes to a pixel. */
export function partOf(samples: Uint8Array, width: number, step: number, part: Part): Uint8Array {
  const out = new Uint8Array(part.width * part.height * step);
  for (let row = 0; row < part.height; row++) {
    const from = ((part.y + row) * width + part.x) * step;
    out.set(samples.subarray(from, from + part.width * step), row * part.width * step);
  }
  return out;
}

/** Colours and the transparency of each pixel, which the file keeps as a block of its own, put together pixel by pixel. */
function woven(colours: Uint8Array, see: Uint8Array, pixels: number, channels: number): Uint8Array {
  const out = new Uint8Array(pixels * (channels + 1));
  for (let i = 0, from = 0, to = 0; i < pixels; i++) {
    for (let c = 0; c < channels; c++) out[to++] = colours[from++]!;
    out[to++] = see[i]!;
  }
  return out;
}

/** The picture with every `by` × `by` samples averaged into one. What is see-through counts less, as it does on screen. */
export function reduced(picture: Kept, by: number, kernel: Kernel | false | undefined = sharedKernel()): Samples {
  const { samples, sheer, alpha, channels } = picture;
  if (by === 1) return sheer ? { ...picture, samples: woven(samples, sheer, picture.width * picture.height, channels) } : picture;
  const [width, height] = [Math.ceil(picture.width / by), Math.ceil(picture.height / by)];
  const out = new Uint8Array(width * height * (channels + (alpha ? 1 : 0)));
  if (kernel) averageInKernel(kernel, picture, by, out);
  else average(picture, by, out);
  return { width, height, samples: out, channels, alpha };
}

/** `average`, a band of rows at a time in the compiled kernel. */
function averageInKernel({ calls, room }: Kernel, { samples, sheer, alpha, channels, width, height }: Kept, by: number, out: Uint8Array): void {
  const line = width * (channels + (alpha && !sheer ? 1 : 0));
  const row = Math.ceil(width / by) * (channels + (alpha ? 1 : 0));
  const from = after(calls.freeAt.value, 0);
  const see = after(from, line * by);
  const to = after(see, sheer ? width * by : 0);
  const memory = new Uint8Array(room(to + row + 8));
  for (let y = 0, at = 0; y < height; y += by, at += row) {
    const rows = Math.min(by, height - y);
    memory.set(samples.subarray(y * line, (y + rows) * line), from);
    if (sheer) memory.set(sheer.subarray(y * width, (y + rows) * width), see);
    calls.averageRows(from, sheer ? see : 0, alpha && !sheer, width, rows, by, channels, to);
    out.set(memory.subarray(to, to + row), at);
  }
}

function average(picture: Kept, by: number, out: Uint8Array): void {
  const { samples, sheer, alpha, channels } = picture;
  /** From one pixel to the next in what is read, and in what is made. */
  const pace = channels + (alpha && !sheer ? 1 : 0);
  const step = channels + (alpha ? 1 : 0);
  const [width, height] = [Math.ceil(picture.width / by), Math.ceil(picture.height / by)];
  const row = width * step;
  const sums = new Float64Array(row);
  const shift = Math.log2(by);
  for (let y = 0, to = 0; y < height; y++, to += row) {
    const rows = Math.min(by, picture.height - y * by);
    sums.fill(0);
    let i = y * by * picture.width;
    for (let j = 0; j < rows; j++) {
      for (let x = 0; x < picture.width; x++, i++) {
        const p = i * pace;
        const at = (x >> shift) * step;
        const weight = sheer ? sheer[i]! : alpha ? samples[p + channels]! : 1;
        if (weight === 0) continue;
        sums[at] = sums[at]! + samples[p]! * weight;
        if (channels > 1) {
          sums[at + 1] = sums[at + 1]! + samples[p + 1]! * weight;
          sums[at + 2] = sums[at + 2]! + samples[p + 2]! * weight;
          if (channels === 4) sums[at + 3] = sums[at + 3]! + samples[p + 3]! * weight;
        }
        if (alpha) sums[at + channels] = sums[at + channels]! + weight;
      }
    }
    for (let x = 0; x < width; x++) {
      const at = x * step;
      const count = rows * Math.min(by, picture.width - x * by);
      const weight = alpha ? sums[at + channels]! : count;
      if (!weight) continue;
      for (let c = 0; c < channels; c++) out[to + at + c] = sums[at + c]! / weight + 0.5;
      if (alpha) out[to + at + channels] = weight / count + 0.5;
    }
  }
}
