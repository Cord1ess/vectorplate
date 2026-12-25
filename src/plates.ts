import { meets, type PixelBox } from './reuse.js';
import type { Paint, Tone } from './scene.js';

/**
 * Artwork is painted once for cyan, magenta and yellow (as the light each
 * leaves behind: red, green, blue), once for black, and once more for every
 * three named inks; a number is the place of such a canvas. Drawing in ink
 * space keeps blends, gradients and transparency true to the press, and lets
 * plates be switched without drawing again. RGB documents use one plain plate.
 */
export type PlateKind = 'cmy' | 'k' | 'rgb' | number;

export const platesFor = (rgb: boolean, spots: number): PlateKind[] =>
  rgb ? ['rgb'] : ['cmy', 'k', ...Array.from({ length: Math.ceil(spots / 3) }, (_, canvas) => canvas)];

/**
 * The blend modes that work on one ink at a time and leave paper as it is where both layers are
 * paper. A named ink takes part in these alone; in any other mode it is laid plainly, as PDF rules.
 */
const INK_BY_INK: ReadonlySet<string> = new Set([
  'source-over',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  // Not blend modes of a design, but how the renderer cuts a shape out and puts another in its place.
  'destination-out',
  'lighter',
]);

/** A blend mode as one plate takes it. */
export const blendOn = (kind: PlateKind, blend: GlobalCompositeOperation): GlobalCompositeOperation =>
  typeof kind === 'number' && !INK_BY_INK.has(blend) ? 'source-over' : blend;

export interface Plate {
  kind: PlateKind;
  ctx: OffscreenCanvasRenderingContext2D;
}
/** Canvases that share one position: pixel (0, 0) sits at (x, y) of the output. */
export interface Surface {
  plates: Plate[];
  x: number;
  y: number;
  width: number;
  height: number;
  /** Nothing has been painted on it: it is clear all over. */
  fresh?: boolean;
  /** How many clips of the browser's own are in force on it. */
  clips?: number;
}
/** For each plate of a page the box around all that was painted on it: outside it the plate is bare. */
export type Laid = (PixelBox | undefined)[];

/** Nothing was painted on a plate in a box, going by the box around all that was. */
export const isBare = (laid: PixelBox | undefined, box: PixelBox) => !laid || !meets(laid, box);

const level = (v: number) => (Math.max(0, Math.min(1, v)) * 255).toFixed(1);

/** The light a colour leaves on one plate, 0–1 for each of its three inks. */
export function lightOn(tone: Tone, kind: PlateKind): [number, number, number] {
  const [c, m, y, k] = tone.color;
  if (kind === 'rgb') return [c, m, y];
  if (kind === 'k') return [1 - k, 1 - k, 1 - k];
  if (kind === 'cmy') return [1 - c, 1 - m, 1 - y];
  const light: [number, number, number] = [1, 1, 1];
  for (const [ink, amount] of tone.spots ?? []) if (Math.floor(ink / 3) === kind) light[ink % 3] = 1 - amount;
  return light;
}

/** True when a colour has no ink for a plate: painted there, it leaves bare paper as it is. */
export const leavesPaper = (tone: Tone, kind: PlateKind): boolean => lightOn(tone, kind).every((light) => light >= 1);

export function css(tone: Tone, kind: PlateKind, alpha = 1): string {
  const parts = lightOn(tone, kind).map(level).join(' ');
  return alpha >= 1 ? `rgb(${parts})` : `rgb(${parts} / ${Math.max(0, alpha).toFixed(4)})`;
}

export function newContext(width: number, height: number): OffscreenCanvasRenderingContext2D {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This browser cannot draw off screen');
  return ctx;
}

/** Scratch canvases come in sizes that are multiples of this. */
const STEP = 64;
const stepped = (size: number) => Math.ceil(size / STEP) * STEP;

/**
 * Hands out scratch canvases and takes them back, so groups do not allocate. A canvas is
 * never much larger than what is asked of it: a browser copies a whole canvas when one that
 * was drawn from is painted on again, however few of its pixels were wanted. It comes clear
 * over the size asked for and no further, so whoever takes one reads and writes that much
 * only, and leaves no clip on it. With `clear` false it comes with whatever was on it.
 */
export class SurfacePool {
  private readonly free: OffscreenCanvasRenderingContext2D[] = [];

  take(kinds: readonly PlateKind[], x: number, y: number, width: number, height: number, clear = true): Surface {
    return { x, y, width, height, fresh: clear, plates: kinds.map((kind) => ({ kind, ctx: this.context(width, height, clear) })) };
  }
  give(surface: Surface): void {
    for (const { ctx } of surface.plates) {
      // The ones kept longest are dropped first: the sizes in use change as the picture is drawn.
      if (this.free.length === 32) this.free.shift();
      this.free.push(ctx);
    }
  }
  private context(width: number, height: number, clear: boolean): OffscreenCanvasRenderingContext2D {
    const [w, h] = [stepped(width), stepped(height)];
    const at = this.free.findLastIndex(({ canvas }) => canvas.width >= width && canvas.height >= height && canvas.width <= w * 2 && canvas.height <= h * 2);
    if (at < 0) return newContext(w, h);
    const ctx = this.free.splice(at, 1)[0]!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (clear) ctx.clearRect(0, 0, width, height);
    return ctx;
  }
}

export function gradientFor(paint: Exclude<Paint, { kind: 'solid' }>, kind: PlateKind, ctx: OffscreenCanvasRenderingContext2D): CanvasGradient {
  let gradient: CanvasGradient;
  if (paint.kind === 'radial') gradient = ctx.createRadialGradient(paint.focus[0], paint.focus[1], 0, 0, 0, 1);
  else {
    // Bands run along the matrix's second axis, which need not be square to the first.
    const [a, b, c, d, e, f] = paint.matrix;
    const det = a * d - b * c;
    const [gx, gy] = [d / det, -c / det];
    const g2 = gx * gx + gy * gy;
    const ok = Number.isFinite(g2) && g2 > 0;
    gradient = ctx.createLinearGradient(e, f, ok ? e + gx / g2 : e + a, ok ? f + gy / g2 : f + b);
  }
  for (const s of paint.stops) gradient.addColorStop(Math.max(0, Math.min(1, s.at)), css(s, kind, s.alpha));
  return gradient;
}

/**
 * Turns the pixels of mask art into how far each one opens the mask, as their alpha. The black ink is
 * added to each other ink, as the PDF standard has it: rich black closes a mask for good. Were they
 * multiplied, 3% would be left, and a stack of glows would show it.
 */
export function openBy(pixels: Uint8ClampedArray, black: Uint8ClampedArray | undefined, grey: boolean, inverted: boolean): void {
  for (let i = 0; i < pixels.length; i += 4) {
    const ink = black ? 255 - black[i]! : 0;
    const lit = (channel: number) => Math.max(0, pixels[i + channel]! - ink);
    const light = ((grey ? lit(0) : 0.3 * lit(0) + 0.59 * lit(1) + 0.11 * lit(2)) * pixels[i + 3]!) / 255;
    pixels[i + 3] = inverted ? 255 - light : light;
  }
}
