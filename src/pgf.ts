/**
 * Reads Illustrator's native document text (PGF) into a scene. Everything the
 * artboard shows lives between %AI5_BeginLayer and %AI5_EndLayer; the lines
 * starting with %_ are editing data, except opacity masks and mesh nodes.
 */
import { readArtboards } from './artboards.js';
import { indexOfBytes, lineStartOf, sameBytes, toLatin } from './bytes.js';
import { fadeBy } from './fade.js';
import { foreignMeshes } from './foreign.js';
import { expandStops, type FileStop } from './gradient.js';
import { movePatches, PatchList } from './mesh.js';
import { meshSlopes, type GridPatch } from './meshflow.js';
import { OldText } from './oldtext.js';
import { patternMatrix, tileOf } from './pattern.js';
import { cmykToRgb, rgbToPress } from './press.js';
import type { Shrunk } from './sieve.js';
import { crossedBox, fromHexLines, pictureInBox, rasterBytes, storedPreview, tinted } from './pictures.js';
import { commented85 } from './ps/filters.js';
import type { Mesh } from './ps/meshes.js';
import { stencil, type Picture } from './ps/picture.js';
import { partOf, shownPart, type Part } from './reduce.js';
import { onEveryPlate, SpotList } from './spots.js';
import { TextDocument, type DocPaint, type DocRun } from './textdoc.js';
import {
  BLENDS,
  CLOSE,
  CURVE,
  Geometry,
  LINE,
  MOVE,
  boundsThrough,
  emptyBounds,
  include,
  mapPoint,
  measure,
  multiply,
  strokeReach,
  unite,
  type Blend,
  type Bounds,
  type Channels,
  type FontUse,
  type GroupNode,
  type ImageNode,
  type Layer,
  type Mask,
  type Matrix,
  type MeshNode,
  type Node,
  type Outline,
  type Paint,
  type PathNode,
  type Scene,
  type Stroke,
  type TextNode,
  type TextRun,
  type Tile,
  type TilesNode,
  type Tone,
  type Unsupported,
} from './scene.js';

const LF = 10;
const CR = 13;
const PERCENT = 37;
const UNDERSCORE = 95;
const COLON = 58;
const SEMICOLON = 59;
/** What a pattern's `\s` matches among the bytes of a line. */
const isSpace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || c === 160;

const NO_INK: Channels = [0, 0, 0, 0];
const MAX_DEPTH = 256;
/** How many symbols and patterns may hold one another, one inside the next. */
const MAX_DEFINING = 32;
/**
 * Operators that only matter for editing, or belong to text that is already counted. `XP` ends
 * an object a plug-in made, such as a tracing: what it made is ordinary art before it.
 */
