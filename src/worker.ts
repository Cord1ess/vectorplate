/// <reference lib="webworker" />
import { blobSource, counted, httpSource, sameBytes, Unreachable } from './bytes.js';
import { giveFonts, matchFonts, type DeviceShelf } from './devicefonts.js';
import { FontFile } from './fontfile.js';
import { DesignError } from './errors.js';
import { broughtFonts, readScene } from './design.js';
import { readPressProfile, type PressProfile } from './icc.js';
import { endHelper, type Task } from './helper.js';
import { makeReady, tidyRoom } from './handover.js';
import { help } from './helping.js';
import { traceText } from './letters.js';
import { lackingFonts } from './ownfonts.js';
import { pressProfileIn, readDesign, type Finer } from './native.js';
import { checkBrowser } from './needs.js';
import { readyKernel, tidyKernel } from './kernel.js';
import { defaultLook } from './look.js';
import { overviewOf } from './boards.js';
import { partFound, placeParts } from './parts.js';
import { painterHere, type DrawOptions, type Page, type Painter, type Steps } from './painting.js';
import { cmykToRgb, pressColors, rgbToPress, STANDARD_PRESS } from './press.js';
import { replyFrom } from './firstpart.js';
import type { FontSource, FromWorker, Ink, Look, Opening, ProfileSource, Target, ToWorker, View } from './protocol.js';
import { rehearse } from './rehearsal.js';
import { reuse } from './reuse.js';
import type { Channels, ImageNode, Node, Scene, SpotInk } from './scene.js';
import { VERSION } from './version.js';
import { usedColors } from './summary.js';

declare const self: DedicatedWorkerGlobalScope;
const send = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, transfer);

/** Draw for this long, then look for newer messages. */
const SLICE_MS = 12;
/** While the first picture builds up, show it this often. */
const PARTIAL_MS = 120;
/** A view whose pictures are being read finer is drawn with what there is for this long. What takes longer waits for them, to be drawn once. */
const SOFT_MS = 100;
/** What a finished picture leaves to do is done once nothing else was asked for in this time. */
const FOLLOW_MS = 50;
/** Drawing gets this many times the time that showing an unfinished picture took, before the next one is shown. */
const SHOWING_SHARE = 24;

/** A picture as it was last drawn: `view` and `drawnAs` are missing while it is not whole. */
interface Drawing {
  page: Page;
  view?: View;
  drawnAs?: string;
}
interface Job {
  seq: number;
  view: View;
  look: Look;
  on: Drawing;
  /** Draws the ink of a picture that is shown already. */
  quiet?: boolean;
  steps: Steps;
  started: number;
  shown: number;
  /** How long to draw on before showing an unfinished picture again. */
  pause: number;
  /** Finer pictures for it are being read. */
  waits: boolean;
}
interface Panel {
  ink: Drawing;
  /** Drawn in screen colours, where the design allows it. */
  screen: Drawing;
  /** The finished picture that the page has. */
  shown?: { view: View; look: Look };
  job?: Job;
  /** Was drawn with pictures that are being read again. */
  soft?: Job;
  /** Has shown a finished picture; until then, unfinished ones are better than nothing. */
  shownOnce?: boolean;
}

let scene: Scene | undefined;
let painter: Painter | undefined;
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
let rehearsed = false;
let rehearsing = false;
/** A design has been asked for. */
let busy = false;
/** How long the longer side of the last overview of a whole artboard was. The next design is mostly shown at the same size. */
let lastSide = 0;
/** The fonts that were loaded for the design. */
let loaded: FontFace[] = [];
/** The last press profile. Designs of one house mostly share theirs, and working out its colours takes longer than a small design. */
let lastPress: { bytes: Uint8Array; profile: PressProfile } | undefined;

function panel(target: Target): Panel {
  return (panels[target] ??= { ink: { page: painter!.page(false) }, screen: { page: painter!.page(true) } });
}
/** Hands the page what is drawn by now. */
function present(target: Target, { page }: Drawing, seq: number, view: View, look: Look, done: boolean, ms: number): void {
  const bitmap = painter!.show(page, look);
  send({ type: 'frame', target, seq, bitmap, view, done, ms }, [bitmap]);
}

/** Everything that forces a redraw; plates and ink limit only change the proof. */
const lookKey = (l: Look) => [l.overprint, l.outline, ...l.hidden].join();
const isAt = (drawing: Drawing, view: View, look: Look) =>
  !drawing.page.blank && drawing.drawnAs === lookKey(look) && !!drawing.view && sameView(drawing.view, view);
