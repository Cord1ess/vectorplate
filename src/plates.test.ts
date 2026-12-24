import { openBy, SurfacePool, type Surface } from './plates.js';
import { fakeCanvas, type FakeContext } from './testing/canvas.js';

beforeEach(fakeCanvas);
afterAll(() => vi.unstubAllGlobals());

const sizes = (surface: Surface) => surface.plates.map(({ ctx }) => [ctx.canvas.width, ctx.canvas.height]);

describe('SurfacePool', () => {
  it('hands out canvases a little larger than asked, in steps', () => {
    expect(sizes(new SurfacePool().take(['cmy', 'k'], 0, 0, 70, 10))).toEqual([
      [128, 64],
      [128, 64],
    ]);
  });

  it('gives a returned canvas out again, clear where it will be used and with nothing left set', () => {
    const pool = new SurfacePool();
    const first = pool.take(['k'], 0, 0, 100, 40);
    const ctx = first.plates[0]!.ctx;
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.5;
    pool.give(first);
    const again = pool.take(['k'], 5, 5, 90, 30);
    expect(again.plates[0]!.ctx).toBe(ctx);
    expect([ctx.globalCompositeOperation, ctx.globalAlpha]).toEqual(['source-over', 1]);
    expect((ctx as unknown as FakeContext).cleared).toEqual([[90, 30]]);
  });

  it('keeps a small job off a large canvas, which a browser would copy whole', () => {
    const pool = new SurfacePool();
    const large = pool.take(['k'], 0, 0, 900, 900);
    pool.give(large);
    const small = pool.take(['k'], 0, 0, 20, 20);
    expect(small.plates[0]!.ctx).not.toBe(large.plates[0]!.ctx);
    expect(sizes(small)).toEqual([[64, 64]]);
  });

  it('forgets the canvases it has kept longest', () => {
    const pool = new SurfacePool();
    const all = Array.from({ length: 33 }, () => pool.take(['k'], 0, 0, 10, 10));
    all.forEach((surface) => pool.give(surface));
    const out = Array.from({ length: 33 }, () => pool.take(['k'], 0, 0, 10, 10).plates[0]!.ctx);
    expect(out).not.toContain(all[0]!.plates[0]!.ctx);
    expect(out).toContain(all[32]!.plates[0]!.ctx);
  });
});

describe('openBy', () => {
  /** How far art in these inks (0 to 1) opens a mask, 0 to 255. */
  const opened = ([c, m, y, k]: [number, number, number, number], inverted = false, alpha = 255) => {
    const light = (ink: number) => Math.round(255 * (1 - ink));
    const pixels = new Uint8ClampedArray([light(c), light(m), light(y), alpha]);
    openBy(pixels, new Uint8ClampedArray([light(k), light(k), light(k), 255]), false, inverted);
    return pixels[3];
  };

  it('opens as much as the art is light, and rich black not at all', () => {
    expect(opened([0, 0, 0, 0])).toBe(255);
    expect(opened([0, 0, 0, 0.5])).toBe(128);
    expect(opened([1, 0, 1, 0])).toBe(150);
    expect(opened([0.75, 0.68, 0.67, 0.9])).toBe(0);
    expect(opened([0.75, 0.68, 0.67, 0.9], true)).toBe(255);
  });

  it('stays closed where there is no art, and reads a grey mask from the black plate alone', () => {
    expect(opened([0, 0, 0, 0], false, 0)).toBe(0);
    const grey = new Uint8ClampedArray([51, 51, 51, 255]);
    openBy(grey, undefined, true, false);
    expect(grey[3]).toBe(51);
  });
});
