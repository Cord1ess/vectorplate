import { fromLatin, httpSource, indexOfBytes, inflate, markIn, memorySource, ReadAhead, toLatin, Unreachable, type ByteSource } from './bytes.js';
import { deflateSync } from 'node:zlib';
import { noise, sample } from './testing/fixtures.js';

const file = sample(100_000);
/** Larger than what is asked for first. */
const FIRST = 2 << 20;
const big = sample(FIRST + 400_000);

interface Server {
  /** Answers requests for a part with the part. */
  parts?: boolean;
  /** Says how large the whole file is in each part's headers: a page on another site cannot read that. */
  total?: boolean;
  /** Answers a bodiless request with the file's length. */
  head?: boolean;
  /** After this many requests, parts are no longer served. */
  partsUntil?: number;
  /** Every part comes back this many bytes short. */
  short?: number;
  status?: number;
}

/** Stands in for `fetch` and notes what was asked for. */
function serve(data: Uint8Array, { parts = true, total = true, head = true, partsUntil = Infinity, short = 0, status }: Server = {}) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
    const range = new Headers(init.headers).get('range');
    asked.push(init.method ?? range ?? 'all');
    if (status) return new Response(null, { status });
    if (init.method === 'HEAD') return new Response(null, { status: head ? 200 : 405, headers: head ? { 'content-length': String(data.length) } : {} });
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    if (!m || !parts || asked.length > partsUntil) return new Response(data.slice());
    const from = Number(m[1]);
    if (from >= data.length) return new Response(null, { status: 416 });
    const to = Math.min(Number(m[2]) + 1, data.length);
    return new Response(data.slice(from, to - short), { status: 206, headers: total ? { 'content-range': `bytes ${from}-${to - 1}/${data.length}` } : {} });
  });
  return asked;
}

