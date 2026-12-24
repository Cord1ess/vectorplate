import { DesignError, type ErrorCode } from '../errors.js';

/**
 * What a program may use before it is stopped. A few lines of PostScript can
 * ask for more than a browser has, and a tab that runs out of memory is gone.
 */
export interface Limits {
  /** Give up after this many steps or milliseconds: a file must not hang the viewer. */
  steps: number;
  ms: number;
  /** Give up sooner after this many steps in which the program read no further in its file and made nothing: it is going round in circles. */
  idle: number;
  /** Give up once the program has made this many bytes of values and drawing. */
  bytes: number;
}
export class TooMuchWork extends DesignError {
  constructor(message: string, code: ErrorCode = 'too-large') {
    super(message, code);
  }
}

/** A program that draws a design makes little; one that only repeats itself gets this far. */
const OWN_BYTES = 2 ** 27;
/** A one-bit picture unpacks to forty times the room it takes in the file, a packed one to more. */
const BYTES_PER_FILE_BYTE = 64;

export const limitsFor = (fileSize: number): Limits => ({ steps: 4e8, ms: 30_000, idle: 5e6, bytes: OWN_BYTES + BYTES_PER_FILE_BYTE * fileSize });

/** Rough sizes in memory, in bytes. */
export const SLOT = 8;
export const ENTRY = 64;
export const OBJECT = 48;
export const SEGMENT = 96;
export const STATE = 256;
export const NODE = 400;

/** Deepest stacks a program may build. Real interpreters stop far sooner. */
export const MOST_OPERANDS = 1_000_000;
export const MOST_DICTIONARIES = 2000;

/** Counts what a program makes. Nothing is ever given back, so a loop cannot make without end. */
export class Room {
  constructor(private left: number) {}

  take(bytes: number): void {
    // A size that is not a number must not get past the count.
    if (!((this.left -= bytes) >= 0)) throw new TooMuchWork('The file makes more than a browser can hold');
  }
  /** What may still be made. */
  get free(): number {
    return Math.max(0, this.left);
  }
}
