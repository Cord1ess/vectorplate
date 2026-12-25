/**
 * JPEG pictures, as the `DCTDecode` filter of a PostScript program unpacks them. A browser can show
 * a JPEG but only as RGB, which loses the inks of a CMYK one. This keeps every channel as it is stored.
 */
import type { Decoded } from './filters.js';
import { TooMuchWork } from './limits.js';

interface Component {
  id: number;
  /** Blocks of this component across and down in one unit of the picture. */
  h: number;
  v: number;
  table: number;
  /** Blocks that hold its samples, and blocks kept, which fill whole units. */
  across: number;
  down: number;
  stride: number;
  rows: number;
  /** Samples across and down that are made of one block. 8 are stored; fewer make the picture smaller. */
  wide: number;
  tall: number;
  /** The blocks of a picture that comes in passes, until the last one is read. Others are turned into samples one by one. */
  coefficients?: Int16Array;
  samples: Uint8ClampedArray;
  /** By how much each coefficient was divided. */
  steps?: Uint16Array | undefined;
}

/** How many pixels each way are averaged to one. */
export type Shrink = 1 | 2 | 4 | 8;

interface Frame {
  /** The size of the picture as it is stored. */
  width: number;
  height: number;
  by: Shrink;
  progressive: boolean;
  h: number;
  v: number;
  components: Component[];
}

interface Huffman {
  /** For every start of `FAST` bits: the length of the code times 256, and its value. 0 when the code is longer. */
  fast: Uint16Array;
  /** The first code of each length, the place of its value, and one past the last code. */
  first: Int32Array;
  place: Int32Array;
  past: Int32Array;
  values: Uint8Array;
}

interface Scan {
  parts: { component: Component; dc?: Huffman | undefined; ac?: Huffman | undefined }[];
  from: number;
  to: number;
  high: number;
  low: number;
}

const FAST = 9;
/** A real picture has about ten scans. Thousands of empty ones would only keep the reader busy. */
const MOST_SCANS = 500;

/** The place in a block of each coefficient, in the order they are stored. The end is repeated, for data that runs past it. */
const ORDER = (() => {
  const order = new Uint8Array(64 + 16).fill(63);
  let [x, y] = [0, 0];
  for (let i = 0; i < 64; i++) {
    order[i] = y * 8 + x;
    if ((x + y) % 2 === 0) {
      if (x === 7) y++;
      else {
        x++;
        if (y) y--;
      }
    } else if (y === 7) x++;
    else {
      y++;
      if (x) x--;
    }
  }
  return order;
})();

function huffman(counts: Uint8Array, values: Uint8Array): Huffman {
  const fast = new Uint16Array(1 << FAST);
  const [first, place, past] = [new Int32Array(18), new Int32Array(18), new Int32Array(18)];
  let code = 0;
  let at = 0;
  for (let size = 1; size <= 16; size++) {
    first[size] = code;
    place[size] = at;
    for (let i = 0; i < counts[size - 1]! && at < values.length; i++, code++, at++) {
      if (size > FAST) continue;
      const from = code << (FAST - size);
      fast.fill((size << 8) | values[at]!, from, from + (1 << (FAST - size)));
    }
    past[size] = code;
    code <<= 1;
  }
  return { fast, first, place, past, values };
}

/** Reads the packed bits of a scan. Past their end it gives zeros. */
class Bits {
  private hold = 0;
  private held = 0;
  /** Bits given that the data did not have. */
  private made = 0;
  constructor(
    private readonly b: Uint8Array,
    public at: number,
  ) {}

