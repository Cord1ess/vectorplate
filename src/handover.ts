/**
 * Hands finished pixels to the page as a picture. Most of that time the browser makes room for it,
 * so the room for the next one is made while nothing else is asked for. Mostly it has the same size.
 */
type Context = OffscreenCanvasRenderingContext2D;

/** So many bytes may stay ready between designs. */
const KEPT = 16 << 20;
let spare: Context | undefined;

const fits = (width: number, height: number) => spare?.canvas.width === width && spare.canvas.height === height;
// In plain memory: on the graphics card the first one would wait until that has started.
const roomFor = (width: number, height: number): Context => new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;

export function pictureOf(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): ImageBitmap {
  const ctx = fits(width, height) ? spare! : roomFor(width, height);
  spare = undefined;
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
  return ctx.canvas.transferToImageBitmap();
}

/** Makes room for a picture of this size, unless there is. True when that was something to do. */
export function makeReady(width: number, height: number): boolean {
  if (fits(width, height)) return false;
  spare = roomFor(width, height);
  // The browser puts it off until somebody looks.
  spare.fillRect(0, 0, width, height);
  spare.getImageData(0, 0, 1, 1);
  return true;
}
export function tidyRoom(): void {
  if (spare && spare.canvas.width * spare.canvas.height * 4 > KEPT) spare = undefined;
}
