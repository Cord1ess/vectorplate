/**
 * The letter shapes a design brings along. The PDF copy around Illustrator's data in an `.ai` holds
 * a cut-down font for every font its text uses, and so does the printable part of an EPS. Only
 * those shapes are read: which letter stands where comes from Illustrator's own data. So text looks
 * right on a device without its fonts, and nobody has to hand them over.
 */
import { refTo, type Shell } from './container.js';
import { toLatin } from './bytes.js';
import { Cff } from './cff.js';
import { FontFile } from './fontfile.js';
import { JOINED } from './fonts.js';
import { characterOf } from './ps/glyphnames.js';
import type { PrintedFont } from './ps/letters.js';
import type { Segment } from './ps/state.js';
import type { Heights } from './ps/truetype.js';
import { BASELINE } from './textdoc.js';
import type { Glyphs, Node, Scene, TextNode, TextRun } from './scene.js';

/** Fonts used inside see-through groups lie deeper than those of the page. The search for them ends after this many objects. */
const MOST_OBJECTS = 1000;
/** A letter's number is two bytes. */
const MOST_LETTERS = 65536;
/** Characters that leave nothing on the page: spaces, and the marks that join or part letters. */
const BLANK = /^[\s\u00ad\u200b-\u200f\u2060\ufeff]*$/;
/** Whether a character is one of those. Nearly all are plain ones that are not. */
const isBlank = (char: string) => !(char > ' ' && char < '\x7f') && BLANK.test(char);

/** One cut-down font. Letters go by the numbers they have in the full one, which is what Illustrator's data uses. */
interface Part {
  has(id: number): boolean;
  outline(id: number): readonly Segment[];
  advance(id: number): number;
  /** The plain letter for a character: 0 when the font has none, nothing when it does not say. */
  glyph(char: string): number | undefined;
  /** How high a small letter and a capital are, in ems. */
  heights?: Heights | undefined;
}

const joined = <T>(parts: readonly T[], pick: (part: T) => number | undefined): number | undefined => {
  let none: number | undefined;
  for (const part of parts) {
    const found = pick(part);
    if (found) return found;
    none ??= found;
  }
  return none;
};

/** A font as the file brings it: one or more cut-down copies, each with some of the letters. */
export class OwnFont {
  private readonly parts: Part[] = [];
  private readonly named: NamedPart[] = [];
  /** Letters that leave nothing on the page, wherever the design uses them. */
  private readonly blank = new Set<number>();
  /** What `held` and `partWith` said, until more is known of the font. */
  private runs = new Map<TextRun, Glyphs | undefined>();
  private places = new Map<number, Part | undefined>();

  add(part: Part): void {
    this.parts.push(part);
    if (part instanceof NamedPart) this.named.push(part);
  }

  /** Learns from all the text that is set in the font which letters are blank, and which is which where a copy only has names for them. */
  learn(runs: readonly TextRun[]): void {
    for (const { glyphs } of runs) glyphs?.chars?.forEach((char, i) => char && isBlank(char) && this.blank.add(glyphs.ids[i]!));
    for (const space of [' ', '\u00a0']) {
      const id = this.glyph(space);
      if (id) this.blank.add(id);
    }
    for (const part of this.named) part.learn(runs);
    this.forget();
  }
  private forget(): void {
    this.runs = new Map();
    this.places = new Map();
  }

  /** Takes over which letters are blank from another weight of the same family, which numbers its letters alike. A copy leaves out a space that ends a line. */
  learnFrom({ blank }: OwnFont): void {
    for (const id of blank) this.blank.add(id);
    this.forget();
  }

  /** The letters of a run, when every one of them is here and nothing else that it needs is missing. */
  held(run: TextRun): Glyphs | undefined {
    if (!this.runs.has(run)) {
      const glyphs = this.lettersOf(run);
      this.runs.set(run, glyphs && this.holds(run, glyphs) ? glyphs : undefined);
    }
    return this.runs.get(run);
  }
  private holds({ rules, centred, smallCaps }: TextRun, glyphs: Glyphs): boolean {
    if (!glyphs.ids.every((id) => this.blank.has(id) || this.partWith(id))) return false;
    if (smallCaps && !this.ownCapitals(glyphs)) return false;
    // What needs a measure of the font can only be drawn where the copy still tells it.
    if (centred && !this.parts.some((part) => part.heights)) return false;
    if (rules?.some((rule) => rule.top === undefined) && !this.small) return false;
    return !glyphs.upright || this.glyph(glyphs.chars?.[0] ?? '') !== undefined;
  }

