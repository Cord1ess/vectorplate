/**
 * Finds Illustrator's own document data inside a modern .ai file. The file is
 * wrapped in a PDF shell; only the shell's index is read here, never its pages.
 */
import { DesignError, type ErrorCode } from './errors.js';
import { indexOfBytes, inflate, ReadAhead, toLatin, Unreachable, type ByteSource } from './bytes.js';

type Entry = { kind: 'at'; offset: number } | { kind: 'in'; stream: number; index: number };
/** The objects packed together in one stream: their numbers, and the text of each. */
interface Pack {
  ids: number[];
  texts: string[];
}
const WINDOW = 4096;
/** How many large reads are under way beside the one that is waited for. */
const AHEAD = 3;
/** Illustrator allows 1000 artboards, and each is a page. */
const MOST_PAGES = 1000;
/** The dictionary that lists the pieces of Illustrator's data names the first of them. */
const LISTS_PIECES = /\/AIPrivateData1\s/;

export class NoNativeData extends DesignError {
  constructor(message: string, code: ErrorCode = 'damaged') {
    super(message, code);
  }
}

export const refTo = (dict: string, key: string): number | undefined => {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict);
  return m ? Number(m[1]) : undefined;
};
export const numberOf = (dict: string, key: string): number | undefined => {
  const m = new RegExp(`/${key}\\s+(\\d+)(?!\\s+\\d+\\s+R)`).exec(dict);
  return m ? Number(m[1]) : undefined;
};

/** The dictionary that starts at or after `from`, with nested ones, strings skipped. */
export function dictAt(text: string, from: number): string | undefined {
  const start = text.indexOf('<<', from);
  if (start < 0) return undefined;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '(') {
      for (let nest = 1; nest && ++i < text.length;) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') nest++;
        else if (text[i] === ')') nest--;
      }
    } else if (c === '<' && text[i + 1] === '<') {
      depth++;
      i++;
    } else if (c === '>' && text[i + 1] === '>') {
      i++;
      if (--depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

function undoPredictor(data: Uint8Array, columns: number): Uint8Array {
  const rows = Math.floor(data.length / (columns + 1));
  const out = new Uint8Array(rows * columns);
  for (let r = 0; r < rows; r++) {
    const filter = data[r * (columns + 1)]!;
    for (let c = 0; c < columns; c++) {
      const raw = data[r * (columns + 1) + 1 + c]!;
      const up = r ? out[(r - 1) * columns + c]! : 0;
      const left = c ? out[r * columns + c - 1]! : 0;
      const corner = r && c ? out[(r - 1) * columns + c - 1]! : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, d] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= d ? left : b <= d ? up : corner;
      }
      out[r * columns + c] = raw + add;
    }
  }
  return out;
}

/** The number in front of the ` obj` at `at`, and where it starts: `12 0 obj` is the header of object 12. */
function headerBefore(all: Uint8Array, at: number): { id: number; start: number } | undefined {
  const digitsBefore = (end: number) => {
    let p = end;
    while (p > 0 && end - p < 10 && all[p - 1]! >= 48 && all[p - 1]! <= 57) p--;
    return p;
  };
  const generation = digitsBefore(at);
  if (generation === at || all[generation - 1] !== 32) return undefined;
  const start = digitsBefore(generation - 1);
  // The number stands on its own: what comes before it is the end of a line or of another word.
  if (start === generation - 1 || (start > 0 && all[start - 1]! > 32)) return undefined;
  return { id: Number(toLatin(all.subarray(start, generation - 1))), start };
}

/** The dictionary an object starts with, however long it is, and where it ends in the file. */
function dictionaryAt(all: Uint8Array, from: number): { dict: string; end: number } | undefined {
  for (let size = WINDOW; ; size *= 8) {
    const text = toLatin(all.subarray(from, from + size));
    const lead = /^\s*(?=<<)/.exec(text);
    const dict = lead && dictAt(text, 0);
    if (dict) return { dict, end: from + lead[0].length + dict.length };
    if (!lead || from + size >= all.length) return undefined;
  }
}

/** Where the data of a stream ends, when the length its dictionary states is true: `endstream` follows there. */
function dataEnd(all: Uint8Array, from: number, length: number | undefined): number | undefined {
  const lead = length === undefined ? null : /^\s*stream\r?\n/.exec(toLatin(all.subarray(from, from + 32)));
  if (!lead) return undefined;
  const end = from + lead[0].length + length!;
  return /^\s*endstream/.test(toLatin(all.subarray(end, end + 16))) ? end : undefined;
}