const optionsOf = (look: Look): DrawOptions => ({ hidden: new Set(look.hidden), overprint: look.overprint, outline: look.outline });
/** Whether a look shows nothing but the finished picture, and the design lets that be drawn without its ink. */
const straight = (l: Look) => !l.outline && !l.inkLimit && l.plates.every((shown) => shown) && painter!.suits(l.hidden, l.overprint);
const sameView = (a: View, b: View) => a.x === b.x && a.top === b.top && a.scale === b.scale && a.width === b.width && a.height === b.height;

function draw(target: Target, seq: number, view: View, look: Look): void {
  if (!painter) return;
  const p = panel(target);
  if (target === 'overview') {
    const side = Math.max(view.width, view.height);
    if (scene!.artboards[0] && sameView(view, overviewOf(scene!.artboards[0], side))) lastSide = side;
  }
  // The same picture is being drawn already: it goes on.
  if (p.job && !p.job.quiet && !p.job.waits && sameView(p.job.view, view) && samePicture(p.job.look, look)) {
    Object.assign(p.job, { seq, look });
    return;
  }
  p.job?.steps.return();
  p.job = p.soft = p.shown = undefined;
  const direct = straight(look);
  const ready = [p.ink, ...(direct ? [p.screen] : [])].find((drawing) => isAt(drawing, view, look));
  if (ready) {
    p.shown = { view, look };
    finish(target, ready, { seq, view, look }, 0);
    return;
  }
  const on = direct ? p.screen : p.ink;
  const steps = stepsFor(on, view, look);
  const now = performance.now();
  const coarse = finer && !look.outline ? unread(painter.wanting(view, new Set(look.hidden))) : undefined;
  p.job = { seq, view, look, on, steps, started: now, shown: now, pause: PARTIAL_MS, waits: !!coarse?.size };
  schedule();
  if (coarse?.size) void sharpen(coarse);
}

const samePicture = (a: Look, b: Look) => lookKey(a) === lookKey(b) && a.inkLimit === b.inkLimit && a.plates.join() === b.plates.join();
/** Starts on the picture that the page will most likely ask for. */
function foresee(): void {
  const board = scene!.artboards[0];
  if (!lastSide || !board || finer || panels.overview?.job) return;
  draw('overview', 0, overviewOf(board, lastSide), defaultLook({ layers: scene!.layers, inks: inksOf(scene!) }));
}
/** Shows a finished picture. */
function finish(target: Target, on: Drawing, job: Pick<Job, 'seq' | 'view' | 'look'>, ms: number): void {
  present(target, on, job.seq, job.view, job.look, true, ms);
  if (target === 'overview') setTimeout(followUp, FOLLOW_MS, painter);
  schedule();
}

/** Draws a view on what there is of it already. */
function stepsFor(on: Drawing, view: View, look: Look): Steps {
  const kept = !(on.page.straight && painter!.small) && on.view && on.drawnAs === lookKey(look) ? reuse(on.view, view) : undefined;
  if (kept) return painter!.move(on.page, view, optionsOf(look), kept);
  on.drawnAs = on.view = undefined;
  return painter!.draw(on.page, view, optionsOf(look));
}

/** What can wait until the overview is shown: its ink, for readings and separations, where it was drawn without, and its measures. */
function followUp(of: Painter): void {
  const p = panels.overview;
  if (of !== painter || !p?.shown || p.job || p.soft) return;
  const { view, look } = p.shown;
  if (isAt(p.ink, view, look)) return tellMeasured(view, look);
  const now = performance.now();
  p.job = { seq: 0, view, look, on: p.ink, quiet: true, steps: stepsFor(p.ink, view, look), started: now, shown: now, pause: Infinity, waits: false };
  schedule();
}
/** Tells the page about the ink of the first overview, once, and again when overprint changes it. */
function tellMeasured(view: View, look: Look): void {
  if (look.outline || (measured && !(sameView(measured.view, view) && measured.overprint !== look.overprint))) return;
  measured = { view, overprint: look.overprint };
  send({ type: 'measured', ...painter!.measure(panels.overview!.ink.page) });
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
    failed(error);
  }
}
function failed(error: unknown): void {
  for (const p of Object.values(panels)) p.job = undefined;
  send({ type: 'failed', message: 'This file could not be drawn', code: 'stopped' });
  console.error(error);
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
  painter!.resample(node, by, samples);
}