  /** Whether everything given lately was made up: the scan has ended. */
  get spent(): boolean {
    return this.made > 64;
  }
  private fill(): void {
    while (this.held <= 16) {
      const byte = this.b[this.at];
      if (byte === undefined || (byte === 0xff && this.b[this.at + 1] !== 0)) {
        this.hold <<= 8;
        this.made += 8;
      } else {
        this.hold = (this.hold << 8) | byte;
        this.at += byte === 0xff ? 2 : 1;
      }
      this.held += 8;
    }
  }
  read(n: number): number {
    if (!n) return 0;
    if (this.held < n) this.fill();
    this.held -= n;
    return (this.hold >>> this.held) & ((1 << n) - 1);
  }
  /** A number whose first bit says its sign. */
  signed(n: number): number {
    const v = this.read(n);
    return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
  }
  symbol(table: Huffman): number {
    if (this.held < 16) this.fill();
    const quick = table.fast[(this.hold >>> (this.held - FAST)) & ((1 << FAST) - 1)]!;
    if (quick) {
      this.held -= quick >> 8;
      return quick & 255;
    }
    const next = (this.hold >>> (this.held - 16)) & 0xffff;
    for (let size = FAST + 1; size <= 16; size++) {
      const code = next >> (16 - size);
      if (code < table.past[size]! && code >= table.first[size]!) {
        this.held -= size;
        return table.values[table.place[size]! + code - table.first[size]!]!;
      }
    }
    // Not a code of this table: the data is damaged.
    this.held -= 16;
    return 0;
  }
  /** Goes on behind a restart mark. Says whether there was one. */
  restart(): boolean {
    this.hold = this.held = this.made = 0;
    const mark = this.b[this.at + 1]!;
    if (this.b[this.at] !== 0xff || mark < 0xd0 || mark > 0xd7) return false;
    this.at += 2;
    return true;
  }
}

/** Reads the coefficients of one scan into the frame. Gives the place behind it. */
function readScan(b: Uint8Array, start: number, frame: Frame, { parts, from, to, high, low }: Scan, interval: number): number {
  const bits = new Bits(b, start);
  const before = parts.map(() => 0);
  /** Blocks still to come that have nothing more in this scan. */
  let empty = 0;

  /** The one block that is worked on, all zeros in between. */
  const one = new Int16Array(64);
  const plain = (n: number, part: number) => {
    const { component, dc, ac } = parts[part]!;
    if (!dc || !ac) return;
    one[0] = before[part]! += bits.signed(bits.symbol(dc) & 15);
    let last = 0;
    for (let k = 1; k < 64; k++) {
      const next = bits.symbol(ac);
      const size = next & 15;
      if (!size) {
        if (next !== 0xf0) break;
        k += 15;
        continue;
      }
      k += next >> 4;
      one[ORDER[(last = k)]!] = bits.signed(size);
    }
    draw(component, n, one, 0, !last);
    if (last) one.fill(0);
  };
  const firstDc = (n: number, part: number) => {
    const { component, dc } = parts[part]!;
    if (dc) component.coefficients![n * 64] = (before[part]! += bits.signed(bits.symbol(dc) & 15)) << low;
  };
  const moreDc = (n: number, part: number) => {
    if (bits.read(1)) parts[part]!.component.coefficients![n * 64]! |= 1 << low;
  };
  const firstAc = (n: number, part: number) => {
    if (empty) {
      empty--;
      return;
    }
    const { component, ac } = parts[part]!;
    if (!ac) return;
    const [c, at] = [component.coefficients!, n * 64];
    for (let k = from; k <= to; k++) {
      const next = bits.symbol(ac);
      const [run, size] = [next >> 4, next & 15];
      if (size) {
        k += run;
        c[at + ORDER[k]!] = bits.signed(size) << low;
      } else if (run < 15) {
        empty = (1 << run) + bits.read(run) - 1;
        return;
      } else k += 15;
    }
  };
  /** One more bit for a coefficient that is known already. */
  const refine = (c: Int16Array, i: number) => {
    if (bits.read(1) && !(c[i]! & (1 << low))) c[i]! += c[i]! > 0 ? 1 << low : -(1 << low);
  };
  const moreAc = (n: number, part: number) => {
    const { component, ac } = parts[part]!;
    if (!ac) return;
    const [c, at] = [component.coefficients!, n * 64];
    let k = from;
    while (!empty && k <= to) {
      const next = bits.symbol(ac);
      let run = next >> 4;
      let value = 0;
      if (next & 15) value = bits.read(1) ? 1 << low : -(1 << low);
      else if (run < 15) {
        empty = (1 << run) + bits.read(run);
        break;
      }
      for (; k <= to; k++) {
        const i = at + ORDER[k]!;
        if (c[i]) refine(c, i);
        else if (run-- === 0) {
          if (value) c[i] = value;
          k++;
          break;
        }
      }
    }
    if (!empty) return;
    for (; k <= to; k++) if (c[at + ORDER[k]!]) refine(c, at + ORDER[k]!);
    empty--;
  };
  const block = !frame.progressive ? plain : from ? (high ? moreAc : firstAc) : high ? moreDc : firstDc;

  // A scan of one component holds only the blocks with samples. A mixed one holds whole units.
  const alone = parts.length === 1 ? parts[0]!.component : undefined;
  const across = alone ? alone.across : Math.ceil(frame.width / (8 * frame.h));
  const down = alone ? alone.down : Math.ceil(frame.height / (8 * frame.v));
  for (let unit = 0; unit < across * down; unit++) {
    if (interval && unit && unit % interval === 0) {
      if (!bits.restart()) break;
      before.fill(0);
      empty = 0;
    }
    const [x, y] = [unit % across, Math.floor(unit / across)];
    if (alone) block(y * alone.stride + x, 0);
    else
      for (let part = 0; part < parts.length; part++) {
        const { h, v, stride } = parts[part]!.component;
        for (let i = 0; i < h * v; i++) block((y * v + Math.floor(i / h)) * stride + x * h + (i % h), part);
      }
    if (bits.spent && !empty) break;
  }
  return bits.at;
}

