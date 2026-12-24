/**
 * Fonts and the operators that set text. Letters are drawn from the outlines a file brings;
 * text in a font the file does not bring is left to a font of the device.
 */
import { emptyBounds, include, invert, mapPoint, multiply, type Bounds, type Matrix, type TextRun } from '../scene.js';
import { characterOf, ENCODINGS, roughWidthsOf, widthsOf } from './basefonts.js';
import type { SceneWriter } from './canvas.js';
import { decode } from './cmap.js';
import { numbersIn } from './functions.js';
import type { Interpreter } from './interpreter.js';
import { Letters, nameAt, type Letter } from './letters.js';
import { ENTRY, OBJECT } from './limits.js';
import { Arr, Dict, isProc, Name, PsError, Str, type PsValue } from './objects.js';
import type { GState, Segment } from './state.js';

const UNIT: Matrix = [0.001, 0, 0, 0.001, 0, 0];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** Where a letter hangs in a line that runs downwards when its font does not say: this far above its baseline, in ems. */
const HANGS = 0.88;

/** What setting text needs from the rest of the drawing operators. */
export interface Easel {
  /** The graphics state in force. */
  readonly gs: GState;
  copyOf(from: Dict): Dict;
  matrixOf(v: PsValue): Matrix;
  /** The current point in user space. */
  here(): [number, number];
  /** Moves the current point, in user space. */
  moveTo(x: number, y: number): void;
  /** Adds to the current path, in page points. */
  append(path: readonly Segment[]): void;
  fill(path: readonly Segment[], evenOdd: boolean): void;
  /** Paints text that a font of the device draws, in the colour in force. */
  type(run: Omit<TextRun, 'fill' | 'fillOverprint'>, bounds: Bounds): void;
  /** Runs a letter's own drawing in a state of its own, with or without paint. */
  apart(ctm: Matrix, paints: boolean, run: () => void): void;
}

/** One character of a string that is being set: the font that holds its letter, and its code there. */
interface Char {
  font: Dict;
  code: number;
  /** The code as the string writes it. */
  written: number;
  /** Maps the letter's own units to user space, at the origin. */
  matrix: Matrix;
  /** The line runs downwards, and the font's size is this many of the letter's units. */
  down?: number;
}
/** A character a font of the device is to draw, with where it starts and ends from the start of its string, in user space. */
interface Typed {
  char: Char;
  text: string;
  from: readonly [number, number];
  to: readonly [number, number];
  /** Its place is the one the file means, not a guess from widths this engine does not have. */
  sure: boolean;
}
/** How far the pen moves after a character, given how far the font itself would move it. */
type Spacing = (char: Char, i: number, own: readonly [number, number]) => readonly [number, number];
type Mode = 'paint' | 'outline' | 'measure';

const nameOf = (font: Dict): string => {
  const name = font.get('FontName') ?? font.get('CIDFontName');
  // Without the mark of a font cut down to the letters in use, and of a copy with other codes.
  return (name instanceof Name ? name.text : name instanceof Str ? name.toString() : '').replace(/^[A-Z]{6}\+/, '').replace(/\*\d+$/, '');
};

