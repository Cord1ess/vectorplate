import type { Channels } from './scene.js';

type Rgb = [number, number, number];

/** The plain device conversion: a screen colour as inks that give it back exactly, whatever the press. */
export function rgbToCmyk(r: number, g: number, b: number): Channels {
  const k = 1 - Math.max(r, g, b);
  return k >= 1 ? [0, 0, 0, 1] : [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
}

/** Steps per ink in a colour table, which holds the screen colours of a grid of ink mixes: RGBA bytes, C fastest, then M, Y, K. */
export const TABLE_SIZE = 17;

/** Such a table of a press. Working out all of it takes longer than opening a small design, which shows a few colours. */
export interface ScreenColors {
  /** The table with at least what `lookUp` needs for this mix. */
  near(ink: Channels): Uint8Array;
  whole(): Uint8Array;
}

/** The grid points around an ink mix that have a share in its colour: the cell of each, and its share. */
export function around(ink: Channels, each: (cell: number, share: number) => void): void {
  const n = TABLE_SIZE;
  const low: number[] = [];
  const part: number[] = [];
  for (const v of ink) {
    const x = Math.max(0, Math.min(1, v)) * (n - 1);
    const i = Math.min(Math.floor(x), n - 2);
    low.push(i);
    part.push(x - i);
  }
  for (let corner = 0; corner < 16; corner++) {
    let weight = 1;
    let cell = 0;
    for (let i = 3; i >= 0; i--) {
      const bit = (corner >> i) & 1;
      weight *= bit ? part[i]! : 1 - part[i]!;
      cell = cell * n + low[i]! + bit;
    }
    if (weight) each(cell, weight);
  }
}

/** The table's colour for one ink mix, blended between grid points. */
export function lookUp(table: Uint8Array, ink: Channels): Rgb {
  const out: Rgb = [0, 0, 0];
  around(ink, (cell, share) => {
    for (let i = 0; i < 3; i++) out[i]! += share * table[cell * 4 + i]!;
  });
  return out.map(Math.round) as Rgb;
}

/** Steps per screen colour in an ink table. */
const INK_STEPS = 33;

/** Ink mixes for a grid of screen colours, CMYK bytes: red slowest, blue fastest. Each is worked out when a picture first comes near it. */
export interface InkTable {
  toInk: (rgb: readonly number[]) => Channels;
  inks: Uint8Array;
  known: Uint8Array;
}
export const inkTable = (toInk: InkTable['toInk']): InkTable => ({
  toInk,
  inks: new Uint8Array(INK_STEPS ** 3 * 4),
  known: new Uint8Array(INK_STEPS ** 3),
});
function learn({ toInk, inks, known }: InkTable, node: number): void {
  known[node] = 1;
  const n = INK_STEPS;
  const step = (i: number) => (i % n) / (n - 1);
  toInk([step(Math.floor(node / n / n)), step(Math.floor(node / n)), step(node)]).forEach(
    (v, c) => (inks[node * 4 + c] = Math.round(Math.max(0, Math.min(1, v)) * 255)),
  );
}

/**
 * A picture's screen colours as the inks of a table, blended between its grid points. A pixel is
 * `step` bytes: red, green and blue, and what follows them is kept behind the four inks.
 */
export function toInks(all: InkTable, samples: Uint8Array, step: number): Uint8Array {
  const { inks: table, known } = all;
  const n = INK_STEPS;
  const [dr, dg, db] = [n * n * 4, n * 4, 4];
  const rest = step - 3;
  const count = Math.floor(samples.length / step);
  const out = new Uint8Array(count * (4 + rest));
  const ink = new Uint8Array(4);
  let last = -1;
  for (let p = 0, o = 0; p < count * step; p += step, o += 4 + rest) {
    const r = samples[p]!;
    const g = samples[p + 1]!;
    const b = samples[p + 2]!;
    const key = (r << 16) | (g << 8) | b;
    // Neighbours often share a colour: it is worked out once.
    if (key !== last) {
      last = key;
      const x = (r * (n - 1)) / 255;
      const y = (g * (n - 1)) / 255;
      const z = (b * (n - 1)) / 255;
      const i = Math.min(x | 0, n - 2);
      const j = Math.min(y | 0, n - 2);
      const k = Math.min(z | 0, n - 2);
      const node = (i * n + j) * n + k;
      for (let corner = 0; corner < 8; corner++) {
        const near = node + (corner & 4 && n * n) + (corner & 2 && n) + (corner & 1);
        if (!known[near]) learn(all, near);
      }
      for (let c = 0, at = node * 4; c < 4; c++, at++) {
        const near = table[at]! + (table[at + db]! - table[at]!) * (z - k);
        const up = table[at + dg]! + (table[at + dg + db]! - table[at + dg]!) * (z - k);
        const far = table[at + dr]! + (table[at + dr + db]! - table[at + dr]!) * (z - k);
        const farUp = table[at + dr + dg]! + (table[at + dr + dg + db]! - table[at + dr + dg]!) * (z - k);
        const low = near + (up - near) * (y - j);
        ink[c] = low + (far + (farUp - far) * (y - j) - low) * (x - i) + 0.5;
      }
    }
    out[o] = ink[0]!;
    out[o + 1] = ink[1]!;
    out[o + 2] = ink[2]!;
    out[o + 3] = ink[3]!;
    for (let e = 0; e < rest; e++) out[o + 4 + e] = samples[p + 3 + e]!;
  }
  return out;
}