const turn = (n: number) => Math.cos((n * Math.PI) / 16) / 2;
const [C1, C2, C3, C4, C5, C6, C7] = [turn(1), turn(2), turn(3), turn(4), turn(5), turn(6), turn(7)] as [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/** For fewer samples than eight: how much each of the eight waves adds to the average of a stretch of them. */
const AVERAGES = [1, 2, 4, 8].map((size) =>
  Float32Array.from({ length: size * 8 }, (_, i) => {
    const [n, wave, wide] = [i >> 3, i & 7, 8 / size];
    let sum = 0;
    for (let x = n * wide; x < (n + 1) * wide; x++) sum += Math.cos(((2 * x + 1) * wave * Math.PI) / 16);
    return ((wave ? 1 : Math.SQRT1_2) * sum) / wide / 2;
  }),
);

/** Turns eight waves into eight samples, in place. */
function unwave(t: Float32Array, i: number, step: number): void {
  const i1 = i + step;
  const i2 = i1 + step;
  const i3 = i2 + step;
  const i4 = i3 + step;
  const i5 = i4 + step;
  const i6 = i5 + step;
  const i7 = i6 + step;
  const w1 = t[i1]!;
  const w2 = t[i2]!;
  const w3 = t[i3]!;
  const w4 = t[i4]!;
  const w5 = t[i5]!;
  const w6 = t[i6]!;
  const w7 = t[i7]!;
  // Few blocks have more than some long waves, so many of their columns are flat.
  if (!w1 && !w2 && !w3 && !w4 && !w5 && !w6 && !w7) {
    t[i1] = t[i2] = t[i3] = t[i4] = t[i5] = t[i6] = t[i7] = t[i] = t[i]! * C4;
    return;
  }
  const sum = (t[i]! + w4) * C4;
  const difference = (t[i]! - w4) * C4;
  const outer = w2 * C2 + w6 * C6;
  const inner = w2 * C6 - w6 * C2;
  const e0 = sum + outer;
  const e1 = difference + inner;
  const e2 = difference - inner;
  const e3 = sum - outer;
  const o0 = w1 * C1 + w3 * C3 + w5 * C5 + w7 * C7;
  const o1 = w1 * C3 - w3 * C7 - w5 * C1 - w7 * C5;
  const o2 = w1 * C5 - w3 * C1 + w5 * C7 + w7 * C3;
  const o3 = w1 * C7 - w3 * C5 + w5 * C3 - w7 * C1;
  t[i] = e0 + o0;
  t[i7] = e0 - o0;
  t[i1] = e1 + o1;
  t[i6] = e1 - o1;
  t[i2] = e2 + o2;
  t[i5] = e2 - o2;
  t[i3] = e3 + o3;
  t[i4] = e3 - o3;
}

const work = new Float32Array(64);
/** Turns block `n` of a component into its samples. `flat`: all of it is one tone. */
function draw({ stride, wide, tall, samples, steps }: Component, n: number, c: Int16Array, from: number, flat: boolean): void {
  if (!steps) return;
  const width = stride * wide;
  let to = Math.floor(n / stride) * tall * width + (n % stride) * wide;
  if (flat || wide * tall === 1) {
    const tone = (c[from]! * steps[0]!) / 8 + 128;
    for (let y = 0; y < tall; y++, to += width) for (let x = 0; x < wide; x++) samples[to + x] = tone;
    return;
  }
  const t = work;
  for (let i = 0; i < 64; i++) t[i] = c[from + i]! * steps[i]!;
  if (wide * tall === 64) {
    for (let x = 0; x < 8; x++) unwave(t, x, 8);
    for (let y = 0; y < 8; y++, to += width) {
      unwave(t, y * 8, 1);
      for (let x = 0; x < 8; x++) samples[to + x] = t[y * 8 + x]! + 128;
    }
    return;
  }
  const [across, down] = [AVERAGES[Math.log2(wide)]!, AVERAGES[Math.log2(tall)]!];
  for (let y = 0; y < tall; y++, to += width) {
    // The waves along one row of what is made, then its samples.
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let k = 0; k < 8; k++) sum += down[y * 8 + k]! * t[k * 8 + x]!;
      row[x] = sum;
    }
    for (let x = 0; x < wide; x++) {
      let sum = 128;
      for (let k = 0; k < 8; k++) sum += across[x * 8 + k]! * row[k]!;
      samples[to + x] = sum;
    }
  }
}
const row = new Float32Array(8);

