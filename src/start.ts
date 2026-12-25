/**
 * Starts the worker wherever the package ends up: next to its file, from another site, or where a bundler put it.
 * One that is done with a small design waits for the next, which then opens without the start.
 * After a large one a fresh worker waits.
 */
import { askAhead } from './firstpart.js';
import type { FromWorker, PartAddresses, ToWorker } from './protocol.js';

/** What a session needs from a worker, so tests and sites can pass in their own. */
export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'> & {
  /** Empties the worker and keeps it for another design. One without this is ended instead. */
  rest?(): void;
  /** Ends the worker, which frees all it held at once, and has a fresh one wait for another design. */
  renew?(): void;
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

/** Where the parts are that the worker loads only when it needs them. A bundle in one file has no place for them. */
export function partAddresses(): PartAddresses | undefined {
  try {
    return {
      eps: new URL('./eps.ts', import.meta.url).href,
      loops: new URL('./loops.ts', import.meta.url).href,
      linked: new URL('./linked.ts', import.meta.url).href,
      foreign: new URL('./foreign.ts', import.meta.url).href,
      jpeg: new URL('./ps/jpeg.ts', import.meta.url).href,
    };
  } catch {
    return undefined;
  }
}
/** The same files as the bundler knows them, for those that leave behind what is only named by address. */
const chunks = {
  eps: () => import('./eps.js'),
  loops: () => import('./loops.js'),
  linked: () => import('./linked.js'),
  foreign: () => import('./foreign.js'),
  jpeg: () => import('./ps/jpeg.js'),
};

/**
 * Some bundlers leave the worker file behind, and browsers refuse to start one from another site.
 * The page then loads the same file as a module, which tells where it is, and a worker made here
 * imports it from there. Until the worker has answered, what was sent is kept, so that the session
 * does not notice.
 */
function newWorker(): WorkerLike {
  const sent: unknown[] = [];
  let worker: Worker | undefined;
  let answered = false;
  let closed = false;
  /** Until the worker says that it is empty, what it sends is about the design before. */
  let emptying = false;
  /** The request for the design's file that was made here, and whether its reply is still to be handed on. */
  let ahead: ReturnType<typeof askAhead>;
  let waits = false;
  /** Where the made worker is, until it has started. */
  let made = '';

  const use = (next: Worker, failed: (event: ErrorEvent) => void) => {
    worker = next;
    next.onmessage = (event: MessageEvent<FromWorker>) => {
      const { data } = event;
      answered = true;
      sent.length = 0;
      release();
      void handOn(next);
      if (data.type === 'part') void find(data.part, next);
      else if (!emptying) shell.onmessage?.call(next, event);
      else if (data.type === 'closed') emptying = false;
    };
    next.onerror = (event) => (answered ? report(event) : failed(event));
  };
  /** Only to a worker that has answered: what is handed on is here no more, for another. */
  const handOn = async (to: Worker) => {
    if (!waits) return;
    waits = false;
    const reply = await ahead!.reply;
    if (!closed) to.postMessage({ type: 'reply', ...reply } satisfies ToWorker, reply.body ? [reply.body] : []);
  };
  const find = async (part: keyof PartAddresses, asking: Worker) => {
    const chunk = await chunks[part]().catch(() => undefined);
    asking.postMessage({ type: 'part', part, ...(chunk && { address: chunk.address }) } satisfies ToWorker);
  };
  // On a server there are no workers, and no `ErrorEvent` either.
  const report = (event?: ErrorEvent) => shell.onerror?.call(worker as Worker, event ?? (new Event('error') as ErrorEvent));
  const release = () => {
    if (made) URL.revokeObjectURL(made);
    made = '';
  };
  const startElsewhere = async (event?: ErrorEvent) => {
    worker?.terminate();
    worker = undefined;
    try {
      await import('./worker.js');
      const address = (globalThis as { vectorplateWorker?: string }).vectorplateWorker;
      if (closed) return;
      // In a bundle in one file that is the page's own code, which must not run a second time.
      if (!address || address === import.meta.url) return report(event);
      made = URL.createObjectURL(new Blob([`import ${JSON.stringify(address)}`], { type: 'text/javascript' }));
      use(new Worker(made, { type: 'module' }), report);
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
      if (!answered) {
        const { type, source } = message as Partial<Extract<ToWorker, { type: 'open' }>>;
        if (type === 'open' && typeof source === 'string' && (ahead = askAhead(source))) {
          waits = true;
          message = { ...(message as object), asked: true };
        }
        sent.push(message);
      }
      worker?.postMessage(message);
    },
    terminate: () => {
      closed = true;
      ahead?.off();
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
    renew: () => {
      shell.terminate();
      prepare();
    },
  };
  try {
    use(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), (event) => void startElsewhere(event));
  } catch {
    void startElsewhere();
  }
  return shell;
}
