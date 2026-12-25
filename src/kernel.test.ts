import { constants, zstdCompressSync } from 'node:zlib';
import { startKernel } from './kernel.js';
import { Heap } from './heap.js';
import { painter } from './plainloops.js';
import { paintPatches } from './mesh.js';
import { GRID, WORK } from './meshgrid.js';
import { commented85 } from './ps/filters.js';
import { pressColors } from './press.js';
import { reduced } from './reduce.js';
import type { Matrix } from './scene.js';
import { join, noise, sample } from './testing/fixtures.js';
import { zstdDecode } from './zstd.js';

/** The kernel does what the TypeScript beside it does. Each of these goes both ways and must come out the same to the last byte. */
describe('the compiled kernel', () => {
  const same = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => expect(Buffer.compare(new Uint8Array(a), new Uint8Array(b))).toBe(0);

  it('runs here, or the rest of this would prove nothing', () => {
    expect(startKernel()).toBeDefined();
  });

  it('unpacks the same ASCII85 from comment lines, wherever they begin and end', () => {
    const kernel = startKernel()!;
    const text = '87cURDZ%z\n%87cUR%D]j7\r%zz9jq\t%o^~>zz';
    const all = new TextEncoder().encode(`\n%${text}\n%${text.replace('~', '')}uuuuu`);
    for (let from = 0; from < all.length; from++)
      for (let to = from; to <= all.length; to++) same(commented85(all, from, to, kernel), commented85(all, from, to, null));
    // Long enough to go through in several pieces.
    const long = Uint8Array.from(noise(600_000), (v) => (v % 90 === 60 ? 10 : 33 + (v % 85)));
    same(commented85(long, 0, long.length, kernel), commented85(long, 0, long.length, null));
  });

  it('unpacks the same, and refuses the same damaged data', () => {
    const outcome = (data: Uint8Array, plain: boolean) => {
      try {
        return zstdDecode(data, { most: 1e6, plain });
      } catch {
        return undefined;
      }
    };
    let refused = 0;
    for (const [level, data] of [
      [1, sample(150_000)],
      [19, sample(90_000)],
      [3, noise(3000)],
      [9, sample(700)],
    ] as const) {
      const good = new Uint8Array(zstdCompressSync(data, { params: { [constants.ZSTD_c_compressionLevel]: level } }));
      same(outcome(good, false)!, data);
      const places = noise(300);
      for (let i = 0; i < 100; i++) {
        const bad = good.slice();
        bad[Math.floor((((places[i * 3]! << 8) | places[i * 3 + 1]!) / 65536) * bad.length)] = places[i * 3 + 2]!;
        const [plain, quick] = [outcome(bad, true), outcome(bad, false)];
        expect(quick === undefined).toBe(plain === undefined);
        if (plain && quick) same(plain, quick);
        else refused++;
      }
    }
    expect(refused).toBeGreaterThan(20);
  });

  it('unpacks what repeats at any distance, near and far', () => {
    for (let distance = 1; distance < 40; distance++) {
      const data = join(noise(distance), new Uint8Array(3000));
      for (let i = distance; i < data.length; i++) data[i] = i % 700 < 3 ? i : data[i - distance]!;
      same(zstdDecode(new Uint8Array(zstdCompressSync(data))), data);
    }
  });

  it('averages pictures the same, whatever their channels and size', () => {
    const [width, height] = [131, 77];
    const see = noise(width * height).map((v) => (v < 90 ? 0 : v));
    for (const channels of [1, 3, 4] as const) {
      const [bare, woven] = [noise(width * height * channels), noise(width * height * (channels + 1))];
      for (const by of [2, 4, 16, 64]) {
        for (const picture of [
          { samples: bare, alpha: false },
          { samples: woven, alpha: true },
          { samples: bare, alpha: true, sheer: see },
        ]) {
          const whole = { width, height, channels, ...picture };
          same(reduced(whole, by).samples, reduced(whole, by, false).samples);
        }
      }
    }
  });

  it('paints meshes as the plain loops do, inside a clip and see-through too', () => {
    const [width, height, count] = [160, 120, 60];
    const chance = noise(count * 60).map(Number);
    const patches = new Float32Array(count * 40);
    const around = [0, 0, 1, 0, 2, 0, 3, 0, 3, 1, 3, 2, 3, 3, 2, 3, 1, 3, 0, 3, 0, 2, 0, 1];
    for (let p = 0; p < count; p++) {
      const size = p % 3 === 0 ? 2 : p % 3 === 1 ? 14 : 45;
      for (let i = 0; i < 24; i++)
        patches[p * 40 + i] = (chance[p * 60 + (i % 2)]! / 255) * 170 - 10 + ((around[i]! + chance[p * 60 + 2 + i]! / 255 - 0.5) / 3) * size;
      for (let i = 24; i < 40; i++) patches[p * 40 + i] = (chance[p * 60 + 2 + i]! / 255) * 1.2 - 0.1;
    }
    const opacities = Float32Array.from(noise(count * 4), (v) => v / 255);
    const rows = Int32Array.from({ length: height * 2 }, (_, i) => (i % 2 ? 150 - (i % 40) : 10 + (i % 30)));
    const heap = new Heap();
    const { calls } = heap;
    const box = { x: 0, y: 0, width, height };
    const upright: Matrix = [1, 0, 0, 1, 0, 0];
    for (const inside of [undefined, rows]) {
      for (const look of [{}, { opacities }]) {
        const bytes = width * height * 4;
        const plain = { cmy: new Uint8ClampedArray(bytes), k: new Uint8ClampedArray(bytes), width, height, ...(inside && { rows: inside }) };
        paintPatches(patches, upright, box, painter(plain), false, look);
        const at = heap.take(bytes * 2);
        const [grid, clip] = [heap.take((WORK + GRID) * 8), heap.take(rows.length * 4)];
        heap.u8.fill(0, at, at + bytes * 2);
        if (inside) heap.i32.set(rows, clip >> 2);
        const veil = 'opacities' in look ? at + bytes : 0;
        calls.onto(at, width, inside ? clip : 0, 0, 0, width, height);
        const inKernel = {
          work: new Float64Array(heap.u8.buffer, grid, WORK),
          grid: new Float64Array(heap.u8.buffer, grid + WORK * 8, GRID),
          fill: (n: number, sloped: boolean, additive: boolean) => calls.fillGrid(grid, grid + WORK * 8, n, sloped, additive),
          paint: (n: number) => calls.paintGrid(grid + WORK * 8, n, 0, veil, 0, 0),
        };
        paintPatches(patches, upright, box, inKernel, false, look);
        const { u8 } = heap;
        let worst = 0;
        for (let i = 0; i < bytes; i += 4) {
          const cover = plain.cmy[i + 3]!;
          const share = veil ? cover / 255 : +(cover > 0);
          for (let ink = 0; ink < 4; ink++) {
            const wanted = (ink < 3 ? plain.cmy[i + ink]! : plain.k[i]!) * share;
            worst = Math.max(worst, Math.abs(u8[at + i + ink]! - wanted), veil ? Math.abs(u8[veil + i + ink]! - cover) : 0);
          }
        }
        // Colours are kept multiplied by how opaque they are, so they can be off by a step and its rounding.
        expect(worst).toBeLessThanOrEqual(veil ? 1.5 : 0);
        expect(plain.cmy.some((v) => v > 0)).toBe(true);
      }
    }
  });
});

describe('where WebAssembly is not allowed', () => {
  it('does without the kernel', async () => {
    vi.resetModules();
    vi.stubGlobal('WebAssembly', { compile: () => Promise.reject(new Error('blocked by the rules of this site')) });
    const { readyKernel, startKernel, sharedKernel } = await import('./kernel.js');
    await readyKernel();
    expect(startKernel()).toBeUndefined();
    expect(sharedKernel()).toBeUndefined();
    const { zstdDecode } = await import('./zstd.js');
    const data = sample(5000);
    expect(Buffer.compare(zstdDecode(new Uint8Array(zstdCompressSync(data))), data)).toBe(0);
    // The browser's own canvas paints there, and the colours of the press are worked out without the kernel too.
    const { painterHere } = await import('./painting.js');
    const { CanvasPainter } = await import('./canvaspainter.js');
    expect(painterHere()).toBe(CanvasPainter);
    const { pressColors: plain } = await import('./press.js');
    expect(Buffer.compare(plain.whole(), pressColors.whole())).toBe(0);
    vi.unstubAllGlobals();
    vi.resetModules();
  });
});
