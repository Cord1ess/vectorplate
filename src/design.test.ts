import { readScene } from './design.js';
import { indexOfBytes, memorySource } from './bytes.js';
import { readDesign } from './native.js';
import { aiFile, eps, epsWithDocument, linkedPicture, pgf, square } from './testing/fixtures.js';

const art = `1 0 0 0 k\n${square(10, 10, 20)}`;
const linked = linkedPicture('C:\\\\art\\\\photo.jpg', [1, 0, 0, -1, 0, 100], [10, 20, 30, 40]);
const reading = async (file: Uint8Array) => readScene(await readDesign(memorySource(file)));
const layerNames = (scene: { layers: { name: string }[] }) => scene.layers.map((layer) => layer.name);

describe('readScene', () => {
  it('reads an .ai and an EPS with Illustrator’s own data from that data', async () => {
    const document = pgf([{ name: 'Art', body: art }]);
    for (const file of [aiFile(document), epsWithDocument(document, '%AI9_DataStream'), epsWithDocument(document, '%AI24_DataStream')]) {
      const { scene, native, fromNative } = await reading(file);
      expect(fromNative).toBe(true);
      expect(layerNames(scene)).toEqual(['Art']);
      expect(native).toBeDefined();
    }
  });

  it('runs the PostScript of an EPS that has nothing else', async () => {
    const { scene, native, fromNative } = await reading(eps('0 0 10 10 rectfill'));
    expect([fromNative, native, scene.counts.paths]).toEqual([false, undefined, 1]);
  });

  it('shows the printable part of an EPS that links to a picture, which only that part has', async () => {
    const document = pgf([{ name: 'Art', body: `${art}\n${linked}` }]);
    const { scene, native, fromNative } = await reading(epsWithDocument(document, '%AI24_DataStream', '0 0 10 10 rectfill'));
    expect(fromNative).toBe(false);
    expect([scene.counts.paths, scene.links, scene.unsupported]).toEqual([1, [], {}]);
    // The document's settings are still read from Illustrator's data.
    expect(native).toBeDefined();
  });

  it('keeps to Illustrator’s data when the printable part cannot be drawn in full', async () => {
    const document = pgf([{ name: 'Art', body: `${art}\n${linked}` }]);
    // The outline of text in a font the file does not bring, and a mistake that ends the program early.
    for (const printable of ['/Sample findfont 12 scalefont setfont 0 0 moveto (Hi) false charpath strokepath fill', '1 0 div']) {
      const { scene, fromNative } = await reading(epsWithDocument(document, '%AI24_DataStream', printable));
      expect(fromNative, printable).toBe(true);
      expect([scene.links, scene.unsupported], printable).toEqual([['photo.jpg'], { 'linked-image': 1 }]);
    }
  });

  describe('a document that stops partway', () => {
    const whole = pgf([
      { name: 'One', body: art },
      { name: 'Two', body: `0 1 0 0 k\n${square(50, 10, 20)}\n0 0 1 0 k\n${square(90, 10, 20)}` },
    ]);
    /** Cut off in the second layer, between its two squares. */
    const cut = whole.subarray(0, indexOfBytes(whole, '0 0 1 0 k'));

    it('shows the artwork before that point and says that the file stops', async () => {
      const { scene } = await reading(aiFile(cut, 'none'));
      expect(scene.incomplete).toBe(true);
      expect(scene.layers.map((layer) => [layer.name, layer.nodes.length])).toEqual([
        ['One', 1],
        ['Two', 1],
      ]);
      expect((await reading(aiFile(whole, 'none'))).scene.incomplete).toBeUndefined();
    });

    it('refuses a document that stops before its artwork, which an empty page would pass for', async () => {
      const setupOnly = whole.subarray(0, indexOfBytes(whole, '%AI5_BeginLayer'));
      await expect(reading(aiFile(setupOnly, 'none'))).rejects.toThrow('cut off or damaged before its artwork begins');
    });

    it('shows the printable part of an EPS instead, when that is whole', async () => {
      const printed = await reading(epsWithDocument(cut, '%AI24_DataStream', '0 0 10 10 rectfill'));
      expect([printed.fromNative, printed.scene.counts.paths, printed.scene.incomplete]).toEqual([false, 1, undefined]);
      // A printable part that fails as well leaves Illustrator's data, as far as it goes.
      const kept = await reading(epsWithDocument(cut, '%AI24_DataStream', '1 0 div'));
      expect([kept.fromNative, layerNames(kept.scene), kept.scene.incomplete]).toEqual([true, ['One', 'Two'], true]);
    });
  });
});
