/**
 * Reads the text documents Illustrator keeps beside the artwork: what each story says, how its
 * characters look, and every line as Illustrator laid it out. Nothing is laid out again here, so
 * a line breaks where the designer saw it break.
 *
 * Files saved for CS4 and later number their keys, files saved for CS name them, and those in
 * between mix both, so every lookup gives the number and the name.
 */
import { JOINED } from './fonts.js';
import { emptyBounds, include, mapPoint, multiply, type Bounds, type Glyphs, type Matrix, type TextRule } from './scene.js';

type Value = number | boolean | string | Value[] | Dict;
type Dict = Map<string, Value>;

/** A colour as the text keeps it: 0 grey, 1 RGB or 2 CMYK, and the art style that holds the swatch it came from. */
export interface DocPaint {
  type: number;
  values: readonly number[];
  style?: string;
}
export interface DocStroke {
  paint: DocPaint;
  width: number;
  cap: number;
  join: number;
  miter: number;
  dash: number[];
  dashOffset: number;
  overprint: boolean;
}
/** Characters on one baseline in one look. `matrix`, `starts`, `width`, `rules`, `centred`, `glyphs`, `part` and `rough` are as in the scene's `TextRun`. */
export interface DocRun {
  text: string;
  /** The font's PostScript name. */
  font: string;
  /** The edition of the font. */
  version?: string;
  size: number;
  matrix: Matrix;
  starts?: number[];
  width?: number;
  tracking?: number;
  rules?: TextRule[];
  centred?: boolean;
  glyphs?: Glyphs;
  part?: readonly [number, number];
  rough?: true;
  smallCaps: boolean;
  fill?: DocPaint;
  fillOverprint: boolean;
  stroke?: DocStroke;
}
export interface DocFrame {
  runs: DocRun[];
  bounds: Bounds;
  /** Part of it could not be placed or styled as in the file. */
  unplaced: boolean;
}

interface Look {
  font: string;
  version: string;
  size: number;
  /** Horizontal and vertical stretch, 1 for none. */
  h: number;
  v: number;
  /** Space after each character, in points. */
  tracking: number;
  capitals: boolean;
  smallCaps: boolean;
  fill?: DocPaint;
  fillOverprint: boolean;
  stroke?: DocStroke;
  /** How far each character is turned on the spot, in degrees against the clock. */
  turn: number;
  underlined: boolean;
  struck: boolean;
  /** Set smaller and higher or lower: how much is with the line it stands in. */
  shrunk: boolean;
  /** Asks for something that is not drawn yet: its line under its fill, a blend of its own. */
  beyond: boolean;
}
/** Where a tab ends, and what fills the gap up to there. */
interface TabStop {
  at: number;
  leader: string;
}
interface Story {
  text: string;
  /** Where each look stops, and the look up to there. */
  ends: number[];
  looks: Look[];
  /** Where each paragraph stops, and its tab stops in order. */
  paragraphEnds: number[];
  stops: TabStop[][];
  frames: number[];
  /** The stretches of its lines, by the frame that shows them. */
  lines: Map<number, Line[]>;
}
/** A stretch of a line, where it starts in the story and on the text's canvas, and the left edge its tabs count from. */
interface Line {
  node: Dict;
  start: number;
  length: number;
  x: number;
  y: number;
  left: number;
}
/**
 * One glyph run of a line as stored: its box, and where each glyph sits when the file says.
 * `xs` and `ys` count from `corner`, the box's upper left on the text's canvas; a strike with one
 * value for all its glyphs has them on one line. `turns` holds a matrix for each glyph of text on a path.
 * `ends` is where each glyph's room starts and the room of the one before it ends, which is not
 * where that glyph stands when it is moved along, as the first dot of a row that leads to a tab stop is.
 */
interface Strike {
  x: number;
  y: number;
  box: number[];
  corner?: [number, number];
  glyphs: number;
  /** The number of each glyph in its font. */
  ids: number[];
  xs: number[];
  ys: number[];
  turns: number[];
  ends: number[];
  /** For each stretch of glyphs set smaller: how many, and how much smaller across and up. */
  sizes: [count: number, across: number, up: number][];
}
/** What one glyph of a strike draws: nothing of its own when it is a further piece of the character before it. `leads`: it is part of what fills a tab. */
interface Glyph {
  text: string;
  look: number;
  at: number;
  leads: boolean;
}
/**
 * A stretch and how it runs: downwards or along a path. `composed`: Illustrator joined and ordered
 * its letters as their script asks, so a glyph is not simply the character at its place.
 */
interface Where extends Line {
  down: boolean;
  curved: boolean;
  composed: boolean;
}
/** Text with where it starts and ends along its strike, when the file says. */
type Piece = readonly [text: string, start: number | undefined, end: number | undefined];
type Size = readonly [across: number, up: number];
/** A run that was added, and where its origin lies on the text's canvas. */
interface Added {
  run: DocRun;
  look: Look;
  x: number;
  y: number;
  /** How much wider than its font the run is set. */
  h: number;
}

