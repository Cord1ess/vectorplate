/// <reference lib="webworker" />
import { blobSource, httpSource, Unreachable, type ByteSource } from './bytes.js';
import { TABLE_SIZE } from './color.js';
import { fontOnDevice, lookOf, type DeviceFont } from './fonts.js';
import { FontFile } from './fontfile.js';
import { NoNativeData } from './container.js';
import { broughtFonts, readScene } from './design.js';
import { readPressProfile, type PressProfile } from './icc.js';
import { traceText } from './letters.js';
import { pressProfileIn, readDesign } from './native.js';
import { checkBrowser, TooOld } from './needs.js';
import { TooMuchWork } from './ps/limits.js';
import { newContext, type Surface } from './plates.js';
import { cmykToRgb, pressColors, rgbToPress } from './press.js';
import { Proofer, inkAt } from './proof.js';
import type { FontSource, FromWorker, Ink, Look, Target, ToWorker, View } from './protocol.js';
import { plateKinds, Renderer } from './render.js';
import { reuse } from './reuse.js';
import type { Channels, Node, Scene, SpotInk } from './scene.js';
import { measure, usedColors } from './summary.js';

declare const self: DedicatedWorkerGlobalScope;
const send = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, transfer);

/** Draw for this long, then look for newer messages. */
const SLICE_MS = 12;
/** While the first picture builds up, show it this often. */
const PARTIAL_MS = 120;
/** Drawing gets this many times the time that showing an unfinished picture took, before the next one is shown. */
const SHOWING_SHARE = 9;

interface Job {
  seq: number;
  view: View;
  look: Look;
  steps: Generator<void, void>;
  started: number;
  shown: number;
  /** How long to draw on before showing an unfinished picture again. */
  pause: number;
}
interface Panel {
  surface: Surface;
  view?: View;
  drawnAs?: string;
  job?: Job;
  /** Has shown a finished picture; until then, unfinished ones are better than nothing. */
  shownOnce?: boolean;
}

let scene: Scene | undefined;
let renderer: Renderer | undefined;
let proofer: Proofer | undefined;
let profile: PressProfile | undefined;
const panels: Partial<Record<Target, Panel>> = {};
/** The overview that was measured first; measured again when overprint changes how much ink it lays down. */
let measured: { view: View; overprint: boolean } | undefined;

function panel(target: Target): Panel {
  return (panels[target] ??= { surface: { x: 0, y: 0, width: 1, height: 1, plates: plateKinds(scene!).map((kind) => ({ kind, ctx: newContext(1, 1) })) } });
}
const present = (target: Target, p: Panel, seq: number, view: View, look: Look, done: boolean, ms: number) => {
  const bitmap = proofer!.proof(p.surface, look);
  send({ type: 'frame', target, seq, bitmap, view, done, ms }, [bitmap]);
};

/** Everything that forces a redraw; plates and ink limit only change the proof. */
const lookKey = (l: Look) => [l.overprint, l.outline, ...l.hidden].join();
const sameView = (a: View, b: View) => a.x === b.x && a.top === b.top && a.scale === b.scale && a.width === b.width && a.height === b.height;

function draw(target: Target, seq: number, view: View, look: Look): void {
  if (!renderer) return;
  const p = panel(target);
  p.job?.steps.return();
  p.job = undefined;
  const old = p.drawnAs === lookKey(look) ? p.view : undefined;
  if (old && sameView(old, view)) {
    present(target, p, seq, view, look, true, 0);
    return;
  }
  const options = { hidden: new Set(look.hidden), overprint: look.overprint, outline: look.outline };
  const kept = old && reuse(old, view);
  if (!kept) {
    p.drawnAs = p.view = undefined;
    Object.assign(p.surface, { width: view.width, height: view.height });
  }
  const steps = kept ? renderer.move(p.surface, view, options, kept) : renderer.draw(p.surface, view, options);
  const now = performance.now();
  p.job = { seq, view, look, steps, started: now, shown: now, pause: PARTIAL_MS };
  schedule();
}

const ticker = new MessageChannel();
let ticking = false;
function schedule(): void {
  if (ticking) return;
  ticking = true;
  ticker.port2.postMessage(0);
}
/** Drawing that fails must not end the worker in silence: the page is told that it did. */
function guarded(run: () => void): void {
  try {
    run();
  } catch (error) {
    for (const p of Object.values(panels)) p.job = undefined;
    send({ type: 'failed', message: 'This file could not be drawn' });
    console.error(error);
  }
}

