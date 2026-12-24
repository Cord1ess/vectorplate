import { boardSize, detailOf, overviewOf, placeOf, toCanvas, toPage } from '../boards.js';
import { clampPan, fitTo, percentForScale, screenToContent, zoomAt, type Camera, type Point, type Rect, type Size } from '../camera.js';
import type { Look } from '../protocol.js';
import type { Artboard } from '../scene.js';
import type { DesignSession, Frame } from '../session.js';

const OVERVIEW_SIDE = 1800;
/** The view counts as resting after this long without a gesture. */
const REST_MS = 90;

/** A canvas laid over the host, moved by its transform. */
function layer(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { position: 'absolute', top: '0', left: '0', transformOrigin: '0 0', visibility: 'hidden', willChange: 'transform' });
  return canvas;
}

export interface StageEvents {
  zoom: (percent: number) => void;
  /** Page point under the cursor, or nothing when it leaves. */
  point: (at?: Point) => void;
}

/**
 * Two pictures of the same artboard: the whole of it, which follows every
 * gesture, and a sharp cut of what is on screen, redrawn when the view rests.
 */
export class Stage {
  private readonly pointers = new Map<number, Point>();
  private camera: Camera = { x: 0, y: 0, scale: 1 };
  private session?: DesignSession;
  private board?: Artboard;
  private look?: Look;
  private place?: Rect;
  private frame = 0;
  private rest = 0;
  private touched = false;

  private readonly whole = layer();
  private readonly sharp = layer();
  private readonly ended = new AbortController();
  private readonly resized: ResizeObserver;
  /** The element's own styles, to give back. */
  private readonly before: Pick<CSSStyleDeclaration, 'position' | 'overflow' | 'touchAction'>;

  constructor(
    private readonly root: HTMLElement,
    private readonly events: StageEvents,
  ) {
    const { position, overflow, touchAction } = root.style;
    this.before = { position, overflow, touchAction };
    if (getComputedStyle(root).position === 'static') root.style.position = 'relative';
    root.style.overflow = 'hidden';
    root.style.touchAction = 'none';
    root.prepend(this.whole, this.sharp);
    const { signal } = this.ended;
    root.addEventListener('wheel', this.onWheel, { passive: false, signal });
    root.addEventListener('pointerdown', this.onDown, { signal });
    root.addEventListener('pointermove', this.onMove, { signal });
    root.addEventListener('pointerup', this.onUp, { signal });
    root.addEventListener('pointercancel', this.onUp, { signal });
    root.addEventListener('pointerleave', () => events.point(), { signal });
    this.resized = new ResizeObserver(() => (this.touched ? this.move(this.camera) : this.fit()));
    this.resized.observe(root);
  }

  /** Takes everything off the page again. */
  destroy(): void {
    this.clear();
    this.ended.abort();
    this.resized.disconnect();
    cancelAnimationFrame(this.frame);
    this.whole.remove();
    this.sharp.remove();
    Object.assign(this.root.style, this.before);
  }
  attach(session: DesignSession): void {
    this.clear();
    this.session = session;
    session.onFrame('overview', this.showWhole);
    session.onFrame('detail', this.showSharp);
  }
  clear(): void {
    clearTimeout(this.rest);
    this.session = this.board = this.place = undefined;
    for (const canvas of [this.whole, this.sharp]) {
      canvas.style.visibility = 'hidden';
      // A hidden canvas keeps its pixels otherwise.
      canvas.width = canvas.height = 1;
    }
  }
  setBoard(board: Artboard, look: Look): void {
    this.board = board;
    this.place = undefined;
    this.whole.style.visibility = this.sharp.style.visibility = 'hidden';
    this.look = look;
    this.fit();
    this.redraw();
  }
  setLook(look: Look): void {
    this.look = look;
    this.redraw();
  }

