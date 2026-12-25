/**
 * The press assumed when a file names none: US Web Coated (SWOP), which Adobe apps assume
 * too unless they are set up otherwise.
 */
import type { ScreenColors } from './color.js';
import { pressTable } from './icc.js';
import { ASKED, PRINTED } from './presscode.js';
import type { Channels } from './scene.js';

/** The press assumed when nothing names one. */
export const STANDARD_PRESS = 'US Web Coated (SWOP)';

/**
 * A table from its text. The numbers of all its cells follow one another, first for one value and then for the next.
 * Each is how far off a guess is, as a character: the guess goes on straight from the cells before it, along the
 * first two of the `inputs` that have one.
 */
export function unfold(text: string, values: number, steps: number, inputs: readonly number[]): Uint8Array {
  const cells = text.length / values;
  const table = new Uint8Array(text.length);
  for (let value = 0; value < values; value++) {
    const known = (cell: number) => table[cell * values + value]!;
    for (let cell = 0; cell < cells; cell++) {
      let [one, two] = [0, 0];
      for (const input of inputs) {
        const back = steps ** input;
        if (Math.floor(cell / back) % steps === 0) continue;
        if (one) {
          two = back;
          break;
        }
        one = back;
      }
      const guess = one && known(cell - one) + (two && known(cell - two) - known(cell - one - two));
      const off = text.charCodeAt(value * cells + cell) - 40;
      table[cell * values + value] = Math.max(0, Math.min(255, guess)) + (off % 2 ? -(off + 1) / 2 : off / 2);
    }
  }
  return table;
}
let press: ReturnType<typeof pressTable> | undefined;
const built = () => (press ??= pressTable(STANDARD_PRESS, unfold(PRINTED, 3, 5, [1, 3, 2, 0]), unfold(ASKED, 4, 9, [0, 2, 1])));

/** The screen colour of an ink mix on that press, 0–255. */
export const cmykToRgb = (ink: Channels): [number, number, number] => built().toRgb(ink);

/** Its screen colours for a grid of ink mixes. */
export const pressColors: ScreenColors = { near: (ink) => built().colors.near(ink), whole: () => built().colors.whole() };

/** The ink mix that press is asked for to print a screen colour (sRGB, 0–1). */
export const rgbToPress = (rgb: readonly number[]): Channels => built().toInk(rgb);
