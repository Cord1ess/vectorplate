/// <reference lib="webworker" />
import { blobSource, httpSource, sameBytes, Unreachable, type ByteSource } from './bytes.js';
import { fontOnDevice, lookOf, type DeviceFont } from './fonts.js';
import { FontFile } from './fontfile.js';
import { DesignError } from './errors.js';
import { broughtFonts, readScene } from './design.js';
import { readPressProfile, type PressProfile } from './icc.js';
import { traceText } from './letters.js';
import { pressProfileIn, readDesign, type Finer } from './native.js';
import { checkBrowser } from './needs.js';
import { sharedKernel, tidyKernel } from './kernel.js';
import { newContext, type Surface } from './plates.js';
import { cmykToRgb, pressColors, rgbToPress, STANDARD_PRESS } from './press.js';
import { Proofer, inkAt } from './proof.js';
import type { FontSource, FromWorker, Ink, Look, Opening, ProfileSource, Target, ToWorker, View } from './protocol.js';
import { plateKinds, Renderer } from './render.js';
import { reuse } from './reuse.js';
import type { Channels, ImageNode, Node, Scene, SpotInk } from './scene.js';
import { usedColors, type Measured } from './summary.js';

declare const self: DedicatedWorkerGlobalScope;
const send = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, transfer);

/** Draw for this long, then look for newer messages. */
const SLICE_MS = 12;
/** While the first picture builds up, show it this often. */
const PARTIAL_MS = 120;
/** A view whose pictures are being read finer is drawn with what there is for this long. What takes longer waits for them, to be drawn once. */
const SOFT_MS = 100;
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
  /** Finer pictures for it are being read. */
  waits: boolean;
}
interface Panel {
  surface: Surface;
  view?: View;
  drawnAs?: string;
  job?: Job;
  /** Was drawn with pictures that are being read again. */
  soft?: Job;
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
/** Reads shrunk pictures again, how many bytes finer ones may take together, and those that are finer now, with the places that show each and what they had before. */
let finer: Finer | undefined;
let room = Infinity;
const fine = new Map<number, { by: number; samples: Uint8Array; before: Map<ImageNode, { by: number; samples: Uint8Array }> }>();
let sharpening = false;
/** Pictures that could not be read again, which are not asked for twice. */
const lost = new Set<number>();
/** The fonts that were loaded for the design. */
let loaded: FontFace[] = [];
/** The last press profile. Designs of one house mostly share theirs, and working out its colours takes longer than a small design. */
let lastPress: { bytes: Uint8Array; profile: PressProfile } | undefined;

function panel(target: Target): Panel {
  return (panels[target] ??= { surface: { x: 0, y: 0, width: 1, height: 1, plates: plateKinds(scene!).map((kind) => ({ kind, ctx: newContext(1, 1) })) } });
}
function present(target: Target, p: Panel, seq: number, view: View, look: Look, done: boolean, ms: number, measuring = false): Measured | undefined {
  const { bitmap, measured } = proofer!.proof(p.surface, look, measuring);
  send({ type: 'frame', target, seq, bitmap, view, done, ms }, [bitmap]);
  return measured;
}

/** Everything that forces a redraw; plates and ink limit only change the proof. */
const lookKey = (l: Look) => [l.overprint, l.outline, ...l.hidden].join();
const sameView = (a: View, b: View) => a.x === b.x && a.top === b.top && a.scale === b.scale && a.width === b.width && a.height === b.height;

function draw(target: Target, seq: number, view: View, look: Look): void {
  if (!renderer) return;
  const p = panel(target);
  p.job?.steps.return();
  p.job = p.soft = undefined;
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
  const coarse = finer && !look.outline ? unread(renderer.wanting(view, options.hidden)) : undefined;
  p.job = { seq, view, look, steps, started: now, shown: now, pause: PARTIAL_MS, waits: !!coarse?.size };
  schedule();
  if (coarse?.size) void sharpen(coarse);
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
    send({ type: 'failed', message: 'This file could not be drawn', code: 'stopped' });
    console.error(error);
  }
}

/** Gives every place in `coarse` the finer picture that is there already, and leaves the pictures to be read, by where they are in the document. */
function unread(coarse: ReadonlyMap<ImageNode, number>): Map<number, { by: number; nodes: ImageNode[] }> {
  const missing = new Map<number, { by: number; nodes: ImageNode[] }>();
  for (const [node, by] of coarse) {
    const { at } = node.shrunk!;
    const known = fine.get(at);
    if (known && known.by <= by) show(node, at);
    else if (!lost.has(at)) {
      const wanted = missing.get(at) ?? { by, nodes: [] };
      missing.set(at, { by: Math.min(by, wanted.by), nodes: [...wanted.nodes, node] });
    }
  }
  return missing;
}
function show(node: ImageNode, at: number): void {
  const { by, samples, before } = fine.get(at)!;
  if (!before.has(node)) before.set(node, { by: node.shrunk!.by, samples: node.samples });
  renderer!.resample(node, by, samples);
}