  /** Fits a part of the page, or the whole artboard. */
  fit(part?: Artboard): void {
    if (!this.board) return;
    this.touched = part !== undefined;
    this.move(fitTo(part ? toCanvas(this.board, part) : { x: 0, y: 0, ...boardSize(this.board) }, this.viewport));
  }
  zoom(factor: number, anchor: Point = { x: this.viewport.w / 2, y: this.viewport.h / 2 }): void {
    this.touched = true;
    this.move(zoomAt(this.camera, this.camera.scale * factor, anchor));
  }

  private get viewport(): Size {
    return { w: this.root.clientWidth, h: this.root.clientHeight };
  }
  private get density(): number {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  private move(camera: Camera): void {
    if (!this.board) return;
    this.camera = clampPan(camera, boardSize(this.board), this.viewport);
    this.frame ||= requestAnimationFrame(this.position);
    clearTimeout(this.rest);
    this.rest = window.setTimeout(this.sharpen, REST_MS);
    this.events.zoom(percentForScale(this.camera.scale));
  }
  private readonly position = () => {
    this.frame = 0;
    if (!this.board) return;
    const { x, y, scale } = this.camera;
    const put = (canvas: HTMLCanvasElement, at: Rect) => {
      canvas.style.transform = `translate(${x + at.x * scale}px, ${y + at.y * scale}px) scale(${(at.w * scale) / canvas.width}, ${(at.h * scale) / canvas.height})`;
    };
    put(this.whole, { x: 0, y: 0, ...boardSize(this.board) });
    if (this.place) put(this.sharp, this.place);
  };
  private readonly sharpen = () => {
    if (!this.session || !this.board || !this.look || !this.viewport.w) return;
    const view = detailOf(this.board, this.camera, this.viewport, this.density);
    if (view) this.session.draw('detail', view, this.look);
  };
  private redraw(): void {
    if (!this.session || !this.board || !this.look) return;
    this.sharpen();
    this.session.draw('overview', overviewOf(this.board, OVERVIEW_SIDE), this.look);
  }

  private readonly showWhole = ({ bitmap }: Frame) => {
    this.whole.width = bitmap.width;
    this.whole.height = bitmap.height;
    this.whole.getContext('2d')?.drawImage(bitmap, 0, 0);
    this.whole.style.visibility = 'visible';
    this.position();
  };
  private readonly showSharp = ({ bitmap, view }: Frame) => {
    if (!this.board) return;
    this.sharp.width = bitmap.width;
    this.sharp.height = bitmap.height;
    this.sharp.getContext('bitmaprenderer')?.transferFromImageBitmap(bitmap);
    this.place = placeOf(this.board, view);
    this.sharp.style.visibility = 'visible';
    this.position();
  };

  private local(e: MouseEvent): Point {
    const box = this.root.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }
  /** Wheel and pinch zoom; shift scrolls sideways as everywhere else. */
  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const step = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 16 : e.deltaY;
    if (e.shiftKey) this.pan(-(e.deltaX || step), 0);
    else this.zoom(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.002)), this.local(e));
  };
  private readonly onDown = (e: PointerEvent) => {
    this.root.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, this.local(e));
  };
  private readonly onUp = (e: PointerEvent) => void this.pointers.delete(e.pointerId);
  private readonly onMove = (e: PointerEvent) => {
    const now = this.local(e);
    if (this.board) this.events.point(toPage(this.board, screenToContent(this.camera, now)));
    const before = this.pointers.get(e.pointerId);
    if (!before) return;
    const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1];
    this.pointers.set(e.pointerId, now);
    if (other) {
      const spread = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      this.zoom(spread(now) / spread(before), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
      this.pan((now.x - before.x) / 2, (now.y - before.y) / 2);
    } else this.pan(now.x - before.x, now.y - before.y);
  };
  /** Moves by whole screen pixels, so what is already drawn can be kept. */
  pan(dx: number, dy: number): void {
    this.touched = true;
    const whole = (v: number) => Math.round(v * this.density) / this.density;
    this.move({ scale: this.camera.scale, x: this.camera.x + whole(dx), y: this.camera.y + whole(dy) });
  }
}
