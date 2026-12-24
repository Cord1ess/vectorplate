import { DesignError } from './errors.js';

/** Random access to a file, so a 95 MB design only costs the bytes that are needed. */
export interface ByteSource {
  readonly size: number;
  /** It lies on this device, so reading a part again costs little and always works. */
  readonly near?: boolean;
  read(start: number, end: number): Promise<Uint8Array>;
}

export function memorySource(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: (start, end) => Promise.resolve(bytes.subarray(Math.max(0, start), Math.min(end, bytes.length))) };
}

export function blobSource(blob: Blob): ByteSource {
  return { size: blob.size, near: true, read: async (start, end) => new Uint8Array(await blob.slice(Math.max(0, start), end).arrayBuffer()) };
}

/** The file exists somewhere, but not where this device can get at it. */
export class Unreachable extends DesignError {
  constructor() {
    super('This device cannot reach the file', 'unreachable');
  }
}

/** Asked for first. In nine of ten designs it holds all that leads to the artwork, so nothing more is asked for on the way. */
const FIRST = 96 << 10;

const whole = async (reply: Response): Promise<Uint8Array> => new Uint8Array(await reply.arrayBuffer());

/**
 * A file at an address, read in parts when the server sends parts. What the server does is
 * learnt from its replies and not from its headers, which a page on another site cannot read.
 * A server that answers a request for a part with the whole file is taken at its word.
 */
export async function httpSource(url: string): Promise<ByteSource> {
  const ask = (init?: RequestInit) =>
    fetch(url, init).catch(() => {
      throw new Unreachable();
    });
  const part = (from: number, to: number) => ask({ headers: { Range: `bytes=${from}-${to - 1}` } });

  const first = await part(0, FIRST);
  if (first.status === 416) return memorySource(new Uint8Array(0));
  if (!first.ok) throw new Unreachable();
  const start = await whole(first);
  if (first.status !== 206) return memorySource(start);
  // The reply names the full size; from another site only a second, bodiless request can.
  let size = Number(/\/(\d+)\s*$/.exec(first.headers.get('content-range') ?? '')?.[1] ?? NaN);
  if (!Number.isFinite(size) && start.length < FIRST) size = start.length;
  if (!Number.isFinite(size)) {
    const head = await ask({ method: 'HEAD' });
    const length = head.ok && !head.headers.get('content-encoding') ? Number(head.headers.get('content-length') ?? NaN) : NaN;
    if (!Number.isFinite(length) || length < start.length) {
      const all = await ask();
      if (!all.ok) throw new Unreachable();
      return memorySource(await whole(all));
    }
    size = length;
  }

  /** Set once a reply turns out to be the whole file. */
  let everything: Uint8Array | undefined;
  return {
    size,
    read: async (begin, end) => {
      const from = Math.max(0, begin);
      const to = Math.min(end, size);
      if (to <= from) return new Uint8Array(0);
      if (everything) return everything.subarray(from, to);
      if (to <= start.length) return start.subarray(from, to);
      const reply = await part(from, to);
      if (reply.status === 200) {
        everything = await whole(reply);
        return everything.subarray(from, to);
      }
      if (reply.status !== 206) throw new Unreachable();
      const bytes = await whole(reply);
      // A reply of another length is not the part that was asked for.
      if (bytes.length !== to - from) throw new Unreachable();
      return bytes;
    },
  };
}

/**
 * Remembers what was read, and reads small requests as whole blocks. The many small
 * look-ups in a file's index then share a few requests, and nothing is fetched twice.
 */
export class ReadAhead implements ByteSource {
  readonly size: number;
  private kept: { start: number; end: number; bytes: Promise<Uint8Array> }[] = [];

  constructor(
    private readonly source: ByteSource,
    private readonly block = 1 << 14,
  ) {
    this.size = source.size;
  }

  read(start: number, end: number): Promise<Uint8Array> {
    const from = Math.max(0, start);
    const to = Math.min(end, this.size);
    if (to <= from) return Promise.resolve(new Uint8Array(0));
    const known = this.kept.find((part) => part.start <= from && to <= part.end);
    if (known) return known.bytes.then((bytes) => bytes.subarray(from - known.start, to - known.start));
    // Large reads are wanted once, by whoever asks.
    if (to - from > this.block * 4) return this.source.read(from, to);
    const first = Math.floor(from / this.block) * this.block;
    return this.keep(first, Math.ceil(to / this.block) * this.block).then((bytes) => bytes.subarray(from - first, to - first));
  }

  /** Reads a range and keeps it, so later reads inside it cost nothing. */
  keep(start: number, end: number): Promise<Uint8Array> {
    const part = { start, end: Math.min(end, this.size), bytes: this.source.read(start, Math.min(end, this.size)) };
    this.kept.push(part);
    return part.bytes;
  }
  /** Lets go of a range that was kept. */
  drop(start: number, end: number): void {
    this.kept = this.kept.filter((part) => part.start !== start || part.end !== Math.min(end, this.size));
  }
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

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);
/** Whether both hold the same bytes. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  // Four bytes at a time, wherever the two lie.
  const [x, y] = [viewOf(a), viewOf(b)];
  let i = 0;
  for (; i + 4 <= a.length; i += 4) if (x.getInt32(i) !== y.getInt32(i)) return false;
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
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
  const end = Math.min(to, bytes.length);
  outer: for (let i = Math.max(0, from) + length - 1; i < end; i += jump[bytes[i]!]!) {
    if (bytes[i] !== last) continue;
    const start = i - length + 1;
    for (let k = 0; k < length - 1; k++) if (bytes[start + k] !== text.charCodeAt(k)) continue outer;
    return start;
  }
  return -1;
}

/** Where `text` first starts a line inside `bytes[from, to)`, or -1. Program code may name a marker; only a line of its own is one. */
export function lineStartOf(bytes: Uint8Array, text: string, from = 0, to = bytes.length): number {
  for (let at = indexOfBytes(bytes, text, from, to); at >= 0; at = indexOfBytes(bytes, text, at + 1, to)) {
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
export const inflate = (bytes: Uint8Array, most = Infinity): Promise<Uint8Array> => inflateParts([bytes], most);

/** The same for data that comes in parts, unpacked while more is on its way. */
export async function inflateParts(packed: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, most = Infinity): Promise<Uint8Array> {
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
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      total += value.length;
      if (total < most) continue;
      reader.cancel().catch(() => {});
      break;
    }
  } catch (error) {
    if (!total && !lost) throw error;
  }
  if (lost) throw lost.error;
  return joined(parts);
}