/** Turns a picture that came in passes into samples. */
function finish({ components }: Frame): void {
  for (const part of components) {
    const c = part.coefficients!;
    for (let n = 0; n < part.stride * part.rows; n++) {
      let i = n * 64 + 1;
      while (i % 64 && !c[i]) i++;
      draw(part, n, c, n * 64, i % 64 === 0);
    }
    delete part.coefficients;
  }
}

/** Undoes the change to brightness and two colour differences. With four channels the first three are inks, so the other way round. */
function recolor(data: Uint8ClampedArray, size: number): void {
  const inks = size === 4;
  for (let i = 0; i + size <= data.length; i += size) {
    const y = data[i]!;
    const cb = data[i + 1]! - 128;
    const cr = data[i + 2]! - 128;
    const r = y + 1.402 * cr;
    const g = y - 0.344136 * cb - 0.714136 * cr;
    const b = y + 1.772 * cb;
    data[i] = inks ? 255 - r : r;
    data[i + 1] = inks ? 255 - g : g;
    data[i + 2] = inks ? 255 - b : b;
  }
}

/** For each place along a side of the picture: the two samples it lies between, and the share of the second. */
function stretch(length: number, scale: number) {
  const last = Math.ceil(length * scale) - 1;
  const [near, far, share] = [new Uint32Array(length), new Uint32Array(length), new Float32Array(length)];
  for (let i = 0; i < length; i++) {
    const at = Math.min(last, Math.max(0, (i + 0.5) * scale - 0.5));
    near[i] = Math.floor(at);
    far[i] = Math.min(last, near[i]! + 1);
    share[i] = at - near[i]!;
  }
  return { near, far, share };
}

