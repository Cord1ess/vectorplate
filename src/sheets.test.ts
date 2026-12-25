import { Heap } from './heap.js';
import { rgbToPress } from './press.js';
import type { Kept } from './reduce.js';
import type { PixelBox } from './reuse.js';
import { Sheets } from './sheets.js';
import { sample } from './testing/fixtures.js';

describe('a picture too large to be turned into a page whole', () => {
  const [width, height] = [4200, 2100];
  const picture = (channels: 1 | 3, alpha: boolean): Kept => ({ width, height, channels, alpha, samples: sample(width * height * (channels + +alpha)) });
  /** What a box of it is as numbers, with the column and the row behind that. */
  const pagesOf = (heap: Heap, sheets: Sheets, from: Kept, box: PixelBox) => {
    const sheet = sheets.get(from, 1, 'ink', 0xffffff, box);
    const [x, y] = [box.x - sheet.x, box.y - sheet.y];
    expect(Math.min(x, y, sheet.width - x - box.width, sheet.height - y - box.height)).toBeGreaterThanOrEqual(0);
    return [sheet.colors, ...(sheet.veil ? [sheet.veil] : [])].map((at) =>
      Buffer.concat(
        Array.from({ length: box.height }, (_, row) => {
          const start = at + ((y + row) * (sheet.width + 1) + x) * 4;
          return heap.u8.slice(start, start + box.width * 4);
        }),
      ),
    );
  };

  it.each([
    ['in tints', picture(1, false)],
    ['in see-through screen colours', picture(3, true)],
  ])('%s comes out the same when it is moved as when it is seen anew', (_, from) => {
    const [heap, other] = [new Heap(), new Heap()];
    const moved = new Sheets(heap, rgbToPress);
    for (const [x, y] of [
      [100, 100],
      [160, 100],
      [130, 70],
      [190, 145],
      [189, 146],
      [900, 900],
    ] as const) {
      const box = { x, y, width: 90, height: 70 };
      const anew = pagesOf(other, new Sheets(other, rgbToPress), from, box);
      pagesOf(heap, moved, from, box).forEach((page, i) => expect(Buffer.compare(page, anew[i]!)).toBe(0));
    }
  });

  it('is turned ahead around what is seen, so that a small move finds it done', () => {
    const [heap, other] = [new Heap(), new Heap()];
    const [from, sheets] = [picture(3, false), new Sheets(heap, rgbToPress)];
    const box = { x: 1000, y: 0, width: 900, height: 700 };
    sheets.get(from, 1, 'ink', 0xffffff, box);
    let steps = 0;
    while (sheets.widen(from, 1, 'ink', 0xffffff, box)) steps++;
    expect(steps).toBeGreaterThan(2);
    const known = sheets.get(from, 1, 'ink', 0xffffff, box);
    const next = { ...box, x: 1450, y: 300 };
    expect(sheets.get(from, 1, 'ink', 0xffffff, next)).toBe(known);
    const anew = pagesOf(other, new Sheets(other, rgbToPress), from, next);
    expect(Buffer.compare(pagesOf(heap, sheets, from, next)[0]!, anew[0]!)).toBe(0);
  });
});
