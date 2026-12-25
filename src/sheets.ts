/** Placed pictures as pages of ink or of screen colours, in the memory of the kernel. */
import { inkTable, toInks, type InkTable } from './color.js';
import type { Heap } from './heap.js';
import type { PageKind } from './inks.js';
import { reduced, type Kept } from './reduce.js';
import { holds, type PixelBox } from './reuse.js';
import type { Channels } from './scene.js';

/** Part of a picture, with a column and a row more than it says: copies of the last ones. */
export interface Sheet extends PixelBox {
  colors: number;
  /** How opaque each pixel is, or 0. */
  veil: number;
}
/** It is filled block by block, where it is seen. */
interface Filled extends Sheet {
  bytes: number;
  /** 1 for each block that is filled, row after row. */
  blocks: Uint8Array;
}
/** A picture that is taken down to fewer pixels, with what was made of it. */
interface Held {
  from: Kept;
  sheets: Map<string, Filled>;
}

/** The pixels along each side of a block. */
const BLOCK = 128;
/** How far past what is seen of a picture it is filled ahead, as a share of that. */
const AHEAD = 5 / 8;
/** Bytes that all of them may take before the ones used longest ago go. */
const MOST = 96 << 20;

/** A box with its surroundings, as far as a picture goes. */
const nearby = ({ x, y, width, height }: PixelBox, by: number, from: Kept): PixelBox => {
  const [left, top] = [Math.max(0, x - Math.ceil(width * by)), Math.max(0, y - Math.ceil(height * by))];
  const [right, bottom] = [Math.min(from.width, x + width + Math.ceil(width * by)), Math.min(from.height, y + height + Math.ceil(height * by))];
  return { x: left, y: top, width: right - left, height: bottom - top };
};

export class Sheets {
  private readonly held = new Map<Uint8Array, Map<number, Held>>();
  private bytes = 0;
  private inks?: InkTable;

  /** `toInk`: the inks the document's press is asked for to print a screen colour. */
  constructor(
    private readonly heap: Heap,
    private readonly toInk: (rgb: readonly number[]) => Channels,
  ) {}

  /** The size of a picture with every `by` × `by` of its samples as one. */
  size = ({ width, height }: Kept, by: number): [number, number] => [Math.ceil(width / by), Math.ceil(height / by)];

  /**
   * The part of a picture that holds the box `need`, both counted in samples of which each is `by` × `by`. `full`: the light
   * of the colour that a picture of one channel is in tints of, on a page of `kind`.
   */
  get(picture: Kept, by: number, kind: PageKind, full: number, need: PixelBox): Sheet {
    let steps = this.held.get(picture.samples);
    if (steps) this.held.delete(picture.samples);
    else steps = new Map();
    this.held.set(picture.samples, steps);
    let held = steps.get(by);
    if (!held) steps.set(by, (held = { from: by > 1 ? reduced(picture, by) : picture, sheets: new Map() }));
    const { from } = held;
    const key = `${kind} ${full}`;
    let sheet = held.sheets.get(key);
    if (sheet && !holds(sheet, need)) {
      this.drop(held, key);
      sheet = undefined;
    }
    if (!sheet) {
      const bytesOf = ({ width, height }: PixelBox) => (width + 1) * (height + 1) * (from.alpha ? 8 : 4);
      // One that is too large for that has a place for what is around.
      const part = [Infinity, 1, 0].map((far) => nearby(need, far, from)).find((box) => bytesOf(box) <= MOST) ?? need;
      const bytes = bytesOf(part);
      this.makeRoom(bytes, picture.samples);
      this.bytes += bytes;
      const colors = this.heap.take(bytes);
      const blocks = new Uint8Array(Math.ceil(part.width / BLOCK) * Math.ceil(part.height / BLOCK));
      sheet = { ...part, colors, veil: from.alpha ? colors + bytes / 2 : 0, bytes, blocks };
      held.sheets.set(key, sheet);
    }
    while (this.fillNext(from, sheet, need, kind, full));
    return sheet;
  }

  /** Fills a little more around the part `need` of a picture, so that a small move finds it done. False once there is enough. */
  widen(picture: Kept, by: number, kind: PageKind, full: number, need: PixelBox): boolean {
    const held = this.held.get(picture.samples)?.get(by);
    const sheet = held?.sheets.get(`${kind} ${full}`);
    return !!sheet && this.fillNext(held!.from, sheet, nearby(need, AHEAD, held!.from), kind, full);
  }

