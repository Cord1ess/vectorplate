import { Cff } from './cff.js';
import { CLOSE, CURVE, LINE, MOVE } from './scene.js';
import { cffTable } from './testing/fonts.js';

const table = (...args: Parameters<typeof cffTable>) => new Cff(Uint8Array.from(cffTable(...args)));
/** The outline in thousandths of an em, as the programs are written. */
const drawn = (font: Cff, glyph: number) => font.outline(glyph).map(([verb, ...xy]) => [verb, ...xy.map((v) => Math.round(v * 1000))]);
const one = (program: string) => drawn(table([program]), 0);

describe('letters of a CFF font', () => {
  it('draws lines, with the width of the letter before the first move left out', () => {
    expect(one('50 100 200 rmoveto 300 400 -300 hlineto endchar')).toEqual([[MOVE, 100, 200], [LINE, 400, 200], [LINE, 400, 600], [LINE, 100, 600], [CLOSE]]);
  });

  it('draws every shorthand for curves', () => {
    expect(one('0 hmoveto 10 20 30 40 50 60 7 8 rcurveline endchar')).toEqual([[MOVE, 0, 0], [CURVE, 10, 20, 40, 60, 90, 120], [LINE, 97, 128], [CLOSE]]);
    expect(one('0 hmoveto 7 8 10 20 30 40 50 60 rlinecurve endchar')).toEqual([[MOVE, 0, 0], [LINE, 7, 8], [CURVE, 17, 28, 47, 68, 97, 128], [CLOSE]]);
    // Along one axis at both ends; the first number, when there is one too many, is a step aside.
    expect(one('0 hmoveto 5 10 20 30 40 hhcurveto endchar')).toEqual([[MOVE, 0, 0], [CURVE, 10, 5, 30, 35, 70, 35], [CLOSE]]);
    expect(one('0 hmoveto 5 10 20 30 40 vvcurveto endchar')).toEqual([[MOVE, 0, 0], [CURVE, 5, 10, 25, 40, 25, 80], [CLOSE]]);
    // In turns, and the last one at a slant.
    expect(one('0 hmoveto 10 20 30 40 10 20 30 40 5 hvcurveto endchar')).toEqual([
      [MOVE, 0, 0],
      [CURVE, 10, 0, 30, 30, 30, 70],
      [CURVE, 30, 80, 50, 110, 90, 115],
      [CLOSE],
    ]);
    expect(one('0 hmoveto 10 20 30 40 5 vhcurveto endchar')).toEqual([[MOVE, 0, 0], [CURVE, 0, 10, 20, 40, 60, 45], [CLOSE]]);
  });

  it('draws shallow bows as two curves', () => {
    const ends = (program: string) => one(`0 hmoveto ${program} endchar`).slice(1, 3);
    expect(ends('10 20 5 30 30 20 10 hflex')).toEqual([
      [CURVE, 10, 0, 30, 5, 60, 5],
      [CURVE, 90, 5, 110, 0, 120, 0],
    ]);
    expect(ends('10 1 20 5 30 30 20 -2 10 hflex1')).toEqual([
      [CURVE, 10, 1, 30, 6, 60, 6],
      [CURVE, 90, 6, 110, 4, 120, 0],
    ]);
    expect(ends('10 1 20 5 30 0 30 0 20 -5 10 flex1')).toEqual([
      [CURVE, 10, 1, 30, 6, 60, 6],
      [CURVE, 90, 6, 110, 1, 120, 0],
    ]);
    expect(ends('10 1 20 5 30 0 30 0 20 -5 10 -1 50 flex')).toEqual([
      [CURVE, 10, 1, 30, 6, 60, 6],
      [CURVE, 90, 6, 110, 1, 120, 0],
    ]);
  });

  it('steps over hints and the mask behind them, which is as long as the hints are many', () => {
    // Nine hints, the last four of them named by the mask alone, need two bytes. Read as commands these would end the letter.
    const program = '0 1 2 3 4 5 6 7 8 9 hstemhm 0 1 2 3 4 5 6 7 hintmask #0e #0e 10 20 rmoveto 30 hlineto endchar';
    expect(one(program)).toEqual([[MOVE, 10, 20], [LINE, 40, 20], [CLOSE]]);
  });

  it('calls the pieces the letters share, and those of the part of the font a letter is in', () => {
    const programs = ['10 20 rmoveto -107 callgsubr endchar', '10 20 rmoveto -107 callsubr endchar'];
    const [shared, own] = [['30 hlineto return'], ['40 vlineto return']];
    for (const font of [table(programs, { shared, own }), table(programs, { shared, own, parts: [0, 1] })]) {
      expect(drawn(font, 0)).toEqual([[MOVE, 10, 20], [LINE, 40, 20], [CLOSE]]);
      expect(drawn(font, 1)).toEqual([[MOVE, 10, 20], [LINE, 10, 60], [CLOSE]]);
    }
  });

  it('knows each letter after one look at its program, however often it is used', () => {
    const font = table(['endchar', '60 0 hmoveto 30 hlineto endchar']);
    const outline = font.outline(1);
    expect(font.advance(1)).toBeCloseTo(0.06);
    expect(font.outline(1)).toBe(outline);
  });

  it('does not run for ever on a damaged font', () => {
    expect(one('0 hmoveto -107 callsubr endchar')).toEqual([[MOVE, 0, 0], [CLOSE]]);
    const looped = table(['0 hmoveto -107 callsubr endchar'], { own: ['-107 callsubr -107 callsubr return'] });
    expect(drawn(looped, 0)).toEqual([[MOVE, 0, 0], [CLOSE]]);
    expect(() => new Cff(new Uint8Array(20))).toThrow(RangeError);
  });
});