const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe('httpSource', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a file in parts, and its start only once', async () => {
    const asked = serve(big);
    const source = await httpSource('https://files.test/a.ai');
    expect(source.size).toBe(big.length);
    expect(same(await source.read(0, 1024), big.subarray(0, 1024))).toBe(true);
    expect(same(await source.read(2_200_000, 2_240_000), big.subarray(2_200_000, 2_240_000))).toBe(true);
    expect(same(await source.read(2_490_000, 3_800_000), big.subarray(2_490_000))).toBe(true);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, 'bytes=2200000-2239999', `bytes=2490000-${big.length - 1}`]);
  });

  it('reads a small file that comes quickly from one reply', async () => {
    const asked = serve(file);
    const source = await httpSource('https://files.test/a.ai');
    expect(source.size).toBe(file.length);
    expect(same(await source.read(90_000, 800_000), file.subarray(90_000))).toBe(true);
    expect(same(await source.read(file.length - 2048, file.length), file.subarray(-2048))).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('goes on from a reply that the page asked for, and asks by itself when there is none', async () => {
    for (const early of [new Response(file.slice(), { status: 206, headers: { 'content-range': `bytes 0-${file.length - 1}/${file.length}` } }), undefined]) {
      const asked = serve(file);
      const source = await httpSource('https://files.test/a.ai', Promise.resolve(early));
      expect(same(await source.read(0, file.length), file)).toBe(true);
      expect(asked).toHaveLength(early ? 0 : 1);
    }
  });

  it('reads on in a large file while its first reply still comes in, and hands on what has come', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      asked.push(new Headers(init.headers).get('range')!);
      const [from, to] = [...asked.at(-1)!.matchAll(/\d+/g)].map(Number) as [number, number];
      const body = asked.length > 1 ? big.slice(from, to + 1) : new ReadableStream({ start: (made) => (stream = made).enqueue(big.slice(0, 50_000)), cancel });
      return new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${big.length}` } });
    });
    const source = await httpSource('https://files.test/a.ai');
    expect(same(await source.read(big.length - 9, big.length), big.subarray(-9))).toBe(true);
    const later = source.read(40_000, 90_000);
    stream.enqueue(big.slice(50_000, 120_000));
    expect(same(await later, big.subarray(40_000, 90_000))).toBe(true);
    expect(same(source.handOn!(), big.subarray(0, 120_000))).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    const filled = new Uint8Array(100_000);
    const steps: number[] = [];
    await source.fill!(110_000, filled, (length) => steps.push(length));
    expect([same(filled, big.subarray(110_000, 210_000)), steps[0], steps.at(-1)]).toEqual([true, 10_000, 100_000]);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, `bytes=${big.length - 9}-${big.length - 1}`, 'bytes=120000-209999']);
  });

  it('reads a large PostScript file from its first reply and one more', async () => {
    for (const magic of ['%!PS-Adobe', '\xc5\xd0\xd3\xc6']) {
      const eps = Uint8Array.from(big);
      eps.set(Uint8Array.from(magic, (c) => c.charCodeAt(0)));
      const asked = serve(eps);
      const source = await httpSource('https://files.test/a.eps');
      expect(same(await source.read(0, eps.length), eps)).toBe(true);
      expect(asked).toHaveLength(2);
    }
  });

  describe('with a small file', () => {
    const file = sample(400_000);
    const TAIL = 18 << 10;
    /** Sends the start of the file up to `upto` and then nothing until `more` is called. The end is sent at once, if at all. */
    function slowly(upto: number, tail = true) {
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const asked: string[] = [];
      const cancel = vi.fn();
      const reply = (from: number, body: BodyInit) =>
        new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` } });
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        asked.push(new Headers(init.headers).get('range')!);
        if (asked.length === 1) return reply(0, new ReadableStream({ start: (made) => (stream = made).enqueue(file.slice(0, upto)), cancel }));
        const from = Number(/\d+/.exec(asked.at(-1)!)![0]);
        const last = Number(/-(\d+)/.exec(asked.at(-1)!)![1]);
        if (asked.length === 2 && !tail) throw new TypeError('Failed to fetch');
        return reply(from, file.slice(from, last + 1));
      });
      return {
        asked,
        cancel,
        more: (to: number) => stream.enqueue(file.slice(upto, to)),
        end: () => stream.close(),
        fail: () => stream.error(new Error('gone')),
      };
    }

    it('uses it while it comes in, and its end before that', async () => {
      const server = slowly(100_000);
      const source = await httpSource('https://files.test/a.ai');
      expect(same(await source.read(50_000, 100_000), file.subarray(50_000, 100_000))).toBe(true);
      expect(same(await source.read(file.length - 2048, file.length), file.subarray(-2048))).toBe(true);
      const later = source.read(90_000, 150_000);
      server.more(200_000);
      expect(same(await later, file.subarray(90_000, 150_000))).toBe(true);
      expect(server.asked).toEqual([`bytes=0-${(2 << 20) - 1}`, `bytes=${file.length - TAIL}-${file.length - 1}`]);
    });

    it.each([393_216 + 2047, 393_216 + 2048, 400_000])('finds the index before the file is all there, whatever its size (%i)', async (size) => {
      const [whole, pending] = [file, new ReadableStream({})];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        const [, from, last] = /(\d+)-(\d+)/.exec(new Headers(init.headers).get('range')!)!.map(Number) as [number, number, number];
        return new Response(from ? whole.slice(from, last + 1) : pending, { status: 206, headers: { 'content-range': `bytes ${from}-${size - 1}/${size}` } });
      });
      const ahead = new ReadAhead(await httpSource('https://files.test/a.ai'));
      expect(same(await ahead.read(size - 2048, size), whole.subarray(size - 2048, size))).toBe(true);
    });

    it('fills a part as it comes', async () => {
      const server = slowly(100_000);
      const source = await httpSource('https://files.test/a.ai');
      const [part, came] = [new Uint8Array(100_000), vi.fn()];
      const full = source.fill!(60_000, part, came);
      await vi.waitFor(() => expect(came).toHaveBeenCalledWith(40_000));
      server.more(300_000);
      await full;
      expect(same(part, file.subarray(60_000, 160_000))).toBe(true);
    });

    it('calls off the rest, and asks for it when it is needed after all', async () => {
      const server = slowly(100_000);
      const source = await httpSource('https://files.test/a.ai');
      source.rest!();
      expect(server.cancel).toHaveBeenCalled();
      expect(same(await source.read(90_000, 150_000), file.subarray(90_000, 150_000))).toBe(true);
      expect(server.asked[1]).toBe('bytes=100000-149999');
    });

    it('goes on where a reply broke off, and without the end when that does not come', async () => {
      const server = slowly(100_000, false);
      const source = await httpSource('https://files.test/a.ai');
      const last = source.read(file.length - 100, file.length);
      server.fail();
      expect(same(await last, file.subarray(-100))).toBe(true);
    });
  });

  it('asks for the size when the reply does not show it', async () => {
    const asked = serve(big, { total: false });
    const source = await httpSource('https://other.test/a.ai');
    expect(source.size).toBe(big.length);
    expect(same(await source.read(2_280_000, 2_280_010), big.subarray(2_280_000, 2_280_010))).toBe(true);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, 'HEAD', 'bytes=2280000-2280009']);
  });

  it('knows the size of a file that fits in the first part', async () => {
    const small = sample(900);
    const asked = serve(small, { total: false });
    const source = await httpSource('https://other.test/small.eps');
    expect(source.size).toBe(900);
    expect(same(await source.read(0, 900), small)).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('takes the whole file when nothing says how large it is', async () => {
    const asked = serve(big, { total: false, head: false });
    const source = await httpSource('https://other.test/a.ai');
    expect(source.size).toBe(big.length);
    expect(same(await source.read(0, big.length), big)).toBe(true);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, 'HEAD', 'all']);
  });

  it('takes the whole file from a server that does not send parts', async () => {
    const asked = serve(big, { parts: false });
    const source = await httpSource('https://plain.test/a.ai');
    expect(source.size).toBe(big.length);
    expect(same(await source.read(2_320_000, 2_320_100), big.subarray(2_320_000, 2_320_100))).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('keeps the whole file when a later reply turns out to be all of it', async () => {
    const asked = serve(big, { partsUntil: 1 });
    const source = await httpSource('https://cache.test/a.ai');
    expect(same(await source.read(2_160_000, 2_160_100), big.subarray(2_160_000, 2_160_100))).toBe(true);
    expect(same(await source.read(2_360_000, 2_360_100), big.subarray(2_360_000, 2_360_100))).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it('opens an empty file', async () => {
    serve(new Uint8Array(0));
    expect((await httpSource('https://files.test/empty.ai')).size).toBe(0);
  });

  it('says so when the file cannot be reached', async () => {
    serve(big, { status: 404 });
    await expect(httpSource('https://files.test/gone.ai')).rejects.toBeInstanceOf(Unreachable);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(httpSource('https://offline.test/a.ai')).rejects.toBeInstanceOf(Unreachable);
  });

  /** Answers each request for a part by `answer`, and the first one as a server should. */
  function answering(
    answer: (from: number, to: number, nth: number, signal?: AbortSignal | null) => Response | Promise<Response>,
    stamp: Record<string, string> = {},
  ) {
    let nth = 0;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
      const [, from, last] = /(\d+)-(\d+)/.exec(new Headers(init.headers).get('range') ?? '0-0')!;
      const to = Math.min(Number(last) + 1, big.length);
      return nth++ ? answer(Number(from), to, nth - 1, init.signal) : part(Number(from), to, stamp);
    });
  }
  const part = (from: number, to: number, headers: Record<string, string> = {}) =>
    new Response(big.slice(from, to), { status: 206, headers: { 'content-range': `bytes ${from}-${to - 1}/${big.length}`, ...headers } });

  it('asks for nothing that came with the first reply', async () => {
    const asked = serve(big);
    const ahead = new ReadAhead(await httpSource('https://files.test/a.ai'));
    expect(same(await ahead.read(100, 300), big.subarray(100, 300))).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('goes on once from where a request broke off', async () => {
    const asked: number[] = [];
    answering((from, to, nth) => {
      asked.push(from);
      if (nth !== 1) return part(from, to);
      let sent = false;
      const pull = (stream: ReadableStreamDefaultController) => {
        if (sent) return stream.error(new TypeError());
        sent = true;
        stream.enqueue(big.slice(from, from + 1000));
      };
      return new Response(new ReadableStream({ pull }), { status: 206 });
    });
    const source = await httpSource('https://files.test/a.ai');
    expect(same(await source.read(2_200_000, 2_240_000), big.subarray(2_200_000, 2_240_000))).toBe(true);
    expect(asked).toEqual([2_200_000, 2_201_000]);
  });

  it('tries a busy server once more, and gives up after that', async () => {
    let failures = 1;
    answering((from, to) => (failures-- > 0 ? new Response(null, { status: 503 }) : part(from, to)));
    const source = await httpSource('https://files.test/a.ai');
    expect(same(await source.read(2_200_000, 2_240_000), big.subarray(2_200_000, 2_240_000))).toBe(true);
    failures = 2;
    await expect(source.read(2_300_000, 2_340_000)).rejects.toBeInstanceOf(Unreachable);
    expect(failures).toBe(0);
  });

  it('loads the whole file once for all when the server stops sending parts', async () => {
    let [wholes, aborted] = [0, 0];
    answering((_from, _to, nth, signal) => {
      if (nth === 2) return (wholes++, new Response(big.slice()));
      return new Promise((_, fail) =>
        signal!.addEventListener('abort', () => {
          aborted++;
          fail(new DOMException('', 'AbortError'));
        }),
      );
    });
    const source = await httpSource('https://cache.test/a.ai');
    const starts = [2_200_000, 2_250_000, 2_300_000, 2_350_000];
    const parts = await Promise.all(starts.map((from) => source.read(from, from + 40_000)));
    expect(parts.every((bytes, i) => same(bytes, big.subarray(starts[i]!, starts[i]! + 40_000)))).toBe(true);
    expect([wholes, aborted]).toEqual([1, 3]);
  });

  it('notices a file that was changed in between', async () => {
    const read = async (answer: Parameters<typeof answering>[0], stamp = {}) => {
      answering(answer, stamp);
      return (await httpSource('https://files.test/a.ai')).read(2_200_000, 2_240_000);
    };
    const now = { etag: '"1"', 'last-modified': 'Thu, 25 Dec 2025 10:00:00 GMT' };
    const changed = 'changed while it was being read';
    await expect(
      read((from, to) => new Response(big.slice(from, to), { status: 206, headers: { 'content-range': `bytes ${from}-${to - 1}/99` } })),
    ).rejects.toThrow(changed);
    await expect(read((from, to) => part(from, to, { etag: '"2"' }), now)).rejects.toThrow(changed);
    await expect(read(() => new Response(big.slice(5)))).rejects.toThrow(changed);
    await expect(read(() => new Response(null, { status: 416 }))).rejects.toThrow(changed);
    // The computers behind one address may name the same version differently.
    expect((await read((from, to) => part(from, to, { ...now, etag: '"2"' }), now)).length).toBe(40_000);
  });

  it('refuses a part that is not the one asked for', async () => {
    serve(big, { short: 5 });
    const source = await httpSource('https://files.test/a.ai');
    await expect(source.read(2_200_000, 2_240_000)).rejects.toBeInstanceOf(Unreachable);
  });
});

describe('ReadAhead', () => {
  const counted = () => {
    const reads: [number, number][] = [];
    const inner = memorySource(file);
    const source: ByteSource = {
      size: inner.size,
      read: (start, end) => {
        reads.push([start, end]);
        return inner.read(start, end);
      },
    };
    return { reads, ahead: new ReadAhead(source, 4096) };
  };

  it('reads small look-ups as blocks that neighbours share', async () => {
    const { reads, ahead } = counted();
    const [a, b, c] = await Promise.all([ahead.read(100, 200), ahead.read(3000, 4000), ahead.read(4000, 5000)]);
    expect(same(a!, file.subarray(100, 200)) && same(b!, file.subarray(3000, 4000)) && same(c!, file.subarray(4000, 5000))).toBe(true);
    expect(same(await ahead.read(4100, 8000), file.subarray(4100, 8000))).toBe(true);
    expect(reads).toEqual([
      [0, 4096],
      [4096, 12_288],
    ]);
  });

  it('reads further ahead the longer reads go on from one another', async () => {
    const { reads, ahead } = counted();
    for (let at = 0; at < 60_000; at += 500) expect(same(await ahead.read(at, at + 100), file.subarray(at, at + 100))).toBe(true);
    expect(reads).toEqual([
      [0, 4096],
      [4096, 12_288],
      [12_288, 28_672],
      [28_672, 61_440],
    ]);
  });

  it('hands large reads straight on, and serves them from what was kept', async () => {
    const { reads, ahead } = counted();
    expect(same(await ahead.read(10_000, 60_000), file.subarray(10_000, 60_000))).toBe(true);
    await ahead.keep(20_000, 90_000);
    expect(same(await ahead.read(30_000, 85_000), file.subarray(30_000, 85_000))).toBe(true);
    expect(same(await ahead.read(89_990, 90_000), file.subarray(89_990, 90_000))).toBe(true);
    expect(reads).toEqual([
      [10_000, 60_000],
      [20_000, 90_000],
    ]);
  });

  it('gives what has come of a range that is still on its way', async () => {
    let come!: (length: number) => void;
    let end!: () => void;
    const fill: ByteSource['fill'] = (start, to, tell) => {
      to.set(file.subarray(start, start + to.length));
      come = tell;
      return new Promise((done) => (end = done));
    };
    const ahead = new ReadAhead({ ...memorySource(file), fill });
    let whole = false;
    const all = ahead.keep(1000, 9000).then(() => (whole = true));
    const [near, far] = [ahead.read(1500, 2000), ahead.read(2000, 3000)];
    let there = false;
    void far.then(() => (there = true));
    come(1000);
    expect(same(await near, file.subarray(1500, 2000))).toBe(true);
    expect(there).toBe(false);
    come(2500);
    expect(same(await far, file.subarray(2000, 3000))).toBe(true);
    expect(same(await ahead.read(1200, 1300), file.subarray(1200, 1300))).toBe(true);
    expect(whole).toBe(false);
    come(8000);
    end();
    await all;
  });

  it('asks again for a range that failed', async () => {
    let failing = true;
    const inner = memorySource(file);
    const ahead = new ReadAhead({ size: file.length, read: (start, end) => (failing ? Promise.reject(new Unreachable()) : inner.read(start, end)) }, 4096);
    await expect(ahead.read(100, 200)).rejects.toBeInstanceOf(Unreachable);
    failing = false;
    expect(same(await ahead.read(100, 200), file.subarray(100, 200))).toBe(true);
  });

  it('stays inside the file', async () => {
    const { reads, ahead } = counted();
    expect(same(await ahead.read(99_990, 200_000), file.subarray(99_990))).toBe(true);
    expect((await ahead.read(-50, 0)).length).toBe(0);
    expect(reads).toEqual([[98_304, 100_000]]);
  });
});

describe('fromLatin', () => {
  it('gives back every byte of a text made by toLatin', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromLatin(toLatin(all))).toEqual(all);
  });
});

