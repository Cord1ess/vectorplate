/**
 * Reads a CMYK press profile and works out the screen colour of ink mixes:
 * relative colorimetric with black point compensation, as Adobe apps show them.
 */
import { around, TABLE_SIZE, type ScreenColors } from './color.js';
import { after, sharedKernel, type Kernel } from './kernel.js';
import type { Channels } from './scene.js';

type Triple = [number, number, number];

/** One multi-dimensional table of a profile ("mft1" or "mft2"), values 0–1. */
interface Pipeline {
  inputs: Float32Array[];
  grid: number;
  outputs: Float32Array[];
  /** 16-bit Lab stops slightly short of the full range. */
  wide: boolean;
  /** Its numbers as they are kept, and one of them. A single colour needs a few, and there can be hundreds of thousands. */
  cells: Uint8Array;
  cell: (at: number) => number;
  /** Room for `run`: a place for each corner of a cell. */
  corners: Int32Array;
  shares: Float64Array;
}
const roomFor = (inputs: number) => ({ corners: new Int32Array(2 ** inputs), shares: new Float64Array(2 ** inputs) });

const D50: Triple = [0.9642, 1, 0.8249];

/** A table of a profile with `ins` values in and `outs` out. One that is damaged or of another kind is refused at once, for the colours are asked for when the design is open already. */
function pipelineAt(view: DataView, offset: number, ins: number, outs: number): Pipeline {
  const type = view.getUint32(offset);
  const wide = type === 0x6d667432;
  if (!wide && type !== 0x6d667431) throw new Error('Unsupported profile table');
  const grid = view.getUint8(offset + 10);
  const [inLength, outLength] = wide ? [view.getUint16(offset + 48), view.getUint16(offset + 50)] : [256, 256];
  if (view.getUint8(offset + 8) !== ins || view.getUint8(offset + 9) !== outs || Math.min(grid, inLength, outLength) < 2)
    throw new Error('The profile has a table of another kind');
  const start = offset + (wide ? 52 : 48);
  const cells = start + ins * inLength * (wide ? 2 : 1);
  const count = grid ** ins * outs;
  const value = (from: number) => (wide ? (i: number) => view.getUint16(from + 2 * i) / 65535 : (i: number) => view.getUint8(from + i) / 255);
  const cell = value(cells);
  // The last value of all: reading it fails when the file stops before.
  cell(count + outs * outLength - 1);
  const tables = (from: (i: number) => number, count: number, length: number) =>
    Array.from({ length: count }, (_, n) => read((i) => from(n * length + i), length));
  return {
    inputs: tables(value(start), ins, inLength),
    grid,
    outputs: tables((i) => cell(count + i), outs, outLength),
    wide,
    cells: new Uint8Array(view.buffer, view.byteOffset + cells, count * (wide ? 2 : 1)),
    cell,
    ...roomFor(ins),
  };
}
function read(value: (i: number) => number, count: number): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = value(i);
  return out;
}

function curve(table: Float32Array, v: number): number {
  const x = Math.max(0, Math.min(1, v)) * (table.length - 1);
  const i = Math.min(x | 0, table.length - 2);
  return table[i]! + (table[i + 1]! - table[i]!) * (x - i);
}

/** The table's answer to a few numbers. A design asks for tens of thousands before its first picture, so each is worked out in the same room. */
function run(p: Pipeline, input: readonly number[]): number[] {
  const { inputs, outputs, cell, grid, corners, shares } = p;
  const outs = outputs.length;
  const near = 2 ** inputs.length;
  // The corners of the cell around the point: where each is kept, and its share in the answer.
  corners[0] = 0;
  shares[0] = 1;
  for (let k = 0, count = 1; k < inputs.length; k++, count *= 2) {
    const x = curve(inputs[k]!, input[k]!) * (grid - 1);
    const low = Math.min(x | 0, grid - 2);
    const part = x - low;
    for (let i = 0; i < count; i++) {
      const place = corners[i]! * grid + low;
      const share = shares[i]!;
      corners[i] = place;
      corners[i + count] = place + 1;
      shares[i] = share * (1 - part);
      shares[i + count] = share * part;
    }
  }
  const out: number[] = [];
  for (let c = 0; c < outs; c++) {
    let sum = 0;
    for (let i = 0; i < near; i++) sum += shares[i]! * cell(corners[i]! * outs + c);
    out.push(curve(outputs[c]!, sum));
  }
  return out;
}

const cube = (f: number) => (f > 6 / 29 ? f * f * f : 3 * (6 / 29) ** 2 * (f - 4 / 29));
function labToXyz([l, a, b]: Triple): Triple {
  const fy = (l + 16) / 116;
  return [D50[0] * cube(fy + a / 500), D50[1] * cube(fy), D50[2] * cube(fy - b / 200)];
}