ticker.port1.onmessage = () => guarded(tick);
function tick(): void {
  ticking = false;
  // The sharp cut is what the person is looking at; the overview can wait.
  const target: Target = panels.detail?.job ? 'detail' : 'overview';
  const p = panels[target];
  const job = p?.job;
  if (!p || !job) return;
  const until = performance.now() + SLICE_MS;
  let done = false;
  while (!done && performance.now() < until) done = job.steps.next().done === true;
  const now = performance.now();
  if (done) {
    p.job = undefined;
    p.shownOnce = true;
    p.view = job.view;
    p.drawnAs = lookKey(job.look);
    present(target, p, job.seq, job.view, job.look, true, now - job.started);
    const due = !measured || (sameView(measured.view, job.view) && measured.overprint !== job.look.overprint);
    if (target === 'overview' && due && !job.look.outline) {
      measured = { view: job.view, overprint: job.look.overprint };
      send({ type: 'measured', ...measure(p.surface) });
    }
  } else if (!p.shownOnce && now - job.shown > job.pause) {
    present(target, p, job.seq, job.view, job.look, false, now - job.started);
    job.shown = performance.now();
    // Showing takes time from drawing, more on a slow device: it never gets more than a tenth.
    job.pause = Math.max(PARTIAL_MS, (job.shown - now) * SHOWING_SHARE);
  }
  if (panels.detail?.job || panels.overview?.job) schedule();
}

function ink(x: number, y: number): Ink | null {
  for (const target of ['detail', 'overview'] as const) {
    const p = panels[target];
    if (!p?.view || p.job || scene?.colorMode === 'rgb') continue;
    const px = Math.floor((x - p.view.x) * p.view.scale);
    const py = Math.floor((p.view.top - y) * p.view.scale);
    if (px < 0 || py < 0 || px >= p.view.width || py >= p.view.height) continue;
    const [cmy, k, ...named] = p.surface.plates.map(({ ctx }) => ctx.getImageData(px, py, 1, 1).data);
    return [...inkAt(cmy!, k), ...named.flatMap((canvas) => inkAt(canvas, undefined).slice(0, 3)).slice(0, scene!.spots.length)];
  }
  return null;
}

function pressProfile(bytes: Uint8Array): PressProfile | undefined {
  try {
    return readPressProfile(bytes);
  } catch {
    return undefined;
  }
}

const PRESS_INKS: SpotInk[] = [
  { name: 'Cyan', looksLike: [1, 0, 0, 0] },
  { name: 'Magenta', looksLike: [0, 1, 0, 0] },
  { name: 'Yellow', looksLike: [0, 0, 1, 0] },
  { name: 'Black', looksLike: [0, 0, 0, 1] },
];

async function fetched(address: string): Promise<ArrayBuffer> {
  const response = await fetch(address);
  if (!response.ok) throw new Unreachable();
  return response.arrayBuffer();
}

/** Loads the files given for the design's fonts. One that fails is as good as missing: its text is drawn in a stand-in and counted. */
async function givenFonts(used: Scene['fonts'], given: readonly FontSource[]): Promise<(FontFile | undefined)[]> {
  const files = used.map((): FontFile | undefined => undefined);
  await Promise.allSettled(
    given.map(async ({ name, source }) => {
      const at = used.findIndex((font) => font.name === name);
      if (at < 0) return;
      const data = typeof source === 'string' ? await fetched(source) : source instanceof Blob ? await source.arrayBuffer() : source;
      files[at] = FontFile.open(new Uint8Array(data), name);
      self.fonts.add(await new FontFace(name, data).load());
    }),
  );
  return files;
}

/**
 * Matches the design's fonts to this device. The browser takes a few milliseconds to look for each
 * name, so a font that no text is left to is not looked for.
 */
function matchFonts(used: Scene['fonts'], needed: ReadonlySet<number>): DeviceFont[] {
  const ctx = newContext(1, 1);
  const width = (font: string) => {
    ctx.font = font;
    return ctx.measureText('Hamburgefonstiv 0123').width;
  };
  return used.map((font, i) => (needed.has(i) ? fontOnDevice(font, width) : { look: lookOf(font.name, font.style) }));
}

