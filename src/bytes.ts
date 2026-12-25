import { DesignError } from './errors.js';
import { askPart, SMALL } from './firstpart.js';
import { after, sharedKernel, type Kernel } from './kernel.js';

/** Where a file on the web is, how large, and what its server said of its version. */
export interface Remote {
  url: string;
  size: number;
  stamp: Stamp;
}
/** Random access to a file, so a 95 MB design only costs the bytes that are needed. */
export interface ByteSource {
  readonly size: number;
  /** It lies on this device, so reading a part again costs little and always works. */
  readonly near?: boolean;
  /** It is still coming in, from its start on. Tells how much of it there is, from 0 to 1. */
  readonly arrived?: () => number;
  /** Where another worker finds the same file. Missing when it is in memory. */
  readonly place?: Blob | Remote;
  read(start: number, end: number): Promise<Uint8Array>;
  /** Reads what fits in `to`, and tells how much of it is there each time more has come. */
  fill?(start: number, to: Uint8Array, come: (length: number) => void): Promise<void>;
  /** The first bytes of it, as many as have come, for the worker that reads on from there. No more of them is waited for here. */
  handOn?(): Uint8Array;
  /** Nothing more is needed for now: what is still on its way is called off. */
  rest?(): void;
  /** Counts bytes that another worker read of it. */
  count?(bytes: number): void;
}

/** The same source, which tells of all that is read of it. */
export const counted = (source: ByteSource, count: (bytes: number) => void, upto = 0): ByteSource => ({
  ...source,
  count,
  read: async (start, end) => {
    const part = await source.read(start, end);
    // What came in from the start on is read by more than one, and counts once.
    const known = source.arrived && start <= upto ? Math.min(part.length, upto - start) : 0;
    if (start <= upto) upto = Math.max(upto, start + part.length);
    count(part.length - known);
    return part;
  },
  ...(source.fill && {
    fill: (start, to, come) => {
      let before = 0;
      return source.fill!(start, to, (length) => {
        count(length - before);
        before = length;
        come(length);
      });
    },
  }),
});

/** Ends this turn of the event loop, so that what came from the network or another worker is let in. A timer would wait longer than that. */
export const breathe = (): Promise<void> =>
  new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      done();
    };
    port2.postMessage(0);
  });

export function memorySource(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: (start, end) => Promise.resolve(bytes.subarray(Math.max(0, start), Math.min(end, bytes.length))) };
}

export function blobSource(blob: Blob): ByteSource {
  const part = async (start: number, end: number) => {
    try {
      return new Uint8Array(await blob.slice(Math.max(0, start), end).arrayBuffer());
    } catch {
      // It was changed or taken away since it was picked.
      throw new Unreachable();
    }
  };
  if (blob.size > SMALL) return { size: blob.size, near: true, place: blob, read: part };
  let all: Promise<Uint8Array> | undefined;
  return { size: blob.size, near: true, read: async (start, end) => (await (all ??= part(0, blob.size))).subarray(Math.max(0, start), end) };
}

/** The file exists somewhere, but not where this device can get at it, or not the way it was. */
export class Unreachable extends DesignError {
  constructor(message = 'This device cannot reach the file') {
    super(message, 'unreachable');
  }
}
/** Whether a file is PostScript by its first bytes, or has that behind the index a DOS EPS starts with. */
const isPostScript = (start: Uint8Array) =>
  indexOfBytes(start, '%PDF-', 0, HEAD) < 0 && (indexOfBytes(start, '%!', 0, HEAD) >= 0 || (start[0] === 0xc5 && start[1] === 0xd0));
const changed = () => new Unreachable('The file was changed while it was being read');

/** What kind of file it is shows in so many bytes. */
const HEAD = 1024;
/** How long after a request that failed the second try comes. */
const AGAIN_MS = 200;

const whole = async (reply: Response): Promise<Uint8Array> => new Uint8Array(await reply.arrayBuffer());

