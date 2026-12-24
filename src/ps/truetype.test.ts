import { CLOSE, CURVE, LINE, MOVE } from '../scene.js';
import { trueType, trueTypeGlyph } from '../testing/fonts.js';
import { TrueType } from './truetype.js';

const none = () => undefined;
const rounded = (path: readonly (readonly number[])[]) => path.map((segment) => segment.map((v) => Math.round(v * 1e6) / 1e6));

describe('TrueType letters', () => {
  const box = {
    advance: 600,
    contours: [
      [
        [0, 0],
        [500, 0],
        [500, 700],
        [0, 700],
      ] as const,
    ].map((ring) => [...ring]),
  };

  it('reads a letter drawn with straight lines, in ems, and how far the pen moves after it', () => {
    const font = new TrueType([trueType([{ advance: 250 }, box])]);
    expect(font.advance(1)).toBe(0.6);
    expect(rounded(font.outline(1, none))).toEqual([[MOVE, 0, 0], [LINE, 0.5, 0], [LINE, 0.5, 0.7], [LINE, 0, 0.7], [LINE, 0, 0], [CLOSE]]);
    // A space has no shape, and a letter past the end of the list moves the pen like the last one.
    expect(font.outline(0, none)).toEqual([]);
    expect(font.advance(7)).toBe(0.6);
  });

  it('turns points that only pull the outline into curves, with the points between two of them filled in', () => {
    const drop = {
      advance: 500,
      contours: [
        [
          [0, 0],
          [300, 0, false],
          [300, 300, false],
          [0, 300],
        ] as const,
      ].map((ring) => [...ring]),
    };
    const path = rounded(new TrueType([trueType([drop])]).outline(0, none));
    expect(path).toEqual([
      [MOVE, 0, 0],
      // To the point halfway between the two that pull, then on to the last point.
      [CURVE, 0.2, 0, 0.3, 0.05, 0.3, 0.15],
      [CURVE, 0.3, 0.25, 0.2, 0.3, 0, 0.3],
      [LINE, 0, 0],
      [CLOSE],
    ]);
  });

  it('builds a letter out of other letters, each moved to its place', () => {
    const font = new TrueType([
      trueType([
        box,
        {
          advance: 600,
          parts: [
            [0, 0, 0],
            [0, 1000, 100],
          ],
        },
      ]),
    ]);
    const path = rounded(font.outline(1, none));
    expect(path.filter(([verb]) => verb === MOVE)).toEqual([
      [MOVE, 0, 0],
      [MOVE, 1, 0.1],
    ]);
    expect(path).toHaveLength(12);
  });

  it('takes a letter that was handed over apart from the font’s own table', () => {
    const font = new TrueType([trueType([box], true)]);
    expect(font.outline(0, none)).toEqual([]);
    expect(font.outline(0, () => trueTypeGlyph(box))).toHaveLength(6);
  });

  it('drops the byte that pads a string of odd length, and refuses data that is not a font', () => {
    const data = trueType([box]);
    const [first, second] = [data.subarray(0, 100), data.subarray(100)];
    expect(new TrueType([Uint8Array.from([...first, 0]), second]).advance(0)).toBe(0.6);
    expect(() => new TrueType([Uint8Array.of(1, 2, 3, 4)])).toThrow(RangeError);
  });
});