describe('inflate', () => {
  it('stops soon after as many bytes as were asked for', async () => {
    const packed = new Uint8Array(deflateSync(Buffer.alloc(20_000_000)));
    expect((await inflate(packed)).length).toBe(20_000_000);
    const part = await inflate(packed, 1000);
    expect(part.length).toBeGreaterThanOrEqual(1000);
    expect(part.length).toBeLessThan(2_000_000);
  });
});

describe('indexOfBytes', () => {
  it('finds the same in a long file, wherever it lies', () => {
    const long = Uint8Array.from(noise(700_000), (v) => 65 + (v % 3));
    const text = '%AI9_DataStream';
    const whole = Buffer.from(long);
    for (const at of [0, 2040, 2048, 18_425, 18_432, 84_000, 345_000, 608_250, 700_000 - text.length]) {
      const marked = Uint8Array.from(long);
      marked.set(Buffer.from(text), at);
      expect(indexOfBytes(marked, text)).toBe(at);
      expect(indexOfBytes(marked, text, at + 1)).toBe(-1);
      expect(indexOfBytes(marked, text, 0, at + text.length - 1)).toBe(-1);
      expect(markIn(marked, text)).toBe(at);
    }
    for (const word of ['ABCABCABCA', 'AAAAAAAAAAAA', 'CBACBACBACBACBACBACBACBA']) expect(indexOfBytes(long, word)).toBe(whole.indexOf(word));
  });
});

describe('markIn', () => {
  const bytes = new TextEncoder().encode('%AI5_A %AI9_B x %AI5_A y %A %AI5_AB %AI');

  it('finds what indexOfBytes finds, in any order and between any two places', () => {
    const wanted = ['%AI5_AB', '%AI5_A', '%AI9_B', '%AI7', '%AI'];
    for (let from = 0; from < bytes.length; from += 3)
      for (let to = 0; to <= bytes.length; to += 2)
        for (const text of wanted) expect(markIn(bytes, text, from, to), `${text} ${from} ${to}`).toBe(indexOfBytes(bytes, text, from, to));
  });

  it('is not misled by having looked at less before', () => {
    const fresh = bytes.slice();
    for (let to = 0; to <= fresh.length; to++) expect(markIn(fresh, '%AI5_AB', 0, to)).toBe(indexOfBytes(fresh, '%AI5_AB', 0, to));
  });
});
