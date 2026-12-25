/** Runs an EPS file and returns what it draws as a scene. */
import { indexOfBytes, lineStartOf, toLatin } from '../bytes.js';
import { rgbToPress } from '../press.js';
import type { Artboard, Bounds, Channels, Node, Paint, Scene, Tone } from '../scene.js';
import { SceneWriter } from './canvas.js';
import { lettersInBlocks } from './fontblocks.js';
import { addGraphics } from './graphics.js';
import { Interpreter } from './interpreter.js';
import { addLanguage } from './language.js';
import type { PrintedFonts } from './letters.js';
import { limitsFor, type Limits } from './limits.js';
import { PsError } from './objects.js';
import { screenOf, Spaces } from './spaces.js';

/** The page an EPS declares, from its comments. */
export function readBox(eps: Uint8Array): Bounds {
  const text = toLatin(eps.subarray(0, 1 << 16)) + toLatin(eps.subarray(Math.max(0, eps.length - (1 << 16))));
  const n = '([-+]?[\\d.]+)';
  for (const key of ['HiResBoundingBox', 'BoundingBox']) {
    const m = new RegExp(`%%${key}:\\s*${n}\\s+${n}\\s+${n}\\s+${n}`).exec(text);
    if (m && Number(m[3]) > Number(m[1]) && Number(m[4]) > Number(m[2])) return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  }
  return [0, 0, 612, 792];
}

/** Gives the colours that the artwork paints with another form: all of them, or `only` those in a set. */
function recolour(nodes: readonly Node[], change: (ink: Channels) => Channels, only?: WeakSet<object>, done = new Set<object>()): void {
  const fresh = (thing: object) => !done.has(thing) && !!done.add(thing);
  const tone = (part: Tone) => {
    if (!only || only.has(part.color)) part.color = change(part.color);
  };
  const paint = (p?: Paint) => {
    if (p && fresh(p)) (p.kind === 'solid' ? [p] : p.stops).forEach(tone);
  };
  for (const node of nodes) {
    if (node.type === 'group') {
      recolour(node.children, change, only, done);
      if (node.mask) recolour(node.mask.nodes, change, only, done);
    } else if (node.type === 'tiles') recolour([node.tile.art], change, only, done);
    else if (node.type === 'path') {
      paint(node.fill);
      paint(node.stroke?.paint);
    } else if (node.type === 'text') {
      for (const run of node.runs) {
        paint(run.fill);
        paint(run.stroke?.paint);
      }
    } else if (node.type === 'image') {
      if (node.tint && fresh(node.tint)) tone(node.tint);
    } else if (node.type === 'mesh' && fresh(node.patches) && (!only || only.has(node.patches))) {
      for (let i = 24; i < node.patches.length; i += i % 40 === 36 ? 28 : 4)
        node.patches.set(change([...node.patches.subarray(i, i + 4)] as unknown as Channels), i);
    }
  }
}

/** A program that is ready to run, and what will hold what it draws. */
function prepared(page: Bounds, limits: Limits) {
  const ps = new Interpreter(limits);
  addLanguage(ps);
  const out = new SceneWriter(page, ps.room);
  const spaces = new Spaces(ps, (kind) => out.warn(kind));
  addGraphics(ps, out, spaces);
  return { ps, out, spaces };
}

/**
 * The letters of the fonts a program brings: read from the fonts alone where Illustrator sets them
 * apart. Where they are written in another way they are those that the program paints when it runs.
 */
export function readLetters(eps: Uint8Array, limits: Limits = limitsFor(eps.length)): Readonly<PrintedFonts> {
  const page = readBox(eps);
  const program = printable(eps);
  try {
    const found = lettersInBlocks(prepared(page, limits).ps, program);
    if (found.size || !WHOLE_FONTS.some((mark) => lineStartOf(program, mark) >= 0)) return found;
  } catch {
    // Its own code knows how to read them.
  }
  const { ps, out } = prepared(page, limits);
  try {
    ps.run(program);
  } catch {
    // The letters before that are as good as any.
  }
  return out.printed;
}
/** What stands before a font that is not cut down. */
const WHOLE_FONTS = ['%%BeginFont', '%%BeginResource: font'];

/**
 * The program without the data Illustrator keeps behind it for itself, which takes longer to pass
 * over than the rest takes to run. In a file that is placed in another one more of the program follows.
 */
function printable(eps: Uint8Array): Uint8Array {
  const at = lineStartOf(eps, '%AI9_PrivateDataBegin');
  const end = at < 0 ? 0 : indexOfBytes(eps, PRIVATE_END, at);
  return at < 0 || (end >= 0 && end + PRIVATE_END.length + 8 < eps.length) ? eps : eps.subarray(0, at);
}
const PRIVATE_END = '%AI9_PrivateDataEnd';

/** The scene a program draws. */
export function readPostScript(eps: Uint8Array, limits: Limits = limitsFor(eps.length)): Scene {
  const page = readBox(eps);
  const { ps, out, spaces } = prepared(page, limits);
  let incomplete = false;
  try {
    ps.run(printable(eps));
  } catch (error) {
    // Show what was drawn before the program failed; an empty page is an error.
    if (!out.roots.length || !(error instanceof PsError || error instanceof RangeError || error instanceof Error)) throw error;
    incomplete = true;
  }
  const nodes = out.finish();
  // A file that never used a press colour is an RGB document. In any other, screen colours become the inks its press is asked for.
  const rgb = spaces.usage.rgb && !spaces.usage.cmyk;
  const spots = spaces.spots.finish();
  if (rgb) recolour(nodes, screenOf);
  else if (spaces.usage.rgb) {
    const toPress = (ink: Channels) => rgbToPress(screenOf(ink));
    recolour(nodes, toPress, spaces.screen);
    for (const spot of spots) if (spaces.screen.has(spot.looksLike)) spot.looksLike = toPress(spot.looksLike);
  }
  const board: Artboard = { name: 'Page', x: page[0], top: page[3], width: page[2] - page[0], height: page[3] - page[1] };
  const creator = /%%Creator:\s*\(?([^\r\n)]+)/.exec(toLatin(eps.subarray(0, 8192)))?.[1]?.trim();
  return {
    colorMode: rgb ? 'rgb' : 'cmyk',
    artboards: [board],
    layers: [{ name: 'Artwork', visible: true, locked: false, color: '#4f80ff', nodes }],
    geometry: out.geometry,
    spots,
    fonts: out.fonts,
    links: [],
    ...(creator && { creator }),
    counts: out.counts,
    unsupported: out.unsupported,
    ...(incomplete && { incomplete: true as const }),
  };
}