const MAX_DEPTH = 200;
const BLACK: DocPaint = { type: 0, values: [0] };
const TAGS: Record<string, string> = { FrameStrike: 'F', Segment: 'S', GlyphStrike: 'G' };
const MARK = /^\p{M}+$/u;
/** Line and paragraph ends and forced breaks: they take room but draw nothing. */
const CONTROL = /[\u0000-\u001f]/g;
/** A rule through text that has none stored is this thick for each point of its size. */
const RULE = 0.05;
/**
 * A line that runs downwards stores the top of each letter's square. The letter stands upright
 * in the middle of it, its baseline this far down for each point of its size.
 */
export const BASELINE = 0.88;
/** In such a line these lie on their side, turned a quarter with the clock about the middle of their square. */
const TURNED = /[「」『』（）〔〕［］｛｝〈〉《》【】〖〗ー〜～…‥—―–＝：]/;
/** And these move from the lower left of their square to its upper right, this far for each point of the size. */
const CORNERED = /[、。，．]/;
const CORNER = 0.6;

const isDict = (v: Value | undefined): v is Dict => v instanceof Map;
const at = (d: Value | undefined, key: string, name = ''): Value | undefined => (isDict(d) ? (d.get(key) ?? d.get(name)) : undefined);
const list = (v: Value | undefined): Value[] => (Array.isArray(v) ? v : []);
const num = (v: Value | undefined, otherwise: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : otherwise);
const isNumber = (v: Value): v is number => Number.isFinite(v);
/** The numbers of a list, which is nearly always all of it. */
const nums = (v: Value | undefined): number[] => {
  const all = list(v);
  return all.every(isNumber) ? all : all.filter(isNumber);
};
/** What a part of a line is, by the short name of its kind. */
const kindOf = (node: Value): string => {
  const tag = String(at(node, '99', 'StreamTag') ?? '');
  return TAGS[tag] ?? tag;
};
const isOn = (v: Value | undefined): boolean => v !== undefined && v !== false && v !== 0;

/** Which stretch the character at `index` is in, of those that stop at `ends`. Behind the last it is still the last. */
function stretchAt(ends: readonly number[], index: number): number {
  let [low, high] = [0, ends.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (index < ends[middle]!) high = middle;
    else low = middle + 1;
  }
  return high;
}

/** The resources that are read: fonts, style sheets and frames. The others, such as the spacing of Japanese text, fill most of a document and are not needed. */
const USED = new Set(['1', 'FontSet', '5', 'StyleSheetSet', '8', 'TextFrameSet']);
/** Most keys are numbers below this. Their names are made once. */
const KEYS = Array.from({ length: 100 }, (_, i) => String(i));
const TENS = Array.from({ length: 16 }, (_, i) => 10 ** i);

/** `/key value` pairs, `<< >>` dictionaries, `[ ]` lists, numbers, `true`, `false`, `/names` and `( )` strings. */
function parse(b: Uint8Array): Dict {
  let p = 0;
  const isSpace = (c: number) => c === 32 || c === 10 || c === 13 || c === 9 || c === 0;
  const skip = () => {
    while (p < b.length && isSpace(b[p]!)) p++;
  };
  const word = (): string => {
    const one = b[p]! - 48;
    if (one >= 0 && one < 10) {
      const two = b[p + 1]! - 48;
      const size = isSpace(two + 48) ? 1 : one && two >= 0 && two < 10 && isSpace(b[p + 2]!) ? 2 : 0;
      p += size;
      if (size) return KEYS[size === 1 ? one : one * 10 + two]!;
    }
    let text = '';
    for (; p < b.length; p++) {
      const c = b[p]!;
      if (isSpace(c) || c === 47 || c === 60 || c === 62 || c === 91 || c === 93 || c === 40 || c === 41) break;
      text += String.fromCharCode(c);
    }
    return text;
  };
  /** Raw bytes, where a backslash only makes the next byte literal. Text starts with FE FF and is UTF-16. */
  const string = (): string => {
    const wide = b[p + 1] === 0xfe && b[p + 2] === 0xff;
    p += wide ? 3 : 1;
    let text = '';
    let high = -1;
    while (p < b.length) {
      let c = b[p++]!;
      if (c === 41) break;
      if (c === 92) c = b[p++] ?? 0;
      if (!wide) text += String.fromCharCode(c);
      else if (high < 0) high = c;
      else {
        text += String.fromCharCode((high << 8) | c);
        high = -1;
      }
    }
    return text;
  };
  /** A number as nearly all are written: digits, perhaps with a sign and a point. Nothing, and no step taken, for any other word. */
  const number = (): number | undefined => {
    let i = p;
    const minus = b[i] === 45;
    if (minus) i++;
    const first = i;
    let [whole, below] = [0, 0];
    for (; ; i++) {
      const c = b[i]!;
      if (c >= 48 && c <= 57) whole = whole * 10 + c - 48;
      else if (c === 46 && !below) below = i + 1;
      else break;
    }
    // With more digits than this the sum would no longer be exact.
    if (i === first || i - first > 15 || i === below || !(isSpace(b[i]!) || b[i] === 93)) return undefined;
    p = i;
    const v = below ? whole / TENS[i - below]! : whole;
    return minus ? -v : v;
  };
  const value = (depth: number): Value => {
    if (depth > MAX_DEPTH) throw new Error('Text data is nested too deeply');
    skip();
    const c = b[p];
    if (c === 60 && b[p + 1] === 60) {
      p += 2;
      return dict(depth, true);
    }
    if (c === 91) {
      p++;
      const items: Value[] = [];
      for (;;) {
        skip();
        if (p >= b.length) break;
        if (b[p] === 93) {
          p++;
          break;
        }
        items.push(value(depth + 1));
      }
      return items;
    }
    if (c === 40) return string();
    if (c === 47) {
      p++;
      return word();
    }
    const known = number();
    if (known !== undefined) return known;
    const text = word();
    if (text === 'true') return true;
    if (text === 'false') return false;
    const n = Number(text);
    if (text === '' || Number.isNaN(n)) throw new Error('Text data cannot be read');
    return n;
  };
  /** Steps over a dictionary without reading it. */
  const pass = () => {
    let open = 0;
    let i = p;
    do {
      const c = b[i++];
      if (c === 40) {
        while (i < b.length && b[i] !== 41) i += b[i] === 92 ? 2 : 1;
        i++;
      } else if ((c === 60 || c === 62) && b[i] === c) {
        i++;
        open += c === 60 ? 1 : -1;
      }
    } while (open && i < b.length);
    p = i;
  };
  const dict = (depth: number, inner: boolean, resources = false): Dict => {
    const d: Dict = new Map();
    for (;;) {
      skip();
      if (p >= b.length) break;
      if (inner && b[p] === 62 && b[p + 1] === 62) {
        p += 2;
        break;
      }
      if (b[p] !== 47) throw new Error('Text data cannot be read');
      p++;
      const key = word();
      skip();
      const starts = b[p] === 60 && b[p + 1] === 60;
      if (resources && starts && !USED.has(key)) pass();
      else if (depth === 0 && starts && (key === '0' || key === 'DocumentResources')) {
        p += 2;
        d.set(key, dict(1, true, true));
      } else d.set(key, value(depth + 1));
    }
    return d;
  };
  return dict(0, false);
}

