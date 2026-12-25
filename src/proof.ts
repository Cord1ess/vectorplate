import { inkAt, measure, proofPixels } from './plainloops.js';
import type { Plate, Surface } from './plates.js';
import type { Channels } from './scene.js';
import { artBoxFrom, type Measured } from './summary.js';

/** How finished plates are shown. Changing it never redraws the artwork. */
export interface ProofOptions {
  /** Which plates to show: C, M, Y, K, then each named ink. One that is not listed is shown. */
  plates: readonly boolean[];
  /** Highlight everything above this total ink, in percent. */
  inkLimit?: number;
}

type Pixels = Uint8ClampedArray<ArrayBuffer>;
const readFrom = (plates: readonly Plate[], x: number, y: number, width: number, height: number) =>
  plates.map(({ ctx }) => ctx.getImageData(x, y, width, height).data) as unknown as readonly [Pixels, ...Pixels[]];

/** Turns ink plates into screen colour. */
export class Proofer {
  private readonly ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;

  /** `table`: the screen colours of the document's press. `spots`: for each named ink, the mix of press inks that shows it at full strength. */
  constructor(
    private readonly table: Uint8Array,
    private readonly spots: readonly Channels[] = [],
  ) {}

  /** The ink on finished plates. */
  measure({ plates }: Surface): Measured {
    const { width, height } = plates[0]!.ctx.canvas;
    const read = readFrom(plates, 0, 0, width, height);
    if (plates[0]!.kind !== 'rgb') return measure(read, width, height);
    const art = artBoxFrom(read, width, height);
    return art ? { art } : {};
  }

  /** The amount of each ink on one pixel of them. */
  inkAt({ plates }: Surface, x: number, y: number): number[] {
    const [cmy, k, ...named] = readFrom(plates, x, y, 1, 1);
    return [...inkAt(cmy, k), ...named.flatMap((canvas) => inkAt(canvas, undefined).slice(0, 3))];
  }

  /** The picture of finished plates. */
  proof({ plates }: Surface, options: ProofOptions): ImageBitmap {
    const { ctx } = this;
    const { kind, ctx: light } = plates[0]!;
    const { width, height } = light.canvas;
    Object.assign(ctx.canvas, { width, height });
    if (kind === 'rgb') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(light.canvas, 0, 0);
    } else {
      const read = readFrom(plates, 0, 0, width, height);
      proofPixels(read, this.table, this.spots, options);
      ctx.putImageData(new ImageData(read[0], width, height), 0, 0);
    }
    return ctx.canvas.transferToImageBitmap();
  }
}
