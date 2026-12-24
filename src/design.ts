/** From a design file to its scene: which of the two descriptions an EPS has of its artwork is shown. */
import { Unreachable } from './bytes.js';
import { NoNativeData, type Shell } from './container.js';
import { fillLinked } from './linked.js';
import { nativeInEps, type DesignFile, type Finer } from './native.js';
import { parsePgf } from './pgf.js';
import { ownFonts, printedFonts, type OwnFont } from './ownfonts.js';
import { readLetters, readPostScript } from './ps/read.js';
import type { Scene } from './scene.js';

export interface Reading {
  scene: Scene;
  /** Illustrator's own data, when the file has it. The document's settings are in it whichever description is shown. */
  native?: Uint8Array;
  /** Whether the scene was read from that data. */
  fromNative: boolean;
  /** Reads pictures of the scene again that were shrunk, when there are any. */
  finer?: Finer;
}

/**
 * An `.ai` is read from Illustrator's own data, and so is an EPS that has it: it knows layers,
 * live text and see-through art, where the printable part has them flattened. One thing only the
 * printable part has: a picture the artwork links to, which Illustrator's data leaves in its own
 * file. With such a picture the printable part is shown, when all of it can be drawn.
 *
 * A file that is cut off or damaged shows the artwork before that point and says that it stops
 * partway. In an EPS the printable part comes first, so it is often still whole when Illustrator's data is not.
 */
export async function readScene(file: DesignFile, room = Infinity): Promise<Reading> {
  if (file.kind === 'ai') {
    const scene = withArtwork(parsePgf(file.data, file.shrunk));
    if (scene.links.length && file.copy) await wholePictures(scene, file.copy);
    return { scene, native: file.data, fromNative: true, ...(file.finer && { finer: file.finer }) };
  }
  const native = await nativeInEps(file.data, room).catch(() => undefined);
  if (!native) return { scene: readPostScript(file.data), fromNative: false };
  const scene = parsePgf(native.data, native.shrunk);
  const printed = scene.incomplete ? printedPart(file.data, false) : scene.links.length ? printedPart(file.data, true) : undefined;
  return printed
    ? { scene: printed, native: native.data, fromNative: false }
    : { scene: withArtwork(scene), native: native.data, fromNative: true, ...(native.finer && { finer: native.finer }) };
}

/** The letter shapes the file brings for the text of a scene that was read from Illustrator's data. Damage to them must not keep the design shut. */
export async function broughtFonts(file: DesignFile, scene: Scene): Promise<(OwnFont | undefined)[]> {
  if (!scene.counts.texts) return [];
  try {
    return file.copy ? await ownFonts(scene, file.copy) : printedFonts(scene, readLetters(file.data));
  } catch (error) {
    if (error instanceof Unreachable) throw error;
    return [];
  }
}

/** The linked pictures the file holds whole. Damage to them must not keep the design shut: it then shows their small copies. */
async function wholePictures(scene: Scene, copy: Shell): Promise<void> {
  try {
    await fillLinked(scene, copy);
  } catch (error) {
    if (error instanceof Unreachable) throw error;
  }
}

/** A document that stops before its first layer has nothing to show, and an empty page would pass for the design. */
function withArtwork(scene: Scene): Scene {
  if (scene.incomplete && !scene.layers.length) throw new NoNativeData('The file is cut off or damaged before its artwork begins');
  return scene;
}

/** The printable part, when its program runs to its end; `exact` also asks that nothing in it was left out. */
function printedPart(eps: Uint8Array, exact: boolean): Scene | undefined {
  try {
    const scene = readPostScript(eps);
    return scene.incomplete || (exact && Object.keys(scene.unsupported).length) ? undefined : scene;
  } catch {
    return undefined;
  }
}