/** The channels of every component side by side, each stretched to the full size. */
function join({ by, h, v, components, ...whole }: Frame): Uint8ClampedArray {
  const [width, height] = [Math.ceil(whole.width / by), Math.ceil(whole.height / by)];
  const count = components.length;
  const out = new Uint8ClampedArray(width * height * count);
  components.forEach((component, n) => {
    const { samples, stride, wide, tall } = component;
    const row = stride * wide;
    const [across, down] = [(component.h * wide * by) / (h * 8), (component.v * tall * by) / (v * 8)];
    if (across === 1 && down === 1) {
      for (let y = 0, to = n; y < height; y++) for (let x = 0, at = y * row; x < width; x++, to += count) out[to] = samples[at + x]!;
      return;
    }
    const [columns, lines] = [stretch(width, across), stretch(height, down)];
    /** Two rows of samples stretched to the full width. The next row of the picture mostly lies between the same two. */
    let [upper, lower] = [new Float64Array(width), new Float64Array(width)];
    let [above, below] = [-1, -1];
    const fill = (line: Float64Array, y: number) => {
      for (let x = 0; x < width; x++) {
        const over = columns.share[x]!;
        line[x] = samples[y * row + columns.near[x]!]! * (1 - over) + samples[y * row + columns.far[x]!]! * over;
      }
    };
    for (let y = 0, to = n; y < height; y++) {
      const [near, far, share] = [lines.near[y]!, lines.far[y]!, lines.share[y]!];
      if (near === below) [upper, lower, above, below] = [lower, upper, below, -1];
      if (near !== above) fill(upper, (above = near));
      if (far !== below) fill(lower, (below = far));
      for (let x = 0; x < width; x++, to += count) out[to] = upper[x]! * (1 - share) + lower[x]! * share;
    }
  });
  return out;
}

/** The size and the parts of a picture, or nothing when it is of a kind that is not read. */
function readFrame(b: Uint8Array, at: number, end: number, progressive: boolean, most: number, by: Shrink): Frame | undefined {
  const [height, width, count] = [(b[at + 1]! << 8) | b[at + 2]!, (b[at + 3]! << 8) | b[at + 4]!, b[at + 5]!];
  if (b[at] !== 8 || !width || !height || !count || count > 4 || at + 6 + count * 3 > end) return undefined;
  const parts = Array.from({ length: count }, (_, i) => {
    const [id, sampling, table] = b.subarray(at + 6 + i * 3) as unknown as [number, number, number];
    return { id, h: sampling >> 4, v: sampling & 15, table };
  });
  if (parts.some(({ h, v }) => h < 1 || h > 4 || v < 1 || v > 4)) return undefined;
  const [h, v] = [Math.max(...parts.map((p) => p.h)), Math.max(...parts.map((p) => p.v))];
  /** Colours stored at half the size need less averaging, or none. */
  const sizeFor = (larger: number) => Math.min(8, (8 / by) * (Number.isInteger(Math.log2(larger)) ? larger : 1));
  const sized = parts.map((part) => ({
    ...part,
    wide: sizeFor(h / part.h),
    tall: sizeFor(v / part.v),
    across: Math.ceil((width * part.h) / h / 8),
    down: Math.ceil((height * part.v) / v / 8),
    stride: Math.ceil(width / (8 * h)) * part.h,
    rows: Math.ceil(height / (8 * v)) * part.v,
  }));
  // Two bytes for each coefficient that is kept, and one for each sample before and after it is stretched.
  const kept = progressive ? 128 : 0;
  if (sized.reduce((sum, part) => sum + part.stride * part.rows * (kept + part.wide * part.tall), (width * height * count) / by ** 2) > most)
    throw new TooMuchWork('The file unpacks to more than a browser can hold');
  const components = sized.map((part): Component => {
    const blocks = part.stride * part.rows;
    // What never comes, in a file that is cut off, stays grey.
    return {
      ...part,
      samples: new Uint8ClampedArray(blocks * part.wide * part.tall).fill(128),
      ...(progressive && { coefficients: new Int16Array(blocks * 64) }),
    };
  });
  return { width, height, by, progressive, h, v, components };
}