  /**
   * The letters of a run. Old versions, and text that was never set anew, store none; then each
   * character is its plain letter, unless the script joins its letters.
   */
  private lettersOf({ glyphs, text, starts }: TextRun): Glyphs | undefined {
    if (glyphs) return glyphs;
    const chars = [...text];
    if (JOINED.test(text)) return undefined;
    const ids = chars.map((char) => this.glyph(char) ?? 0);
    if (!ids.every(Boolean)) return undefined;
    return { ids, chars, ...(starts?.length === chars.length && new Set(starts).size === chars.length && { xs: starts }) };
  }

  /** Small capitals the font has shapes for. Others are its capitals made smaller, and the design does not say how small. */
  private ownCapitals({ ids, chars }: Glyphs): boolean {
    return ids.every((id, i) => {
      const [char, capital] = [chars?.[i], chars?.[i]?.toUpperCase()];
      const plain = capital && this.glyph(capital);
      return char === capital || (plain !== undefined && plain !== id);
    });
  }

  private partWith(id: number): Part | undefined {
    if (!this.places.has(id))
      this.places.set(
        id,
        this.parts.find((part) => part.has(id)),
      );
    return this.places.get(id);
  }
  outline(id: number): readonly Segment[] {
    return this.partWith(id)?.outline(id) ?? [];
  }
  advance(id: number): number {
    return (this.partWith(id) ?? this.parts[0])?.advance(id) ?? 0;
  }
  glyph(char: string): number | undefined {
    return joined(this.parts, (part) => part.glyph(char));
  }
  get small(): number {
    return joined(this.parts, (part) => part.heights?.small) ?? 0;
  }
  get standing(): number {
    const capital = joined(this.parts, (part) => part.heights?.capital);
    return capital ? 0.5 + capital / 2 : BASELINE;
  }
}

/** A TrueType copy keeps the full font's numbers, with nothing at the letters that are not used. */
class FilePart implements Part {
  readonly heights;
  constructor(
    private readonly font: FontFile,
    /** The letters the PDF gives a width: it names each one it uses, also those without a shape. */
    private readonly listed: ReadonlySet<number>,
  ) {
    this.heights = font.heights;
  }
  has(id: number): boolean {
    return id < this.font.count && (this.listed.has(id) || this.font.outline(id).length > 0);
  }
  outline(id: number): readonly Segment[] {
    return this.font.outline(id);
  }
  advance(id: number): number {
    return this.font.advance(id);
  }
  glyph(char: string): number | undefined {
    return this.font.mapped ? this.font.glyph(char) : undefined;
  }
}

/** Shapes in a row, each with a name. */
interface NamedShapes {
  names(): readonly string[];
  outline(place: number): readonly Segment[];
  advance(place: number): number;
}

/** A CFF copy closes the gaps, so its letters have to be told apart in another way. */
abstract class PlacedPart<Shapes extends NamedShapes> implements Part {
  protected abstract readonly places: ReadonlyMap<number, number>;
  constructor(protected readonly font: Shapes) {}
  has(id: number): boolean {
    return this.places.has(id);
  }
  outline(id: number): readonly Segment[] {
    return this.font.outline(this.places.get(id) ?? 0);
  }
  advance(id: number): number {
    const place = this.places.get(id);
    return place === undefined ? 0 : this.font.advance(place);
  }
  glyph(_char: string): number | undefined {
    return undefined;
  }
}
/** A font for Chinese, Japanese or Korean says which number each letter had. */
class NumberedPart extends PlacedPart<Cff> {
  protected readonly places = this.font.numbersOf();
}

/** The letters an EPS printed with their numbers. */
class PrintedPart implements Part {
  private readonly plain = new Map<string, number>();
  constructor(
    private readonly letters: PrintedFont['numbers'],
    readonly heights: PrintedFont['heights'],
  ) {
    for (const [id, { char }] of letters) if (char && !this.plain.has(char)) this.plain.set(char, id);
  }
  has(id: number): boolean {
    return this.letters.has(id);
  }
  outline(id: number): readonly Segment[] {
    return this.letters.get(id)?.path ?? [];
  }
  advance(id: number): number {
    return this.letters.get(id)?.advance ?? 0;
  }
  glyph(char: string): number | undefined {
    // Where letters say which character they are, one that none of them is was not printed.
    return this.plain.get(char) ?? (this.plain.size ? 0 : undefined);
  }
}

/** Any other says only what each letter is called, and Illustrator's data which character it draws. */
class NamedPart extends PlacedPart<NamedShapes> {
  protected places: ReadonlyMap<number, number> = new Map();

