/** From a design file to its scene: which of the two descriptions an EPS has of its artwork is shown. */
import { Unreachable } from './bytes.js';
import { NoNativeData, type Shell } from './container.js';
import { Lost, type Helper } from './helper.js';
import type { Ahead } from './linked.js';
import { nativeInEps, type DesignFile, type Finer } from './native.js';
import { parseArriving } from './pgf.js';
import { ownFonts, printedFonts, type OwnFont } from './ownfonts.js';
import { epsPart, linkedPart } from './parts.js';
import type { ImageNode, Scene } from './scene.js';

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
    if (!file.arriving) return illustratorScene(file, await parseArriving({ ...file, done: true }), room, file.copy);
    try {
      const { arriving } = file;
      const ahead = file.copy && picturesAhead(file.copy, room * AHEAD, () => arriving.left);
      const scene = await arrived(arriving, ahead?.want);
      return await illustratorScene(
        { data: arriving.handOver(), ...(arriving.finer && { finer: arriving.finer }) },
        scene,
        room,
        file.copy,
        await ahead?.begun(),
      );
    } catch (error) {
      if (error instanceof Lost) return readScene(await file.alone!(), room);
      throw error;
    }
  }
  const native = await nativeInEps(file.data, room, await file.early).catch(() => undefined);
  if (!native) return { scene: await (await epsPart()).readPostScript(file.data), fromNative: false };
  const scene = await parseArriving({ ...native, done: true });
  const printed = scene.incomplete || scene.links.length ? await printedPart(file.data, !scene.incomplete) : undefined;
  return printed
    ? { scene: printed, native: native.data, fromNative: false }
    : { scene: withArtwork(scene), native: native.data, fromNative: true, ...(native.finer && { finer: native.finer }) };
}

/** Reads a document while it comes. What follows the artwork is waited for too, as only then it is known whether the file is sound. */
async function arrived(document: Helper, linked?: (size: Size) => void): Promise<Scene> {
  const scene = await parseArriving(document, linked);
  while (!document.done) await document.more();
  return scene;
}

/** The share of the room for pictures that linked ones may take before the whole document is known. */
const AHEAD = 1 / 4;
type Size = Pick<ImageNode, 'width' | 'height'>;

/** Starts on the linked pictures as the artwork names them. What goes wrong here is met again once they are filled in. */
function picturesAhead(copy: Shell, room: number, left: () => number): { want: (size: Size) => void; begun: () => Promise<Ahead | undefined> } {
  let ahead: Promise<Ahead | undefined> | undefined;
  return {
    want(size) {
      ahead ??= linkedPart().then(
        (part) => new part.Ahead(copy, room, left),
        () => undefined,
      );
      ahead.then((pictures) => pictures?.want(size)).catch(() => undefined);
    },
    begun: async () => ahead,
  };
}

async function illustratorScene(document: { data: Uint8Array; finer?: Finer }, scene: Scene, room: number, copy?: Shell, ahead?: Ahead): Promise<Reading> {
  const { data, finer: own } = document;
  const linked = withArtwork(scene).links.length && copy ? await wholePictures(scene, copy, room - data.length, ahead) : undefined;
  const finer = linked ? eitherFiner(own, linked) : own;
  return { scene, native: data, fromNative: true, ...(finer && { finer }) };
}
/** Linked pictures have places below zero, see `fillLinked`. */
const eitherFiner =
  (own: Finer | undefined, linked: Finer): Finer =>
  async (wanted, found) => {
    for (const finer of [own, linked]) {
      const some = new Map([...wanted].filter(([at]) => at < 0 === (finer === linked)));
      if (some.size) await finer?.(some, found);
    }
  };

/** The letter shapes the file brings for the text of a scene that was read from Illustrator's data. Damage to them must not keep the design shut. */
export async function broughtFonts(file: DesignFile, scene: Scene): Promise<(OwnFont | undefined)[]> {
  if (!scene.counts.texts) return [];
  try {
    return file.copy ? await ownFonts(scene, file.copy, file.fonts) : printedFonts(scene, (await epsPart()).readLetters(file.data));
  } catch (error) {
    if (error instanceof Unreachable) throw error;
    return [];
  }
}

/** The linked pictures the file holds whole. Damage to them must not keep the design shut: it then shows their small copies. */
async function wholePictures(scene: Scene, copy: Shell, room: number, ahead?: Ahead): Promise<Finer | undefined> {
  try {
    return await (await linkedPart()).fillLinked(scene, copy, room, ahead);
  } catch (error) {
    if (error instanceof Unreachable) throw error;
    return undefined;
  }
}

/** A document that stops before its first layer has nothing to show, and an empty page would pass for the design. */
function withArtwork(scene: Scene): Scene {
  if (scene.incomplete && !scene.layers.length) throw new NoNativeData('The file is cut off or damaged before its artwork begins');
  return scene;
}

/** The printable part, when its program runs to its end; `exact` also asks that nothing in it was left out. */
async function printedPart(eps: Uint8Array, exact: boolean): Promise<Scene | undefined> {
  const { readPostScript } = await epsPart();
  try {
    const scene = await readPostScript(eps);
    return scene.incomplete || (exact && Object.keys(scene.unsupported).length) ? undefined : scene;
  } catch {
    return undefined;
  }
}