/**
 * Unpacks a picture. `transform` says whether its colours were changed to brightness and colour
 * differences, for a file that does not say so itself. Nothing comes back when it cannot be read;
 * one that stops early keeps what it has. With `by` each pixel is the average of so many each way, which
 * takes less time and memory than all of them; a last one that is not whole counts as one.
 */
export function jpeg(b: Uint8Array, start = 0, transform?: number, most = Infinity, by: Shrink = 1): Decoded | undefined {
  const quantities: (Uint16Array | undefined)[] = [];
  const [dc, ac]: [(Huffman | undefined)[], (Huffman | undefined)[]] = [[], []];
  let frame: Frame | undefined;
  let interval = 0;
  let scans = 0;
  let at = start;
  while (at < b.length && scans <= MOST_SCANS) {
    if (b[at] !== 0xff || b[at + 1] === 0 || b[at + 1] === 0xff) {
      at++;
      continue;
    }
    const mark = b[at + 1]!;
    at += 2;
    if (mark === 0xd9) break;
    if (mark === 1 || (mark >= 0xd0 && mark <= 0xd8)) continue;
    const end = Math.min(b.length, at + ((b[at]! << 8) | b[at + 1]!));
    at += 2;
    if (mark === 0xdb) {
      while (at < end) {
        const [wide, id] = [b[at]! >> 4, b[at]! & 15];
        const table = new Uint16Array(64);
        at++;
        for (let i = 0; i < 64; i++, at += wide ? 2 : 1) table[ORDER[i]!] = wide ? (b[at]! << 8) | b[at + 1]! : b[at]!;
        quantities[id] = table;
      }
    } else if (mark === 0xc4) {
      while (at + 17 <= end) {
        const [kind, id] = [b[at]! >> 4, b[at]! & 15];
        const counts = b.subarray(at + 1, at + 17);
        const total = counts.reduce((sum, n) => sum + n, 0);
        (kind ? ac : dc)[id] = huffman(counts, b.subarray(at + 17, Math.min(end, at + 17 + total)));
        at += 17 + total;
      }
    } else if (mark >= 0xc0 && mark <= 0xc2 && !frame) {
      frame = readFrame(b, at, end, mark === 0xc2, most, by);
      if (!frame) return undefined;
    } else if (mark === 0xdd) interval = (b[at]! << 8) | b[at + 1]!;
    else if (mark === 0xee && String.fromCharCode(...b.subarray(at, at + 5)) === 'Adobe') transform = b[at + 11];
    else if (mark === 0xda) {
      if (!frame) return undefined;
      const { components, progressive } = frame;
      const count = b[at]!;
      const parts = Array.from({ length: count }, (_, i) => {
        const [id, tables] = [b[at + 1 + i * 2], b[at + 2 + i * 2]!];
        const component = components.find((c) => c.id === id);
        return component && { component, dc: dc[tables >> 4], ac: ac[tables & 15] };
      }).filter((part) => part !== undefined);
      const [from, to, step] = [b[at + 1 + count * 2]!, b[at + 2 + count * 2]!, b[at + 3 + count * 2]!];
      scans++;
      at = end;
      for (const { component } of parts) component.steps ??= quantities[component.table];
      if (parts.length && (!progressive || (from <= to && to < 64)))
        at = readScan(b, end, frame, { parts, from, to, high: step >> 4, low: step & 15 }, interval);
      continue;
    }
    at = end;
  }
  if (!frame || !scans) return undefined;
  if (frame.progressive) finish(frame);
  const data = join(frame);
  const size = frame.components.length;
  if (size > 2 && (transform ?? (size === 3 ? 1 : 0))) recolor(data, size);
  return { data: new Uint8Array(data.buffer), end: at };
}

/** Where a bundler put this file, see `parts.ts`. */
export const address = import.meta.url;