  learn(runs: readonly TextRun[]): void {
    const ids = new Map<string, Set<number>>();
    for (const { glyphs } of runs)
      glyphs?.ids.forEach((id, i) => {
        const char = glyphs.chars?.[i];
        if (char) (ids.get(char) ?? ids.set(char, new Set()).get(char)!).add(id);
      });
    /** The letters that can stand for some characters: one, or several for a ligature. */
    const forms = new Map<string, number[]>();
    this.font.names().forEach((name, place) => {
      const chars = place ? spelled(name) : '';
      if (chars) (forms.get(chars) ?? forms.set(chars, []).get(chars)!).push(place);
    });
    const places = new Map<number, number>();
    // One letter for a character and one shape for it: they belong together. With more forms than one it would be a guess.
    for (const [char, [id, other]] of ids) {
      const [place, second] = forms.get(char) ?? [];
      if (place !== undefined && second === undefined && other === undefined) places.set(id!, place);
    }
    // Where the design does not say which letter draws what, its text does: the letters spell it, one after the other.
    const known = new Map([...ids].flatMap(([char, all]) => [...all].map((id) => [id, char] as const)));
    // What one line tells can be what another was waiting for.
    for (let before = -1; before < known.size;) {
      before = known.size;
      for (const { glyphs, text } of runs) {
        if (!glyphs || glyphs.chars || glyphs.ids.length > MOST_SPELLED) continue;
        // A line may keep the space it was broken at as a letter and not in its text, or more than one.
        const end = glyphs.ids.findLastIndex((id) => !BLANK.test(known.get(id) ?? '-')) + 1;
        const spelling = spell(glyphs.ids, text, known, forms) ?? spell(glyphs.ids.slice(0, end), text.trimEnd(), known, forms);
        if (!spelling) continue;
        for (const [id, chars] of spelling) {
          known.set(id, chars);
          const [place, second] = forms.get(chars) ?? [];
          if (place !== undefined && second === undefined) places.set(id, place);
        }
      }
    }
    this.places = places;
  }
}

/** The characters a letter's name stands for: `f_i` → fi, `a.alt` → a. */
const spelled = (name: string): string =>
  characterOf(name)?.normalize('NFKC') ??
  name
    .split('.')[0]!
    .split('_')
    .map((part) => characterOf(part) ?? '\0')
    .join('')
    .replace(/.*\0.*/, '');

/** Lines longer than this are not spelled out. */
const MOST_SPELLED = 400;

/**
 * Matches a line's letters with its text where some of them are unknown: each stands for one
 * character, or for as many as a ligature of the font has. Gives what every letter stands for when
 * there is only one way to do it.
 */
export function spell(
  ids: readonly number[],
  text: string,
  known: ReadonlyMap<number, string>,
  forms: ReadonlyMap<string, unknown>,
): Map<number, string> | undefined {
  const ligatures = [...forms.keys()].filter((chars) => [...chars].length > 1);
  const found: Map<number, string>[] = [];
  let steps = 0;
  const follow = (i: number, at: number, told: Map<number, string>): void => {
    if (found.length > 1 || ++steps > MOST_SPELLED * 50) return;
    if (i === ids.length) return void (at === text.length && found.push(new Map(told)));
    const id = ids[i]!;
    const sure = known.get(id) ?? told.get(id);
    if (sure !== undefined) {
      if (text.startsWith(sure, at)) follow(i + 1, at + sure.length, told);
      return;
    }
    const [next] = text.slice(at, at + 2);
    for (const chars of [...(next ? [next] : []), ...ligatures]) {
      if (!text.startsWith(chars, at)) continue;
      told.set(id, chars);
      follow(i + 1, at + chars.length, told);
      told.delete(id);
    }
  };
  follow(0, 0, new Map());
  return found.length === 1 && steps <= MOST_SPELLED * 50 ? found[0] : undefined;
}

/** Every text object of a scene once, also those in masks, symbols and pattern tiles. */
export function* textsOf(nodes: readonly Node[], seen = new Set<Node>()): Generator<TextNode> {
  for (const node of nodes) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.type === 'text') yield node;
    else if (node.type === 'group') yield* textsOf(node.children, seen);
    else if (node.type === 'tiles') yield* textsOf([node.tile.art], seen);
    if (node.mask) yield* textsOf(node.mask.nodes, seen);
  }
}

const familyOf = (scene: Scene, font: number) => scene.fonts[font]!.name.split('-')[0]!;

/** Fonts of a file that are being read, by the number of their object. */
export type Gathered = Map<number, Promise<Brought | undefined>>;
interface Brought {
  name: string;
  part: Part;
}