/** Light as a level of the screen, 0–255. */
function levelOf(light: number): number {
  const c = Math.max(0, Math.min(1, light));
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
}
/** XYZ (D50) to red, green and blue light. */
const lightOf = (x: number, y: number, z: number): Triple => [
  3.1338561 * x - 1.6168667 * y - 0.4906146 * z,
  -0.9787684 * x + 1.9161415 * y + 0.033454 * z,
  0.0719453 * x - 0.2289914 * y + 1.4052427 * z,
];

/** How finely light is told apart to look its level up. */
const LIGHTS = 4096;
let levels: { from: Float64Array; first: Uint8Array } | undefined;
/** The light at which each whole level begins, and the level at each step of light: a level or two may begin within one, and those are told apart by where they do. */
function levelTable(): NonNullable<typeof levels> {
  if (levels) return levels;
  const from = Float64Array.from({ length: 257 }, (_, i) => {
    const c = (i - 0.5) / 255;
    return i === 256 ? Infinity : c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  let level = 0;
  const first = Uint8Array.from({ length: LIGHTS }, (_, i) => {
    while (from[level + 1]! <= i / LIGHTS) level++;
    return level;
  });
  return (levels = { from, first });
}

/** The screen colours of all cells, worked out in the compiled kernel. `stretch` and `black` as in `profileOf`. */
function tableIn({ calls, room }: Kernel, { cells, wide, grid, inputs, outputs }: Pipeline, stretch: number, black: number): Uint8Array {
  const { from, first } = levelTable();
  const places = inputs.flatMap((table) => Array.from({ length: TABLE_SIZE }, (_, i) => curve(table, i / (TABLE_SIZE - 1)) * (grid - 1)));
  const length = outputs[0]!.length;
  const placesAt = after(calls.freeAt.value, 0);
  const levelsAt = placesAt + places.length * 8;
  const curvesAt = after(levelsAt + from.byteLength, LIGHTS);
  const cellsAt = curvesAt + outputs.length * length * 4;
  const work = after(cellsAt, cells.length);
  const to = work + (grid ** 3 + grid ** 2 + grid + 1) * 3 * 8;
  const memory = room(to + CELLS * 4);
  const bytes = new Uint8Array(memory);
  new Float64Array(memory, placesAt).set(places);
  new Float64Array(memory, levelsAt).set(from);
  bytes.set(first, levelsAt + from.byteLength);
  outputs.forEach((table, i) => new Float32Array(memory, curvesAt).set(table, i * length));
  bytes.set(cells, cellsAt);
  calls.pressTable(cellsAt, wide ? 2 : 1, grid, placesAt, curvesAt, length, levelsAt, stretch, black, work, to);
  return bytes.slice(to, to + CELLS * 4);
}

/** sRGB, 0–1, to Lab, with screen black moved to where the press is darkest (`black`, its light as a share of paper's). */
function rgbToLab(rgb: readonly number[], black: number): Triple {
  const [r = 0, g = 0, b = 0] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const xyz = [0.4360747 * r + 0.3850649 * g + 0.1430804 * b, 0.2225045 * r + 0.7168786 * g + 0.0606169 * b, 0.0139322 * r + 0.0971045 * g + 0.7141733 * b];
  const [fx = 0, fy = 0, fz = 0] = xyz.map((v, i) => {
    const t = (v / D50[i]!) * (1 - black) + black;
    return t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29;
  });
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export interface PressProfile {
  name: string;
  /** The screen colour of an ink mix, 0–255. */
  toRgb: (ink: Channels) => Triple;
  /** The same for a grid of ink mixes. */
  colors: ScreenColors;
  /** The ink mix the press is asked for to print a screen colour (sRGB, 0–1). A profile without the table for it has none. */
  toInk?: (rgb: readonly number[]) => Channels;
}

const CELLS = TABLE_SIZE ** 4;
/** Cells worked out one by one. A design that needs more is given all of them, which takes less for each. */
const MANY = 2000;

/** The mix a coated press is asked for where the screen is black, for a table that does not say. */
const DARKEST = [0.75, 0.68, 0.67, 0.9];

const fourOf = ([c = 0, m = 0, y = 0, k = 0]: readonly number[]): Channels => [c, m, y, k];

/** `forward` leads from inks to Lab, and `back` from Lab to inks. */
function profileOf(name: string, forward: Pipeline, darkest: readonly number[], back?: Pipeline): PressProfile {
  const stretch = forward.wide ? 65535 / 65280 : 1;
  const labOf = (l: number, a: number, b: number): Triple => [l * 100 * stretch, a * 255 * stretch - 128, b * 255 * stretch - 128];
  const lab = (ink: readonly number[]): Triple => {
    const [l = 0, a = 0, b = 0] = run(forward, ink);
    return labOf(l, a, b);
  };
  // The darkest mix the press is asked for becomes screen black.
  const black = labToXyz([lab(darkest)[0], 0, 0])[1];
  const lift = (v: number, white: number) => ((v / white - black) / (1 - black)) * white;
  const light = (color: Triple): Triple => {
    const [x, y, z] = labToXyz(color);
    return lightOf(lift(x, D50[0]), lift(y, D50[1]), lift(z, D50[2]));
  };
  /** A cell is known once it is opaque. */
  let table: Uint8Array | undefined;
  let learned = 0;
  const learn = (cell: number): void => {
    if (table![cell * 4 + 3]) return;
    learned++;
    const step = (inks: number) => (Math.floor(cell / TABLE_SIZE ** inks) % TABLE_SIZE) / (TABLE_SIZE - 1);
    const color = light(lab([step(0), step(1), step(2), step(3)]));
    for (let i = 0; i < 3; i++) table![cell * 4 + i] = Math.round(levelOf(color[i]!));
    table![cell * 4 + 3] = 255;
  };
  const whole = (): Uint8Array => {
    if (learned === CELLS) return table!;
    const kernel = sharedKernel();
    if (kernel) table = tableIn(kernel, forward, stretch, black);
    else {
      table ??= new Uint8Array(CELLS * 4);
      for (let cell = 0; cell < CELLS; cell++) learn(cell);
    }
    learned = CELLS;
    return table!;
  };
  return {
    name,
    toRgb: (ink) => {
      const [r, g, b] = light(lab(ink));
      return [levelOf(r), levelOf(g), levelOf(b)];
    },
    colors: {
      whole,
      near: (ink) => {
        if (learned > MANY) return whole();
        table ??= new Uint8Array(CELLS * 4);
        around(ink, learn);
        return table;
      },
    },
    ...(back && {
      toInk: (rgb) => {
        const [l, a, b] = rgbToLab(rgb, black);
        const squeeze = back.wide ? 65280 / 65535 : 1;
        return fourOf(run(back, [(l / 100) * squeeze, ((a + 128) / 255) * squeeze, ((b + 128) / 255) * squeeze]));
      },
    }),
  };
}

const STRAIGHT = Float32Array.of(0, 1);
/** A bare grid of bytes as a table with `ins` values in and `outs` out, the first value in slowest. */
const bare = (ins: number, outs: number, cells: Uint8Array): Pipeline => ({
  inputs: Array.from({ length: ins }, () => STRAIGHT),
  grid: Math.round(Math.pow(cells.length / outs, 1 / ins)),
  cells,
  cell: (at) => cells[at]! / 255,
  outputs: Array.from({ length: outs }, () => STRAIGHT),
  wide: false,
  ...roomFor(ins),
});

/**
 * A profile from two bare grids of bytes on even steps. `printed`: the Lab value of each ink mix,
 * as a profile keeps them (L 0–255, a and b around 128), C slowest and K fastest. `asked`: the ink
 * mix for each screen colour, red slowest and blue fastest.
 */
export function pressTable(name: string, printed: Uint8Array, asked: Uint8Array): Required<PressProfile> {
  const back = bare(3, 4, asked);
  return { ...profileOf(name, bare(4, 3, printed), DARKEST), toInk: (rgb) => fourOf(run(back, rgb)) };
}

export function readPressProfile(bytes: Uint8Array): PressProfile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (word(36) !== 'acsp' || word(16) !== 'CMYK' || word(20) !== 'Lab ') throw new Error('Not a CMYK press profile');
  const tags = new Map<string, number>();
  for (let i = 0, n = Math.min(100, view.getUint32(128)); i < n; i++) tags.set(word(132 + i * 12), view.getUint32(136 + i * 12));
  const toLab = tags.get('A2B1') ?? tags.get('A2B0');
  if (toLab === undefined) throw new Error('The profile has no colour table');
  const darkest = tags.get('B2A0');
  const toInk = tags.get('B2A1') ?? darkest;
  const desc = tags.get('desc');
  const name =
    desc === undefined ? '' : String.fromCharCode(...bytes.subarray(desc + 12, desc + 12 + Math.min(120, view.getUint32(desc + 8)))).replace(/\0.*$/s, '');
  return profileOf(
    /^[\x20-\x7e]+$/.test(name) ? name : 'Embedded press profile',
    pipelineAt(view, toLab, 4, 3),
    darkest === undefined ? DARKEST : run(pipelineAt(view, darkest, 3, 4), [0, 128 / 255, 128 / 255]),
    toInk === undefined ? undefined : pipelineAt(view, toInk, 3, 4),
  );
}