/** Reads pictures again as fine as they are wanted, then draws what was waiting for them. */
async function sharpen(wanted: ReturnType<typeof unread>): Promise<void> {
  if (sharpening) return;
  sharpening = true;
  const mine = painter;
  const left = new Set(wanted.keys());
  try {
    await finer!(new Map([...wanted].map(([at, { by }]) => [at, by])), (at, samples) => {
      if (mine !== painter) return;
      left.delete(at);
      const { by, nodes } = wanted.get(at)!;
      const before = fine.get(at)?.before ?? new Map<ImageNode, { by: number; samples: Uint8Array }>();
      fine.set(at, { by, samples, before });
      for (const node of new Set([...before.keys(), ...nodes])) show(node, at);
    });
    if (mine === painter) left.forEach((at) => lost.add(at));
    // The ones not asked for now make place, those that were sharpened first before the others.
    let taken = [...fine.values()].reduce((sum, { samples }) => sum + samples.length, 0);
    for (const [at, { samples, before }] of fine) {
      if (taken <= room) break;
      if (wanted.has(at)) continue;
      taken -= samples.length;
      before.forEach((was, node) => painter!.resample(node, was.by, was.samples));
      fine.delete(at);
    }
  } catch (error) {
    // The file is out of reach by now: what is there stays as it is.
    if (mine === painter) finer = undefined;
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
  if (!p || !job) {
    // Nothing was asked for: what comes next is made ready, a bit at a time.
    const { shown, screen } = panels.detail ?? panels.overview ?? {};
    // Room for another picture takes as much memory as one, so it is only made once somebody moves about.
    if (shown && ((panels.detail && makeReady(shown.view.width, shown.view.height)) || painter!.ahead(screen!.page))) schedule();
    return;
  }
  const until = performance.now() + SLICE_MS;
  let step: ReturnType<Steps['next']>;
  do step = job.steps.next();
  while (!step.done && performance.now() < until);
  const now = performance.now();
  if (step.done) {
    p.job = undefined;
    const { view, look, on, seq } = job;
    on.view = view;
    on.drawnAs = lookKey(look);
    const drawn = painter!.takeCoarse();
    if (job.quiet) {
      tellMeasured(view, look);
      if (panels.detail?.job) schedule();
      return;
    }
    p.shownOnce = !!seq;
    const ms = now - job.started;
    const coarse = finer && unread(drawn);
    if (finer && !coarse?.size && [...drawn].some(([node, by]) => node.shrunk!.by <= by)) {
      // What it needed finer was there, only not known to be wanted before.
      on.drawnAs = on.view = undefined;
      draw(target, seq, view, look);
      return;
    }
    if (coarse?.size) {
      // Shown soft for now. It counts as undrawn, so that it is drawn again once its pictures are sharp.
      on.drawnAs = on.view = undefined;
      present(target, on, seq, view, look, false, ms);
      p.soft = job;
      void sharpen(coarse);
      if (panels.detail?.job || panels.overview?.job) schedule();
      return;
    }
    // One that was only foreseen waits for the page to ask.
    if (seq) {
      p.shown = { view, look };
      finish(target, on, job, ms);
    }
  } else if (job.waits && sharpening && now - job.started > SOFT_MS) {
    job.steps.return();
    p.job = undefined;
    p.soft = job;
  } else if (job.seq && !p.shownOnce && step.value && now - job.shown > job.pause) {
    present(target, job.on, job.seq, job.view, job.look, false, now - job.started);
    job.shown = performance.now();
    // Showing takes time from drawing, more on a slow device: it never gets more than a small share.
    job.pause = Math.max(PARTIAL_MS, (job.shown - now) * SHOWING_SHARE);
  }
  if (panels.detail?.job || panels.overview?.job) schedule();
}

/** The ink of one pixel of what is shown. Where that has no ink yet it is drawn for the pixel alone. */
function inkUnder({ ink }: Panel, { view, look }: NonNullable<Panel['shown']>, x: number, y: number): number[] {
  if (isAt(ink, view, look)) return painter!.inkAt(ink.page, x, y);
  const page = painter!.page(false);
  const pixel = { ...view, x: view.x + x / view.scale, top: view.top - y / view.scale, width: 1, height: 1 };
  const steps = painter!.draw(page, pixel, optionsOf(look));
  while (!steps.next().done);
  const found = painter!.inkAt(page, 0, 0);
  painter!.free(page);
  return found;
}
function ink(x: number, y: number): Ink | null {
  for (const target of ['detail', 'overview'] as const) {
    const p = panels[target];
    if (!p?.shown || scene?.colorMode === 'rgb') continue;
    const { view } = p.shown;
    const px = Math.floor((x - view.x) * view.scale);
    const py = Math.floor((view.top - y) * view.scale);
    if (px < 0 || py < 0 || px >= view.width || py >= view.height) continue;
    return inkUnder(p, p.shown, px, py).slice(0, 4 + scene!.spots.length) as Ink;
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

const inksOf = ({ colorMode, spots }: Scene): SpotInk[] => (colorMode === 'rgb' ? [] : [...PRESS_INKS, ...spots]);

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

/** Makes a font known under the design's own name for it, until the design is closed. */
async function addFont(name: string, source: string | ArrayBuffer): Promise<void> {
  const face = await new FontFace(name, source).load();
  self.fonts.add(face);
  loaded.push(face);
}

/** A font file that the page gave for one of the design's fonts. */
interface GivenFont {
  file: FontFile | undefined;
  data: ArrayBuffer;
}

/** Fetches the files given for fonts whose letters the design lacks. One that fails is as good as missing: its text is drawn in a stand-in and counted. */
async function givenFonts(used: Scene['fonts'], lacking: ReadonlySet<number>, given: readonly FontSource[]): Promise<(GivenFont | undefined)[]> {
  const files = used.map((): GivenFont | undefined => undefined);
  await Promise.allSettled(
    given.map(async ({ name, source }) => {
      const at = used.findIndex((font) => font.name === name);
      if (!lacking.has(at)) return;
      const data = await dataOf(source);
      files[at] = { file: FontFile.open(new Uint8Array(data), name), data };
    }),
  );
  return files;
}

/** The fonts of this device, as this browser gives them. Firefox reads them late, and only its kind names its engine so. */
const device: DeviceShelf = {
  measure: () => {
    const ctx = new OffscreenCanvas(1, 1).getContext('2d')!;
    return (font) => {
      ctx.font = font;
      return ctx.measureText('Hamburgefonstiv 0123').width;
    };
  },
  take: async (name) => addFont(name, `local(${JSON.stringify(name)})`),
  slow: /Gecko\//.test(navigator.userAgent),
};

/** A symbol is one object, whatever it holds. A layer of a document on the large canvas is one group that enlarges it. */
const countObjects = (nodes: readonly Node[]): number =>
  nodes.reduce((n, node) => n + (node.type === 'group' && !node.matrix ? countObjects(node.children) : 1), 0);

function hexOf(color: Channels): string {
  const rgb = scene!.colorMode === 'rgb' ? color.slice(0, 3).map((v) => v * 255) : (profile?.toRgb ?? cmykToRgb)(color);
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** The share of a design's memory that its unpacked document may take. The browser, the plates and the fonts take the rest. */
const FOR_PICTURES = 1 / 4;
/** A small file that is far from there after this long leaves time to rehearse. */
const LONG_MS = 60;
function warmUp(arrived: () => number): void {
  setTimeout(() => {
    if (arrived() <= 0.5) practise(() => arrived() === 1);
  }, LONG_MS);
}
/** Rehearses, unless that was done. One that fails has done no harm. */
function practise(busy: () => boolean): void {
  if (rehearsed) return;
  rehearsed = rehearsing = true;
  rehearse(busy)
    .catch(() => undefined)
    .finally(() => (rehearsing = false));
}
/** How often the page is told how much was read. */
const TELL_MS = 60;

async function open(
  from: Blob | string,
  fontFiles: readonly FontSource[],
  memory = 1024,
  given?: ProfileSource,
  asked?: Promise<Response | undefined>,
): Promise<void> {
  const started = performance.now();
  checkBrowser();
  // Whatever goes wrong with it is told where it is waited for.
  const ready = readyKernel();
  ready.catch(() => undefined);
  const progress: Opening = { stage: 'reading' };
  let told = 0;
  const tell = () => {
    told = performance.now();
    send({ type: 'progress', ...progress });
  };
  tell();
  const raw = typeof from === 'string' ? await httpSource(from, asked) : blobSource(from);
  if (raw.arrived) warmUp(raw.arrived);
  let bytesRead = 0;
  progress.size = raw.size;
  const source = counted(raw, (bytes) => {
    bytesRead += bytes;
    // A part may be read twice.
    progress.bytesRead = Math.min(raw.size, bytesRead);
    // What was expected is a guess, and what is read must not pass it.
    if (progress.needed) progress.needed = Math.max(progress.needed, progress.bytesRead);
    if (!painter && performance.now() - told > TELL_MS) tell();
  });
  room = memory * 2 ** 20 * FOR_PICTURES;
  await ready;
  const file = await readDesign(source, room, (more) => {
    progress.needed = Math.min(raw.size, bytesRead + more);
    tell();
  });
  const building = () => {
    progress.stage = 'building';
    tell();
  };
  // Where a helper reads the file, it is built meanwhile.
  if (file.arriving) file.arriving.whole = building;
  else building();
  const { native, fromNative, ...read } = await readScene(file, room);
  ({ scene, finer } = { finer: undefined, ...read });
  // The document's own copy needs nothing more read; the one in the PDF copy around it does.
  const press = (native && pressProfileIn(native)) ?? (await file.copyProfile?.());
  const own = press && pressProfile(press);
  const wantsGiven = !own && given !== undefined && scene.colorMode !== 'rgb';
  const other = wantsGiven ? await givenProfile(given) : undefined;
  profile = own ?? other;
  const brought = fromNative ? await broughtFonts(file, scene) : [];
  const files = await givenFonts(scene.fonts, lackingFonts(scene, brought), fontFiles);
  const { runs, rough, untraced } = traceText(
    scene,
    files.map((given) => given?.file),
    brought,
  );
  await giveFonts(scene.fonts, untraced, files, addFont);
  const matched = await matchFonts(scene.fonts, untraced, device);
  // A font all of whose text is drawn from its file needs nothing from the browser.
  const families = scene.fonts.map(({ name }, i) => matched[i]!.family ?? ((files[i]?.file ?? brought[i]) && !untraced.has(i) ? name : undefined));
  const missing = families.filter((family) => !family).length;
  source.rest?.();
  const text = (scene.unsupported.text ?? 0) + rough;
  send({
    type: 'opened',
    info: {
      format: file.kind === 'ai' ? 'AI' : 'EPS',
      native: fromNative,
      colorMode: scene.colorMode,
      ...(scene.creator && { creator: scene.creator }),
      artboards: scene.artboards,
      layers: scene.layers.map((l) => ({
        name: l.name,
        visible: l.visible,
        locked: l.locked,
        color: l.color,
        objects: countObjects(scene!.enlarged ? l.nodes.flatMap((node) => (node.type === 'group' ? node.children : node)) : l.nodes),
      })),
      spots: scene.spots.map((spot) => spot.name),
      fonts: scene.fonts.map(({ name }, i) => ({ name, ...(families[i] && { family: families[i] }) })),
      links: scene.links,
      inks: inksOf(scene).map(({ name, looksLike }) => ({ name, hex: hexOf(looksLike) })),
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
  // The page is asking for its first picture meanwhile.
  painter = new (painterHere())(scene, profile?.colors ?? pressColors, matched, profile?.toInk ?? rgbToPress, runs);
  foresee();
}

/** Leaves nothing of the design behind that the next one could meet. */
function close(): void {
  delete panels.overview;
  delete panels.detail;
  painter?.end();
  scene = painter = profile = measured = finer = undefined;
  fine.clear();
  lost.clear();
  loaded.forEach((face) => self.fonts.delete(face));
  loaded = [];
  tidyKernel(!rehearsing);
  tidyRoom();
  endHelper();
  send({ type: 'closed' });
  // After a design everything has run.
  if (!busy) practise(() => busy);
  rehearsed = true;
  busy = false;
}

/** Takes the reply to the request that the page made. */
let replied: ((reply?: Response) => void) | undefined;
function receive({ data }: MessageEvent<ToWorker | Task>): void {
  // This one was started by another, to help it.
  if (data.type === 'help') void help(self, data);
  else if (data.type === 'open') {
    busy = true;
    if (data.version !== VERSION)
      return send({ type: 'failed', message: 'The worker is from another version of vectorplate than the page', code: 'no-worker' });
    placeParts(data.parts, (part) => send({ type: 'part', part }));
    const asked = data.asked ? new Promise<Response | undefined>((come) => (replied = come)) : undefined;
    open(data.source, data.fonts, data.memory, data.profile, asked).catch((error: unknown) => {
      const expected = error instanceof DesignError;
      send({
        type: 'failed',
        message: expected ? error.message : 'This file is damaged or uses a format that is not supported yet',
        code: expected ? error.code : 'unknown',
      });
      if (!expected) console.error(error);
    });
  } else if (data.type === 'reply') replied?.(replyFrom(data));
  else if (data.type === 'part') partFound(data.part, data.address);
  else if (data.type === 'close') close();
  else if (data.type === 'draw')
    guarded(() => {
      draw(data.target, data.seq, data.view, data.look);
      // At once, and not by way of the queue: most pictures are done with this.
      tick();
    });
  else send({ type: 'ink', ink: ink(data.x, data.y) });
}

/** A page that cannot start the worker from its file loads it as a module, to learn where it is. */
if (typeof document === 'undefined') self.onmessage = receive;
else (self as { vectorplateWorker?: string }).vectorplateWorker = import.meta.url;
