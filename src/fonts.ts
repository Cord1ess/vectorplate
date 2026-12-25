/**
 * Finding a font on the device from the name a design gives it. Designs name fonts the
 * PostScript way (`MyriadPro-BoldIt`), browsers find them by family, weight and slant.
 */
import type { FontUse, TextRun } from './scene.js';

export interface FontLook {
  /** Family names to try, best first. */
  families: string[];
  weight: number;
  italic: boolean;
  stretch: 'condensed' | 'normal' | 'expanded';
  /** What to draw with when none of the families is there. */
  fallback: 'serif' | 'sans-serif' | 'monospace';
}

/** Longer words first, so `semibold` is not read as `bold`. */
const WEIGHTS: [RegExp, number][] = [
  [/thin|hairline/, 100],
  [/extra ?light|ultra ?light/, 200],
  [/semi ?bold|demi ?bold|demi/, 600],
  [/extra ?bold|ultra ?bold|heavy/, 800],
  [/black|blk|ultra/, 900],
  [/bold|bd/, 700],
  [/light|lt/, 300],
  [/medium|md/, 500],
];
const SERIF = /times|garamond|caslon|minion|georgia|baskerville|bodoni|didot|palatino|serif|roman|century|book antiqua|cambria/;
const MONO = /courier|mono|consol|typewriter/;

