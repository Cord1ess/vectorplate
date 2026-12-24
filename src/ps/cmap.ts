/** Character maps: how the bytes of a string name the letters of a font that has thousands of them. */
import { fromLatin } from '../bytes.js';
import { hexDigit } from './filters.js';
import type { Interpreter } from './interpreter.js';
import { SLOT } from './limits.js';
import { Arr, Dict, Mark, Name, Operator, Str } from './objects.js';

/** Where a map keeps which bytes make a code, and which number in the font each code has. */
const SPACES = '.spaces';
const NUMBERS = '.numbers';

/** The toolkit programs build character maps with. A map keeps what draws text; what only helps to copy text out is dropped. */
export function cidInit(ps: Interpreter): Dict {
  const d = new Dict();
  const on = (name: string, run: () => void) => d.map.set(name, new Operator(name, run));
  for (const name of ['begincmap', 'endcmap', 'endrearrangedfont', 'beginusematrix']) on(name, () => undefined);
  on('usecmap', () => void ps.pop());
  on('usefont', () => void ps.pop());
  on('endusematrix', () => void ps.pop());
  on('beginrearrangedfont', () => {
    ps.pop();
    ps.pop();
  });
  /** Ends a list of entries: `keep` names where the map being built holds them, each `size` values long. */
  const list = (kind: string, keep?: string, size = 0) => {
    on(`begin${kind}`, () => {
      ps.pop();
      ps.push(new Mark());
    });
    on(`end${kind}`, () => {
      const values = ps.stack.splice(ps.stack.length - ps.countToMark() - 1).slice(1);
      const map = ps.dicts.at(-1)!;
      if (!keep) return;
      const had = map.get(keep);
      const all = had instanceof Arr ? [...had.items] : [];
      // One code with its number is a range that starts and ends at that code.
      for (let i = 0; i + size <= values.length; i += size)
        all.push(...(size === 2 && keep === NUMBERS ? [values[i]!, ...values.slice(i, i + 2)] : values.slice(i, i + size)));
      ps.room.take(SLOT * all.length);
      ps.put(map, keep, new Arr(all));
    });
  };
  list('codespacerange', SPACES, 2);
  list('cidrange', NUMBERS, 3);
  list('cidchar', NUMBERS, 2);
  for (const kind of ['notdefrange', 'notdefchar', 'bfrange', 'bfchar']) list(kind);
  // The data of a font that numbers its letters follows in the file. With it the font is finished:
  // it is kept under its name, and the font and this toolkit stop being where names are looked up.
  on('StartData', () => {
    const count = Math.max(0, ps.number());
    const hex = String(ps.key()) === 'Hex';
    const f = ps.currentFile;
    const data = new Uint8Array(Math.min(count, f.bytes.length - f.pos));
    ps.room.take(data.length);
    if (!hex) data.set(f.bytes.subarray(f.pos, (f.pos += data.length)));
    else
      for (let n = 0, high = -1; n < data.length && f.pos < f.bytes.length;) {
        const digit = hexDigit(f.bytes[f.pos++]!);
        if (digit < 0) continue;
        if (high < 0) high = digit;
        else {
          data[n++] = high * 16 + digit;
          high = -1;
        }
      }
    const font = ps.dicts.at(-1)!;
    ps.put(font, 'GlyphData', new Str(data));
    ps.push(font.get('CIDFontName') ?? null, font, new Name('CIDFont', false));
    ps.exec(ps.lookUp('defineresource'));
    ps.pop();
    for (let ended = 0; ended < 2 && ps.dicts.length > 3; ended++) ps.dicts.pop();
  });
  return d;
}

/** The map every interpreter has: two bytes make a code, and the code is the letter's number. */
export function identityMap(down: boolean): Dict {
  const info = new Dict(true);
  info.map
    .set('Registry', new Str(fromLatin('Adobe')))
    .set('Ordering', new Str(fromLatin('Identity')))
    .set('Supplement', 0);
  const [first, last] = [new Str(Uint8Array.of(0, 0)), new Str(Uint8Array.of(255, 255))];
  const map = new Dict(true);
  map.map
    .set('CMapName', new Name(down ? 'Identity-V' : 'Identity-H', false))
    .set('CMapType', 1)
    .set('WMode', down ? 1 : 0)
    .set('CIDSystemInfo', info)
    .set(SPACES, new Arr([first, last]))
    .set(NUMBERS, new Arr([first, last, 0]));
  return map;
}

const valueOf = (bytes: Uint8Array) => bytes.reduce((sum, byte) => sum * 256 + byte, 0);

/** The characters of a string: each code as the string writes it, and the number the map gives it. */
export function decode(map: Dict, bytes: Uint8Array): [code: number, number: number][] {
  const listed = (key: string) => {
    const v = map.get(key);
    return v instanceof Arr ? v.items : [];
  };
  const spaces: [Uint8Array, Uint8Array][] = [];
  const pairs = listed(SPACES);
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const [from, to] = [pairs[i], pairs[i + 1]];
    if (from instanceof Str && to instanceof Str && from.bytes.length && to.bytes.length === from.bytes.length) spaces.push([from.bytes, to.bytes]);
  }
  const ranges: [size: number, from: number, to: number, first: number][] = [];
  const triples = listed(NUMBERS);
  for (let i = 0; i + 2 < triples.length; i += 3) {
    const [from, to, first] = [triples[i], triples[i + 1], triples[i + 2]];
    if (from instanceof Str && to instanceof Str && typeof first === 'number') ranges.push([from.bytes.length, valueOf(from.bytes), valueOf(to.bytes), first]);
  }
  const found: [number, number][] = [];
  for (let p = 0; p < bytes.length;) {
    const space = spaces.find(([from, to]) => p + from.length <= bytes.length && from.every((low, k) => bytes[p + k]! >= low && bytes[p + k]! <= to[k]!));
    // A byte no code starts with stands alone, as the font's letter for what is missing.
    const size = space?.[0].length ?? 1;
    const code = valueOf(bytes.subarray(p, p + size));
    const range = ranges.find(([length, from, to]) => length === size && code >= from && code <= to);
    found.push([code, range ? range[3] + code - range[1] : 0]);
    p += size;
  }
  return found;
}
