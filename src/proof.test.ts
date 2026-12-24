import { lookUp } from './color.js';
import { startKernel } from './kernel.js';
import { pressColors } from './press.js';
import { inkAt, proofInKernel, proofPixels, type ProofOptions } from './proof.js';
import type { Channels } from './scene.js';
import { measure } from './summary.js';
import { noise } from './testing/fixtures.js';

const kernel = startKernel()!;
const table = pressColors();
const all: ProofOptions = { plates: [] };
const spots: Channels[] = [
  [0, 0.6, 1, 0],
  [1, 0.2, 0, 0.1],
  [0, 0, 0, 0.5],
  [0.3, 0, 0.9, 0],
];

/** Plates of chance with runs of one colour in them, bare paper, solid ink and thin edges. Longer than what goes through the kernel at once. */
function plates(count: number, howMany: number): [Uint8ClampedArray, ...Uint8ClampedArray[]] {
  const chance = noise(count * 4 * howMany);
  return Array.from({ length: howMany }, (_, plate) => {
    const pixels = new Uint8ClampedArray(chance.subarray(plate * count * 4, (plate + 1) * count * 4));
    for (let i = 0; i < count; i++) {
      const kind = (i >> 3) % 5;
      if (kind === 0) pixels.fill(0, i * 4, i * 4 + 4);
      else if (kind < 3) pixels[i * 4 + 3] = 255;
      else if (kind === 3 && i & 7) pixels.copyWithin(i * 4, i * 4 - 4, i * 4);
    }
    return pixels;
  }) as [Uint8ClampedArray, ...Uint8ClampedArray[]];
}
const worst = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0);

describe('the colours of plates on screen', () => {
  const both = (options: ProofOptions, named: Channels[] = []) => {
    const from = plates(20_100, 2 + Math.ceil(named.length / 3));
    // A place that no named ink has is never painted, so it keeps the light of paper.
    if (named.length % 3) for (let i = 0; i < 20_100; i++) from.at(-1)!.fill(255, i * 4 + (named.length % 3), i * 4 + 3);
    const [quick, plain] = [from.map((plate) => plate.slice()) as typeof from, from.map((plate) => plate.slice())];
    proofInKernel(kernel, quick, 201, table, named, options);
    proofPixels(plain, table, named, options);
    return { from, quick: quick[0]!, plain: plain[0]! };
  };

  it('come out of the kernel as the plain way has them', () => {
    const some = [true, false, true, true, false, true, true, false];
    for (const options of [all, { plates: some }, { plates: [], inkLimit: 180 }, { plates: some, inkLimit: 90 }]) {
      for (const named of [[], spots.slice(0, 2), spots]) {
        const { quick, plain } = both(options, named);
        expect(worst(quick, plain)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('are those of the press for the ink that is there', () => {
    const { from, quick } = both(all);
    for (let i = 0; i < 20_100; i += 37) {
      const want = lookUp(table, inkAt(from[0]!, from[1], i * 4));
      expect(worst(quick.subarray(i * 4, i * 4 + 4), [...want, 255])).toBeLessThanOrEqual(1);
    }
  });

  it('leave bare paper white, and hidden inks out', () => {
    type Two = [Uint8ClampedArray, Uint8ClampedArray];
    const paper = (): Two => [new Uint8ClampedArray(8), new Uint8ClampedArray(8)];
    const cyan = (): Two => [Uint8ClampedArray.of(0, 255, 255, 255, 255, 255, 255, 255), new Uint8ClampedArray(8)];
    for (const [pixels, shown] of [
      [paper(), []],
      [cyan(), [false, true, true, true]],
    ] as const) {
      proofInKernel(kernel, pixels, 2, table, [], { plates: shown });
      expect([...pixels[0]!]).toEqual(Array(8).fill(255));
    }
  });

  it('are measured in the same go as they are by themselves', () => {
    for (const [width, height, margin] of [
      [201, 100, 0],
      [67, 300, 12],
      [20_100, 1, 5],
    ] as const) {
      for (const canvases of [0, 2]) {
        const from = plates(width * height, 2 + canvases);
        // Art that does not reach the edges, to see where it begins and ends.
        for (const plate of from)
          for (let i = 0; i < width * height; i++) if (i % width < margin || i % width >= width - margin * 2) plate.fill(255, i * 4, i * 4 + 4);
        const want = measure(from, width, height);
        const looks = spots.concat(spots).slice(0, canvases * 3);
        expect(proofInKernel(kernel, from, width, table, looks, all, { x: 0, y: 0, width, height })).toEqual(want);
      }
    }
    const paper: [Uint8ClampedArray, Uint8ClampedArray] = [new Uint8ClampedArray(48).fill(255), new Uint8ClampedArray(48)];
    expect(proofInKernel(kernel, paper, 4, table, [], all, { x: 0, y: 0, width: 4, height: 3 })).toEqual({ coverage: { max: 0, heavy: 0 } });
  });

  it('come out the same from the part of a page that is not bare', () => {
    const [width, height, place] = [60, 40, { x: 7, y: 11, width: 60, height: 40 }];
    const [w, h] = [31, 20];
    const part = plates(w * h, 3);
    const bare = new Uint8ClampedArray(w * h * 4);
    const page = part.map((plate, p) => {
      const whole = new Uint8ClampedArray(width * height * 4);
      if (p !== 1) for (let y = 0; y < h; y++) whole.set(plate.subarray(y * w * 4, (y + 1) * w * 4), ((y + place.y) * width + place.x) * 4);
      return whole;
    }) as typeof part;
    const want = measure(page, width, height);
    const [with0, without] = [part.map((plate, p) => (p === 1 ? bare : plate.slice())) as typeof part, part[0].slice()];
    proofInKernel(kernel, with0, w, table, spots.slice(0, 3), all);
    expect(proofInKernel(kernel, [without, undefined, part[2]], w, table, spots.slice(0, 3), all, place)).toEqual(want);
    expect(without).toEqual(with0[0]);
  });
});
