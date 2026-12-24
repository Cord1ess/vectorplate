/** How Illustrator's native data keeps pictures: the bytes of one that is in the file, and what stands in for one that is not. */
import { hexDigit } from './ps/filters.js';
import { CLOSE, emptyBounds, include, LINE, mapPoint, MOVE, multiply, type Bounds, type Geometry, type Matrix, type Outline } from './scene.js';

const SPACE = 32;
const LF = 10;
const CR = 13;
/** No preview is larger than this a side; a size past it is not a preview. */
const MOST_PREVIEW = 4096;

/**
 * How many bytes a picture's colours take, and its transparency after them, which is a block of
 * its own. `shape`: llx lly urx ury width height bits channels transparency … as written after the matrix.
 */
export function rasterBytes(shape: readonly number[]): { inks: number; see: number } {
  const [, , , , width = 0, height = 0, bits = 8, channels = 0, extra = 0] = shape;
  return { inks: Math.ceil((width * bits * channels) / 8) * height, see: extra * Math.ceil((width * bits) / 8) * height };
}

/**
 * A grey picture in tints of one colour: all of the colour where the picture is black, none of it
 * where it is white. Four values are inks; three are red, green and blue.
 */
export function tinted(raw: Uint8Array, pixels: number, color: readonly number[]): Uint8Array {
  const channels = color.length;
  const light = channels === 3;
  const out = new Uint8Array(pixels * channels);
  for (let i = 0, to = 0; i < pixels; i++) {
    const amount = 1 - raw[i]! / 255;
    for (let c = 0; c < channels; c++) out[to++] = Math.round(255 * (light ? 1 - (1 - color[c]!) * amount : color[c]! * amount));
  }
  return out;
}

/** Bytes written as pairs of hex digits. Whatever else is on the lines, such as the `%` they start with, is skipped. */
export function fromHexLines(b: Uint8Array, from: number, to: number): Uint8Array {
  const out = new Uint8Array((to - from) >> 1);
  let n = 0;
  let high = -1;
  for (let i = from; i < to; i++) {
    const d = hexDigit(b[i]!);
    if (d < 0) continue;
    if (high < 0) high = d;
    else {
      out[n++] = high * 16 + d;
      high = -1;
    }
  }
  return out.subarray(0, n);
}

export interface Preview {
  width: number;
  height: number;
  /** Red, green and blue for each pixel, from the top row down. With `alpha`, a fourth byte follows: how much of the pixel shows. */
  samples: Uint8Array;
  alpha: boolean;
  /** Where the preview's bytes end. */
  end: number;
}

/**
 * The small copy Illustrator keeps of a linked picture since version 26: `width height
 * rowbytes 32 kind`, one space, then four bytes a pixel. The first says how much of the pixel
 * shows; it is kept only when some pixel is see-through.
 */
export function storedPreview(b: Uint8Array, at: number): Preview | undefined {
  const head: number[] = [];
  let i = at;
  while (b[i] === LF || b[i] === CR) i++;
  while (head.length < 5) {
    let value = 0;
    const from = i;
    for (let d = b[i]! - 48; d >= 0 && d <= 9; d = b[++i]! - 48) value = value * 10 + d;
    if (i === from || b[i] !== SPACE) return undefined;
    head.push(value);
    i++;
  }
  const [width = 0, height = 0, row = 0, bits = 0] = head;
  if (bits !== 32 || row !== width * 4 || !(width > 0 && height > 0 && width <= MOST_PREVIEW && height <= MOST_PREVIEW)) return undefined;
  const end = i + row * height;
  if (end > b.length) return undefined;
  let alpha = false;
  for (let from = i; from < end && !alpha; from += 4) alpha = b[from] !== 255;
  const samples = new Uint8Array(width * height * (alpha ? 4 : 3));
  for (let from = i, to = 0; from < end; from += 4) {
    samples[to++] = b[from + 1]!;
    samples[to++] = b[from + 2]!;
    samples[to++] = b[from + 3]!;
    if (alpha) samples[to++] = b[from]!;
  }
  return { width, height, samples, alpha, end };
}

/** Maps the unit square onto the box a linked picture fills, its first row along the box's lower y, as the file counts it. */
export const pictureInBox = (place: Matrix, [llx = 0, lly = 0, urx = 0, ury = 0]: readonly number[]): Matrix =>
  multiply([urx - llx, 0, 0, lly - ury, llx, ury], place);

/** The outline of a box with both of its diagonals: what is shown of a picture that is not in the file. */
export function crossedBox(geometry: Geometry, matrix: Matrix): { outlines: Outline[]; bounds: Bounds } {
  const corners = [mapPoint(matrix, 0, 0), mapPoint(matrix, 1, 0), mapPoint(matrix, 1, 1), mapPoint(matrix, 0, 1)] as const;
  const outline: Outline = { from: geometry.verbCount, to: 0, coords: geometry.coordCount };
  const bounds = emptyBounds();
  corners.forEach((corner, i) => {
    geometry.add(i ? LINE : MOVE, ...corner);
    include(bounds, ...corner);
  });
  geometry.add(CLOSE);
  for (const [from, to] of [
    [0, 2],
    [1, 3],
  ] as const) {
    geometry.add(MOVE, ...corners[from]!);
    geometry.add(LINE, ...corners[to]!);
  }
  outline.to = geometry.verbCount;
  return { outlines: [outline], bounds };
}
