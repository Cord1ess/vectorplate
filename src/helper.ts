/**
 * A second worker for a large design, started from the same file as the first. It fetches the document,
 * unpacks it and keeps its pictures small, while the first one reads what has come of it. Here is the side
 * of the first worker, `helping.ts` is the other. Where no helper can start, one worker does it all.
 */
import type { Arriving } from './arriving.js';
import { Unreachable, type ByteSource } from './bytes.js';
import { sizeOf, type Plan } from './container.js';
import { DesignError, type ErrorCode } from './errors.js';
import { startKernel } from './kernel.js';
import type { Again, Finer } from './native.js';
import { TooMuchWork } from './ps/limits.js';
import type { Shrunk } from './sieve.js';
import type { WorkerLike } from './start.js';

/** The document of `plan` in the file at `place`, which may take `room` bytes before its large pictures are shrunk. */
export interface Task {
  type: 'help';
  place: NonNullable<ByteSource['place']>;
  plan: Plan;
  room: number;
  /** What came of the file already, from its start on. */
  begun?: Uint8Array;
  /** The document was sent already, and only these pictures of it are wanted. */
  again?: Again & { wanted: [at: number, by: number][] };
}
export type ToHelper =
  | Task
  /** The block of a part that was taken over, to be filled again. */
  | { type: 'spare'; block: ArrayBuffer }
  | { type: 'finer'; wanted: [at: number, by: number][] };
export type FromHelper =
  /** More of the document. `read`: bytes read from the file since the last one. */
  | { type: 'part'; part: Uint8Array; read: number; shrunk: [number, Shrunk][] }
  /** That was all. `again`: with this, pictures can be read once more. */
  | { type: 'end'; again?: Again }
  /** Without a message nothing is known but that it did not work. */
  | { type: 'failed'; message?: string; code?: ErrorCode }
  | { type: 'picture'; at: number; samples: Uint8Array }
  | { type: 'found'; failed: boolean };

/** The helper did not start, or the index led it to damaged data: the file has to be read without it. */
export class Lost extends Error {}

/** A helper that has not said a word in this time is given up. Loading it can take long on a busy device. */
const SILENT_MS = 15_000;
/** No document can take more, as places in it are 32-bit numbers. */
const MOST = 2 ** 31 - 1;

/** The memory it takes, which is handed over with it. */
export const blocksOf = ({ marks, packed = [] }: Again): ArrayBuffer[] => [
  ...new Set([...packed, ...marks.map(({ mark }) => mark.tail)].map(({ buffer }) => buffer as ArrayBuffer)),
];

/** The document as the helper sends it. */
export class Helper implements Arriving {
  data = new Uint8Array(0);
  done = false;
  readonly shrunk = new Map<number, Shrunk>();
  /** Reads pictures again once all has come, if any were shrunk. */
  finer?: Finer;
  /** Called once all has come. */
  whole?: () => void;

  /**
   * How large the document gets is not known, and the memory of a kernel grows where it lies. A larger block
   * in place of a full one would leave the old one about, and so take twice the room or more.
   */
  private memory = startKernel();
  private error?: Error;
  private wake?: () => void;
  private looking?: { found: Parameters<Finer>[1]; done: () => void; fail: (error: Error) => void };
  private count: ByteSource['count'];
  /** When it began, how much it has to read, and how much it has read. */
  private since = 0;
  private size = 0;
  private read = 0;
  private silent?: ReturnType<typeof setTimeout>;
  private worker: WorkerLike;
  private task?: Task;
  /** What the next worker needs to read pictures again. The first ends with the document, as the memory it took for that is not wanted any more. */
  private again?: Again;

  constructor(private readonly start: () => WorkerLike) {
    this.worker = this.started();
  }
  private started(): WorkerLike {
    const worker = this.start();
    worker.onmessage = ({ data }: MessageEvent<FromHelper>) => this.receive(data);
    worker.onerror = () => this.fail(new Lost());
    return worker;
  }

