/**
 * What the worker asks of whatever draws a design. `painter.ts` does it in the memory of the kernel.
 * Where a site forbids WebAssembly, `canvaspainter.ts` does it on canvases of the browser.
 */
import type { ScreenColors } from './color.js';
import type { DeviceFont } from './fonts.js';
import { hasKernel, plainLoops } from './kernel.js';
import type { Traced } from './letters.js';
import { InkPainter } from './painter.js';
import type { Look, View } from './protocol.js';
import type { Reuse } from './reuse.js';
import type { Channels, ImageNode, Scene } from './scene.js';
import type { Measured } from './summary.js';

export interface DrawOptions {
  hidden: ReadonlySet<number>;
  overprint: boolean;
  /** Bare outlines, like Illustrator's Outline mode. */
  outline: boolean;
}

/** A picture under way or done. Only the painter that made it knows what is in it. */
export interface Page {
  /** In screen colours from the start, and not in ink: see `mixing.ts`. */
  readonly straight: boolean;
  /** What was on it is gone, and it is clean paper for the next view. */
  blank?: boolean;
}

/** Tells after each step whether what is there so far can be shown: not while art that is see-through as a whole still hides what lies under it. */
export type Steps = Generator<boolean, void>;

export interface Painter {
  page(straight: boolean): Page;
  /** The design is so small that drawing it anew takes less than moving what is there. */
  readonly small: boolean;
  /** Draws a view in small steps. It can be stopped early by calling `return()` on them. */
  draw(page: Page, view: View, options: DrawOptions): Steps;
  /** Moves a finished picture and draws only what came into sight. Stopped early, it leaves the old picture whole. */
  move(page: Page, view: View, options: DrawOptions, reuse: Reuse): Steps;
  /** What is on a page by now, as the look has it. */
  show(page: Page, look: Pick<Look, 'plates' | 'inkLimit'>): ImageBitmap;
  /** The amount of each ink at a pixel. */
  inkAt(page: Page, x: number, y: number): number[];
  measure(page: Page): Measured;
  free(page: Page): void;
  /** Whether a view can be drawn straight, with these layers hidden. */
  suits(hidden: readonly number[], overprint: boolean): boolean;
  /** The shrunk pictures that a view needs finer, each with the step it is wanted at. Those in patterns and masks only show as they are drawn. */
  wanting(view: View, hidden: ReadonlySet<number>): Map<ImageNode, number>;
  /** The pictures that have been drawn too coarse since this was last asked, for want of finer samples. */
  takeCoarse(): Map<ImageNode, number>;
  /** Gets ready for the next view after the one on this page, a few milliseconds at a time. False once there is nothing left to do. */
  ahead(page: Page): boolean;
  /** Gives a shrunk picture other samples, averaged `by` × `by` to one. */
  resample(node: ImageNode, by: number, samples: Uint8Array): void;
  /** Lets go of everything. */
  end(): void;
}

/**
 * `press`: the screen colours of the document's press. `fonts`: the scene's fonts as this device has them, in the
 * same order. `toInk`: the inks that press is asked for to print a screen colour. `traced`: the shapes of the text runs
 * whose font file is known.
 */
export type NewPainter = new (
  scene: Scene,
  press: ScreenColors,
  fonts?: readonly DeviceFont[],
  toInk?: (rgb: readonly number[]) => Channels,
  traced?: Traced,
) => Painter;
export const painterHere = (): NewPainter => (hasKernel() ? InkPainter : plainLoops().CanvasPainter);
