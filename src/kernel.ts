import { CODE } from './kernelcode.js';

/** What `kernel/kernel.ts` offers. Every place is a byte in the memory it was started with. */
/** What a frame of packed data has said so far, next to the tables below `literalsAt`. */
export const FRAME = ['llAt', 'mlAt', 'ofAt', 'llLog', 'mlLog', 'ofLog', 'huffmanLog', 'r1', 'r2', 'r3'] as const;

interface Calls extends Record<(typeof FRAME)[number], { value: number }> {
  literalsAt: { value: number };
  packedAt: { value: number };
  freeAt: { value: number };
  startFrame(): void;
  unpackBlock(size: number, out: number, first: number, room: number): number;
  fingerprint(from: number, length: number, to: number): void;
  averageRows(from: number, see: number, woven: boolean, width: number, rows: number, by: number, channels: number, to: number): void;
  fillGrid(work: number, grid: number, n: number, sloped: boolean, additive: boolean): void;
  paintGrid(grid: number, n: number, cmy: number, k: number, width: number, height: number, rows: number): void;
  proofPixels(plates: number, count: number, canvases: number, table: number, looks: number, shown: number, limit: number, work: number): void;
  countInk(plates: number, width: number, rows: number, canvases: number, totals: number, box: number, top: number): void;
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

let code: WebAssembly.Module | null | undefined;

function compiled(): WebAssembly.Module | null {
  try {
    return new WebAssembly.Module(Uint8Array.from(atob(CODE), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The compiled loops, or nothing where a site's rules or an old browser rule them out. The same loops in TypeScript then do the work. */
export function startKernel(): Kernel | undefined {
  code ??= compiled();
  if (!code) return undefined;
  try {
    const memory = new WebAssembly.Memory({ initial: 5, maximum: MOST });
    return new Kernel(new WebAssembly.Instance(code, { env: { memory } }).exports as unknown as Calls, memory);
  } catch {
    return undefined;
  }
}

let shared: Kernel | undefined | null;

/** The one kernel for work that is done when the call returns. Its memory holds nothing from one use to the next. */
export const sharedKernel = (): Kernel | undefined => (shared ??= startKernel() ?? null) ?? undefined;

/** Memory that a kernel may keep between designs, in bytes. It never shrinks, so one with more is left behind. */
const KEPT = 16 << 20;
export function tidyKernel(): void {
  if (shared && shared.room(0).byteLength > KEPT) shared = undefined;
}
