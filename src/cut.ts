/** Which pixels of a box lie inside a clip. Many clips are thin slanted strips, so what lies outside is stepped over a row at a time. */
import type { PixelBox } from './reuse.js';
import type { Matrix } from './scene.js';

export interface Cut {
  width: number;
  height: number;
  /** How much of each pixel is kept, 0 to 255. A pixel half inside counts as wholly inside. */
  kept: Uint8Array;
  /** For each row, the first pixel kept and the one after the last. A row without any starts at the width and ends at 0. */
  rows: Int32Array;
}

/** How far the straight pieces that stand for a curve may lie from it, in pixels. */
const OFF = 0.05;
const MOST_PIECES = 64;

/**
 * For each pixel how much more of it, and of all after it on its row, is inside than of the one before.
 * Kept from one clip to the next, and nothing but zeros in between.
 */
let steps = new Float32Array(0);

/**
 * Works out what lies inside an outline. `trace` draws it and `m` maps it onto the pixels. Every line
 * adds the area to its right, so the sum along a row is how much of each pixel is inside.
 * `sharp`: a pixel is kept whole or not at all, as a browser's own clip has it.
 */
export function cutOf(
  trace: (to: Pick<Path2D, 'moveTo' | 'lineTo' | 'bezierCurveTo' | 'closePath'>) => void,
  m: Matrix,
  width: number,
  height: number,
  evenOdd = false,
  sharp = false,
): Cut {
  const wide = width + 2;
  if (steps.length < wide * height) steps = new Float32Array(wide * height);
  const rows = new Int32Array(height * 2);
  for (let row = 0; row < height; row++) rows[row * 2] = width;

  /** The part of a line on one row, from `a` to `b` across and `down` rows high, below zero for one that runs up. */
  const add = (row: number, a: number, b: number, down: number): void => {
    let [left, right] = a < b ? [a, b] : [b, a];
    const at = row * wide;
    if (right > width) {
      rows[row * 2 + 1] = width;
      if (left >= width) return;
      const inside = (width - left) / (right - left);
      down *= inside;
      right = width;
    }
    if (left < 0) {
      // What lies to the left of the box has all of the row on its right.
      const outside = right <= 0 ? 1 : -left / (right - left);
      steps[at] = steps[at]! + down * outside;
      rows[row * 2] = 0;
      left = 0;
      if (outside === 1) return void (rows[row * 2 + 1] = Math.max(rows[row * 2 + 1]!, 1));
      down *= 1 - outside;
    }
    const first = Math.floor(left);
    const last = Math.max(first + 1, Math.ceil(right));
    if (first < rows[row * 2]!) rows[row * 2] = first;
    if (last > rows[row * 2 + 1]!) rows[row * 2 + 1] = Math.min(width, last);
    // Up to each pixel's right side: how much of the area right of the line it holds, less what the pixels before it do.
    const slope = right > left ? 1 / (right - left) : 0;
    let [sum, step] = [0, 0];
    for (let x = first; x < last; x++) {
      // The line enters this pixel at `from` and leaves it at `to`. What is right of it here, and what it has passed whole.
      const [from, to] = [Math.max(left, x), Math.min(right, x + 1)];
      const share = slope ? (to - from) * slope : 1;
      const area = sum + share * (x + 1 - (from + to) / 2);
      steps[at + x] = steps[at + x]! + down * (area - step);
      step = area;
      sum += share;
    }
    steps[at + last] = steps[at + last]! + down * (1 - step);
  };

  let [x, y, startX, startY] = [0, 0, 0, 0];
  const line = (toX: number, toY: number): void => {
    const way = toY > y ? 1 : -1;
    const [x0, y0, x1, y1] = way > 0 ? [x, y, toX, toY] : [toX, toY, x, y];
    [x, y] = [toX, toY];
    if (!(y1 > y0) || y1 <= 0 || y0 >= height) return;
    const slope = (x1 - x0) / (y1 - y0);
    const end = Math.min(height, y1);
    let top = Math.max(0, y0);
    let from = x0 + (top - y0) * slope;
    for (let row = Math.floor(top); top < end; row++) {
      const bottom = Math.min(end, row + 1);
      const to = bottom === y1 ? x1 : x0 + (bottom - y0) * slope;
      add(row, from, to, way * (bottom - top));
      [top, from] = [bottom, to];
    }
  };
  const close = () => line(startX, startY);
  const across = (px: number, py: number) => m[0] * px + m[2] * py + m[4];
  const down = (px: number, py: number) => m[1] * px + m[3] * py + m[5];
  trace({
    moveTo: (px, py) => {
      close();
      [x, y] = [startX, startY] = [across(px, py), down(px, py)];
    },
    lineTo: (px, py) => line(across(px, py), down(px, py)),
    bezierCurveTo: (ax, ay, bx, by, cx, cy) => {
      const [x0, y0] = [x, y];
      const [x1, y1, x2, y2, x3, y3] = [across(ax, ay), down(ax, ay), across(bx, by), down(bx, by), across(cx, cy), down(cx, cy)];
      const bend = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
      const pieces = Math.min(MOST_PIECES, Math.ceil(Math.sqrt((0.75 * bend) / OFF)));
      for (let i = 1; i < pieces; i++) {
        const t = i / pieces;
        const u = 1 - t;
        const [a, b, c, d] = [u * u * u, 3 * t * u * u, 3 * t * t * u, t * t * t];
        line(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3);
      }
      line(x3, y3);
    },
    closePath: close,
  });
  close();

  const kept = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const at = row * wide;
    let [first, end, sum, keep] = [width, 0, 0, 0];
    for (let i = rows[row * 2]!, stop = rows[row * 2 + 1]!; i < stop; i++) {
      const step = steps[at + i]!;
      // Between two lines all pixels are alike.
      if (step !== 0) {
        steps[at + i] = 0;
        sum += step;
        let inside = Math.abs(sum);
        if (evenOdd) {
          inside %= 2;
          if (inside > 1) inside = 2 - inside;
        }
        keep = sharp ? (inside >= 0.5 ? 255 : 0) : Math.min(255, (inside * 510 + 0.5) | 0);
      }
      if (!keep) continue;
      kept[row * width + i] = keep;
      if (first > i) first = i;
      end = i + 1;
    }
    // A line may have reached the pixel after its last.
    steps[at + rows[row * 2 + 1]!] = 0;
    [rows[row * 2], rows[row * 2 + 1]] = [first, end];
  }
  return { width, height, kept, rows };
}

