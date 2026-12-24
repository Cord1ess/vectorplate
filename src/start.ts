/** Starts the worker wherever the package ends up: next to its file, or from a copy inside the package. */

/** What a session needs from a worker, so tests and sites can pass in their own. */
export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/**
 * Some bundlers leave the worker file behind, and browsers refuse to start one
 * from another site. Until the worker has answered, what was sent is kept, so
 * the spare copy can take over without the session noticing.
 */
export function startWorker(): WorkerLike {
  const sent: unknown[] = [];
  let worker: Worker | undefined;
  let answered = false;
  let closed = false;
  /** Where the spare copy is, until it has been loaded. */
  let address = '';

  const use = (next: Worker, failed: (event: ErrorEvent) => void) => {
    worker = next;
    next.onmessage = (event) => {
      answered = true;
      sent.length = 0;
      release();
      shell.onmessage?.call(next, event);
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
  };
  try {
    use(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), (event) => void useSpare(event));
  } catch {
    void useSpare();
  }
  return shell;
}
