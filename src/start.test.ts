import { startWorker } from './start.js';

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
