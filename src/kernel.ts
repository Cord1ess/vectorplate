import { CODE } from './kernelcode.js';
import { loopsPart } from './parts.js';
import type { Matrix } from './scene.js';

/** What `kernel/kernel.ts` offers. Every place is a byte in the memory it was started with. */
/** What a frame of packed data has said so far, next to the tables below `literalsAt`. */
export const FRAME = ['llAt', 'mlAt', 'ofAt', 'llLog', 'mlLog', 'ofLog', 'huffman', 'r1', 'r2', 'r3'] as const;

/** The first pixel across and down, and the ones after the last. */
type Box = [x0: number, y0: number, x1: number, y1: number];

interface Calls extends Record<(typeof FRAME)[number], { value: number }> {
  literalsAt: { value: number };
  packedAt: { value: number };
  freeAt: { value: number };
  startFrame(): void;
  commented85(from: number, end: number, to: number, last: boolean): number;
  find(from: number, end: number, text: number, length: number): number;
  same(a: number, end: number, b: number): number;
  unpackBlock(size: number, out: number, first: number, room: number): number;
  fingerprint(from: number, length: number, to: number): void;
  readOutlines(text: number, verbs: number, coords: number, numbers: number, begun: boolean): number;
  averageRows(from: number, see: number, woven: boolean, width: number, rows: number, by: number, channels: number, to: number): void;
  onto(at: number, stride: number, rows: number, ...box: Box): void;
  through(...matrix: Matrix): void;
  outlinesAt(verbs: number, coords: number): void;
  shapes(orders: number, count: number, cells: number, veil: number, mask: number, wide: number): void;
  apart(boxes: number, count: number, bits: number, words: number): number;
  fill(
    source: number,
    spec: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    mask: number,
    wide: number,
    alpha: number,
    mine: number,
    mode: number,
    veil: number,
    papered: boolean,
    work: number,
  ): void;
  keep(to: number, stride: number, ...rest: [...Box, mask: number, wide: number]): void;
  fade(kept: number, stride: number, ...rest: [...Box, mask: number, wide: number, alpha: number]): void;
  knock(painted: number, stride: number, under: number, below: number, ...rest: [...Box, mask: number, wide: number]): void;
  openMask(mask: number, wide: number, ...rest: [...Box, inverted: boolean]): void;
  rowsOf(mask: number, wide: number, ...rest: [...Box, to: number]): void;
  pictureRowIn(
    from: number,
    step: number,
    channels: number,
    n: number,
    full: number,
    plain: boolean,
    opaque: number,
    every: number,
    to: number,
    see: number,
  ): void;
  fillGrid(work: number, grid: number, n: number, sloped: boolean, additive: boolean): void;
  paintGrid(grid: number, n: number, always: number, veil: number, whites: number, count: number): void;
  pressTable(
    cells: number,
    size: number,
    grid: number,
    places: number,
    curves: number,
    length: number,
    levels: number,
    stretch: number,
    black: number,
    work: number,
    to: number,
  ): void;
  useColors(table: number, work: number): void;
  show(to: number, ...rest: [...Box, shown: number]): void;
  showNamed(pages: number, count: number, stride: number, to: number, ...rest: [...Box, shown: number, names: number, limit: number]): void;
  countInk(pages: number, count: number, width: number, height: number, totals: number, box: number): void;
}

const PAGE = 65536;
/** The most memory it can have, in pages. */
const MOST = 65536;

/** The compiled loops with a memory of their own, which goes when nothing refers to it any more. */
export class Kernel {
  constructor(
    readonly calls: Calls,
    private readonly memory: WebAssembly.Memory,
  ) {}

  /** The memory with room for `bytes` bytes at least. Views from before may be empty after this. */
  readonly room = (bytes: number): ArrayBuffer => {
    const missing = bytes - this.memory.buffer.byteLength;
    if (missing > 0) this.memory.grow(Math.ceil(missing / PAGE));
    return this.memory.buffer as ArrayBuffer;
  };
}

/** So many bytes from a place on, rounded up so that numbers of 8 bytes can follow. */
export const after = (at: number, bytes: number): number => (at + bytes + 7) & ~7;

type Loops = typeof import('./loops.js');

let code: WebAssembly.Module | undefined;
let loops: Loops | undefined;
let shared: Kernel | undefined;
let pending: Promise<void> | undefined;

async function prepare(): Promise<void> {
  try {
    const packed = Uint8Array.from(atob(CODE), (c) => c.charCodeAt(0));
    code = await WebAssembly.compile(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    shared = startKernel();
  } catch {
    // The rules of the site or an old browser rule it out.
    code = undefined;
    loops = await loopsPart();
  }
}

/** To be waited for once before anything else here: from then on there is either a kernel or `plainLoops`. */
export async function readyKernel(): Promise<void> {
  if (!code && !loops) await (pending ??= prepare().finally(() => (pending = undefined)));
}

/** A kernel of its own, or nothing where `plainLoops` have to do the work. */
export function startKernel(): Kernel | undefined {
  if (!code) return undefined;
  const memory = new WebAssembly.Memory({ initial: 5, maximum: MOST });
  return new Kernel(new WebAssembly.Instance(code, { env: { memory } }).exports as unknown as Calls, memory);
}

/** Those that the design uses, and those that the one before has left. */
let lent: Kernel[] = [];
let left: Kernel[] = [];
/** A kernel for as long as a small design is open. The next design has it then, with memory that is there already. */
export function lendKernel(): Kernel | undefined {
  const kernel = left.pop() ?? startKernel();
  if (kernel) lent.push(kernel);
  return kernel;
}

/** The one whose memory this is may be lent again: nobody uses what is in it any more. */
export function giveBack(memory: ArrayBufferLike): void {
  const at = lent.findIndex((kernel) => kernel.room(0) === memory);
  if (at >= 0) left.push(...lent.splice(at, 1));
}

/** To be asked once `readyKernel` is done. */
export const hasKernel = (): boolean => code !== undefined;

/** The one kernel for work that is done when the call returns. Its memory holds nothing from one use to the next. */
export const sharedKernel = (): Kernel | undefined => (shared ??= startKernel());

/** The same loops in TypeScript, where there is no kernel. */
export const plainLoops = (): Loops => loops!;
/** Loads them although there is a kernel, to compare the two. */
export const readyLoops = async (): Promise<void> => void (loops ??= await loopsPart());

/** Memory that a kernel may keep between designs, in bytes. It never shrinks, so one with more is left behind. */
const KEPT = 16 << 20;
/** The design is closed. `alone`: nothing else runs that may still use what it was lent. */
export function tidyKernel(alone = true): void {
  left = [...left, ...(alone ? lent : [])].filter((kernel) => kernel.room(0).byteLength <= KEPT).slice(0, 2);
  lent = [];
  if (shared && shared.room(0).byteLength > KEPT) shared = undefined;
}
