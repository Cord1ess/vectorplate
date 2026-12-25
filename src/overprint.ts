/** What an overprinting object does to each plate, following the PDF rules with overprint mode 1. */
import type { PlateKind } from './plates.js';
import type { Paint, Tone } from './scene.js';

/**
 * - `skip`: it carries no ink for this plate, so what is there stays
 * - `replace`: its ink takes the place of what is there
 * - `some`: only the inks `carried` lists are replaced
 * - `darken`: RGB documents have no plates; the darker colour wins
 */
export type Overprint = 'skip' | 'replace' | 'some' | 'darken';
export type Carried = [boolean, boolean, boolean];

const named = (tones: readonly Tone[], canvas: number): Carried => {
  const out: Carried = [false, false, false];
  for (const { spots = [] } of tones) for (const [ink] of spots) if (Math.floor(ink / 3) === canvas) out[ink % 3] = true;
  return out;
};

/**
 * Which of a plate's three inks a paint carries. A flat colour carries the press inks it has
 * some of. A blend mixed from press inks carries all four, zero or not. A named ink is carried
 * wherever the paint names it, even at nothing.
 */
export function carried(paint: Paint, kind: PlateKind): Carried {
  if (typeof kind === 'number') return named(paint.kind === 'solid' ? [paint] : paint.stops, kind);
  if (paint.kind !== 'solid') {
    const press = paint.stops.some((stop) => stop.color.some((v) => v > 0));
    return [press, press, press];
  }
  const [c, m, y, k] = paint.color;
  return kind === 'k' ? [k > 0, k > 0, k > 0] : [c > 0, m > 0, y > 0];
}

/** `spots` is how many named inks the document has: the last canvas of them may hold fewer than three. */
export function overprintOn(kind: PlateKind, paint: Paint, spots: number): Overprint {
  if (kind === 'rgb') return 'darken';
  const count = carried(paint, kind).filter(Boolean).length;
  const all = typeof kind === 'number' ? Math.min(3, spots - kind * 3) : 3;
  if (count === 0) return 'skip';
  // A see-through blend cannot be laid over a copy of what is beneath it.
  const exact = paint.kind === 'solid' || paint.stops.every((stop) => stop.alpha >= 1);
  return count >= all || !exact ? 'replace' : 'some';
}

/**
 * The inks of a page of `painter.ts` that an overprinting paint puts in place of what is there: a byte of ones for each.
 * `canvas`: the place of a page of three named inks, or `ink` for the page of the four press inks.
 */
export function inksOf(paint: Paint, canvas: number | 'ink'): number {
  const own = typeof canvas === 'number' ? carried(paint, canvas) : [...carried(paint, 'cmy'), carried(paint, 'k')[0]];
  return own.reduce((bits, mine, ink) => (mine ? bits | (255 << (ink * 8)) : bits), 0);
}
