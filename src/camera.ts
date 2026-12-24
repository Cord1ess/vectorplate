/**
 * Pure maths for moving around an artboard. Content is measured in canvas
 * pixels (4 per millimetre), the screen in CSS pixels:
 *   screen = content × scale + (x, y)
 */
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface Rect extends Point, Size {}
export interface Camera extends Point {
  scale: number;
}

export const CONTENT_PX_PER_MM = 4;
/** CSS pixels per millimetre at 96 dpi: what 100% means. */
export const SCREEN_PX_PER_MM = 96 / 25.4;
export const MIN_PERCENT = 5;
export const MAX_PERCENT = 6400;

export const percentForScale = (scale: number) => (scale * CONTENT_PX_PER_MM * 100) / SCREEN_PX_PER_MM;
export const scaleForPercent = (percent: number) => (percent / 100) * (SCREEN_PX_PER_MM / CONTENT_PX_PER_MM);
export const clampScale = (scale: number) => Math.min(scaleForPercent(MAX_PERCENT), Math.max(scaleForPercent(MIN_PERCENT), scale));

export const screenToContent = (camera: Camera, p: Point): Point => ({ x: (p.x - camera.x) / camera.scale, y: (p.y - camera.y) / camera.scale });

/** A part of the content centred in the viewport with some breathing room. */
export function fitTo(part: Rect, viewport: Size, padding = 40): Camera {
  const pad = Math.min(padding, viewport.w / 6, viewport.h / 6);
  const scale = clampScale(Math.min((viewport.w - pad * 2) / part.w, (viewport.h - pad * 2) / part.h));
  return { scale, x: viewport.w / 2 - (part.x + part.w / 2) * scale, y: viewport.h / 2 - (part.y + part.h / 2) * scale };
}

/** Zooms to `scale`, keeping the content under `anchor` (a screen point) where it is. */
export function zoomAt(camera: Camera, scale: number, anchor: Point): Camera {
  const next = clampScale(scale);
  const c = screenToContent(camera, anchor);
  return { scale: next, x: anchor.x - c.x * next, y: anchor.y - c.y * next };
}

/** Never lets the artwork be flung off screen: at least `margin` pixels of it stay visible. */
export function clampPan(camera: Camera, content: Size, viewport: Size, margin = 64): Camera {
  const keep = (at: number, length: number, room: number) => {
    const m = Math.min(margin, length);
    return Math.min(room - m, Math.max(m - length, at));
  };
  return { scale: camera.scale, x: keep(camera.x, content.w * camera.scale, viewport.w), y: keep(camera.y, content.h * camera.scale, viewport.h) };
}
