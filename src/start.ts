/**
 * Starts the worker wherever the package ends up: next to its file, or from a copy inside the package.
 * One that is done with a small design waits for the next, which then opens without the start.
 */
import type { FromWorker, ToWorker } from './protocol.js';

/** What a session needs from a worker, so tests and sites can pass in their own. */
export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'> & {
  /** Empties the worker and keeps it for another design. One without this is ended instead. */
  rest?(): void;
};

/** How long a worker waits for another design. */
const WAIT_MS = 60_000;
let waiting: { worker: WorkerLike; until: ReturnType<typeof setTimeout> } | undefined;

/** The worker that waits, if there is one. It waits no longer. */
function takeWaiting(): WorkerLike | undefined {
  const worker = waiting?.worker;
  clearTimeout(waiting?.until);
  waiting = undefined;
  return worker;
}
/** One is enough: a second is ended. */
function wait(worker: WorkerLike): void {
  if (waiting) return worker.terminate();
  const end = () => takeWaiting()?.terminate();
  worker.onerror = end;
  waiting = { worker, until: setTimeout(end, WAIT_MS) };
}

/** The worker for one design: the one that waits, or a new one. */
export const startWorker = (): WorkerLike => takeWaiting() ?? newWorker();

/** Starts the worker before there is a design to open, so that the first one opens sooner. */
export function prepare(): void {
  if (!waiting && typeof Worker !== 'undefined') newWorker().rest!();
}

/**
 * Some bundlers leave the worker file behind, and browsers refuse to start one
 * from another site. Until the worker has answered, what was sent is kept, so
 * the spare copy can take over without the session noticing.
 */
function newWorker(): WorkerLike {
  const sent: unknown[] = [];
  let worker: Worker | undefined;
  let answered = false;
  let closed = false;
  /** Until the worker says that it is empty, what it sends is about the design before. */
  let emptying = false;
  /** Where the spare copy is, until it has been loaded. */
  let address = '';

  const use = (next: Worker, failed: (event: ErrorEvent) => void) => {
    worker = next;
    next.onmessage = (event) => {
      answered = true;
      sent.length = 0;
      release();
      if (!emptying) shell.onmessage?.call(next, event);
      else if ((event.data as FromWorker).type === 'closed') emptying = false;
    };
    next.onerror = (event) => (answered ? report(event) : failed(event));
  };
  // On a server there are no workers, and no `ErrorEvent` either.
  const report = (event?: ErrorEvent) => shell.onerror?.call(worker as Worker, event ?? (new Event('error') as ErrorEvent));
  const release = () => {
    if (address) URL.revokeObjectURL(address);
    address = '';
  };
  const useSpare = async (event?: ErrorEvent) => {
    worker?.terminate();
    worker = undefined;
    try {
      const { workerCode } = await import('./spare.js');
      if (closed) return;
      if (!workerCode) return report(event);
      address = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
      use(new Worker(address, { type: 'module' }), report);
      sent.forEach((message) => worker?.postMessage(message));
    } catch {
      release();
      report(event);
    }
  };

  const shell: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message: unknown) => {
      if (!answered) sent.push(message);
      worker?.postMessage(message);
    },
    terminate: () => {
      closed = true;
      sent.length = 0;
      release();
      worker?.terminate();
    },
    rest: () => {
      shell.onmessage = null;
      emptying = true;
      shell.postMessage({ type: 'close' } satisfies ToWorker);
      wait(shell);
    },
  };
  try {
    use(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), (event) => void useSpare(event));
  } catch {
    void useSpare();
  }
  return shell;
}
