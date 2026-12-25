import { bandsOf, cutOf, type Cut } from './cut.js';
import type { Matrix } from './scene.js';

type Pen = Parameters<Parameters<typeof cutOf>[0]>[0];
type Point = readonly [number, number];

const PLAIN: Matrix = [1, 0, 0, 1, 0, 0];
const polygon =
  (...shapes: (readonly Point[])[]) =>
  (to: Pen) => {
    for (const [first, ...rest] of shapes) {
      to.moveTo(...first!);
      rest.forEach((point) => to.lineTo(...point));
      to.closePath();
    }
  };
/** How much of each pixel lies inside, 0 to 1, counted on a fine grid of points. */
function counted(inside: (x: number, y: number) => boolean, width: number, height: number, fine = 32): number[] {
  return Array.from({ length: width * height }, (_, i) => {
    let hits = 0;
    for (let a = 0; a < fine; a++) for (let b = 0; b < fine; b++) if (inside((i % width) + (a + 0.5) / fine, Math.floor(i / width) + (b + 0.5) / fine)) hits++;
    return hits / fine / fine;
  });
}
const furthest = ({ kept }: Cut, shares: number[]) => Math.max(...shares.map((share, i) => Math.abs(Math.min(255, share * 510) - kept[i]!)));
/** How often the edges of a shape go round a point. */
const turns = (points: readonly Point[], x: number, y: number) =>
  points.reduce((sum, [x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length]!;
    if (y0 <= y === y1 <= y || x0 + ((y - y0) * (x1 - x0)) / (y1 - y0) > x) return sum;
    return sum + (y1 > y0 ? 1 : -1);
  }, 0);

describe('the pixels inside a clip', () => {
  it('counts a pixel half inside as inside, and knows where each row starts and ends', () => {
    const box = polygon([
      [1.75, 0],
      [3.5, 0],
      [3.5, 1],
      [1.75, 1],
    ]);
    const cut = cutOf(box, PLAIN, 5, 2);
    expect([...cut.kept]).toEqual([0, 128, 255, 255, 0, 0, 0, 0, 0, 0]);
    expect([...cut.rows]).toEqual([1, 4, 5, 0]);
    // As a browser's own clip has it: by the middle of the pixel.
    expect([...cutOf(box, PLAIN, 5, 2, false, true).kept]).toEqual([0, 0, 255, 255, 0, 0, 0, 0, 0, 0]);
  });

  it('is exact to a level or two on slanted shapes, also where they reach past the box', () => {
    const shapes: Point[][] = [
      [
        [2.3, 1.1],
        [17.9, 6.4],
        [9.2, 18.7],
      ],
      [
        [-6, 3],
        [26, 5.5],
        [24, 9],
        [-9, 31],
      ],
      [
        [3, -4],
        [3.4, 25],
        [2.1, 25],
      ],
    ];
    for (const shape of shapes) {
      const shares = counted((x, y) => turns(shape, x, y) !== 0, 20, 20, 64);
      expect(furthest(cutOf(polygon(shape), PLAIN, 20, 20), shares)).toBeLessThan(9);
      // Drawn the other way round, and by a matrix, it is the same.
      const back = shape.map(([x, y]) => [x / 2, (20 - y) / 4] as const).reverse();
      expect(furthest(cutOf(polygon(back), [2, 0, 0, -4, 0, 20], 20, 20), shares)).toBeLessThan(9);
    }
  });

  it('follows a curve, and closes a shape that is left open', () => {
    const k = 0.5522847;
    const circle = (to: Pen) => {
      to.moveTo(19, 10);
      to.bezierCurveTo(19, 10 + 9 * k, 10 + 9 * k, 19, 10, 19);
      to.bezierCurveTo(10 - 9 * k, 19, 1, 10 + 9 * k, 1, 10);
      to.bezierCurveTo(1, 10 - 9 * k, 10 - 9 * k, 1, 10, 1);
    };
    // A quarter is missing: the line that closes it cuts it off.
    const inside = (x: number, y: number) => Math.hypot(x - 10, y - 10) < 9 && !(x > 10 && y < 10 && y < x - 9);
    expect(furthest(cutOf(circle, PLAIN, 20, 20), counted(inside, 20, 20, 64))).toBeLessThan(16);
  });

  it('goes by the rule for shapes in shapes', () => {
    const square = (from: number, to: number, back = false): Point[] => {
      const round: Point[] = [
        [from, from],
        [to, from],
        [to, to],
        [from, to],
      ];
      return back ? round.reverse() : round;
    };
    const middle = (...of: Parameters<typeof cutOf>) => cutOf(...of).kept[5 * 10 + 5];
    const [alike, against] = [polygon(square(0, 10), square(3, 8)), polygon(square(0, 10), square(3, 8, true))];
    expect(middle(alike, PLAIN, 10, 10)).toBe(255);
    expect(middle(alike, PLAIN, 10, 10, true)).toBe(0);
    expect(middle(against, PLAIN, 10, 10)).toBe(0);
  });

  it('leaves nothing behind for the next clip', () => {
    const wild = polygon([
      [-3, -8],
      [40, 7.3],
      [11.2, 44],
      [30, 2],
    ]);
    const first = cutOf(wild, PLAIN, 23, 17);
    for (const evenOdd of [true, false]) cutOf(wild, [0.7, 0.2, -0.4, 1.1, 3, -2], 31, 9, evenOdd);
    expect(cutOf(wild, PLAIN, 23, 17)).toEqual(first);
    const nothing = cutOf(() => undefined, PLAIN, 23, 17);
    expect(nothing.kept.every((v) => v === 0)).toBe(true);
    expect(bandsOf(nothing)).toEqual([]);
  });

  it('is covered with narrow boxes, and with one where that is nearly as small', () => {
    const strip = (size: number) =>
      cutOf(
        polygon([
          [0, 0],
          [10, 0],
          [size + 10, size],
          [size, size],
        ]),
        PLAIN,
        size + 10,
        size,
      );
    expect(bandsOf(strip(64))).toEqual([{ x: 0, y: 0, width: 74, height: 64 }]);
    const boxes = bandsOf(strip(1024));
    expect(boxes.length).toBeGreaterThan(4);
    expect(boxes.reduce((sum, { width, height }) => sum + width * height, 0)).toBeLessThan((1024 * 1024) / 4);
    expect(boxes.reduce((y, box) => (expect(box.y).toBe(y), y + box.height), 0)).toBe(1024);
  });
});
