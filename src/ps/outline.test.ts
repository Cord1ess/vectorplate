import { CLOSE, CURVE, LINE, MOVE, type Matrix } from '../scene.js';
import { flattened, reversed, strokeOutline, type Pen } from './outline.js';
import type { Segment } from './state.js';

const SAME: Matrix = [1, 0, 0, 1, 0, 0];
const pen = (over: Partial<Pen> = {}): Pen => ({ width: 4, cap: 0, join: 0, miter: 10, dash: [], dashOffset: 0, ...over });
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
    // A line that stays in one place is a dot with round ends and nothing otherwise. A move alone is no line.
    const spot: Segment[] = [
      [MOVE, 5, 5],
      [LINE, 5, 5],
    ];
    expect(corners(strokeOutline(spot, pen({ cap: 1 }), SAME, SAME))).toEqual(['dot']);
    expect(strokeOutline(spot, pen(), SAME, SAME)).toEqual([]);
    expect(strokeOutline([[MOVE, 5, 5]], pen({ cap: 1 }), SAME, SAME)).toEqual([]);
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

  it('cuts a line into its dashes, each with ends of its own', () => {
    const boxes = (over: Partial<Pen>, path = line) =>
      corners(strokeOutline(path, pen(over), SAME, SAME)).map((piece) => (typeof piece === 'string' ? piece : [piece[0]![0], piece[2]![0]]));
    expect(boxes({ dash: [4, 2] })).toEqual([
      [0, 4],
      [6, 10],
    ]);
    // Started partway into the first dash, and an odd number of lengths, which swaps lines and gaps.
    expect(boxes({ dash: [4, 2], dashOffset: 3 })).toEqual([
      [0, 1],
      [3, 7],
      [9, 10],
    ]);
    expect(boxes({ dash: [3] })).toEqual([
      [0, 3],
      [6, 9],
    ]);
    // A dash of no length is a dot under a round pen. Lengths that lead nowhere leave the line whole.
    expect(boxes({ dash: [0, 5], cap: 1 }).filter((piece) => piece === 'dot')).toHaveLength(6);
    expect(boxes({ dash: [0, 0] })).toEqual([[0, 10]]);
    // A dash goes round a corner in one piece.
    expect(corners(strokeOutline(corner, pen({ dash: [15, 5] }), SAME, SAME))).toHaveLength(3);
  });
});

describe('a path made anew', () => {
  const curve: Segment[] = [
    [MOVE, 0, 0],
    [LINE, 10, 0],
    [CURVE, 20, 0, 30, 10, 30, 20],
  ];

  it('is laid flat with pieces that stay close to the curve', () => {
    const flat = flattened([...curve, [CLOSE], [LINE, 5, 5]]);
    expect(flat.every(([verb]) => verb !== CURVE)).toBe(true);
    expect(flat.length).toBeGreaterThan(20);
    // What follows a closed subpath without a move goes on from its start.
    expect(flat.slice(-3)).toEqual([[CLOSE], [MOVE, 0, 0], [LINE, 5, 5]]);
  });

  it('is turned round subpath by subpath', () => {
    expect(reversed([...curve, [MOVE, 1, 1], [LINE, 2, 2], [LINE, 3, 1], [CLOSE], [MOVE, 9, 9]])).toEqual([
      [MOVE, 30, 20],
      [CURVE, 30, 10, 20, 0, 10, 0],
      [LINE, 0, 0],
      [MOVE, 3, 1],
      [LINE, 2, 2],
      [LINE, 1, 1],
      [CLOSE],
    ]);
  });
});