export function addText(ps: Interpreter, out: SceneWriter, easel: Easel): void {
  const on = (name: string, run: () => void) => ps.define(name, run);
  const letters = new Letters(ps.room);
  const matrixIn = (font: Dict): Matrix => {
    const own = font.get('FontMatrix');
    return own === undefined ? UNIT : easel.matrixOf(own);
  };

  // Fonts
  const directory = ps.systemdict.map.get('FontDirectory') as Dict;
  const encodings = new Map(Object.entries(ENCODINGS).map(([name, list]) => [name, new Arr(list.map((letter) => new Name(letter, false)))]));
  ps.systemdict.map.set('StandardEncoding', encodings.get('Standard')!).set('ISOLatin1Encoding', encodings.get('ISOLatin1')!);
  on('findencoding', () => {
    const found = encodings.get(String(ps.key()).replace(/Encoding$/, ''));
    if (!found) throw new PsError('undefinedresource');
    ps.push(found);
  });
  on('definefont', () => {
    const font = ps.pop();
    const key = ps.key();
    if (font instanceof Dict) font.map.set('FID', new Name(String(key), false));
    directory.map.set(key, font);
    ps.push(font);
  });
  on('undefinefont', () => void directory.map.delete(ps.key()));
  /** A font by its name. One the file did not bring has no letter shapes: a font of the device draws its text. */
  const findFont = (name: PsValue): Dict => {
    const key = name instanceof Name ? name.text : name instanceof Str ? name.toString() : '';
    const known = directory.map.get(key);
    if (known instanceof Dict) return known;
    ps.room.take(4 * OBJECT + 7 * ENTRY);
    const own = /^Symbol/.test(key) ? 'Symbol' : /Dingbats/.test(key) ? 'ZapfDingbats' : 'Standard';
    const font = new Dict();
    font.map
      .set('FontName', name)
      .set('FontType', 1)
      .set('FontMatrix', new Arr([...UNIT]))
      .set('FontBBox', new Arr([0, -200, 1000, 800]))
      .set('Encoding', encodings.get(own)!)
      .set('CharStrings', new Dict())
      .set('Private', new Dict());
    return font;
  };
  on('findfont', () => ps.push(findFont(ps.pop())));
  const scaled = (font: Dict, by: Matrix): Dict => {
    const copy = easel.copyOf(font);
    copy.map.set('FontMatrix', new Arr([...multiply(matrixIn(font), by)]));
    return copy;
  };
  on('scalefont', () => {
    const s = ps.number();
    ps.push(scaled(ps.as(Dict), [s, 0, 0, s, 0, 0]));
  });
  on('makefont', () => {
    const by = easel.matrixOf(ps.pop());
    ps.push(scaled(ps.as(Dict), by));
  });
  on('setfont', () => void (easel.gs.font = ps.as(Dict)));
  on('currentfont', () => ps.push(easel.gs.font ?? findFont(new Name('Helvetica', false))));
  on('rootfont', () => ps.exec(ps.lookUp('currentfont')));
  on('selectfont', () => {
    const size = ps.pop();
    const font = findFont(ps.pop());
    easel.gs.font = scaled(font, typeof size === 'number' ? [size, 0, 0, size, 0, 0] : easel.matrixOf(size));
  });
  /** Something a program names: itself when it is already there, or what is kept under the name. */
  const resource = (value: PsValue, category: string): PsValue => {
    if (value instanceof Dict) return value;
    ps.push(value, new Name(category, false));
    ps.exec(ps.lookUp('findresource'));
    return ps.pop();
  };
  on('composefont', () => {
    const parts = ps.as(Arr);
    const map = resource(ps.pop(), 'CMap');
    const key = ps.key();
    const fonts = parts.items.map((part) => {
      try {
        return resource(part, 'CIDFont');
      } catch (error) {
        if (!(error instanceof PsError)) throw error;
        return findFont(part);
      }
    });
    ps.room.take(4 * OBJECT + 8 * ENTRY);
    const font = new Dict();
    font.map
      .set('FontName', new Name(String(key), false))
      .set('FontType', 0)
      .set('FMapType', 9)
      .set('FontMatrix', new Arr([1, 0, 0, 1, 0, 0]))
      .set('CMap', map)
      .set('WMode', map instanceof Dict ? (map.get('WMode') ?? 0) : 0)
      .set('Encoding', new Arr(fonts.map((_, i) => i)))
      .set('FDepVector', new Arr(fonts))
      .set('FID', new Name(String(key), false));
    directory.map.set(key, font);
    ps.push(font);
  });
  on('setcachelimit', () => void ps.pop());
  on('cachestatus', () => ps.push(0, 1e6, 0, 1e4, 0, 1e4, 1e5));
  on('setcacheparams', () => void ps.stack.splice(ps.stack.length - ps.countToMark() - 1));
  on('currentcacheparams', () => ps.push(1e5, 1e5));

  // Letters
  /** What a letter that draws itself said of how far the pen moves after it, in its own units. */
  let told: [number, number] = [0, 0];
  on('setcharwidth', () => void (told = ps.numbers(2) as [number, number]));
  on('setcachedevice', () => void (told = ps.numbers(6).slice(0, 2) as [number, number]));
  on('setcachedevice2', () => void (told = ps.numbers(10).slice(0, 2) as [number, number]));
  /** Runs the drawing of a letter that draws itself, and returns how far the pen moves after it. */
  const drawn = (char: Char, build: Arr, ctm: Matrix, paints: boolean): [number, number] => {
    const outer = told;
    told = [0, 0];
    // A font that numbers its letters is handed the number, one with BuildChar the code, any other the letter's name.
    const which = char.font.get('CIDFontType') !== undefined || char.font.get('BuildChar') ? char.code : new Name(nameAt(char.font, char.code), false);
    easel.apart(ctm, paints, () => {
      ps.push(char.font, which);
      ps.exec(build);
    });
    const step = told;
    told = outer;
    return step;
  };
  /** How a letter sits in a line that runs downwards: the pen's move after it, and where its own origin lies from the point it hangs at. */
  const hung = (char: Char, letter: Letter, em: number): [move: [number, number], origin: [number, number]] => {
    let metrics = [0, -em, letter.advance / 2, HANGS * em];
    const listed = char.font.get('Metrics2');
    const given = numbersIn(listed instanceof Dict ? listed.get(char.code) : undefined);
    if (given.length === 4) metrics = given;
    const adjust = char.font.get('CDevProc');
    if (isProc(adjust)) {
      const box = emptyBounds();
      for (const s of letter.path) for (let k = 1; k < s.length; k += 2) include(box, s[k]!, s[k + 1]!);
      ps.push(letter.advance, 0, ...(letter.path.length ? box : [0, 0, 0, 0]), ...metrics, char.code);
      ps.exec(adjust);
      metrics = ps.numbers(10).slice(6);
    }
    return [
      [metrics[0]!, metrics[1]!],
      [metrics[2]!, metrics[3]!],
    ];
  };
  /** A character of a font the file does not bring, for a font of the device to draw, and how wide it is. */
  const typedOf = (char: Char): { text: string; advance: number; sure: boolean } | undefined => {
    const strings = char.font.get('CharStrings');
    if (char.font.get('FontType') !== 1 || !(strings instanceof Dict) || strings.map.size) return undefined;
    const letter = nameAt(char.font, char.code);
    const text = characterOf(letter);
    if (!text) return undefined;
    const exact = widthsOf(nameOf(char.font));
    return { text, advance: (exact ?? roughWidthsOf(nameOf(char.font)))(letter) ?? 500, sure: !!exact };
  };

  /** Splits a string into its characters. Undefined when the font reads strings in a way this engine does not know. */
  const charsOf = (font: Dict, bytes: Uint8Array): Char[] | undefined => {
    const matrix = matrixIn(font);
    if (font.get('FontType') !== 0) return Array.from(bytes, (code) => ({ font, code, written: code, matrix }));
    const [map, parts] = [font.get('CMap'), font.get('FDepVector')];
    // A character map reads the codes, and its first font holds every letter.
    const held = parts instanceof Arr ? parts.items[0] : undefined;
    if (!(map instanceof Dict) || !(held instanceof Dict) || held.get('FontType') === 0) return undefined;
    // Letters drawn the Type 1 way keep their units in the sets of settings they are drawn with.
    const sets = held.get('FDArray');
    const set = held.get('CIDFontType') === 0 && sets instanceof Arr ? sets.items[0] : undefined;
    const own = set instanceof Dict ? multiply(matrixIn(set), held.get('FontMatrix') === undefined ? IDENTITY : matrixIn(held)) : matrixIn(held);
    const within = multiply(own, matrix);
    const down = map.get('WMode') === 1 ? 1 / (Math.hypot(own[2], own[3]) || 1) : undefined;
    return decode(map, bytes).map(([written, code]) => ({ font: held, code, written, matrix: within, ...(down && { down }) }));
  };

  /** Hands text to the fonts of the device. Characters that follow each other along one baseline in one font make one run. */
  const type = (typed: readonly Typed[], x: number, y: number): void => {
    for (let i = 0; i < typed.length;) {
      const first = typed[i]!;
      const m = first.char.matrix;
      const size = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) * 1000;
      const across: Matrix = [(m[0] * 1000) / size, (m[1] * 1000) / size, (m[2] * 1000) / size, (m[3] * 1000) / size, 0, 0];
      const back = invert(across);
      if (!back) {
        out.warn('text');
        i++;
        continue;
      }
      let [text, width, sure] = ['', 0, true];
      const starts: number[] = [];
      for (; i < typed.length && typed[i]!.char.font === first.char.font; i++) {
        const next = typed[i]!;
        const [start, off] = mapPoint(back, next.from[0] - first.from[0], next.from[1] - first.from[1]);
        if (Math.abs(off) > size / 1000 || start < (starts.at(-1) ?? 0)) break;
        for (let unit = 0; unit < next.text.length; unit++) starts.push(start);
        text += next.text;
        width = mapPoint(back, next.to[0] - first.from[0], next.to[1] - first.from[1])[0];
        sure &&= next.sure;
      }
      const matrix = multiply(multiply(across, [1, 0, 0, 1, x + first.from[0], y + first.from[1]]), easel.gs.ctm);
      // Roomy bounds: how far a font of the device reaches is not known here.
      const reach = Math.max(width, 0.6 * size * text.length) + size;
      const box = emptyBounds();
      for (const [px, py] of [
        [-size, -size],
        [reach, -size],
        [reach, 1.5 * size],
        [-size, 1.5 * size],
      ] as const)
        include(box, ...mapPoint(matrix, px, py));
      easel.type({ text, font: out.font(nameOf(first.char.font)), size, matrix, ...(sure && { starts, width }) }, box);
    }
  };

  /** Sets a string from the current point and returns how far the pen moved, in user space. */
  const set = (bytes: Uint8Array, spacing: Spacing, mode: Mode, placed = false): [number, number] => {
    const font = easel.gs.font;
    const chars = font && charsOf(font, bytes);
    if (!chars) {
      if (font && mode !== 'measure') out.warn('text');
      return [0, 0];
    }
    const [x, y] = mode === 'measure' ? [0, 0] : easel.here();
    let [dx, dy] = [0, 0];
    const outline: Segment[] = [];
    const typed: Typed[] = [];
    let lost = false;
    chars.forEach((char, i) => {
      const { matrix } = char;
      const place = (): Matrix => multiply(multiply(matrix, [1, 0, 0, 1, x + dx, y + dy]), easel.gs.ctm);
      const build = char.font.get('BuildChar') ?? char.font.get('BuildGlyph');
      const drawsItself = isProc(build) && (char.font.get('FontType') === 3 || char.font.get('CIDFontType') === 1);
      const letter = drawsItself ? undefined : letters.letter(char.font, char.code);
      const known = drawsItself || letter ? undefined : typedOf(char);
      let step: readonly [number, number] = [0, 0];
      if (drawsItself) step = drawn(char, build, place(), mode === 'paint');
      else if (letter) {
        const name = nameOf(char.font);
        let printed = out.printed.get(name);
        if (!printed) out.printed.set(name, (printed = { numbers: new Map(), names: new Map() }));
        letters.note(char.font, char.code, letter, printed);
        let origin: readonly [number, number] = [0, 0];
        if (char.down) [step, origin] = hung(char, letter, char.down);
        else step = [letter.advance, 0];
        if (mode !== 'measure' && letter.path.length) {
          const to = multiply([1, 0, 0, 1, -origin[0], -origin[1]], place());
          for (const s of letter.path) {
            const moved = [s[0]];
            for (let k = 1; k < s.length; k += 2) moved.push(...mapPoint(to, s[k]!, s[k + 1]!));
            outline.push(moved as unknown as Segment);
          }
        }
      } else if (known) step = [known.advance, 0];
      else lost = true;
      const [sx, sy] = spacing(char, i, mapPoint([matrix[0], matrix[1], matrix[2], matrix[3], 0, 0], step[0], step[1]));
      if (known) typed.push({ char, text: known.text, from: [dx, dy], to: [dx + sx, dy + sy], sure: known.sure || placed });
      dx += sx;
      dy += sy;
    });
    if (mode === 'measure') return [dx, dy];
    if (mode === 'paint') {
      easel.fill(outline, false);
      type(typed, x, y);
    } else easel.append(outline);
    // An outline of letters cannot hold text that a font of the device draws.
    if (lost || (mode === 'outline' && typed.length)) out.warn('text');
    easel.moveTo(x + dx, y + dy);
    return [dx, dy];
  };

  // Showing
  const own: Spacing = (_char, _i, step) => step;
  on('show', () => void set(ps.as(Str).bytes, own, 'paint'));
  on('ashow', () => {
    const s = ps.as(Str);
    const [ax, ay] = ps.numbers(2) as [number, number];
    set(s.bytes, (_char, _i, [x, y]) => [x + ax, y + ay], 'paint');
  });
  on('widthshow', () => {
    const s = ps.as(Str);
    const [cx, cy, wide] = ps.numbers(3) as [number, number, number];
    set(s.bytes, (char, _i, [x, y]) => (char.written === wide ? [x + cx, y + cy] : [x, y]), 'paint');
  });
  on('awidthshow', () => {
    const s = ps.as(Str);
    const [cx, cy, wide, ax, ay] = ps.numbers(5) as [number, number, number, number, number];
    set(s.bytes, (char, _i, [x, y]) => (char.written === wide ? [x + ax + cx, y + ay + cy] : [x + ax, y + ay]), 'paint');
  });
  /** The file itself says how far the pen moves after each character. */
  const placedShow = (name: string, moveOf: (given: readonly number[], i: number) => readonly [number | undefined, number | undefined]) =>
    on(name, () => {
      const given = numbersIn(ps.pop());
      set(
        ps.as(Str).bytes,
        (_char, i, step) => {
          const [mx, my] = moveOf(given, i);
          return mx === undefined || my === undefined ? step : [mx, my];
        },
        'paint',
        true,
      );
    });
  placedShow('xshow', (given, i) => [given[i], 0]);
  placedShow('yshow', (given, i) => [0, given[i]]);
  placedShow('xyshow', (given, i) => [given[2 * i], given[2 * i + 1]]);
  on('kshow', () => {
    const { bytes } = ps.as(Str);
    const between = ps.proc();
    bytes.forEach((code, i) => {
      set(bytes.subarray(i, i + 1), own, 'paint');
      if (i + 1 < bytes.length) {
        ps.push(code, bytes[i + 1]!);
        ps.exec(between);
      }
    });
  });
  on('cshow', () => {
    const { bytes } = ps.as(Str);
    const each = ps.proc();
    const font = easel.gs.font;
    if (!font) return;
    for (const code of bytes) {
      ps.push(code, ...set(Uint8Array.of(code), own, 'measure'));
      ps.exec(each);
    }
  });
  on('glyphshow', () => {
    const which = ps.pop();
    const font = easel.gs.font;
    if (!font) return;
    // A letter asked for by its number, in a font that numbers its letters, has no code to set it by.
    if (!(which instanceof Name)) return out.warn('text');
    // The letter is asked for by name, whatever code it has: a copy of the font with that one name sets it.
    const one = easel.copyOf(font);
    one.map.set('Encoding', new Arr([which]));
    easel.gs.font = one;
    set(Uint8Array.of(0), own, 'paint');
    easel.gs.font = font;
  });
  on('stringwidth', () => ps.push(...set(ps.as(Str).bytes, own, 'measure')));
  on('charpath', () => {
    ps.bool();
    set(ps.as(Str).bytes, own, 'outline');
  });
}
