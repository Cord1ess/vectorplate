/**
 * Pictures a design links to. Illustrator's data only holds a small copy of each. The PDF copy around
 * it holds the whole picture, when Illustrator had its file at hand on saving. Only the picture's own
 * samples are read from there; where it lies and how it is blended comes from Illustrator's data.
 */
import { breathe, inflate, Unreachable } from './bytes.js';
import { numberOf, refTo, type Shell } from './container.js';
import { deeper, numbersIn } from './ownfonts.js';
import { hexDigit, unpredict } from './ps/filters.js';
import { jpegPart } from './parts.js';
import { reduced, reductionFor } from './reduce.js';
import type { ImageNode, Matrix, Node, Scene } from './scene.js';
import { overviewScale } from './sieve.js';
import type { Finer } from './native.js';

/** Where a bundler put this file. */
export const address = import.meta.url;

/** No picture may take more bytes than this. */
const MOST_BYTES = 512e6;
/** Pictures are compared as this many averages each way. */
const CELLS = 24;
/** The light of picture and small copy runs up and down together at least this well: 1 is in step everywhere. */
const IN_STEP = 0.97;
/** How far their colours may be apart on average, of 255: less for screen colours, more for inks, which are only turned into light roughly here. */
const NEAR = 10;
const NEAR_INKS = 30;
/** Light that varies less than this says nothing about which picture it is. */
const FLAT = 3;

type Full = Pick<ImageNode, 'width' | 'height' | 'samples' | 'channels' | 'alpha' | 'sheer'>;
type Linked = ImageNode & Required<Pick<ImageNode, 'linked'>>;

/** A picture as it is kept, which may be averaged, `by` by `by` samples to one. */
interface Found {
  full: Full;
  look: Look;
  id: number;
  by: number;
}

/** So long after the first link was met the speed is known, and the document must need so much longer. */
const KNOWN_MS = 300;
const LONG_MS = 2500;

/**
 * Gets pictures while the artwork is still read, so that they come in along with it: each link that is met
 * tells the size of one that will be wanted. Only on a slow connection: elsewhere all is there soon, and the
 * memory that reading the document takes is better given back first. Unpacked they take `room` bytes at most.
 */
export class Ahead {
  private readonly slow: Promise<boolean>;
  private over = false;
  private all?: Promise<Picture[]>;
  private readonly begun = new Map<number, Promise<Full | undefined>>();
  /** They are unpacked one after another. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly shell: Shell,
    private room: number,
    /** How many milliseconds the document will still take. */
    left: () => number,
  ) {
    this.room = Math.min(room, MOST_BYTES);
    this.slow = new Promise<void>((known) => setTimeout(known, KNOWN_MS)).then(() => left() > LONG_MS);
  }

  async want(size: Size): Promise<void> {
    if (!(await this.slow) || this.over) return;
    const all = await (this.all ??= picturesOf(this.shell));
    for (const { id, dict } of all) {
      const bytes = pixelsOf(dict) * 5;
      if (this.over || !sameSize(sizeIn(dict), size) || this.begun.has(id) || bytes > this.room) continue;
      this.room -= bytes;
      this.shell.fetch(id);
      const mask = refTo(dict, 'SMask');
      if (mask) this.shell.fetch(mask);
      // Whoever takes one that failed reads it again, and is told why.
      const full = this.last.then(() => pictureAt(this.shell, id, dict, 1)).catch(() => undefined);
      this.begun.set(id, full);
      this.last = full;
    }
  }
  /** The document is there, and no more pictures are begun. Hands over those that were: each is to be let go of once it is used. */
  end(): Map<number, Promise<Full | undefined>> {
    this.over = true;
    return this.begun;
  }
}

/**
 * Puts the whole picture in the place of its small copy wherever the file has it for certain. What is not found
 * stays as it is, and counted. Once those pictures take more than `room` bytes, further ones are kept as fine as
 * an overview needs. What reads these again comes back; their places in the document are their numbers, below zero.
 */
