/**
 * A browser prepares each part of a program when it first runs, and makes it quick once it has run a few times. Both take
 * longer than a small design does. A worker that waits opens this one meanwhile, so that the first real one finds it done.
 */
import { httpSource, indexOfBytes, inflate, joined } from './bytes.js';
import { broughtFonts, readScene } from './design.js';
import { readPressProfile } from './icc.js';
import { giveBack, readyKernel } from './kernel.js';
import { traceText } from './letters.js';
import { pressProfileIn, readDesign } from './native.js';
import { painterHere, type Painter } from './painting.js';
import { pressColors, rgbToPress } from './press.js';
import { REHEARSAL } from './rehearsalfile.js';
import { usedColors } from './summary.js';

/** The side of the design, and how large it is painted: the memory for a picture is there then, too. */
const SIZE = 32;
const SCALE = 26;
const ROUNDS = 3;

/** The bytes as they are kept in an EPS, four of them in five characters. */
function text85(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i + 4 <= bytes.length; i += 4) {
    let value = new DataView(bytes.buffer, bytes.byteOffset + i).getUint32(0);
    let group = '';
    for (let k = 0; k < 5; k++, value = Math.floor(value / 85)) group = String.fromCharCode(33 + (value % 85)) + group;
    text += group;
  }
  return text;
}

/** The design as an `.ai` and as an EPS, each with so much behind it that it is read while it comes in. */
async function files(): Promise<Uint8Array[]> {
  const ai = await inflate(Uint8Array.from(atob(REHEARSAL), (c) => c.charCodeAt(0)));
  const start = indexOfBytes(ai, 'Data(') + 4;
  const packed = ai.slice(start, indexOfBytes(ai, 'endstream', start) + 3);
  const eps = `%!PS\n%%DocumentFonts:\n%%\n%AI24_DataStream\n%${text85(packed)}~>\n%AI9_PrivateDataEnd`;
  const more = new Uint8Array(80 << 10);
  // An `.ai` ends with the place of its index.
  return [joined([ai, more, ai.subarray(-32)]), joined([Uint8Array.from(eps, (c) => c.charCodeAt(0)), more])];
}
const come = (file: Uint8Array) =>
  httpSource(
    '',
    Promise.resolve(new Response(file as Uint8Array<ArrayBuffer>, { status: 206, headers: { 'content-range': `bytes 0-${file.length - 1}/${file.length}` } })),
  );

/**
 * `busy` tells that a real design is waiting. Reading comes first, for every design needs all of that,
 * and one that arrives meanwhile is opened before anything more is done here.
 */
export async function rehearse(busy = () => false): Promise<void> {
  // No design has asked for it yet when this is the first thing a worker does.
  await readyKernel();
  const all = await files();
  for (let round = 1; round <= ROUNDS; round++) {
    for (const data of all) {
      const file = await readDesign(await come(data));
      const { scene, native } = await readScene(file);
      const press = readPressProfile(pressProfileIn(native!)!);
      // The letters of an EPS take a part that most pages never load.
      const { runs } = traceText(scene, [], file.kind === 'ai' ? await broughtFonts(file, scene) : []);
      usedColors(scene);
      await new Promise((done) => setTimeout(done));
      if (busy()) return;
      if (round === 1 && file.kind === 'ai') draw(new (painterHere())(scene, pressColors, [], press.toInk ?? rgbToPress, runs));
      // The next one takes over the memory of this one, and so does the first real design.
      giveBack(native!.buffer);
    }
  }
}

function draw(painter: Painter): void {
  const side = SIZE * SCALE;
  const view = { x: 0, top: SIZE, scale: SCALE, width: side, height: side };
  for (const straight of [true, false]) {
    const page = painter.page(straight);
    const steps = painter.draw(page, view, { hidden: new Set(), overprint: false, outline: false });
    while (!steps.next().done);
    painter.show(page, { plates: [] }).close();
    if (!straight) painter.measure(page);
  }
  painter.end();
}
