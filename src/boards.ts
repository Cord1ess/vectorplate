/** Between the design's own points (y up) and the viewer's canvas, 4 px per millimetre (y down). */
import type { ArtBox, View } from './protocol.js';
import type { Artboard } from './scene.js';
import { CONTENT_PX_PER_MM, type Camera, type Point, type Rect, type Size } from './camera.js';

const MM_PER_PT = 25.4 / 72;
export const PX_PER_PT = MM_PER_PT * CONTENT_PX_PER_MM;

export const boardSize = (board: Pick<Artboard, 'width' | 'height'>): Size => ({ w: board.width * PX_PER_PT, h: board.height * PX_PER_PT });
export const boardMm = (board: Pick<Artboard, 'width' | 'height'>) => ({ w: board.width * MM_PER_PT, h: board.height * MM_PER_PT });
export const toPage = (board: Artboard, p: Point): Point => ({ x: board.x + p.x / PX_PER_PT, y: board.top - p.y / PX_PER_PT });

/** The whole artboard with its longer side `side` pixels long. */
export function overviewOf(board: Artboard, side: number): View {
  const scale = side / Math.max(board.width, board.height);
  return { x: board.x, top: board.top, scale, width: Math.max(1, Math.round(board.width * scale)), height: Math.max(1, Math.round(board.height * scale)) };
}

/** The artwork's own part of the artboard with a little air around it, for artwork that is small on its sheet. */
export function cropTo(board: Artboard, art: ArtBox, air = 0.04): Artboard {
  const pad = Math.max(art.w * board.width, art.h * board.height) * air;
  const left = Math.max(0, art.x * board.width - pad);
  const top = Math.max(0, art.y * board.height - pad);
  return {
    name: board.name,
    x: board.x + left,
    top: board.top - top,
    width: Math.min(board.width, (art.x + art.w) * board.width + pad) - left,
    height: Math.min(board.height, (art.y + art.h) * board.height + pad) - top,
  };
}

/**
 * The part of the artboard on screen, on the screen's own pixel grid, so the
 * picture lands one to one. Nothing when the artboard is out of sight.
 */
export function detailOf(board: Artboard, camera: Camera, viewport: Size, density: number): View | undefined {
  const size = boardSize(board);
  const span = (offset: number, length: number, room: number) => {
    const from = Math.max(0, Math.floor(offset * density));
    const to = Math.min(Math.round(room * density), Math.ceil((offset + length * camera.scale) * density));
    return [from, to - from] as const;
  };
  const [left, width] = span(camera.x, size.w, viewport.w);
  const [top, height] = span(camera.y, size.h, viewport.h);
  if (width < 1 || height < 1) return undefined;
  const corner = toPage(board, { x: (left / density - camera.x) / camera.scale, y: (top / density - camera.y) / camera.scale });
  return { x: corner.x, top: corner.y, scale: camera.scale * PX_PER_PT * density, width, height };
}

/** A part of the page, in canvas pixels of the artboard it is on. */
export const toCanvas = (board: Artboard, part: Artboard): Rect => ({
  x: (part.x - board.x) * PX_PER_PT,
  y: (board.top - part.top) * PX_PER_PT,
  w: part.width * PX_PER_PT,
  h: part.height * PX_PER_PT,
});

/** Where a drawn view sits on the canvas. */
export const placeOf = (board: Artboard, view: View): Rect => ({
  x: (view.x - board.x) * PX_PER_PT,
  y: (board.top - view.top) * PX_PER_PT,
  w: (view.width / view.scale) * PX_PER_PT,
  h: (view.height / view.scale) * PX_PER_PT,
});