/** Starts to read the fonts that the pages name, before it is known what the text needs: they then come in while the document is still unpacked. */
export function gatherFonts(shell: Shell): Gathered {
  const gathered: Gathered = new Map();
  const start = async () => {
    const lists = await Promise.all((await pageResources(shell)).map((resources) => shell.follow(resources, 'Font')));
    for (const id of lists.flatMap((list) => numbersIn(list, new Set()))) void gather(shell, id, gathered);
  };
  // What fails here is asked for again once it is needed.
  start().catch(() => undefined);
  return gathered;
}
const pageResources = async (shell: Shell) => Promise.all((await shell.pages()).map((page) => shell.follow(page, 'Resources')));

/** The font at `id`, read once. One that gave nothing is let go of: the file's index may have been wrong at that time. */
function gather(shell: Shell, id: number, gathered: Gathered, wanted?: ReadonlyMap<string, number>): Promise<Brought | undefined> {
  let font = gathered.get(id);
  if (!font) {
    font = fontAt(shell, id, wanted).catch(() => undefined);
    gathered.set(id, font);
    void font.then((found) => found ?? gathered.delete(id));
  }
  return font;
}

/**
 * The fonts a scene can be drawn with from its own file, in the order of `Scene.fonts`. The search
 * goes on from the pages into their groups while text is left whose letters are not found.
 */
export async function ownFonts(scene: Scene, shell: Shell, gathered: Gathered = new Map()): Promise<(OwnFont | undefined)[]> {
  const runs = runsOf(scene);
  const fonts = scene.fonts.map((): OwnFont | undefined => undefined);
  const wanted = new Map(scene.fonts.flatMap(({ name }, i) => (runs[i]!.length ? [[name, i] as const] : [])));
  if (!wanted.size) return fonts;
  const seen = new Set<number>();
  let level = await pageResources(shell);
  while (level.length) {
    const refs = (await Promise.all(level.map((resources) => shell.follow(resources, 'Font')))).flatMap((list) => numbersIn(list, seen));
    const changed = new Set<number>();
    for (const found of await Promise.all(refs.map((id) => gather(shell, id, gathered, wanted)))) {
      const at = found && wanted.get(found.name);
      if (at === undefined) continue;
      (fonts[at] ??= new OwnFont()).add(found!.part);
      changed.add(at);
    }
    for (const at of changed) fonts[at]!.learn(runs[at]!);
    if (changed.size)
      for (const [i, font] of fonts.entries())
        for (const [j, other] of fonts.entries()) if (i !== j && font && other && familyOf(scene, i) === familyOf(scene, j)) font.learnFrom(other);
    if (runs.every((list, i) => list.every((run) => fonts[i]?.held(run)))) break;
    level = await deeper(shell, level, seen);
  }
  return fonts;
}

/** The fonts, by their place in `Scene.fonts`, with text that `own` does not have all letters of. Only for these is a file of the font of use. */
export function lackingFonts(scene: Scene, own: readonly (OwnFont | undefined)[]): ReadonlySet<number> {
  return new Set(runsOf(scene).flatMap((runs, i) => (runs.length && runs.every((run) => own[i]?.held(run)) ? [] : [i])));
}

/** The same from the letters that the printable part of an EPS painted. */
export function printedFonts(scene: Scene, printed: ReadonlyMap<string, PrintedFont>): (OwnFont | undefined)[] {
  const runs = runsOf(scene);
  return scene.fonts.map(({ name }, i) => {
    // A font for Chinese, Japanese or Korean is printed once for each way its lines run, which is written behind its name.
    const found = [...printed].filter(([brought]) => brought === name || (brought.startsWith(`${name}-`) && /-[HV]$/.test(brought)));
    if (!found.length) return undefined;
    const font = new OwnFont();
    for (const [, { numbers, names, heights }] of found) {
      if (numbers.size) font.add(new PrintedPart(numbers, heights));
      const letters = [...names];
      if (!letters.length) continue;
      font.add(
        new NamedPart({
          names: () => ['.notdef', ...letters.map(([letter]) => letter)],
          outline: (place) => letters[place - 1]?.[1].path ?? [],
          advance: (place) => letters[place - 1]?.[1].advance ?? 0,
        }),
      );
    }
    font.learn(runs[i]!);
    return font;
  });
}

/** The text that is set in each font. */
function runsOf(scene: Scene): TextRun[][] {
  const runs = scene.fonts.map((): TextRun[] => []);
  for (const text of textsOf(scene.layers.flatMap((layer) => layer.nodes))) for (const run of text.runs) runs[run.font]?.push(run);
  return runs;
}

