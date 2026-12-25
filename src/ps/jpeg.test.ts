import { JPEGS } from '../testing/jpegs.js';
import { hex } from '../testing/fonts.js';
import { eps, noise } from '../testing/fixtures.js';
import type { ImageNode } from '../scene.js';
import { jpeg } from './jpeg.js';
import { readPostScript } from './read.js';

const [WIDTH, HEIGHT] = [40, 24];
const file = (name: keyof typeof JPEGS) => Uint8Array.from(atob(JPEGS[name]), (c) => c.charCodeAt(0));
/** The furthest any sample of the first `rows` rows is from the picture the files were made of. */
function furthest(data: Uint8Array, channels: number, { rows = HEIGHT, turned = false } = {}): number {
  let most = 0;
  for (let i = 0; i < WIDTH * rows * channels; i++) {
    const [x, y] = [Math.floor(i / channels) % WIDTH, Math.floor(i / channels / WIDTH)];
    const wanted = [x * 6, y * 10, Math.max(0, 255 - x * 3 - y * 4), Math.min(255, (x + y) * 4)][i % channels]!;
    most = Math.max(most, Math.abs((turned ? 255 - data[i]! : data[i]!) - wanted));
  }
  return most;
}

describe('jpeg', () => {
  it('reads pictures stored at once or in passes, with colour in full or at half the size', () => {
    for (const [name, channels, slack] of [
      ['plain', 3, 6],
      ['halved', 3, 12],
      ['gradual', 3, 12],
      ['grey', 1, 4],
    ] as const) {
      const bytes = file(name);
      const picture = jpeg(bytes)!;
      expect(picture.data, name).toHaveLength(WIDTH * HEIGHT * channels);
      expect(picture.end, name).toBe(bytes.length);
      expect(furthest(picture.data, channels), name).toBeLessThanOrEqual(slack);
    }
  });

  it('makes a picture smaller while it unpacks it, each pixel the average of those it stands for', () => {
    for (const name of ['plain', 'halved', 'gradual', 'grey', 'inks'] as const) {
      const full = jpeg(file(name))!.data;
      const channels = full.length / WIDTH / HEIGHT;
      for (const by of [2, 4, 8] as const) {
        const small = jpeg(file(name), 0, undefined, Infinity, by)!.data;
        const [width, height] = [WIDTH / by, HEIGHT / by];
        expect(small, `${name} ${by}`).toHaveLength(width * height * channels);
        let most = 0;
        small.forEach((v, i) => {
          const [c, x, y] = [i % channels, Math.floor(i / channels) % width, Math.floor(i / channels / width)];
          let sum = 0;
          for (let n = 0; n < by * by; n++) sum += full[((y * by + Math.floor(n / by)) * WIDTH + x * by + (n % by)) * channels + c]!;
          most = Math.max(most, Math.abs(sum / by / by - v));
        });
        // Colours at half the size are blended when they are made large again, which moves their averages.
        expect(most, `${name} ${by}`).toBeLessThanOrEqual(name === 'halved' || name === 'gradual' ? 5 : 2);
      }
    }
  });

  it('keeps the four inks of a CMYK picture as they are stored', () => {
    expect(furthest(jpeg(file('inks'))!.data, 4, { turned: true })).toBeLessThanOrEqual(4);
  });

  it('stops where the picture ends, whatever follows', () => {
    const bytes = file('plain');
    expect(jpeg(Uint8Array.from([7, 7, ...bytes, 1, 2, 3]), 2)!.end).toBe(bytes.length + 2);
  });

  it('keeps the rows before the place where a file is cut off', () => {
    const bytes = file('plain');
    const picture = jpeg(bytes.subarray(0, bytes.length - 40))!;
    expect(furthest(picture.data, 3, { rows: 8 })).toBeLessThanOrEqual(6);
  });

  it('gives nothing for what is no JPEG, and never fails over a damaged one', () => {
    expect(jpeg(new Uint8Array(0))).toBeUndefined();
    expect(jpeg(noise(4000))).toBeUndefined();
    const bytes = file('gradual');
    for (let i = 2; i < bytes.length; i++) {
      const damaged = bytes.slice();
      damaged[i] = damaged[i]! ^ 0xa5;
      expect(() => jpeg(damaged, 0, undefined, 1 << 24)).not.toThrow(TypeError);
    }
  });

  it('refuses a picture larger than there is room for before it makes any', () => {
    const bytes = file('plain');
    const at = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 0xc0);
    bytes.set([0xff, 0xff, 0xff, 0xff], at + 5);
    expect(() => jpeg(bytes, 0, undefined, 1 << 24)).toThrow('more than a browser can hold');
  });

  it('draws the JPEG pictures of a PostScript program and goes on behind them', () => {
    const picture = `/DeviceCMYK setcolorspace << /ImageType 1 /Width 40 /Height 24 /BitsPerComponent 8 /Decode [1 0 1 0 1 0 1 0]
/ImageMatrix [40 0 0 -24 0 24] /DataSource ${hex(file('inks'))} /DCTDecode filter >> image`;
    const scene = readPostScript(eps(`gsave 50 50 scale ${picture} grestore 0 0 10 10 rectfill`));
    expect(scene.unsupported).toEqual({});
    expect(scene.counts).toMatchObject({ images: 1, paths: 1 });
    expect(furthest((scene.layers[0]!.nodes[0] as ImageNode).samples, 4)).toBeLessThanOrEqual(4);
  });
});
