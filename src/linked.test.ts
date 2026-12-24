import { deflateSync } from 'node:zlib';
import { memorySource } from './bytes.js';
import { readScene } from './design.js';
import { readDesign } from './native.js';
import type { ImageNode } from './scene.js';
import { aiFile, linkedPicture, pgf, type CopyStream } from './testing/fixtures.js';

const [WIDTH, HEIGHT, BY] = [96, 48, 4];

/** Red, green and blue of a made-up picture: a slope with a dark disc in it at `middle`. */
const light = (x: number, y: number, middle = 0.3): number[] =>
  Math.hypot(x / WIDTH - middle, (y / HEIGHT - 0.5) / 2) < 0.12 ? [20, 40, 30] : [Math.round((255 * x) / WIDTH), Math.round((255 * y) / HEIGHT), 128];
const each = (width: number, height: number, of: (x: number, y: number) => number[]): number[] =>
  Array.from({ length: width * height }, (_, i) => of(i % width, Math.floor(i / width))).flat();
const whole = each(WIDTH, HEIGHT, (x, y) => light(x, y));

/** The small copy: a sample out of every four each way. */
const small = { width: WIDTH / BY, height: HEIGHT / BY, pixels: each(WIDTH / BY, HEIGHT / BY, (x, y) => light(x * BY + 1.5, y * BY + 1.5)) };
const link = (preview: typeof small | undefined = small) => linkedPicture('photo.png', [1, 0, 0, -1, 0, 100], [10, 20, 10 + WIDTH, 20 + HEIGHT], preview);

const picture = (samples: ArrayLike<number>, space: string, more = '', [width, height] = [WIDTH, HEIGHT]): CopyStream => ({
  dict: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace ${space} /Filter /FlateDecode ${more}`,
  data: deflateSync(Uint8Array.from(samples)),
});
const read = async (pictures: CopyStream[], art = link()) => {
  const { scene } = await readScene(await readDesign(memorySource(aiFile(pgf([{ name: 'Art', body: art }]), 'zstd', 2, 0, [], pictures))));
  return { scene, image: scene.layers[0]!.nodes[0] as ImageNode };
};

describe('fillLinked', () => {
  it('shows the whole picture where the file has it, in its place, and counts it no more', async () => {
    const { scene, image } = await read([picture(whole, '/DeviceRGB')]);
    expect(image).toMatchObject({ width: WIDTH, height: HEIGHT, channels: 3, alpha: false, bounds: [10, 32, 106, 80] });
    expect([...image.samples]).toEqual(whole);
    expect(image).not.toHaveProperty('linked');
    expect([scene.links, scene.unsupported]).toEqual([[], {}]);
  });

  it('fills every use of a picture from one set of samples', async () => {
    const { scene } = await read([picture(whole, '/DeviceRGB')], `${link()}\n${link()}`);
    const [one, two] = scene.layers[0]!.nodes as [ImageNode, ImageNode];
    expect(one.samples).toBe(two.samples);
    expect(scene.unsupported).toEqual({});
  });

  it('takes no picture of another size, with other content, or that the small copy cannot tell from a second one', async () => {
    const other = each(WIDTH, HEIGHT, (x, y) => light(x, y, 0.7));
    const nearly = whole.map((v) => Math.min(255, v + 1));
    for (const pictures of [
      [],
      [picture(whole.slice(0, WIDTH * (HEIGHT - 1) * 3), '/DeviceRGB', '', [WIDTH, HEIGHT - 1])],
      [picture(other, '/DeviceRGB')],
      [picture(whole, '/DeviceRGB'), picture(nearly, '/DeviceRGB')],
      [picture(whole.slice(0, 300), '/DeviceRGB')],
      [picture(whole, '[/Lab << >>]')],
    ]) {
      const { scene, image } = await read(pictures);
      expect([image.width, scene.links, scene.unsupported]).toEqual([small.width, ['photo.png'], { 'linked-image': 1 }]);
    }
  });

  it('finds the right one among pictures of the same size', async () => {
    const other = each(WIDTH, HEIGHT, (x, y) => light(x, y, 0.7));
    const { image } = await read([picture(other, '/DeviceRGB'), picture(whole, '/DeviceRGB')]);
    expect([...image.samples]).toEqual(whole);
  });

  it('keeps a crossed box where there is no small copy to compare with', async () => {
    const { scene } = await read([picture(whole, '/DeviceRGB')], linkedPicture('photo.png', [1, 0, 0, -1, 0, 100], [10, 20, 106, 68]));
    expect([scene.layers[0]!.nodes[0]!.type, scene.unsupported]).toEqual(['path', { 'linked-image': 1 }]);
  });

  it('reads rows kept as differences, and what is see-through', async () => {
    const step = WIDTH * 3;
    const rows = Array.from({ length: HEIGHT }, (_, y) => {
      const row = whole.slice(y * step, (y + 1) * step);
      return [1, ...row.map((v, i) => (v - (i < 3 ? 0 : row[i - 3]!)) & 255)];
    }).flat();
    const see = each(WIDTH, HEIGHT, () => [255]).fill(254, 0, 5);
    const params = `/DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${WIDTH} >> /SMask @2`;
    const { image } = await read([picture(rows, '/DeviceRGB', params), picture(see, '/DeviceGray')]);
    expect([...image.samples]).toEqual(whole);
    expect([image.alpha, [...image.sheer!]]).toEqual([true, see]);
  });

  it('reads press inks and numbered colours', async () => {
    const inks = each(WIDTH, HEIGHT, (x, y) => [...light(x, y).map((v) => 255 - v), 0]);
    const cmyk = await read([picture(inks, '[/ICCBased @2]'), { dict: '/N 4', data: new Uint8Array(4) }]);
    expect(cmyk.image).toMatchObject({ width: WIDTH, channels: 4 });
    expect([...cmyk.image.samples]).toEqual(inks);

    const greys = { ...small, pixels: each(small.width, small.height, (x) => (x < 12 ? [10, 200, 30] : [240, 20, 60])) };
    const numbered = each(WIDTH, HEIGHT, (x) => [x < 48 ? 0 : 1]);
    const { image } = await read([picture(numbered, '[/Indexed /DeviceRGB 1 <0AC81E F0143C>]', '/Decode [0 255]')], link(greys));
    expect([image.width, [...image.samples.slice(0, 3)], [...image.samples.slice(-3)]]).toEqual([WIDTH, [10, 200, 30], [240, 20, 60]]);
  });
});