/** At least so many of the first bytes of a reply. */
async function startOf(reader: ReadableStreamDefaultReader<Uint8Array>, least: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let length = 0;
  while (length < least) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    length += value.length;
  }
  return joined(parts);
}

/** A connection can drop at any time, so what fails is tried once more. A plain answer is not asked for twice. */
async function twice<T>(run: () => Promise<T>): Promise<T> {
  for (let last = false; ; last = true) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof DesignError) throw error;
      if (last) throw new Unreachable();
    }
    await new Promise((done) => setTimeout(done, AGAIN_MS));
  }
}

/** A server that is only busy now may still give the file, so its answer counts as a failure. */
async function sound(asked: Promise<Response>): Promise<Response> {
  const reply = await asked;
  if (reply.status >= 500) throw new Error();
  return reply;
}

/** What a reply says of the version of the file, as far as a page may read it: when it was changed, and its tag. */
type Stamp = (string | null)[];
const stampOf = ({ headers }: Response): Stamp => ['last-modified', 'etag'].map((name) => headers.get(name));
/** Whether two replies are about different versions. The computers behind one address may each have a tag of their own, so one mark that agrees is enough. */
function differ(a: Stamp, b: Stamp): boolean {
  const both = a.flatMap((mark, i) => (mark && b[i] ? [mark === b[i]] : []));
  return both.length > 0 && !both.includes(true);
}
/** Where a part starts and how large the whole is. From another site neither can be read. */
const rangeOf = ({ headers }: Response): (number | undefined)[] => {
  const [, start, size] = /(\d+)-\d+\/(\d+)?/.exec(headers.get('content-range') ?? '') ?? [];
  return [start, size].map((digits) => (digits === undefined ? undefined : Number(digits)));
};

/**
 * A file at an address, read in parts when the server sends parts. What the server does is
 * learnt from its replies and not from its headers, which a page on another site cannot read.
 * A server that answers a request for a part with the whole file is taken at its word.
 * As much is asked for at first as a small file has. It is used while it comes in.
 * `asked`: the page's own first request, when it made one.
 */
export async function httpSource(url: string, asked?: Promise<Response | undefined>): Promise<ByteSource> {
  const { first, size, start, reader } = await twice(async (): Promise<Begun> => {
    const early = await asked;
    asked = undefined;
    const first = early ?? (await sound(askPart(url, 0, SMALL)));
    if (first.status === 416) return { first, start: new Uint8Array(0) as Uint8Array };
    if (!first.ok) throw new Unreachable();
    // The reply names the full size; from another site only a second, bodiless request can.
    const [, size] = rangeOf(first);
    if (first.status !== 206 || !(size! > TAIL * 4)) return { first, size, start: await whole(first) };
    const reader = first.body!.getReader();
    return { first, size, reader, start: size! > SMALL ? await startOf(reader, HEAD) : new Uint8Array(0) };
  });
  if (reader) return growingSource({ url, size: size!, stamp: stampOf(first) }, reader, start);
  // Without a size, a reply shorter than what was asked for is all there is.
  if (first.status !== 206 || start.length === size || (size === undefined && start.length < SMALL)) return memorySource(start);
  const stamp = stampOf(first);
  if (size !== undefined) return remoteSource({ url, size, stamp }, start);
  const head = await fetch(url, { method: 'HEAD' }).catch(() => undefined);
  const length = head?.ok && !head.headers.get('content-encoding') ? Number(head.headers.get('content-length') ?? NaN) : NaN;
  if (length >= start.length) return remoteSource({ url, size: length, stamp }, start);
  return twice(async () => {
    const all = await sound(fetch(url));
    if (!all.ok) throw new Unreachable();
    return memorySource(await whole(all));
  });
}

interface Begun {
  first: Response;
  size?: number | undefined;
  start: Uint8Array;
  /** What else the reply brings, when it is read on. */
  reader?: ReadableStreamDefaultReader<Uint8Array>;
}

