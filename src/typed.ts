/** Text set by the browser, in a font it knows by name. */
import { cssFont, fitOf, type DeviceFont, type Fit } from './fonts.js';
import type { TextRun } from './scene.js';

/** A run's fit, and how far above its baseline the middle of this font's small letters lies, for a rule through them. */
type Fitted = Fit & { middle: number };
export type Fits = WeakMap<TextRun, Fitted>;

/** Measured once for each run, with the context's font already set. */
function fit(ctx: OffscreenCanvasRenderingContext2D, run: TextRun, standIn: boolean, fits: Fits): Fitted {
  let known = fits.get(run);
  if (!known) {
    ctx.letterSpacing = ctx.wordSpacing = '0px';
    const middle = run.rules?.some((rule) => rule.top === undefined) ? ctx.measureText('x').actualBoundingBoxAscent / 2 : 0;
    fits.set(run, (known = { ...fitOf(run, (text) => ctx.measureText(text).width, standIn), middle }));
  }
  return known;
}

/**
 * Sets a run on a context whose space is the run's own. `paint` is called for its fill and then for its line, with
 * what draws that once the context has its style.
 */
export function setRun(
  ctx: OffscreenCanvasRenderingContext2D,
  run: TextRun,
  font: DeviceFont | undefined,
  fits: Fits,
  paint: (what: 'fill' | 'stroke', draw: () => void) => void,
): void {
  ctx.font = font ? cssFont(font.look, font.family, run.size) : `${run.size}px sans-serif`;
  ctx.fontVariantCaps = run.smallCaps ? 'small-caps' : 'normal';
  ctx.textRendering = 'geometricPrecision';
  const fitted = fit(ctx, run, !font?.family, fits);
  // Canvas text hangs below its baseline, while the page's y points up.
  ctx.scale(1, -1);
  ctx.wordSpacing = `${fitted.word}px`;
  ctx.textAlign = run.centred ? 'center' : 'start';
  const set = (one: (text: string, x: number) => void) => {
    let spaced = NaN;
    for (const [text, x, letter, stretch] of fitted.pieces) {
      if (letter !== spaced) ctx.letterSpacing = `${(spaced = letter)}px`;
      if (stretch === 1) one(text, x);
      else {
        ctx.scale(stretch, 1);
        one(text, x / stretch);
        ctx.scale(1 / stretch, 1);
      }
    }
  };
  const { stroke } = run;
  if (run.fill)
    paint('fill', () => {
      set((text, x) => ctx.fillText(text, x, 0));
      for (const rule of run.rules ?? []) ctx.fillRect(rule.from, -(rule.top ?? fitted.middle + rule.thickness / 2), rule.to - rule.from, rule.thickness);
    });
  if (stroke)
    paint('stroke', () => {
      ctx.lineWidth = stroke.width;
      ctx.lineJoin = (['miter', 'round', 'bevel'] as const)[stroke.join] ?? 'miter';
      ctx.miterLimit = Math.max(1, stroke.miter);
      ctx.setLineDash(stroke.dash as number[]);
      ctx.lineDashOffset = stroke.dashOffset;
      set((text, x) => ctx.strokeText(text, x, 0));
    });
  ctx.letterSpacing = ctx.wordSpacing = '0px';
  ctx.fontVariantCaps = 'normal';
  ctx.textAlign = 'start';
}