  /** Fills the first blocks side by side that a box lacks. */
  private fillNext(from: Kept, sheet: Filled, box: PixelBox, kind: PageKind, full: number): boolean {
    const { blocks, width, height } = sheet;
    const across = Math.ceil(width / BLOCK);
    const last = (at: number, size: number, most: number) => Math.min(Math.ceil((at + size) / BLOCK), Math.ceil(most / BLOCK));
    const [left, top] = [box.x - sheet.x, box.y - sheet.y].map((v) => Math.max(0, Math.floor(v / BLOCK))) as [number, number];
    const [right, bottom] = [last(box.x - sheet.x, box.width, width), last(box.y - sheet.y, box.height, height)];
    for (let row = top; row < bottom; row++) {
      let i = left;
      while (i < right && blocks[row * across + i]) i++;
      if (i === right) continue;
      const first = i;
      while (i < right && !blocks[row * across + i]) blocks[row * across + i++] = 1;
      const [x, y] = [first * BLOCK, row * BLOCK];
      this.fill(from, sheet, { x, y, width: Math.min(width, i * BLOCK) - x, height: Math.min(height, y + BLOCK) - y }, kind, full);
      return true;
    }
    return false;
  }

  /** Lets go of what was made of a picture. */
  forget(samples: Uint8Array): void {
    this.held.get(samples)?.forEach((held) => [...held.sheets.keys()].forEach((key) => this.drop(held, key)));
    this.held.delete(samples);
  }
  private makeRoom(bytes: number, not: Uint8Array): void {
    for (const samples of this.held.keys()) {
      if (this.bytes + bytes <= MOST) return;
      if (samples !== not) this.forget(samples);
    }
  }
  private drop(held: Held, key: string): void {
    const { colors, bytes } = held.sheets.get(key)!;
    this.heap.give(colors);
    this.bytes -= bytes;
    held.sheets.delete(key);
  }

  /** Turns a box of the samples into pixels of the sheet. The box is counted from where the sheet begins. */
  private fill(from: Kept, sheet: Sheet, { x, y, width, height }: PixelBox, kind: PageKind, full: number): void {
    const { heap } = this;
    const { calls } = heap;
    const stride = sheet.width + 1;
    const inInk = from.channels === 3 && (kind === 'ink' || kind === 'screen');
    const step = from.channels + (from.alpha && !from.sheer ? 1 : 0);
    const channels = inInk ? 4 : from.channels;
    const wide = inInk ? step + 1 : step;
    const line = heap.take(width * (wide + 1));
    const see = line + width * wide;
    const opaque = from.sheer ? see : line + channels;
    for (let j = 0; j < height; j++) {
      const at = (sheet.y + y + j) * from.width + sheet.x + x;
      let samples = from.samples.subarray(at * step, (at + width) * step);
      if (inInk) samples = toInks((this.inks ??= inkTable(this.toInk)), samples, step);
      heap.u8.set(samples, line);
      if (from.sheer) heap.u8.set(from.sheer.subarray(at, at + width), see);
      const row = ((y + j) * stride + x) * 4;
      calls.pictureRowIn(line, wide, channels, width, full, kind === 'rgb', sheet.veil && opaque, from.sheer ? 1 : wide, sheet.colors + row, sheet.veil + row);
    }
    heap.give(line);
    if (kind === 'screen') {
      calls.onto(sheet.colors, stride, 0, 0, 0, sheet.width, sheet.height);
      calls.show(sheet.colors, x, y, x + width, y + height, 0xffffffff);
    }
    const [atRight, atBottom] = [x + width === sheet.width, y + height === sheet.height];
    for (const plane of sheet.veil ? [sheet.colors, sheet.veil] : [sheet.colors]) {
      const [first, end] = [(plane >> 2) + y * stride + x, (plane >> 2) + (y + height) * stride + x];
      if (atRight) for (let i = first + width; i < end; i += stride) heap.u32[i] = heap.u32[i - 1]!;
      if (atBottom) heap.u32.copyWithin(end, end - stride, end - stride + width + 1);
    }
  }
}
