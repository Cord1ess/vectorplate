import { after, startKernel, type Kernel } from './kernel.js';
import type { Geometry } from './scene.js';

/** The most text that is with the kernel at once, and how near its end it is not used where there is more. */
const WINDOW = 1 << 14;
const SPARE = 256;
/** Where among the numbers the notes start, and how many numbers each has. */
const FIRST = 8;
export const NOTE = 7;
/** The most that so much text can hold: `0 0 m` and `f` are the shortest outline, and a `v` line makes the most of its length. */
const NOTES = FIRST + (WINDOW / 8) * NOTE;
const VERBS = WINDOW / 4;
const COORDS = (WINDOW / 10) * 6 + 6;

/** The piece of a document that is with the kernel. Each reader has its own, and only that of one can be there. */
export interface Window {
  from: number;
  to: number;
}

/** Reads outlines, plain colours and what paints them, many lines at a time (`kernel/outlines.ts`). */
export class Outlines {
  private readonly text: Uint8Array;
  private readonly verbs: Uint8Array;
  private readonly coords: Float32Array;
  /**
   * The notes of the last reading, from `FIRST` on: the operator, how many segments and coordinates
   * there were by then, and either the four inks of a colour or the box of a painted outline.
   */
  readonly numbers: Float64Array;
  readonly first = FIRST;
  private there?: Window;

  constructor(private readonly kernel: Kernel) {
    const text = after(kernel.calls.freeAt.value, 0);
    const numbers = after(text, WINDOW + 2);
    const coords = after(numbers, NOTES * 8);
    const verbs = after(coords, COORDS * 4);
    const memory = kernel.room(after(verbs, VERBS));
    this.text = new Uint8Array(memory, text, WINDOW + 2);
    this.numbers = new Float64Array(memory, numbers, NOTES);
    this.coords = new Float32Array(memory, coords, COORDS);
    this.verbs = new Uint8Array(memory, verbs, VERBS);
  }

  /**
   * Reads on from `pos`, with the pen at `x`, `y`; `begun` tells whether an outline was started
   * before. What it finds goes into `geometry`. Gives how many notes there are; `numbers` starts with
   * how many bytes were read, and has at 6 and 7 where the pen is then.
   */
  read(b: Uint8Array, pos: number, window: Window, geometry: Geometry, x: number, y: number, begun: boolean): number {
    const { text, numbers, verbs, coords } = this;
    if (this.there !== window || pos < window.from || pos >= window.to || (pos > window.to - SPARE && window.to < b.length)) {
      this.there = window;
      window.from = pos;
      window.to = Math.min(b.length, pos + WINDOW);
      text.set(b.subarray(pos, window.to));
      text[window.to - pos] = 0;
    }
    numbers[6] = x;
    numbers[7] = y;
    const notes = this.kernel.calls.readOutlines(text.byteOffset + pos - window.from, verbs.byteOffset, coords.byteOffset, numbers.byteOffset, begun);
    if (numbers[0]) geometry.append(verbs, numbers[1]!, coords, numbers[2]!);
    return notes;
  }
}

let outlines: Outlines | undefined;
/** The one reader there is, or nothing without a kernel. */
export function outlineReader(): Outlines | undefined {
  if (outlines) return outlines;
  const kernel = startKernel();
  return (outlines = kernel && new Outlines(kernel));
}
