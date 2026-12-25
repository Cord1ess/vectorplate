/** Paints with the browser's own canvas, one for each plate, where there is no kernel to do it. */
import type { ScreenColors } from './color.js';
import type { DeviceFont } from './fonts.js';
import type { Traced } from './letters.js';
import type { DrawOptions, Page, Painter, Steps } from './painting.js';
import { newContext, type Surface } from './plates.js';
import { Proofer, type ProofOptions } from './proof.js';
import type { View } from './protocol.js';
import { plateKinds, Renderer } from './render.js';
import type { Reuse } from './reuse.js';
import type { Channels, ImageNode, Scene } from './scene.js';

interface Plates extends Page {
  surface: Surface;
}

export class CanvasPainter implements Painter {
  private readonly renderer: Renderer;
  private readonly proofer: Proofer;

  constructor(
    private readonly scene: Scene,
    press: ScreenColors,
    fonts: readonly DeviceFont[] = [],
    toInk?: (rgb: readonly number[]) => Channels,
    traced?: Traced,
  ) {
    this.renderer = new Renderer(scene, fonts, toInk, traced);
    this.proofer = new Proofer(
      scene.colorMode === 'rgb' ? new Uint8Array(0) : press.whole(),
      scene.spots.map((spot) => spot.looksLike),
    );
  }

  readonly small = false;
  /** Always in ink. */
  suits = (): boolean => false;
  page(): Plates {
    const plates = plateKinds(this.scene).map((kind) => ({ kind, ctx: newContext(1, 1) }));
    return { straight: false, surface: { x: 0, y: 0, width: 1, height: 1, plates } };
  }
  *draw({ surface }: Plates, view: View, options: DrawOptions): Steps {
    Object.assign(surface, { width: view.width, height: view.height });
    for (const _ of this.renderer.draw(surface, view, options)) yield true;
  }
  *move({ surface }: Plates, view: View, options: DrawOptions, reuse: Reuse): Steps {
    for (const _ of this.renderer.move(surface, view, options, reuse)) yield true;
  }
  show = ({ surface }: Plates, look: ProofOptions): ImageBitmap => this.proofer.proof(surface, look);
  inkAt = ({ surface }: Plates, x: number, y: number): number[] => this.proofer.inkAt(surface, x, y);
  measure = ({ surface }: Plates) => this.proofer.measure(surface);
  /** A canvas lets go of its pixels at once when it is made empty, and otherwise only when the browser tidies up. */
  free({ surface }: Plates): void {
    for (const { ctx } of surface.plates) ctx.canvas.width = 0;
  }
  wanting = (view: View, hidden: ReadonlySet<number>) => this.renderer.wanting(view, hidden);
  takeCoarse = () => this.renderer.takeCoarse();
  ahead = (): boolean => false;
  resample = (node: ImageNode, by: number, samples: Uint8Array) => this.renderer.resample(node, by, samples);
  end(): void {}
}
