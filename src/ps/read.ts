/** Runs an EPS file and returns what it draws as a scene. */
import { toLatin } from '../bytes.js';
import { rgbToPress } from '../press.js';
import type { Artboard, Bounds, Channels, Node, Paint, Scene } from '../scene.js';
import { SceneWriter } from './canvas.js';
import { addGraphics } from './graphics.js';
import { Interpreter } from './interpreter.js';
import { addLanguage } from './language.js';
import type { PrintedFont } from './letters.js';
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
  const paint = (p?: Paint) => {
    if (!p || !fresh(p)) return;
    for (const part of p.kind === 'solid' ? [p] : p.stops) if (!only || only.has(part.color)) part.color = change(part.color);
  };
  for (const node of nodes) {
    if (node.type === 'group') {
      recolour(node.children, change, only, done);
      if (node.mask) recolour(node.mask.nodes, change, only, done);
    } else if (node.type === 'path') {
      paint(node.fill);
      paint(node.stroke?.paint);
    } else if (node.type === 'text') {
      for (const run of node.runs) {
        paint(run.fill);
        paint(run.stroke?.paint);
      }
    } else if (node.type === 'mesh' && fresh(node.patches) && (!only || only.has(node.patches))) {
      for (let i = 24; i < node.patches.length; i += i % 40 === 36 ? 28 : 4)
        node.patches.set(change([...node.patches.subarray(i, i + 4)] as unknown as Channels), i);
    }
  }
}

/** A program that is ready to run, and what will hold what it draws. */
function prepared(page: Bounds, limits: Limits, painting: boolean) {
  const ps = new Interpreter(limits);
  addLanguage(ps);
  const out = new SceneWriter(page, ps.room);
  const spaces = new Spaces(ps, (kind) => out.warn(kind));
  addGraphics(ps, out, spaces, painting);
  return { ps, out, spaces };
}

/** The letters a program paints in fonts it brings. Nothing else of what it draws is made, and its pictures are passed over. */
export function readLetters(eps: Uint8Array, limits: Limits = limitsFor(eps.length)): ReadonlyMap<string, PrintedFont> {
  const { ps, out } = prepared(readBox(eps), limits, false);
  try {
    ps.run(eps);
  } catch {
    // The letters before that are as good as any.
  }
  return out.printed;
}

/** The scene a program draws. */
export function readPostScript(eps: Uint8Array, limits: Limits = limitsFor(eps.length)): Scene {
  const page = readBox(eps);
  const { ps, out, spaces } = prepared(page, limits, true);
  let incomplete = false;
  try {
    ps.run(eps);
  } catch (error) {
    // Show what was drawn before the program failed; an empty page is an error.
    if (!out.roots.length || !(error instanceof PsError || error instanceof RangeError || error instanceof Error)) throw error;
    incomplete = true;
  }
  const nodes = out.finish();
  // A file that never used a press colour is an RGB document. In any other, screen colours become the inks its press is asked for.
  const rgb = spaces.usage.rgb && !spaces.usage.cmyk;
  if (rgb) recolour(nodes, screenOf);
  else if (spaces.usage.rgb) recolour(nodes, (ink) => rgbToPress(screenOf(ink)), spaces.screen);
  const board: Artboard = { name: 'Page', x: page[0], top: page[3], width: page[2] - page[0], height: page[3] - page[1] };
  const creator = /%%Creator:\s*\(?([^\r\n)]+)/.exec(toLatin(eps.subarray(0, 8192)))?.[1]?.trim();
  return {
    colorMode: rgb ? 'rgb' : 'cmyk',
    artboards: [board],
    layers: [{ name: 'Artwork', visible: true, locked: false, color: '#4f80ff', nodes }],
    geometry: out.geometry,
    spots: spaces.spots.finish(),
    fonts: out.fonts,
    links: [],
    ...(creator && { creator }),
    counts: out.counts,
    unsupported: out.unsupported,
    ...(incomplete && { incomplete: true as const }),
  };
}
