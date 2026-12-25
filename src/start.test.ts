import { replyFrom } from './firstpart.js';
import { prepare, startWorker, type WorkerLike } from './start.js';

// Loading the worker as a module tells the page where it is.
vi.mock('./worker.js', () => ({}));
vi.mock('./eps.js', () => ({ address: 'https://far.example/eps.js' }));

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
  vi.stubGlobal('vectorplateWorker', 'https://far.example/worker.js');
});
afterEach(() => vi.unstubAllGlobals());

describe('startWorker', () => {
  it('hands everything to a worker that imports the file from where it is, when it is missing beside the page', async () => {
    const worker = startWorker();
    worker.postMessage('open');
    FakeWorker.made[0]!.onerror?.({});
    await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(2));
    expect(await (await fetch(FakeWorker.made[1]!.address)).text()).toBe('import "https://far.example/worker.js"');
    expect(FakeWorker.made[1]!.postMessage).toHaveBeenCalledWith('open');
    const heard = vi.fn();
    worker.onmessage = heard;
    FakeWorker.made[1]!.onmessage?.({ data: 1 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('lets go of the address of the made worker once it runs, or when it is closed before that', async () => {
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

  it('reports a bundle in one file, where no worker can be found', async () => {
    vi.stubGlobal('vectorplateWorker', undefined);
    const worker = startWorker();
    const failed = vi.fn();
    worker.onerror = failed;
    FakeWorker.made[0]!.onerror?.({ type: 'error' });
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(FakeWorker.made).toHaveLength(1);
  });

  it('finds a part of the engine that the worker asks for, and says nothing of it to the session', async () => {
    const worker = startWorker();
    const heard = vi.fn();
    worker.onmessage = heard;
    FakeWorker.made[0]!.onmessage?.({ data: { type: 'part', part: 'eps' } });
    await vi.waitFor(() => expect(FakeWorker.made[0]!.postMessage).toHaveBeenCalledWith({ type: 'part', part: 'eps', address: 'https://far.example/eps.js' }));
    expect(heard).not.toHaveBeenCalled();
  });

  describe('with a design on the web', () => {
    const open = { type: 'open', source: 'https://files.test/a.ai' };
    const ask = vi.fn();
    beforeEach(() => {
      ask.mockReset().mockResolvedValue(new Response('file', { status: 206, headers: { 'content-range': 'bytes 0-3/4' } }));
      vi.stubGlobal('fetch', ask);
    });
    const answer = () => FakeWorker.made[0]!.onmessage?.({ data: { type: 'progress' } });
    const last = () => FakeWorker.made[0]!.postMessage.mock.lastCall!;

    it('asks for the file while the worker starts, and hands the reply on once it has', async () => {
      startWorker().postMessage(open);
      expect(ask.mock.calls[0]).toMatchObject([open.source, { headers: { Range: 'bytes=0-2097151' } }]);
      expect(last()[0]).toEqual({ ...open, asked: true });
      answer();
      await vi.waitFor(() => expect(last()[0].type).toBe('reply'));
      const [reply, moved] = last();
      expect(moved).toEqual([reply.body]);
      const response = replyFrom(reply)!;
      expect(response.headers.get('content-range')).toBe('bytes 0-3/4');
      expect(await response.text()).toBe('file');
    });

    it('leaves the asking to the worker after a reply that is no file', async () => {
      ask.mockResolvedValue(new Response('busy', { status: 503 }));
      startWorker().postMessage(open);
      answer();
      await vi.waitFor(() => expect(last()[0]).toEqual({ type: 'reply' }));
      expect(replyFrom(last()[0])).toBeUndefined();
    });

    it('calls it off when the design is closed before that', () => {
      const worker = startWorker();
      worker.postMessage(open);
      worker.terminate();
      expect(ask.mock.calls[0]![1].signal.aborted).toBe(true);
    });

    it('asks nothing for a file that was picked, or when the worker is there already', () => {
      const worker = startWorker();
      worker.postMessage({ type: 'open', source: new Blob() });
      answer();
      worker.postMessage(open);
      expect(ask).not.toHaveBeenCalled();
    });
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

  it('makes way for a fresh one after a large design', () => {
    startWorker().renew!();
    expect(first().terminate).toHaveBeenCalledTimes(1);
    expect(FakeWorker.made).toHaveLength(2);
    startWorker().terminate();
    expect(FakeWorker.made).toHaveLength(2);
    expect(FakeWorker.made[1]!.terminate).toHaveBeenCalledTimes(1);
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