/** Small requests are read as whole blocks of this size. */
const BLOCK = 1 << 14;
/** In a large file the lists are longer, and a few more bytes cost less than another request. */
export const LARGE = 8 << 20;
const LARGE_BLOCK = 1 << 16;
/** The end of a small file is asked for by itself. Its index is there, which tells where all else lies. It is looked for in the last 2 KB, read as whole blocks. */
const TAIL = BLOCK + (1 << 11);
/** On a quick connection a small file is there by then. */
const SOON_MS = 20;
/**
 * A file that is still coming in, from its start on. In a small `.ai` what a design needs mostly comes first, and
 * the colour profile of the PDF copy last, which is a third of the file and no use to anybody.
 * `begun`: what came already of the reply that `reader` reads. That brings no more than the start of a large file.
 * A large EPS is needed whole, so what lies behind that is asked for at once. Of an `.ai` the parts are read that are
 * wanted, and the first of them, where Illustrator's data begins, comes in while the index is looked at.
 */
function growingSource(place: Remote, reader: ReadableStreamDefaultReader<Uint8Array>, begun: Uint8Array): ByteSource {
  const { url, size, stamp } = place;
  const wanted = size > SMALL && !isPostScript(begun) ? SMALL : size;
  const bytes = new Uint8Array(wanted);
  bytes.set(begun);
  let have = begun.length;
  let waiting: { upto: number; wake: () => void }[] = [];
  /** Takes over what has not come when the reply breaks off or is called off. */
  let later: ByteSource | undefined;
  const wake = () => (waiting = waiting.filter((one) => (one.upto > have && !later) || void one.wake()));
  const call = new AbortController();
  const second = wanted > SMALL ? sound(askPart(url, SMALL, size, { signal: call.signal })) : undefined;
  second?.catch(() => {});
  /** Reads what lies behind all that comes in by itself. */
  const behind = wanted < size ? remoteSource(place) : undefined;
  const end = () => {
    call.abort();
    if (have < size) later ??= remoteSource(place, bytes.subarray(0, have));
    wake();
  };
  const come = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    for (let next = await reader.read(); !next.done && !later; next = await reader.read()) {
      if (have + next.value.length > wanted) break;
      bytes.set(next.value, have);
      have += next.value.length;
      wake();
    }
  };
  const comeAll = async () => {
    await come(reader);
    const reply = have === SMALL ? await second : undefined;
    if (reply?.status === 206 && !differ(stamp, stampOf(reply)) && (rangeOf(reply)[0] ?? SMALL) === SMALL) await come(reply.body!.getReader());
  };
  comeAll().then(end, end);
  /** Asked for when somebody wants it and the whole takes a while. It would come sooner by itself on a quick connection. */
  let tail: Promise<Uint8Array | undefined> | undefined;
  const askTail = () =>
    new Promise((late) => setTimeout(late, SOON_MS)).then(async () => {
      if (have === size || later) return undefined;
      const reply = await sound(askPart(url, size - TAIL, size));
      const right = reply.status === 206 && !differ(stamp, stampOf(reply)) && (rangeOf(reply)[0] ?? size - TAIL) === size - TAIL;
      const part = right ? await whole(reply) : undefined;
      return part?.length === TAIL ? part : undefined;
    });
  const rest = () => {
    reader.cancel().catch(() => {});
    end();
  };
  const reach = (upto: number) => (upto <= have || later ? Promise.resolve() : new Promise<void>((wake) => waiting.push({ upto, wake })));
  const read = async (begin: number, until: number): Promise<Uint8Array> => {
    const [from, to] = [Math.max(0, begin), Math.min(until, size)];
    if (behind && from >= wanted) return behind.read(from, to);
    if (!behind && to > have && from >= size - TAIL) {
      const part = await Promise.race([(tail ??= askTail().catch(() => undefined)), reach(to)]);
      if (part) return part.subarray(from - size + TAIL, to - size + TAIL);
    }
    await reach(to);
    return to <= have ? bytes.subarray(from, Math.max(from, to)) : later!.read(from, to);
  };
  return {
    size,
    ...(!behind && { arrived: () => (later ? 1 : have / size) }),
    place,
    read,
    handOn: () => {
      rest();
      return bytes.subarray(0, have);
    },
    rest,
    fill: async (start, to, came) => {
      if (behind && start >= wanted) return behind.fill!(start, to, came);
      for (let done = 0; done < to.length; came(done)) {
        const at = start + done;
        const end = !behind && at >= size - TAIL;
        // At least one byte more has to be there.
        if (!end) await reach(at + 1);
        if (later) return later.fill!(at, to.subarray(done), (length) => came(done + length));
        const part = await read(at, end ? start + to.length : Math.min(start + to.length, have));
        to.set(part, done);
        done += part.length;
      }
    },
  };
}

