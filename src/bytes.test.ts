import { fromLatin, httpSource, inflate, memorySource, ReadAhead, toLatin, Unreachable, type ByteSource } from './bytes.js';
import { deflateSync } from 'node:zlib';
import { sample } from './testing/fixtures.js';

const file = sample(100_000);
/** Larger than what is asked for first. */
const big = sample(400_000);
const FIRST = 98_304;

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
    expect(same(await source.read(200_000, 240_000), big.subarray(200_000, 240_000))).toBe(true);
    expect(same(await source.read(396_000, 800_000), big.subarray(396_000))).toBe(true);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, 'bytes=200000-239999', 'bytes=396000-399999']);
  });

  it('asks for the size when the reply does not show it', async () => {
    const asked = serve(big, { total: false });
    const source = await httpSource('https://other.test/a.ai');
    expect(source.size).toBe(big.length);
    expect(same(await source.read(280_000, 280_010), big.subarray(280_000, 280_010))).toBe(true);
    expect(asked).toEqual([`bytes=0-${FIRST - 1}`, 'HEAD', 'bytes=280000-280009']);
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
    expect(same(await source.read(320_000, 320_100), big.subarray(320_000, 320_100))).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('keeps the whole file when a later reply turns out to be all of it', async () => {
    const asked = serve(big, { partsUntil: 1 });
    const source = await httpSource('https://cache.test/a.ai');
    expect(same(await source.read(160_000, 160_100), big.subarray(160_000, 160_100))).toBe(true);
    expect(same(await source.read(360_000, 360_100), big.subarray(360_000, 360_100))).toBe(true);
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

  it('refuses a part that is not the one asked for', async () => {
    serve(big, { short: 5 });
    const source = await httpSource('https://files.test/a.ai');
    await expect(source.read(200_000, 240_000)).rejects.toBeInstanceOf(Unreachable);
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
      [0, 8192],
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
