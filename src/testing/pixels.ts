/** Draws made-up designs with the real kernel, and reads what became of single pixels. */
import { vi } from 'vitest';
import { InkPainter } from '../painter.js';
import type { DrawOptions, Page } from '../painting.js';
import { parsePgf } from '../pgf.js';
import { pressColors } from '../press.js';
import type { View } from '../protocol.js';
import type { Scene } from '../scene.js';
import { pgf } from './fixtures.js';

/** Stands in for the browser's picture: what it would show is only its bytes. */
export function fakeBitmaps(): void {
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
      private bytes?: Uint8ClampedArray;
      getContext = () => ({ canvas: this, putImageData: ({ data }: { data: Uint8ClampedArray }) => (this.bytes = data.slice()) });
      transferToImageBitmap = () => Object.assign(this.bytes!, { close: () => undefined });
    },
  );
}

export const read = (body: string, setup?: string, rgb?: boolean): Scene => parsePgf(pgf([{ name: 'A', body }], setup, rgb));
/** All of the made-up artboard, 200 × 100 points, or as much of it as is said. */
export const viewAt = (scale = 1, more: Partial<View> = {}): View => ({ x: 0, top: 100, scale, width: 200 * scale, height: 100 * scale, ...more });
export const plain: DrawOptions = { hidden: new Set(), overprint: false, outline: false };

export interface Drawn {
  painter: InkPainter;
  page: Page;
  /** The inks at a point of the page, in steps of 255: the four of the press, then each named one. */
  ink(x: number, y: number): number[];
  /** Everything there is on the page. */
  all(): number[][];
  /** The finished picture's red, green and blue at a point of the page. */
  shown(x: number, y: number): number[];
  picture(): Uint8ClampedArray;
}
export function drawn(
  scene: Scene | string,
  { view = viewAt(), options = plain, straight = false, painter = new InkPainter(typeof scene === 'string' ? read(scene) : scene, pressColors) } = {} as {
    view?: View;
    options?: DrawOptions;
    straight?: boolean;
    painter?: InkPainter;
  },
): Drawn {
  const page = painter.page(straight);
  const steps = painter.draw(page, view, options);
  while (!steps.next().done);
  const at = (x: number, y: number) => [Math.floor((x - view.x) * view.scale), Math.floor((view.top - y) * view.scale)] as const;
  const inks = (x: number, y: number) => painter.inkAt(page, x, y).map((v) => Math.round(v * 255));
  const picture = () => painter.show(page, { plates: [] }) as unknown as Uint8ClampedArray;
  return {
    painter,
    page,
    ink: (x, y) => inks(...at(x, y)),
    all: () => Array.from({ length: view.width * view.height }, (_, i) => inks(i % view.width, Math.floor(i / view.width))),
    picture,
    shown(x, y) {
      const [px, py] = at(x, y);
      const from = (py * view.width + px) * 4;
      return [...picture().subarray(from, from + 3)];
    },
  };
}