/** A file whose server sends parts. `start`: what is there of it already. */
export function remoteSource(place: Remote, start: Uint8Array = new Uint8Array(0)): ByteSource {
  const { url, size, stamp } = place;
  /** Set once a reply turns out to be the whole file. The other requests are called off then, and wait for this one. */
  let everything: Promise<Uint8Array> | undefined;
  const calls = new Set<AbortController>();

  const takeAll = async (reply: Response): Promise<Uint8Array> => {
    try {
      const all = await whole(reply);
      if (all.length !== size) throw changed();
      return all;
    } catch (error) {
      everything = undefined;
      throw error;
    }
  };

  const fill = async (begin: number, to: Uint8Array, come: (length: number) => void): Promise<void> => {
    to.set(start.subarray(begin, begin + to.length));
    /** What is there. A second try goes on from it. */
    let have = Math.max(0, Math.min(to.length, start.length - begin));
    if (have) come(have);
    if (have === to.length) return;
    const request = async (call: AbortController) => {
      const reply = await sound(askPart(url, begin + have, begin + to.length, { signal: call.signal }));
      if (everything) throw new Error();
      if (reply.status === 416 || (reply.ok && differ(stamp, stampOf(reply)))) throw changed();
      if (reply.status === 200) {
        calls.delete(call);
        everything = takeAll(reply);
        for (const other of calls) other.abort();
        return;
      }
      if (reply.status !== 206) throw new Unreachable();
      const [from = begin + have, total = size] = rangeOf(reply);
      if (total !== size) throw changed();
      // Anything else is not the part that was asked for.
      if (from !== begin + have) throw new Unreachable();
      const reader = reply.body!.getReader();
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        if (have + next.value.length > to.length) throw new Unreachable();
        to.set(next.value, have);
        come((have += next.value.length));
      }
      if (have < to.length) throw new Error();
    };
    await twice(async () => {
      if (!everything) {
        const call = new AbortController();
        calls.add(call);
        try {
          await request(call);
        } catch (error) {
          call.abort();
          if (!everything) throw error;
        } finally {
          calls.delete(call);
        }
      }
      if (!everything || have === to.length) return;
      to.set((await everything).subarray(begin + have, begin + to.length), have);
      come((have = to.length));
    });
  };
  return {
    size,
    place,
    fill,
    read: async (begin, end) => {
      const from = Math.max(0, begin);
      const to = Math.min(end, size);
      if (to <= from) return new Uint8Array(0);
      if (to <= start.length) return start.subarray(from, to);
      const all = await everything?.catch(() => undefined);
      if (all) return all.subarray(from, to);
      const part = new Uint8Array(to - from);
      await fill(from, part, () => {});
      return part;
    },
  };
}

/** Reads that go on from one another grow up to this many bytes. */
const MOST_AHEAD = 1 << 18;

/**
 * Remembers what was read, and reads small requests as whole blocks. The many small
 * look-ups in a file's index then share a few requests, and nothing is fetched twice.
 */
