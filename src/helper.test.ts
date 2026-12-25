import { blobSource, counted, httpSource, Unreachable, type ByteSource } from './bytes.js';
import { readScene } from './design.js';
import { Helper, Lost, type FromHelper, type Task, type ToHelper } from './helper.js';
import { help, type Scope } from './helping.js';
import { readDesign } from './native.js';
import { parsePgf } from './pgf.js';
import { reduced } from './reduce.js';
import type { ImageNode, Scene } from './scene.js';
import type { WorkerLike } from './start.js';
import { aiFile, bytes, join, noise, pgf, picture, sample, square } from './testing/fixtures.js';

/** Enough of the PDF copy to make a file that is given a helper. */
const LARGE = 9_000_000;
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const blobOf = (file: Uint8Array) => blobSource(new Blob([file as Uint8Array<ArrayBuffer>]));

/** A worker that runs beside the test, with copies of all messages as between real workers. */
function fakeHelper(change = (message: FromHelper): FromHelper | undefined => message) {
  const log = { started: 0, ended: 0, parts: 0 };
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => void log.ended++,
    postMessage: (message: ToHelper, transfer?: unknown) => {
      if (message.type === 'help') void help(scope, structuredClone(message, { transfer: (transfer ?? []) as ArrayBuffer[] }));
      else scope.onmessage?.({ data: structuredClone(message, { transfer: (transfer ?? []) as ArrayBuffer[] }) } as MessageEvent<ToHelper>);
    },
  };
  const scope: Scope = {
    onmessage: null,
    postMessage: (message, transfer) => {
      const copy = change(structuredClone(message, { transfer }));
      if (!copy) return;
      log.parts += +(copy.type === 'part');
      setTimeout(() => worker.onmessage?.call(undefined as never, { data: copy } as MessageEvent));
    },
  };
  return { log, start: () => new Helper(() => (log.started++, worker)) };
}
async function received(source: ByteSource, room = Infinity, fake = fakeHelper()) {
  const file = await readDesign(source, room, undefined, fake.start);
  const { arriving } = file;
  while (arriving && !arriving.done) await arriving.more();
  return { file, arriving: arriving!, log: fake.log };
}

