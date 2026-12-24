import { CLOSE, CURVE, LINE, MOVE, type Matrix } from '../scene.js';
import { strokeOutline, type Pen } from './outline.js';
import type { Segment } from './state.js';

const SAME: Matrix = [1, 0, 0, 1, 0, 0];
const pen = (over: Partial<Pen> = {}): Pen => ({ width: 4, cap: 0, join: 0, miter: 10, ...over });
/** Each piece of an outline as its corners, and whether it is a round dot. */
const pieces = (outline: readonly Segment[]) => {
  const all: { corners: number[][]; round: boolean }[] = [];
  for (const [verb, ...xy] of outline) {
    if (verb === MOVE) all.push({ corners: [], round: false });
    if (verb === MOVE || verb === LINE) all.at(-1)!.corners.push(xy.map((v) => Math.round(v * 1000) / 1000 + 0));
    if (verb === CURVE) all.at(-1)!.round = true;
  }
  return all;
};
const corners = (outline: readonly Segment[]) => pieces(outline).map((piece) => (piece.round ? 'dot' : piece.corners));
const turns = (corners: readonly number[][]) =>
  corners.reduce((sum, [x, y], i) => sum + x! * corners[(i + 1) % corners.length]![1]! - corners[(i + 1) % corners.length]![0]! * y!, 0);
const line: Segment[] = [
  [MOVE, 0, 0],
  [LINE, 10, 0],
];
const corner: Segment[] = [...line, [LINE, 10, 10]];

describe('the outline of a line', () => {
  it('makes a box of a straight stretch, as wide as the line', () => {
    expect(corners(strokeOutline(line, pen(), SAME, SAME))).toEqual([
      [
        [0, -2],
        [10, -2],
        [10, 2],
        [0, 2],
      ],
    ]);
  });

  it('adds the ends: square ones reach half the width further, round ones are dots', () => {
    const square = corners(strokeOutline(line, pen({ cap: 2 }), SAME, SAME));
    expect(square).toEqual([
      [
        [-2, -2],
        [12, -2],
        [12, 2],
        [-2, 2],
      ],
    ]);
    expect(corners(strokeOutline(line, pen({ cap: 1 }), SAME, SAME))).toEqual([expect.anything(), 'dot', 'dot']);
    // A lone point is a dot with round ends and nothing otherwise.
    expect(corners(strokeOutline([[MOVE, 5, 5]], pen({ cap: 1 }), SAME, SAME))).toEqual(['dot']);
    expect(strokeOutline([[MOVE, 5, 5]], pen(), SAME, SAME)).toEqual([]);
  });

  it('fills the outside of a corner: to a point, cut off, or round', () => {
    const joined = (join: number, miter = 10) => corners(strokeOutline(corner, pen({ join, miter }), SAME, SAME))[2];
    // The line turns left, so the gap is on its right.
    expect(joined(0)).toEqual([
      [10, 0],
      [10, -2],
      [12, -2],
      [12, 0],
    ]);
    expect(joined(2)).toEqual([
      [10, 0],
      [10, -2],
      [12, 0],
    ]);
    expect(joined(1)).toBe('dot');
    // A point longer than the limit allows is cut off.
    expect(joined(0, 1.2)).toHaveLength(3);
  });

  it('runs every piece the same way round, whichever way the line turns', () => {
    const zigzag: Segment[] = [[MOVE, 0, 0], [LINE, 10, 0], [LINE, 10, 10], [LINE, 20, 10], [LINE, 20, -5], [CLOSE]];
    const all = pieces(strokeOutline(zigzag, pen(), SAME, SAME));
    // Five stretches and a corner at each of the five points.
    expect(all).toHaveLength(10);
    expect(all.every((piece) => turns(piece.corners) > 0)).toBe(true);
  });

  it('follows curves closely', () => {
    const arch: Segment[] = [
      [MOVE, 0, 0],
      [CURVE, 0, 20, 30, 20, 30, 0],
    ];
    const all = pieces(strokeOutline(arch, pen({ join: 1 }), SAME, SAME));
    expect(all.length).toBeGreaterThan(40);
    const top = Math.max(...all.flatMap((piece) => piece.corners.map(([, y]) => y!)));
    // The curve peaks at 15; the line is 2 wide on each side of it.
    expect(top).toBeGreaterThan(16.9);
    expect(top).toBeLessThan(17.1);
  });

  it('keeps the pen round in the space it was set in', () => {
    // Twice as wide as high on the page: an upright line is 8 wide there, a level one 4.
    const wide: Matrix = [2, 0, 0, 1, 0, 0];
    const back: Matrix = [0.5, 0, 0, 1, 0, 0];
    const upright: Segment[] = [
      [MOVE, 10, 0],
      [LINE, 10, 10],
    ];
    expect(corners(strokeOutline(upright, pen(), back, wide))[0]).toEqual([
      [14, 0],
      [14, 10],
      [6, 10],
      [6, 0],
    ]);
    expect(corners(strokeOutline(line, pen(), back, wide))[0]).toEqual([
      [0, -2],
      [10, -2],
      [10, 2],
      [0, 2],
    ]);
  });
});
