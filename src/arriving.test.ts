import { isDeepStrictEqual } from 'node:util';
import type { Arriving } from './arriving.js';
import { parseArriving, parsePgf } from './pgf.js';
import type { Shrunk } from './sieve.js';
import {
  behind,
  commented85,
  join,
  linkedPicture,
  oldText,
  opacityMask,
  pattern,
  patternPaint,
  pgf,
  picture,
  piece,
  plainDocument,
  sample,
  square,
  sublayer,
  symbol,
  symbolInstance,
  textDocument,
  textObject,
} from './testing/fixtures.js';

/**
 * A document of which the first of `cuts` bytes are there at once, and then as many as each next one says.
 * As between two workers it moves whenever more has come: what was taken from it before is empty then.
 */
class Coming implements Arriving {
  private step = 0;
  data: Uint8Array;
  constructor(
    private readonly all: Uint8Array,
    private readonly cuts: readonly number[],
    readonly shrunk: ReadonlyMap<number, Shrunk> = new Map(),
  ) {
    this.data = this.there();
  }
  private there(): Uint8Array {
    return this.all.slice(0, this.cuts[this.step] ?? this.all.length);
  }
  get done(): boolean {
    return this.step > this.cuts.length;
  }
  more(): Promise<void> {
    this.step++;
    const { buffer } = this.data;
    this.data = this.there();
    structuredClone(buffer, { transfer: [buffer as ArrayBuffer] });
    return Promise.resolve();
  }
}

const mesh = (inks: string, amounts: string[]) =>
  [
    '/Mesh X!',
    '%_[1 1 ] /Size X#',
    ...inks.split('\n').map((line) => `%_${line}`),
    ...amounts.map((v, i) => {
      const at = `${i === 1 || i === 2 ? 9 : 0} ${i > 1 ? 9 : 0}`;
      return `%_[${v} 1 ${at} ${at} 1 ${at} 1 ] /N X#`;
    }),
    '%_/E X#',
    '%_[0 0 0 0 1 0 0 0 0 1 0 0 1 ] /N X#',
    '%_/E X#',
    '%_/End X!',
  ].join('\n');
const INKS = '[ [0 0.5 1 0 /DeviceCMYK (Orange) /Separation]\n[1 0 0 0 /DeviceCMYK (Cyan) /Separation]\n2 /NChannel] /CS X#';
const FADE = '%AI5_BeginGradient: (Fade)\n(Fade) 0 2 Bd\n[\n0 0 0 1 1 1 6 50 100 %_BS\n0 0 0 0 1 1 6 50 0 %_BS\nBD\n%AI5_EndGradient\n';
const blend = (ink = '') => `${ink}Bb\n1 (Fade) 0 0 0 100 1 0 0 1 0 0 Bg\n10 0 0 -10 0 5 Xm\n${square(0, 0, 9)}\n0 BB`;
const mark = `/AI11Text :\n0 /FreeUndo ,\n0 /FrameIndex ,\n`;

const setup = [
  FADE,
  symbol('Dot', `1 0 0 0 k\n${square(-5, -5, 10)}`),
  symbol('Spotted', `${patternPaint('Dots', [1, 0, 0, -1, 0, 0])}\n${square(-5, -5, 10, 'B')}`),
  pattern('Dots', [10, 20, 30, 40], `0 0 1 0 k\n${square(10, 20, 5)}`),
  pattern('Lines', [0, 0, 5, 5], `(Orange) 0 0.5 1 0 0 x\n${square(0, 0, 3)}`),
  textDocument([{ text: 'ab\r', looks: [[3, '']], segments: [] }]),
].join('');

