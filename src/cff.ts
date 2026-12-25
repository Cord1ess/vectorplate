/**
 * Letter shapes from the CFF table of an OpenType font. Each letter is a small program of moves,
 * lines and curves (a Type 2 charstring) that may call pieces its font shares.
 */
import { STANDARD } from './ps/glyphnames.js';
import type { Segment } from './ps/state.js';
import { CLOSE, CURVE, LINE, MOVE } from './scene.js';

/** A program may call pieces this deep; the format allows ten. */
const DEEPEST = 10;
/** No real letter comes near this many instructions and numbers. A damaged one could go on for long. */
const MOST_STEPS = 200_000;

const u16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
type Index = readonly Uint8Array[];
interface Letter {
  path: readonly Segment[];
  advance: number;
}

/** A list of byte strings, and where what follows it starts. */
function readIndex(b: Uint8Array, at: number): [items: Index, end: number] {
  const count = u16(b, at);
  if (!count) return [[], at + 2];
  const size = b[at + 2]!;
  const place = (i: number) => {
    let v = 0;
    for (let k = 0; k < size; k++) v = v * 256 + (b[at + 3 + i * size + k] ?? 0);
    return v;
  };
  const base = at + 2 + (count + 1) * size;
  if (size < 1 || size > 4 || base > b.length) throw new RangeError('The font has a damaged list');
  return [Array.from({ length: count }, (_, i) => b.subarray(base + place(i), base + place(i + 1))), base + place(count)];
}

/** The entries of a dictionary: numbers, then the key they belong to. Keys of two bytes count from 1200. */
function readDict(b: Uint8Array): Map<number, number[]> {
  const entries = new Map<number, number[]>();
  let numbers: number[] = [];
  for (let i = 0; i < b.length;) {
    const v = b[i++]!;
    if (v <= 21) {
      entries.set(v === 12 ? 1200 + (b[i++] ?? 0) : v, numbers);
      numbers = [];
    } else if (v === 28) {
      numbers.push((u16(b, i) << 16) >> 16);
      i += 2;
    } else if (v === 29) {
      numbers.push((u16(b, i) << 16) | u16(b, i + 2));
      i += 4;
    } else if (v === 30) {
      let text = '';
      for (let more = true; more && i < b.length;) {
        const pair = b[i++]!;
        for (const half of [pair >> 4, pair & 15]) {
          if (half === 15) more = false;
          else if (more) text += ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'e', 'e-', '', '-'][half];
        }
      }
      numbers.push(Number(text) || 0);
    } else if (v >= 32 && v <= 246) numbers.push(v - 139);
    else if (v >= 247 && v <= 250) numbers.push((v - 247) * 256 + (b[i++] ?? 0) + 108);
    else if (v >= 251 && v <= 254) numbers.push(0 - (v - 251) * 256 - (b[i++] ?? 0) - 108);
  }
  return entries;
}

/** The names every CFF font may use without spelling them out, by their number. The sets for old expert fonts are left out. */
const COMMON = [
  '.notdef',
  ...STANDARD.filter((name) => name !== '.notdef'),
  ...(
    'onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior ' +
    'registered minus eth multiply threesuperior copyright Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex ' +
    'Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex ' +
    'Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave ' +
    'iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ' +
    'ydieresis zcaron'
  ).split(' '),
];
/** The font's own names count on from here. */
const FIRST_OWN = 391;

export class Cff {
  /** Its letters go by number, as in fonts for Chinese, Japanese and Korean, and not by name. */
  readonly numbered: boolean;
  /** For each letter its number, or the number of its name. */
  private readonly charset: readonly number[];
  private readonly texts: Index;
  /** For each part: the advance of a letter that states none, and what a stated one is counted from. */
  private readonly paces: (readonly [number, number])[];
  private readonly letters: Index;
  private readonly shared: Index;
  /** The pieces of each part of the font. Most fonts have one part; large ones have many. */
  private readonly own: Index[];
  private readonly scales: number[];
  private readonly partOf: (glyph: number) => number;
  private readonly known = new Map<number, Letter>();

  constructor(private readonly data: Uint8Array) {
    const [, names] = readIndex(data, data[2]!);
    const [tops, strings] = readIndex(data, names);
    const [own, texts] = readIndex(data, strings);
    this.texts = own;
    [this.shared] = readIndex(data, texts);
    const top = readDict(tops[0] ?? new Uint8Array());
    this.letters = readIndex(data, top.get(17)?.[0] ?? data.length)[0];
    if (!this.letters.length) throw new RangeError('The font has no letters');
    const whole = top.get(1207)?.[0];
    const parts = top.has(1230) ? readIndex(data, top.get(1236)?.[0] ?? data.length)[0].map(readDict) : [top];
    this.own = parts.map((part) => this.pieces(part));
    this.scales = parts.map((part) => (part === top ? (whole ?? 0.001) : (part.get(1207)?.[0] ?? (whole === undefined ? 0.001 : 1)) * (whole ?? 1)));
    this.paces = parts.map((part) => {
      const [size = 0, at = 0] = part.get(18) ?? [];
      const kept = readDict(this.data.subarray(at, at + size));
      return [kept.get(20)?.[0] ?? 0, kept.get(21)?.[0] ?? 0];
    });
    this.numbered = top.has(1230);
    this.charset = this.readCharset(top.get(15)?.[0] ?? 0);
    this.partOf = top.has(1230) ? this.selector(top.get(1237)?.[0] ?? data.length) : () => 0;
  }

