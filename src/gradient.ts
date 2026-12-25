import type { Channels, GradientStop, SpotMix, Tone } from './scene.js';

export interface FileStop extends Tone {
  /** 0–100 */
  at: number;
  /** Where the halfway colour sits between this stop and the next higher one, 0–100. */
  middle: number;
  alpha: number;
}

export const between = (a: number, b: number, t: number) => a + (b - a) * t;

/** The colour part of the way from one to another, each ink on its own. */
export function mix(a: Tone, b: Tone, t: number): Tone {
  const color = a.color.map((v, i) => between(v, b.color[i]!, t)) as unknown as Channels;
  if (!a.spots?.length && !b.spots?.length) return { color };
  const amounts = new Map<number, [number, number]>();
  for (const [ink, amount] of a.spots ?? []) amounts.set(ink, [amount, 0]);
  for (const [ink, amount] of b.spots ?? []) amounts.set(ink, [amounts.get(ink)?.[0] ?? 0, amount]);
  const spots: SpotMix = [...amounts].map(([ink, [from, to]]) => [ink, between(from, to, t)]);
  return { color, spots };
}

const STEPS = 8;
/** Stops this close, in hundredths of the ramp, lie on each other: a file keeps such a pair a hair apart to hold their order. */
const SAME_PLACE = 0.01;

/**
 * Sorts the stops and expands moved midpoints into extra stops, positions 0–1.
 * Of two stops that both lie at the very end of the ramp, or both at its very start, the outer one
 * is left out: it has no width, and Illustrator goes on past the end in the colour of the inner one.
 */
export function expandStops(stops: readonly FileStop[]): GradientStop[] {
  const sorted = [...stops].sort((a, b) => a.at - b.at);
  while (sorted.length > 2 && sorted.at(-2)!.at > 100 - SAME_PLACE) sorted.pop();
  while (sorted.length > 2 && sorted[1]!.at < SAME_PLACE) sorted.shift();
  const out: GradientStop[] = [];
  sorted.forEach((s, i) => {
    out.push({ at: s.at / 100, alpha: s.alpha, color: s.color, ...(s.spots && { spots: s.spots }) });
    const next = sorted[i + 1];
    if (!next || Math.abs(s.middle - 50) < 0.5 || next.at <= s.at) return;
    // The curve starts at the end that lies farther from the midpoint.
    const turned = s.middle < 50;
    const power = Math.log(0.5) / Math.log(Math.min(0.99, Math.max(s.middle, 100 - s.middle) / 100));
    for (let k = 1; k < STEPS; k++) {
      const t = k / STEPS;
      const eased = turned ? 1 - (1 - t) ** power : t ** power;
      out.push({ at: (s.at + (next.at - s.at) * t) / 100, alpha: between(s.alpha, next.alpha, eased), ...mix(s, next, eased) });
    }
  });
  return out;
}
