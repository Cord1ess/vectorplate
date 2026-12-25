/** Facts worked out from a finished design: which colours it uses and how much ink it lays down. */
import type { ArtBox, Coverage, UsedColor } from './protocol.js';
import type { Channels, Node, Paint, Scene, SpotMix } from './scene.js';
import { mixed } from './spots.js';

/** What can be measured on a finished picture. */
export interface Measured {
  coverage?: Coverage;
  art?: ArtBox;
}

/** The smallest box around everything that is not bare paper. */
export function artBoxFrom(plates: readonly Uint8ClampedArray[], width: number, height: number): ArtBox | undefined {
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (const plate of plates) {
    // Painted white is paper too, so look at the light and not only at the coverage.
    const words = wordsOf(plate);
    const shows = (v: number) => v !== 0xffffffff && v >>> 24 >= 8;
    for (let y = 0; y < height; y++) {
      // From either end of the row up to what shows first: what lies between makes no difference.
      const row = y * width;
      let first = 0;
      while (first < width && !shows(words[row + first]!)) first++;
      if (first === width) continue;
      let last = width - 1;
      while (last > x1 && !shows(words[row + last]!)) last--;
      x0 = Math.min(x0, first);
      x1 = Math.max(x1, last);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return boxOf(x0, x1, y0, y1, width, height);
}
/** From the first and the last column and row that show something. */
export const boxOf = (x0: number, x1: number, y0: number, y1: number, width: number, height: number): ArtBox | undefined =>
  x1 < x0 ? undefined : { x: x0 / width, y: y0 / height, w: (x1 + 1 - x0) / width, h: (y1 + 1 - y0) / height };

const NO_SPOTS: SpotMix = [];
/** The whole percents of four amounts as one number, or nothing where one of them is not from 0 to 999. */
function percentKey(color: Channels): number | undefined {
  let key = 0;
  for (let i = 0; i < 4; i++) {
    const percent = Math.round(color[i]! * 100);
    if (!(percent >= 0 && percent < 1000)) return undefined;
    key = key * 1000 + percent;
  }
  return key;
}

/** The flat colours used by the most objects, most used first. Bare paper does not count. */
export function usedColors(scene: Scene, limit = 12): UsedColor[] {
  const found = new Map<string | number, UsedColor>();
  const paper = scene.colorMode === 'rgb' ? 3 : 0;
  const isPaper = (color: Channels) => color[0] + color[1] + color[2] + color[3] === paper;
  // Objects that follow one another often share one paint.
  let last: Paint | undefined;
  let same: UsedColor | undefined;
  const add = (paint?: Paint, counted?: Set<string | number>) => {
    if (paint?.kind !== 'solid') return;
    if (paint === last && !counted) {
      if (same) same.objects++;
      return;
    }
    last = paint;
    same = undefined;
    const spots = (paint.spots ?? NO_SPOTS).filter(([, amount]) => amount > 0);
    if (!spots.length && isPaper(paint.color)) return;
    const key = (!spots.length && percentKey(paint.color)) || [...paint.color, ...spots.flat()].map((v) => Math.round(v * 100)).join();
    same = found.get(key);
    if (counted?.has(key)) return;
    counted?.add(key);
    if (same) same.objects++;
    else {
      const named = spots.map(([ink, amount]) => ({ name: scene.spots[ink]!.name, amount }));
      same = { channels: mixed(paint, scene.spots), objects: 1, ...(named.length && { spots: named }) };
      found.set(key, same);
    }
  };
  const walk = (nodes: readonly Node[]) => {
    for (const node of nodes) {
      if (node.type === 'group') walk(node.children);
      else if (node.type === 'tiles') walk(node.tile.art.children);
      else if (node.type === 'path') {
        add(node.fill);
        add(node.stroke?.paint);
      } else if (node.type === 'text') {
        // A text object counts once for each colour in it, however many lines it runs to.
        const counted = new Set<string | number>();
        for (const run of node.runs) for (const paint of [run.fill, run.stroke?.paint]) add(paint, counted);
      }
    }
  };
  scene.layers.forEach((layer) => layer.visible && walk(layer.nodes));
  return [...found.values()].sort((a, b) => b.objects - a.objects).slice(0, limit);
}

/** Pixels as one number each. */
export const wordsOf = (plate: Uint8ClampedArray) => new Uint32Array(plate.buffer, plate.byteOffset, plate.length >> 2);

/** Areas smaller than this share of the page are ignored: a stray pixel is not a print problem. */
const SPECK = 0.0002;

/** How many totals there can be, in whole percent, with so many canvases of named inks. */
export const totalsFor = (canvases: number): number => 401 + 300 * canvases;

/** From how many pixels have each total. */
export function coverageOf(totals: Uint32Array): Coverage {
  const pixels = totals.reduce((sum, n) => sum + n, 0);
  const inked = pixels - totals[0]!;
  const enough = Math.max(1, pixels * SPECK);
  let max = totals.length - 1;
  for (let seen = 0; max > 0; max--) if ((seen += totals[max]!) >= enough) break;
  const heavy = totals.subarray(301).reduce((sum, n) => sum + n, 0);
  return { max, heavy: inked ? heavy / inked : 0 };
}