  get count(): number {
    return this.letters.length;
  }

  /** Which letter the font calls by this number. */
  numbersOf(): ReadonlyMap<number, number> {
    return new Map(this.charset.map((id, glyph) => [id, glyph]));
  }
  /** What the font calls each of its letters. */
  names(): string[] {
    return this.charset.map((id) => COMMON[id] ?? String.fromCharCode(...(this.texts[id - FIRST_OWN] ?? [])));
  }

  private readCharset(at: number): number[] {
    const { data, count } = this;
    // The first three places stand for lists every reader knows; only the common one matters.
    if (at <= 2) return Array.from({ length: count }, (_, i) => i);
    const ids = [0];
    if (data[at] === 0) for (let i = 1; i < count; i++) ids.push(u16(data, at + 2 * i - 1));
    else
      for (let p = at + 1, wide = data[at] === 2; ids.length < count && p < data.length; p += wide ? 4 : 3) {
        const first = u16(data, p);
        const more = wide ? u16(data, p + 2) : data[p + 2]!;
        for (let i = 0; i <= more && ids.length < count; i++) ids.push(first + i);
      }
    return ids;
  }

  private pieces(part: Map<number, number[]>): Index {
    const [size = 0, at = 0] = part.get(18) ?? [];
    const from = readDict(this.data.subarray(at, at + size)).get(19)?.[0];
    return from ? readIndex(this.data, at + from)[0] : [];
  }

