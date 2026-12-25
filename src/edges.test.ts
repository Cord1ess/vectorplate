import { describe, expect, it } from 'vitest';
import { thinOnce, type Part } from './edges.js';

const WIDE = 300;

/** A plate one pixel high that holds real pixels: every pixel is `at(x)`, a grey and how solid it is. */
function plate(at: (x: number) => [number, number]) {
  const pixels = new Uint8ClampedArray(WIDE * 4);
  for (let x = 0; x < WIDE; x++) pixels.set([at(x)[0], at(x)[0], at(x)[0], at(x)[1]], x * 4);
  let reads = 0;
  const ctx = {
    getImageData(x: number, _y: number, width: number) {
      reads++;
      return { data: pixels.slice(x * 4, (x + width) * 4), width };
    },
    putImageData: ({ data }: ImageData, x: number) => pixels.set(data, x * 4),
  };
  const part: Part = { ctx: ctx as unknown as OffscreenCanvasRenderingContext2D, x: 0, y: 0 };
  return { part, reads: () => reads, at: (x: number) => [pixels[x * 4], pixels[x * 4 + 3]] };
}

describe('the soft edge of an object in a knockout group', () => {
  // The object is at 100 on the group's background of 200, and half inside its edge pixel. There it was drawn half: 150.
  const edge = 4;
  const drawn = (there: number, solid = 255) => {
    const over = plate((x) => (x === edge ? [150, 255] : x < edge ? [100, 255] : [200, 255]));
    const shape = plate((x) => [0, x === edge ? 128 : x < edge ? 255 : 0]);
    const under = plate(() => [200, 255]);
    const page = plate(() => [there, solid]);
    thinOnce(over.part, shape.part, under.part, page.part, { width: WIDE, height: 1 });
    return { over, shape, page, under };
  };

  it('leaves no seam where the object of the group beneath has the same colour', () => {
    const { over, shape } = drawn(100);
    expect(over.at(edge)[0]).toBeCloseTo(100, -0.5);
    expect(over.at(edge)[1]).toBe(255);
    expect(shape.at(edge)[1]).toBe(255);
  });
  it('is the plain edge where nothing of the group lies beneath', () => {
    expect(drawn(200).over.at(edge)[0]).toBe(150);
  });
  it('keeps to what is there when the page is clear', () => {
    // Half of the background goes and nothing comes in its place: the object alone is left, half there.
    const [grey, solid] = drawn(0, 0).over.at(edge);
    expect(grey).toBeCloseTo(100, -0.5);
    expect(solid).toBeCloseTo(128, -0.5);
  });
  it('changes edge pixels only, and reads nothing else where there are none', () => {
    const { over, shape, under, page } = drawn(100);
    expect([over.at(1), over.at(250), shape.at(250)]).toEqual([
      [100, 255],
      [200, 255],
      [0, 0],
    ]);
    expect([shape.reads(), under.reads(), page.reads()]).toEqual([2, 1, 1]);
  });
});
