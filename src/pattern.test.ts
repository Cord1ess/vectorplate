import { patternMatrix, tileOf } from './pattern.js';
import { Geometry, type PathNode } from './scene.js';

const near = (m: readonly number[]) => m.map((v) => Math.round(v * 1000) / 1000 + 0);
const shape = (bounds: [number, number, number, number]): PathNode => ({
  type: 'path',
  outlines: [],
  bounds,
  evenOdd: false,
  fillOverprint: false,
  opacity: 1,
  blend: 'source-over',
});

describe('patternMatrix', () => {
  it('uses the matrix alone, as current versions write a pattern', () => {
    expect(patternMatrix([0, 0, 1, 1, 0, 0, 0, 0, 0, 2.5, 0, 0, -2.5, 30, 400])).toMatchObject({ matrix: near([2.5, 0, 0, -2.5, 30, 400]), odd: false });
  });

  it('scales, turns and moves the tile before the matrix, as older versions do', () => {
    const placed = patternMatrix([10, 20, 2, 3, 90, 0, 0, 0, 0, 1, 0, 0, 1, 100, 0]);
    // A quarter turn: the tile's x runs up the page, twice as long, and its y to the left, three times.
    expect(near(placed!.matrix)).toEqual([0, 2, -3, 0, 110, 20]);
    expect(placed!.odd).toBe(false);
  });

  it('says when a pattern is mirrored or slanted the old way, which it does not follow', () => {
    expect(patternMatrix([0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0])!.odd).toBe(true);
    expect(patternMatrix([0, 0, 1, 1, 0, 0, 0, 0.5, 0, 1, 0, 0, 1, 0, 0])!.odd).toBe(true);
  });

  it('makes nothing of numbers that are missing or not numbers', () => {
    expect(patternMatrix([0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0])).toBeUndefined();
    expect(patternMatrix([0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, NaN])).toBeUndefined();
  });
});

describe('tileOf', () => {
  it('keeps art that stays inside the tile as it is', () => {
    const tile = tileOf([shape([1, 1, 9, 9])], [0, 0, 10, 10], new Geometry());
    expect(tile).toMatchObject({ box: [0, 0, 10, 10], art: { bounds: [1, 1, 9, 9] } });
    expect(tile!.art.clip).toBeUndefined();
  });

  it('cuts art that reaches past the tile to the tile’s box', () => {
    const geometry = new Geometry();
    const tile = tileOf([shape([-5, 2, 30, 8])], [0, 0, 10, 10], geometry);
    expect(tile!.art).toMatchObject({ bounds: [0, 2, 10, 8], clip: { bounds: [0, 0, 10, 10], evenOdd: false } });
    expect(geometry.verbCount).toBe(5);
  });

  it('makes no tile of a box without a size', () => {
    expect(tileOf([shape([0, 0, 5, 5])], [0, 0, 0, 10], new Geometry())).toBeUndefined();
  });
});