  /** Which part of the font each letter belongs to. */
  private selector(at: number): (glyph: number) => number {
    const { data } = this;
    if (data[at] === 0) return (glyph) => data[at + 1 + glyph] ?? 0;
    const ranges = u16(data, at + 1);
    return (glyph) => {
      let [low, high] = [0, ranges - 1];
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (u16(data, at + 3 + middle * 3) <= glyph) low = middle;
        else high = middle - 1;
      }
      return data[at + 5 + low * 3] ?? 0;
    };
  }

  /** How far the pen moves after a letter, in ems. */
  advance(glyph: number): number {
    return this.letter(glyph).advance;
  }
  /** The outline of a letter in ems, y up. */
  outline(glyph: number): readonly Segment[] {
    return this.letter(glyph).path;
  }

  /** One run of a letter's program gives both, and a page may use the letter thousands of times. */
  private letter(glyph: number): Letter {
    let letter = this.known.get(glyph);
    if (!letter) this.known.set(glyph, (letter = this.read(glyph)));
    return letter;
  }
  private read(glyph: number): Letter {
    const program = this.letters[glyph];
    if (!program) return { path: [], advance: 0 };
    const part = this.partOf(glyph);
    const [plain, base] = this.paces[part] ?? [0, 0];
    const scale = this.scales[part] ?? 0.001;
    const { path, width } = this.run(program, this.own[part] ?? [], scale);
    return { path, advance: (width === undefined ? plain : base + width) * scale };
  }

  /** Follows a letter's program: its outline, and its advance where it states one. */
  private run(program: Uint8Array, own: Index, scale: number): { path: Segment[]; width?: number } {
    const path: Segment[] = [];
    let width: number | undefined;
    let begun = false;
    let stack: number[] = [];
    let [x, y, hints, steps] = [0, 0, 0, 0];
    let [open, ended] = [false, false];
    const close = () => {
      if (open) path.push([CLOSE]);
      open = false;
    };
    const move = (dx: number, dy: number) => {
      close();
      path.push([MOVE, (x += dx) * scale, (y += dy) * scale]);
      open = true;
    };
    const line = (dx: number, dy: number) => void path.push([LINE, (x += dx) * scale, (y += dy) * scale]);
    const curve = (a: number, b: number, c: number, d: number, e: number, f: number) => {
      const x1 = x + a;
      const y1 = y + b;
      const x2 = x1 + c;
      const y2 = y1 + d;
      x = x2 + e;
      y = y2 + f;
      path.push([CURVE, x1 * scale, y1 * scale, x2 * scale, y2 * scale, x * scale, y * scale]);
    };
    const call = (pieces: Index, depth: number) => {
      const bias = pieces.length < 1240 ? 107 : pieces.length < 33900 ? 1131 : 32768;
      const piece = pieces[(stack.pop() ?? 0) + bias];
      if (piece && depth < DEEPEST) follow(piece, depth + 1);
    };
    const follow = (code: Uint8Array, depth: number): void => {
      for (let i = 0; i < code.length && !ended;) {
        if (++steps > MOST_STEPS) throw new RangeError('A letter of the font never ends');
        const v = code[i++]!;
        if (v >= 32 || v === 28) {
          if (v === 28) {
            stack.push((u16(code, i) << 16) >> 16);
            i += 2;
          } else if (v <= 246) stack.push(v - 139);
          else if (v <= 250) stack.push((v - 247) * 256 + (code[i++] ?? 0) + 108);
          else if (v <= 254) stack.push(0 - (v - 251) * 256 - (code[i++] ?? 0) - 108);
          else {
            stack.push(((u16(code, i) << 16) | u16(code, i + 2)) / 65536);
            i += 4;
          }
          continue;
        }
        if (v === 10 || v === 29) {
          call(v === 10 ? own : this.shared, depth);
          continue;
        }
        if (v === 11) return;
        const s = stack;
        if (!begun) {
          // The width comes before what the first instruction takes, so that has one number too many.
          const takes = v === 21 ? 2 : v === 22 || v === 4 ? 1 : v === 14 ? (s.length > 3 ? 4 : 0) : s.length & ~1;
          if (s.length > takes) width = s[0];
          begun = true;
        }
        const n = (k: number) => s[k] ?? 0;
        // The numbers a move takes are the last ones: the first move may have the letter's width before them.
        const last = (k: number) => s[s.length - k] ?? 0;
        if (v === 21) move(last(2), last(1));
        else if (v === 22) move(last(1), 0);
        else if (v === 4) move(0, last(1));
        else if (v === 5) for (let k = 0; k + 1 < s.length; k += 2) line(n(k), n(k + 1));
        else if (v === 6 || v === 7) s.forEach((d, k) => ((k % 2 === 0) === (v === 6) ? line(d, 0) : line(0, d)));
        else if (v === 8 || v === 24) {
          let k = 0;
          for (; k + 5 < s.length; k += 6) curve(n(k), n(k + 1), n(k + 2), n(k + 3), n(k + 4), n(k + 5));
          if (v === 24) line(n(k), n(k + 1));
        } else if (v === 25) {
          let k = 0;
          for (; k + 7 < s.length; k += 2) line(n(k), n(k + 1));
          curve(n(k), n(k + 1), n(k + 2), n(k + 3), n(k + 4), n(k + 5));
        } else if (v === 26 || v === 27) {
          let k = s.length % 4 ? 1 : 0;
          let side = k ? n(0) : 0;
          for (; k + 3 < s.length; k += 4, side = 0)
            if (v === 26) curve(side, n(k), n(k + 1), n(k + 2), 0, n(k + 3));
            else curve(n(k), side, n(k + 1), n(k + 2), n(k + 3), 0);
        } else if (v === 30 || v === 31) {
          // Curves that leave along one axis and arrive along the other, in turns; the last may arrive at a slant.
          let flat = v === 31;
          for (let k = 0; k + 3 < s.length; k += 4, flat = !flat) {
            const slant = s.length - k === 5 ? n(k + 4) : 0;
            if (flat) curve(n(k), 0, n(k + 1), n(k + 2), slant, n(k + 3));
            else curve(0, n(k), n(k + 1), n(k + 2), n(k + 3), slant);
          }
        } else if (v === 1 || v === 3 || v === 18 || v === 23) hints += s.length >> 1;
        else if (v === 19 || v === 20) {
          hints += s.length >> 1;
          i += (hints + 7) >> 3;
        } else if (v === 14) {
          close();
          ended = true;
        } else if (v === 12) {
          const op = code[i++];
          if (op === 34) {
            curve(n(0), 0, n(1), n(2), n(3), 0);
            curve(n(4), 0, n(5), 0 - n(2), n(6), 0);
          } else if (op === 35) {
            curve(n(0), n(1), n(2), n(3), n(4), n(5));
            curve(n(6), n(7), n(8), n(9), n(10), n(11));
          } else if (op === 36) {
            curve(n(0), n(1), n(2), n(3), n(4), 0);
            curve(n(5), 0, n(6), n(7), n(8), 0 - n(1) - n(3) - n(7));
          } else if (op === 37) {
            const [dx, dy] = [n(0) + n(2) + n(4) + n(6) + n(8), n(1) + n(3) + n(5) + n(7) + n(9)];
            const wide = Math.abs(dx) > Math.abs(dy);
            curve(n(0), n(1), n(2), n(3), n(4), n(5));
            curve(n(6), n(7), n(8), n(9), wide ? n(10) : 0 - dx, wide ? 0 - dy : n(10));
          }
        }
        stack = [];
      }
    };
    follow(program, 0);
    close();
    return { path, ...(width !== undefined && { width }) };
  }
}