/** Rows to a band. */
const BAND = 32;
/** So many pixels more are handled as quickly as another box. */
const LITTLE = 1 << 13;

/**
 * Boxes that hold all of the rows that `ends` gives the first and the last pixel of, one under the
 * other and each as narrow as its rows allow.
 */
export function bandsOf({ width, height, rows }: Pick<Cut, 'width' | 'height' | 'rows'>): PixelBox[] {
  const boxes: PixelBox[] = [];
  for (let y = 0; y < height; y += BAND) {
    const bottom = Math.min(height, y + BAND);
    let [first, end] = [width, 0];
    for (let row = y; row < bottom; row++) {
      first = Math.min(first, rows[row * 2]!);
      end = Math.max(end, rows[row * 2 + 1]!);
    }
    if (end <= first) continue;
    const above = boxes.at(-1);
    if (above && above.y + above.height === y) {
      const [x, right] = [Math.min(first, above.x), Math.max(end, above.x + above.width)];
      if ((right - x) * (bottom - above.y) - above.width * above.height - (end - first) * (bottom - y) <= LITTLE) {
        Object.assign(above, { x, width: right - x, height: bottom - above.y });
        continue;
      }
    }
    boxes.push({ x: first, y, width: end - first, height: bottom - y });
  }
  return boxes;
}