/** `TimesNewRomanPSMT` → `Times New Roman`, `HelveticaNeueLTStd` → `Helvetica Neue LT Std`. */
const spaced = (name: string) =>
  name
    .replace(/(?:PS)?MT$|PS$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();

/** `style` is the style name when the design stores one; otherwise it is taken from the name after its hyphen. */
export function lookOf(name: string, style?: string): FontLook {
  const plain = name.replace(/^[A-Z]{6}\+/, '');
  const cut = plain.lastIndexOf('-');
  const base = cut > 0 ? plain.slice(0, cut) : plain;
  const styleName = style ?? (cut > 0 ? plain.slice(cut + 1) : '');
  const words = spaced(styleName).toLowerCase();
  const family = spaced(base) || plain;
  const weight = WEIGHTS.find(([word]) => word.test(words))?.[1] ?? 400;
  const italic = /italic|oblique|obl\b|\bit\b|it$/.test(words);
  const stretch = /cond|\bcn\b|narrow|compressed/.test(words) ? 'condensed' : /expanded|extended|\bext?\b|wide/.test(words) ? 'expanded' : 'normal';
  // Some systems list each weight as a family of its own, like "Segoe UI Semibold".
  const own = spaced(styleName.replace(/italic|oblique|regular|roman/gi, ''));
  const families = [...new Set([family, ...(own ? [`${family} ${own}`] : [])])];
  const all = `${family} ${plain}`.toLowerCase();
  return { families, weight, italic, stretch, fallback: MONO.test(all) ? 'monospace' : SERIF.test(all) ? 'serif' : 'sans-serif' };
}

const quoted = (family: string) => `"${family.replace(/["\\]/g, '')}"`;

/** A canvas `font` value: the family first, then what to use when it is missing. */
export function cssFont(look: FontLook, family: string | undefined, size: number, fallback: string = look.fallback): string {
  const stretch = look.stretch === 'normal' ? '' : `${look.stretch} `;
  return `${look.italic ? 'italic ' : ''}${look.weight} ${stretch}${size}px ${family ? `${quoted(family)}, ` : ''}${fallback}`;
}

/**
 * The first family that is on the device. A browser does not say whether it has a font,
 * but text in a font it has is the same width whatever would have stood in for it.
 */
export function familyOnDevice(look: FontLook, width: (font: string) => number): string | undefined {
  return look.families.find((family) => width(cssFont(look, family, 64, 'monospace')) === width(cssFont(look, family, 64, 'serif')));
}

/** A design's font matched to this device. Without a `family`, nothing like it is here and `look.fallback` stands in. */
export interface DeviceFont {
  look: FontLook;
  family?: string;
}

/** A font known under the design's own name is that exact face: asking for bold on top would thicken it twice. */
export const exactFont = ({ name, style }: FontUse): DeviceFont => ({
  look: { ...lookOf(name, style), families: [name], weight: 400, italic: false, stretch: 'normal' },
  family: name,
});

export function fontOnDevice({ name, style }: FontUse, width: (font: string) => number): DeviceFont {
  const exact = exactFont({ name, style });
  if (familyOnDevice(exact.look, width)) return exact;
  const look = lookOf(name, style);
  const family = familyOnDevice(look, width);
  return { look, ...(family && { family }) };
}

/** How a run is set so that it fills the room the design gives it. */
export interface Fit {
  /** More space in each gap between words, in points. */
  word: number;
  /**
   * What is set in one go: where along the baseline it starts, the space after each of its
   * characters, and how much wider than itself each letter is drawn, 1 for as it is.
   */
  pieces: [text: string, x: number, letter: number, stretch: number][];
}
/** Scripts whose letters join or run right to left. Only the browser can set them, a whole word at a time. */
export const JOINED = /[\u0590-\u08ff\u0900-\u0dff\ufb1d-\ufdff\ufe70-\ufeff]/;
/** A word has letters or digits. A row of marks alone, such as the dots that lead to a tab stop, has none. */
const WORD = /[\p{L}\p{N}]/u;
/**
 * A stand-in's letters are moved together or apart by no more than this for each point of the size.
 * Browsers draw letters that are squeezed sideways thinner than others, so the letters keep their
 * shape as long as moving them is enough.
 */
const TIGHTEST = -0.08;
const LOOSEST = 0.25;
/** Beyond that they are drawn narrower or wider, never so much that they cannot be read. */
const within = (stretch: number) => Math.min(1.6, Math.max(0.6, stretch));

/** How `count` characters of a stand-in, `natural` wide, are made to take `room`: the space after each and the stretch. */
function spread(room: number, natural: number, count: number, size: number): [letter: number, stretch: number] {
  const letter = Math.min(LOOSEST * size, Math.max(TIGHTEST * size, (room - natural) / count));
  const stretch = within(room / (natural + count * letter));
  return [letter, Math.abs(stretch - 1) < 1e-6 ? 1 : stretch];
}

/**
 * `natural` measures text as this device's font sets it, unspaced.
 *
 * The design's own font goes exactly where the design has each character, or is spaced out to the
 * stored width: between words when there are gaps, as a justified line is, otherwise between letters.
 * A stand-in's letters have other widths. Where the design places every character, each word is set
 * whole from where it starts and takes the room the design gives that word, so words neither run
 * together nor drift along the line. Marks that stand alone keep their own places. A word in a
 * script that joins its letters is set whole in any font, as wide as the browser makes it.
 * Otherwise the whole run takes its width.
 */
export function fitOf(
  { text, size, starts, width, tracking = 0 }: Pick<TextRun, 'text' | 'size' | 'starts' | 'width' | 'tracking'>,
  natural: (text: string) => number,
  standIn: boolean,
): Fit {
  const count = (piece: string) => Math.max(1, [...piece].length);
  if (starts) {
    const pieces: Fit['pieces'] = [];
    /** Up to here the marks of a row are each set alone. */
    let marks = 0;
    for (let i = 0, j = 1; i < text.length; i = j++) {
      let [whole, joined] = [false, false];
      if (text[i] !== ' ' && i >= marks) {
        let end = j;
        while (end < text.length && text[end] !== ' ') end++;
        const word = text.slice(i, end);
        joined = JOINED.test(word);
        whole = joined || (standIn && WORD.test(word));
        if (whole) j = end;
        else marks = end;
      }
      // What shares a place is one piece: a ligature, or a mark on its letter.
      while (j < text.length && starts[j] === starts[j - 1]) j++;
      if (text[i] === ' ') continue;
      const piece = text.slice(i, j);
      const start = starts[i] ?? 0;
      // The room ends where the next character starts, or where the run does.
      const room = (starts[j] ?? width ?? NaN) - start;
      const fitted = whole && !joined;
      const [letter, stretch] = fitted && room > 0 ? spread(room, natural(piece), count(piece), size) : [fitted ? tracking : 0, 1];
      pieces.push([piece, start, letter, stretch]);
    }
    return { word: 0, pieces };
  }
  if (width === undefined || !(width > 0) || !text) return { word: 0, pieces: [[text, 0, tracking, 1]] };
  if (standIn) return { word: 0, pieces: [[text, 0, ...spread(width, natural(text), count(text), size)]] };
  const spare = width - count(text) * tracking - natural(text);
  const gaps = text.split(' ').length - 1;
  return gaps ? { word: spare / gaps, pieces: [[text, 0, tracking, 1]] } : { word: 0, pieces: [[text, 0, tracking + spare / count(text), 1]] };
}