describe('a helper', () => {
  const document = pgf([{ name: 'Art', body: `1 0 0 0 k\n${square(10, 10, 20)}` }]);
  const long = join(document, noise(5_000_000));

  it.each(['zstd', 'deflate', 'none'] as const)('sends a document packed with %s, and tells what it read', async (packing) => {
    const file = aiFile(long, packing, 60, LARGE);
    let read = 0;
    const { arriving, log } = await received(counted(blobOf(file), (n) => (read += n)));
    expect(same(arriving.data, long)).toBe(true);
    expect(log).toMatchObject({ ended: 1 });
    expect(log.parts).toBeGreaterThan(2);
    expect(read).toBeGreaterThan(file.length - LARGE);
    expect(read).toBeLessThan((file.length - LARGE) * 1.2);
  });

  it('is only started for a large file that another worker can read', async () => {
    const start = vi.fn((): Helper | undefined => undefined);
    const { data } = await readDesign(blobOf(aiFile(document)), Infinity, undefined, start);
    expect(same(data, document)).toBe(true);
    expect(start).not.toHaveBeenCalled();
    // Where none can be started, this worker does the work.
    const file = await readDesign(blobOf(aiFile(document, 'zstd', 2, LARGE)), Infinity, undefined, start);
    expect(start).toHaveBeenCalledOnce();
    expect(same(file.data, document)).toBe(true);
  });

  it('gives the scene that one worker gives', async () => {
    const source = blobOf(aiFile(document, 'zstd', 3, LARGE));
    const { scene, native, finer } = await readScene(await readDesign(source, Infinity, undefined, fakeHelper().start));
    expect(scene).toEqual(parsePgf(document));
    expect([same(native!, document), finer]).toEqual([true, undefined]);
  });

  it.each([
    ['cannot start', () => undefined],
    ['fails', (message: FromHelper) => (message.type === 'end' ? { type: 'failed' as const } : message)],
  ])('is done without when it %s', async (_, change) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 500 });
    try {
      const fake = fakeHelper(change);
      const file = await readDesign(blobOf(aiFile(document, 'zstd', 3, LARGE)), Infinity, undefined, fake.start);
      const { scene } = await readScene(file);
      expect(scene).toEqual(parsePgf(document));
      expect(fake.log.ended).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves damaged pieces to the way that looks for them', async () => {
    const file = aiFile(long, 'zstd', 8, LARGE);
    const at = Buffer.from(file).indexOf('10 0 obj');
    file.fill(32, at + 8, at + 60);
    await expect(received(blobOf(file))).rejects.toBeInstanceOf(Lost);
  });

  it('tells when the file is out of reach', async () => {
    const file = aiFile(long, 'zstd', 60, LARGE);
    let gone = false;
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range')!)!;
      if (gone && Number(from) > 0 && Number(to) - Number(from) > 1_000_000) throw new TypeError();
      return new Response(file.slice(Number(from), Number(to) + 1) as Uint8Array<ArrayBuffer>, {
        status: 206,
        headers: { 'content-range': `bytes ${from}-${to}/${file.length}` },
      });
    });
    try {
      const { arriving } = await received(await httpSource('https://files.test/a.ai'));
      expect(same(arriving.data, long)).toBe(true);
      gone = true;
      const again = await readDesign(await httpSource('https://files.test/a.ai'), Infinity, undefined, fakeHelper().start);
      await expect(
        (async () => {
          while (!again.arriving!.done) await again.arriving!.more();
        })(),
      ).rejects.toBeInstanceOf(Unreachable);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a helper with very large pictures', () => {
  /** A picture a hundred of whose pixels go into a point. */
  const large = (width: number, height: number, samples: Uint8Array) => {
    const text = picture(0, 0, width, height, 4, { samples: [] }).replaceAll('[ 1 0 0 1', '[ 0.01 0 0 0.01');
    const at = text.indexOf('XI\n') + 3;
    return join(text.slice(0, at), samples, text.slice(at));
  };
  const [one, two] = [sample(3001 * 1000 * 4), sample(2200 * 1403 * 4).reverse()];
  const [head, tail] = Buffer.from(pgf([{ name: 'Art', body: '@body@' }]))
    .toString('latin1')
    .split('@body@') as [string, string];
  // More than the helper keeps of what it has handed on lies between the two.
  const gap = bytes(`${square(10, 10, 20)}\n`.repeat(1_000_000));
  const document = join(head, large(3001, 1000, one), '\n', gap, large(3001, 1000, one), '\n', large(2200, 1403, two), '\n', tail);
  const file = join(aiFile(document, 'zstd', 9, LARGE));
  const picturesIn = ({ layers }: Scene) => layers.flatMap((layer) => layer.nodes).filter((node): node is ImageNode => node.type === 'image');
  const whole = picturesIn(parsePgf(document));

  it('sends them small, each named before its samples come, and reads them finer when asked', async () => {
    const seen: [length: number, starts: number[]][] = [];
    let length = 0;
    const fake = fakeHelper((message) => {
      if (message.type === 'part') seen.push([(length += message.part.length), message.shrunk.map(([start]) => start)]);
      return message;
    });
    const { arriving } = await received(blobOf(file), 1 << 24, fake);
    expect(arriving.data.length).toBeLessThan(gap.length + 2_000_000);
    expect(arriving.shrunk.size).toBe(3);
    for (const start of arriving.shrunk.keys())
      expect(seen.findIndex(([, starts]) => starts.includes(start))).toBeLessThanOrEqual(seen.findIndex(([end]) => end > start));
    const pictures = picturesIn(parsePgf(arriving.data, arriving.shrunk));
    for (const [i, { shrunk, samples }] of pictures.entries()) expect(same(samples, reduced(whole[i]!, shrunk!.by).samples)).toBe(true);
    expect(pictures[1]!.shrunk!.at).toBe(pictures[0]!.shrunk!.at);

    // It goes, with all its memory, and another one starts for the first closer look.
    expect(fake.log).toMatchObject({ started: 1, ended: 1 });
    const found = new Map<number, Uint8Array>();
    const [a, b] = [pictures[0]!.shrunk!.at, pictures[2]!.shrunk!.at];
    await arriving.finer!(
      new Map([
        [a, 1],
        [b, 2],
      ]),
      (at, samples) => found.set(at, samples),
    );
    expect(same(found.get(a)!, one)).toBe(true);
    expect(same(found.get(b)!, reduced(whole[2]!, 2).samples)).toBe(true);
    await arriving.finer!(new Map([[b, 1]]), (at, samples) => found.set(at, samples));
    expect(same(found.get(b)!, two)).toBe(true);
    expect(fake.log).toMatchObject({ started: 2, ended: 1 });
  });
});

/** The messages of a helper given in full, to see that `Helper` puts them together. */
describe('Helper', () => {
  it('puts the parts together, and lets go of the document that was handed over', async () => {
    const worker: WorkerLike = { onmessage: null, onerror: null, terminate: () => {}, postMessage: () => {} };
    const helper = new Helper(() => worker);
    helper.begin(blobOf(bytes('x')), { shift: 0, spans: [{ start: 0, length: 1 }] } satisfies Task['plan'], 10);
    const tell = (data: FromHelper) => worker.onmessage!.call(undefined as never, { data } as MessageEvent);
    tell({ type: 'part', part: bytes('one '), read: 0, shrunk: [] });
    let woken = 0;
    const waiting = helper.more().then(() => woken++);
    tell({ type: 'part', part: new Uint8Array(0), read: 5, shrunk: [] });
    await Promise.resolve();
    expect(woken).toBe(0);
    tell({ type: 'part', part: bytes('two three four'), read: 0, shrunk: [] });
    await waiting;
    // More than there is room for at first.
    tell({ type: 'part', part: new Uint8Array(5_000_000).fill(7), read: 0, shrunk: [] });
    tell({ type: 'end' });
    await helper.more();
    expect(helper.done).toBe(true);
    const whole = helper.handOver();
    expect([Buffer.from(whole.subarray(0, 18)).toString(), whole.length, whole.at(18), whole.at(-1)]).toEqual(['one two three four', 5_000_018, 7, 7]);
    expect(helper.data.length).toBe(0);
  });
});
