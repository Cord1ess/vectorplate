/** Hands out places in the memory of a kernel and takes them back. */
import { startKernel, type Kernel } from './kernel.js';

/** Every place begins at a multiple of this. */
const STEP = 16;
interface Gap {
  at: number;
  bytes: number;
}

/** A kernel that is left keeps up to this many bytes for the next: memory that was used before is there at once. */
const KEPT = 64 << 20;
let idle: Kernel | undefined;

export class Heap {
  readonly calls: Kernel['calls'];
  /** The memory in numbers of each size. They are new ones after `take`. */
  u8!: Uint8Array<ArrayBuffer>;
  u32!: Uint32Array<ArrayBuffer>;
  i32!: Int32Array<ArrayBuffer>;
  f32!: Float32Array<ArrayBuffer>;
  f64!: Float64Array<ArrayBuffer>;
  private readonly kernel: Kernel;
  /** In order of place, no two side by side. */
  private readonly gaps: Gap[] = [];
  private readonly sizes = new Map<number, number>();
  private end: number;

  constructor(kernel = idle ?? startKernel()!) {
    idle = undefined;
    this.kernel = kernel;
    this.calls = kernel.calls;
    this.end = Math.ceil(kernel.calls.freeAt.value / STEP) * STEP;
    this.look();
  }

  /** A place for so many bytes, with whatever was there. */
  take(bytes: number): number {
    const size = Math.max(STEP, Math.ceil(bytes / STEP) * STEP);
    const found = this.gaps.findIndex((gap) => gap.bytes >= size);
    let at: number;
    if (found >= 0) {
      const gap = this.gaps[found]!;
      at = gap.at;
      if (gap.bytes === size) this.gaps.splice(found, 1);
      else Object.assign(gap, { at: at + size, bytes: gap.bytes - size });
    } else {
      at = this.end;
      this.end += size;
      this.look();
    }
    this.sizes.set(at, size);
    return at;
  }

  give(at: number): void {
    let bytes = this.sizes.get(at)!;
    this.sizes.delete(at);
    let next = this.gaps.findIndex((gap) => gap.at > at);
    if (next < 0) next = this.gaps.length;
    const [before, behind] = [this.gaps[next - 1], this.gaps[next]];
    if (behind && at + bytes === behind.at) {
      bytes += behind.bytes;
      this.gaps.splice(next, 1);
    }
    if (before && before.at + before.bytes === at) {
      this.gaps.splice(next - 1, 1);
      at = before.at;
      bytes += before.bytes;
      next--;
    }
    if (at + bytes === this.end) this.end = at;
    else this.gaps.splice(next, 0, { at, bytes });
  }

  /** Leaves the memory to the next. Nothing here may be used after this. */
  leave(): void {
    if (this.kernel.room(0).byteLength <= KEPT) idle = this.kernel;
  }

  private look(): void {
    const memory = this.kernel.room(this.end);
    if (this.u8?.buffer === memory) return;
    this.u8 = new Uint8Array(memory);
    this.u32 = new Uint32Array(memory);
    this.i32 = new Int32Array(memory);
    this.f32 = new Float32Array(memory);
    this.f64 = new Float64Array(memory);
  }
}
