import { blobSource, memorySource } from './bytes.js';
import { readDesign } from './native.js';
import { parsePgf } from './pgf.js';
import { reduced, type Samples } from './reduce.js';
import type { ImageNode, Scene } from './scene.js';
import { aiFile, epsWithDocument, join, pgf, picture, sample, square } from './testing/fixtures.js';
import { nativeInEps } from './native.js';

/** A picture a hundred of whose pixels go into a point, so an overview has no use for most of them. */
function large(width: number, height: number, channels: 1 | 3 | 4, samples: Uint8Array, sheer?: Uint8Array): Uint8Array {
  const text = picture(0, 0, width, height, channels, { samples: [], transparency: sheer ? [0] : [] }).replaceAll('[ 1 0 0 1', '[ 0.01 0 0 0.01');
  const at = text.indexOf('XI\n') + 3;
  return join(text.slice(0, at), samples, sheer ?? '', text.slice(text.indexOf('%%EndData')));
}
const [plain, seen, see, small] = [sample(3001 * 1000 * 4), sample(2200 * 1403 * 3).reverse(), sample(2200 * 1403), sample(300 * 200 * 3)];
const LAYER = '@body@';
const document = (() => {
  const [head, tail] = Buffer.from(pgf([{ name: 'Art', body: LAYER }]))
    .toString('latin1')
    .split(LAYER) as [string, string];
  const between = `\n1 0 0 0 k\n${square(10, 10, 20)}\n`;
  return join(head, large(3001, 1000, 4, plain), between, large(2200, 1403, 3, seen, see), between, large(300, 200, 3, small), between, tail);
})();
const ROOM = 1 << 24;
const picturesIn = ({ layers }: Scene) => layers.flatMap((layer) => layer.nodes).filter((node): node is ImageNode => node.type === 'image');
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const file = aiFile(document, 'zstd', 9);
const whole = parsePgf(document);
const [first, second] = picturesIn(whole) as [ImageNode, ImageNode];
const averaged = (of: ImageNode, by: number): Samples => reduced(of, by);

