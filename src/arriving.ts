import type { Shrunk } from './sieve.js';

/** A document that is read while it is still being unpacked. */
export interface Arriving {
  /** What is there so far. A part taken from it is empty once more has come, and has to be taken again. */
  readonly data: Uint8Array;
  /** Nothing more will come. */
  readonly done: boolean;
  /** The pictures in `data` that were averaged on the way, by where their samples start. */
  readonly shrunk: ReadonlyMap<number, Shrunk>;
  /** Waits until there is more than now, or the end is known. Fails when the file cannot be read on. */
  more(): Promise<void>;
}
