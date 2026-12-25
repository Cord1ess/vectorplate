/** Letter shapes from the font dictionaries a PostScript program builds. */
import { characterOf, STANDARD } from './glyphnames.js';
import { SEGMENT, type Room } from './limits.js';
import { Arr, Dict, Name, Str, type PsValue } from './objects.js';
import type { Segment } from './state.js';
import { TrueType, type Heights } from './truetype.js';
import { Type1 } from './type1.js';

/** One letter: its outline in the font's own units, and how far the pen moves after it. */
export interface Letter {
  path: readonly Segment[];
  advance: number;
}

/** The shapes a program painted with one font, in ems: by the number a letter has in the full font, or by its name. */
export interface PrintedFont {
  numbers: Map<number, Letter & { char?: string }>;
  names: Map<string, Letter>;
  heights?: Heights | undefined;
}

/** Printed fonts by their names. */
export type PrintedFonts = Map<string, PrintedFont>;

export const nameOf = (font: Dict): string => {
  const name = font.get('FontName') ?? font.get('CIDFontName');
  // Without the mark of a font cut down to the letters in use, and of a copy with other codes.
  return (name instanceof Name ? name.text : name instanceof Str ? name.toString() : '').replace(/^[A-Z]{6}\+/, '').replace(/\*\d+$/, '');
};

/** The name a font's encoding gives a code. */
export function nameAt(font: Dict, code: number): string {
  const encoding = font.get('Encoding');
  const name = encoding instanceof Arr ? encoding.items[code] : undefined;
  return name instanceof Name ? name.text : '.notdef';
}

/** The letter a font that numbers its letters keeps under a number: its place in the font's TrueType data. */
function placeOf(font: Dict, number: number): number | undefined {
  const map = font.get('CIDMap');
  if (typeof map === 'number') return number + map;
  if (map instanceof Dict) {
    const place = map.get(number);
    return typeof place === 'number' ? place : undefined;
  }
  const size = Number(font.get('GDBytes') ?? 2);
  let at = number * size;
  for (const part of map instanceof Str ? [map] : map instanceof Arr ? map.items : []) {
    if (!(part instanceof Str)) return undefined;
    if (at + size <= part.bytes.length) return part.bytes.subarray(at, at + size).reduce((sum, byte) => sum * 256 + byte, 0);
    at -= part.bytes.length;
  }
  return undefined;
}

const bytesOf = (v: PsValue | undefined) => (v instanceof Str ? v.bytes : undefined);

export class Letters {
  /** The reader for a font's data, by the object that holds the data. Null when the data cannot be read. */
  private readonly readers = new WeakMap<object, TrueType | Type1 | null>();
  private readonly made = new WeakMap<object, Map<string | number, Letter>>();

  constructor(private readonly room: Room) {}

  /**
   * The letter a font has for a code, or for a number in a font that numbers its letters.
   * Undefined when the font holds no shape for it.
   */
  letter(font: Dict, code: number): Letter | undefined {
    try {
      if (font.get('sfnts') instanceof Arr) return this.fromTrueType(font, code);
      if (font.get('CIDFontType') === 0) return this.fromNumbered(font, code);
      return font.get('FontType') === 1 ? this.fromType1(font, code) : undefined;
    } catch (error) {
      // Broken font data loses that letter, not the page.
      if (error instanceof RangeError) return undefined;
      throw error;
    }
  }

  /** Writes a letter into the list of its font. */
  note(font: Dict, code: number, letter: Letter, fonts: PrintedFonts): void {
    const name = nameOf(font);
    let printed = fonts.get(name);
    if (!printed) fonts.set(name, (printed = { numbers: new Map(), names: new Map() }));
    const numbered = font.get('CIDFontType') !== undefined;
    const data = font.get('sfnts');
    if (data instanceof Arr) {
      const place = this.placeIn(font, code);
      printed.heights ??= (this.readers.get(data) as TrueType).heights;
      if (place === undefined || printed.numbers.has(place)) return;
      const char = numbered ? undefined : characterOf(nameAt(font, code));
      printed.numbers.set(place, { ...letter, ...(char && { char }) });
      return;
    }
    // Fonts of this kind are drawn a thousand units to the em.
    const inEms = (): Letter => ({ path: letter.path.map(([verb, ...xy]): Segment => [verb, ...xy.map((v) => v / 1000)]), advance: letter.advance / 1000 });
    if (numbered) {
      if (!printed.numbers.has(code)) printed.numbers.set(code, inEms());
    } else if (!printed.names.has(nameAt(font, code))) printed.names.set(nameAt(font, code), inEms());
  }

