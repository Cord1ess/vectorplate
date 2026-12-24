/**
 * Reads a CMYK press profile and works out the screen colour of ink mixes:
 * relative colorimetric with black point compensation, as Adobe apps show them.
 */
import { TABLE_SIZE } from './color.js';
import type { Channels } from './scene.js';

type Triple = [number, number, number];

/** One multi-dimensional table of a profile ("mft1" or "mft2"), values 0–1. */
interface Pipeline {
  inputs: Float32Array[];
  grid: number;
  readonly cells: Float32Array;
  outputs: Float32Array[];
  /** 16-bit Lab stops slightly short of the full range. */
  wide: boolean;
  /** Room for `run`: a place for each corner of a cell. */
  corners: Int32Array;
  shares: Float64Array;
}
const roomFor = (inputs: number) => ({ corners: new Int32Array(2 ** inputs), shares: new Float64Array(2 ** inputs) });

const D50: Triple = [0.9642, 1, 0.8249];

function readPipeline(view: DataView, offset: number): Pipeline {
  const type = view.getUint32(offset);
  const wide = type === 0x6d667432;
  if (!wide && type !== 0x6d667431) throw new Error('Unsupported profile table');
  const ins = view.getUint8(offset + 8);
  const outs = view.getUint8(offset + 9);
  const grid = view.getUint8(offset + 10);
  const [inLength, outLength] = wide ? [view.getUint16(offset + 48), view.getUint16(offset + 50)] : [256, 256];
  let at = offset + (wide ? 52 : 48);
  const take = (n: number) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++, at += wide ? 2 : 1) out[i] = wide ? view.getUint16(at) / 65535 : view.getUint8(at) / 255;
    return out;
  };
  return {
    inputs: Array.from({ length: ins }, () => take(inLength)),
    grid,
    cells: take(grid ** ins * outs),
    outputs: Array.from({ length: outs }, () => take(outLength)),
    wide,
    ...roomFor(ins),
  };
}

function curve(table: Float32Array, v: number): number {
  const x = Math.max(0, Math.min(1, v)) * (table.length - 1);
  const i = Math.min(x | 0, table.length - 2);
  return table[i]! + (table[i + 1]! - table[i]!) * (x - i);
}

/** The table's answer to a few numbers. A design asks for tens of thousands before its first picture, so each is worked out in the same room. */
function run(p: Pipeline, input: readonly number[]): number[] {
  const { inputs, outputs, cells, grid, corners, shares } = p;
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
      const cell = corners[i]! * grid + low;
      const share = shares[i]!;
      corners[i] = cell;
      corners[i + count] = cell + 1;
      shares[i] = share * (1 - part);
      shares[i + count] = share * part;
    }
  }
  const out: number[] = [];
  for (let c = 0; c < outs; c++) {
    let sum = 0;
    for (let i = 0; i < near; i++) sum += shares[i]! * cells[corners[i]! * outs + c]!;
    out.push(curve(outputs[c]!, sum));
  }
  return out;
}

/**
 * `run` for `n` even steps of each of four inputs, the first one fastest, with three answers each. The
 * table is blended along one input after the other, so what neighbours share is worked out once.
 */
function runGrid({ inputs, outputs, cells, grid }: Pipeline, n: number, give: (a: number, b: number, c: number) => void): void {
  const [first, second, third] = [outputs[0]!, outputs[1]!, outputs[2]!];
  const steps = inputs.map((table) =>
    Array.from({ length: n }, (_, i) => {
      const x = curve(table, i / (n - 1)) * (grid - 1);
      const low = Math.min(x | 0, grid - 2);
      return { low, part: x - low };
    }),
  );
  /** What is left of the table once the inputs behind are fixed. */
  const left = [1, 2, 3].map((inputs) => new Float64Array(grid ** inputs * 3));
  const fix = (from: Float32Array | Float64Array, input: number, i: number) => {
    const to = left[input - 1]!;
    const { low, part } = steps[input]![i]!;
    for (let at = 0, p = low * 3; at < to.length; at += 3, p += grid * 3) {
      for (let c = 0; c < 3; c++) to[at + c] = from[p + c]! * (1 - part) + from[p + 3 + c]! * part;
    }
    return to;
  };
  for (let l = 0; l < n; l++) {
    const cube = fix(cells, 3, l);
    for (let k = 0; k < n; k++) {
      const plane = fix(cube, 2, k);
      for (let j = 0; j < n; j++) {
        const line = fix(plane, 1, j);
        for (let i = 0; i < n; i++) {
          const { low, part } = steps[0]![i]!;
          const p = low * 3;
          give(
            curve(first, line[p]! * (1 - part) + line[p + 3]! * part),
            curve(second, line[p + 1]! * (1 - part) + line[p + 4]! * part),
            curve(third, line[p + 2]! * (1 - part) + line[p + 5]! * part),
          );
        }
      }
    }
  }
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
let levels: { first: Uint8Array; from: Float64Array } | undefined;

/** `levelOf` as whole levels, looked up: a level or two may begin within one step of light, and those are told apart by where they do. */
function wholeLevels(): (light: number) => number {
  if (!levels) {
    const from = new Float64Array(257).fill(Infinity);
    for (let i = 1; i < 256; i++) {
      const c = (i - 0.5) / 255;
      from[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }
    const first = new Uint8Array(LIGHTS + 1);
    for (let i = 0, level = 0; i <= LIGHTS; i++) {
      while (from[level + 1]! <= i / LIGHTS) level++;
      first[i] = level;
    }
    levels = { first, from };
  }
  const { first, from } = levels;
  return (light) => {
    if (!(light > 0)) return 0;
    if (light >= 1) return 255;
    let level = first[(light * LIGHTS) | 0]!;
    while (light >= from[level + 1]!) level++;
    return level;
  };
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
  /** The same for a grid of ink mixes, `TABLE_SIZE` even steps of each: RGBA bytes, C fastest, then M, Y, K. */
  toTable: () => Uint8Array<ArrayBuffer>;
  /** The ink mix the press is asked for to print a screen colour (sRGB, 0–1). A profile without the table for it has none. */
  toInk?: (rgb: readonly number[]) => Channels;
}

/** The mix a coated press is asked for where the screen is black, for a table that does not say. */
const DARKEST = [0.75, 0.68, 0.67, 0.9];

const fourOf = ([c = 0, m = 0, y = 0, k = 0]: readonly number[]): Channels => [c, m, y, k];

/** `forward` leads from inks to Lab, `back` from Lab to inks. */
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
  let table: Uint8Array<ArrayBuffer> | undefined;
  return {
    name,
    toRgb: (ink) => {
      const [r, g, b] = light(lab(ink));
      return [levelOf(r), levelOf(g), levelOf(b)];
    },
    toTable: () => {
      if (table) return table;
      const out = (table = new Uint8Array(TABLE_SIZE ** 4 * 4).fill(255));
      const level = wholeLevels();
      let at = 0;
      runGrid(forward, TABLE_SIZE, (l, a, b) => {
        const [red, green, blue] = light(labOf(l, a, b));
        out[at] = level(red);
        out[at + 1] = level(green);
        out[at + 2] = level(blue);
        at += 4;
      });
      return out;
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
  cells: Float32Array.from(cells, (v) => v / 255),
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
    readPipeline(view, toLab),
    darkest === undefined ? DARKEST : run(readPipeline(view, darkest), [0, 128 / 255, 128 / 255]),
    toInk === undefined ? undefined : readPipeline(view, toInk),
  );
}