export class TextDocument {
  private readonly fonts: { name: string; version: string }[];
  private readonly sheets: (Value | undefined)[];
  private readonly frames: (Value | undefined)[];
  private readonly stories: Value[];
  private readonly normal: Value | undefined;
  private readonly defaults: Value | undefined;
  private readonly read = new Map<number, Story | undefined>();

  /** `ruler`: the artwork's origin on the text's own canvas, as written after the document. */
  constructor(
    data: Uint8Array,
    private readonly ruler: readonly [number, number],
  ) {
    const root = parse(data);
    const resources = at(root, '0', 'DocumentResources');
    const objects = at(root, '1', 'DocumentObjects');
    const set = (key: string, name: string) => list(at(at(resources, key, name), '0', 'Resources')).map((entry) => at(entry, '0', 'Resource'));
    this.fonts = set('1', 'FontSet').map((font) => {
      const known = at(font, '0', 'Identifier');
      return { name: String(at(known, '0', 'Name') ?? ''), version: String(at(known, '5', 'VersionString') ?? '') };
    });
    this.sheets = set('5', 'StyleSheetSet');
    this.frames = set('8', 'TextFrameSet');
    this.stories = list(at(objects, '1', 'TextObjects'));
    this.normal = this.sheets[num(at(at(objects, '0', 'DocumentSettings'), '1', 'NormalStyleSheet'), 0)];
    this.defaults = at(objects, '2', 'OriginalNormalStyleFeatures');
  }

  /** The text one frame of a story shows. Nothing when the file does not hold that frame. */
  frame(storyIndex: number, frameIndex: number): DocFrame | undefined {
    const story = this.story(storyIndex);
    const resource = story?.frames[frameIndex];
    const frame = resource === undefined ? undefined : this.frames[resource];
    if (!story || !isDict(frame)) return undefined;
    const out: DocFrame = { runs: [], bounds: emptyBounds(), unplaced: false };
    const data = at(frame, '2', 'Data');
    const m = nums(at(data, '2', 'FrameMatrix'));
    const [a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0] = m.length === 6 ? m : [];
    // The text's canvas has y down; the artwork has y up from the ruler origin.
    const toArt: Matrix = [a, 0 - b, c, 0 - d, tx - this.ruler[0], this.ruler[1] - ty];
    const down = num(at(data, '1', 'LineOrientation'), 0) === 2;
    const curved = num(at(data, '0', 'Type'), 0) === 2;
    const lines = story.lines.get(resource!);
    for (const line of lines ?? []) this.segment(story, { ...line, down, curved, composed: at(at(line.node, '15', 'Mapping'), '5') === true }, toArt, out);
    if (!lines && frameIndex === 0 && story.text.trim()) out.unplaced = true;
    return out;
  }

