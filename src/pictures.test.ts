import { crossedBox, pictureInBox, rasterBytes, storedPreview, tinted } from './pictures.js';
import { Geometry } from './scene.js';
import { bytes, join } from './testing/fixtures.js';

describe('pictures in native data', () => {
  it('knows how many bytes the colours take, and the transparency after them', () => {
    // llx lly urx ury width height bits channels transparency
    expect(rasterBytes([0, 0, 3, 2, 3, 2, 8, 4, 1])).toEqual({ inks: 24, see: 6 });
    // One bit a pixel: every row fills whole bytes.
    expect(rasterBytes([0, 0, 9, 2, 9, 2, 1, 1, 0])).toEqual({ inks: 4, see: 0 });
  });

  it('tints grey with ink, or with light', () => {
    expect([...tinted(Uint8Array.of(0, 255), 2, [1, 0, 0.2, 0])]).toEqual([255, 0, 51, 0, 0, 0, 0, 0]);
    expect([...tinted(Uint8Array.of(0, 255), 2, [1, 0, 0.2])]).toEqual([255, 0, 51, 255, 255, 255]);
  });

  describe('the copy kept of a linked picture', () => {
    const pixels = Uint8Array.of(255, 1, 2, 3, 255, 4, 5, 6);
    const stored = (head: string, data = pixels) => join(`\r\n${head} `, data, '\r\n%AI26_EndPlacedObjectPreview');

    it('is read as its colours alone when every pixel shows in full, and says where it ends', () => {
      const file = stored('2 1 8 32 17');
      const preview = storedPreview(file, 0);
      expect(preview).toMatchObject({ width: 2, height: 1, alpha: false, end: file.length - '\r\n%AI26_EndPlacedObjectPreview'.length });
      expect([...preview!.samples]).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('keeps how much of each pixel shows when the picture is see-through somewhere', () => {
      // The first byte of a pixel: the second pixel is hidden.
      const preview = storedPreview(stored('2 1 8 32 17', Uint8Array.of(255, 1, 2, 3, 0, 4, 5, 6)), 0);
      expect(preview).toMatchObject({ width: 2, height: 1, alpha: true });
      expect([...preview!.samples]).toEqual([1, 2, 3, 255, 4, 5, 6, 0]);
    });

    it('is left alone when it is of another kind, cut short or not a preview at all', () => {
      expect(storedPreview(stored('2 1 8 24 17'), 0)).toBeUndefined();
      expect(storedPreview(stored('2 1 6 32 17'), 0)).toBeUndefined();
      expect(storedPreview(stored('2 9 8 32 17'), 0)).toBeUndefined();
      expect(storedPreview(stored('9000 1 36000 32 17'), 0)).toBeUndefined();
      expect(storedPreview(bytes('\r\n%AI26_EndPlacedObjectPreview'), 0)).toBeUndefined();
    });
  });

  it('fits a linked picture into its box, first row along the top once the page turns it upright', () => {
    // The file counts y down, so the box's lower y is the top of the picture on the page.
    const matrix = pictureInBox([1, 0, 0, -1, 0, 100], [10, 20, 30, 40]);
    expect(matrix).toEqual([20, 0, 0, 20, 10, 60]);
  });

  it('draws the box of a missing picture with both diagonals', () => {
    const geometry = new Geometry();
    const { outlines, bounds } = crossedBox(geometry, [20, 0, 0, 10, 5, 5]);
    expect(bounds).toEqual([5, 5, 25, 15]);
    expect(outlines).toEqual([{ from: 0, to: 9, coords: 0 }]);
    // Four corners, then each diagonal as a line of its own.
    expect(geometry.coordCount).toBe(16);
  });
});