/** The art that makes a reader stop halfway: each with more after it, which must not be taken for it or be missed. */
const kinds: Record<string, string> = {
  paths: `0.5 0 1 0.1 k\n[3 2]1 d\n2 J 1 j 3 w 4 M\n${square(1, 2, 3, 'B')}\r\n(a \\) name) Ln\r${square(9, 2, 3, 's')}`,
  plain: `${square(1, 2, 3)}\n0.5 0 1 0.123456789012 k\r\n2 As\r\n1 2 m\r\n3 4 l\r\n1e1 6 7 8 9 10 c\r\n11 12 13 14 v\r\n15 16 17 18 y\r\ns\r\n${square(4, 4, 4, 'B')}`,
  groups: `u\n${square(1, 2, 3)}\n*u\n${square(1, 2, 3)}\n${square(2, 2, 3)}\n*U\nU\n0 0.5 0 0 0 Xy\n6 () XW\n${sublayer('Inner', square(5, 5, 5), '1 0.4 0 0 0 Xy')}`,
  clips: `${square(0, 0, 9, 'W\nb')}\nq\n${square(1, 2, 3, 'W\nb')}\n${square(4, 2, 3)}\nu\n${square(2, 2, 3, 'W\nB')}\nU\n${square(3, 3, 3)}\nQ\n${square(5, 5, 5)}`,
  masks: `${blend()}\n${opacityMask(blend(), { clipping: true })}\nu\n${blend()}\nU\n${opacityMask(blend(), { clipping: true })}\n${square(1, 2, 3)}\n${opacityMask(`${square(1, 2, 2)}\n${opacityMask(square(1, 1, 1)).replace(/^%_/gm, '')}`)}`,
  symbols: `${symbolInstance('Dot', [2, 0, 0, -2, 50, 40])}\n${symbolInstance('Spotted', [1, 0, 0, -1, 9, 9], '0 0.4 0 0 0 Xy\n6 () XW')}\n${behind('/ArtDictionary :\n/Dictionary :\n/GObjRef :\n(Other) /ArtStyle\n;\n (id) ,\n; (AI19SymbolAppearanceMap) ,\n;')}`,
  patterns: `${patternPaint('Lines', [1, 0, 0, -1, 0, 0])}\n${square(0, 0, 9)}\n${patternPaint('Dots', [1, 0, 0, -1, 0, 0], 'P')}\n${square(0, 0, 9, 'B')}\n${patternPaint('Gone', [1, 0, 0, -1, 0, 0])}\n${square(0, 0, 9)}`,
  meshes: `${mesh(INKS, ['1 0', '0.5 0.25', '0 1', '0 0'])}\n${mesh('/DeviceCMYK /CS X#', ['1 0 0 0', '0.5 0.25 1e-1 0', '0 1 0 0', '0 0 0 0.123456789012'])}`,
  text: `${textObject(0)}\n0 0.5 0 0 0 Xy\n6 () XW\nq\n${blend()}\n${mark}0 /StoryIndex ,\n/Outline :\n${patternPaint('Dots', [1, 0, 0, -1, 0, 0])}\n${square(1, 1, 7, 'W\nB')}\n${opacityMask(blend(), { clipping: true })}\n;\n;\nQ\nH\n${textObject(0)}`,
  oldText: `${oldText(10, 20, '(Some \\(words\\)) Tx\n(more) Tj', { settings: '0 1 0 0 k' })}\n${oldText(10, 20, '(More) Tx', { kind: 1 })}`,
  pictures: [
    picture(0, 9, 2, 2, 3, { samples: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14], transparency: [0, 85, 170, 255] }),
    picture(0, 9, 2, 2, 3, { samples: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14], transparency: [0, 85, 170, 255] }),
    picture(0, 9, 2, 1, 1, { samples: [1, 2], hex: true }),
    picture(0, 9, 2, 1, 1, { samples: [1, 2], early: true, coloured: 2 }),
    picture(0, 9, 2, 2, 4, { samples: [1, 2, 3] }),
    `${square(0, 0, 9)}\n${opacityMask(picture(0, 9, 2, 1, 1, { samples: [1, 2] }))}`,
    behind(picture(0, 9, 2, 1, 1, { samples: [1, 2] })),
  ].join('\n'),
  linked: `${linkedPicture('C:\\\\a\\\\b.jpg', [1, 0, 0, -1, 0, 0], [1, 2, 3, 4], { width: 2, height: 1, pixels: [1, 2, 3, 4, 5, 6] })}\n${linkedPicture('c.jpg', [1, 0, 0, -1, 0, 0], [1, 2, 3, 4])}`,
  others: `%AI17_Begin_Content_if_version_gt:24 4\n%AI17_Alternate_Content\n1 2 Zz\n%AI17_End_Versioned_Content\n2 Zz\n/ForeignObject :\n1 /Version ,\n0 0 9 9  /Bounds ,\n/Data ,\n${commented85(piece())}\n;\n%AI5_BeginPalette\n1 2 Zz\n%AI5_EndPalette\n${square(1, 2, 3)}`,
};
const tail = `0 0 0 1 k\n${square(50, 50, 5)}`;
const document = (body: string) => pgf([{ name: 'Art', body: `${body}\n${tail}` }], setup);

/** Reads it in one go and as it comes, and says where the two differ. */
async function differs(all: Uint8Array, whole: unknown, cuts: readonly number[]): Promise<boolean> {
  return !isDeepStrictEqual(await parseArriving(new Coming(all, cuts)), whole);
}