/** The objects a list points to that were not looked at before. */
export function numbersIn(list: string, seen: Set<number>): number[] {
  const ids: number[] = [];
  for (const [, digits] of list.matchAll(/(\d+)\s+\d+\s+R/g)) {
    const id = Number(digits);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** The resources of the groups, patterns and masks that these resources name. */
export async function deeper(shell: Shell, level: readonly string[], seen: Set<number>): Promise<string[]> {
  // All that can be is asked for at once: over a network each wait costs far more than what is read.
  const kinds = ['XObject', 'Pattern', 'ExtGState'];
  const lists = await Promise.all(kinds.flatMap((kind) => level.map(async (resources) => ({ kind, list: await shell.follow(resources, kind) }))));
  const wanted = lists.flatMap(({ kind, list }) =>
    seen.size > MOST_OBJECTS
      ? []
      : numbersIn(list, seen)
          .slice(0, MOST_OBJECTS)
          .map((id) => ({ kind, id })),
  );
  const found = await Promise.all(
    wanted.map(async ({ kind, id }) => {
      const text = await shell.object(id);
      const mask = /\/SMask\b/.test(text) && kind === 'ExtGState' ? refTo(await shell.follow(text, 'SMask'), 'G') : undefined;
      const art = mask === undefined ? text : await shell.object(mask);
      return /\/Resources\b/.test(art) ? shell.follow(art, 'Resources') : undefined;
    }),
  );
  return found.filter((resources) => resources !== undefined);
}

/** A font of the PDF copy, when it is one of those `wanted` and in a form that keeps its letters apart. */
async function fontAt(shell: Shell, id: number, wanted?: ReadonlyMap<string, number>): Promise<Brought | undefined> {
  let font = await shell.object(id);
  const name = nameOf(font);
  if (wanted && !wanted.has(name)) return undefined;
  const whole = /\/Subtype\s*\/Type0\b/.test(font);
  if (whole) {
    const list = refTo(font, 'DescendantFonts');
    const inner = /\/DescendantFonts\s*\[\s*(\d+)/.exec(font)?.[1] ?? (list === undefined ? undefined : /(\d+)\s+\d+\s+R/.exec(await shell.object(list))?.[1]);
    font = await shell.object(Number(inner));
    // With a list of its own the letters were numbered anew.
    if (/\/CIDToGIDMap\s+\d/.test(font)) return undefined;
  }
  const descriptor = await shell.follow(font, 'FontDescriptor');
  const file = refTo(descriptor, 'FontFile2') ?? refTo(descriptor, 'FontFile3');
  if (file === undefined) return undefined;
  const data = await shell.stream(file);
  const tag = toLatin(data.subarray(0, 4));
  if (data[0] === 1 && data[1] === 0 && tag !== '\0\x01\0\0') {
    const cff = new Cff(data);
    return { name, part: cff.numbered ? new NumberedPart(cff) : new NamedPart(cff) };
  }
  const known = FontFile.open(data, name);
  return known && { name, part: new FilePart(known, whole ? listedIn(await widthsOf(shell, font)) : new Set()) };
}

/** `/ABCDEF+Some#20Font` is a cut-down copy of "Some Font". */
const nameOf = (font: string): string =>
  (/\/BaseFont\s*\/([^\s/<>[\]()]+)/.exec(font)?.[1] ?? '')
    .replace(/^[A-Z]{6}\+/, '')
    .replace(/#([0-9a-fA-F]{2})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

async function widthsOf(shell: Shell, font: string): Promise<string> {
  const ref = refTo(font, 'W');
  if (ref !== undefined) return shell.object(ref);
  return /\/W\s*(\[(?:[^[\]]|\[[^\]]*\])*\])/.exec(font)?.[1] ?? '';
}

/** The letters a list of widths names: `3 [164] 7 9 500` is letters 3, 7, 8 and 9. */
function listedIn(widths: string): Set<number> {
  const listed = new Set<number>();
  for (const m of widths.replace(/^\s*\[/, '').matchAll(/(\d+)\s*\[([^\]]*)\]|(\d+)\s+(\d+)\s+[\d.-]+/g)) {
    const from = Number(m[1] ?? m[3]);
    const count = m[1] === undefined ? Number(m[4]) - from + 1 : m[2]!.trim().split(/\s+/).length;
    for (let id = from; id < Math.min(from + count, MOST_LETTERS); id++) listed.add(id);
    if (listed.size >= MOST_LETTERS) break;
  }
  return listed;
}
