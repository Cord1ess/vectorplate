import type { DesignInfo, FromWorker, Look } from './protocol.js';
import { DesignSession, type DesignSource } from './session.js';
import type { WorkerLike } from './start.js';

const look: Look = { hidden: [], plates: [true, true, true, true], outline: false, overprint: false };
const view = { x: 0, top: 0, scale: 1, width: 10, height: 10 };

function setup() {
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null } as unknown as WorkerLike & {
    postMessage: ReturnType<typeof vi.fn>;
  };
  const session = new DesignSession('/x.ai', () => worker);
  const reply = (data: FromWorker) => worker.onmessage?.call(worker as unknown as Worker, { data } as MessageEvent);
  const bitmap = () => ({ close: vi.fn(), width: 10, height: 10 }) as unknown as ImageBitmap;
  const frame = (target: 'overview' | 'detail', seq: number, done = true) => {
    const picture = bitmap();
    reply({ type: 'frame', target, seq, bitmap: picture, view, done, ms: 1 });
    return picture;
  };
  return { worker, session, reply, frame };
}

describe('DesignSession', () => {
  it('opens the file at once and reports how it goes', () => {
    const { worker, session, reply } = setup();
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'open', source: '/x.ai', fonts: [] }));
    const seen: string[] = [];
    session.subscribe(() => seen.push(session.snapshot().status));
    reply({ type: 'progress', stage: 'building' });
    reply({ type: 'opened', info: {} as DesignInfo });
    reply({ type: 'measured', coverage: { max: 280, heavy: 0 } });
    expect(seen).toEqual(['opening', 'ready', 'ready']);
    expect(session.snapshot()).toMatchObject({ status: 'ready', coverage: { max: 280 } });
    reply({ type: 'failed', message: 'No', code: 'damaged' });
    expect(session.snapshot()).toEqual({ status: 'failed', message: 'No', code: 'damaged' });
    // Its worker holds a design nobody can see any more.
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('tells a worker that never started from one that stopped while showing the design', () => {
    const stop = ({ worker }: ReturnType<typeof setup>) => worker.onerror?.call(worker as unknown as Worker, {} as ErrorEvent);
    const early = setup();
    stop(early);
    expect(early.session.snapshot()).toEqual({ status: 'failed', message: 'The viewer could not start in this browser', code: 'no-worker' });
    const late = setup();
    late.reply({ type: 'opened', info: {} as DesignInfo });
    stop(late);
    expect(late.session.snapshot()).toEqual({ status: 'failed', message: 'The viewer stopped while showing this file', code: 'stopped' });
  });

  it('takes any blob and any form of address, and says so at once when it is given something else', () => {
    const start = vi.fn(() => ({ postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null }));
    const sent = (source: DesignSource) => {
      new DesignSession(source, start);
      return start.mock.results.at(-1)!.value.postMessage.mock.calls[0]![0].source;
    };
    const blob = new Blob(['%!PS']);
    expect(sent(blob)).toBe(blob);
    expect(sent(new URL('https://example.com/a b.ai'))).toBe('https://example.com/a%20b.ai');
    start.mockClear();
    for (const wrong of [undefined, null, {}, 5]) expect(() => new DesignSession(wrong as unknown as Blob, start)).toThrow(TypeError);
    expect(start).not.toHaveBeenCalled();
  });

  it('hands on what the page wants, and how far opening has come', () => {
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null } as unknown as WorkerLike;
    const fonts = [{ name: 'A', source: 'https://files.test/a.ttf' }];
    const session = new DesignSession('https://files.test/a.ai', () => worker, { fonts, memory: 2048, profile: 'https://files.test/press.icc' });
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'open',
      version: expect.any(String) as string,
      parts: {
        eps: expect.stringContaining('eps') as string,
        loops: expect.stringContaining('loops') as string,
        linked: expect.stringContaining('linked') as string,
        foreign: expect.stringContaining('foreign') as string,
        jpeg: expect.stringContaining('jpeg') as string,
      },
      source: 'https://files.test/a.ai',
      fonts,
      memory: 2048,
      profile: 'https://files.test/press.icc',
    });
    const progress = { stage: 'reading', bytesRead: 100, size: 1000, needed: 400 } as const;
    worker.onmessage?.call(worker as unknown as Worker, { data: { type: 'progress', ...progress } } as MessageEvent);
    expect(session.snapshot()).toEqual({ status: 'opening', ...progress });
  });

  it('listens to nothing after it is closed', () => {
    const { worker, session } = setup();
    session.close();
    expect([worker.onmessage, worker.onerror]).toEqual([null, null]);
  });

  it('hands its worker on when it is done with a small design, has a fresh one wait after a large one, also after one that was still opening', () => {
    const closed = (size: number, busy = false, closing = 1) => {
      const { worker, session, reply } = setup();
      const rest = (worker.rest = vi.fn());
      const renew = (worker.renew = vi.fn());
      if (size) reply({ type: 'opened', info: { size } as DesignInfo });
      if (busy) session.draw('detail', view, look);
      for (let i = 0; i < closing; i++) session.close();
      const sent = worker.postMessage.mock.calls.length;
      session.draw('detail', view, look);
      session.ink(0, 0, () => {});
      // It may be showing another design by now.
      expect(worker.postMessage).toHaveBeenCalledTimes(sent);
      return [rest, vi.mocked(worker.terminate), renew].map((called) => called.mock.calls.length);
    };
    expect(closed(5000)).toEqual([1, 0, 0]);
    expect(closed(5000, false, 2)).toEqual([1, 0, 0]);
    expect(closed(5000, true)).toEqual([0, 0, 1]);
    expect(closed(0)).toEqual([0, 0, 1]);
    expect(closed(200e6)).toEqual([0, 0, 1]);
  });

  it('drops pictures that are already out of date', () => {
    const { session, frame } = setup();
    const shown = vi.fn();
    session.onFrame('detail', shown);
    session.draw('detail', view, look);
    session.draw('detail', view, look);
    expect(session.drawing).toBe(true);
    const old = frame('detail', 1);
    expect(shown).not.toHaveBeenCalled();
    expect(old.close).toHaveBeenCalled();
    frame('detail', 2);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(session.drawing).toBe(false);
  });

  it('keeps the latest whole picture and lets go of the one before', () => {
    const { session, frame } = setup();
    session.draw('overview', view, look);
    const partial = frame('overview', 1, false);
    expect(session.drawing).toBe(true);
    const whole = frame('overview', 1);
    expect(partial.close).toHaveBeenCalled();
    expect(session.overview?.bitmap).toBe(whole);
    session.close();
    expect(whole.close).toHaveBeenCalled();
  });

  it('asks about one point at a time and answers only the last', () => {
    const { worker, session, reply } = setup();
    const answer = vi.fn();
    const asked = () => worker.postMessage.mock.calls.filter(([m]) => m.type === 'ink').map(([m]) => m.x);
    [1, 2, 3].forEach((x) => session.ink(x, 0, answer));
    expect(asked()).toEqual([1]);
    reply({ type: 'ink', ink: [0, 0, 0, 0] });
    expect(asked()).toEqual([1, 3]);
    reply({ type: 'ink', ink: [1, 0, 0, 0] });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith([1, 0, 0, 0]);
  });
});
