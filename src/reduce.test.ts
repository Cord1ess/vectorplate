import { partOf, reduced, reductionFor, shownPart } from './reduce.js';

describe('pictures larger than they are shown', () => {
  const picture = { width: 1000, height: 600, samples: new Uint8Array(0), channels: 4 as const, alpha: false };

  it('leaves a sample for every pixel, whichever way the picture is turned', () => {
    expect(reductionFor(picture, [1000, 0, 0, 600, 0, 0])).toBe(1);
    expect(reductionFor(picture, [501, 0, 0, 301, 0, 0])).toBe(1);
    expect(reductionFor(picture, [0, 250, -150, 0, 0, 0])).toBe(4);
    // Squeezed one way only: the other way decides.
    expect(reductionFor(picture, [10, 0, 0, 300, 0, 0])).toBe(2);
    expect(reductionFor(picture, [0, 0, 0, 0, 0, 0])).toBe(64);
  });

  it('averages blocks, and what is left at the far edges by its own count', () => {
    const grey = { width: 3, height: 3, samples: Uint8Array.of(0, 100, 40, 100, 200, 60, 10, 30, 90), channels: 1 as const, alpha: false };
    expect(reduced(grey, 1)).toBe(grey);
    expect(reduced(grey, 2)).toEqual({ width: 2, height: 2, samples: Uint8Array.of(100, 50, 20, 90), channels: 1, alpha: false });
  });

  it('gives what cannot be seen no say in the colour', () => {
    const inks = [200, 0, 40, 0];
    const samples = Uint8Array.from([...inks, 255, 9, 9, 9, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([...reduced({ width: 2, height: 2, samples, channels: 4, alpha: true }, 2).samples]).toEqual([...inks, 64]);
    // The same where the file keeps the transparency apart, also when nothing has to be averaged.
    const apart = {
      width: 2,
      height: 2,
      samples: samples.filter((_, i) => i % 5 < 4),
      sheer: samples.filter((_, i) => i % 5 === 4),
      channels: 4,
      alpha: true,
    } as const;
    expect([...reduced(apart, 2).samples]).toEqual([...inks, 64]);
    expect([...reduced(apart, 1).samples]).toEqual([...samples]);
  });
});

describe('a large picture with little on it', () => {
  const [width, height] = [640, 512];
  const sheer = new Uint8Array(width * height);
  const samples = new Uint8Array(width * height).map((_, i) => (i * 7) % 256);
  for (let y = 200; y < 230; y++) for (let x = 330; x < 390; x++) sheer[y * width + x] = (x * y) % 256 || 1;

  it('is cut to what shows, with clear pixels around it, and averages to the same', () => {
    const part = shownPart(sheer, width, height)!;
    expect(part).toEqual({ x: 256, y: 128, width: 256, height: 192 });
    const small = { width: part.width, height: part.height, samples: partOf(samples, width, 1, part), sheer: partOf(sheer, width, 1, part) };
    for (const by of [2, 8, 64]) {
      const whole = reduced({ width, height, samples, sheer, channels: 1, alpha: true }, by);
      const own = { x: part.x / by, y: part.y / by, width: part.width / by, height: part.height / by };
      expect([...reduced({ ...small, channels: 1, alpha: true }, by).samples]).toEqual([...partOf(whole.samples, whole.width, 2, own)]);
    }
  });

  it('finds what shows wherever the bytes start', () => {
    for (const lead of [1, 2, 3]) {
      const room = new Uint8Array(sheer.length + lead);
      room.set(sheer, lead);
      expect(shownPart(room.subarray(lead), width, height)).toEqual(shownPart(sheer, width, height));
    }
  });

  it('stays whole when more than half of it is needed, and keeps next to nothing when it is clear', () => {
    const spread = new Uint8Array(width * height);
    spread[0] = spread[width * height - 1] = 1;
    expect(shownPart(spread, width, height)).toBeUndefined();
    expect(shownPart(new Uint8Array(width * height), width, height)).toEqual({ x: 0, y: 0, width: 128, height: 128 });
  });
});