describe('a design that would not fit in its memory', () => {
  it('keeps its very large pictures as the overview needs them, and all else as it is', async () => {
    const read = await readDesign(memorySource(file), ROOM);
    expect(read.data.length).toBeLessThan(document.length / 2);
    const scene = parsePgf(read.data, read.shrunk);
    const pictures = picturesIn(scene);
    expect(pictures.map(({ shrunk }) => shrunk?.by)).toEqual([8, 8, undefined]);
    expect(same(pictures[0]!.samples, averaged(first, 8).samples)).toBe(true);
    expect(same(pictures[1]!.samples, averaged(second, 8).samples)).toBe(true);
    const bare = (from: Scene) => ({
      ...from,
      geometry: undefined,
      layers: from.layers.map((l) => l.nodes.map((n) => ({ ...n, samples: 0, sheer: 0, shrunk: 0 }))),
    });
    expect(bare(scene)).toEqual(bare(whole));
    expect(scene.geometry.coordCount).toBe(whole.geometry.coordCount);
  });

  it('leaves a design whole that fits', async () => {
    const read = await readDesign(memorySource(file));
    expect(read.shrunk).toBeUndefined();
    expect(same(read.data, document)).toBe(true);
  });

  it('gives a picture finer when it is asked for, from this device or from what was kept', async () => {
    for (const source of [memorySource(file), blobSource(new Blob([file as Uint8Array<ArrayBuffer>]))]) {
      const read = await readDesign(source, ROOM);
      const [a, b] = picturesIn(parsePgf(read.data, read.shrunk)).map(({ shrunk }) => shrunk?.at) as [number, number];
      const found = new Map<number, Uint8Array>();
      await read.finer!(new Map([[b, 2]]), (at, samples) => found.set(at, samples));
      expect([...found.keys()]).toEqual([b]);
      expect(same(found.get(b)!, averaged(second, 2).samples)).toBe(true);
      await read.finer!(
        new Map([
          [b, 1],
          [a, 1],
        ]),
        (at, samples) => found.set(at, samples),
      );
      expect(same(found.get(a)!, plain)).toBe(true);
      expect(same(found.get(b)!, averaged(second, 1).samples)).toBe(true);
    }
  });

  it('unpacks on from a mark before the picture, whatever lies ahead of it', async () => {
    const ahead = large(6000, 3000, 4, new Uint8Array(6000 * 3000 * 4));
    const [head, tail] = Buffer.from(pgf([{ name: 'Art', body: LAYER }]))
      .toString('latin1')
      .split(LAYER) as [string, string];
    const packed = aiFile(join(head, ahead, '\n', large(3001, 1000, 4, plain), '\n', large(2200, 1403, 3, seen, see), '\n', tail), 'zstd', 3);
    for (const source of [memorySource(packed), blobSource(new Blob([packed as Uint8Array<ArrayBuffer>]))]) {
      const read = await readDesign(source, ROOM);
      expect(read.marks!.length).toBe(1);
      const [zeros, a, b] = picturesIn(parsePgf(read.data, read.shrunk)).map(({ shrunk }) => shrunk!.at) as [number, number, number];
      for (const wanted of [[a], [b], [a, b], [zeros, b]]) {
        const found = new Map<number, Uint8Array>();
        await read.finer!(new Map(wanted.map((at) => [at, 2])), (at, samples) => found.set(at, samples));
        expect([...found.keys()]).toEqual(wanted);
        if (found.has(a)) expect(same(found.get(a)!, averaged(first, 2).samples)).toBe(true);
        if (found.has(b)) expect(same(found.get(b)!, averaged(second, 2).samples)).toBe(true);
      }
    }
  });

  it('keeps a picture that is there again only once, and reads it once', async () => {
    const [head, tail] = Buffer.from(pgf([{ name: 'Art', body: LAYER }]))
      .toString('latin1')
      .split(LAYER) as [string, string];
    const one = large(3001, 1000, 4, plain);
    const other = plain.slice();
    other[plain.length - 5]! ^= 1;
    const read = await readDesign(memorySource(aiFile(join(head, one, '\n', one, '\n', large(3001, 1000, 4, other), '\n', tail), 'zstd', 3)), ROOM);
    const [a, b, c] = picturesIn(parsePgf(read.data, read.shrunk)) as [ImageNode, ImageNode, ImageNode];
    expect(b.shrunk!.at).toBe(a.shrunk!.at);
    expect(b.samples).toBe(a.samples);
    // One bit is enough to make another picture of it.
    expect(c.shrunk!.at).not.toBe(a.shrunk!.at);
  });

  it('keeps only the part of a picture that shows', async () => {
    const [width, height] = [2200, 1403];
    const sheer = new Uint8Array(width * height);
    for (let y = 700; y < 800; y++) sheer.fill(200, y * width + 1000, y * width + 1300);
    const [head, tail] = Buffer.from(pgf([{ name: 'Art', body: LAYER }]))
      .toString('latin1')
      .split(LAYER) as [string, string];
    const text = join(head, large(width, height, 3, seen, sheer), '\n', tail);
    const read = await readDesign(memorySource(aiFile(text, 'zstd', 3)), 1 << 20);
    const [small, big] = [parsePgf(read.data, read.shrunk), parsePgf(text)].map((scene) => picturesIn(scene)[0]!) as [ImageNode, ImageNode];
    expect(small.shrunk).toBeDefined();
    expect([small.width, small.height, small.matrix]).toEqual([big.width, big.height, big.matrix]);
    expect(small.width).toBeLessThan(width / 2);
    expect(same(small.samples, averaged(big, small.shrunk!.by).samples)).toBe(true);
    await read.finer!(new Map([[small.shrunk!.at, 1]]), (_, samples) => expect(same(samples, averaged(big, 1).samples)).toBe(true));
    expect.assertions(5);
  });

  it('does the same inside an EPS', async () => {
    const native = await nativeInEps(epsWithDocument(document, '%AI24_DataStream'), ROOM);
    // Its fixture may pack in a way that leaves nothing to take back; the pictures are the same all the same.
    const pictures = picturesIn(parsePgf(native!.data, native!.shrunk));
    const by = pictures[0]!.shrunk?.by ?? 1;
    expect(same(reduced({ ...pictures[0]!, width: Math.ceil(3001 / by), height: Math.ceil(1000 / by) }, 1).samples, averaged(first, by).samples)).toBe(true);
  });

  it('shows what there is of one that is cut off', async () => {
    const read = await readDesign(memorySource(file.subarray(0, Math.floor(file.length * 0.7))), ROOM);
    const scene = parsePgf(read.data, read.shrunk);
    expect(scene.incomplete).toBe(true);
    expect(picturesIn(scene).length).toBeLessThanOrEqual(3);
  });
});