  private placeIn(font: Dict, code: number): number | undefined {
    const strings = font.get('CharStrings');
    const named = () => (strings instanceof Dict ? (strings.get(nameAt(font, code)) ?? strings.get('.notdef')) : undefined);
    const place = font.get('CIDFontType') === undefined ? named() : placeOf(font, code);
    return typeof place === 'number' ? place : undefined;
  }

  private once(holder: object, key: string | number, make: () => Letter | undefined): Letter | undefined {
    let made = this.made.get(holder);
    if (!made) this.made.set(holder, (made = new Map()));
    let letter = made.get(key);
    if (!letter && (letter = make())) {
      this.room.take(SEGMENT * (letter.path.length + 1));
      made.set(key, letter);
    }
    return letter;
  }

  private fromTrueType(font: Dict, code: number): Letter | undefined {
    const data = font.get('sfnts') as Arr;
    let reader = this.readers.get(data);
    if (reader === undefined) {
      const parts = data.items.flatMap((part) => bytesOf(part) ?? []);
      this.room.take(parts.reduce((sum, part) => sum + part.length, 0));
      try {
        reader = new TrueType(parts);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        reader = null;
      }
      this.readers.set(data, reader);
    }
    if (!(reader instanceof TrueType)) return undefined;
    const place = this.placeIn(font, code);
    if (place === undefined) return undefined;
    // Letters may be handed over one by one instead of standing in the font's own table, each after a few numbers of its own.
    const handed = font.get('GlyphDirectory');
    const skip = 2 * Number(font.get('MetricsCount') ?? 0);
    const given = (index: number) =>
      bytesOf(handed instanceof Dict ? handed.get(index) : handed instanceof Arr ? handed.items[index] : undefined)?.subarray(skip);
    const make = (): Letter => ({ path: reader.outline(place, given), advance: reader.advance(place) });
    // A letter that has not been handed over yet may still come.
    return handed instanceof Dict && !given(place) ? make() : this.once(handed instanceof Dict || handed instanceof Arr ? handed : data, place, make);
  }

  /**
   * A letter of a font that numbers its letters and draws them the Type 1 way, handed over one by one:
   * each starts with which of the font's sets of settings it is drawn with.
   */
  private fromNumbered(font: Dict, number: number): Letter | undefined {
    const handed = font.get('GlyphDirectory');
    if (!(handed instanceof Dict || handed instanceof Arr)) return undefined;
    const entry = bytesOf(handed instanceof Dict ? handed.get(number) : handed.items[number]);
    if (!entry) return undefined;
    return this.once(handed, number, () => {
      const lead = Number(font.get('FDBytes') ?? 0);
      const sets = font.get('FDArray');
      const set = sets instanceof Arr ? sets.items[entry.subarray(0, lead).reduce((sum, byte) => sum * 256 + byte, 0)] : undefined;
      const own = set instanceof Dict ? set.get('Private') : undefined;
      const from = (key: string) => (own instanceof Dict ? own.get(key) : undefined);
      // The shared pieces lie in the font's data, behind a list of where each starts.
      const data = bytesOf(font.get('GlyphData'));
      const [list, size, most] = [Number(from('SubrMapOffset') ?? 0), Number(from('SDBytes') ?? 0), Number(from('SubrCount') ?? 0)];
      const startOf = (index: number) => data!.subarray(list + index * size, list + (index + 1) * size).reduce((sum, byte) => sum * 256 + byte, 0);
      const noise = from('lenIV');
      const reader = new Type1(
        () => entry.subarray(lead),
        (index) => (data && size > 0 && index >= 0 && index < most ? data.subarray(startOf(index), startOf(index + 1)) : undefined),
        typeof noise === 'number' ? noise : 4,
        () => undefined,
      );
      return reader.letter('');
    });
  }

  private fromType1(font: Dict, code: number): Letter | undefined {
    const strings = font.get('CharStrings');
    if (!(strings instanceof Dict)) return undefined;
    let reader = this.readers.get(strings);
    if (!reader) {
      const own = font.get('Private');
      const [pieces, noise] = own instanceof Dict ? [own.get('Subrs'), own.get('lenIV')] : [];
      reader = new Type1(
        (name) => bytesOf(strings.get(name)),
        (index) => bytesOf(pieces instanceof Arr ? pieces.items[index] : undefined),
        typeof noise === 'number' ? noise : 4,
        (at) => STANDARD[at],
      );
      this.readers.set(strings, reader);
    }
    const name = nameAt(font, code);
    const type1 = reader as Type1;
    return this.once(strings, strings.get(name) instanceof Str ? name : '.notdef', () => type1.letter(strings.get(name) instanceof Str ? name : '.notdef'));
  }
}