export async function fillLinked(scene: Scene, shell: Shell, room = Infinity, ahead?: Ahead): Promise<Finer | undefined> {
  const wanted = [...linkedIn(scene.layers.flatMap((layer) => layer.nodes))];
  if (!wanted.length) return undefined;
  /** By their size: how far those pictures can be averaged for an overview. */
  const sizes = new Map<string, number>();
  const scale = overviewScale(scene.artboards);
  for (const { linked, matrix, ...node } of wanted) {
    const by = reductionFor({ ...node, ...linked }, matrix.map((v) => v * scale) as unknown as Matrix);
    sizes.set(sizeKey(linked), Math.min(by, sizes.get(sizeKey(linked)) ?? by));
  }
  const rgb = scene.colorMode === 'rgb';
  const found: Found[] = [];
  const begun = ahead?.end();
  let shrunk = false;
  const pictures = (await picturesOf(shell)).filter(({ dict }) => sizes.has(sizeKey(sizeIn(dict))) && pixelsOf(dict) * 5 <= MOST_BYTES);
  for (const [i, { id, dict }] of pictures.entries()) {
    // The next one comes in while this one is unpacked.
    const next = pictures[i + 1]?.id;
    if (next && !begun?.has(next)) shell.fetch(next);
    const by = pixelsOf(dict) * 4 > room ? sizes.get(sizeKey(sizeIn(dict)))! : 1;
    const early = await begun?.get(id);
    begun?.delete(id);
    const full: Full | undefined =
      (early && by > 1 ? reduced(early, by) : early) ??
      (await pictureAt(shell, id, dict, by).catch((error: unknown) => {
        if (error instanceof Unreachable) throw error;
        return undefined;
      }));
    // A document in screen colours has no plates for a picture in inks.
    if (!full || (rgb && full.channels === 4)) continue;
    const look = lookOf(full);
    // The same picture is often there once for each page.
    if (found.some((other) => sameSize(other.full, full) && apart(other.look, look) === 0)) continue;
    room -= full.samples.length + (full.sheer?.length ?? 0);
    found.push({ full, look, id, by });
  }
  for (const node of wanted) {
    const best = pick(node, found);
    if (!best) continue;
    const { file, width, height } = node.linked;
    delete (node as ImageNode).linked;
    Object.assign(node, best.full, { width, height }, best.by > 1 && { shrunk: { by: best.by, at: -best.id } });
    shrunk ||= best.by > 1;
    const at = scene.links.indexOf(file);
    if (at >= 0) scene.links.splice(at, 1);
    const left = (scene.unsupported['linked-image'] ?? 1) - 1;
    if (left) scene.unsupported['linked-image'] = left;
    else delete scene.unsupported['linked-image'];
  }
  if (!shrunk) return undefined;
  return async (finer, give) => {
    for (const [at, by] of finer) {
      const picture = await pictureAt(shell, -at, await shell.object(-at), by);
      if (picture) give(at, reduced(picture, 1).samples);
      await breathe();
    }
  };
}

type Size = Pick<ImageNode, 'width' | 'height'>;
const sizeIn = (dict: string): Size => ({ width: numberOf(dict, 'Width') ?? 0, height: numberOf(dict, 'Height') ?? 0 });
const sizeKey = ({ width, height }: Size) => `${width} ${height}`;
const pixelsOf = (dict: string) => numberOf(dict, 'Width')! * numberOf(dict, 'Height')!;
/** The size of a picture whose samples are averaged. */
const smaller = ({ width, height }: Size, by: number): Size => ({ width: Math.ceil(width / by), height: Math.ceil(height / by) });
const sameSize = (a: Size, b: Size) => a.width === b.width && a.height === b.height;

/** The one picture that is the small copy made large. When two could be, neither is taken. */
function pick(node: Linked, found: readonly Found[]): Found | undefined {
  const own = lookOf(node);
  const fits = found
    .filter(({ full, look, by }) => sameSize(full, smaller(node.linked, by)) && inStep(own, look) >= IN_STEP)
    .map((one) => ({ one, off: apart(own, one.look) }))
    .filter(({ one: { full }, off }) => off <= (full.channels === 4 ? NEAR_INKS : NEAR))
    .sort((a, b) => a.off - b.off);
  const [best, second] = fits;
  return best && (!second || second.off > best.off * 2 + 2) ? best.one : undefined;
}

/** Every small copy of a linked picture once, also those in masks, symbols and pattern tiles. */
function* linkedIn(nodes: readonly Node[], seen = new Set<Node>()): Generator<Linked> {
  for (const node of nodes) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.type === 'image' && node.linked) yield node as Linked;
    else if (node.type === 'group') yield* linkedIn(node.children, seen);
    else if (node.type === 'tiles') yield* linkedIn([node.tile.art], seen);
    if (node.mask) yield* linkedIn(node.mask.nodes, seen);
  }
}

