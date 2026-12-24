import { Arr, Dict, File, Str, type PsValue } from './objects.js';

export type Fn = (input: readonly number[]) => number[];

export const numbersIn = (v: PsValue | undefined): number[] => (v instanceof Arr ? v.items.map(Number) : []);
const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(high, v));

export class BitReader {
  private at = 0;
  constructor(
    private readonly bytes: Uint8Array,
    start = 0,
  ) {
    this.at = start * 8;
  }
  get done(): boolean {
    return this.at >= this.bytes.length * 8;
  }
  read(bits: number): number {
    let v = 0;
    while (bits > 0) {
      const offset = this.at & 7;
      const take = Math.min(8 - offset, bits);
      v = v * 2 ** take + (((this.bytes[this.at >> 3] ?? 0) >> (8 - offset - take)) & ((1 << take) - 1));
      this.at += take;
      bits -= take;
    }
    return v;
  }
  align(): void {
    this.at = (this.at + 7) & ~7;
  }
}

export const bytesOf = (v: PsValue | undefined): Uint8Array => (v instanceof Str ? v.bytes : v instanceof File ? v.bytes.subarray(v.pos) : new Uint8Array(0));

/** A PostScript function dictionary (or one per output) as a plain function. */
export function toFunction(v: PsValue | undefined): Fn | undefined {
  if (v instanceof Arr) {
    const parts = v.items.map(toFunction);
    return parts.every((f) => f !== undefined) ? (x) => parts.flatMap((f) => f!(x)) : undefined;
  }
  if (!(v instanceof Dict)) return undefined;
  const domain = numbersIn(v.get('Domain'));
  const range = numbersIn(v.get('Range'));
  const inside = (x: readonly number[]) => x.map((a, i) => clamp(a, domain[i * 2] ?? 0, domain[i * 2 + 1] ?? 1));
  const bound = (y: number[]) => (range.length ? y.map((a, i) => clamp(a, range[i * 2], range[i * 2 + 1])) : y);

  switch (v.get('FunctionType')) {
    case 2: {
      const c0 = v.get('C0') ? numbersIn(v.get('C0')) : [0];
      const c1 = v.get('C1') ? numbersIn(v.get('C1')) : [1];
      const n = Number(v.get('N') ?? 1);
      return (x) => {
        const t = inside(x)[0]! ** n;
        return bound(c0.map((c, i) => c + t * (c1[i]! - c)));
      };
    }
    case 3: {
      const list = v.get('Functions');
      const parts = list instanceof Arr ? list.items.map(toFunction) : [];
      const bounds = numbersIn(v.get('Bounds'));
      const encode = numbersIn(v.get('Encode'));
      if (!parts.length || parts.some((f) => !f)) return undefined;
      return (x) => {
        const t = inside(x)[0]!;
        let k = 0;
        while (k < bounds.length && t >= bounds[k]!) k++;
        const low = k ? bounds[k - 1]! : domain[0]!;
        const high = bounds[k] ?? domain[1]!;
        const [e0, e1] = [encode[k * 2] ?? 0, encode[k * 2 + 1] ?? 1];
        return bound(parts[k]!([high === low ? e0 : e0 + ((t - low) / (high - low)) * (e1 - e0)]));
      };
    }
    case 0: {
      const size = numbersIn(v.get('Size'));
      const bits = Number(v.get('BitsPerSample') ?? 8);
      const outs = range.length / 2;
      const total = size.reduce((a, b) => a * b, 1) * outs;
      if (!outs || total > 5e6) return undefined;
      const reader = new BitReader(bytesOf(v.get('DataSource')));
      const top = 2 ** bits - 1;
      const samples = Float64Array.from({ length: total }, () => reader.read(bits) / top);
      const encode = v.get('Encode') ? numbersIn(v.get('Encode')) : size.flatMap((s) => [0, s - 1]);
      const decode = v.get('Decode') ? numbersIn(v.get('Decode')) : range;
      return (x) => {
        const at = inside(x).map((a, i) => {
          const [d0, d1] = [domain[i * 2]!, domain[i * 2 + 1]!];
          return clamp(encode[i * 2]! + ((a - d0) / (d1 - d0 || 1)) * (encode[i * 2 + 1]! - encode[i * 2]!), 0, size[i]! - 1);
        });
        const out = new Array<number>(outs).fill(0);
        for (let corner = 0; corner < 1 << size.length; corner++) {
          let weight = 1;
          let cell = 0;
          let step = 1;
          for (let i = 0; i < size.length; i++) {
            const low = Math.min(Math.floor(at[i]!), Math.max(0, size[i]! - 2));
            const part = at[i]! - low;
            const bit = (corner >> i) & 1;
            weight *= bit ? part : 1 - part;
            cell += Math.min(low + bit, size[i]! - 1) * step;
            step *= size[i]!;
          }
          if (weight) for (let k = 0; k < outs; k++) out[k]! += weight * samples[cell * outs + k]!;
        }
        return bound(out.map((s, k) => decode[k * 2]! + s * (decode[k * 2 + 1]! - decode[k * 2]!)));
      };
    }
    default:
      return undefined;
  }
}
