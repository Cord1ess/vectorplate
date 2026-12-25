import { makeReady, pictureOf, tidyRoom } from './handover.js';

/** The canvases that were made, by their size, and the pixels each was given. */
const made: { size: string; given: unknown[] }[] = [];

beforeEach(() => {
  made.length = 0;
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      private readonly note = { size: '', given: [] as unknown[] };
      constructor(
        readonly width: number,
        readonly height: number,
      ) {
        this.note.size = `${width}x${height}`;
        made.push(this.note);
      }
      getContext() {
        return { canvas: this, fillRect() {}, getImageData() {}, putImageData: ({ data }: ImageData) => this.note.given.push(data) };
      }
      transferToImageBitmap() {
        return this.note;
      }
    },
  );
});

describe('handing pictures over', () => {
  const pixels = new Uint8ClampedArray(4 * 2 * 4);

  it('uses the room that was made, once, and only for a picture of its size', () => {
    expect([makeReady(4, 2), makeReady(4, 2)]).toEqual([true, false]);
    expect(pictureOf(pixels, 4, 2)).toBe(made[0]);
    expect(pictureOf(pixels, 4, 2)).toBe(made[1]);
    makeReady(4, 2);
    expect(pictureOf(pixels, 2, 4)).toBe(made[3]);
    expect(made.map(({ size, given }) => [size, given.length])).toEqual([
      ['4x2', 1],
      ['4x2', 1],
      ['4x2', 0],
      ['2x4', 1],
    ]);
  });

  it('keeps the room for the next design, unless it is large', () => {
    makeReady(4, 2);
    tidyRoom();
    expect(makeReady(4, 2)).toBe(false);
    makeReady(4000, 4000);
    tidyRoom();
    expect(makeReady(4000, 4000)).toBe(true);
  });
});
