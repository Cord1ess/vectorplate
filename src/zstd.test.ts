import { zstdCompressSync, constants } from 'node:zlib';
import { join, noise, sample } from './testing/fixtures.js';
import { zstdDecode, ZstdReader } from './zstd.js';

const zstdSalvage = (data: Uint8Array, most?: number) => zstdDecode(data, { loose: true, ...(most && { most }) });

const pack = (data: Uint8Array, level: number) => new Uint8Array(zstdCompressSync(data, { params: { [constants.ZSTD_c_compressionLevel]: level } }));

describe('zstdDecode', () => {
  it.each([0, 1, 100, 70_000, 400_000])('gives back %i bytes exactly', (length) => {
    const data = sample(length);
    expect(Buffer.compare(zstdDecode(pack(data, 3)), data)).toBe(0);
  });
  it.each([1, 9, 19])('reads compression level %i', (level) => {
    const data = sample(150_000);
    expect(Buffer.compare(zstdDecode(pack(data, level)), data)).toBe(0);
  });
  it('reads long runs of one byte', () => {
    const data = new Uint8Array(300_000).fill(9);
    expect(Buffer.compare(zstdDecode(pack(data, 3)), data)).toBe(0);
  });
  it('refuses other data and output over the limit', () => {
    expect(() => zstdDecode(sample(64))).toThrow('not a zstd frame');
    expect(() => zstdDecode(pack(sample(50_000), 3), { most: 1000 })).toThrow('more than a browser can hold');
  });

  /** A frame that does not say how large its data is, as Illustrator writes them: one plain block, then one repeated byte. */
  const unsized = (plain: Uint8Array, byte: number, times: number) =>
    join(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0, 0x50), header(0, plain.length, false), plain, header(1, times, true), Uint8Array.of(byte));
  const header = (type: number, size: number, last: boolean) => {
    const head = (size << 3) | (type << 1) | (last ? 1 : 0);
    return Uint8Array.of(head & 255, (head >> 8) & 255, head >> 16);
  };

  it('reads frames that do not state their size, one after another, past frames to skip', () => {
    const plain = sample(300);
    const skip = Uint8Array.of(0x53, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3);
    const out = zstdDecode(join(skip, unsized(plain, 7, 5000), skip, pack(plain, 3)));
    expect(Buffer.compare(out, join(plain, new Uint8Array(5000).fill(7), plain))).toBe(0);
  });

  it('goes by what the data unpacks to, not by the most its blocks could hold', () => {
    // Every block counts as 128 KB beforehand, however little is in it.
    const small = pack(sample(2000), 3);
    const sizeless = join(small.subarray(0, 4), Uint8Array.of(0, 0x50), small.subarray(frameStart(small)));
    expect(Buffer.compare(zstdDecode(join(sizeless, sizeless), { most: 5000 }), join(sample(2000), sample(2000)))).toBe(0);
    expect(() => zstdDecode(join(sizeless, sizeless), { most: 3000 })).toThrow('more than a browser can hold');
  });
  /** Where the blocks start in a frame of one segment that Node writes. */
  const frameStart = (frame: Uint8Array) => 5 + [1, 2, 4, 8][frame[4]! >> 6]! + ((frame[4]! >> 5) & 1 ? 0 : 1);

  it('makes more room as it goes when the data could be very large', () => {
    const data = join(noise(700_000), new Uint8Array(900_000), noise(300_000));
    for (const plain of [false, true]) expect(Buffer.compare(zstdDecode(pack(data, 3), { size: 10, plain }), data)).toBe(0);
  });

  it('gives the same however the data is parted', () => {
    const data = join(sample(400_000), noise(100_000));
    const skip = Uint8Array.of(0x53, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3);
    const checked = new Uint8Array(zstdCompressSync(data, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }));
    const packed = join(checked, skip, pack(data, 9), skip);
    for (const length of [1, 7, 1000, 90_001, packed.length]) {
      const reader = new ZstdReader();
      const part = new Uint8Array(length);
      for (let at = 0; at < packed.length; at += length) {
        // The same bytes are used for each part: the reader must not count on them to stay.
        const next = packed.subarray(at, at + length);
        part.set(next);
        reader.push(part.subarray(0, next.length));
      }
      expect(Buffer.compare(reader.finish(), join(data, data)), `${length}`).toBe(0);
    }
  });

  it('stops at damaged data and never reads or writes out of bounds', () => {
    const good = pack(sample(150_000), 3);
    expect(() => zstdDecode(good.subarray(0, good.length - 9))).toThrow('truncated');
    expect(() => zstdDecode(join(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 1, 0x50, 9), good))).toThrow('dictionaries');
    // Whatever is changed, the outcome is an error or some output: no crash, no endless loop.
    let seed = 3;
    for (let round = 0; round < 200; round++) {
      const bad = good.slice();
      for (let k = 0; k < 3; k++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        bad[8 + (seed % (bad.length - 8))]! ^= 1 << (seed % 8);
      }
      try {
        expect(zstdDecode(bad, { most: 1 << 22 }).length).toBeLessThanOrEqual(1 << 22);
      } catch (error) {
        expect(String(error)).toMatch(/zstd: /);
      }
    }
  });
});

describe('zstdSalvage', () => {
  // Enough for several blocks, so that some come before the damage and some after it.
  const data = noise(600_000);
  const good = pack(data, 3);
  const isStartOf = (part: Uint8Array, whole: Uint8Array) => Buffer.compare(part, whole.subarray(0, part.length)) === 0;

  it('gives whole data back whole', () => {
    expect(Buffer.compare(zstdSalvage(good), data)).toBe(0);
  });

  it('gives what comes before the place where the data is cut off or damaged', () => {
    const zeroed = good.slice().fill(0, Math.floor(good.length * 0.6), Math.floor(good.length * 0.62));
    for (const bad of [good.subarray(0, Math.floor(good.length * 0.6)), good.subarray(0, good.length - 1), zeroed]) {
      const out = zstdSalvage(bad);
      expect(out.length).toBeGreaterThan(200_000);
      expect(out.length).toBeLessThan(data.length);
      expect(isStartOf(out, data)).toBe(true);
      expect(() => zstdDecode(bad)).toThrow(/zstd: /);
    }
  });

  it('still refuses what is no packed data at all, and output over the limit', () => {
    expect(() => zstdSalvage(sample(64))).toThrow('not a zstd frame');
    expect(() => zstdSalvage(good.subarray(0, good.length - 1), 1000)).toThrow('more than a browser can hold');
  });
});

describe('a mark to go on from', () => {
  it.each([true, false])('gives all that follows it, without the kernel: %s', (plain) => {
    const data = join(noise(700_000), sample(300_000), noise(500_000));
    const packed = pack(data, 9);
    for (const share of [0.2, 0.5, 0.9]) {
      const reader = new ZstdReader({ plain });
      reader.push(packed.subarray(0, Math.floor(packed.length * share)));
      const mark = reader.mark()!;
      // What the reader does afterwards is no matter to the mark.
      reader.push(packed.subarray(Math.floor(packed.length * share)));
      expect(Buffer.compare(reader.finish(), data)).toBe(0);
      const later = new ZstdReader({ plain, from: mark });
      later.push(packed.subarray(mark.used));
      const out = later.finish();
      expect(later.total).toBe(data.length);
      expect(Buffer.compare(out, data.subarray(data.length - out.length))).toBe(0);
    }
  });
});
