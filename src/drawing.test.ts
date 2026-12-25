import { TABLE_SIZE, inkTable, lookUp, rgbToCmyk, toInks } from './color.js';
import { expandStops } from './gradient.js';
import { coverageFrom, inkAt, painter } from './plainloops.js';
import { movePatches, paintPatches, PatchList } from './mesh.js';
import type { MeshPixels } from './meshrun.js';
import { css, platesFor } from './plates.js';
import { cmykToRgb, rgbToPress } from './press.js';
import type { Channels, Matrix, MeshNode, Tone } from './scene.js';
import { artBoxFrom, usedColors } from './summary.js';
import { parsePgf } from './pgf.js';
import { pattern, patternPaint, pgf, square, symbol, symbolInstance } from './testing/fixtures.js';

describe('colour', () => {
  it('shows paper as white and the inks as a coated press prints them when a file names no profile', () => {
    const hex = (ink: Channels) =>
      cmykToRgb(ink)
        .map((v) => Math.round(v).toString(16).padStart(2, '0'))
        .join('');
    const near = (ink: Channels, wanted: string, levels = 2) => {
      const got = hex(ink);
      for (let i = 0; i < 6; i += 2)
        expect(Math.abs(parseInt(got.slice(i, i + 2), 16) - parseInt(wanted.slice(i, i + 2), 16)), `${ink} is ${got}`).toBeLessThanOrEqual(levels);
    };
    expect(hex([0, 0, 0, 0])).toBe('ffffff');
    // Black is a warm near-black, not a bluish grey, and all four inks together are full black.
    near([0, 0, 0, 1], '231f20');
    expect(hex([1, 1, 1, 1])).toBe('000000');
    near([1, 0, 0, 0], '00aeef');
    near([0, 1, 0, 0], 'ec008c');
    near([0, 0, 1, 0], 'fff200');
    near([0, 1, 1, 0], 'ed1c24');
    near([1, 0, 1, 0], '00a651');
    near([1, 1, 0, 0], '2e3192');
    // Between the steps of the table too.
    near([0, 0, 0, 0.1], 'e6e7e8', 4);
    near([0.6, 0, 0.2, 0], '56c5d0', 4);
  });
  it('blends between the steps of its table', () => {
    const table = new Uint8Array(TABLE_SIZE ** 4 * 4);
    for (let i = 0; i < TABLE_SIZE ** 4; i++) {
      const light = [0, 1, 2, 3].map((axis) => 1 - (Math.floor(i / TABLE_SIZE ** axis) % TABLE_SIZE) / (TABLE_SIZE - 1));
      table.set([255 * light[0]!, 255 * light[1]!, (255 * (light[2]! + light[3]!)) / 2, 255], i * 4);
    }
    for (const ink of [
      [0.03, 0.51, 0.97, 0.2],
      [1, 1, 1, 1],
      [0, 0, 0, 0],
    ] as Channels[]) {
      const [r, g, b] = lookUp(table, ink);
      expect(Math.abs(r - 255 * (1 - ink[0]))).toBeLessThan(1.5);
      expect(Math.abs(g - 255 * (1 - ink[1]))).toBeLessThan(1.5);
      expect(Math.abs(b - 255 * (1 - (ink[2] + ink[3]) / 2))).toBeLessThan(1.5);
    }
  });
  it('turns device RGB into ink', () => {
    expect(rgbToCmyk(0, 0, 0)).toEqual([0, 0, 0, 1]);
    expect(rgbToCmyk(1, 0, 0)).toEqual([0, 1, 1, 0]);
  });
  it('asks a coated press for the inks of a screen colour when a file names no profile', () => {
    const percent = (r: number, g: number, b: number) => rgbToPress([r, g, b]).map((v) => Math.round(v * 100));
    const near = (rgb: [number, number, number], inks: number[], by = 2) =>
      percent(...rgb).forEach((v, i) => expect(Math.abs(v - inks[i]!), `${rgb.join(' ')}: ink ${i} is ${v}`).toBeLessThanOrEqual(by));
    near([1, 1, 1], [0, 0, 0, 0], 0);
    near([1, 0, 0], [0, 100, 100, 0]);
    near([0, 1, 0], [62, 0, 100, 0]);
    near([0, 0, 1], [88, 77, 0, 0]);
    near([1, 0.5, 0], [0, 62, 100, 0]);
    near([0, 0.4, 1], [80, 62, 0, 0]);
    // Screen black is a rich black, not black ink alone.
    near([0, 0, 0], [75, 68, 67, 90], 4);
    // A colour the press can print comes back from it as it went.
    for (const colour of [
      [0.8, 0.6, 0.4],
      [0.3, 0.5, 0.4],
      [0.5, 0.5, 0.5],
    ] as const) {
      cmykToRgb(rgbToPress(colour)).forEach((v, i) => expect(Math.abs(v - colour[i]! * 255)).toBeLessThan(6));
    }
  });
  it('turns a picture of screen colours into inks, keeping what follows each colour', () => {
    const table = inkTable(([r = 0, g = 0, b = 0]) => [r, g, b, 1 - r]);
    expect([...toInks(table, Uint8Array.of(255, 0, 51, 255, 0, 51, 0, 128, 255), 3)]).toEqual([255, 0, 51, 0, 255, 0, 51, 0, 0, 128, 255, 255]);
    // With a byte of see-through after each pixel.
    expect([...toInks(table, Uint8Array.of(255, 0, 51, 7, 100, 100, 100, 9), 4)]).toEqual([255, 0, 51, 0, 7, 100, 100, 100, 155, 9]);
  });
  it('works out only the inks that a picture needs', () => {
    const toInk = vi.fn((): Channels => [0, 0, 0, 0]);
    const table = inkTable(toInk);
    toInks(table, new Uint8Array(300).fill(100), 3);
    toInks(table, new Uint8Array(300).fill(100), 3);
    expect(toInk).toHaveBeenCalledTimes(8);
  });
  it('writes each plate as the light that is left', () => {
    expect(css({ color: [1, 0, 0.5, 0.2] }, 'cmy')).toBe('rgb(0.0 255.0 127.5)');
    expect(css({ color: [1, 0, 0.5, 0.2] }, 'k', 0.5)).toBe('rgb(204.0 204.0 204.0 / 0.5000)');
  });
  it('gives every three named inks a canvas of their own', () => {
    expect(platesFor(false, 4)).toEqual(['cmy', 'k', 0, 1]);
    expect(platesFor(true, 4)).toEqual(['rgb']);
    const tone: Tone = {
      color: [0, 0, 0, 0],
      spots: [
        [1, 0.25],
        [3, 1],
      ],
    };
    expect(css(tone, 'cmy')).toBe('rgb(255.0 255.0 255.0)');
    expect(css(tone, 0)).toBe('rgb(255.0 191.3 255.0)');
    expect(css(tone, 1)).toBe('rgb(0.0 255.0 255.0)');
  });
  it('reads ink back from a plate pixel', () => {
    expect(inkAt([0, 255, 255, 255], [255, 255, 255, 255])).toEqual([1, 0, 0, 0]);
    expect(inkAt([0, 0, 0, 0], [0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
  });
});

describe('gradients', () => {
  const stop = (at: number, middle: number, c: number, spots?: Tone['spots']) => ({
    at,
    middle,
    alpha: 1,
    color: [c, 0, 0, 0] as Channels,
    ...(spots && { spots }),
  });
  it('sorts stops and leaves even blends alone', () => {
    expect(expandStops([stop(100, 50, 1), stop(0, 50, 0)]).map((s) => s.at)).toEqual([0, 1]);
  });
  it('leaves out the outer of two stops at the very end of the ramp, which has no width', () => {
    // Past the end the ramp goes on in the colour it arrives with.
    const ends = expandStops([stop(0, 50, 0.1), stop(0.004, 50, 0.2), stop(50, 50, 0.5), stop(99.995, 50, 0.8), stop(100, 50, 0.9)]);
    expect(ends.map((s) => s.color[0])).toEqual([0.2, 0.5, 0.8]);
    expect(expandStops([stop(50, 50, 0), stop(50, 50, 1)])).toHaveLength(2);
  });
  it('keeps two stops in one place anywhere else: a hard edge with its colour on either side', () => {
    expect(expandStops([stop(9.9975, 50, 0), stop(10.0025, 50, 0.5), stop(90, 50, 1)]).map((s) => s.color[0])).toEqual([0, 0.5, 1]);
    expect(expandStops([stop(0, 50, 0), stop(50, 50, 0.4), stop(50, 50, 0.6), stop(100, 50, 1)])).toHaveLength(4);
  });
  it('puts the halfway colour where the midpoint says', () => {
    const stops = expandStops([stop(0, 25, 0), stop(100, 50, 1)]);
    expect(stops.find((s) => s.at === 0.25)!.color[0]).toBeCloseTo(0.5, 5);
  });
  it('bends the same way from either end', () => {
    const early = expandStops([stop(0, 25, 0), stop(100, 50, 1)]);
    const late = expandStops([stop(0, 75, 0), stop(100, 50, 1)]);
    early.forEach((s, i) => expect(s.color[0]).toBeCloseTo(1 - late.at(-1 - i)!.color[0], 10));
  });
  it('blends named inks on their own plates, also into a colour without them', () => {
    const stops = expandStops([stop(0, 25, 0, [[2, 1]]), stop(100, 50, 1)]);
    expect(stops[0]!.spots).toEqual([[2, 1]]);
    expect(stops.find((s) => s.at === 0.25)!.spots![0]![1]).toBeCloseTo(0.5, 5);
    expect(stops.at(-1)!.spots).toBeUndefined();
  });
});

describe('meshes', () => {
  const paint = (patches: Float32Array, m: Matrix, out: MeshPixels, look?: Pick<MeshNode, 'opacities' | 'slopes'>) =>
    paintPatches(patches, m, { x: 0, y: 0, width: out.width, height: out.height }, painter(out), false, look);

  it('fills a patch and blends its corners', () => {
    const [w, h] = [10, 10];
    const edge = [0, 0, 3, 0, 7, 0, 10, 0, 10, 3, 10, 7, 10, 10, 7, 10, 3, 10, 0, 10, 0, 7, 0, 3];
    const patch = Float32Array.from([...edge, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    const out = { cmy: new Uint8ClampedArray(w * h * 4), k: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    paint(patch, [1, 0, 0, -1, 0, 10], out);
    const cyan = (x: number) => out.cmy[(5 * w + x) * 4]!;
    expect(out.cmy.filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
    expect(cyan(0)).toBeGreaterThan(235);
    expect(cyan(9)).toBeLessThan(20);
    expect(Math.abs(cyan(5) - 115)).toBeLessThan(6);
  });

  it('paints a patch where a matrix puts it, and moves one for good', () => {
    const [w, h] = [10, 10];
    const edge = [0, 0, 1, 0, 4, 0, 5, 0, 5, 1, 5, 4, 5, 5, 4, 5, 1, 5, 0, 5, 0, 4, 0, 1];
    const patch = Float32Array.from([...edge, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const cyan = () => {
      const out = { cmy: new Uint8ClampedArray(w * h * 4), k: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      return { out, covered: () => out.cmy.filter((_, i) => i % 4 === 3 && out.cmy[i] === 255).length };
    };
    // Five points a side, drawn twice as large and upside down: it fills all ten pixels each way.
    const large = cyan();
    paint(patch, [2, 0, 0, -2, 0, 10], large.out);
    expect(large.covered()).toBe(100);
    // Moved to the right half of a page ten points wide, it covers half as much at one pixel a point.
    movePatches(patch, [1, 0, 0, 2, 5, 0]);
    expect([...patch.subarray(0, 2), ...patch.subarray(12, 14)]).toEqual([5, 0, 10, 10]);
    const half = cyan();
    paint(patch, [1, 0, 0, -1, 0, 10], half.out);
    expect(half.covered()).toBe(50);
  });

  it('leaves no gap between two patches that share a bent side, whatever their colours', () => {
    const [w, h] = [200, 200];
    // Both patches hold the side from (100, 0) to (100, 200), bent into an S. The right one also runs from paper to full ink.
    const left = [0, 0, 30, 0, 70, 0, 100, 0, 106, 66, 94, 134, 100, 200, 70, 200, 30, 200, 0, 200, 0, 140, 0, 60];
    const right = [100, 0, 130, 0, 170, 0, 200, 0, 200, 60, 200, 140, 200, 200, 170, 200, 130, 200, 100, 200, 94, 134, 106, 66];
    const even = Array.from({ length: 4 }, () => [0.5, 0, 0, 0]).flat();
    const patches = Float32Array.from([...left, ...even, ...right, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    for (const shift of [0, 0.13, 0.29, 0.41]) {
      const out = { cmy: new Uint8ClampedArray(w * h * 4), k: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      paint(patches, [1, 0, 0, -1, -shift, 200], out);
      let bare = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) if (!out.cmy[(y * w + x) * 4 + 3]) bare++;
      expect(bare).toBe(0);
    }
  });

  it('leaves no gap where one of two patches is cut along the side they share', () => {
    const [w, h] = [200, 200];
    const shared = [100, 0, 160, 66, 40, 134, 100, 200];
    const list = new PatchList();
    // The far side of the left patch has an extra anchor, so the left patch is painted as two.
    const far = [0, 0, 0, 20, 0, 40, 0, 63, 0, 100, 0, 150, 0, 200];
    list.add([straight(0, 0, 100, 0), shared, straight(0, 200, 100, 200), far], new Array<number>(16).fill(0.5));
    list.add([straight(100, 0, 200, 0), straight(200, 0, 200, 200), straight(100, 200, 200, 200), shared], new Array<number>(16).fill(0.5));
    expect(list.count).toBe(3);
    for (const shift of [0, 0.13, 0.29, 0.41]) {
      const out = { cmy: new Uint8ClampedArray(w * h * 4), k: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      paint(list.finish().patches, [1, 0, 0, -1, -shift, 200], out);
      let bare = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) if (!out.cmy[(y * w + x) * 4 + 3]) bare++;
      expect(bare).toBe(0);
    }
  });

  it('paints a patch that is small on screen from its corners alone', () => {
    const [w, h] = [4, 4];
    const edge = [0, 0, 1, 0, 3, 0, 4, 0, 4, 1, 4, 3, 4, 4, 3, 4, 1, 4, 0, 4, 0, 3, 0, 1];
    const patch = Float32Array.from([...edge, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    const out = { cmy: new Uint8ClampedArray(w * h * 4), k: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    paint(patch, [1, 0, 0, -1, 0, 4], out);
    const black = (x: number, y: number) => out.k[(y * w + x) * 4]!;
    expect(out.k.filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
    // Black along the bottom of the page, which is the last row of pixels, and none at the top.
    expect(black(1, 3)).toBeLessThan(40);
    expect(black(1, 0)).toBeGreaterThan(215);
  });

  /** A straight side from one point to another, with its handles a third of the way along. */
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
  const inks = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  it('keeps a patch whose sides are straight as one patch', () => {
    const list = new PatchList();
    list.add([straight(0, 0, 90, 0), straight(90, 0, 90, 90), straight(0, 90, 90, 90), straight(0, 0, 0, 90)], inks);
    expect(list.count).toBe(1);
    expect(list.bounds).toEqual([0, 0, 90, 90]);
    expect([...list.finish().patches.slice(24)]).toEqual(inks);
  });

  it('blends how opaque a patch is between its corners, however it is cut', () => {
    const sides = [straight(0, 0, 90, 0), straight(90, 0, 90, 90), straight(0, 90, 90, 90), straight(0, 0, 0, 90)] as const;
    const bent = [[0, 0, 0, -40, 90, -40, 90, 0], sides[1], sides[2], sides[3]] as const;
    for (const edges of [sides, bent]) {
      const list = new PatchList();
      list.add(edges, inks);
      list.add(edges, inks, [1, 1, 0, 0]);
      const { patches, opacities } = list.finish();
      expect(opacities).toHaveLength(patches.length / 10);
      const out = { cmy: new Uint8ClampedArray(90 * 90 * 4), k: new Uint8ClampedArray(90 * 90 * 4), width: 90, height: 90 };
      // Only the see-through half, onto bare pixels.
      const half = patches.length / 2;
      paint(patches.subarray(half), [1, 0, 0, 1, 0, 0], out, { opacities: opacities!.subarray(half / 10) });
      const at = (x: number, y: number) => out.cmy[(y * 90 + x) * 4 + 3]!;
      expect(at(1, 1)).toBeGreaterThan(225);
      expect(Math.abs(at(1, 45) - 127)).toBeLessThan(20);
      expect(at(1, 88)).toBeLessThan(8);
    }
  });

  it('cuts a patch at the anchors of its sides and nowhere else, and loses nothing', () => {
    const list = new PatchList();
    // Half a circle of radius 45 hangs below the bottom side, drawn as two curves. The left side has an anchor too.
    const [r, k] = [45, 45 * 0.5523];
    const bottom = [0, 0, 0, -k, r - k, -r, r, -r, r + k, -r, 90, -k, 90, 0];
    const left = [0, 0, -9, 10, -9, 20, 0, 30, 9, 50, 9, 70, 0, 90];
    list.add([bottom, straight(90, 0, 90, 90), straight(0, 90, 90, 90), left], inks);
    const { patches } = list.finish();
    expect(list.count).toBe(4);
    expect(list.bounds[1]).toBeCloseTo(-45, 1);

    const curve = (p: readonly number[], t: number) =>
      [0, 1].map((i) => (1 - t) ** 3 * p[i]! + 3 * (1 - t) ** 2 * t * p[2 + i]! + 3 * (1 - t) * t * t * p[4 + i]! + t ** 3 * p[6 + i]!);
    /** A point of the patch between four curves, given where u and v are on them. */
    const coons = (sides: number[][], u: number, v: number, [c0, c1, c2, c3]: number[][]) =>
      [0, 1].map(
        (i) =>
          (1 - v) * sides[0]![i]! +
          v * sides[2]![i]! +
          (1 - u) * sides[3]![i]! +
          u * sides[1]![i]! -
          (1 - v) * ((1 - u) * c0![i]! + u * c1![i]!) -
          v * ((1 - u) * c3![i]! + u * c2![i]!),
      );
    const corners = [
      [0, 0],
      [90, 0],
      [90, 90],
      [0, 90],
    ];
    const [ups, acrosses] = [
      [0, 1 / 3, 1],
      [0, 0.5, 1],
    ];
    for (let n = 0; n < 4; n++) {
      const p = [...patches.subarray(n * 40, n * 40 + 40)];
      const point = (i: number) => p.slice(i * 2, i * 2 + 2);
      const [i, j, s, t] = [n % 2, n >> 1, 0.3, 0.6];
      const back = (from: number) => [from, from - 1, from - 2, from - 3].flatMap((at) => point(at % 12));
      const own = coons([curve(p, s), curve(p.slice(6), t), curve(back(9), s), curve(back(12), t)], s, t, [0, 3, 6, 9].map(point));
      const u = acrosses![i]! + s * 0.5;
      const v = ups![j]! + t * (ups![j + 1]! - ups![j]!);
      const whole = coons([curve(bottom.slice(i * 6), s), [90, 90 * v], [90 * u, 90], curve(left.slice(j * 6), t)], u, v, corners);
      expect(Math.hypot(own[0]! - whole[0]!, own[1]! - whole[1]!)).toBeLessThan(1e-4);
      // The corner colours are the ones the whole patch has there: cyan is in corner 0 alone.
      expect(p[24]).toBeCloseTo((1 - acrosses![i]!) * (1 - ups![j]!), 5);
    }
  });
});

describe('summaries', () => {
  it('lists the most used colours without counting paper', () => {
    const scene = parsePgf(
      pgf([{ name: 'A', body: `1 0 0 0 k\n${square(0, 0, 5)}\n${square(9, 0, 5)}\n0 0 0 0 k\n${square(0, 9, 5)}\n0 1 0 0 k\n${square(9, 9, 5)}` }]),
    );
    expect(usedColors(scene)).toEqual([
      { channels: [1, 0, 0, 0], objects: 2 },
      { channels: [0, 1, 0, 0], objects: 1 },
    ]);
  });

  it('lists the colours of a symbol for every place it is used, and those of a pattern’s tile', () => {
    const setup = symbol('Dot', `1 0 0 0 k\n${square(-5, -5, 10)}`) + pattern('Dots', [0, 0, 10, 10], `0 1 0 0 k\n${square(2, 2, 5)}`);
    const body = `${symbolInstance('Dot', [1, 0, 0, -1, 50, 40])}\n${symbolInstance('Dot', [1, 0, 0, -1, 90, 40])}\n${patternPaint('Dots', [1, 0, 0, -1, 0, 100])}\n${square(0, 0, 30)}`;
    expect(usedColors(parsePgf(pgf([{ name: 'A', body }], setup)))).toEqual([
      { channels: [1, 0, 0, 0], objects: 2 },
      { channels: [0, 1, 0, 0], objects: 1 },
    ]);
  });

  const plate = (pixels: number[][]) => Uint8ClampedArray.from(pixels.flat());
  const paper = [255, 255, 255, 255];
  it('finds the heaviest ink and how much of the print it covers', () => {
    const cmy = plate([[0, 0, 0, 255], [0, 255, 255, 255], paper, paper]);
    const k = plate([[128, 128, 128, 255], paper, paper, paper]);
    expect(coverageFrom(cmy, k)).toEqual({ max: 350, heavy: 0.5 });
    expect(coverageFrom(plate([paper]), plate([paper]))).toEqual({ max: 0, heavy: 0 });
  });
  it('counts named inks in the total like any other plate', () => {
    const full = plate([[0, 0, 0, 255], paper]);
    const named = plate([
      [0, 255, 255, 255],
      [128, 255, 255, 255],
    ]);
    expect(coverageFrom(full, full, [named])).toEqual({ max: 500, heavy: 0.5 });
  });
  it('lists a colour in a named ink by the mix that looks like it', () => {
    const scene = parsePgf(pgf([{ name: 'A', body: `0 0.6 1 0 (Orange) 0.5 x\n${square(0, 0, 5)}` }]));
    expect(usedColors(scene)).toEqual([{ channels: [0, 0.3, 0.5, 0], objects: 1, spots: [{ name: 'Orange', amount: 0.5 }] }]);
  });

  it('boxes the artwork and ignores white paint', () => {
    const [w, h] = [4, 4];
    const data = new Uint8ClampedArray(w * h * 4);
    data.set(paper, 0);
    data.set([0, 0, 0, 255], (1 * w + 2) * 4);
    data.set([9, 9, 9, 255], (3 * w + 2) * 4);
    expect(artBoxFrom([data], w, h)).toEqual({ x: 0.5, y: 0.25, w: 0.25, h: 0.75 });
    // Another plate can only make the box larger, and a bare one has none.
    const other = new Uint8ClampedArray(w * h * 4);
    expect(artBoxFrom([other], w, h)).toBeUndefined();
    other.set([0, 0, 0, 255], (3 * w + 3) * 4);
    expect(artBoxFrom([data, other], w, h)).toEqual({ x: 0.5, y: 0.25, w: 0.5, h: 0.75 });
  });
});