/** Reads pictures again as fine as they are wanted, then draws what was waiting for them. */
async function sharpen(wanted: ReturnType<typeof unread>): Promise<void> {
  if (sharpening) return;
  sharpening = true;
  const mine = renderer;
  const left = new Set(wanted.keys());
  try {
    await finer!(new Map([...wanted].map(([at, { by }]) => [at, by])), (at, samples) => {
      if (mine !== renderer) return;
      left.delete(at);
      const { by, nodes } = wanted.get(at)!;
      const before = fine.get(at)?.before ?? new Map<ImageNode, { by: number; samples: Uint8Array }>();
      fine.set(at, { by, samples, before });
      for (const node of new Set([...before.keys(), ...nodes])) show(node, at);
    });
    if (mine === renderer) left.forEach((at) => lost.add(at));
    // The ones not asked for now make place, those that were sharpened first before the others.
    let taken = [...fine.values()].reduce((sum, { samples }) => sum + samples.length, 0);
    for (const [at, { samples, before }] of fine) {
      if (taken <= room) break;
      if (wanted.has(at)) continue;
      taken -= samples.length;
      before.forEach((was, node) => renderer!.resample(node, was.by, was.samples));
      fine.delete(at);
    }
  } catch (error) {
    // The file is out of reach by now: what is there stays as it is.
    if (mine === renderer) finer = undefined;
    console.error(error);
  }
  sharpening = false;
  guarded(() => {
    for (const target of ['detail', 'overview'] as const) {
      const p = panels[target];
      const job = p?.soft ?? (p?.job?.waits ? p.job : undefined);
      if (job) draw(target, job.seq, job.view, job.look);
    }
  });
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
    const { view, look } = job;
    const drawn = renderer!.takeCoarse();
    const coarse = finer && unread(drawn);
    if (finer && !coarse?.size && [...drawn].some(([node, by]) => node.shrunk!.by <= by)) {
      // What it needed finer was there, only not known to be wanted before.
      p.drawnAs = p.view = undefined;
      draw(target, job.seq, view, look);
      return;
    }
    if (coarse?.size) {
      // Shown soft for now. It counts as undrawn, so that it is drawn again once its pictures are sharp.
      p.drawnAs = p.view = undefined;
      present(target, p, job.seq, view, look, false, now - job.started);
      p.soft = job;
      void sharpen(coarse);
      if (panels.detail?.job || panels.overview?.job) schedule();
      return;
    }
    const due = target === 'overview' && !look.outline && (!measured || (sameView(measured.view, view) && measured.overprint !== look.overprint));
    const found = present(target, p, job.seq, view, look, true, now - job.started, due);
    if (due) {
      measured = { view, overprint: look.overprint };
      send({ type: 'measured', ...found });
    }
  } else if (job.waits && sharpening && now - job.started > SOFT_MS) {
    job.steps.return();
    p.job = undefined;
    p.soft = job;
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
  if (lastPress && sameBytes(lastPress.bytes, bytes)) return lastPress.profile;
  try {
    lastPress = { bytes, profile: readPressProfile(bytes) };
    return lastPress.profile;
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

const dataOf = (source: string | ArrayBuffer | Blob): Promise<ArrayBuffer> | ArrayBuffer =>
  typeof source === 'string' ? fetched(source) : source instanceof Blob ? source.arrayBuffer() : source;

/** The profile the page gave, unless it cannot be fetched or read. */
async function givenProfile(source: ProfileSource): Promise<PressProfile | undefined> {
  try {
    return pressProfile(new Uint8Array(await dataOf(source)));
  } catch {
    return undefined;
  }
}

/** Loads the files given for the design's fonts. One that fails is as good as missing: its text is drawn in a stand-in and counted. */
async function givenFonts(used: Scene['fonts'], given: readonly FontSource[]): Promise<(FontFile | undefined)[]> {
  const files = used.map((): FontFile | undefined => undefined);
  await Promise.allSettled(
    given.map(async ({ name, source }) => {
      const at = used.findIndex((font) => font.name === name);
      if (at < 0) return;
      const data = await dataOf(source);
      files[at] = FontFile.open(new Uint8Array(data), name);
      const face = await new FontFace(name, data).load();
      self.fonts.add(face);
      loaded.push(face);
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

/** The share of a design's memory that its unpacked document may take. The browser, the plates and the fonts take the rest. */
const FOR_PICTURES = 1 / 4;
/** How often the page is told how much was read. */
const TELL_MS = 60;

async function open(from: Blob | string, fontFiles: readonly FontSource[], memory = 1024, given?: ProfileSource): Promise<void> {
  const started = performance.now();
  checkBrowser();
  const progress: Opening = { stage: 'reading' };
  let told = 0;
  const tell = () => {
    told = performance.now();
    send({ type: 'progress', ...progress });
  };
  tell();
  const raw = typeof from === 'string' ? await httpSource(from) : blobSource(from);
  let bytesRead = 0;
  progress.size = raw.size;
  const source: ByteSource = {
    size: raw.size,
    near: !!raw.near,
    read: async (start, end) => {
      const part = await raw.read(start, end);
      bytesRead += part.length;
      // A part may be read twice.
      progress.bytesRead = Math.min(raw.size, bytesRead);
      // What was expected is a guess, and what is read must not pass it.
      if (progress.needed) progress.needed = Math.max(progress.needed, progress.bytesRead);
      if (!renderer && performance.now() - told > TELL_MS) tell();
      return part;
    },
  };
  room = memory * 2 ** 20 * FOR_PICTURES;
  const file = await readDesign(source, room, (more) => {
    progress.needed = Math.min(raw.size, bytesRead + more);
    tell();
  });
  progress.stage = 'building';
  tell();
  const { native, fromNative, ...read } = await readScene(file, room);
  ({ scene, finer } = { finer: undefined, ...read });
  // The document's own copy needs nothing more read; the one in the PDF copy around it does.
  const press = (native && pressProfileIn(native)) ?? (await file.copyProfile?.());
  const own = press && pressProfile(press);
  const wantsGiven = !own && given !== undefined && scene.colorMode !== 'rgb';
  const other = wantsGiven ? await givenProfile(given) : undefined;
  profile = own ?? other;
  const brought = fromNative ? await broughtFonts(file, scene) : [];
  const files = await givenFonts(scene.fonts, fontFiles);
  const { runs, rough, untraced } = traceText(scene, files, brought);
  const device = matchFonts(scene.fonts, untraced);
  // A font all of whose text is drawn from its file needs nothing from the browser.
  const families = scene.fonts.map(({ name }, i) => device[i]!.family ?? ((files[i] ?? brought[i]) && !untraced.has(i) ? name : undefined));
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
      ...(own && { profile: own.name }),
      ...(scene.colorMode !== 'rgb' && {
        press: profile ? { name: profile.name, from: own ? ('file' as const) : ('given' as const) } : { name: STANDARD_PRESS, from: 'standard' as const },
      }),
      counts: scene.counts,
      colors: usedColors(scene).map((c) => ({ ...c, hex: hexOf(c.channels) })),
      unsupported: { ...scene.unsupported, ...(text && { text }), ...(missing && { font: missing }) },
      warnings: [
        ...(scene.incomplete ? (['incomplete'] as const) : []),
        ...(press && !own ? (['profile'] as const) : []),
        ...(wantsGiven && !other ? (['given-profile'] as const) : []),
      ],
      bytesRead,
      size: raw.size,
      openMs: performance.now() - started,
    },
  });
  // The page is asking for its first picture meanwhile. A document in screen colours has no use for the table.
  const table = scene.colorMode === 'rgb' ? new Uint8Array(0) : (profile?.toTable ?? pressColors)();
  proofer = new Proofer(
    table,
    scene.spots.map((spot) => spot.looksLike),
  );
}

/** Leaves nothing of the design behind that the next one could meet. */
function close(): void {
  // A canvas frees its pixels at once when it is made empty, and otherwise only when the browser tidies up.
  for (const p of Object.values(panels)) for (const { ctx } of p.surface.plates) ctx.canvas.width = 0;
  delete panels.overview;
  delete panels.detail;
  scene = renderer = proofer = profile = measured = finer = undefined;
  fine.clear();
  lost.clear();
  loaded.forEach((face) => self.fonts.delete(face));
  loaded = [];
  tidyKernel();
  send({ type: 'closed' });
  // What every design needs, made ready while there is time.
  sharedKernel();
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'open') {
    open(data.source, data.fonts, data.memory, data.profile).catch((error: unknown) => {
      const expected = error instanceof DesignError;
      send({
        type: 'failed',
        message: expected ? error.message : 'This file is damaged or uses a format that is not supported yet',
        code: expected ? error.code : 'unknown',
      });
      if (!expected) console.error(error);
    });
  } else if (data.type === 'close') close();
  else if (data.type === 'draw') guarded(() => draw(data.target, data.seq, data.view, data.look));
  else send({ type: 'ink', ink: ink(data.x, data.y) });
};
