import { rgbToCmyk } from '../color.js';
import type { Channels, Tone, Unsupported } from '../scene.js';
import { onEveryPlate, SpotList } from '../spots.js';
import type { Interpreter } from './interpreter.js';
import { Arr, Dict, keyOf, isProc, Name, Str, type PsValue } from './objects.js';

/** Which kinds of colour a program used, to decide whether the document is CMYK or RGB. */
export interface Usage {
  cmyk: boolean;
  rgb: boolean;
}

export interface Space {
  kind: 'color' | 'pattern' | 'indexed';
  size: number;
  start: number[];
  /** Exact ink amounts; a screen colour is kept as its plain ink form until the end, which `screenOf` undoes. */
  toInk: (v: readonly number[]) => Channels;
  /** Its colours are screen colours. */
  screen?: true;
  /** For named inks other than the four press inks: the same colour with each on its own plate. */
  toTone?: (v: readonly number[]) => Tone;
  base?: Space;
  high?: number;
}

const INKS: Record<string, Channels> = {
  Cyan: [1, 0, 0, 0],
  Magenta: [0, 1, 0, 0],
  Yellow: [0, 0, 1, 0],
  Black: [0, 0, 0, 1],
  None: [0, 0, 0, 0],
};
const unit = (v: number | undefined) => Math.max(0, Math.min(1, v ?? 0));

/** The screen colour that a plain ink form stands for. */
export const screenOf = ([c, m, y, k]: Channels): Channels => [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k), 0];

export class Spaces {
  readonly usage: Usage = { cmyk: false, rgb: false };
  readonly spots = new SpotList();
  /**
   * The colours that were given as screen colours, and the meshes made of them. A document that also
   * uses press colours turns them into inks at the end, as its press is asked for them. Greys are
   * not among them: they stay on the black plate.
   */
  readonly screen = new WeakSet<object>();
  readonly gray: Space = { kind: 'color', size: 1, start: [0], toInk: ([g]) => [0, 0, 0, 1 - unit(g)] };
  readonly rgb: Space = {
    kind: 'color',
    size: 3,
    start: [0, 0, 0],
    screen: true,
    toInk: ([r, g, b]) => {
      const [x, y, z] = [unit(r), unit(g), unit(b)];
      const ink = rgbToCmyk(x, y, z);
      if (x !== y || y !== z) {
        this.usage.rgb = true;
        this.screen.add(ink);
      }
      return ink;
    },
  };
  readonly cmyk: Space = {
    kind: 'color',
    size: 4,
    start: [0, 0, 0, 1],
    toInk: ([c, m, y, k]) => {
      this.usage.cmyk = true;
      return [unit(c), unit(m), unit(y), unit(k)];
    },
  };

  constructor(
    private readonly ps: Interpreter,
    private readonly warn: (kind: Unsupported) => void,
  ) {}

  bySize = (n: number): Space => (n === 1 ? this.gray : n === 3 ? this.rgb : this.cmyk);

  read(v: PsValue): Space {
    const [head, ...rest] = v instanceof Arr ? v.items : [v];
    const name = head instanceof Name ? head.text : '';
    switch (name) {
      case 'DeviceGray':
      case 'CIEBasedA':
        return this.gray;
      case 'DeviceRGB':
      case 'CIEBasedABC':
      case 'CIEBasedDEF':
        return this.rgb;
      case 'DeviceCMYK':
      case 'CIEBasedDEFG':
        return this.cmyk;
      case 'ICCBased': {
        const dict = rest[0];
        return this.bySize(dict instanceof Dict ? Number(dict.get('N') ?? 4) : 4);
      }
      case 'Pattern':
        return { kind: 'pattern', size: 0, start: [], toInk: () => [0, 0, 0, 0.2], ...(rest[0] && { base: this.read(rest[0]) }) };
      case 'Indexed':
        return this.indexed(rest);
      case 'Separation':
      case 'DeviceN':
        return this.named(rest);
      default:
        return this.gray;
    }
  }

  private indexed([baseValue = null, high = 0, table = null]: PsValue[]): Space {
    const base = this.read(baseValue);
    const entries = Array.from({ length: Number(high) + 1 }, (_, i): Channels => {
      let comps: number[];
      if (table instanceof Str) comps = Array.from(table.bytes.subarray(i * base.size, (i + 1) * base.size), (b) => b / 255);
      else {
        this.ps.push(i);
        this.ps.exec(table);
        comps = this.ps.numbers(base.size);
      }
      return base.toInk(comps);
    });
    return {
      kind: 'indexed',
      size: 1,
      start: [0],
      base,
      high: Number(high),
      ...(base.screen && { screen: true as const }),
      toInk: ([i]) => entries[Math.max(0, Math.min(entries.length - 1, Math.round(i ?? 0)))]!,
    };
  }

  /** Spot and multi-ink colours: press inks are taken as they are, others through the file's own recipe. */
  private named([names = null, alternate = null, tint = null]: PsValue[]): Space {
    const list = names instanceof Arr ? names.items.map((n) => String(keyOf(n))) : [String(keyOf(names))];
    const known = list.map((n) => INKS[n]);
    const shape = { kind: 'color', size: list.length, start: list.map(() => 1) } as const;
    if (known.every((k) => k !== undefined)) {
      return {
        ...shape,
        toInk: (v) => {
          this.usage.cmyk = true;
          const sum = [0, 0, 0, 0];
          known.forEach((ink, i) => ink!.forEach((a, c) => (sum[c]! += a * unit(v[i]))));
          return sum.map(unit) as unknown as Channels;
        },
      };
    }
    this.usage.cmyk = true;
    const base = this.read(alternate);
    const toInk = (v: readonly number[]): Channels => {
      if (!isProc(tint)) return base.toInk(base.start);
      this.ps.push(...v);
      this.ps.exec(tint);
      return base.toInk(this.ps.numbers(base.size));
    };
    const alone = (i: number) => toInk(list.map((_, j) => (j === i ? 1 : 0)));
    const toTone = (v: readonly number[]): Tone => {
      if (list.length === 1 && onEveryPlate(list[0]!)) return this.spots.everyPlate(unit(v[0]));
      const color = [0, 0, 0, 0];
      const spots: [number, number][] = [];
      for (const [i, name] of list.entries()) {
        const amount = unit(v[i]);
        const plate = known[i] ? undefined : this.spots.use(name, () => alone(i));
        if (known[i]) known[i].forEach((a, c) => (color[c] = unit(color[c]! + a * amount)));
        else if (plate !== undefined) spots.push([plate, amount]);
        else {
          // No plate left for this ink: the whole colour falls back to the file's recipe.
          this.warn('named-ink');
          return { color: toInk(v) };
        }
      }
      return { color: color as unknown as Channels, spots };
    };
    return { ...shape, toInk, toTone };
  }
}
