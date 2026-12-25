import { lookUp } from './color.js';
import { Heap } from './heap.js';
import { inkAt, measure, proofPixels } from './plainloops.js';
import { pressColors } from './press.js';
import type { ProofOptions } from './proof.js';
import type { Channels } from './scene.js';
import { boxOf, coverageOf, totalsFor } from './summary.js';
import { noise } from './testing/fixtures.js';

const table = pressColors.whole();
const all: ProofOptions = { plates: [] };
const spots: Channels[] = [
  [0, 0.6, 1, 0],
  [1, 0.2, 0, 0.1],
  [0, 0, 0, 0.5],
  [0.3, 0, 0.9, 0],
];
const [WIDTH, HEIGHT] = [67, 60];
const COUNT = WIDTH * HEIGHT;

/** Solid plates of chance with runs of one colour, bare paper and full ink in them. */
function plates(howMany: number): Uint8ClampedArray[] {
  const chance = noise(COUNT * 4 * howMany);
  return Array.from({ length: howMany }, (_, plate) => {
    const pixels = new Uint8ClampedArray(chance.subarray(plate * COUNT * 4, (plate + 1) * COUNT * 4));
    for (let i = 0; i < COUNT; i++) {
      const kind = (i >> 3) % 5;
      if (kind === 0) pixels.fill(255, i * 4, i * 4 + 4);
      else if (kind === 3 && i & 7) pixels.copyWithin(i * 4, i * 4 - 4, i * 4);
      if (plate === 1) pixels.fill(pixels[i * 4]!, i * 4, i * 4 + 3);
      pixels[i * 4 + 3] = 255;
    }
    return pixels;
  });
}
const heap = new Heap();
const { calls } = heap;
calls.useColors(put(table), heap.take(37376));
function put(bytes: ArrayLike<number>): number {
  const at = heap.take(bytes.length);
  heap.u8.set(bytes, at);
  return at;
}
/** The same plates as the kernel keeps them: black beside the first three inks, each page of named inks by itself. */
const pages = ([cmy, k, ...named]: Uint8ClampedArray[]): number[] => [
  put(cmy!.map((v, i) => (i % 4 === 3 ? k![i - 3]! : v))),
  ...named.map((plate) => put(plate)),
];

const worst = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0);

describe('the colours of plates on screen', () => {
  const both = (options: ProofOptions, named: Channels[] = []) => {
    const from = plates(2 + Math.ceil(named.length / 3));
    // A place that no named ink has is never painted, so it keeps the light of paper.
    if (named.length % 3) for (let i = 0; i < COUNT; i++) from.at(-1)!.fill(255, i * 4 + (named.length % 3), i * 4 + 3);
    const places = pages(from);
    const to = heap.take(COUNT * 4);
    const shown = [0, 1, 2, 3].reduce((bits, plate) => (options.plates[plate] === false ? bits : bits | (255 << (plate * 8))), 0);
    calls.onto(places[0]!, WIDTH, 0, 0, 0, WIDTH, HEIGHT);
    if (named.length || options.inkLimit) {
      const [list, looks] = [heap.take(places.length * 4), heap.take(places.length * 48)];
      heap.i32.set(places, list >> 2);
      heap.f32.fill(0, looks >> 2, (looks >> 2) + places.length * 12);
      named.forEach((look, i) => options.plates[4 + i] !== false && heap.f32.set(look, (looks >> 2) + i * 4));
      calls.showNamed(list, places.length, WIDTH, to, 0, 0, WIDTH, HEIGHT, shown, looks, options.inkLimit ?? 0);
    } else calls.show(to, 0, 0, WIDTH, HEIGHT, shown);
    const quick = heap.u8.slice(to, to + COUNT * 4);
    const plain = from.map((plate) => plate.slice());
    proofPixels(plain, table, named, options);
    return { from, quick, plain: plain[0]! };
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
    for (let i = 0; i < COUNT; i += 37) {
      const want = lookUp(table, inkAt(from[0]!, from[1], i * 4));
      expect(worst(quick.subarray(i * 4, i * 4 + 4), [...want, 255])).toBeLessThanOrEqual(1);
    }
  });

  it('are measured as they are without it', () => {
    for (const [margin, named] of [
      [0, 0],
      [12, 2],
    ] as const) {
      const from = plates(2 + named);
      // Art that does not reach the edges, to see where it begins and ends.
      for (const plate of from) for (let i = 0; i < COUNT; i++) if (i % WIDTH < margin || i % WIDTH >= WIDTH - margin * 2) plate.fill(255, i * 4, i * 4 + 4);
      const places = pages(from);
      const [list, totals, box] = [heap.take(places.length * 4), heap.take(totalsFor(named) * 4), heap.take(16)];
      heap.i32.set(places, list >> 2);
      heap.u32.fill(0, totals >> 2, (totals >> 2) + totalsFor(named));
      calls.countInk(list, places.length, WIDTH, HEIGHT, totals, box);
      const [x0, x1, y0, y1] = heap.i32.slice(box >> 2, (box >> 2) + 4) as unknown as [number, number, number, number];
      const coverage = coverageOf(heap.u32.slice(totals >> 2, (totals >> 2) + totalsFor(named)));
      expect({ coverage, art: boxOf(x0, x1, y0, y1, WIDTH, HEIGHT) }).toEqual(measure(from, WIDTH, HEIGHT));
    }
  });
});