  /** Sorts the stretches of a story's lines by the frame that shows them. */
  private linesOf(strikes: Value | undefined): Story['lines'] {
    const lines: Story['lines'] = new Map();
    let next = 0;
    const walk = (node: Value | undefined, x: number, y: number, left: number, frame: number): void => {
      if (Array.isArray(node)) {
        for (const child of node) walk(child, x, y, left, frame);
        return;
      }
      if (!isDict(node)) return;
      const origin = nums(at(at(node, '0', 'Transform'), '0', 'Origin'));
      if (origin.length === 2) {
        x += origin[0]!;
        y += origin[1]!;
      }
      const kind = kindOf(node);
      if (kind === 'F') frame = num(at(node, '10', 'Frame'), -1);
      // Tab stops count from the left of the frame, or of the row or column a line is in.
      if (kind === 'F' || kind === 'R') left = x;
      else if (kind === 'S') {
        // A segment says where it starts; old files leave that out and the count carries on.
        const start = num(at(node, '20', 'FirstCharacterIndexInSegment'), next);
        const length = num(at(at(node, '15', 'Mapping'), '0', 'CharacterCount'), 0);
        next = start + length;
        const line = { node, start, length, x, y, left };
        const known = lines.get(frame);
        if (known) known.push(line);
        else lines.set(frame, [line]);
        return;
      }
      walk(at(node, '6', 'Children'), x, y, left, frame);
    };
    walk(strikes, 0, 0, 0, -1);
    return lines;
  }

  private story(index: number): Story | undefined {
    if (this.read.has(index)) return this.read.get(index);
    const story = this.stories[index];
    const model = at(story, '0', 'Model');
    const view = at(story, '1', 'View');
    const text = at(model, '0', 'Text');
    let out: Story | undefined;
    if (typeof text === 'string') {
      out = {
        text,
        ends: [],
        looks: [],
        paragraphEnds: [],
        stops: [],
        lines: this.linesOf(at(view, '2', 'Strikes')),
        frames: list(at(view, '0', 'Frames')).map((frame) => num(at(frame, '0', 'Resource'), -1)),
      };
      let end = 0;
      for (const run of list(at(at(model, '6', 'StyleRun'), '0', 'RunArray'))) {
        end += num(at(run, '1', 'Length'), 0);
        out.ends.push(end);
        out.looks.push(this.look(at(at(run, '0', 'RunData'), '0', 'StyleSheet')));
      }
      if (!out.looks.length) {
        out.ends.push(text.length);
        out.looks.push(this.look(undefined));
      }
      end = 0;
      for (const run of list(at(at(model, '5', 'ParagraphRun'), '0', 'RunArray'))) {
        end += num(at(run, '1', 'Length'), 0);
        out.paragraphEnds.push(end);
        const stops = at(at(at(at(at(run, '0', 'RunData'), '0', 'ParagraphSheet'), '5', 'Features'), '30'), '0');
        out.stops.push(
          list(stops)
            .map((stop) => ({ at: num(at(stop, '0'), 0), leader: String(at(stop, '2') ?? '') }))
            .sort((one, other) => one.at - other.at),
        );
      }
    }
    this.read.set(index, out);
    return out;
  }