const EDITING = new Set(['A', 'Ap', 'As', 'Ae', 'AE', 'Bc', 'D', 'i', 'Lb', 'LB', 'Ln', 'XP', 'XT', 'Xd', 'XG', 'X=', 'X+', 'X#', 'Xt', 'XD']);
const OPERATOR = /^(?:[A-Za-z*][A-Za-z*!]?|X[!#=+])$/;

/** A stop whose colour is settled only when a gradient is used, so unused swatches add no plates. */
type DefStop = Pick<FileStop, 'at' | 'middle' | 'alpha'> & { tone: () => Tone };
interface GradientDef {
  radial: boolean;
  stops: DefStop[];
}
interface GradientUse {
  def?: GradientDef;
  focus: [number, number];
  segments: Matrix[];
  whole?: Matrix;
  origin?: { x: number; y: number; angle: number; length: number };
  paints: boolean;
  /** The gradient is on the line of its path, not in its fill. */
  onLine: boolean;
}
/** What a path is painted with at the moment it is written. */
interface Paints {
  fill: Fill;
  line: Fill;
}
/** How a mesh writes its corner colours: plain amounts, or one amount for each ink of a list. */
interface MeshSpace {
  device: string;
  /** The inks of a list as mixes of the press inks, in the order their amounts come. */
  inks?: Channels[];
  /** The inks of the list that are not press inks. */
  named: { name: string; mix: Channels }[];
}
/** What the lines of a mesh hold: a corner, an anchor on a side (two kinds), the end of a patch, its place. */
const [LETTER_N, LETTER_A, LETTER_S, LETTER_E, LETTER_P] = [78, 65, 83, 69, 80];
const NO_SPACE: MeshSpace = { device: '', named: [] };
/** Exact, so a number read as digits over one of these is the number the text means. */
const POWERS_OF_TEN = Array.from({ length: 16 }, (_, i) => 10 ** i);

/**
 * The sides of a mesh patch, from corner 0 to 1, 1 to 2, 3 to 2 and 0 to 3. Corner i's first handle
 * points to corner i+1 and its second to corner i−1. `anchors` are kept as they are read: the file writes
 * those of facing sides in one direction, so on 3 to 2 they do not go round the patch.
 */
function patchEdges(corners: Float64Array, anchors: readonly number[][]): GridPatch['edges'] {
  const edge = (from: number, to: number, extra: readonly number[], onward: boolean) => {
    const [a, b] = [from * 8, to * 8];
    const h = a + (onward ? 2 : 5);
    const g = b + (onward ? 5 : 2);
    const points = [corners[a]!, corners[a + 1]!, corners[h]!, corners[h + 1]!];
    for (let i = 0; i < extra.length; i++) points.push(extra[i]!);
    points.push(corners[g]!, corners[g + 1]!, corners[b]!, corners[b + 1]!);
    return points;
  };
  const backwards = (points: number[]) => {
    const flipped: number[] = [];
    for (let i = points.length - 2; i >= 0; i -= 2) flipped.push(points[i]!, points[i + 1]!);
    return flipped;
  };
  const last = anchors[4]!.length ? backwards(edge(3, 0, anchors[4]!, true)) : edge(0, 3, anchors[0]!, false);
  return [edge(0, 1, anchors[1]!, true), edge(1, 2, anchors[2]!, true), edge(3, 2, anchors[3]!, false), last];
}

interface OpenGroup {
  node: GroupNode;
  /** How it was opened: a compound shape, a clip group or a plain one. */
  kind: '*u' | 'q' | 'u';
  hidden: boolean;
  /** The shape the group is cut to, when that shape is painted too. */
  shape?: PathNode;
}
interface PatternFill {
  kind: 'pattern';
  tile: Tile;
  matrix: Matrix;
}
/** A fill as the reader carries it: a paint, or a pattern, which the scene keeps as art of its own. */
type Fill = Paint | PatternFill;
/** Art that is kept once and set down wherever it is used. */
interface Shared {
  nodes: Node[];
  bounds: Bounds;
}
const BLACK: Paint = { kind: 'solid', color: [0, 0, 0, 1] };
/** The look that art starts with, before a line of it has been read. */
const AT_REST = {
  fill: BLACK,
  line: BLACK,
  fillOverprint: false,
  lineOverprint: false,
  width: 1,
  cap: 0,
  join: 0,
  miter: 10,
  dash: [] as number[],
  dashOffset: 0,
  evenOdd: false,
  blend: 'source-over' as Blend,
  opacity: 1,
  isolated: false,
  knockout: false as boolean | undefined,
  clipNext: false,
};

/** `shrunk`: the pictures in `data` that were averaged as it was unpacked. */
export function parsePgf(data: Uint8Array, shrunk?: ReadonlyMap<number, Shrunk>): Scene {
  return new PgfReader(data, shrunk).read();
}

class PgfReader {
  private pos = 0;
  /** Current line, as a byte range without its line break. */
  private from = 0;
  private to = 0;
  /** The numbers of the line being read, kept in one place: a design holds millions. Past `count` each reads as not a number. */
  private nums = new Float64Array(64).fill(NaN);
  private count = 0;
  private readonly strings: string[] = [];
  private op = '';

  private readonly geometry = new Geometry();
  private readonly gradients = new Map<string, GradientDef>();
  /** Swatches that are inks of their own. A gradient stop gives only a name, so it is looked up here. */
  private readonly spotNames = new Set<string>();
  private readonly spots = new SpotList();
  private readonly counts = { paths: 0, gradients: 0, meshes: 0, images: 0, masks: 0, texts: 0 };
  private readonly unsupported: Partial<Record<Unsupported, number>> = {};
  private readonly layers: Layer[] = [];
  private rgb = false;
  private setupEnd = 0;

  private readonly fonts: FontUse[] = [];
  private readonly textDocuments = new Map<string, TextDocument | undefined>();
  private readonly stylePaints = new Map<string, Fill>();
  private readonly meshSpaces = new Map<string, MeshSpace>();
  private styleFills?: Map<string, number>;
  /** Where the setup part defines each symbol or pattern, by the marker that starts one and then by name. */
  private readonly defined = new Map<string, Map<string, number>>();
  /** Symbols and tiles that were asked for. One without art is not in the file, or is still being read: it holds itself. */
  private readonly symbols = new Map<string, Shared | undefined>();
  private readonly patterns = new Map<string, Tile | undefined>();
  private readonly links: string[] = [];
  /** How many symbols and patterns are being read, one inside the other. */
  private defining = 0;
  /** Reading art that is written as editing data, with `%_` before each line. */
  private behind = false;
  /** Reading art that is not shown. Its text is stepped over, so its fonts are not asked for. */
  private unused = false;
  /** Runs of text that a pattern fills, which are read as if they were white. */
  private readonly patterned = new Map<TextRun, PatternFill>();
  private origin?: readonly [number, number] | null;

  // Graphics state. The file only writes changes, so it carries across items.
  private fill: Fill = BLACK;
  private line: Fill = BLACK;
  private fillOverprint = false;
  private lineOverprint = false;
  private width = 1;
  private cap = 0;
  private join = 0;
  private miter = 10;
  private dash: number[] = [];
  private dashOffset = 0;
  private evenOdd = false;
  private blend: Blend = 'source-over';
  private opacity = 1;
  private isolated = false;
  /** Nothing: as the group around it. */
  private knockout: boolean | undefined = false;
  private hidden = false;

  private pathVerb = 0;
  private pathCoord = 0;
  private x = 0;
  private y = 0;
  private clipNext = false;
  private cuts = false;
  private gradient?: GradientUse;
  /** Where new items go, and where they go once every group is closed. */
  private target: Node[] = [];
  private root: Node[] = [];
  private stack: OpenGroup[] = [];
  private compound?: { outlines: Outline[]; paint?: string; paints?: Paints; stroked: boolean; clip: boolean; depth: number };
  private last?: Node;

  constructor(
    private readonly b: Uint8Array,
    private readonly shrunk?: ReadonlyMap<number, Shrunk>,
  ) {}

  read(): Scene {
    const layered = lineStartOf(this.b, '%AI5_BeginLayer');
    // Before version 5 there were no layers: the art is one run after the setup.
    const setupEnd = layered >= 0 ? layered : lineStartOf(this.b, '%%EndSetup');
    this.setupEnd = setupEnd < 0 ? this.b.length : setupEnd;
    this.readSetup(this.setupEnd);
    // Every document closes with a trailer after its last layer. One that stops before it was cut off or damaged.
    let whole = false;
    if (setupEnd >= 0) {
      this.pos = setupEnd;
      if (layered < 0) {
        this.nextLine();
        whole = this.readLayer(true);
      }
      while (!whole && this.nextLine()) {
        if (this.starts('%AI5_BeginLayer')) this.readLayer();
        else whole = this.starts('%%PageTrailer') || this.starts('%%Trailer');
      }
    }
    this.geometry.trim();
    for (const layer of this.layers) layer.nodes.forEach(measure);
    const creator = /%%AI8_CreatorVersion:\s*([^\r\n]+)/.exec(toLatin(this.b.subarray(0, 4096)))?.[1];
    return {
      colorMode: this.rgb ? 'rgb' : 'cmyk',
      artboards: readArtboards(this.b, this.setupEnd),
      layers: this.layers,
      geometry: this.geometry,
      spots: this.spots.finish(),
      fonts: this.fonts,
      links: this.links,
      ...(creator && { creator: `Illustrator ${creator.trim()}` }),
      counts: this.counts,
      unsupported: this.unsupported,
      ...(!whole && { incomplete: true as const }),
    };
  }

  // Lines and tokens

  private ends(text: string): boolean {
    const at = this.to - text.length;
    if (at < this.from) return false;
    for (let i = 0; i < text.length; i++) if (this.b[at + i] !== text.charCodeAt(i)) return false;
    return true;
  }
  /** Reads the numbers between the square brackets of the current line into `nums`, and gives how many there are. */
  private listed(): number {
    const b = this.b;
    const end = this.to;
    let nums = this.nums;
    let n = 0;
    let i = this.from;
    while (i < end && b[i] !== 91) i++;
    for (i++; i < end && b[i] !== 93;) {
      const start = i;
      const negative = b[i] === 45;
      if (negative) i++;
      const first = i;
      let whole = 0;
      for (let c = b[i]! - 48; i < end && c >= 0 && c <= 9; c = b[++i]! - 48) whole = whole * 10 + c;
      let digits = i - first;
      let decimals = 0;
      if (i < end && b[i] === 46) {
        const point = ++i;
        for (let c = b[i]! - 48; i < end && c >= 0 && c <= 9; c = b[++i]! - 48) whole = whole * 10 + c;
        decimals = i - point;
        digits += decimals;
      }
      let value = NaN;
      if (digits > 0 && digits < 16 && (i >= end || b[i]! <= 32 || b[i] === 93)) value = (negative ? -whole : whole) / POWERS_OF_TEN[decimals]!;
      else {
        // Written another way, as with an exponent: the platform reads it.
        while (i < end && b[i]! > 32 && b[i] !== 93) i++;
        if (i > start) value = Number(toLatin(b.subarray(start, i)));
      }
      if (!Number.isNaN(value)) {
        if (n === nums.length) nums = this.moreNumbers();
        nums[n++] = value;
      }
      while (i < end && b[i]! <= 32) i++;
    }
    this.endNumbers(n);
    return n;
  }

  private moreNumbers(): Float64Array<ArrayBuffer> {
    const larger = new Float64Array(this.nums.length * 2).fill(NaN);
    larger.set(this.nums);
    return (this.nums = larger);
  }
  /** Sets how many numbers the line has, and wipes what an earlier line left past them. */
  private endNumbers(count: number): void {
    for (let i = count; i < this.count; i++) this.nums[i] = NaN;
    this.count = count;
  }
  /** The line's numbers as a list, for what takes however many there are. */
  private numbers(): number[] {
    const list: number[] = [];
    for (let i = 0; i < this.count; i++) list.push(this.nums[i]!);
    return list;
  }
  private num(at: number, missing: number): number {
    return at < this.count ? this.nums[at]! : missing;
  }

  private nextLine(): boolean {
    const b = this.b;
    while (this.pos < b.length && (b[this.pos] === LF || b[this.pos] === CR)) this.pos++;
    if (this.pos >= b.length) return false;
    this.from = this.pos;
    let i = this.pos;
    while (i < b.length && b[i] !== LF && b[i] !== CR) i++;
    this.to = i;
    this.pos = i;
    return true;
  }

  /** The next line of the art being read, without the mark of editing data. */
  private nextArtLine(): boolean {
    const more = this.nextLine();
    if (more && this.behind && this.starts('%_')) this.from += 2;
    return more;
  }

  private starts(text: string, at = this.from): boolean {
    if (at + text.length > this.to) return false;
    for (let i = 0; i < text.length; i++) if (this.b[at + i] !== text.charCodeAt(i)) return false;
    return true;
  }

  private text(): string {
    return toLatin(this.b.subarray(this.from, this.to));
  }

  /** Splits the line into numbers, strings and its last bare word, the operator. */
  private split(at: number): void {
    const { b, strings } = this;
    let nums = this.nums;
    let n = 0;
    if (strings.length) strings.length = 0;
    this.op = '';
    const end = this.to;
    let i = at;
    while (i < end) {
      const c = b[i]!;
      if (c <= 32 || c === 91 || c === 93 || c === 60 || c === 62) {
        i++;
      } else if (c === 45 || c === 46 || c === 43 || (c >= 48 && c <= 57)) {
        const negative = c === 45;
        if (negative || c === 43) i++;
        let v = 0;
        for (let d = b[i]! - 48; i < end && d >= 0 && d <= 9; d = b[++i]! - 48) v = v * 10 + d;
        if (i < end && b[i] === 46) {
          const point = ++i;
          let digits = v;
          for (let d = b[i]! - 48; i < end && d >= 0 && d <= 9; d = b[++i]! - 48) digits = digits * 10 + d;
          let places = i - point;
          if (places > 15) {
            // More places than a number holds: the first fifteen are read.
            places = 15;
            digits = v;
            for (let k = point; k < point + 15; k++) digits = digits * 10 + b[k]! - 48;
          }
          v = digits / POWERS_OF_TEN[places]!;
        }
        if (i < end && (b[i] === 101 || b[i] === 69)) {
          const from = ++i;
          while (i < end && b[i]! > 32) i++;
          v *= 10 ** Number(toLatin(b.subarray(from, i)));
        }
        if (n === nums.length) nums = this.moreNumbers();
        nums[n++] = negative ? -v : v;
      } else if (c === 40) {
        let depth = 1;
        let j = i + 1;
        for (; j < b.length && depth; j++) {
          if (b[j] === 92) j++;
          else if (b[j] === 40) depth++;
          else if (b[j] === 41) depth--;
        }
        strings.push(toLatin(b.subarray(i + 1, j - 1)));
        i = j;
      } else {
        const from = i;
        while (i < end && b[i]! > 32 && b[i] !== 91 && b[i] !== 93 && b[i] !== 40) i++;
        const length = i - from;
        this.op = length === 1 ? String.fromCharCode(c) : length === 2 ? String.fromCharCode(c, b[from + 1]!) : toLatin(b.subarray(from, i));
      }
    }
    if (i > this.pos) this.pos = i;
    this.endNumbers(n);
  }

  // Setup: gradients and document facts

  private readSetup(end: number): void {
    // The header's custom colours also list swatches that are only mixes, so the swatches themselves decide.
    const from = Math.max(0, indexOfBytes(this.b, '%AI5_BeginPalette', 0, end));
    const to = from ? indexOfBytes(this.b, '%AI5_EndPalette', from, end) : -1;
    const swatches = toLatin(this.b.subarray(from, to < 0 ? Math.min(end, from + (1 << 20)) : to));
    for (const m of swatches.matchAll(/\(((?:[^()\\]|\\.)*)\)[-\d. ]+ (?:x|Xx)(?=[\r\n]|$)/g)) this.spotNames.add(m[1]!);
    this.rgb = indexOfBytes(this.b, '%AI9_ColorModel: 1', 0, Math.min(end, 1 << 20)) >= 0;
    for (let at = indexOfBytes(this.b, '%AI5_BeginGradient:', 0, end); at >= 0; at = indexOfBytes(this.b, '%AI5_BeginGradient:', this.pos, end)) {
      this.pos = at;
      this.nextLine();
      const def: GradientDef = { radial: false, stops: [] };
      // Stops as versions before 9 wrote them, which later versions repeat beside their own for old readers.
      const older: DefStop[] = [];
      let name = '';
      while (this.nextLine() && !this.starts('%AI5_EndGradient')) {
        const last = this.b[this.to - 1];
        if (last === 100 && this.b[this.from] === 40) {
          this.split(this.from);
          if (this.op !== 'Bd') continue;
          name = this.strings[0] ?? '';
          def.radial = this.nums[0] === 1;
          continue;
        }
        // `… %_BS` since version 9. Before: `%_… Bs` in version 8, `… %_Bs` in versions 5 to 7.
        const own = last === 83 && this.starts('%_BS', this.to - 4);
        const hidden = this.starts('%_');
        if (!own && !(last === 115 && this.starts('Bs', this.to - 2))) continue;
        const to = this.to;
        this.to -= own || this.starts('%_Bs', this.to - 4) ? 4 : 2;
        this.split(this.from + (hidden ? 2 : 0));
        this.to = to;
        const stop = this.stop(this.numbers(), this.strings[0]);
        if (stop) (own ? def.stops : older).push(stop);
      }
      if (!def.stops.length) def.stops = older;
      if (name && def.stops.length) this.gradients.set(name, def);
    }
  }

  /**
   * `components… type opacity 6 midpoint position`, or before opacity existed
   * `components… type midpoint position`. Types 3 and 4 are named colours, written as `named` reads them.
   */
  private stop(n: readonly number[], name?: string): DefStop | undefined {
    const at = n.at(-1);
    const middle = n.at(-2);
    const translucent = n.at(-3) === 6;
    const alpha = translucent ? n.at(-4) : 1;
    const type = translucent ? n.at(-5) : n.at(-3);
    if (at === undefined || middle === undefined || alpha === undefined || type === undefined) return undefined;
    const c = n.slice(0, translucent ? -5 : -3);
    let tone: () => Tone;
    if (type === 0) tone = () => ({ color: this.grey(c[0] ?? 0) });
    else if (type === 2 && c.length >= 7) tone = () => ({ color: this.process(c, c.slice(4)) });
    else if (name !== undefined || type >= 3) tone = () => this.named(c, name, this.spotNames.has(name ?? ''));
    else tone = () => ({ color: this.process(c) });
    return { at, middle, alpha, tone };
  }

  // Colours, normalised to the document's own mode

  private process(cmyk: readonly number[], rgb?: readonly number[]): Channels {
    const [c = 0, m = 0, y = 0, k = 0] = cmyk;
    if (!this.rgb) return [c, m, y, k];
    if (rgb && rgb.length >= 3) return [rgb[0]!, rgb[1]!, rgb[2]!, 0];
    const [r, g, b] = cmykToRgb([c, m, y, k]);
    return [r / 255, g / 255, b / 255, 0];
  }
  private grey(g: number): Channels {
    return this.rgb ? [g, g, g, 0] : [0, 0, 0, 1 - g];
  }
  /**
   * Named colours: `c m y k [r g b] (name) tint [type]`, where tint 0 is the full colour and type 1
   * means the RGB values are the true ones. An ink goes on a plate of its own; a swatch that is
   * only a mix, or any named colour in an RGB document, becomes that mix.
   */
  private named(n: readonly number[], name = '', ink: boolean): Tone {
    const long = n.length >= 9;
    const amount = 1 - Math.max(0, Math.min(1, (long ? n[7] : n[4]) ?? 0));
    if (onEveryPlate(name)) return this.rgb ? { color: this.grey(1 - amount) } : this.spots.everyPlate(amount);
    const full = this.process(n, long && n[8] === 1 ? n.slice(4, 7) : undefined);
    const paper = this.rgb ? 1 : 0;
    const mix = { color: full.map((v, i) => (this.rgb && i === 3 ? 0 : paper + (v - paper) * amount)) as unknown as Channels };
    if (!ink) return mix;
    const plate = this.spots.use(name, () => full);
    if (this.rgb) return mix;
    if (plate === undefined) {
      this.warn('named-ink');
      return mix;
    }
    return { color: NO_INK, spots: [[plate, amount]] };
  }
  private warn(kind: Unsupported): void {
    this.unsupported[kind] = (this.unsupported[kind] ?? 0) + 1;
  }

  // Artwork

  /**
   * Reads one layer. `bare`: the art of a document from before layers, which runs on to the
   * trailer; the answer is then whether the trailer was there.
   */
  private readLayer(bare = false): boolean {
    const layer: Layer = { name: `Layer ${this.layers.length + 1}`, visible: true, locked: false, color: '#4f80ff', nodes: [] };
    this.target = this.root = layer.nodes;
    this.stack = [];
    this.hidden = false;
    this.last = undefined;
    let nested = 0;
    const parents: Node[][] = [];
    /** The group that each open sublayer is, the innermost last. */
    const sublayers: GroupNode[] = [];
    let own: Pick<GroupNode, 'opacity' | 'blend' | 'isolated' | 'knockout'> | undefined;
    let trailer = false;
    while (!trailer && this.nextLine()) {
      if (this.b[this.from] === PERCENT) {
        if (bare && (this.starts('%%PageTrailer') || this.starts('%%Trailer'))) trailer = true;
        else if (this.starts('%AI5_EndLayer')) {
          if (nested-- === 0) break;
          sublayers.pop();
          this.target = this.root = parents.pop() ?? layer.nodes;
        } else if (this.starts('%AI5_BeginLayer')) {
          // A sublayer behaves like a group of its parent.
          nested++;
          parents.push(this.root);
          this.last = undefined;
        } else this.comment();
        continue;
      }
      this.split(this.from);
      if (this.op === 'Lb') {
        const n = this.numbers();
        if (nested === 0) {
          layer.visible = n[0] === 1;
          layer.locked = n[2] === 0;
          layer.color = `#${[n[8], n[9], n[10]]
            .map((v) =>
              Math.max(0, Math.min(255, v ?? 0))
                .toString(16)
                .padStart(2, '0'),
            )
            .join('')}`;
        } else {
          const group = this.newGroup();
          sublayers.push(group);
          if (n[0] === 1) this.target.push(group);
          this.target = this.root = group.children;
        }
      } else if (this.op === 'Ln') {
        if (nested === 0) layer.name = this.strings[0] ?? layer.name;
      } else if (this.op === 'XW' && this.num(0, 0) === 7) {
        // 7: the layer that ends here carries the current look, as a group would.
        const look = { opacity: this.opacity, blend: this.blend, ...this.groupLook() };
        const sublayer = sublayers.at(-1);
        if (sublayer) Object.assign(sublayer, look);
        else own = look;
      } else this.run();
    }
    // A layer has no look of its own in the scene, so one that has it becomes a single group.
    if (own && (own.opacity < 1 || own.blend !== 'source-over' || own.knockout)) layer.nodes = [{ ...this.newGroup(), children: layer.nodes, ...own }];
    // Bare art that holds nothing is no layer: a file cut off before its art has none.
    if (!bare || layer.nodes.length) this.layers.push(layer);
    return trailer;
  }

  /** A comment that starts at `at`: past the `%_` in front of every line of art that is kept as editing data. */
  private comment(at = this.from): void {
    if (this.b[at + 1] === UNDERSCORE) {
      if (this.starts('/ArtDictionary', at + 2)) this.readDictionary();
      // A picture kept for editing only, such as the one a tracing was made from: stepped over, bytes and all.
      else if (this.starts('%AI5_BeginRaster', at + 2)) this.readRaster(false);
    } else if (this.starts('%AI5_BeginRaster', at)) this.readRaster(true);
    else if (this.starts('%AI5_BeginPlace', at)) this.readLinked();
    else if (this.starts('%AI17_Alternate_Content', at)) this.skipTo('%AI17_End_Versioned_Content');
    else if (this.starts('%AI5_Begin', at) && !this.starts('%AI5_BeginLayer', at)) {
      const name = toLatin(this.b.subarray(at + '%AI5_Begin'.length, this.to)).split(/[:\s]/)[0]!;
      if (['Gradient', 'Palette'].includes(name)) this.skipTo(`%AI5_End${name}`);
    }
  }
  private skipTo(marker: string): void {
    const at = indexOfBytes(this.b, marker, this.pos);
    if (at < 0) return;
    this.pos = at;
    this.nextLine();
  }

  private newGroup(): GroupNode {
    return { type: 'group', children: [], bounds: emptyBounds(), opacity: 1, blend: 'source-over', isolated: false };
  }

  private open(kind: OpenGroup['kind']): void {
    if (this.stack.length > MAX_DEPTH) {
      // Only damage does this. What comes after it is not the design any more.
      this.pos = this.b.length;
      return;
    }
    if (kind === '*u' && !this.compound) this.compound = { outlines: [], stroked: false, clip: false, depth: this.stack.length };
    const node = this.newGroup();
    if (!this.hidden && !this.compound) this.target.push(node);
    this.stack.push({ node, kind, hidden: this.hidden });
    this.target = node.children;
    this.last = undefined;
  }

  private close(): void {
    const top = this.stack.pop();
    if (!top) return;
    this.target = this.stack.at(-1)?.node.children ?? this.root;
    this.last = top.node;
    if (top.shape) this.paintAround(top.node, top.shape);
    if (this.compound && this.stack.length === this.compound.depth) {
      const { outlines, paint = 'n', paints, stroked, clip } = this.compound;
      this.compound = undefined;
      this.last = undefined;
      if (outlines.length) this.finish(outlines, paint, clip, top.hidden, paints);
      if (stroked) this.endGradient(1);
    }
    this.hidden = top.hidden;
  }
  /**
   * A shape that cuts its group and is painted as well: its fill lies under what the group holds
   * and its line over it. The line is whole, where the cut would leave only its inner half.
   */
  private paintAround(group: GroupNode, shape: PathNode): void {
    const { stroke, fill, ...plain } = shape;
    if (fill) group.children.unshift({ ...plain, fill, bounds: this.geometry.bounds(shape.outlines) });
    if (!stroke) return;
    const { clip, children } = group;
    delete group.clip;
    group.children = [
      { ...this.newGroup(), children, ...(clip && { clip }) },
      { ...plain, stroke },
    ];
  }

  /** Runs the operator the line was split into. */
  private run(): void {
    const n = this.nums;
    const g = this.geometry;
    // `H` leaves an outline open. With no outline, in front of text, it marks the text as what its group is cut to.
    const cuts = this.cuts;
    this.cuts = false;
    switch (this.op) {
      case 'c':
      case 'C':
        g.add(CURVE, n[0]!, n[1]!, n[2]!, n[3]!, n[4]!, n[5]!);
        this.x = n[4]!;
        this.y = n[5]!;
        break;
      case 'l':
      case 'L':
        g.add(LINE, n[0]!, n[1]!);
        this.x = n[0]!;
        this.y = n[1]!;
        break;
      case 'v':
      case 'V':
        g.add(CURVE, this.x, this.y, n[0]!, n[1]!, n[2]!, n[3]!);
        this.x = n[2]!;
        this.y = n[3]!;
        break;
      case 'y':
      case 'Y':
        g.add(CURVE, n[0]!, n[1]!, n[2]!, n[3]!, n[2]!, n[3]!);
        this.x = n[2]!;
        this.y = n[3]!;
        break;
      case 'm':
        g.add(MOVE, n[0]!, n[1]!);
        this.x = n[0]!;
        this.y = n[1]!;
        break;
      case 'f':
      case 'F':
      case 's':
      case 'S':
      case 'b':
      case 'B':
      case 'n':
      case 'N':
        this.paint(this.op);
        break;
      case 'h':
        break;
      case 'H':
        this.cuts = g.verbCount === this.pathVerb;
        break;
      case 'W':
        this.clipNext = true;
        break;
      case '*':
        // A guide: its outline is never printed.
        this.pathVerb = g.verbCount;
        this.pathCoord = g.coordCount;
        break;
      case '*u':
      case 'u':
      case 'q':
        this.open(this.op);
        break;
      case '*U':
      case 'U':
      case 'Q':
        this.close();
        break;
      case 'g':
        this.fill = { kind: 'solid', color: this.grey(n[0]!) };
        break;
      case 'G':
        this.line = { kind: 'solid', color: this.grey(n[0]!) };
        break;
      case 'k':
        this.fill = { kind: 'solid', color: this.process(this.numbers()) };
        break;
      case 'K':
        this.line = { kind: 'solid', color: this.process(this.numbers()) };
        break;
      case 'Xa':
        this.fill = { kind: 'solid', color: this.anyRgb(this.numbers()) };
        break;
      case 'XA':
        this.line = { kind: 'solid', color: this.anyRgb(this.numbers()) };
        break;
      case 'x':
      case 'Xx':
        this.fill = { kind: 'solid', ...this.named(this.numbers(), this.strings[0], true) };
        break;
      case 'X':
      case 'XX':
        this.line = { kind: 'solid', ...this.named(this.numbers(), this.strings[0], true) };
        break;
      case 'Xk':
        this.fill = { kind: 'solid', ...this.named(this.numbers(), this.strings[0], false) };
        break;
      case 'XK':
        this.line = { kind: 'solid', ...this.named(this.numbers(), this.strings[0], false) };
        break;
      case 'Xs':
      case 'Xz':
        this.fill = { kind: 'solid', ...this.named(this.numbers(), '[Registration]', false) };
        break;
      case 'XS':
      case 'XZ':
        this.line = { kind: 'solid', ...this.named(this.numbers(), '[Registration]', false) };
        break;
      case 'p':
        this.fill = this.patternFill() ?? { kind: 'solid', color: this.grey(0.8) };
        break;
      case 'P':
        this.line = this.patternFill() ?? { kind: 'solid', color: this.grey(0.8) };
        break;
      case 'O':
        this.fillOverprint = n[0] === 1;
        break;
      case 'R':
        this.lineOverprint = n[0] === 1;
        break;
      case 'XR':
        this.evenOdd = n[0] === 1;
        break;
      case 'Xy':
        this.blend = BLENDS[n[0]!] ?? 'source-over';
        this.opacity = this.num(1, 1);
        this.isolated = n[2] === 1;
        // 0 off, 1 on, 2 as the group around it.
        this.knockout = n[3] === 2 ? undefined : n[3] === 1;
        break;
      case 'Xw':
        this.hidden = n[0] === 1;
        break;
      case 'XW':
        // 6: the item before this carries the current look; 9: it has none of its own; 7: see `readLayer`.
        if (n[0] === 6 && this.last) {
          this.last.opacity = this.opacity;
          this.last.blend = this.blend;
          if (this.last.type === 'group') Object.assign(this.last, this.groupLook());
        }
        break;
      case 'Bb':
        // `1 Bb` puts the gradient on the line.
        this.gradient = { focus: [0, 0], segments: [], paints: false, onLine: n[0] === 1 };
        break;
      case 'Bh':
        if (this.gradient) {
          // Counterclockwise on the page; the matrix of a radial blend turns its circle upside down.
          const angle = (this.num(2, 0) * Math.PI) / 180;
          const reach = Math.min(0.999, this.num(3, 0));
          this.gradient.focus = [Math.cos(angle) * reach, -Math.sin(angle) * reach];
        }
        break;
      case 'Bg':
        if (this.gradient) {
          this.gradient.def = this.gradients.get(this.strings[0] ?? '');
          this.gradient.paints = n[0] !== 2;
          this.gradient.origin = { x: this.num(1, 0), y: this.num(2, 0), angle: this.num(3, 0), length: this.num(4, 1) };
        }
        break;
      case 'Bm':
        this.gradient?.segments.push(this.numbers().slice(0, 6) as unknown as Matrix);
        break;
      case 'Xm':
        if (this.gradient) this.gradient.whole = this.numbers().slice(0, 6) as unknown as Matrix;
        break;
      case 'BB':
        this.gradient = undefined;
        this.endGradient(this.num(0, 0));
        break;
      case 'X!':
        if (/^(?:%_)?\/Mesh /.test(this.text())) this.readMesh();
        break;
      case ':':
        if (this.starts('/AI11Text', this.from + (this.behind && this.starts('%_') ? 2 : 0))) this.readText(cuts);
        else if (this.ends('/SymbolInstance :')) this.readInstance();
        else if (this.ends('/ForeignObject :')) this.readForeign();
        break;
      case 'To':
        this.readOldText(this.num(0, 0), cuts);
        break;
      case 'j':
      case 'J':
      case 'w':
      case 'M':
      case 'd':
        this.strokeState();
        break;
      default:
        if (!EDITING.has(this.op) && OPERATOR.test(this.op) && !this.op.startsWith('T')) this.warn('instruction');
    }
  }

  /** What only a group can be told: to blend apart from what is under it, and to knock out within. */
  private groupLook(): Pick<GroupNode, 'isolated' | 'knockout'> {
    return { isolated: this.isolated, ...(this.knockout !== undefined && { knockout: this.knockout }) };
  }

  private anyRgb(n: readonly number[]): Channels {
    const rgb = n.slice(-3);
    if (this.rgb) return [rgb[0]!, rgb[1]!, rgb[2]!, 0];
    return n.length >= 7 ? this.process(n) : rgbToPress(rgb);
  }
  /** `0 J 0 j 1 w 10 M []0 d` arrives as one line, so its operators are re-read in order. */
  private strokeState(): void {
    const line = this.text();
    const values = (re: RegExp) => re.exec(line)?.[1];
    const read = (re: RegExp, set: (v: number) => void) => {
      const v = values(re);
      if (v !== undefined) set(Number(v));
    };
    read(/([-\d.]+) J\b/, (v) => (this.cap = v));
    read(/([-\d.]+) j\b/, (v) => (this.join = v));
    read(/([-\d.e]+) w\b/, (v) => (this.width = v));
    read(/([-\d.]+) M\b/, (v) => (this.miter = v));
    const dash = /\[([^\]]*)\]\s*([-\d.]+) d\b/.exec(line);
    if (dash) {
      this.dash = dash[1]!.trim() ? dash[1]!.trim().split(/\s+/).map(Number) : [];
      this.dashOffset = Number(dash[2]);
    }
  }

  private paint(op: string): void {
    const g = this.geometry;
    if (g.verbCount === this.pathVerb) {
      this.clipNext = false;
      return;
    }
    if (op === 'f' || op === 's' || op === 'b' || op === 'n') g.add(CLOSE);
    const outline: Outline = { from: this.pathVerb, to: g.verbCount, coords: this.pathCoord };
    const clip = this.clipNext;
    this.clipNext = false;
    if (this.compound) {
      this.pathVerb = g.verbCount;
      this.pathCoord = g.coordCount;
      this.compound.outlines.push(outline);
      // Every piece is written with a paint, but only the last one's counts.
      this.compound.paint = op;
      this.compound.paints = this.paints();
      this.compound.clip ||= clip;
      return;
    }
    this.finish([outline], op, clip, this.hidden);
    this.pathVerb = g.verbCount;
    this.pathCoord = g.coordCount;
  }

  private paints(): Paints {
    const blend = this.gradientPaint();
    return this.gradient?.onLine ? { fill: this.fill, line: blend ?? this.line } : { fill: blend ?? this.fill, line: this.line };
  }

  private finish(outlines: Outline[], op: string, clip: boolean, hidden: boolean, { fill: paint, line }: Paints = this.paints()): void {
    const bounds = this.geometry.bounds(outlines);
    // The shape that cuts a clip group may lie in plain groups of its own inside it.
    const group = clip ? (this.stack.findLast(({ kind }) => kind === 'q') ?? this.stack.at(-1)) : undefined;
    if (group) group.node.clip = { outlines, evenOdd: this.evenOdd, bounds };
    const kind = op.toLowerCase();
    const fill = kind === 'f' || kind === 'b' ? paint : undefined;
    const stroke = kind === 's' || kind === 'b' ? line : undefined;
    if (fill?.kind === 'pattern' || stroke?.kind === 'pattern') {
      this.tiled(outlines, bounds, fill, stroke, hidden);
      return;
    }
    const node: PathNode = {
      type: 'path',
      outlines,
      bounds,
      evenOdd: this.evenOdd,
      fillOverprint: this.fillOverprint,
      opacity: this.opacity,
      blend: this.blend,
      ...(fill && { fill }),
    };
    this.last = node;
    if (stroke) this.addStroke(node, stroke);
    if (hidden || (kind === 'n' && !this.gradient)) return;
    this.counts.paths++;
    if ((fill && fill.kind !== 'solid') || (node.stroke && node.stroke.paint.kind !== 'solid')) this.counts.gradients++;
    // A painted shape that cuts its group is put in its place when the group closes.
    if (group) group.shape = node;
    else this.target.push(node);
  }

  /**
   * A shape with a pattern in its fill, on its line, or both. A pattern is art, not a paint: its
   * tiles are cut to the shape for a fill, and shown through the line for a line.
   */
  private tiled(outlines: Outline[], bounds: Bounds, fill: Fill | undefined, stroke: Fill | undefined, hidden: boolean): void {
    const shape = (): PathNode => ({
      type: 'path',
      outlines,
      bounds,
      evenOdd: this.evenOdd,
      fillOverprint: this.fillOverprint,
      opacity: 1,
      blend: 'source-over',
    });
    const tiles = ({ tile, matrix }: PatternFill, over: Bounds): TilesNode => ({ type: 'tiles', tile, matrix, bounds: over, opacity: 1, blend: 'source-over' });
    const pieces: Node[] = [];
    if (fill?.kind === 'pattern')
      pieces.push({ ...this.newGroup(), children: [tiles(fill, bounds)], clip: { outlines, evenOdd: this.evenOdd, bounds }, bounds });
    else if (fill) pieces.push({ ...shape(), fill });
    if (stroke) {
      const line = shape();
      this.addStroke(line, stroke.kind === 'pattern' ? { kind: 'solid', color: this.grey(1) } : stroke);
      if (stroke.kind !== 'pattern') pieces.push(line);
      // The line in paper white is the mask: the tiles show where it runs.
      else
        pieces.push({
          ...this.newGroup(),
          children: [tiles(stroke, line.bounds)],
          mask: { nodes: [line], clipping: true, inverted: false },
          bounds: line.bounds,
        });
    }
    const node = pieces.length === 1 ? pieces[0]! : { ...this.newGroup(), children: pieces, bounds: pieces.at(-1)!.bounds };
    node.opacity = this.opacity;
    node.blend = this.blend;
    this.last = node;
    if (hidden) return;
    this.counts.paths++;
    this.target.push(node);
  }

  /** `(name) px py sx sy angle rf r k ka [a b c d tx ty] p`. Nothing when the pattern is not in the file, which is counted. */
  private patternFill(): PatternFill | undefined {
    const name = this.strings[0];
    const placed = patternMatrix(this.numbers());
    const tile = name === undefined || !placed ? undefined : this.pattern(name);
    if (!tile || !placed || placed.odd) this.warn('pattern');
    // The corner of the tile's box is what the numbers place, wherever the box lies in the tile's own space.
    return tile && placed && { kind: 'pattern', tile, matrix: this.inOwn(multiply([1, 0, 0, 1, -tile.box[0], -tile.box[1]], placed.matrix)) };
  }

  private pattern(name: string): Tile | undefined {
    if (this.patterns.has(name)) return this.patterns.get(name);
    this.patterns.set(name, undefined);
    const at = this.definitions('%AI3_BeginPattern:').get(name);
    if (at === undefined) return undefined;
    let box: Bounds = [0, 0, 0, 0];
    const nodes = this.apart(at, () => {
      // `(name) llx lly urx ury`, then the tile's art as editing data.
      this.nextLine();
      this.split(this.from);
      box = [this.num(0, 0), this.num(1, 0), this.num(2, 0), this.num(3, 0)];
      return this.readArt(true);
    });
    const tile = nodes && tileOf(nodes, box, this.geometry);
    this.pathStart();
    this.patterns.set(name, tile);
    return tile;
  }

  // Symbols

  /**
   * A symbol set down: `(name) /SymbolRef ,` and `a b c d e f /RTransformMatrix`, up to the `;` that
   * closes it. Its look follows it, as with a group.
   */
  private readInstance(): void {
    let name: string | undefined;
    let placed: Matrix | undefined;
    while (this.nextLine()) {
      const at = this.from + (this.starts('%_') ? 2 : 0);
      if (this.b[at] === SEMICOLON) break;
      this.split(at);
      if (this.op === '/RTransformMatrix' && this.count >= 6) placed = this.numbers().slice(0, 6) as unknown as Matrix;
      else if (this.ends('/SymbolRef ,')) name = this.strings[0];
    }
    const matrix = placed && this.inOwn(placed);
    const art = name === undefined || !matrix ? undefined : this.symbol(name);
    this.last = undefined;
    if (!art || !matrix) {
      this.warn('symbol');
      return;
    }
    const node: GroupNode = { ...this.newGroup(), children: art.nodes, matrix, bounds: boundsThrough(matrix, art.bounds) };
    this.last = node;
    if (!this.hidden) this.target.push(node);
  }

  /**
   * Inside a symbol or a pattern only outlines are written in the space of that symbol or pattern.
   * All that is placed by a matrix or by points of its own (another symbol, a blend, a picture, a
   * mesh, text) is written as if it sat on the page. This is the way back: Illustrator's canvas
   * has its y down, and the artwork's origin lies on it at `/RulerOrigin`. Nothing outside a definition.
   */
  private toOwn(): Matrix | undefined {
    if (!this.defining) return undefined;
    const origin = this.rulerOrigin();
    // Without the origin it stays where it is written, which is not where it belongs.
    if (!origin) this.warn('symbol');
    return origin && [1, 0, 0, -1, origin[0], origin[1]];
  }
  private inOwn(m: Matrix): Matrix {
    const own = this.toOwn();
    return own ? multiply(m, own) : m;
  }

  /** Where the artwork's origin lies on Illustrator's own canvas, written once after the first text document. */
  private rulerOrigin(): readonly [number, number] | undefined {
    if (this.origin === undefined) {
      const at = indexOfBytes(this.b, '/RulerOrigin', 0, this.setupEnd);
      const found = at < 0 ? null : /([-\d.]+)\s+([-\d.]+)\s*$/.exec(toLatin(this.b.subarray(Math.max(0, at - 80), at)));
      this.origin = found ? [Number(found[1]), Number(found[2])] : null;
    }
    return this.origin ?? undefined;
  }

  private symbol(name: string): Shared | undefined {
    if (this.symbols.has(name)) return this.symbols.get(name);
    this.symbols.set(name, undefined);
    const at = this.definitions('_BeginSymbol').get(name);
    const nodes = at === undefined ? undefined : this.apart(at, () => this.readArt(false, '%AI10_EndSymbol'));
    if (!nodes) return undefined;
    const bounds = emptyBounds();
    for (const node of nodes) unite(bounds, measure(node));
    const shared: Shared = { nodes, bounds };
    this.symbols.set(name, shared);
    return shared;
  }

  /**
   * Where each definition that `marker` starts is written, by name: for a pattern the line with
   * its name and box, for a symbol the line after its name. Looked up when the first one is used.
   */
  private definitions(marker: string): Map<string, number> {
    let found = this.defined.get(marker);
    if (found) return found;
    this.defined.set(marker, (found = new Map()));
    const { b, pos } = this;
    const symbols = marker === '_BeginSymbol';
    for (let at = indexOfBytes(b, marker, 0, this.setupEnd); at >= 0; at = indexOfBytes(b, marker, at + 1, this.setupEnd)) {
      this.pos = at + marker.length;
      // `%AI24_BeginSymbolList` is a list of names, not a symbol.
      if (symbols ? b[this.pos] !== CR && b[this.pos] !== LF : !this.nextLine()) continue;
      if (!this.nextLine()) break;
      this.split(this.from);
      const name = this.strings[0];
      if (name !== undefined && !found.has(name)) found.set(name, symbols ? this.to : this.from);
    }
    this.pos = pos;
    return found;
  }

  /**
   * Reads art that is kept apart from the layers, from `at`, with a look of its own: the
   * artwork's look is as it was afterwards. Nothing when too many hold one another.
   */
  private apart(at: number, read: () => Node[]): Node[] | undefined {
    if (this.defining >= MAX_DEFINING) return undefined;
    const kept = {
      pos: this.pos,
      fill: this.fill,
      line: this.line,
      fillOverprint: this.fillOverprint,
      lineOverprint: this.lineOverprint,
      width: this.width,
      cap: this.cap,
      join: this.join,
      miter: this.miter,
      dash: this.dash,
      dashOffset: this.dashOffset,
      evenOdd: this.evenOdd,
      blend: this.blend,
      opacity: this.opacity,
      isolated: this.isolated,
      knockout: this.knockout,
      clipNext: this.clipNext,
    };
    Object.assign(this, AT_REST, { pos: at });
    this.pathStart();
    this.defining++;
    try {
      return read();
    } finally {
      this.defining--;
      Object.assign(this, kept);
      this.pathStart();
    }
  }
  /** The next outline starts with what is added from here on. */
  private pathStart(): void {
    this.pathVerb = this.geometry.verbCount;
    this.pathCoord = this.geometry.coordCount;
  }

  /** A line in this paint, as wide, dashed and joined as the file says at this point. */
  private stroke(paint: Paint): Stroke {
    return {
      paint,
      width: this.width,
      cap: this.cap,
      join: this.join,
      miter: this.miter,
      dash: this.dash,
      dashOffset: this.dashOffset,
      overprint: this.lineOverprint,
    };
  }
  private addStroke(node: PathNode, paint: Paint): void {
    node.stroke = this.stroke(paint);
    const reach = strokeReach(node.stroke);
    const [l, b, r, t] = node.bounds;
    node.bounds = [l - reach, b - reach, r + reach, t + reach];
  }

  private endGradient(mode: number): void {
    if (this.compound) this.compound.stroked ||= mode > 0;
    const node = this.last;
    if (node?.type !== 'path' || mode === 0 || node.stroke) return;
    if (this.line.kind === 'pattern') this.warn('pattern');
    this.addStroke(node, this.line.kind === 'pattern' ? { kind: 'solid', color: this.grey(0.8) } : this.line);
  }

  private gradientPaint(): Paint | undefined {
    const paint = this.blendPaint();
    return paint && paint.kind !== 'solid' && this.defining ? { ...paint, matrix: this.inOwn(paint.matrix) } : paint;
  }

  private blendPaint(): Paint | undefined {
    const use = this.gradient;
    if (!use?.def || !use.paints) return undefined;
    const stops = expandStops(use.def.stops.map(({ tone, ...stop }) => ({ ...stop, ...tone() })));
    const first = use.segments[0];
    if (use.def.radial) {
      const matrix = use.whole ?? first;
      return matrix && { kind: 'radial', stops, matrix, focus: use.focus };
    }
    if (use.whole) return { kind: 'linear', stops, matrix: use.whole };
    if (first) {
      // One matrix per pair of stops; together they span from the lowest stop to the highest.
      let [dx, dy] = [0, 0];
      for (const s of use.segments) {
        dx += s[0];
        dy += s[1];
      }
      const low = use.def.stops.reduce((v, s) => Math.min(v, s.at), 100) / 100;
      const high = use.def.stops.reduce((v, s) => Math.max(v, s.at), 0) / 100;
      const span = high - low || 1;
      const matrix: Matrix = [dx / span, dy / span, first[2], first[3], first[4] - (dx / span) * low, first[5] - (dy / span) * low];
      return { kind: 'linear', stops, matrix };
    }
    const o = use.origin;
    if (!o) return undefined;
    const angle = (o.angle * Math.PI) / 180;
    const [ux, uy] = [Math.cos(angle) * o.length, Math.sin(angle) * o.length];
    return { kind: 'linear', stops, matrix: [ux, uy, -uy, ux, o.x, o.y] };
  }

  // Live text

  /**
   * A text object only names a story and one of its frames; the words and where they sit are in
   * the text document. An area's own outline follows as ordinary art and is painted like any path.
   * `cuts`: the text is what its group is cut to, and is not painted itself.
   */
  private readText(cuts: boolean): void {
    const ids: Record<string, number> = {};
    for (let depth = 1; depth > 0 && this.nextArtLine();) {
      if (this.b[this.from] === PERCENT) {
        this.comment();
        continue;
      }
      const line = this.structure(this.from);
      const id = depth === 1 ? /^(\d+) \/(FreeUndo|FrameIndex|StoryIndex) ,/.exec(line) : null;
      if (id) ids[id[2]!] = Number(id[1]);
      else if (/(?:^|\s)[:;](?:\s|$)/.test(line)) for (const word of line.split(/\s+/)) depth += word === ':' ? 1 : word === ';' ? -1 : 0;
      else {
        this.split(this.from);
        this.run();
      }
    }
    // Whatever follows belongs to the text, not to its outline or the item before.
    this.last = undefined;
    if (this.hidden || this.unused) return;
    const frame = this.textDocument(ids.FreeUndo === 1)?.frame(ids.StoryIndex ?? 0, ids.FrameIndex ?? 0);
    if (!frame || frame.unplaced) this.warn('text');
    if (!frame?.runs.length) return;
    const own = this.toOwn();
    const runs = frame.runs.map((run) => this.textRun(own ? { ...run, matrix: multiply(run.matrix, own) } : run));
    // Like a group, text gets its look from what follows it, not from the look in force before it.
    this.addText({ type: 'text', runs, bounds: own ? boundsThrough(own, frame.bounds) : frame.bounds, opacity: 1, blend: 'source-over' }, cuts);
  }

  private addText(node: TextNode, cuts: boolean): void {
    this.counts.texts++;
    const group = cuts ? this.stack.at(-1)?.node : undefined;
    if (group) {
      // A canvas cannot be cut to letters, so they become a mask: light where the letters are, and nothing shows elsewhere.
      const light: Paint = { kind: 'solid', color: this.grey(1) };
      const letters = node.runs.map(({ stroke: _, ...run }) => ({ ...run, fill: light }));
      group.mask = { nodes: [{ ...node, runs: letters }], clipping: true, inverted: false };
      return;
    }
    const shown = node.runs.some((run) => this.patterned.has(run)) ? this.tiledText(node) : node;
    this.last = shown;
    this.target.push(shown);
  }

  /** Text that a pattern fills: the letters are the mask of the tiles. Runs in plain colours keep their place among them. */
  private tiledText(node: TextNode): GroupNode {
    const { bounds, opacity, blend } = node;
    const light: Paint = { kind: 'solid', color: this.grey(1) };
    const one = (run: TextRun): TextNode => ({ type: 'text', runs: [run], bounds, opacity: 1, blend: 'source-over' });
    const children = node.runs.flatMap((run): Node[] => {
      const pattern = this.patterned.get(run);
      if (!pattern) return [one(run)];
      const { fill: _, stroke, ...letters } = run;
      const tiles: TilesNode = { type: 'tiles', tile: pattern.tile, matrix: pattern.matrix, bounds, opacity: 1, blend: 'source-over' };
      const mask: Mask = { nodes: [one({ ...letters, fill: light })], clipping: true, inverted: false };
      const { rules: ___, ...line } = letters;
      return [{ ...this.newGroup(), children: [tiles], mask, bounds }, ...(stroke ? [one({ ...line, stroke })] : [])];
    });
    return { ...this.newGroup(), children, bounds, opacity, blend };
  }

  /**
   * Text of a file from before version 11, between `To` and `TO`; its colours and lines are
   * ordinary instructions. `kind` 0 is text set from a point. Text in a shape or along a path has
   * its words placed by the program that opens it: it is counted, not drawn.
   */
  private readOldText(kind: number, cuts: boolean): void {
    // A pattern cannot run along the line of letters here, so that is drawn flat.
    const flat = (paint: Fill): Paint => (paint.kind === 'pattern' ? { kind: 'solid', color: this.grey(0.8) } : paint);
    const text = new OldText(() => ({
      patterned: this.line.kind === 'pattern',
      ...(this.fill.kind === 'pattern' && { tiled: this.fill }),
      fill: flat(this.fill),
      fillOverprint: this.fillOverprint,
      stroke: this.stroke(flat(this.line)),
    }));
    while (this.nextArtLine() && !(this.to - this.from === 2 && this.starts('TO'))) {
      if (this.b[this.from] !== PERCENT) {
        this.split(this.from);
        if (this.op.startsWith('T')) text.take(toLatin(this.b.subarray(this.from, Math.max(this.to, this.pos))));
        else this.run();
      } else if (this.starts('%AI5_EndLayer') || this.starts('%%PageTrailer') || this.starts('%%Trailer')) {
        // The text never ends: what closes the art around it is read again as that.
        this.pos = this.from;
        break;
      } else this.comment();
    }
    this.last = undefined;
    const lines = text.lines.filter((line) => line.render !== 3);
    if (this.hidden || this.unused || !lines.length) return;
    if (kind !== 0 || text.rough || lines.some((line) => line.look.patterned)) this.warn('text');
    if (kind !== 0) return;
    const own = this.toOwn();
    const bounds = emptyBounds();
    const runs = lines.map(({ look, render, ...line }): TextRun => {
      const matrix = own ? multiply(line.matrix, own) : line.matrix;
      // Roomy bounds: how far a font of the device reaches is not known here.
      const reach = (0.6 * line.size + Math.max(0, line.tracking)) * line.text.length + 2 * line.size;
      const left = line.centred ? -reach / 2 : -line.size;
      for (const x of [left, left + reach]) for (const y of [-line.size, 1.5 * line.size]) include(bounds, ...mapPoint(matrix, x, y));
      const run: TextRun = {
        text: line.text,
        font: this.font(line.font),
        size: line.size,
        matrix,
        ...(line.tracking && { tracking: line.tracking }),
        ...(line.centred && { centred: true }),
        ...(render !== 1 && { fill: look.fill }),
        fillOverprint: look.fillOverprint,
        ...(render !== 0 && { stroke: look.stroke }),
      };
      if (look.tiled && render !== 1) this.patterned.set(run, look.tiled);
      return run;
    });
    this.addText({ type: 'text', runs, bounds, opacity: this.opacity, blend: this.blend }, cuts);
  }

  /** The text document a text object points into: the usual one, or the one kept for text whose look was expanded. */
  private textDocument(expanded: boolean): TextDocument | undefined {
    const name = expanded ? '/AI11UndoFreeTextDocument :' : '/AI11TextDocument :';
    if (this.textDocuments.has(name)) return this.textDocuments.get(name);
    const b = this.b;
    const begin = indexOfBytes(b, '%AI11_BeginTextDocument', 0, this.setupEnd);
    const end = begin < 0 ? -1 : indexOfBytes(b, '%AI11_EndTextDocument', begin, this.setupEnd);
    let from = end < 0 ? -1 : indexOfBytes(b, name, begin, end);
    const to = from < 0 ? -1 : indexOfBytes(b, '~>', from, end);
    let document: TextDocument | undefined;
    if (to >= 0) {
      while (b[from] !== LF && b[from] !== CR) from++;
      // Where the artwork's origin lies on the text's own canvas, written once after the first document.
      const ruler = indexOfBytes(b, '/RulerOrigin', begin, end);
      const origin = ruler < 0 ? null : /([-\d.]+)\s+([-\d.]+)\s*$/.exec(toLatin(b.subarray(Math.max(begin, ruler - 80), ruler)));
      try {
        document = new TextDocument(commented85(b, from, to + 2), [Number(origin?.[1] ?? 0), Number(origin?.[2] ?? 0)]);
      } catch {
        // Counted once for each text object that needs it.
      }
    }
    this.textDocuments.set(name, document);
    return document;
  }

  /** The place of a font in the list of fonts the document names. */
  private font(name: string, version?: string): number {
    const at = this.fonts.findIndex((known) => known.name === name);
    if (at < 0) return this.fonts.push({ name, ...(version && { version }) }) - 1;
    // Text made with two editions of one font: neither can be taken for the other.
    if (version !== this.fonts[at]!.version) delete this.fonts[at]!.version;
    return at;
  }

  private textRun({ font, version, fill, stroke, ...doc }: DocRun): TextRun {
    const flat: Paint = { kind: 'solid', color: this.grey(0.8) };
    const [filled, line] = [fill && this.textPaint(fill), stroke && this.textPaint(stroke.paint)];
    // A pattern on the line of letters is drawn flat, and counted.
    if (line?.kind === 'pattern') this.warn('text');
    const run: TextRun = {
      ...doc,
      font: this.font(font, version),
      ...(filled && { fill: filled.kind === 'pattern' ? flat : filled }),
      ...(stroke && line && { stroke: { ...stroke, paint: line.kind === 'pattern' ? flat : line } }),
    };
    if (filled?.kind === 'pattern') this.patterned.set(run, filled);
    return run;
  }

  /** A text colour. The swatch its art style names wins, as only that says which ink it is. */
  private textPaint(paint: DocPaint): Fill {
    const { style = '', values: v } = paint;
    const at = style ? this.fillsByStyle().get(style) : undefined;
    if (at !== undefined) {
      let styled = this.stylePaints.get(style);
      if (!styled) {
        // Read as the same line would be in the artwork, then put the artwork's own fill back.
        const { fill, pos } = this;
        this.pos = at;
        this.nextLine();
        this.split(this.from);
        this.run();
        styled = this.fill;
        this.fill = fill;
        this.pos = pos;
        this.stylePaints.set(style, styled);
      }
      return styled;
    }
    // A blend cannot sit on letters by itself: Illustrator shows the plain colour written next to it, and so does this.
    const known = (paint.type === 0 && v.length >= 1) || (paint.type === 1 && v.length >= 3) || (paint.type === 2 && v.length >= 4);
    // A pattern or a kind of colour not seen before: drawn flat, and counted.
    if (!known) this.warn('text');
    return {
      kind: 'solid',
      color: paint.type === 1 && v.length >= 3 ? this.anyRgb(v) : paint.type === 2 && v.length >= 4 ? this.process(v) : this.grey(v[0] ?? 0),
    };
  }

  /** Where each simple art style keeps its fill colour, by the style's name. One that fills with a blend is left out. */
  private fillsByStyle(): Map<string, number> {
    if (this.styleFills) return this.styleFills;
    const fills = (this.styleFills = new Map<string, number>());
    const from = indexOfBytes(this.b, '%AI9_BeginArtStyles', 0, this.setupEnd);
    const to = from < 0 ? -1 : indexOfBytes(this.b, '%AI9_EndArtStyles', from, this.setupEnd);
    if (to < 0) return fills;
    const styles = toLatin(this.b.subarray(from, to));
    for (const m of styles.matchAll(/\/KnownStyle :\s+\(((?:[^()\\]|\\.)*)\) \/Name ,\s+\/SimpleStyle :([^]*?)\/Paint ;/g)) {
      const body = m[2]!;
      const paint = /^.* (?:[gkxp]|X[axksz]|Bg)$/m.exec(body);
      if (!paint || paint[0].endsWith(' Bg')) continue;
      // The name as its bytes, the way the text document gives it.
      const named = from + m.index + m[0].indexOf('(') + 1;
      let name = '';
      for (let i = 0; i < m[1]!.length; i++) name += String.fromCharCode(this.b[named + i]!);
      fills.set(name.replace(/\\(.)/g, '$1'), from + m.index + m[0].length - 8 - body.length + paint.index);
    }
    return fills;
  }

  // Editing data that does change the picture

  /** Reads an art dictionary; its only visible part is an opacity mask. */
  private readDictionary(): void {
    const b = this.b;
    const owner = this.last;
    let depth = 0;
    let maskDepth = -1;
    const flags: Record<string, boolean> = {};
    let nodes: Node[] | undefined;
    do {
      const at = this.from + 2;
      if (!this.starts('%_')) {
        this.pos = this.from;
        return;
      }
      if (this.starts('X=', at)) {
        // What a mask is made of is not counted as artwork.
        const counts = { ...this.counts };
        // Art that is no mask is kept for editing, such as what an envelope bends, and not shown.
        const { unused } = this;
        this.unused ||= maskDepth < 0;
        const art = this.readArt(true, 'X+');
        this.unused = unused;
        Object.assign(this.counts, counts, { masks: this.counts.masks });
        if (maskDepth >= 0) nodes = art;
      } else {
        // The line's words. Strings are stepped over, so punctuation inside names is not mistaken for structure.
        for (let i = at; i < this.to;) {
          if (isSpace(b[i]!)) {
            i++;
            continue;
          }
          const start = i;
          while (i < this.to && !isSpace(b[i]!)) i = b[i] === 40 ? this.afterString(i) : i + 1;
          const mark = i - start === 1 ? b[start] : 0;
          if (mark === COLON) depth++;
          else if (mark === SEMICOLON) {
            depth--;
            if (depth < maskDepth) {
              if (owner && nodes && !flags.Disabled) this.attachMask(owner, { nodes, clipping: !!flags.Clipping, inverted: !!flags.Inverted });
              maskDepth = -1;
              nodes = undefined;
            }
          } else if (i - start === 5 && this.starts('/Mask', start)) maskDepth = depth + 1;
        }
        const flag = maskDepth === depth ? /([01]) \/Bool \((\w+)\)/.exec(toLatin(b.subarray(at, this.to))) : null;
        if (flag) flags[flag[2]!] = flag[1] === '1';
      }
      if (depth <= 0) break;
    } while (this.nextLine());
    this.last = owner;
  }

  /** Where the string that opens at `at` ends on this line, or just past its bracket when it does not end here. */
  private afterString(at: number): number {
    let depth = 0;
    for (let i = at; i < this.to; i++) {
      const c = this.b[i];
      if (c === 92) i++;
      else if (c === 40) depth++;
      else if (c === 41 && --depth === 0) return i + 1;
    }
    return at + 1;
  }

  /** The line without its strings, so punctuation inside names is not mistaken for structure. */
  private structure(at: number): string {
    const line = toLatin(this.b.subarray(at, this.to));
    return line.includes('(') ? line.replace(/\((?:[^()\\]|\\.)*\)/g, '()') : line;
  }

  private attachMask(owner: Node, mask: Mask): void {
    const visible = (nodes: Node[]): boolean => nodes.some((n) => n.type !== 'group' || visible(n.children));
    if (!visible(mask.nodes)) return;
    this.counts.masks++;
    if (fadeBy(owner, mask, this.geometry, this.rgb)) return;
    mask.nodes.forEach(measure);
    owner.mask = mask;
  }

  /**
   * Art stored apart from the layers: ordinary operators. `behind`: each line is behind `%_`, as in
   * a dictionary or a pattern, and the art ends where a line is not. Else it ends at a line that starts with `end`.
   */
  private readArt(behind: boolean, end?: string): Node[] {
    const saved = {
      target: this.target,
      stack: this.stack,
      last: this.last,
      compound: this.compound,
      gradient: this.gradient,
      hidden: this.hidden,
      root: this.root,
      behind: this.behind,
    };
    this.behind = behind;
    const nodes: Node[] = [];
    this.target = this.root = nodes;
    this.stack = [];
    this.last = undefined;
    this.compound = undefined;
    this.gradient = undefined;
    this.hidden = false;
    while (this.nextLine()) {
      if (behind && !this.starts('%_')) {
        this.pos = this.from;
        break;
      }
      const at = this.from + (behind ? 2 : 0);
      if (end && this.starts(end, at)) break;
      if (behind && this.starts('/ArtDictionary', at)) this.readDictionary();
      else if (this.b[at] === PERCENT) this.comment(at);
      else {
        this.split(at);
        if (this.op) this.run();
      }
    }
    Object.assign(this, saved);
    return nodes;
  }

  /** The letter of a mesh line that ends in `/N X#`, `/A X#` and so on, or 0. */
  private meshLine(): number {
    const { b, to } = this;
    if (b[to - 1] !== 35 || to - 5 < this.from) return 0;
    return b[to - 2] === 88 && b[to - 3] === 32 && b[to - 5] === 47 ? b[to - 4]! : 0;
  }

  private readMesh(): void {
    const b = this.b;
    const read: GridPatch[] = [];
    /** For each corner of the patch being read: x, y, the handle towards the next corner, a flag, the handle towards the one before, a flag. */
    const corners = new Float64Array(32);
    const colors = new Float64Array(16);
    const opacities = new Float64Array(4);
    let count = 0;
    let broken = false;
    /** Extra anchors per edge: before the first corner they sit on 0→3, after corner i on i→i+1. */
    let anchors: number[][] = [[], [], [], [], []];
    let place = [0, 0];
    let space = NO_SPACE;
    let pending = '';
    while (this.nextLine()) {
      const kind = this.meshLine();
      if (kind === LETTER_N) {
        // The colour, then nine values: opacity and what `corners` keeps.
        const n = this.listed();
        if (n < 9) broken = true;
        else if (count < 4) {
          this.meshColor(n - 9, space, colors, count * 4);
          opacities[count] = this.nums[n - 9]!;
          for (let i = 0; i < 8; i++) corners[count * 8 + i] = this.nums[n - 8 + i]!;
        }
        count++;
      } else if (kind === LETTER_A || kind === LETTER_S) {
        // The point, its handle back along the edge, its handle onward.
        this.listed();
        if (count <= 4) for (const i of [2, 3, 0, 1, 4, 5]) anchors[count]!.push(this.num(i, 0));
      } else if (kind === LETTER_E) {
        if (count === 4 && !broken) {
          const [column, row] = place as [number, number];
          read.push({ column, row, edges: patchEdges(corners, anchors), colors: colors.slice(), opacities: opacities.slice() });
        } else if (count) this.warn('shading');
        count = 0;
        broken = false;
        anchors = [[], [], [], [], []];
      } else if (kind === LETTER_P) {
        this.listed();
        place = [this.num(0, 0), this.num(1, 0)];
      } else {
        const at = this.from + (this.starts('%_') ? 2 : 0);
        if (this.starts('/End X!', at)) break;
        if (this.ends('/CS X#')) {
          space = this.meshSpace(pending + toLatin(b.subarray(at, this.to)));
          pending = '';
        } else if (b[this.to - 1] === 93 || b[this.to - 1]! <= 32) {
          // An ink of a list that goes on over several lines.
          const line = toLatin(b.subarray(at, this.to));
          if (/\/Separation\]\s*$/.test(line)) pending += `${line} `;
        }
      }
    }
    const patches = new PatchList();
    const slopes = meshSlopes(read);
    read.forEach((patch, i) => patches.add(patch.edges, patch.colors, patch.opacities, slopes?.[i]));
    const node: MeshNode = { type: 'mesh', ...patches.finish(), bounds: patches.bounds, opacity: this.opacity, blend: this.blend };
    this.addMesh(node);
  }

  private addMesh(node: MeshNode): void {
    const own = this.toOwn();
    if (own) {
      movePatches(node.patches, own);
      node.bounds = boundsThrough(own, node.bounds);
    }
    this.last = node;
    if (this.hidden || !node.patches.length) return;
    this.counts.meshes++;
    this.target.push(node);
  }

  /** Art kept as a piece of PDF. A freeform gradient is one: a mesh, in the box that `/Bounds` gives. */
  private readForeign(): void {
    const b = this.b;
    let bounds: number[] = [];
    let meshes: Mesh[] | undefined;
    while (this.nextLine() && !this.starts('%_;') && !this.starts(';')) {
      if (this.ends('/Bounds ,')) bounds = this.text().trim().split(/\s+/).slice(0, 4).map(Number);
      if (!this.ends('/Data ,')) continue;
      const end = indexOfBytes(b, '~>', this.to);
      if (end < 0) break;
      const pdf = commented85(b, this.to + 1, end + 2);
      const [left, bottom] = bounds;
      if (Number.isFinite(left) && Number.isFinite(bottom))
        meshes = foreignMeshes(pdf, [1, 0, 0, 1, left!, bottom!], (device, v) =>
          device === 'CMYK' ? this.process(v) : device === 'RGB' ? this.anyRgb(v) : this.grey(v[0]!),
        );
      while (this.to < end && this.nextLine());
    }
    if (!meshes) return this.warn('foreign');
    for (const { patches, bounds } of meshes) this.addMesh({ type: 'mesh', patches, bounds, opacity: this.opacity, blend: this.blend });
  }

  /** What a mesh says about its colours from here on. Meshes repeat the same few thousands of times. */
  private meshSpace(text: string): MeshSpace {
    let space = this.meshSpaces.get(text);
    if (!space) {
      const listed = [...text.matchAll(/\[\s*([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)\s*\/DeviceCMYK\s*\(((?:[^()\\]|\\.)*)\)/g)];
      const inks = listed.map((m) => ({ name: m[5]!, mix: [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as const }));
      space = {
        device: /\/Device(CMYK|RGB|Gray) \/CS/.exec(text)?.[1] ?? '',
        // The list names the inks last to first; the amounts come first to last.
        ...(inks.length && { inks: inks.map((ink) => ink.mix).reverse() }),
        named: inks.filter((ink) => !/^(Cyan|Magenta|Yellow|Black)$/.test(ink.name)),
      };
      this.meshSpaces.set(text, space);
    }
    // A mesh keeps four inks a corner, so a named ink in it is mixed from the press inks.
    for (const { name, mix } of space.named) this.spots.use(name, () => this.process(mix));
    if (space.named.length) this.warn('named-ink');
    return space;
  }

  /** A mesh corner's colour from the first `count` numbers of the line, written to `into` from `at`. */
  private meshColor(count: number, space: MeshSpace, into: Float64Array, at: number): void {
    const v = this.nums;
    let color: Channels = NO_INK;
    if (space.inks) {
      const sum = [0, 0, 0, 0];
      for (let i = 0; i < space.inks.length && i < count; i++) for (let c = 0; c < 4; c++) sum[c]! += space.inks[i]![c]! * v[i]!;
      color = this.process(sum.map((x) => Math.min(1, x)));
    } else if (space.device === 'RGB') color = this.anyRgb(Array.from(v.subarray(0, count)));
    // Plain greys are written without a word on their space, also in a mesh that goes on in colour.
    else if (space.device === 'Gray' || count === 1) color = this.grey(count ? v[0]! : 0);
    else if (count >= 4) color = this.process([v[0]!, v[1]!, v[2]!, v[3]!]);
    for (let c = 0; c < 4; c++) into[at + c] = color[c]!;
  }

  /**
   * A picture: a line of sizes, `%%BeginData`, `XI`, then the samples. Inside an opacity mask
   * every line but the samples themselves has `%_` in front.
   */
  private readRaster(kept: boolean): void {
    let matrix: Matrix | undefined;
    let shape: number[] = [];
    let found = false;
    let named = false;
    while (this.nextLine()) {
      let at = this.from;
      while (this.starts('%_', at)) at += 2;
      if (this.starts('%AI5_EndRaster', at)) break;
      if (this.starts('%%BeginData:', at)) {
        const raw = this.samples(Number(/:\s*(\d+)/.exec(this.text())?.[1] ?? 0), shape);
        if (kept) this.addImage(raw, matrix, shape);
        found = true;
        continue;
      }
      if (this.b[at] === PERCENT) continue;
      this.split(at);
      // The sizes follow the matrix. Old versions end that line with XI; newer ones write XI in front of the samples.
      const sizes = this.op === 'XI' || (this.op === '' && this.count >= 14);
      if ((sizes || this.op === 'Xh') && this.count >= 6) matrix = this.numbers().slice(0, 6) as unknown as Matrix;
      if (sizes) shape = this.numbers().slice(6);
      else if (this.op === 'XC' && this.ends('/Separation] XC')) named ||= !/^(?:Black|None)$/.test(this.strings[0] ?? '');
    }
    if (!kept) return;
    // A picture has no plate for a named ink: in tints of one, or painted in one, it is drawn as if that ink were black.
    const fill = this.fill;
    if (named || (shape[11] && fill.kind === 'solid' && fill.spots)) this.warn('named-ink');
    if (!found) this.warn('linked-image');
  }

  /**
   * A picture that is kept in a file of its own: `[matrix] llx lly urx ury …`, then `(file)`. Since
   * version 26 a small copy of it comes along, which is shown; without one, a crossed box is.
   */
  private readLinked(): void {
    let place: Matrix | undefined;
    let box: number[] = [];
    let file: string | undefined;
    let preview: ReturnType<typeof storedPreview>;
    while (this.nextLine()) {
      if (this.starts('%AI5_EndPlace')) break;
      if (this.starts('%AI26_BeginPlacedObjectPreview')) {
        preview = storedPreview(this.b, this.pos);
        if (preview) this.pos = preview.end;
      } else if (this.b[this.from] !== PERCENT) {
        this.split(this.from);
        if (!place && this.count >= 10) [place, box] = [this.numbers().slice(0, 6) as unknown as Matrix, this.numbers().slice(6, 10)];
        else file ??= this.strings[0];
      }
    }
    this.warn('linked-image');
    this.last = undefined;
    if (file) this.links.push(fileName(file));
    if (!place) return;
    const matrix = this.inOwn(pictureInBox(place, box));
    let node: ImageNode | PathNode;
    if (preview) {
      const { width, height, samples, alpha } = preview;
      node = {
        type: 'image',
        width,
        height,
        samples,
        channels: 3,
        alpha,
        ...(file && { linked: { file: fileName(file), width: Math.round(Math.abs(box[2]! - box[0]!)), height: Math.round(Math.abs(box[3]! - box[1]!)) } }),
        matrix,
        bounds: boundsThrough(matrix, [0, 0, 1, 1]),
        opacity: this.opacity,
        blend: this.blend,
      };
    } else {
      // A hairline, in a grey that is seen on paper and on ink.
      const stroke = {
        paint: { kind: 'solid', color: this.grey(0.5) } as const,
        width: 0,
        cap: 0,
        join: 1,
        miter: 10,
        dash: [],
        dashOffset: 0,
        overprint: false,
      };
      node = { type: 'path', ...crossedBox(this.geometry, matrix), evenOdd: false, fillOverprint: false, stroke, opacity: this.opacity, blend: this.blend };
      this.pathStart();
    }
    this.last = node;
    if (!this.hidden) this.target.push(node);
  }

  /** Set when the samples just read were averaged beforehand. */
  private small?: Shrunk;
  private readonly averaged = new Map<string, Uint8Array>();
  /** Pictures so far, by their sizes. A sheet has the same one many times. */
  private readonly pictures = new Map<string, Kept[]>();
  /**
   * The samples of a picture, from the line after `%%BeginData`. The count on that line leaves the
   * transparency out, so the sizes say how much there is. Samples are plain bytes, or in old versions
   * pairs of hex digits on lines that start with `%`.
   */
  private samples(counted: number, shape: readonly number[]): Uint8Array {
    const b = this.b;
    this.small = undefined;
    let start = this.pos;
    while (b[start] === CR || b[start] === LF) start++;
    const said = start + counted;
    if (b[start] === 88 && b[start + 1] === 73 && (b[start + 2] === LF || b[start + 2] === CR)) start += b[start + 2] === CR && b[start + 3] === LF ? 4 : 3;
    this.small = this.shrunk?.get(start);
    if (this.small) {
      const { by, at, length, end } = this.small;
      this.pos = end;
      const key = `${at},${by}`;
      const samples = this.averaged.get(key) ?? b.slice(start, start + length);
      this.averaged.set(key, samples);
      return samples;
    }
    const { inks, see } = rasterBytes(shape);
    const plain = shape[10] === 1;
    // The sizes are believed only when the file ends the samples where they say. A picture that is
    // cut short would otherwise take the art after it for its own.
    const sized = start + inks + see;
    let at = plain ? indexOfBytes(b, DATA_END, sized, sized + DATA_END.length + 8) : -1;
    if (at < 0) at = indexOfBytes(b, DATA_END, plain ? Math.max(start, said - 8) : start);
    const end = at < 0 ? b.length : at;
    this.pos = end;
    return plain ? b.subarray(start, end) : fromHexLines(b, start, end);
  }

  /**
   * A picture's samples as the scene keeps them, or nothing for a kind that is not read. `shape`:
   * llx lly urx ury width height bits channels transparency reserved binary coloured … as written
   * after the matrix. A coloured picture is painted in the fill: one bit a pixel, where a 0 leaves
   * the colour and a 1 nothing, or a grey picture as tints of it.
   */
  private pixels(raw: Uint8Array, shape: readonly number[]): (Picture & { shown?: Part; shrunk?: ImageNode['shrunk'] }) | undefined {
    const [, , , , width = 0, height = 0, bits = 8, channels = 0, , , , coloured = 0] = shape;
    if (this.small) {
      const { by, at, shown } = this.small;
      return { ...(shown && { shown }), samples: raw, channels: channels as 1 | 3 | 4, alpha: (shape[8] ?? 0) > 0, shrunk: { by, at } };
    }
    const { inks, see } = rasterBytes(shape);
    const pixels = width * height;
    if (!pixels || raw.length < inks) return undefined;
    const through = see > 0 && raw.length >= inks + pixels ? raw.subarray(inks, inks + pixels) : undefined;
    // Some pictures are large sheets with a little art on them. Only the part with the art is kept.
    const shown = through && pixels > SMALL ? shownPart(through, width, height) : undefined;
    const sheer = through && (shown ? partOf(through, width, 1, shown) : this.part(raw, inks, inks + pixels));
    const kept = (colours: Uint8Array, channels: 1 | 3 | 4) => ({
      samples: shown ? partOf(colours, width, channels, shown) : colours,
      ...(shown && { shown }),
      ...(sheer && { sheer }),
      channels,
      alpha: !!sheer,
    });
    if (coloured) {
      const color = channels === 1 ? this.pictureColour() : undefined;
      if (color && bits === 1 && coloured === 1) return stencil(raw, width, height, color, 0);
      return color && bits === 8 && coloured === 2 ? kept(tinted(raw, pixels, color), color.length) : undefined;
    }
    return bits === 8 && (channels === 1 || channels === 3 || channels === 4) ? kept(shown ? raw : this.part(raw, 0, inks), channels) : undefined;
  }

  /**
   * Part of a picture's bytes. A copy lets go of the file's text once it is read; where the picture is
   * a good part of that text itself, a copy would only take the same room again.
   */
  private part(raw: Uint8Array, from: number, to: number): Uint8Array {
    return raw.length * 16 > this.b.length ? raw.subarray(from, to) : raw.slice(from, to);
  }

  /** The colour a picture takes from the fill, in the values the document's pictures have: four inks, or red, green and blue. */
  private pictureColour(): Channels | readonly [number, number, number] | undefined {
    const fill = this.fill;
    if (fill.kind !== 'solid') return undefined;
    // A named ink has no plate in a picture and is drawn as black, which whoever reads the picture counts.
    const color = fill.spots ? this.grey(0) : fill.color;
    return this.rgb ? [color[0], color[1], color[2]] : color;
  }

  /** The picture as it was met before, if it was: what is made of it to draw it then serves every copy. */
  private shared<T extends Kept>(picture: T, shape: readonly number[]): T {
    if (this.small) return picture;
    const { samples, sheer } = picture;
    const key = [shape[4], shape[5], picture.channels, picture.alpha, samples.length].join();
    const known = this.pictures.get(key) ?? [];
    this.pictures.set(key, known);
    const same = known.find(
      (other) => sameBytes(other.samples, samples) && (other.sheer === sheer || (!!other.sheer && !!sheer && sameBytes(other.sheer, sheer))),
    );
    if (!same && known.push(picture) > ALIKE) known.shift();
    return same ? { ...picture, samples: same.samples, ...(same.sheer && { sheer: same.sheer }) } : picture;
  }

  private addImage(raw: Uint8Array, m: Matrix | undefined, shape: readonly number[]): void {
    const width = shape[4] ?? 0;
    const height = shape[5] ?? 0;
    const read = this.pixels(raw, shape);
    if (!m || !read) {
      this.warn('image');
      return;
    }
    // The matrix steps a pixel to the right and a row up, and the rows are written from the top down.
    const [ux, uy, vx, vy] = [m[0] * width, m[1] * width, m[2] * height, m[3] * height];
    const { shown = { x: 0, y: 0, width, height }, ...own } = read;
    const picture = this.shared(own, shape);
    const whole = this.inOwn([ux, uy, vx, vy, m[4] - vx, m[5] - vy]);
    const matrix = multiply([shown.width / width, 0, 0, shown.height / height, shown.x / width, (height - shown.y - shown.height) / height], whole);
    const bounds = emptyBounds();
    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const)
      include(bounds, ...mapPoint(matrix, x, y));
    const node: ImageNode = { type: 'image', width: shown.width, height: shown.height, ...picture, matrix, bounds, opacity: this.opacity, blend: this.blend };
    this.last = node;
    if (this.hidden) return;
    this.counts.images++;
    this.target.push(node);
  }
}

type Kept = Picture & Pick<ImageNode, 'sheer'>;
/** A picture is compared with this many others of its size at most. */
const ALIKE = 16;
const DATA_END = '%%EndData';
/** A picture of no more pixels than this is kept whole, however little of it shows. */
const SMALL = 1 << 20;

/** A file's name without the folders it is in, from a path as the file writes it: with every backslash doubled. */
const fileName = (path: string): string =>
  path
    .replace(/\\(.)/g, '$1')
    .split(/[\\/:]/)
    .at(-1)!;
