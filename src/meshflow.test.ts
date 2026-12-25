import { painter } from './plainloops.js';
import { paintPatches, PatchList } from './mesh.js';
import { inside, meshSlopes, weights, type GridPatch } from './meshflow.js';

const straight = (x0: number, y0: number, x1: number, y1: number) => [
  x0,
  y0,
  x0 + (x1 - x0) / 3,
  y0 + (y1 - y0) / 3,
  x1 - (x1 - x0) / 3,
  y1 - (y1 - y0) / 3,
  x1,
  y1,
];

/** A row of patches 90 high: between `cyan[i]` at `x[i]` and the next, the same at the bottom and the top. */
const band = (cyan: number[], x = cyan.map((_, i) => i * 30)): GridPatch[] =>
  cyan.slice(1).map((next, i) => {
    const [a, b, here] = [x[i]!, x[i + 1]!, cyan[i]!];
    return {
      column: i,
      row: 0,
      edges: [straight(a, 0, b, 0), straight(b, 0, b, 90), straight(a, 90, b, 90), straight(a, 0, a, 90)],
      colors: Float64Array.from([here, next, next, here].flatMap((ink) => [ink, 0, 0, 0])),
      opacities: new Float64Array(4).fill(1),
    };
  });

/** The cyan of a patch at u, v. */
const cyanAt = (patches: GridPatch[], index: number, u: number, v = 0.5) => {
  const c = patches[index]!.colors;
  return inside(c[0]!, c[4]!, c[8]!, c[12]!, meshSlopes(patches)![index]!, 0, weights(u), weights(v));
};

describe('how colours run through a mesh', () => {
  it('lets a fade to nothing run out as a parabola', () => {
    const patches = band([1, 0, 0]);
    for (const t of [0.125, 0.25, 0.5, 0.75, 0.875]) expect(cyanAt(patches, 0, t)).toBeCloseTo((1 - t) ** 2, 6);
    expect(cyanAt(patches, 1, 0.5)).toBe(0);
  });

  it('passes a point without a kink, at the pace its two sides share', () => {
    // Twice as far and three times the ink on the second side.
    const patches = band([0, 0.2, 0.8], [0, 30, 90]);
    const h = 1e-4;
    const before = (cyanAt(patches, 0, 1) - cyanAt(patches, 0, 1 - h)) / (30 * h);
    const after = (cyanAt(patches, 1, h) - cyanAt(patches, 1, 0)) / (60 * h);
    expect(before).toBeCloseTo((0.2 / 30 + 0.6 / 60) / 2, 4);
    expect(after).toBeCloseTo(before, 4);
  });

  it('is flat at a highest or lowest point and never overshoots', () => {
    const patches = band([0.1, 0.9, 0.88, 0.2, 0.2, 0.21, 1]);
    for (let i = 0; i < patches.length; i++) {
      const ends = [patches[i]!.colors[0]!, patches[i]!.colors[4]!];
      for (let u = 0; u <= 1; u += 0.05) {
        expect(cyanAt(patches, i, u)).toBeGreaterThanOrEqual(Math.min(...ends) - 1e-6);
        expect(cyanAt(patches, i, u)).toBeLessThanOrEqual(Math.max(...ends) + 1e-6);
      }
    }
    expect(cyanAt(patches, 0, 0.99)).toBeCloseTo(0.9, 3);
  });

  it('runs straight where a mesh is a single patch, and keeps nothing for one colour', () => {
    expect(cyanAt(band([0, 1]), 0, 0.25)).toBeCloseTo(0.25, 6);
    expect(meshSlopes(band([0.5, 0.5, 0.5]))).toBeUndefined();
  });

  it('paints the same curve whether a patch is kept whole or cut', () => {
    const patches = band([1, 0, 0], [0, 90, 180]);
    const slopes = meshSlopes(patches)!;
    const row = (bottom: readonly number[]) => {
      const list = new PatchList();
      const [first] = patches;
      list.add([bottom, first!.edges[1], first!.edges[2], first!.edges[3]], first!.colors, first!.opacities, slopes[0]);
      const { patches: data, ...rest } = list.finish();
      const out = { cmy: new Uint8ClampedArray(90 * 90 * 4), k: new Uint8ClampedArray(90 * 90 * 4), width: 90, height: 90 };
      paintPatches(data, [1, 0, 0, 1, 0, 0], { x: 0, y: 0, width: 90, height: 90 }, painter(out), false, rest);
      return { count: list.count, cyan: [5, 20, 45, 70].map((x) => 255 - out.cmy[(80 * 90 + x) * 4]!) };
    };
    const whole = row(patches[0]!.edges[0]);
    // An anchor half way along that lies off the line, so the patch is cut.
    const cut = row([0, 0, 15, 0, 30, -4, 45, -4, 60, -4, 75, 0, 90, 0]);
    expect(whole.count).toBe(1);
    expect(cut.count).toBe(2);
    [5, 20, 45, 70].forEach((x, i) => {
      const wanted = 255 * (1 - (x + 0.5) / 90) ** 2;
      expect(Math.abs(whole.cyan[i]! - wanted)).toBeLessThan(2.5);
      expect(Math.abs(cut.cyan[i]! - wanted)).toBeLessThan(2.5);
    });
  });
});
