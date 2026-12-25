/** The part for PostScript, see `parts.ts`. */
import { indexOfBytes } from './bytes.js';
import { jpegPart } from './parts.js';
import { lackedJpeg, useJpeg } from './ps/decode.js';
import * as read from './ps/read.js';
import type { Scene } from './scene.js';

export { readLetters } from './ps/read.js';
/** Where a bundler put this file. */
export const address = import.meta.url;

/** A program can also spell the name of the JPEG filter where a search does not see it. It then runs a second time. */
export async function readPostScript(file: Uint8Array): Promise<Scene> {
  if (indexOfBytes(file, 'DCTDecode') >= 0) await readyJpeg();
  else {
    const scene = read.readPostScript(file);
    if (!lackedJpeg()) return scene;
    await readyJpeg();
  }
  return read.readPostScript(file);
}
const readyJpeg = async () => useJpeg((await jpegPart()).jpeg);
