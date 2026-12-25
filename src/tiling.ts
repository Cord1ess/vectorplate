/** Which tiles of a pattern are in sight, and whether they are drawn one by one. */
import type { PixelBox } from './reuse.js';
import { boundsThrough, invert, type Matrix, type Node, type Tile } from './scene.js';

/** A pattern's tiles are drawn one by one while that takes no more than this many objects, and no more than this many tiles. */
const MOST_OBJECTS = 4000;
const MOST_TILES = 4096;
/** Past that, one tile is drawn as a picture of at most this many pixels a side, which is repeated. */
const STAMP_MOST = 512;
/** Pixels of that picture to one pixel of the screen, so the copies come out smooth. */
const STAMP_FINER = 2;

export interface Tiling {
  /** The tiles in sight: from the first column and row up to the second. */
  i0: number;
  i1: number;
  j0: number;
  j1: number;
  /** The size of a tile in its own space. */
  width: number;
  height: number;
  /** What can be seen of the pattern, in that space. */
  seen: ReturnType<typeof boundsThrough>;
  /** Each tile is drawn as the art it is. Otherwise one is drawn as a picture of so many pixels. */
  each: boolean;
  across: number;
  down: number;
}

/** What of a pattern lies in a box of pixels, if it can be drawn at all. */
export function tilesIn(tile: Tile, toPixels: Matrix, box: PixelBox): Tiling | undefined {
  const [l, b, r, t] = tile.box;
  const [width, height] = [r - l, t - b];
  const back = invert(toPixels);
  if (!back || !(width > 0 && height > 0)) return undefined;
  const seen = boundsThrough(back, [box.x, box.y, box.x + box.width, box.y + box.height]);
  const [i0, i1] = [Math.floor((seen[0] - r) / width) + 1, Math.ceil((seen[2] - l) / width)];
  const [j0, j1] = [Math.floor((seen[1] - t) / height) + 1, Math.ceil((seen[3] - b) / height)];
  const count = (i1 - i0) * (j1 - j0);
  const [w, h] = [Math.hypot(toPixels[0], toPixels[1]) * width, Math.hypot(toPixels[2], toPixels[3]) * height];
  const each = count <= MOST_TILES && (Math.max(w, h) > STAMP_MOST || count * weightOf(tile) <= MOST_OBJECTS);
  const size = (pixels: number) => Math.max(1, Math.min(STAMP_MOST, Math.round(pixels * STAMP_FINER)));
  return { i0, i1, j0, j1, width, height, seen, each, across: size(w), down: size(h) };
}

const weights = new WeakMap<Tile, number>();
/** How many objects one tile takes to draw, counted no further than matters. */
function weightOf(tile: Tile): number {
  let weight = weights.get(tile);
  if (weight === undefined) {
    const count = (nodes: readonly Node[], sofar: number): number => {
      for (const node of nodes) {
        if (sofar > MOST_OBJECTS) break;
        sofar = node.type === 'group' ? count(node.children, sofar) : sofar + 1;
      }
      return sofar;
    };
    weights.set(tile, (weight = Math.max(1, count(tile.art.children, 0))));
  }
  return weight;
}