export class ReadAhead implements ByteSource {
  readonly size: number;
  private kept: { start: number; end: number; upto: (length: number) => Promise<Uint8Array> }[] = [];

  constructor(
    private readonly source: ByteSource,
    private readonly block = source.size > LARGE ? LARGE_BLOCK : BLOCK,
  ) {
    this.size = source.size;
  }

  read(start: number, end: number): Promise<Uint8Array> {
    const from = Math.max(0, start);
    const to = Math.min(end, this.size);
    if (to <= from) return Promise.resolve(new Uint8Array(0));
    const known = this.kept.find((part) => part.start <= from && to <= part.end);
    if (known) return known.upto(to - known.start).then((bytes) => bytes.subarray(from - known.start, to - known.start));
    // Large reads are wanted once, by whoever asks.
    if (to - from > this.block * 4) return this.source.read(from, to);
    const partly = this.kept.findLast((part) => part.start <= from && from < part.end);
    if (partly) return Promise.all([this.read(from, partly.end), this.read(partly.end, to)]).then(joined);
    const first = Math.floor(from / this.block) * this.block;
    // Whoever reads on from what is kept will go on doing so: each such read takes twice what the last one took.
    const before = this.kept.findLast((part) => part.start <= first && first <= part.end);
    const length = before ? Math.min(MOST_AHEAD, (before.end - before.start) * 2) : 0;
    // What is read ahead may still be coming when this is there.
    const upto = this.start(first, Math.max(first + length, Math.ceil(to / this.block) * this.block));
    return upto(to - first).then((bytes) => bytes.subarray(from - first, to - first));
  }

  /** Reads a range and keeps it, so later reads inside it cost nothing. They wait only for as much of it as they need. */
  keep(start: number, end: number): Promise<Uint8Array> {
    return this.start(start, end)(Math.min(end, this.size) - start);
  }
  private start(start: number, end: number): (length: number) => Promise<Uint8Array> {
    const to = Math.min(end, this.size);
    const part = { start, end: to, upto: coming(this.source, start, to) };
    this.kept.push(part);
    // One that failed is forgotten, so that whoever reads there next asks again.
    part.upto(to - start).catch(() => (this.kept = this.kept.filter((other) => other !== part)));
    return part.upto;
  }
  /** Lets go of a range that was kept. */
  drop(start: number, end: number): void {
    this.kept = this.kept.filter((part) => part.start !== start || part.end !== Math.min(end, this.size));
  }
}

/** Starts to read a range. What it gives back waits until so many of its first bytes are there, and gives the block they are in. */
function coming(source: ByteSource, start: number, end: number): (length: number) => Promise<Uint8Array> {
  if (!source.fill) {
    const all = source.read(start, end);
    return () => all;
  }
  const bytes = new Uint8Array(end - start);
  let have = 0;
  let waiting: { length: number; wake: () => void }[] = [];
  const all = source.fill(start, bytes, (length) => {
    have = length;
    waiting = waiting.filter((one) => one.length > have || one.wake());
  });
  return async (length) => {
    if (have < length) await Promise.race([all, new Promise<void>((wake) => waiting.push({ length, wake }))]);
    return bytes;
  };
}

const latin = new TextDecoder('latin1');
/** Bytes as text, a character each. Browsers read 128 to 159 as the punctuation Windows has there. */
export function toLatin(bytes: Uint8Array): string {
  const n = bytes.length;
  // A word is put together sooner than the decoder is asked.
  if (n > 16) return latin.decode(bytes);
  let text = '';
  let i = 0;
  for (; i + 4 <= n; i += 4) {
    const [a, b, c, d] = [bytes[i]!, bytes[i + 1]!, bytes[i + 2]!, bytes[i + 3]!];
    if ((a | b | c | d) > 127) return latin.decode(bytes);
    text += String.fromCharCode(a, b, c, d);
  }
  for (; i < n; i++) {
    if (bytes[i]! > 127) return latin.decode(bytes);
    text += String.fromCharCode(bytes[i]!);
  }
  return text;
}

