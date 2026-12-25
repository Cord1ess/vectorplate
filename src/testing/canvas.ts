/** Stand-ins for the browser's drawing classes that only write down what they are asked to paint. */
import { vi } from 'vitest';

export interface Painted {
  op: 'fill' | 'stroke' | 'fillRect' | 'drawImage' | 'putImageData' | 'fillText' | 'strokeText';
  /** A colour, or an object for a gradient or a pattern. */
  style: unknown;
  blend: string;
  /** Pixels per point in force, as the last `setTransform` gave it. */
  scale: number;
  /** Where on the canvas the point (0, 0) of what was painted came. */
  at: [number, number];
  /** For text: what was set, where along its baseline, the space after each character, and which part of it stands at that place. */
  text?: string;
  x?: number;
  spacing?: string;
  align?: string;
  /** For a box: its corner, width and height as asked for. */
  box?: [number, number, number, number];
  /** For a picture: how far down the canvas its first row and the end of its last row came. */
  rows?: [number, number];
}

/** Every context made since `fakeCanvas`, scratch ones included. */
export const contexts: FakeContext[] = [];

const matrix = { inverse: () => matrix, translate: () => matrix, transformPoint: (point: unknown) => point };

export class FakeContext {
  readonly painted: Painted[] = [];
  /** The width and height of every part that was cleared. */
  readonly cleared: [number, number][] = [];
  /** The pixels last put on it. */
  pixels?: Uint8ClampedArray;
  /** How many states are saved and not yet restored: a clip lasts as long as the state it was set in. */
  saved = 0;
  fillStyle: unknown = '#000';
  strokeStyle: unknown = '#000';
  globalCompositeOperation = 'source-over';
  letterSpacing = '0px';
  textAlign = 'start';
  private zoom = 1;
  private matrix = [1, 0, 0, 1, 0, 0];

  constructor(readonly canvas: FakeCanvas) {}

  setTransform(a: number, b = 0, c = 0, d = a, e = 0, f = 0): void {
    this.zoom = a;
    this.matrix = [a, b, c, d, e, f];
  }
  transform = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
    const m = this.matrix as [number, number, number, number, number, number];
    this.matrix = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  };
  getTransform = () => matrix;
  save = () => void this.saved++;
  restore = () => void this.saved--;
  clearRect = (_x: number, _y: number, width: number, height: number) => void this.cleared.push([width, height]);
  /** Solid all over once a shape was filled on it, else clear. */
  getImageData = (_x: number, _y: number, width: number, height: number) => {
    const pixels = this.createImageData(width, height);
    if (this.painted.some((p) => p.op === 'fill')) pixels.data.fill(255);
    return pixels;
  };
  createImageData = (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) });
  putImageData = (pixels: { data: Uint8ClampedArray }, x: number, y: number, left = 0, top = 0, width = 0, height = 0) => {
    this.pixels = pixels.data.slice();
    // Pixels are put as they are, whatever is set.
    this.painted.push({ op: 'putImageData', style: this.pixels, blend: 'copy', scale: 1, at: [0, 0], box: [x + left, y + top, width, height] });
  };
  createPattern = (from: FakeCanvas) => ({ from, setTransform: () => undefined });
  createLinearGradient = () => ({ addColorStop: () => undefined });
  createRadialGradient = () => ({ addColorStop: () => undefined });
  fill = () => this.note('fill', this.fillStyle);
  fillRect = (x: number, y: number, width: number, height: number) => this.note('fillRect', this.fillStyle, { box: [x, y, width, height] });
  stroke = () => this.note('stroke', this.strokeStyle);
  drawImage = (from: unknown, ...box: number[]) => {
    const [x = 0, y = 0, , height = 0] = box.length > 4 ? box.slice(4) : box;
    const down = (at: number) => this.matrix[1]! * x + this.matrix[3]! * at + this.matrix[5]!;
    // As in a browser, a height below zero moves the box and does not turn the picture over.
    this.note('drawImage', from, { rows: [down(Math.min(y, y + height)), down(Math.max(y, y + height))] });
  };
  fillText = (text: string, x: number) => this.note('fillText', this.fillStyle, { text, x, spacing: this.letterSpacing, align: this.textAlign });
  strokeText = (text: string, x: number) => this.note('strokeText', this.strokeStyle, { text, x, spacing: this.letterSpacing, align: this.textAlign });
  /** Every character is six wide and its small letters are five high, whatever the font. */
  measureText = (text: string) => ({ width: text.length * 6, actualBoundingBoxAscent: 5 });

  private note(op: Painted['op'], style: unknown, more?: Pick<Painted, 'text' | 'x' | 'spacing' | 'align' | 'box' | 'rows'>): void {
    this.painted.push({ op, style, blend: this.globalCompositeOperation, scale: this.zoom, at: [this.matrix[4]!, this.matrix[5]!], ...more });
  }
}

class FakeCanvas {
  readonly context: FakeContext;
  constructor(
    public width: number,
    public height: number,
  ) {
    // Everything else a canvas can do is accepted and forgotten.
    this.context = new Proxy(new FakeContext(this), { get: (real, key) => (key in real ? real[key as keyof FakeContext] : () => undefined) });
    contexts.push(this.context);
  }
  getContext = () => this.context;
  transferToImageBitmap = () => ({ close: () => undefined });
}

class FakeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(from: number | Uint8ClampedArray, second: number, third?: number) {
    this.data = typeof from === 'number' ? new Uint8ClampedArray(from * second * 4) : from;
    this.width = typeof from === 'number' ? from : second;
    this.height = third ?? (typeof from === 'number' ? second : from.length / 4 / second);
  }
}

/** Puts the stand-ins where the engine looks for the browser's classes. Undo with `vi.unstubAllGlobals()`. */
export function fakeCanvas(): void {
  const nothing = class {
    constructor() {
      return new Proxy(this, { get: () => () => undefined });
    }
  };
  contexts.length = 0;
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('ImageData', FakeImageData);
  vi.stubGlobal('Path2D', nothing);
  vi.stubGlobal('DOMMatrix', nothing);
}
