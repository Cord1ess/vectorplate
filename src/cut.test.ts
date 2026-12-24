import { bandsOf, cutOf, trim } from './cut.js';

describe('the pixels inside a clip', () => {
  /** A canvas on which a shape was filled, from how solid each pixel is. */
  const filled = (...rows: number[][]) => Uint8ClampedArray.from(rows.flat().flatMap((alpha) => [0, 0, 0, alpha]));

  it('counts a pixel half inside as inside, and knows where each row starts and ends', () => {
    const cut = cutOf(filled([0, 60, 255, 0], [0, 0, 0, 0], [128, 0, 0, 1]), 4, 3);
    expect([...cut.kept]).toEqual([0, 120, 255, 0, 0, 0, 0, 0, 255, 0, 0, 2]);
    expect([...cut.rows]).toEqual([1, 3, 4, 0, 0, 4]);
  });

  it('trims what was painted to them', () => {
    const cut = cutOf(filled([0, 51, 255], [255, 0, 255]), 3, 2);
    // Outside the ends of a row nothing is painted.
    const painted = filled([0, 255, 200], [100, 90, 80]);
    trim(painted, cut);
    expect([...painted].filter((_, i) => i % 4 === 3)).toEqual([0, 102, 200, 100, 0, 80]);
  });

  it('covers a slanted strip with narrow boxes, and leaves out rows with nothing', () => {
    const size = 96;
    const strip = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (x === y && y < 64 ? 255 : 0)));
    expect(bandsOf(cutOf(filled(...strip), size, size))).toEqual([
      { x: 0, y: 0, width: 32, height: 32 },
      { x: 32, y: 32, width: 32, height: 32 },
    ]);
  });
});
