/** Colours a program measures instead of leaving them to the device (the CIEBased families), as colours of the screen. */
import { grid, numbersIn } from './functions.js';
import { Arr, isProc, PsError, Str, type Dict, type PsValue } from './objects.js';

type Triple = [number, number, number];

/** How many numbers a colour of each family has. */
const NUMBERS: Readonly<Record<string, number>> = { CIEBasedA: 1, CIEBasedABC: 3, CIEBasedDEF: 3, CIEBasedDEFG: 4 };

/** What the three receptors of the eye make of XYZ, as Bradford has it, three numbers for each of X, Y and Z. */
const EYE = [0.8951, -0.7502, 0.0389, 0.2664, 1.7135, -0.0685, -0.1614, 0.0367, 1.0296];
/** From those, each as a share of what white gives, to the light of an sRGB screen. White comes out as white, whatever its colour was. */
const SCREEN = [2.38964, -0.13744, -0.03981, -1.34579, 1.16177, -0.07448, -0.04386, -0.02433, 1.11429];

/** Pieces a procedure of one number is cut into. Whole bytes fall right on their ends. */
const PIECES = 1020;

const through = (m: readonly number[], v: readonly number[]): Triple => [0, 1, 2].map((row) => v.reduce((sum, x, i) => sum + x * m[i * 3 + row]!, 0)) as Triple;
const level = (light: number): number => {
  const v = Math.max(0, Math.min(1, light));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};

/** All the bytes of a table that a program keeps as strings, in lists, or in lists of lists. */
const bytesIn = (v: PsValue): number[] => (v instanceof Str ? [...v.bytes] : v instanceof Arr ? v.items.flatMap(bytesIn) : []);

export interface Measured {
  /** The colour in force until one is chosen. */
  start: number[];
  toRgb: (v: readonly number[]) => Triple;
}

/** Reads the dictionary of a family with `size` numbers a colour. `run` puts one number through a procedure. */
export function measured(family: string, dict: Dict, run: (proc: Arr, v: number) => number): Measured {
  const size = NUMBERS[family]!;
  const numbers = (key: string, otherwise: number[]) => {
    const own = numbersIn(dict.get(key));
    return own.length === otherwise.length ? own : otherwise;
  };
  /** One step on the way: each number kept within its range, then put through its procedure, which is asked once for each piece. */
  const step = (name: string, count: number) => {
    const range = numbers(
      `Range${name}`,
      Array.from({ length: count * 2 }, (_, i) => i % 2),
    );
    const given = dict.get(`Decode${name}`);
    const procs = isProc(given) ? [given] : given instanceof Arr ? given.items : [];
    const inside = (v: number, i: number) => Math.max(range[i * 2]!, Math.min(range[i * 2 + 1]!, v));
    const curves = Array.from({ length: count }, (_, i) => {
      const proc = procs[i];
      const [low, wide] = [range[i * 2]!, range[i * 2 + 1]! - range[i * 2]!];
      if (!isProc(proc) || !proc.items.length || !(wide > 0)) return (v: number) => v;
      const known: number[] = [];
      const at = (n: number) => (known[n] ??= run(proc, low + (n / PIECES) * wide));
      return (v: number) => {
        const x = ((v - low) / wide) * PIECES;
        const n = Math.floor(x);
        return x === n ? at(n) : at(n) + (x - n) * (at(n + 1) - at(n));
      };
    });
    return { range, inside, decode: (v: readonly number[]) => curves.map((curve, i) => curve(inside(v[i] ?? 0, i))) };
  };

  const own = step(family.slice('CIEBased'.length), size);
  const light = step('LMN', 3);
  const toXyz = numbers('MatrixLMN', [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const white = through(EYE, numbers('WhitePoint', [0.9505, 1, 1.089]));
  const shown = (lmn: readonly number[]): Triple =>
    through(
      SCREEN,
      through(EYE, through(toXyz, light.decode(lmn))).map((v, i) => v / white[i]!),
    ).map(level) as Triple;
  const start = Array.from({ length: size }, (_, i) => own.inside(0, i));
  if (size === 1) {
    const toLight = numbers('MatrixA', [1, 1, 1]);
    return { start, toRgb: (v) => shown(through(toLight, own.decode(v))) };
  }
  const toLight = numbers('MatrixABC', [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  if (family === 'CIEBasedABC') return { start, toRgb: (v) => shown(through(toLight, own.decode(v))) };

  // The other two find their place in a table of colours of the ABC kind, whose last number runs fastest.
  const within = step(size === 3 ? 'HIJ' : 'HIJK', size);
  const abc = step('ABC', 3);
  const table = dict.get('Table');
  const [sizes, data] = table instanceof Arr ? [table.items.slice(0, size).map(Number), bytesIn(table.items[size] ?? null)] : [[], []];
  if (sizes.length < size || data.length < sizes.reduce((a, b) => a * b, 3)) throw new PsError('rangecheck');
  const find = grid(sizes.toReversed(), 3, data);
  return {
    start,
    toRgb: (v) => {
      const place = own.decode(v).map((x, i) => {
        const [low, high] = [within.range[i * 2]!, within.range[i * 2 + 1]!];
        return ((within.inside(x, i) - low) / (high - low || 1)) * (sizes[i]! - 1);
      });
      const found = find(place.toReversed()).map((x, i) => abc.range[i * 2]! + (x / 255) * (abc.range[i * 2 + 1]! - abc.range[i * 2]!));
      return shown(through(toLight, abc.decode(found)));
    },
  };
}
