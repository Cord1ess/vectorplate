import type { ErrorCode } from './errors.js';
import type { ArtBox, Coverage, DesignInfo, FontSource, FromWorker, Ink, Look, Opening, ProfileSource, Target, ToWorker, View } from './protocol.js';
import { partAddresses, startWorker, type WorkerLike } from './start.js';
import { VERSION } from './version.js';

/** A design on this device, as a `File` or any other `Blob`, or the address of one. */
export type DesignSource = Blob | string | URL;

export type DesignState =
  | ({ status: 'opening' } & Opening)
  | { status: 'ready'; info: DesignInfo; measured?: true; coverage?: Coverage; art?: ArtBox }
  | { status: 'failed'; message: string; code: ErrorCode };

export interface Frame {
  bitmap: ImageBitmap;
  view: View;
  /** False while the picture is still building up. */
  done: boolean;
  ms: number;
}
export interface DesignOptions {
  /** Files for fonts that may be missing on the device. Only the ones the design names are loaded. */
  fonts?: readonly FontSource[];
  /**
   * About how much memory a design may take, in megabytes: 1024 unless given. Of one that would take more, very large
   * pictures are kept as fine as an overview needs, and a closer look first shows them soft and then sharp.
   */
  memory?: number;
  /** The press to show a design for that has no press profile of its own, such as your printer's. */
  profile?: ProfileSource;
}
type FrameListener = (frame: Frame) => void;

/** Whether there is no use in having another worker wait for the next design. */
const unstartable = (state: DesignState) => state.status === 'failed' && (state.code === 'no-worker' || state.code === 'old-browser');
/** A larger file leaves too much behind for its worker to be kept, in bytes. */
const SMALL = 16 << 20;
const TARGETS = ['overview', 'detail'] as const;

/** The worker may not share the page's address, so it gets the full one. */
const fullAddress = <T>(source: T): T | string =>
  typeof source === 'string' && typeof document !== 'undefined' ? new URL(source, document.baseURI).href : source;

/** A design as the worker takes it. Anything else is a mistake of the page, and is told before a worker starts. */
function sendable(source: DesignSource): Blob | string {
  if (source instanceof URL) return source.href;
  // By what it can do: a file from another frame is no `Blob` of this one.
  if (typeof source === 'string' || typeof (source as Partial<Blob> | undefined)?.slice === 'function') return fullAddress(source);
  throw new TypeError('A design is opened from a File, a Blob or an address');
}

/**
 * One open design. All reading and drawing happens in a worker, so the page
 * stays free to pan and zoom while the next sharp picture is made.
 */
export class DesignSession {
  private readonly worker: WorkerLike;
  private readonly changed = new Set<() => void>();
  private readonly frames: Record<Target, Set<FrameListener>> = { overview: new Set(), detail: new Set() };
  private readonly wanted: Record<Target, number> = { overview: 0, detail: 0 };
  private readonly finished: Record<Target, number> = { overview: 0, detail: 0 };
  private ended = false;
  private inkBusy = false;
  private inkNext?: { x: number; y: number };
  private inkReply?: (ink: Ink | null) => void;
  private state: DesignState = { status: 'opening', stage: 'reading' };
  /** The latest whole-artboard picture; kept so late subscribers can show it. */
  overview?: Frame;

  /** The options may also be the list of fonts alone. */
  constructor(source: DesignSource, start: () => WorkerLike = startWorker, options: DesignOptions | readonly FontSource[] = {}) {
    const design = sendable(source);
    const { fonts = [], memory, profile }: DesignOptions = 'length' in options ? { fonts: options } : options;
    this.worker = start();
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
    // A worker that has opened the design did start: whatever stops it after that is another matter.
    this.worker.onerror = () =>
      this.update({
        status: 'failed',
        ...(this.state.status === 'ready'
          ? { message: 'The viewer stopped while showing this file', code: 'stopped' }
          : { message: 'The viewer could not start in this browser', code: 'no-worker' }),
      });
    const parts = partAddresses();
    this.send({
      type: 'open',
      version: VERSION,
      source: design,
      ...(parts && { parts }),
      fonts: fonts.map((font) => ({ ...font, source: fullAddress(font.source) })),
      ...(memory && { memory }),
      ...(profile && { profile: fullAddress(profile) }),
    });
  }

