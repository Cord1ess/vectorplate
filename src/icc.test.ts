import { around, TABLE_SIZE } from './color.js';
import { pressTable, readPressProfile } from './icc.js';
import { pressProfile } from './testing/fixtures.js';

/** Sixteen ink mixes, K fastest: `light` gives how light each prints, 0–255. Their colour is neutral. */
const printed = (light: (mix: number) => number) => Array.from({ length: 16 }, (_, i) => [light(i), 128, 128]).flat();
/** The plain way back on two steps, red slowest: full red takes no cyan, and so on. No black. */
const plain = Uint8Array.from(Array.from({ length: 8 }, (_, i) => [i & 4 ? 0 : 255, i & 2 ? 0 : 255, i & 1 ? 0 : 255, 0]).flat());

describe('a press table', () => {
  // Two steps per ink: paper is white, black ink is black, any other ink is one mid grey.
  const press = pressTable('made up', Uint8Array.from(printed((i) => (i === 0 ? 255 : i % 2 ? 0 : 128))), plain);

  it('shows paper as white and blends between its steps', () => {
    expect(press.name).toBe('made up');
    expect(press.toRgb([0, 0, 0, 0]).map(Math.round)).toEqual([255, 255, 255]);
    const [full] = press.toRgb([1, 0, 0, 0]);
    const [half] = press.toRgb([0.5, 0, 0, 0]);
    expect(full).toBeGreaterThan(100);
    expect(full).toBeLessThan(140);
    expect(half).toBeGreaterThan(full + 30);
    expect(half).toBeLessThan(225);
  });
  it('reads its inks in the order C, M, Y, K', () => {
    // Only black, the fastest, darkens this one.
    const blackOnly = pressTable('made up', Uint8Array.from(printed((i) => (i % 2 ? 0 : 255))), plain);
    expect(Math.round(blackOnly.toRgb([1, 1, 1, 0])[0])).toBe(255);
    expect(Math.round(blackOnly.toRgb([0, 0, 0, 1])[0])).toBe(0);
  });
  it('shows the darkest mix a press is asked for as screen black', () => {
    // Every mix is the same dark grey here, so that grey is black on screen.
    const dark = pressTable('made up', Uint8Array.from(printed((i) => (i === 0 ? 255 : 40))), plain);
    expect(dark.toRgb([1, 1, 1, 1]).map(Math.round)).toEqual([0, 0, 0]);
  });
  it('works out single colours of its grid as it does all of them, and all of them once many were asked for', () => {
    const made = () => pressTable('made up', Uint8Array.from(printed((i) => 255 - i * 13)), plain);
    const [one, all] = [made().colors, made().colors.whole()];
    const cellsOf = (ink: readonly [number, number, number, number]) => {
      const cells: number[] = [];
      around(ink, (cell) => void cells.push(cell));
      return cells.map((cell) => [...all.subarray(cell * 4, cell * 4 + 4)].join());
    };
    const known = one.near([0.3, 0.52, 0.11, 0.7]);
    const filled = Array.from({ length: TABLE_SIZE ** 4 }, (_, cell) => [...known.subarray(cell * 4, cell * 4 + 4)].join()).filter((v) => v !== '0,0,0,0');
    expect(filled.sort()).toEqual(cellsOf([0.3, 0.52, 0.11, 0.7]).sort());
    expect(filled).toHaveLength(16);
    for (let i = 0; i < 400; i++) one.near([(i % 17) / 17, (i % 13) / 13, (i % 11) / 11, (i % 7) / 7]);
    expect(one.near([0, 0, 0, 0])).toEqual(all);
  });
  it('gives the inks for a screen colour, red first, blended between its steps', () => {
    expect(press.toInk([1, 0, 0])).toEqual([0, 1, 1, 0]);
    expect(press.toInk([0, 0, 1])).toEqual([1, 1, 0, 0]);
    expect(press.toInk([1, 0.5, 0]).map((v) => +v.toFixed(3))).toEqual([0, 0.5, 1, 0]);
  });
});

describe('a press profile from a file', () => {
  // Paper is white and every ink prints black.
  const paper = printed((i) => (i === 0 ? 255 : 0));
  // Lab to inks: black where it is dark, magenta towards red, yellow towards yellow.
  const asked = Array.from({ length: 8 }, (_, i) => [0, i & 2 ? 255 : 0, i & 1 ? 255 : 0, i & 4 ? 0 : 255]).flat();

  it('asks its own table which inks print a screen colour', () => {
    const { toInk, toRgb } = readPressProfile(pressProfile(paper, asked));
    expect(toRgb([0, 0, 0, 0]).map(Math.round)).toEqual([255, 255, 255]);
    // White is the paper. Its a and b lie in the middle of the table.
    expect(toInk!([1, 1, 1]).map((v) => +v.toFixed(2))).toEqual([0, 0.5, 0.5, 0]);
    // Screen black is the darkest the press prints, which here is black itself.
    expect(toInk!([0, 0, 0])[3]).toBeGreaterThan(0.95);
    // Red is about as light as mid grey, far towards red and far towards yellow.
    const [c, m, y, k] = toInk!([1, 0, 0]);
    expect(c).toBe(0);
    expect(m).toBeCloseTo(0.82, 1);
    expect(y).toBeCloseTo(0.77, 1);
    expect(k).toBeCloseTo(0.46, 1);
  });
  it('has no way back to inks when the file gives none', () => {
    expect(readPressProfile(pressProfile(paper)).toInk).toBeUndefined();
  });
});

describe('a damaged press profile', () => {
  it('is refused at once, also when only the table that is read later is cut off', () => {
    const whole = pressProfile(Array<number>(48).fill(200), Array<number>(32).fill(9));
    expect(() => readPressProfile(whole)).not.toThrow();
    for (const lost of [1, 20, 300]) expect(() => readPressProfile(whole.slice(0, -lost))).toThrow();
  });
  it('is refused at once when a table has other numbers of colours or steps than a press has', () => {
    const whole = pressProfile(Array<number>(48).fill(200), Array<number>(32).fill(9));
    const [toLab, toInk] = [...String.fromCharCode(...whole).matchAll(/mft1/g)].map(({ index }) => index) as [number, number];
    // Behind the kind of a table and four empty bytes: how many values go in, how many come out, and the steps of its grid.
    for (const [at, value] of [
      [toLab + 8, 3],
      [toLab + 9, 4],
      [toLab + 10, 1],
      [toLab + 10, 0],
      [toInk + 8, 4],
      [toInk + 9, 3],
      [toInk + 10, 1],
    ] as const) {
      const odd = whole.slice();
      odd[at] = value;
      expect(() => readPressProfile(odd), `${at - toLab} ${value}`).toThrow('of another kind');
    }
  });
});