const punctuation = new Map(Array.from({ length: 32 }, (_, i) => [toLatin(Uint8Array.of(128 + i)).charCodeAt(0), 128 + i]));
/** The bytes behind a text that `toLatin` made. */
export const fromLatin = (text: string): Uint8Array =>
  Uint8Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return code < 256 ? code : (punctuation.get(code) ?? 63);
  });

/** Whether both hold the same bytes. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const kernel = a.length > NEAR ? sharedKernel() : undefined;
  if (!kernel) return a.every((v, i) => v === b[i]);
  const { calls, room } = kernel;
  const first = after(calls.freeAt.value, 0);
  const second = after(first, PIECE + 16);
  const memory = new Uint8Array(room(second + PIECE + 16));
  for (let at = 0; at < a.length; at += PIECE) {
    const size = Math.min(PIECE, a.length - at);
    for (const [bytes, to] of [
      [a, first],
      [b, second],
    ] as const) {
      memory.set(bytes.subarray(at, at + size), to);
      memory.fill(0, to + size, to + size + 16);
    }
    if (!calls.same(first, first + size, second)) return false;
  }
  return true;
}

/** For each text searched for: how far a search may jump ahead on seeing each byte. */
const jumps = new Map<string, Uint8Array>();

/**
 * Where `text` first lies wholly inside `bytes[from, to)`, or -1. It looks at the byte where the
 * text would end and jumps ahead by what that byte allows, so most bytes are never looked at.
 */
export function indexOfBytes(bytes: Uint8Array, text: string, from = 0, to = bytes.length): number {
  const length = text.length;
  let jump = jumps.get(text);
  if (!jump) {
    jump = new Uint8Array(256).fill(Math.min(255, length));
    for (let k = Math.max(0, length - 256); k < length - 1; k++) jump[text.charCodeAt(k) & 255] = length - 1 - k;
    jumps.set(text, jump);
  }
  const last = text.charCodeAt(length - 1);
  let start = Math.max(0, from);
  const all = Math.min(to, bytes.length);
  const kernel = all - start > FAR ? sharedKernel() : undefined;
  const end = kernel ? start + NEAR : all;
  outer: for (let i = start + length - 1; i < end; i += jump[bytes[i]!]!) {
    if (bytes[i] !== last) continue;
    const at = i - length + 1;
    for (let k = 0; k < length - 1; k++) if (bytes[at + k] !== text.charCodeAt(k)) continue outer;
    return at;
  }
  if (!kernel) return -1;
  // What is not near is looked for in larger and larger pieces.
  start = end - length + 1;
  for (let size = NEAR * 8; start + length <= all; size = Math.min(PIECE, size * 4)) {
    const stop = Math.min(all, start + size);
    const [at] = placesIn(kernel, bytes, text, start, stop, 1);
    if (at !== undefined) return at;
    start = stop - length + 1;
  }
  return -1;
}
/** Searches that may go further than this are done in the compiled kernel, but for the first bytes. */
const FAR = 1 << 14;
const NEAR = 1 << 11;
const PIECE = 1 << 18;

/** The first `most` places where `text` lies wholly inside `bytes[from, to)`, which is a piece the kernel has room for. */
function placesIn({ calls, room }: Kernel, bytes: Uint8Array, text: string, from: number, to: number, most = Infinity): number[] {
  const textAt = calls.freeAt.value;
  const at = after(textAt, text.length);
  const end = at + to - from;
  const memory = new Uint8Array(room(end + text.length + 16));
  for (let i = 0; i < text.length; i++) memory[textAt + i] = text.charCodeAt(i);
  memory.set(bytes.subarray(from, to), at);
  const places: number[] = [];
  for (let place = at - 1; places.length < most && (place = calls.find(place + 1, end, textAt, text.length));) places.push(place - at + from);
  return places;
}

