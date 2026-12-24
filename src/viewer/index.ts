/** A ready-made view of a design in any element: pan, zoom, touch and keyboard. No buttons, text or styling. */
import { cropTo } from '../boards.js';
import type { ErrorCode } from '../errors.js';
import type { Point } from '../camera.js';
import { defaultLook } from '../look.js';
import type { ArtBox, Coverage, DesignInfo, Ink, Look } from '../protocol.js';
import { DesignSession, type DesignOptions, type DesignSource } from '../session.js';
import { prepare, type WorkerLike } from '../start.js';
import { Stage } from './stage.js';

export interface ViewerOptions extends DesignOptions {
  /** The design is open and about to be drawn. */
  onOpen?: (info: DesignInfo) => void;
  onError?: (message: string, code: ErrorCode) => void;
  /** Ink amounts are known. Called again when overprint changes them. */
  onMeasure?: (coverage?: Coverage) => void;
  onZoom?: (percent: number) => void;
  /** Ink under the pointer; nothing when it leaves the design. Never called for RGB designs. */
  onInk?: (ink: Ink | null, at?: Point) => void;
  /** Arrows pan, + and − zoom, 0 fits, while the element has focus. On unless false. */
  keyboard?: boolean;
  /** Starts your own copy of the package's `worker.js`, for sites that host it themselves. */
  worker?: () => WorkerLike;
}

const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
const ARROW_STEP = 60;
const ZOOM_STEP = 1.5;

export class Viewer {
  /** The open design, for anything this view does not cover. */
  session?: DesignSession;
  info?: DesignInfo;
  private readonly stage: Stage;
  private readonly ended = new AbortController();
  private current?: Look;
  private board = 0;
  /** Where the artwork sits on the first artboard, once measured. */
  private art?: ArtBox;

  constructor(
    host: HTMLElement,
    private readonly options: ViewerOptions = {},
  ) {
    if (!host) throw new TypeError('A viewer needs an element to be in');
    this.stage = new Stage(host, { zoom: (percent) => options.onZoom?.(percent), point: this.point });
    // The page will most likely open something soon.
    if (!options.worker) prepare();
    if (options.keyboard === false) return;
    if (!host.hasAttribute('tabindex')) {
      host.tabIndex = 0;
      this.ended.signal.addEventListener('abort', () => host.removeAttribute('tabindex'));
    }
    host.addEventListener('keydown', this.onKey, { signal: this.ended.signal });
  }

  /** Opens a design in place of the current one. */
  open(source: DesignSource): DesignSession {
    this.close();
    const session = (this.session = new DesignSession(source, this.options.worker, this.options));
    this.stage.attach(session);
    let measured: Coverage | true | undefined;
    session.subscribe(() => {
      const state = session.snapshot();
      if (state.status === 'failed') return this.options.onError?.(state.message, state.code);
      if (state.status !== 'ready') return;
      if (!this.info) {
        this.info = state.info;
        this.current = defaultLook(state.info);
        this.options.onOpen?.(state.info);
        this.showArtboard(this.board);
      }
      if (state.measured && measured !== (state.coverage ?? true)) {
        measured = state.coverage ?? true;
        this.art ??= state.art;
        this.options.onMeasure?.(state.coverage);
      }
    });
    return session;
  }
  /** Closes the design and leaves the view empty, ready for another. */
  close(): void {
    this.session?.close();
    this.stage.clear();
    this.session = this.info = this.current = this.art = undefined;
    this.board = 0;
  }
  /** Closes the design and gives the element back as it was. */
  destroy(): void {
    this.close();
    this.ended.abort();
    this.stage.destroy();
  }

  /** Layers, plates, overprint, outlines and the ink limit. */
  get look(): Look | undefined {
    return this.current;
  }
  set look(look: Look | undefined) {
    if (!look || !this.info) return;
    this.current = look;
    this.stage.setLook(look);
  }

  showArtboard(index: number): void {
    const board = this.info?.artboards[index];
    if (!board || !this.current) return;
    this.board = index;
    this.stage.setBoard(board, this.current);
  }
  fit(): void {
    this.stage.fit();
  }
  /** Zooms to the artwork when it is small on its artboard. Only known for the first one. */
  fitArtwork(): void {
    const board = this.info?.artboards[this.board];
    if (board) this.stage.fit(this.art && this.board === 0 ? cropTo(board, this.art) : undefined);
  }
  zoom(factor: number): void {
    this.stage.zoom(factor);
  }
  pan(dx: number, dy: number): void {
    this.stage.pan(dx, dy);
  }

  private readonly point = (at?: Point) => {
    const { onInk } = this.options;
    if (!onInk || this.info?.colorMode !== 'cmyk') return;
    if (at) this.session?.ink(at.x, at.y, (ink) => onInk(ink, at));
    else onInk(null);
  };
  private readonly onKey = (e: KeyboardEvent) => {
    if (!this.info || e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    if (arrow) this.pan(arrow[0] * ARROW_STEP, arrow[1] * ARROW_STEP);
    else if (e.key === '+' || e.key === '=') this.zoom(ZOOM_STEP);
    else if (e.key === '-') this.zoom(1 / ZOOM_STEP);
    else if (e.key === '0') this.fit();
    else return;
    e.preventDefault();
  };
}

export const createViewer = (host: HTMLElement, options?: ViewerOptions): Viewer => new Viewer(host, options);