interface Picture {
  id: number;
  dict: string;
}
/** The pictures of the PDF copy. */
async function picturesOf(shell: Shell): Promise<Picture[]> {
  const pictures = new Map<number, string>();
  const seen = new Set<number>();
  let level = await Promise.all((await shell.pages()).map((page) => shell.follow(page, 'Resources')));
  while (level.length) {
    const ids = (await Promise.all(level.map((resources) => shell.follow(resources, 'XObject')))).flatMap((list) => numbersIn(list, new Set(seen)));
    const next = await deeper(shell, level, seen);
    // What `deeper` went past is known by now and costs no more reading.
    for (const id of ids) {
      if (!seen.has(id)) continue;
      const dict = await shell.object(id);
      if (/\/Subtype\s*\/Image\b/.test(dict)) pictures.set(id, dict);
    }
    level = next;
  }
  return [...pictures].map(([id, dict]) => ({ id, dict }));
}

interface Colours {
  channels: 1 | 3 | 4;
  /** The colours that the samples are numbers of. */
  table?: Uint8Array;
}

/** What the samples of a picture mean, when it is plain grey, screen colours or press inks, or numbers of such colours. */
async function coloursOf(shell: Shell, space: string): Promise<Colours | undefined> {
  const text = /^\s*\d+\s+\d+\s+R\b/.test(space) ? await shell.object(Number.parseInt(space)) : space;
  const device = /^\s*\[?\s*\/Device(Gray|RGB|CMYK)\b/.exec(text)?.[1];
  if (device) return { channels: device === 'Gray' ? 1 : device === 'RGB' ? 3 : 4 };
  const profile = /^\s*\[\s*\/ICCBased\s+(\d+)/.exec(text)?.[1];
  if (profile) {
    const channels = numberOf(await shell.object(Number(profile)), 'N');
    return channels === 1 || channels === 3 || channels === 4 ? { channels } : undefined;
  }
  const listed = /^\s*\[\s*\/Indexed\s*(\/\w+|\d+\s+\d+\s+R|\[[^\]]*\])\s*\d+\s*(?:(\d+)\s+\d+\s+R|<([\s\da-fA-F]*)>)/.exec(text);
  const base = listed && !/\/Indexed/.test(listed[1]!) ? await coloursOf(shell, listed[1]!) : undefined;
  if (!listed || !base || base.table) return undefined;
  const digits = [...(listed[3] ?? '')].map((c) => hexDigit(c.charCodeAt(0))).filter((d) => d >= 0);
  const table = listed[2]
    ? await shell.stream(Number(listed[2]))
    : Uint8Array.from({ length: digits.length >> 1 }, (_, i) => digits[i * 2]! * 16 + digits[i * 2 + 1]!);
  return { channels: base.channels, table };
}

/** The value of `key` as it is written: a name, a number, a reference or a list. */
const written = (dict: string, key: string): string =>
  new RegExp(`/${key}\\s*(/\\w+|\\d+\\s+\\d+\\s+R|\\[(?:[^[\\]]|\\[[^\\]]*\\])*\\])`).exec(dict)?.[1] ?? '';

/** The samples of a picture, one byte each, or nothing when they are kept in a way that is not known here. A JPEG comes averaged by `by`. */
async function samplesAt(shell: Shell, id: number, dict: string, colors: number, by: 1 | 2 | 4 | 8 = 1): Promise<Uint8Array | undefined> {
  const { width, height } = smaller(sizeIn(dict), by);
  const filter = /^\[?\s*\/(\w+)\s*\]?$/.exec(written(dict, 'Filter'))?.[1];
  if (numberOf(dict, 'BitsPerComponent') !== 8 || !filter) return undefined;
  const [packed, part] = await Promise.all([shell.packed(id), filter === 'DCTDecode' && jpegPart()]);
  let data: Uint8Array | undefined;
  if (part) data = part.jpeg(packed, 0, numberOf(dict, 'ColorTransform'), MOST_BYTES, by)?.data;
  else if (filter === 'FlateDecode') {
    // Each row can have one byte more, which says how it was packed.
    data = await inflate(packed, (width * colors + 1) * height);
    const kind = numberOf(dict, 'Predictor') ?? 1;
    if (kind > 1) data = unpredict(data, { kind, colors, bits: 8, columns: width });
  }
  return data && data.length >= width * height * colors ? data.subarray(0, width * height * colors) : undefined;
}

/** A picture of the PDF copy, averaged by `by`, with what is see-through woven in unless that is 1. */
async function pictureAt(shell: Shell, id: number, dict: string, by: number): Promise<Full | undefined> {
  const mask = refTo(dict, 'SMask');
  // The sum over a see-through picture needs every sample. Any other JPEG is averaged as it is unpacked.
  const early = mask === undefined && /\/DCTDecode\b/.test(written(dict, 'Filter')) ? (Math.min(by, 8) as 1 | 2 | 4 | 8) : 1;
  const { width, height } = smaller(sizeIn(dict), early);
  const average = (picture: Full): Full => (by > early ? reduced(picture, by / early) : picture);
  const colours = await coloursOf(shell, written(dict, 'ColorSpace'));
  if (!colours || /\/ImageMask\s+true/.test(dict) || /\/Mask\b/.test(dict)) return undefined;
  const { channels, table } = colours;
  const turned = /^\[\s*(?:1\s+0\s*)+\]$/.test(written(dict, 'Decode'));
  if (!turned && !/^(?:|\[\s*(?:0\s+1\s*)+\]|\[\s*0\s+255\s*\])$/.test(written(dict, 'Decode'))) return undefined;
  const raw = await samplesAt(shell, id, dict, table ? 1 : channels, early);
  if (!raw) return undefined;
  let samples = raw;
  if (table) {
    if (turned) return undefined;
    samples = new Uint8Array(width * height * channels);
    for (let i = 0, to = 0; i < raw.length; i++) for (let c = 0; c < channels; c++) samples[to++] = table[raw[i]! * channels + c] ?? 0;
  } else if (turned) samples = raw.map((v) => 255 - v);
  if (mask === undefined) return average({ width, height, samples, channels, alpha: false });
  const see = await shell.object(mask);
  if (!sameSize({ width, height }, sizeIn(see)) || /\/Matte\b/.test(see) || written(see, 'Decode')) return undefined;
  const sheer = await samplesAt(shell, mask, see, 1);
  return sheer && average({ width, height, samples, channels, alpha: true, sheer });
}

/** A picture as averages of light, `CELLS` each way, red, green and blue, as it looks on white. */
type Look = Float64Array;

function lookOf({ width, height, samples, channels, alpha, sheer }: Full): Look {
  const look = new Float64Array(CELLS * CELLS * 3);
  const pace = channels + (alpha && !sheer ? 1 : 0);
  /** Samples looked at along one side of a cell. */
  const fine = 12;
  for (let cell = 0; cell < CELLS * CELLS; cell++) {
    const [left, top] = [cell % CELLS, Math.floor(cell / CELLS)];
    for (let n = 0; n < fine * fine; n++) {
      const x = Math.floor(((left + ((n % fine) + 0.5) / fine) * width) / CELLS);
      const y = Math.floor(((top + (Math.floor(n / fine) + 0.5) / fine) * height) / CELLS);
      const at = (y * width + x) * pace;
      const shown = (sheer ? sheer[y * width + x]! : alpha ? samples[at + channels]! : 255) / 255;
      const lit = channels === 4 ? 1 - samples[at + 3]! / 255 : 1;
      for (let c = 0; c < 3; c++) {
        const light = channels === 4 ? (255 - samples[at + c]!) * lit : samples[at + (channels === 1 ? 0 : c)]!;
        look[cell * 3 + c]! += (255 - (255 - light) * shown) / (fine * fine);
      }
    }
  }
  return look;
}

/** How far two looks are from each other on average. */
const apart = (a: Look, b: Look): number => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

/** How well the light of two looks runs up and down together, from -1 to 1; 0 when one of them hardly changes. */
function inStep(a: Look, b: Look): number {
  const [ma, mb] = [a, b].map((look) => look.reduce((sum, v) => sum + v, 0) / look.length) as [number, number];
  let [ab, aa, bb] = [0, 0, 0];
  a.forEach((v, i) => {
    ab += (v - ma) * (b[i]! - mb);
    aa += (v - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  });
  const least = FLAT ** 2 * a.length;
  return aa < least || bb < least ? 0 : ab / Math.sqrt(aa * bb);
}