export class Shell {
  private readonly entries = new Map<number, Entry>();
  private readonly objects = new Map<number, Promise<string>>();
  private readonly packs = new Map<number, Promise<Pack>>();
  /** Where the index's own tables start. */
  private readonly tables = new Set<number>();
  private starts?: number[];
  private root = 0;
  /** The file's own index could not be read. */
  private indexLost = false;
  /** Every object was found by its own header, because the index is gone or points to the wrong places. */
  private scanned = false;
  /** In a scanned file: the dictionary that lists the pieces of Illustrator's data. */
  private listed = '';

  private constructor(
    private readonly source: ReadAhead,
    /** Bytes before the header shift every offset in the file. */
    private readonly shift: number,
  ) {}

  /** Never fails over a file that is cut off or damaged: what is left of it is found by looking through all of it. */
  static async open(source: ByteSource, shift = 0): Promise<Shell> {
    const shell = new Shell(new ReadAhead(source), shift);
    try {
      await shell.readIndexes();
    } catch (error) {
      if (error instanceof Unreachable) throw error;
      shell.indexLost = true;
      await shell.scan();
    }
    return shell;
  }

  private async readIndexes(): Promise<void> {
    const tail = toLatin(await this.source.read(this.source.size - 2048, this.source.size));
    const m = /startxref\s+(\d+)(?![\s\S]*startxref)/.exec(tail);
    if (!m) throw new NoNativeData('The file has no index');
    const queue = [Number(m[1])];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      if (this.tables.has(at)) continue;
      this.tables.add(at);
      queue.push(...(await this.readIndex(at)));
    }
  }

  /**
   * Finds every object by its own header. A file that was cut off has lost its index, which lies at its
   * end, and a damaged index points to the wrong places; the objects are still where they were.
   */
  private async scan(): Promise<void> {
    this.scanned = true;
    for (const known of [this.entries, this.objects, this.packs, this.tables]) known.clear();
    this.starts = undefined;
    this.root = 0;
    const all = await this.source.keep(0, this.source.size);
    const packs: number[] = [];
    for (let at = indexOfBytes(all, ' obj', this.shift); at >= 0;) {
      let next = at + 4;
      const header = headerBefore(all, at);
      const found = header && dictionaryAt(all, next);
      // The last object of a number is the one that counts, as in a file that was saved more than once.
      if (header) this.entries.set(header.id, { kind: 'at', offset: header.start - this.shift });
      if (header && found) {
        const { dict, end } = found;
        if (/\/Type\s*\/Catalog\b/.test(dict)) this.root = header.id;
        if (/\/Type\s*\/ObjStm\b/.test(dict)) packs.push(header.id);
        if (LISTS_PIECES.test(dict)) this.listed = dict;
        // Stepping over a stream's data keeps what only looks like a header in it from being taken for one.
        next = dataEnd(all, end, numberOf(dict, 'Length')) ?? end;
      }
      at = indexOfBytes(all, ' obj', next);
    }
    for (const id of packs) {
      const pack = await this.pack(id).catch(() => undefined);
      pack?.ids.forEach((member, index) => {
        this.note(member, { kind: 'in', stream: id, index });
        if (LISTS_PIECES.test(pack.texts[index]!)) this.listed = pack.texts[index]!;
      });
    }
  }

  private async text(offset: number, length: number): Promise<string> {
    return toLatin(await this.source.read(offset + this.shift, offset + this.shift + length));
  }

  private note(id: number, entry: Entry): void {
    if (!this.entries.has(id)) this.entries.set(id, entry);
  }

  private async readIndex(offset: number): Promise<number[]> {
    const head = await this.text(offset, WINDOW);
    const next: number[] = [];
    let trailer: string | undefined;
    if (/^\s*xref/.test(head)) {
      let size = 1 << 20;
      let text = await this.text(offset, size);
      while (!/trailer[\s\S]*startxref/.test(text) && offset + size < this.source.size) text = await this.text(offset, (size *= 4));
      const end = text.indexOf('trailer');
      const table = /(\d+)\s+(\d+)\s*([nf]?)/g;
      table.lastIndex = text.indexOf('xref') + 4;
      let id = 0;
      for (let m = table.exec(text); m && m.index < end; m = table.exec(text)) {
        if (!m[3]) id = Number(m[1]);
        else {
          if (m[3] === 'n') this.note(id, { kind: 'at', offset: Number(m[1]) });
          id++;
        }
      }
      trailer = dictAt(text, end);
      const hybrid = trailer && numberOf(trailer, 'XRefStm');
      if (hybrid) next.push(hybrid);
    } else {
      const { dict, data } = await this.streamAt(offset);
      trailer = dict;
      const widths = (/\/W\s*\[([^\]]*)\]/.exec(dict)?.[1] ?? '').trim().split(/\s+/).map(Number);
      const [w0 = 0, w1 = 0, w2 = 0] = widths;
      const size = numberOf(dict, 'Size') ?? 0;
      const index = /\/Index\s*\[([^\]]*)\]/.exec(dict)?.[1]?.trim().split(/\s+/).map(Number) ?? [0, size];
      let p = 0;
      const take = (n: number) => {
        let v = 0;
        while (n--) v = v * 256 + data[p++]!;
        return v;
      };
      for (let i = 0; i + 1 < index.length; i += 2) {
        for (let k = 0; k < index[i + 1]! && p < data.length; k++) {
          const type = w0 ? take(w0) : 1;
          const a = take(w1);
          const b = take(w2);
          if (type === 1) this.note(index[i]! + k, { kind: 'at', offset: a });
          else if (type === 2) this.note(index[i]! + k, { kind: 'in', stream: a, index: b });
        }
      }
    }
    if (!trailer) throw new NoNativeData('The file index is damaged');
    this.root ||= refTo(trailer, 'Root') ?? 0;
    const prev = numberOf(trailer, 'Prev');
    if (prev) next.push(prev);
    return next;
  }

  private async streamAt(offset: number): Promise<{ dict: string; data: Uint8Array }> {
    const { dict, start, length } = await this.streamSpan(offset);
    let data = await this.source.read(start, start + length);
    if (/\/FlateDecode/.test(dict)) data = await inflate(data);
    if ((numberOf(dict, 'Predictor') ?? 1) >= 10) data = undoPredictor(data, numberOf(dict, 'Columns') ?? 1);
    return { dict, data };
  }

  private async streamSpan(offset: number): Promise<{ dict: string; start: number; length: number }> {
    const head = await this.text(offset, WINDOW);
    const dict = dictAt(head, 0);
    const m = /stream\r?\n/.exec(dict ? head.slice(head.indexOf('<<') + dict.length) : '');
    if (!dict || !m) throw new NoNativeData('A part of the file is damaged');
    const start = offset + this.shift + head.indexOf('<<') + dict.length + m.index + m[0].length;
    const byRef = refTo(dict, 'Length');
    const length = byRef !== undefined ? Number(/\d+/.exec(await this.object(byRef))?.[0]) : numberOf(dict, 'Length');
    if (length === undefined || !Number.isFinite(length)) throw new NoNativeData('A part of the file is damaged');
    return { dict, start, length };
  }

  /** The text of an object, read once however often it is asked for. */
  object(id: number): Promise<string> {
    let text = this.objects.get(id);
    if (!text) this.objects.set(id, (text = this.readObject(id)));
    return text;
  }

  private async readObject(id: number): Promise<string> {
    const entry = this.entries.get(id);
    if (!entry) return '';
    if (entry.kind === 'at') {
      for (let size = WINDOW; ; size *= 4) {
        const text = await this.text(entry.offset, size);
        const end = text.search(/endobj|stream\r?\n/);
        if (end >= 0 || entry.offset + size >= this.source.size) return text.slice(0, end < 0 ? undefined : end).replace(/^\s*\d+\s+\d+\s+obj/, '');
      }
    }
    return (await this.pack(entry.stream)).texts[entry.index] ?? '';
  }

  /** The objects packed in a stream, unpacked once. */
  private pack(id: number): Promise<Pack> {
    let pack = this.packs.get(id);
    if (!pack) this.packs.set(id, (pack = this.unpack(id)));
    return pack;
  }

  private async unpack(id: number): Promise<Pack> {
    const entry = this.entries.get(id);
    if (entry?.kind !== 'at') return { ids: [], texts: [] };
    const { dict, data } = await this.streamAt(entry.offset);
    const text = toLatin(data);
    const first = numberOf(dict, 'First') ?? 0;
    // The stream starts with a list: each object's number and where its text begins.
    const list = text.slice(0, first).trim().split(/\s+/).map(Number);
    const offsets = list.filter((_, i) => i % 2 === 1);
    return {
      ids: list.filter((_, i) => i % 2 === 0).slice(0, offsets.length),
      texts: offsets.map((at, i) => text.slice(first + at, i + 1 < offsets.length ? first + offsets[i + 1]! : undefined)),
    };
  }

  /** The value of `key`, following a reference when it is one. */
  async follow(dict: string, key: string): Promise<string> {
    const ref = refTo(dict, key);
    if (ref !== undefined) return this.object(ref);
    const at = dict.search(new RegExp(`/${key}\\s*<<`));
    return at < 0 ? '' : (dictAt(dict, at) ?? '');
  }

  /** Every page of the PDF copy, as text. */
  async pages(): Promise<string[]> {
    const pages: string[] = [];
    const seen = new Set<number>();
    const walk = async (node: string, depth: number): Promise<void> => {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(node)?.[1];
      if (kids === undefined) return void (node && pages.push(node));
      for (const [, id] of kids.matchAll(/(\d+)\s+\d+\s+R/g)) {
        if (depth > 32 || pages.length >= MOST_PAGES || seen.has(Number(id))) return;
        seen.add(Number(id));
        await walk(await this.object(Number(id)), depth + 1);
      }
    };
    await walk(await this.follow(await this.object(this.root), 'Pages'), 0);
    return pages;
  }

  /** The unpacked data of a stream. */
  async stream(id: number): Promise<Uint8Array> {
    const entry = this.entries.get(id);
    if (entry?.kind !== 'at') throw new NoNativeData('A part of the file is damaged');
    return (await this.streamAt(entry.offset)).data;
  }

  /** The data of a stream as it lies in the file, still packed. */
  async packed(id: number): Promise<Uint8Array> {
    const entry = this.entries.get(id);
    if (entry?.kind !== 'at') throw new NoNativeData('A part of the file is damaged');
    const { start, length } = await this.streamSpan(entry.offset);
    return this.source.read(start, start + length);
  }

  private async firstPage(): Promise<string> {
    let node = await this.follow(await this.object(this.root), 'Pages');
    for (let depth = 0; depth < 32; depth++) {
      const kid = /\/Kids\s*\[\s*(\d+)/.exec(node)?.[1];
      if (!kid) return node;
      node = await this.object(Number(kid));
    }
    return node;
  }

  /** The CMYK press profile the document was made with, when the file carries one. */
  async pressProfile(): Promise<Uint8Array | undefined> {
    const page = await this.firstPage();
    const queue = [await this.follow(page, 'Group'), await this.follow(await this.follow(page, 'Resources'), 'ColorSpace')];
    const seen = new Set<number>();
    for (let text = queue.shift(); text !== undefined && seen.size < 64; text = queue.shift()) {
      for (const m of text.matchAll(/(\/ICCBased\s+)?(\d+)\s+\d+\s+R/g)) {
        const id = Number(m[2]);
        if (seen.has(id)) continue;
        seen.add(id);
        if (!m[1]) {
          queue.push(await this.object(id));
          continue;
        }
        const entry = this.entries.get(id);
        if (entry?.kind !== 'at') continue;
        const { dict } = await this.streamSpan(entry.offset);
        if (numberOf(dict, 'N') === 4) return (await this.streamAt(entry.offset)).data;
      }
    }
    return undefined;
  }

  /** Where the object after the one at `offset` starts: no object reaches past that. */
  private endOf(offset: number): number {
    const starts = (this.starts ??= [
      ...new Set([...[...this.entries.values()].flatMap((entry) => (entry.kind === 'at' ? [entry.offset] : [])), ...this.tables]),
    ].sort((a, b) => a - b));
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (starts[mid]! > offset) high = mid;
      else low = mid + 1;
    }
    return starts[low] ?? this.source.size - this.shift;
  }

  /**
   * Hands Illustrator's own data to `read`, part by part while more of it is on its way, with about how
   * much there will be. It lies in the file in pieces that make one whole, so from a file that is
   * cut off or damaged comes what there is before the first piece that is missing or cannot be read.
   */
  async nativeData<T>(read: (parts: AsyncIterable<Uint8Array>, size: number) => Promise<T>): Promise<T> {
    const list = this.scanned ? undefined : await this.listedByPage();
    if (list !== undefined) {
      const pieces = this.pieces(list);
      const outcome = await read(pieces.parts, pieces.size).then(
        (result) => ({ result }),
        (error: unknown) => {
          if (pieces.whole || error instanceof Unreachable) throw error;
          return undefined;
        },
      );
      if (outcome && (pieces.whole || pieces.enough)) return outcome.result;
    }
    // The index may be what is wrong. The pieces themselves show where they are.
    if (!this.scanned) await this.scan();
    const { parts, size } = this.pieces(this.listed);
    return read(parts, size);
  }

  /**
   * The dictionary that lists the pieces, found from the first page as the index leads to it. Empty when
   * the page plainly has none, and nothing when the way there is broken, which only damage does.
   */
  private async listedByPage(): Promise<string | undefined> {
    try {
      let node = await this.firstPage();
      if (!/\/Type\s*\/Page\b/.test(node)) return undefined;
      for (const key of ['PieceInfo', 'Illustrator', 'Private']) {
        if (!new RegExp(`/${key}\\b`).test(node)) return '';
        node = await this.follow(node, key);
        if (!node) return undefined;
      }
      return node;
    } catch (error) {
      if (error instanceof Unreachable) throw error;
      return undefined;
    }
  }

  /**
   * The pieces that `list` names, in their order, up to the first that is missing or cannot be read:
   * `whole` tells, once they have been read, whether that was all of them, and `enough` that the reader wanted no more. `size`: about how large they are together.
   */
  private pieces(list: string): Pieces {
    const ids = [...list.matchAll(/\/AIPrivateData(\d+)\s+(\d+)\s+\d+\s+R/g)].map((m) => [Number(m[1]), Number(m[2])] as const).sort((a, b) => a[0] - b[0]);
    if (!ids.length) {
      throw new NoNativeData(
        this.indexLost ? 'What is left of this damaged file has no Illustrator editing data' : 'This file was saved without Illustrator editing data',
        this.indexLost ? 'damaged' : 'no-editing-data',
      );
    }
    const spans: Span[] = [];
    for (const [, id] of ids) {
      const entry = this.entries.get(id);
      if (entry?.kind !== 'at') break;
      // A piece ends where the next object starts. The little more covers the look at a short last piece's header.
      spans.push({ start: entry.offset + this.shift, length: this.endOf(entry.offset) - entry.offset + WINDOW });
    }
    const pieces: Pieces = {
      parts: this.read(
        spans,
        () => (pieces.whole = spans.length === ids.length),
        () => (pieces.enough = true),
      ),
      size: spans.reduce((n, { length }) => n + length, 0),
      whole: false,
      enough: false,
    };
    return pieces;
  }

  /**
   * The pieces at `spans` one by one, each let go of once the next is asked for. The index says where every
   * piece lies, so they are fetched in large reads, some of them ahead. `atEnd` is called when none was damaged,
   * and `atStop` when no more is asked for before that.
   */
  private async *read(spans: readonly Span[], atEnd: () => void, atStop: () => void): AsyncGenerator<Uint8Array> {
    const groups = this.scanned ? [] : groupSpans([...spans].sort((a, b) => a.start - b.start));
    const groupOf = spans.map(({ start }) => groups.findIndex((group) => group.start <= start && start < group.end));
    /** The groups in the order they are needed. */
    const turns = [...new Set(groupOf)].filter((group) => group >= 0).map((group) => groups[group]!);
    let asked = 0;
    let at = 0;
    for (const [i, { start }] of spans.entries()) {
      const group = groups[groupOf[i]!];
      if (group && group !== turns[at]) at = Math.max(at, turns.indexOf(group));
      // One that fails is told to whoever asks for a piece in it.
      for (; asked < turns.length && asked <= at + AHEAD; asked++) this.source.keep(turns[asked]!.start, turns[asked]!.end).catch(() => {});
      const piece = await this.piece(start - this.shift).catch((error: unknown) => {
        if (error instanceof Unreachable) throw error;
        return undefined;
      });
      if (piece) {
        let stopped = true;
        try {
          yield piece.data;
          stopped = false;
        } finally {
          if (stopped) atStop();
        }
      }
      if (!piece?.whole) return;
      if (group && groupOf.lastIndexOf(groupOf[i]!) === i) this.source.drop(group.start, group.end);
    }
    atEnd();
  }

  private async piece(offset: number): Promise<{ data: Uint8Array; whole: boolean }> {
    const { dict, start, length } = await this.streamSpan(offset);
    const bytes = await this.source.read(start, start + length);
    return { data: /\/FlateDecode/.test(dict) ? await inflate(bytes) : bytes, whole: bytes.length === length };
  }
}

interface Pieces {
  parts: AsyncIterable<Uint8Array>;
  size: number;
  whole: boolean;
  enough: boolean;
}

interface Span {
  start: number;
  length: number;
}

/** Spans in file order that touch, overlap or nearly touch are fetched together, up to 4 MB per request. */
export function groupSpans(spans: Span[]): { start: number; end: number }[] {
  const groups: { start: number; end: number }[] = [];
  for (const span of spans) {
    const last = groups.at(-1);
    const end = span.start + span.length;
    if (last && span.start - last.end < 4096 && end - last.start < 1 << 22) last.end = Math.max(last.end, end);
    else groups.push({ start: span.start, end });
  }
  return groups;
}
