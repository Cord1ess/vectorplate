import { prepare, startWorker, type WorkerLike } from './start.js';

vi.mock('./spare.js', () => ({ workerCode: 'spare' }));

class FakeWorker {
  static made: FakeWorker[] = [];
  static refuse = false;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor(readonly address: string | URL) {
    if (FakeWorker.refuse && !String(address).startsWith('blob:')) throw new Error('Another site');
    FakeWorker.made.push(this);
  }
}

beforeEach(() => {
  FakeWorker.made = [];
  FakeWorker.refuse = false;
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('startWorker', () => {
  it('hands everything to the spare copy when the file is missing', async () => {
    const worker = startWorker();
    worker.postMessage('open');
    FakeWorker.made[0]!.onerror?.({});
    await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(2));
    expect(String(FakeWorker.made[1]!.address)).toMatch(/^blob:/);
    expect(FakeWorker.made[1]!.postMessage).toHaveBeenCalledWith('open');
    const heard = vi.fn();
    worker.onmessage = heard;
    FakeWorker.made[1]!.onmessage?.({ data: 1 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('lets go of the spare copy once it runs, or when it is closed before that', async () => {
    const freed = vi.spyOn(URL, 'revokeObjectURL');
    for (const ending of ['answers', 'closed']) {
      FakeWorker.made = [];
      freed.mockClear();
      const worker = startWorker();
      FakeWorker.made[0]!.onerror?.({});
      await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(2));
      expect(freed).not.toHaveBeenCalled();
      if (ending === 'closed') worker.terminate();
      else FakeWorker.made[1]!.onmessage?.({ data: 1 });
      expect(freed).toHaveBeenCalledWith(FakeWorker.made[1]!.address);
    }
    freed.mockRestore();
  });

  it('reports that there are no workers, as on a server, and does not throw', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('ErrorEvent', undefined);
    const failed = vi.fn();
    startWorker().onerror = failed;
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  });

  it('does the same when the browser refuses another site', async () => {
    FakeWorker.refuse = true;
    startWorker().postMessage('open');
    await vi.waitFor(() => expect(FakeWorker.made[0]?.postMessage).toHaveBeenCalledWith('open'));
  });

  it('reports a failure after the worker has answered', () => {
    const worker = startWorker();
    const failed = vi.fn();
    worker.onerror = failed;
    FakeWorker.made[0]!.onmessage?.({ data: 1 });
    FakeWorker.made[0]!.onerror?.({});
    expect(failed).toHaveBeenCalledTimes(1);
    expect(FakeWorker.made).toHaveLength(1);
  });
});

describe('a worker that is kept', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    // The one that waits is ended.
    vi.runAllTimers();
    vi.useRealTimers();
  });
  const first = () => FakeWorker.made[0]!;
  const listening = (worker: WorkerLike) => (worker.onmessage = vi.fn());

  it('shows the next design, and nothing of the one before', () => {
    const before = startWorker();
    const heard = listening(before);
    first().onmessage?.({ data: { type: 'opened' } });
    before.rest!();
    expect(first().postMessage).toHaveBeenLastCalledWith({ type: 'close' });
    const next = startWorker();
    expect(FakeWorker.made).toHaveLength(1);
    const now = listening(next);
    next.postMessage('open');
    for (const type of ['measured', 'closed', 'progress']) first().onmessage?.({ data: { type } });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(now.mock.calls).toEqual([[{ data: { type: 'progress' } }]]);
  });

  it('is one at most, and not kept for long', () => {
    const workers = [startWorker(), startWorker()];
    workers.forEach((worker) => worker.rest!());
    expect(FakeWorker.made.map((worker) => worker.terminate.mock.calls.length)).toEqual([0, 1]);
    vi.runAllTimers();
    expect(first().terminate).toHaveBeenCalledTimes(1);
    startWorker().terminate();
    expect(FakeWorker.made).toHaveLength(3);
  });

  it('is not handed on once it has failed', () => {
    const worker = startWorker();
    first().onmessage?.({ data: { type: 'opened' } });
    worker.rest!();
    first().onerror?.({});
    expect(first().terminate).toHaveBeenCalled();
    startWorker().terminate();
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('can be started before there is a design', () => {
    prepare();
    prepare();
    expect(FakeWorker.made).toHaveLength(1);
    const worker = startWorker();
    const heard = listening(worker);
    worker.postMessage('open');
    expect(FakeWorker.made).toHaveLength(1);
    for (const type of ['closed', 'opened']) first().onmessage?.({ data: { type } });
    expect(heard).toHaveBeenCalledTimes(1);
    worker.terminate();
    vi.stubGlobal('Worker', undefined);
    expect(prepare).not.toThrow();
  });
});