  /** A run's own features win, then its sheet's parents, the Normal sheet, and the document's. */
  private look(sheet: Value | undefined): Look {
    const chain: Dict[] = [];
    const seen = new Set<Value>();
    const add = (from: Value | undefined) => {
      const features = at(from, '6', 'Features');
      if (isDict(features)) chain.push(features);
    };
    for (let s = typeof sheet === 'number' ? this.sheets[sheet] : sheet; isDict(s) && !seen.has(s) && seen.size < 32;) {
      seen.add(s);
      add(s);
      const parent = at(s, '5', 'Parent');
      s = typeof parent === 'number' ? this.sheets[parent] : undefined;
    }
    if (this.normal !== undefined && !seen.has(this.normal)) add(this.normal);
    if (isDict(this.defaults)) chain.push(this.defaults);
    const pick = (key: string, name: string): Value | undefined => {
      for (const features of chain) {
        const v = features.get(key) ?? features.get(name);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const paint = (v: Value | undefined): DocPaint | undefined => {
      const color = at(v, '0', 'Color');
      if (!isDict(color)) return undefined;
      const style = at(v, '5', 'CAIKnownStyleID');
      // The first value is 1 in every file seen; the colour follows it.
      return { type: num(at(color, '0', 'Type'), -1), values: nums(at(color, '1', 'Values')).slice(1), ...(typeof style === 'string' && { style }) };
    };
    const line = pick('57', 'StrokeFlag') === true ? paint(pick('54', 'StrokeColor')) : undefined;
    const fill = pick('56', 'FillFlag') === false ? undefined : (paint(pick('53', 'FillColor')) ?? BLACK);
    const caps = num(pick('12', 'FontCaps'), 0);
    const blend = pick('55', 'Blend');
    const size = num(pick('1', 'FontSize'), 12);
    const font = this.fonts[num(pick('0', 'Font'), 0)];
    return {
      font: font?.name ?? '',
      version: font?.version ?? '',
      size,
      // The design counts it in thousandths of the size.
      tracking: (num(pick('8', 'Tracking'), 0) / 1000) * size,
      h: num(pick('6', 'HorizontalScale'), 1) || 1,
      v: num(pick('7', 'VerticalScale'), 1) || 1,
      capitals: caps === 2,
      smallCaps: caps === 1,
      ...(fill && { fill }),
      fillOverprint: pick('59', 'FillOverPrint') === true,
      ...(line && {
        stroke: {
          paint: line,
          width: num(pick('63', 'LineWidth'), 1),
          cap: num(pick('61', 'LineCap'), 0),
          join: num(pick('62', 'LineJoin'), 0),
          miter: num(pick('64', 'MiterLimit'), 4),
          dash: nums(pick('66', 'LineDashArray')),
          dashOffset: num(pick('65', 'LineDashOffset'), 0),
          overprint: pick('60', 'StrokeOverPrint') === true,
        },
      }),
      turn: num(pick('10', 'CharacterRotation'), 0),
      underlined: isOn(pick('16', 'UnderlinePosition')),
      struck: isOn(pick('15', 'StrikethroughPosition')),
      shrunk: num(pick('13', 'FontBaseline'), 0) !== 0,
      beyond: (!!line && pick('58', 'FillFirst') === false) || num(at(blend, '0', 'Mode'), 0) !== 0 || num(at(blend, '1', 'Opacity'), 1) !== 1,
    };
  }

  /** One stretch of a line. Its glyph runs each have a place; its mapping says which characters each glyph draws. */
  private segment(story: Story, where: Where, toArt: Matrix, out: DocFrame): void {
    const { node, start, length } = where;
    const strikes: Strike[] = [];
    for (const child of list(at(node, '6', 'Children'))) {
      if (kindOf(child) !== 'G') continue;
      const origin = nums(at(at(child, '0', 'Transform'), '0', 'Origin'));
      const placed = at(child, '21');
      const glyphs = list(at(child, '5', 'Glyphs') ?? at(placed, '0'));
      const corner = nums(at(child, '8'));
      const smaller = at(child, '10');
      const counts = nums(at(smaller, '1'));
      strikes.push({
        x: where.x + (origin.length === 2 ? origin[0]! : 0),
        y: where.y + (origin.length === 2 ? origin[1]! : 0),
        box: nums(at(child, '1', 'Bounds')),
        ...(corner.length === 4 && { corner: [corner[0]!, corner[1]!] }),
        glyphs: glyphs.length,
        ids: nums(glyphs),
        xs: nums(at(placed, '1')),
        ys: nums(at(placed, '2')),
        turns: nums(at(placed, '3')),
        ends: nums(at(placed, '4')),
        sizes: list(at(smaller, '0')).map((entry, i) => {
          const [across = 1, up = 1] = nums(at(entry, '2'));
          return [counts[i] ?? 0, across, up];
        }),
      });
    }
    const first = strikes[0];
    if (!first) return;
    const lookAt = (index: number) => stretchAt(story.ends, index);
    const total = strikes.reduce((n, s) => n + s.glyphs, 0);
    const glyphs = glyphChars(at(at(node, '15', 'Mapping'), '1'), length, total);
    if (!glyphs) {
      // Letters that were joined and ordered do not go with characters one by one, so only the words are certain.
      const part = (from: number, count: number, glyphs?: readonly Composed[]) => {
        const words = story.text.slice(from, from + count);
        const look = lookAt(from);
        const oneLook = lookAt(from + Math.max(1, words.trimEnd().length) - 1) === look;
        const added = this.add(out, toArt, glyphs?.[0]?.strike ?? first, story.looks[look]!, [[words, undefined, undefined]], false, [1, 1]);
        if (added && glyphs && oneLook) Object.assign(added.run, { glyphs: composedGlyphs(glyphs, added), rough: true });
        else if (added) out.unplaced = true;
        return oneLook;
      };
      const composed = where.composed ? composedAll(strikes) : undefined;
      const parts = at(at(node, '15', 'Mapping'), '7');
      const [chars, places] = [nums(at(parts, '3')), nums(at(parts, '4'))];
      // The parts of a line in scripts or fonts of their own: how many characters and glyphs each has, and from where.
      if (lookAt(start) === lookAt(start + story.text.slice(start, start + length).trimEnd().length - 1) || !composed || chars.length !== places.length)
        part(start, length, composed);
      else for (let i = 0; i + 1 < chars.length; i += 2) part(start + chars[i + 1]!, chars[i]!, composed.slice(places[i + 1], places[i + 1]! + places[i]!));
      return;
    }
    const added: Added[] = [];
    let g = 0;
    for (const strike of strikes) {
      const drawn: Glyph[] = [];
      let leader = '';
      let repeat = 0;
      for (let i = 0; i < strike.glyphs; i++, g++) {
        const [char, count] = glyphs[g]!;
        let text = count ? story.text.slice(start + char, start + char + count) : '';
        if (text === '\t') {
          // A tab is drawn as its leader, once for each of its glyphs; without one it only keeps the words apart.
          leader = leaderAt(story, start + char, strike.x + (strike.xs[i] ?? 0) - where.left);
          repeat = 0;
          text = leader[0] ?? ' ';
        } else if (count) leader = '';
        else if (leader) text = leader[++repeat % leader.length]!;
        // A glyph with no character of its own that opens a run is the hyphen of a word broken here.
        else if (!drawn.length) text = '-';
        drawn.push({ text, look: lookAt(start + char), at: i, leads: !!leader });
      }
      const inLine = !where.down && strike.ys.length <= 1 && !strike.turns.length && drawn.every((glyph) => !story.looks[glyph.look]!.turn);
      // Text along a path that does not say where each glyph stands cannot be placed at all.
      if (where.curved && !strike.turns.length) out.unplaced = true;
      else if (inLine) added.push(...this.line(out, toArt, strike, story, drawn, where.composed));
      else this.each(out, toArt, strike, story, drawn, where.down);
    }
    this.underline(out, nums(at(node, '18')), added);
  }

  /** The glyphs of a strike that stand on one line, as one run for each look. */
  private line(out: DocFrame, toArt: Matrix, strike: Strike, story: Story, drawn: readonly Glyph[], composed: boolean): Added[] {
    const exact = strike.xs.length === strike.glyphs + 1;
    const ends = strike.ends.length === strike.xs.length ? strike.ends : strike.xs;
    /** Runs of characters in one look and one size, each piece with where it starts and ends when the file says. What fills a tab is a run of its own. */
    const parts: { look: number; size: Size; leads: boolean; pieces: Piece[]; glyphs: Glyph[] }[] = [];
    for (const glyph of drawn) {
      const { text, look, at: i, leads } = glyph;
      const size = sizeAt(strike, i);
      const last = parts.at(-1);
      const part =
        last?.look === look && last.leads === leads && last.size[0] === size[0] && last.size[1] === size[1]
          ? last
          : { look, size, leads, pieces: [], glyphs: [] };
      if (part !== last) parts.push(part);
      part.pieces.push([text, exact ? strike.xs[i] : undefined, exact ? ends[i + 1] : undefined]);
      part.glyphs.push(glyph);
    }
    const whole = parts.flatMap((part) => part.pieces);
    const joined = JOINED.test(whole.map(([text]) => text).join(''));
    // Composed letters do not stand where their characters would, so only the width of the whole is of use.
    const placed = exact && !(joined && composed);
    const runs: (Added | undefined)[] = [];
    if (parts.length === 1 && placed) runs.push(this.add(out, toArt, strike, story.looks[parts[0]!.look]!, whole, true, parts[0]!.size, drawn));
    else if (placed) for (const part of parts) runs.push(this.add(out, toArt, strike, story.looks[part.look]!, part.pieces, false, part.size, part.glyphs));
    else if (parts[0]) {
      const loose = whole.map(([text]): Piece => [text, undefined, undefined]);
      const lookOf = (part: (typeof parts)[number]) => story.looks[part.look]!;
      const first = lookOf(parts[0]);
      // Spaces at the end draw nothing, whatever their look.
      const seen = parts.slice(0, Math.max(1, parts.findLastIndex((part) => part.pieces.some(([text]) => text.trim())) + 1));
      const [across, up] = parts[0].size;
      const alike = seen.every((part) => part.size[0] === across && part.size[1] === up && !part.leads && settingOf(lookOf(part)) === settingOf(first));
      const inks = seen.filter((part, i) => i === 0 || inkOf(lookOf(part)) !== inkOf(lookOf(seen[i - 1]!)));
      const many = inks.length > 1;
      if (parts.length > 1 && (!alike || (many && (composed || first.underlined || first.struck)))) {
        // Without each glyph's place a run in several looks cannot be split.
        out.unplaced = true;
        runs.push(this.add(out, toArt, strike, first, loose, true, parts[0].size));
      } else {
        // What the spaces at the end add to the width beyond what the first look would.
        const extra = parts.slice(seen.length).reduce((sum, part) => sum + (lookOf(part).tracking - first.tracking) * part.glyphs.length, 0);
        for (const part of inks) {
          const added = this.add(out, toArt, strike, lookOf(part), loose, true, parts[0].size, drawn, !composed);
          if (added?.run.width !== undefined) added.run.width -= extra;
          // Each colour is a run of its own that knows the whole line, so its letters stand where they do there.
          if (many && added?.run.glyphs) {
            const at = (from: (typeof parts)[number] | undefined) =>
              from ? glyphsShown(drawn.slice(0, drawn.indexOf(from.glyphs[0]!)), first) : added.run.glyphs!.ids.length;
            Object.assign(added.run, { part: [at(part), at(inks[inks.indexOf(part) + 1])], rough: true });
            // Set by the browser the line comes once, in its first colour.
            if (part !== inks[0]) added.run.text = '';
          } else if (many) out.unplaced = true;
          runs.push(added);
        }
      }
    }
    const added = runs.filter((run) => run !== undefined);
    // Without the glyphs the browser joins these letters, which is not how the file has them unless Illustrator composed them too.
    for (const { run } of added) if (JOINED.test(run.text)) run.rough = true;
    return added;
  }

  /**
   * Adds one run. `whole`: it is everything its glyph run holds, so the stored width is its own.
   * `drawn`: the glyphs that draw it, and `matched` whether each goes with its character.
   */
  private add(
    out: DocFrame,
    toArt: Matrix,
    strike: Strike,
    look: Look,
    pieces: readonly Piece[],
    whole: boolean,
    [across, up]: Size,
    drawn: readonly Glyph[] = [],
    matched = true,
  ): Added | undefined {
    const [left = 0, top = -look.size, right = look.size * pieces.length, bottom = look.size / 4] = strike.box.length === 4 ? strike.box : [];
    const h = (look.h * across) / up;
    const size = look.size * up;
    let text = '';
    const starts: number[] = [];
    const from = pieces[0]?.[1];
    let end: number | undefined;
    for (const [piece, x, after] of pieces) {
      const shown = shownAs(piece, look);
      // A mark sits on the character before it, so the two are set together.
      const start = x === undefined || from === undefined ? NaN : MARK.test(shown) && starts.length ? starts.at(-1)! : (x - from) / h;
      for (let i = 0; i < shown.length; i++) starts.push(start);
      text += shown;
      if (shown.trim()) end = after;
    }
    if (!text.trim()) return undefined;
    const lead = starts.some(Number.isNaN) ? undefined : from;
    const width = lead !== undefined && end !== undefined ? (end - lead) / h : lead === undefined && whole && right > left ? (right - left) / h : undefined;
    // Set smaller without the strike saying by how much, or struck through without an end to strike to.
    if (look.beyond || (look.shrunk && across === 1 && up === 1) || (look.struck && width === undefined)) out.unplaced = true;
    const x = (strike.corner?.[0] ?? strike.x) + (lead ?? 0);
    const y = strike.corner && strike.ys.length ? strike.corner[1] + strike.ys[0]! : strike.y;
    const run: DocRun = {
      text,
      font: look.font,
      ...(look.version && { version: look.version }),
      size,
      matrix: multiply([h, 0, 0, 0 - look.v, x, y], toArt),
      ...glyphsOf(strike, look, drawn, matched, (at) => (at - (lead ?? 0)) / h),
      ...(lead !== undefined && { starts }),
      ...(width !== undefined && { width }),
      ...(look.tracking && { tracking: look.tracking }),
      // Through the middle of the small letters, which only the font that draws them knows.
      ...(look.struck && width !== undefined && { rules: [{ from: 0, to: width, thickness: size * RULE }] }),
      smallCaps: look.smallCaps,
      ...(look.fill && { fill: look.fill }),
      fillOverprint: look.fillOverprint,
      ...(look.stroke && { stroke: look.stroke }),
    };
    out.runs.push(run);
    // Letters reach past the line's own box: accents above, tails below, a slant to the side.
    const reach = look.size / 2 + (look.stroke?.width ?? 0);
    for (const px of [left - reach, right + reach])
      for (const py of [top - reach, bottom + reach]) include(out.bounds, ...mapPoint(toArt, strike.x + px, strike.y + py));
    return { run, look, x, y, h };
  }

  /**
   * Glyphs that each have a place of their own: along a path, down a line that runs downwards, or
   * turned on the spot. Each becomes a run of its own.
   */
  private each(out: DocFrame, toArt: Matrix, strike: Strike, story: Story, drawn: readonly Glyph[], down: boolean): void {
    const { corner, xs, ys, turns } = strike;
    const one = (values: readonly number[], i: number) => (values.length > 1 ? values[i] : values[0]);
    for (const glyph of drawn) {
      const { text, look: index, at: i } = glyph;
      const look = story.looks[index]!;
      const shown = shownAs(text, look);
      if (text && !shown.trim()) continue;
      const [x, y] = [one(xs, i), one(ys, i)];
      if (!corner || x === undefined || y === undefined) {
        out.unplaced = true;
        return;
      }
      const onPath = turns.length >= 6 * (i + 1);
      const upright = down && !onPath;
      const [across, up] = sizeAt(strike, i);
      const h = (look.h * across) / up;
      const size = look.size * up;
      const angle = (look.turn * Math.PI) / 180;
      // Which way the letter's baseline and its downward side point on the text's canvas, where y
      // points down: a turn against the clock takes the baseline upwards.
      let [a = 1, b = 0, c = 0, d = 1] = onPath ? turns.slice(6 * i, 6 * i + 4) : [Math.cos(angle), 0 - Math.sin(angle), Math.sin(angle), Math.cos(angle)];
      let at: [number, number] = [corner[0] + x, corner[1] + y];
      const known = glyphsOf(strike, look, [glyph], true, () => 0);
      if (upright) {
        const [wide, tall] = [size * h, size * look.v];
        if (known.glyphs && (TURNED.test(shown) || CORNERED.test(shown)))
          known.glyphs.upright = multiply([h, 0, 0, 0 - look.v, at[0], at[1] + BASELINE * tall], toArt);
        if (TURNED.test(shown)) {
          [a, b, c, d] = [0, 1, -1, 0];
          at = [at[0] - (BASELINE - 0.5) * wide, at[1] + tall / 2];
        } else {
          [a, b, c, d] = [1, 0, 0, 1];
          const moved = CORNERED.test(shown) ? CORNER : 0;
          at = [at[0] + moved * wide, at[1] + (BASELINE - moved) * tall];
        }
      }
      // A rule would have to follow each glyph.
      const beyond = look.beyond || look.underlined || look.struck || (look.shrunk && across === 1 && up === 1) || (upright && !!look.turn);
      if (beyond) out.unplaced = true;
      out.runs.push({
        text: shown,
        font: look.font,
        ...(look.version && { version: look.version }),
        size,
        matrix: multiply([a * h, b * h, 0 - c * look.v, 0 - d * look.v, ...at], toArt),
        ...known,
        // Joined letters cannot be set one by one, nor can the pieces of one character.
        ...((!text || JOINED.test(shown)) && { rough: true }),
        ...(upright && { centred: true }),
        smallCaps: look.smallCaps,
        ...(look.fill && { fill: look.fill }),
        fillOverprint: look.fillOverprint,
        ...(look.stroke && { stroke: look.stroke }),
      });
      const reach = size * 1.5 + (look.stroke?.width ?? 0);
      for (const px of [-reach, reach]) for (const py of [-reach, reach]) include(out.bounds, ...mapPoint(toArt, at[0] + px, at[1] + py));
    }
  }

  /** A segment's line under its text is stored as a box on the canvas. It goes with the first run that asks for one. */
  private underline(out: DocFrame, box: readonly number[], added: readonly Added[]): void {
    const under = added.find(({ look }) => look.underlined);
    const [left, top, right, bottom] = box;
    if (!under || bottom === undefined) {
      if (under) out.unplaced = true;
      return;
    }
    const { run, look, x, y, h } = under;
    (run.rules ??= []).push({ from: (left! - x) / h, to: (right! - x) / h, top: (y - top!) / look.v, thickness: (bottom - top!) / look.v });
  }
}

/** A character in the case it is drawn in, and nothing for one that only ends a line. */
const shownAs = (text: string, look: Look) => (look.capitals ? text.toUpperCase() : text).replace(CONTROL, '');

/** All of a look but its colours. */
const settingOf = ({ fill: _, stroke: __, fillOverprint: ___, ...setting }: Look) => JSON.stringify(setting);
const inkOf = ({ fill, stroke, fillOverprint }: Look) => JSON.stringify([fill, stroke, fillOverprint]);

/** Leaves out the glyphs that only end a line. */
const keptOf = (drawn: readonly Glyph[], look: Look) => drawn.filter(({ text }) => !text || shownAs(text, look));
const glyphsShown = (drawn: readonly Glyph[], look: Look) => keptOf(drawn, look).length;

/** The numbers of the glyphs that draw a run, and where they stand on its baseline: `along` takes a place in the strike to one in the run. */
function glyphsOf(strike: Strike, look: Look, drawn: readonly Glyph[], matched: boolean, along: (x: number) => number): { glyphs?: Glyphs } {
  const kept = keptOf(drawn, look);
  if (!kept.length || strike.ids.length !== strike.glyphs) return {};
  const { xs } = strike;
  return {
    glyphs: {
      ids: kept.map(({ at: i }) => strike.ids[i]!),
      ...(xs.length === strike.glyphs + 1 && { xs: kept.map(({ at: i }) => along(xs[i]!)) }),
      ...(matched && { chars: kept.map(({ text }) => shownAs(text, look)) }),
    },
  };
}

/** A glyph of a composed segment, and where it stands on the text's canvas. */
interface Composed {
  strike: Strike;
  id: number;
  x: number;
  y: number;
}
/** All glyphs of a composed segment, when the file says where each stands. */
function composedAll(strikes: readonly Strike[]): Composed[] | undefined {
  const all: Composed[] = [];
  for (const strike of strikes) {
    const { ids, glyphs, corner, xs, ys, turns } = strike;
    if (!corner || ids.length !== glyphs || xs.length !== glyphs + 1 || !ys.length || turns.length) return undefined;
    ids.forEach((id, i) => all.push({ strike, id, x: corner[0] + xs[i]!, y: corner[1] + (ys.length > 1 ? ys[i]! : ys[0]!) }));
  }
  return all;
}
const composedGlyphs = (glyphs: readonly Composed[], { x, y, h, look }: Added): Glyphs => ({
  ids: glyphs.map(({ id }) => id),
  xs: glyphs.map((glyph) => (glyph.x - x) / h),
  ys: glyphs.map((glyph) => (y - glyph.y) / look.v),
});

/** What fills a tab that starts `x` from the left of its frame: the leader of the first stop beyond it. */
function leaderAt(story: Story, char: number, x: number): string {
  return story.stops[stretchAt(story.paragraphEnds, char)]?.find((stop) => stop.at > x + 0.01)?.leader ?? '';
}

/** How much smaller than its look says the glyph at `index` of a strike is set. */
function sizeAt(strike: Strike, index: number): Size {
  let before = 0;
  for (const [count, across, up] of strike.sizes) {
    before += count;
    if (index < before) return [across, up];
  }
  return [1, 1];
}

/**
 * For each glyph of a segment, the character it draws and how many characters it stands for.
 * `exceptions` lists what is not one glyph per character: kind 0 is a character without a glyph
 * (a soft hyphen, an accent the font lacks), kind 1 is several characters in one glyph (a
 * ligature), kind 2 is one character in several glyphs, the later ones standing for none.
 */
function glyphChars(exceptions: Value | undefined, length: number, total: number): [char: number, count: number][] | undefined {
  const special = new Map<number, { kind: number; count: number }>();
  for (const e of list(exceptions)) special.set(num(at(e, '1'), -1), { kind: num(at(e, '0'), 0), count: Math.max(1, num(at(e, '2'), 1)) });
  const glyphs: [number, number][] = [];
  let char = 0;
  while (char < length) {
    const e = special.get(char);
    if (e?.kind === 0) char++;
    else if (e?.kind === 1) {
      glyphs.push([char, e.count]);
      char += e.count;
    } else {
      glyphs.push([char, 1]);
      if (e?.kind === 2) for (let i = 1; i < e.count; i++) glyphs.push([char, 0]);
      char++;
    }
  }
  return glyphs.length === total ? glyphs : undefined;
}