describe('parseArriving', () => {
  it.each(Object.keys(kinds))('reads the same wherever the data stops for a while: %s', async (kind) => {
    const all = document(kinds[kind]!);
    const whole = parsePgf(all);
    expect(whole.incomplete).toBeUndefined();
    const wrong: number[] = [];
    // Before the first layer nothing is read, so only one cut in so many is tried there.
    const layers = all.length - kinds[kind]!.length - 200;
    for (let cut = 0; cut <= all.length; cut += cut < layers ? 499 : 1) if (await differs(all, whole, [cut])) wrong.push(cut);
    expect(wrong).toEqual([]);
  });

  it('reads the same in chunks of any size', async () => {
    let seed = 1;
    const random = (most: number) => (seed = (seed * 48271) % 0x7fffffff) % most;
    const all = document(Object.values(kinds).join('\n'));
    const whole = parsePgf(all);
    for (const size of [2, 7, 40, 300, 3000]) {
      for (let run = 0; run < 8; run++) {
        const cuts: number[] = [];
        for (let at = 0; at < all.length; at += 1 + random(size)) cuts.push(at);
        expect(await differs(all, whole, cuts), `${size} ${run}`).toBe(false);
      }
    }
  });

  it('reads a document that is cut off, or is from before layers, as if it had been there at once', async () => {
    const cut = document(Object.values(kinds).join('\n'));
    for (const all of [plainDocument(`${kinds.paths}\n${kinds.groups}`, setup), cut.subarray(0, cut.length - 300), cut.subarray(0, 900), cut.subarray(0, 0)]) {
      const whole = parsePgf(all);
      for (const step of [50, 777])
        expect(
          await differs(
            all,
            whole,
            Array.from({ length: Math.ceil(all.length / step) }, (_, i) => i * step),
          ),
        ).toBe(false);
    }
  });

  it.each([
    ['while more may come', false],
    ['once that was all', true],
  ])('still has the large pictures it met before the document moved, and knows them again %s', async (_, atOnce) => {
    const samples = sample(1100 * 1000 * 4);
    const one = picture(0, 0, 1100, 1000, 4, { samples: [] });
    const at = one.indexOf('XI\n') + 3;
    const large = join(one.slice(0, at), samples, one.slice(at), '\n');
    const [head, tail] = Buffer.from(document('@art@')).toString('latin1').split('@art@') as [string, string];
    const all = join(head, large, large, kinds.paths!, '\n', large, tail);
    const start = head.length + large.length;
    const coming = new Coming(all, [start - 9, start + 5000, start + large.length + 20]);
    // The last part and the word that nothing follows can come together.
    if (atOnce) Object.defineProperty(coming, 'done', { get: () => coming.data.length === all.length });
    const scene = await parseArriving(coming);
    const pictures = scene.layers[0]!.nodes.filter((node) => node.type === 'image');
    expect(pictures.map((picture) => Buffer.compare(picture.samples, samples))).toEqual([0, 0, 0]);
    // What is made of one to draw it serves all three.
    expect(new Set(pictures.map((picture) => picture.samples)).size).toBe(1);
  });

  it('takes a picture that was averaged on the way', async () => {
    const all = document(picture(0, 9, 4, 4, 1, { samples: [7] }));
    const start = parsePgf(all) && Buffer.from(all).indexOf('XI\n') + 3;
    const shrunk = new Map([[start, { by: 4, at: 99, length: 1, end: start + 1 }]]);
    const whole = parsePgf(all, shrunk);
    expect(whole.layers[0]!.nodes[0]).toMatchObject({ type: 'image', width: 4, shrunk: { by: 4, at: 99 } });
    expect(isDeepStrictEqual(await parseArriving(new Coming(all, [start, start + 1], shrunk)), whole)).toBe(true);
  });

  it('loads what reads freeform gradients when it meets one, and counts it where that cannot be had', async () => {
    const all = document(`${kinds.text}\n${opacityMask('/ForeignObject :\n;')}\n${kinds.others}`);
    const read = async (part: () => Promise<unknown>) => {
      vi.resetModules();
      vi.doMock('./parts.js', async (real) => ({ ...(await real<object>()), foreignPart: part }));
      // A reader that has not loaded it before, as the one of these tests has.
      const { parseArriving, parsePgf } = await import('./pgf.js');
      const { readyKernel } = await import('./kernel.js');
      await readyKernel();
      const scenes = [parsePgf(all), await parseArriving({ data: all, done: true }), await parseArriving(new Coming(all, [all.length - 90]))];
      vi.doUnmock('./parts.js');
      return scenes;
    };
    const whole = parsePgf(all);
    expect([whole.counts.meshes, whole.unsupported.foreign]).toEqual([1, 1]);
    const without = JSON.stringify({ ...whole.counts, meshes: 0 });
    const load = vi.fn(() => import('./foreign.js'));
    const [early, ...scenes] = await read(load);
    // At once there is no time to load it.
    expect(early!.unsupported.foreign).toBe(2);
    for (const scene of scenes) expect(JSON.stringify(scene)).toBe(JSON.stringify(whole));
    expect(load).toHaveBeenCalledTimes(1);
    for (const scene of await read(() => Promise.reject(new Error('gone'))))
      expect([JSON.stringify(scene.counts), scene.unsupported.foreign]).toEqual([without, 2]);
  });

  it('fails when the document cannot be read on, and lets messages in on the way', async () => {
    const all = document(Array(200).fill(kinds.groups).join('\n'));
    let let_in = 0;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      let_in++;
      port2.postMessage(0);
    };
    port2.postMessage(0);
    // However fast this computer is, its time is up after a few looks at the clock.
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (time += 4));
    await parseArriving(new Coming(all, [all.length]));
    clock.mockRestore();
    port1.close();
    expect(let_in).toBeGreaterThan(1);
    const lost = new Coming(all, [all.length >> 1]);
    lost.more = () => Promise.reject(new Error('lost'));
    await expect(parseArriving(lost)).rejects.toThrow('lost');
  });
});