/** A symbol is one object, whatever it holds. */
const countObjects = (nodes: readonly Node[]): number =>
  nodes.reduce((n, node) => n + (node.type === 'group' && !node.matrix ? countObjects(node.children) : 1), 0);

function hexOf(color: Channels): string {
  const rgb = scene!.colorMode === 'rgb' ? color.slice(0, 3).map((v) => v * 255) : (profile?.toRgb ?? cmykToRgb)(color);
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

async function open(from: Blob | string, fontFiles: readonly FontSource[]): Promise<void> {
  const started = performance.now();
  checkBrowser();
  send({ type: 'progress', stage: 'reading' });
  const raw = typeof from === 'string' ? await httpSource(from) : blobSource(from);
  let bytesRead = 0;
  const source: ByteSource = {
    size: raw.size,
    read: async (start, end) => {
      const part = await raw.read(start, end);
      bytesRead += part.length;
      return part;
    },
  };
  const file = await readDesign(source);
  send({ type: 'progress', stage: 'building' });
  const { native, fromNative, ...read } = await readScene(file);
  scene = read.scene;
  // The document's own copy needs nothing more read; the one in the PDF copy around it does.
  const press = (native && pressProfileIn(native)) ?? (await file.copyProfile?.());
  profile = press && pressProfile(press);
  const own = fromNative ? await broughtFonts(file, scene) : [];
  const files = await givenFonts(scene.fonts, fontFiles);
  const { runs, rough, untraced } = traceText(scene, files, own);
  const device = matchFonts(scene.fonts, untraced);
  // A font all of whose text is drawn from its file needs nothing from the browser.
  const families = scene.fonts.map(({ name }, i) => device[i]!.family ?? ((files[i] ?? own[i]) && !untraced.has(i) ? name : undefined));
  const missing = families.filter((family) => !family).length;
  const text = (scene.unsupported.text ?? 0) + rough;
  renderer = new Renderer(scene, device, profile?.toInk ?? rgbToPress, runs);
  send({
    type: 'opened',
    info: {
      format: file.kind === 'ai' ? 'AI' : 'EPS',
      native: fromNative,
      colorMode: scene.colorMode,
      ...(scene.creator && { creator: scene.creator }),
      artboards: scene.artboards,
      layers: scene.layers.map((l) => ({ name: l.name, visible: l.visible, locked: l.locked, color: l.color, objects: countObjects(l.nodes) })),
      spots: scene.spots.map((spot) => spot.name),
      fonts: scene.fonts.map(({ name }, i) => ({ name, ...(families[i] && { family: families[i] }) })),
      links: scene.links,
      inks: scene.colorMode === 'rgb' ? [] : [...PRESS_INKS, ...scene.spots].map(({ name, looksLike }) => ({ name, hex: hexOf(looksLike) })),
      ...(profile && { profile: profile.name }),
      counts: scene.counts,
      colors: usedColors(scene).map((c) => ({ ...c, hex: hexOf(c.channels) })),
      unsupported: { ...scene.unsupported, ...(text && { text }), ...(missing && { font: missing }) },
      warnings: [...(scene.incomplete ? (['incomplete'] as const) : []), ...(press && !profile ? (['profile'] as const) : [])],
      bytesRead,
      size: raw.size,
      openMs: performance.now() - started,
    },
  });
  // The page is asking for its first picture meanwhile.
  const { colorMode, spots } = scene;
  guarded(() => {
    proofer = new Proofer();
    proofer.prepare(
      // A document in screen colours has no use for the table.
      colorMode === 'rgb' ? new Uint8Array(TABLE_SIZE ** 4 * 4) : (profile?.toTable ?? pressColors)(),
      spots.map((spot) => spot.looksLike),
    );
  });
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'open') {
    open(data.source, data.fonts).catch((error: unknown) => {
      const expected = error instanceof TooOld || error instanceof NoNativeData || error instanceof Unreachable || error instanceof TooMuchWork;
      send({ type: 'failed', message: expected ? error.message : 'This file is damaged or uses a format that is not supported yet' });
      if (!expected) console.error(error);
    });
  } else if (data.type === 'draw') guarded(() => draw(data.target, data.seq, data.view, data.look));
  else send({ type: 'ink', ink: ink(data.x, data.y) });
};