/** What all of Illustrator's own markers begin with. */
const MARK = '%AI';
/** All of them in a piece of a document. */
function marksIn(bytes: Uint8Array, from: number, to: number): number[] {
  const kernel = sharedKernel();
  if (kernel) return placesIn(kernel, bytes, MARK, from, to);
  const places: number[] = [];
  for (let i = from + 2; i < to;) {
    const c = bytes[i]!;
    if (c === 73 && bytes[i - 1] === 65 && bytes[i - 2] === 37) places.push(i - 2);
    i += c === 65 ? 1 : c === 37 ? 2 : 3;
  }
  return places;
}
/** Where that stands in each document that was asked about, as far as anybody has looked. */
const marks = new WeakMap<Uint8Array, { places: number[]; upto: number }>();
/** What is known of `before` holds for `now` too, which starts with the same bytes. */
export function keepMarks(before: Uint8Array, now: Uint8Array): void {
  const known = marks.get(before);
  if (known) marks.set(now, known);
}

/**
 * `indexOfBytes` for one of Illustrator's markers, in a document whose bytes up to `to` no longer change. Many of them are
 * looked for all through the same settings, so these are gone through once.
 */
export function markIn(bytes: Uint8Array, text: string, from = 0, to = bytes.length): number {
  let known = marks.get(bytes);
  if (!known) marks.set(bytes, (known = { places: [], upto: 0 }));
  const { places } = known;
  for (let i = 0; ; i++) {
    if (i === places.length) {
      if (known.upto + MARK.length > to) return -1;
      const end = Math.min(to, known.upto + PIECE);
      places.push(...marksIn(bytes, known.upto, end));
      // The start of one may stand at the very end of what was looked at.
      known.upto = end - MARK.length + 1;
      i--;
      continue;
    }
    const at = places[i]!;
    if (at < from) continue;
    if (at + text.length > to) return -1;
    let k = MARK.length;
    while (k < text.length && bytes[at + k] === text.charCodeAt(k)) k++;
    if (k === text.length) return at;
  }
}

/** Where `text` first starts a line inside `bytes[from, to)`, or -1. Program code may name a marker; only a line of its own is one. */
export function lineStartOf(bytes: Uint8Array, text: string, from = 0, to = bytes.length, find = indexOfBytes): number {
  for (let at = find(bytes, text, from, to); at >= 0; at = find(bytes, text, at + 1, to)) {
    if (at === 0 || bytes[at - 1] === 10 || bytes[at - 1] === 13) return at;
  }
  return -1;
}

/** Several parts as one. A single part is given back as it is. */
export function joined(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** zlib or raw deflate, through the platform's own decoder. It stops soon after `most` bytes. */
export async function inflate(bytes: Uint8Array, most = Infinity): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const part of inflating([bytes])) {
    parts.push(part);
    if ((total += part.length) >= most) break;
  }
  return joined(parts);
}

/** What comes out of packed data, as it comes. */
export async function* inflating(packed: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  /** Why the parts stopped coming, when it is not the stream's own doing. */
  let lost: { error: unknown } | undefined;
  const feed = async () => {
    try {
      for await (const part of packed) {
        // Trailing bytes after the stream make the writer reject; what was already decoded is still valid.
        if (
          !(await writer.write(part as Uint8Array<ArrayBuffer>).then(
            () => true,
            () => false,
          ))
        )
          return;
      }
    } catch (error) {
      lost = { error };
    }
    writer.close().catch(() => {});
  };
  void feed();
  const reader = stream.readable.getReader();
  let some = false;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      some = true;
      yield next.value;
    }
  } catch (error) {
    if (!some && !lost) throw error;
  } finally {
    // Whoever has enough stops here.
    reader.cancel().catch(() => {});
  }
  if (lost) throw lost.error;
}
