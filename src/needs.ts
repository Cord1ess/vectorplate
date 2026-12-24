import { DesignError } from './errors.js';

/** The parts of a browser that nothing can stand in for. */
export type BrowserParts = Partial<Pick<typeof globalThis, 'OffscreenCanvas' | 'DecompressionStream' | 'Array'>>;

/** Told to the page as it is. */
export class TooOld extends DesignError {
  constructor(part: string) {
    super(`This browser cannot show designs: it has no ${part}`, 'old-browser');
  }
}

/** Ends with a clear message where the browser lacks something, before a file gets the blame for it. */
export function checkBrowser(scope: BrowserParts = globalThis): void {
  if (!scope.OffscreenCanvas) throw new TooOld('OffscreenCanvas');
  if (!new scope.OffscreenCanvas(1, 1).getContext('2d')) throw new TooOld('2D drawing in an OffscreenCanvas');
  if (!scope.DecompressionStream) throw new TooOld('DecompressionStream');
  if (!scope.Array?.prototype.findLast) throw new TooOld('Array.findLast');
}