  subscribe = (listener: () => void) => {
    this.changed.add(listener);
    return () => void this.changed.delete(listener);
  };
  snapshot = () => this.state;

  onFrame(target: Target, listener: FrameListener): () => void {
    this.frames[target].add(listener);
    return () => void this.frames[target].delete(listener);
  }
  /** True while a picture that was asked for has not arrived. */
  get drawing(): boolean {
    return this.state.status !== 'failed' && TARGETS.some((t) => this.finished[t] < this.wanted[t]);
  }
  draw(target: Target, view: View, look: Look): void {
    this.send({ type: 'draw', target, seq: ++this.wanted[target], view, look });
  }
  /** Ink amounts under a point of the page. Only the newest question is answered. */
  ink(x: number, y: number, reply: (ink: Ink | null) => void): void {
    this.inkReply = reply;
    if (this.inkBusy) this.inkNext = { x, y };
    else this.askInk(x, y);
  }
  /** Frees all that the design took. Nothing is called after it. */
  close(): void {
    // One that is in the middle of something is ended: nothing else stops it at once.
    this.end(this.state.status === 'ready' && !this.drawing && this.state.info.size <= SMALL);
    this.overview?.bitmap.close();
    this.overview = undefined;
    this.changed.clear();
    TARGETS.forEach((t) => this.frames[t].clear());
  }

  /** A message can be on its way when the worker is ended, and would bring a picture that nobody frees. */
  private end(reusable = false): void {
    if (this.ended) return;
    this.ended = true;
    this.worker.onmessage = this.worker.onerror = null;
    if (reusable && this.worker.rest) this.worker.rest();
    else if (this.worker.renew && !unstartable(this.state)) this.worker.renew();
    else this.worker.terminate();
  }
  private askInk(x: number, y: number): void {
    this.inkBusy = true;
    this.send({ type: 'ink', x, y });
  }
  private send(message: ToWorker): void {
    // By now the worker may be showing another design.
    if (!this.ended) this.worker.postMessage(message);
  }
  private update(state: DesignState): void {
    this.state = state;
    // A design that failed cannot be used again, and its worker may hold gigabytes.
    if (state.status === 'failed') this.end();
    this.changed.forEach((fn) => fn());
  }

  private receive(message: FromWorker): void {
    switch (message.type) {
      case 'progress': {
        const { type: _, ...opening } = message;
        return this.update({ status: 'opening', ...opening });
      }
      case 'opened':
        return this.update({ status: 'ready', info: message.info });
      case 'failed':
        return this.update({ status: 'failed', message: message.message, code: message.code });
      case 'measured':
        if (this.state.status === 'ready') this.update({ ...this.state, measured: true, coverage: message.coverage, art: message.art });
        return;
      case 'ink': {
        const next = this.inkNext;
        this.inkNext = undefined;
        this.inkBusy = false;
        if (next) this.askInk(next.x, next.y);
        else this.inkReply?.(message.ink);
        return;
      }
      case 'frame':
        return this.show(message.target, message.seq, message);
    }
  }
  private show(target: Target, seq: number, { bitmap, view, done, ms }: Frame): void {
    // A newer picture is on its way: this one would only flash past.
    if (seq < this.wanted[target]) return bitmap.close();
    if (done) this.finished[target] = seq;
    const frame = { bitmap, view, done, ms };
    if (target === 'overview') {
      const old = this.overview;
      this.overview = frame;
      this.frames.overview.forEach((fn) => fn(frame));
      old?.bitmap.close();
    } else {
      this.frames.detail.forEach((fn) => fn(frame));
      bitmap.close();
    }
  }
}
