import { constants, zstdCompressSync } from 'node:zlib';
import { startKernel } from './kernel.js';
import { meshPixels, paintPatches } from './mesh.js';
import { reduced } from './reduce.js';
import { noise, sample } from './testing/fixtures.js';
import { zstdDecode } from './zstd.js';

/** The kernel does what the TypeScript beside it does. Each of these goes both ways and must come out the same to the last byte. */
describe('the compiled kernel', () => {
  const same = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => expect(Buffer.compare(new Uint8Array(a), new Uint8Array(b))).toBe(0);

  it('runs here, or the rest of this would prove nothing', () => {
    expect(startKernel()).toBeDefined();
  });

  it('unpacks the same, and refuses the same damaged data', () => {
    const outcome = (data: Uint8Array, plain: boolean) => {
      try {
        return zstdDecode(data, 1e6, undefined, plain);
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

  it('paints meshes the same, inside a clip and see-through too', () => {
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
    for (const inside of [undefined, rows]) {
      for (const look of [{}, { opacities }]) {
        const bytes = width * height * 4;
        const plain = { cmy: new Uint8ClampedArray(bytes), k: new Uint8ClampedArray(bytes), width, height, ...(inside && { rows: inside }) };
        paintPatches(patches, [1, 0, 0, 1, 0, 0], plain, false, look);
        const quick = meshPixels(width, height, inside);
        expect(quick.inKernel).toBeDefined();
        paintPatches(patches, [1, 0, 0, 1, 0, 0], quick, false, look);
        expect(plain.cmy.some((v) => v > 0)).toBe(true);
        same(plain.cmy, quick.cmy);
        same(plain.k, quick.k);
      }
    }
  });
});

describe('where WebAssembly is not allowed', () => {
  it('does without the kernel', async () => {
    vi.resetModules();
    vi.stubGlobal('WebAssembly', {
      Module: class {
        constructor() {
          throw new Error('blocked by the rules of this site');
        }
      },
    });
    const { startKernel, sharedKernel } = await import('./kernel.js');
    expect(startKernel()).toBeUndefined();
    expect(sharedKernel()).toBeUndefined();
    const { zstdDecode } = await import('./zstd.js');
    const data = sample(5000);
    expect(Buffer.compare(zstdDecode(new Uint8Array(zstdCompressSync(data))), data)).toBe(0);
    vi.unstubAllGlobals();
    vi.resetModules();
  });
});
