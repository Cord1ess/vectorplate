/**
 * The pages of an Illustrator document, read from the part before its first layer. Each version
 * of Illustrator records them in its own way; the newest way a file has is the one read.
 */
import { fromLatin, indexOfBytes, toLatin } from './bytes.js';
import type { Artboard } from './scene.js';

type Point = [number, number];
type Box = Pick<Artboard, 'x' | 'top' | 'width' | 'height'>;

/** One artboard as its dictionary gives it: two opposite corners and a name, in any order. */
interface Entry {
  one?: Point;
  two?: Point;
  name?: string;
}

const NUMBER = String.raw`(-?[\d.]+(?:e[-+]?\d+)?)`;
const POINT = new RegExp(String.raw`^${NUMBER} ${NUMBER} /RealPointRelToROrigin \(PositionPoint([12])\) ,$`, 'i');
const NAME = /^\(((?:[^()\\]|\\[\s\S])*)\) \/UnicodeString \(Name\) ,$/;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
const utf8 = new TextDecoder();

/** `find`: how to look for a marker, for a document that is whole already. */
export function readArtboards(b: Uint8Array, end: number, find = indexOfBytes): Artboard[] {
  const start = find(b, '%AI9_BeginDocumentData', 0, end);
  const limit = start < 0 ? -1 : find(b, '%AI9_EndDocumentData', start, end);
  const boards = limit < 0 ? [] : listed(listIn(b.subarray(start, limit)));
  if (boards.length) return boards;
  const head = toLatin(b.subarray(0, Math.min(end, 1 << 16)));
  const box = cornered(head, /%AI3_Cropmarks:/) ?? centred(head) ?? cornered(head, /%%(?:HiRes)?BoundingBox:/) ?? { x: 0, top: 842, width: 595, height: 842 };
  return [{ name: 'Artboard 1', ...box }];
}

/** The part of the document's data that lists its artboards. The rest can be many megabytes. */
function listIn(data: Uint8Array): string {
  const first = indexOfBytes(data, '(PositionPoint');
  if (first < 0) return '';
  const after = indexOfBytes(data, '(ArtboardArray)', first);
  for (let size = 1 << 12; ; size *= 8) {
    const before = toLatin(data.subarray(Math.max(0, first - size), first));
    const from = before.lastIndexOf('/Array :');
    if (from >= 0) return before.slice(from) + toLatin(data.subarray(first, after < 0 ? undefined : after));
    if (size >= first) return '';
  }
}

/** A page has a size. A box without one, as an empty document can state, is no page. */
const sized = (box: Box): Box | undefined => (box.width > 0 && box.height > 0 ? box : undefined);

/**
 * The artboard list, kept since Illustrator CS5: an array of dictionaries. Which key comes first
 * in a dictionary differs between versions, so each dictionary is read whole.
 */
function listed(list: string): Artboard[] {
  const boards: Artboard[] = [];
  const open: Entry[] = [];
  let value = '';
  for (const raw of list.split(/[\r\n]+/)) {
    const line = raw.replace(/^%_\s*/, '');
    const entry = open.at(-1);
    if (line.endsWith(' :')) open.push({});
    else if (line.startsWith(';')) {
      open.pop();
      if (!open.length) break;
      const board = entry && boardOf(entry, boards.length + 1);
      if (board) boards.push(board);
    } else if (!line.endsWith(',')) value = line;
    else if (entry) {
      // A long value has its key on the next line.
      const whole = value ? `${value} ${line}` : line;
      value = '';
      const point = POINT.exec(whole);
      if (point) entry[point[3] === '1' ? 'one' : 'two'] = [Number(point[1]), Number(point[2])];
      else entry.name ??= NAME.exec(whole)?.[1];
    }
  }
  return boards;
}

function boardOf({ one, two, name }: Entry, count: number): Artboard | undefined {
  if (!one || !two) return undefined;
  const board = { x: Math.min(one[0], two[0]), top: Math.max(one[1], two[1]), width: Math.abs(two[0] - one[0]), height: Math.abs(two[1] - one[1]) };
  return board.width > 0 && board.height > 0 ? { name: name === undefined ? `Artboard ${count}` : plain(name), ...board } : undefined;
}

/** A name as written: UTF-8, with a backslash in front of brackets and of itself. */
function plain(written: string): string {
  const bytes = written.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c: string) =>
    c >= '0' && c <= '7' ? toLatin(Uint8Array.of(parseInt(c, 8))) : (ESCAPES[c] ?? c),
  );
  return utf8.decode(fromLatin(bytes));
}

/** A box given by its corners: left, bottom, right, top. */
function cornered(head: string, key: RegExp): Box | undefined {
  const [l, b, r, t] = numbersAfter(head, key, 4);
  return t === undefined ? undefined : sized({ x: l!, top: t, width: r! - l!, height: t - b! });
}

/**
 * Before Illustrator CS4 a file gives the size of its one page, and half a point right of and
 * below its middle a mark that once held a template. Before version 5 it gives the mark alone:
 * the page is then the smallest one around that middle that holds all the art.
 */
function centred(head: string): Box | undefined {
  const [l, b, r, t] = numbersAfter(head, /%AI3_TemplateBox:/, 4);
  if (t === undefined) return undefined;
  const [x, y] = [(l! + r!) / 2 - 0.5, (b! + t) / 2 + 0.5];
  let [width, height] = numbersAfter(head, /%AI5_ArtSize:/, 2);
  if (height === undefined) {
    const [left, bottom, right, top] = numbersAfter(head, /%%(?:HiRes)?BoundingBox:/, 4);
    if (top === undefined) return undefined;
    [width, height] = [2 * Math.max(x - left!, right! - x), 2 * Math.max(y - bottom!, top - y)];
  }
  return sized({ x: x - width! / 2, top: y + height / 2, width: width!, height });
}

function numbersAfter(head: string, key: RegExp, count: number): number[] {
  const found = new RegExp(`${key.source}${String.raw`\s*(-?[\d.]+)`.repeat(count)}`).exec(head);
  return found ? found.slice(1).map(Number) : [];
}
