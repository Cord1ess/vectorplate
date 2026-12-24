/** Which pixels of a box lie inside a clip. Many clips are thin slanted strips, so what lies outside is stepped over a row at a time. */
import type { PixelBox } from './reuse.js';

export interface Cut {
  width: number;
  height: number;
  /** How much of each pixel is kept, 0 to 255. A pixel half inside counts as wholly inside. */
  kept: Uint8Array;
  /** For each row, the first pixel kept and the one after the last. A row without any starts at the width and ends at 0. */
  rows: Int32Array;
}

/** Reads a clip's shape that was filled on a clear canvas. */
export function cutOf(filled: Uint8ClampedArray, width: number, height: number): Cut {
  const kept = new Uint8Array(width * height);
  const rows = new Int32Array(height * 2);
  for (let row = 0, i = 0; row < height; row++) {
    let first = width;
    let end = 0;
    for (let column = 0; column < width; column++, i++) {
      const alpha = filled[i * 4 + 3]!;
      if (alpha === 0) continue;
      kept[i] = Math.min(255, alpha * 2);
      if (first === width) first = column;
      end = column + 1;
    }
    rows[row * 2] = first;
    rows[row * 2 + 1] = end;
  }
  return { width, height, kept, rows };
}

/** Takes away what lies outside. Of pixels past the ends of a row nothing may have been painted. */
export function trim(pixels: Uint8ClampedArray, { width, height, kept, rows }: Cut): void {
  for (let row = 0; row < height; row++) {
    for (let i = row * width + rows[row * 2]!, end = row * width + rows[row * 2 + 1]!; i < end; i++) {
      if (kept[i]! < 255) pixels[i * 4 + 3] = (pixels[i * 4 + 3]! * kept[i]!) / 255;
    }
  }
}

/** Rows to a band. */
const BAND = 32;

/** Boxes that hold all that is inside, one under the other and each as narrow as its rows allow. */
export function bandsOf({ width, height, rows }: Cut): PixelBox[] {
  const bands: PixelBox[] = [];
  for (let y = 0; y < height; y += BAND) {
    const below = Math.min(height, y + BAND);
    let [first, end] = [width, 0];
    for (let row = y; row < below; row++) {
      first = Math.min(first, rows[row * 2]!);
      end = Math.max(end, rows[row * 2 + 1]!);
    }
    if (end > first) bands.push({ x: first, y, width: end - first, height: below - y });
  }
  return bands;
}
