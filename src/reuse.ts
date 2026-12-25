/** Works out how much of a finished picture is still right after the view moved. */
import type { View } from './protocol.js';

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** The box around two, or the second where there is no first. */
export function around(a: PixelBox | undefined, b: PixelBox): PixelBox {
  if (!a) return b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export const meets = (a: PixelBox, b: PixelBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** Whether the first box has all of the second in it. */
export const holds = (a: PixelBox, b: PixelBox) => a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
export interface Reuse {
  /** The kept part, in pixels of the old picture and of the new one. */
  from: PixelBox;
  to: PixelBox;
  /** What has to be drawn, in pixels of the new picture. */
  missing: PixelBox[];
}

/** How far a move may be from whole pixels and still count as one. */
const SNAP = 0.01;
/** Below this share, starting over is as quick. */
const WORTH = 0.25;

/** Nothing when the scale changed, the move is not by whole pixels, or too little is left. */
export function reuse(old: View, next: View): Reuse | undefined {
  if (Math.abs(old.scale - next.scale) > next.scale * 1e-9) return undefined;
  const [mx, my] = [(next.x - old.x) * next.scale, (old.top - next.top) * next.scale];
  const [dx, dy] = [Math.round(mx), Math.round(my)];
  if (Math.abs(mx - dx) > SNAP || Math.abs(my - dy) > SNAP) return undefined;
  const x = Math.max(0, -dx);
  const y = Math.max(0, -dy);
  const width = Math.min(next.width, old.width - dx) - x;
  const height = Math.min(next.height, old.height - dy) - y;
  if (width <= 0 || height <= 0 || width * height < WORTH * next.width * next.height) return undefined;
  const missing = [
    { x: 0, y: 0, width: next.width, height: y },
    { x: 0, y: y + height, width: next.width, height: next.height - y - height },
    { x: 0, y, width: x, height },
    { x: x + width, y, width: next.width - x - width, height },
  ].filter((b) => b.width > 0 && b.height > 0);
  return { from: { x: x + dx, y: y + dy, width, height }, to: { x, y, width, height }, missing };
}