  begin({ place, count, handOn }: ByteSource, plan: Plan, room: number): void {
    this.count = count;
    [this.since, this.size] = [performance.now(), sizeOf(plan.spans)];
    this.task = { type: 'help', place: place!, plan, room };
    this.send({ ...this.task, ...(handOn && { begun: handOn() }) });
  }

  async more(): Promise<void> {
    if (!this.error && !this.done) await new Promise<void>((wake) => (this.wake = wake));
    if (this.error) throw this.error;
  }

  /** How many milliseconds the rest will take, going by the time so far. */
  get left(): number {
    return ((performance.now() - this.since) * Math.max(0, this.size - this.read)) / Math.max(1, this.read);
  }

  /** The whole document. Nothing here holds on to it from then on, so it goes with the last part of it that is in use. */
  handOver(): Uint8Array {
    const { data } = this;
    this.data = new Uint8Array(0);
    this.memory = undefined;
    return data;
  }

  end(): void {
    clearTimeout(this.silent);
    this.worker.onmessage = this.worker.onerror = null;
    this.worker.terminate();
  }

  private send(task: Task, blocks: ArrayBuffer[] = []): void {
    this.silent = setTimeout(() => this.fail(new Lost()), SILENT_MS);
    this.worker.postMessage(task, blocks);
  }

  private fail(error: Error): void {
    this.end();
    this.error = error;
    this.looking?.fail(error);
    this.wake?.();
  }

  private receive(message: FromHelper): void {
    clearTimeout(this.silent);
    switch (message.type) {
      case 'part':
        this.count?.(message.read);
        this.read += message.read;
        for (const [start, shrunk] of message.shrunk) this.shrunk.set(start, shrunk);
        if (message.part.length) this.add(message.part);
        return;
      case 'end':
        this.done = true;
        this.end();
        this.again = message.again;
        if (message.again) this.finer = this.look;
        this.whole?.();
        this.wake?.();
        return;
      case 'failed': {
        const { message: text, code } = message;
        return this.fail(!text ? new Lost() : code === 'unreachable' ? new Unreachable(text) : new DesignError(text, code!));
      }
      case 'picture':
        this.looking?.found(message.at, message.samples);
        return;
      case 'found':
        if (message.failed) this.looking?.fail(new Unreachable());
        else this.looking?.done();
        this.looking = undefined;
    }
  }

  private add(part: Uint8Array): void {
    const have = this.data.length;
    const need = have + part.length;
    try {
      if (need > MOST) throw new RangeError();
      this.data = new Uint8Array(this.memory!.room(need), 0, need);
    } catch {
      return this.fail(new TooMuchWork('The file unpacks to more than a browser can hold'));
    }
    this.data.set(part, have);
    const spare = part.buffer as ArrayBuffer;
    this.worker.postMessage({ type: 'spare', block: spare } satisfies ToHelper, [spare]);
    this.wake?.();
  }

  private readonly look: Finer = (wanted, found) =>
    new Promise((done, fail) => {
      this.looking = { found, done, fail };
      const { again } = this;
      if (!again) return this.worker.postMessage({ type: 'finer', wanted: [...wanted] } satisfies ToHelper);
      this.again = undefined;
      this.worker = this.started();
      this.send({ ...this.task!, again: { ...again, wanted: [...wanted] } }, blocksOf(again));
    });
}

let current: Helper | undefined;
/** Ends the helper of the design that is closed. */
export function endHelper(): void {
  current?.end();
  current = undefined;
}

/** Starts a helper, or gives nothing where that is not possible. */
export function startHelper(): Helper | undefined {
  endHelper();
  try {
    return (current = new Helper(sameWorker));
  } catch {
    return undefined;
  }
}

/** A worker from the file that this one runs. Browsers start none from another site, but let one import from there. */
function sameWorker(): Worker {
  // A worker that was started like that has the address of the small piece that imports, and only the file knows its own.
  const file = location.protocol === 'blob:' ? import.meta.url : location.href;
  const near = new URL(file).origin === self.origin;
  return new Worker(near ? file : URL.createObjectURL(new Blob([`import ${JSON.stringify(file)}`], { type: 'text/javascript' })), { type: 'module' });
}
