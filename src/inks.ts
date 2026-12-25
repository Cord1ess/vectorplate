/** Colours as the pages of `painter.ts` hold them: the light that each ink leaves, a byte each. */
import { lookUp, type ScreenColors } from './color.js';
import { mix } from './gradient.js';
import type { Channels, GradientStop, Paint, SpotInk, Tone } from './scene.js';
import { mixed } from './spots.js';

/** What a page holds: the four press inks, screen colours of an RGB document, finished screen colours, or three named inks, by their place. */
export type PageKind = 'ink' | 'rgb' | 'screen' | number;

export const PAPER = 0xffffffff;
/** Art of a mask starts closed on this: no light in any colour, and black out of the way. */
export const CLOSED = 0xff000000;

/** Steps that a blend between colours is worked out in, as `fill` in `kernel/paint.ts` counts them. */
export const RAMP = 1024;
export interface Ramp {
  colors: Uint32Array;
  /** How opaque each step is, by which its colour is then multiplied. Left out when all are solid. */
  veil?: Uint32Array;
  /** The steps of one for a page in screen colours are still inks, which the kernel turns into those. */
  raw?: true;
}
/** So many blends are turned into screen colours here, for which the press need not work out all of its colours. More are quicker in the kernel. */
const FEW = 12;

const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
const packed = (a: number, b: number, c: number, d: number) => (a | (b << 8) | (c << 16) | (d << 24)) >>> 0;

type Stops = readonly GradientStop[];

export class Inks {
  private readonly ramps = new WeakMap<Paint, Map<PageKind, Ramp>>();
  /** The screen colours that inks were found to have. */
  private readonly seen = new Map<number, number>();
  private blends = 0;

  /** `press`: the screen colours of the document's press. */
  constructor(
    private readonly spots: readonly SpotInk[],
    private readonly press: ScreenColors,
  ) {}

  /** The light of a colour on a page. */
  light(tone: Tone, kind: PageKind): number {
    if (typeof kind !== 'number') {
      const [c, m, y, k] = kind === 'screen' ? mixed(tone, this.spots) : tone.color;
      if (kind === 'rgb') return packed(byte(c), byte(m), byte(y), 255);
      const light = packed(byte(1 - c), byte(1 - m), byte(1 - y), byte(1 - k));
      return kind === 'screen' ? this.screen(light) : light;
    }
    const light = [255, 255, 255];
    for (const [ink, amount] of tone.spots ?? []) if (Math.floor(ink / 3) === kind) light[ink % 3] = byte(1 - amount);
    return packed(light[0]!, light[1]!, light[2]!, 255);
  }

  /** The screen colour of what a page of ink holds. */
  private screen(light: number): number {
    let color = this.seen.get(light);
    if (color === undefined) this.seen.set(light, (color = this.looked(light)));
    return color;
  }
  private looked(light: number): number {
    const inks = [0, 8, 16, 24].map((at) => 1 - ((light >>> at) & 255) / 255) as unknown as Channels;
    return packed(...lookUp(this.press.near(inks), inks), 255);
  }

  /** The steps of a blend. */
  ramp(paint: Exclude<Paint, { kind: 'solid' }>, kind: PageKind): Ramp {
    let known = this.ramps.get(paint);
    if (!known) this.ramps.set(paint, (known = new Map()));
    let ramp = known.get(kind);
    if (!ramp) known.set(kind, (ramp = this.steps(paint.stops, kind)));
    return ramp;
  }

  private steps(stops: Stops, kind: PageKind): Ramp {
    const colors = new Uint32Array(RAMP);
    const veil = stops.some((stop) => stop.alpha < 1) ? new Uint32Array(RAMP) : undefined;
    // Named inks do not mix evenly into press inks, so each step is mixed for itself.
    const uneven = kind === 'screen' && stops.some((stop) => stop.spots?.length);
    const page = kind === 'screen' ? 'ink' : kind;
    const lights = stops.map((stop) => this.light(stop, page));
    let next = 0;
    for (let i = 0; i < RAMP; i++) {
      const t = i / (RAMP - 1);
      while (next < stops.length && stops[next]!.at <= t) next++;
      const [a, b] = [Math.max(0, next - 1), Math.min(stops.length - 1, next)];
      const [from, to] = [stops[a]!, stops[b]!];
      const part = to.at > from.at ? Math.max(0, Math.min(1, (t - from.at) / (to.at - from.at))) : 0;
      const alpha = from.alpha + (to.alpha - from.alpha) * part;
      let color = lights[a]!;
      if (uneven) color = this.light({ color: mixed(mix(from, to, part), this.spots) }, 'ink');
      else if (part > 0 || alpha < 1) {
        const other = lights[b]!;
        const at = (shift: number) => {
          const v = (color >>> shift) & 255;
          return Math.round((v + (((other >>> shift) & 255) - v) * part) * alpha);
        };
        color = packed(at(0), at(8), at(16), at(24));
      }
      colors[i] = color;
      if (veil) veil[i] = byte(alpha) * 0x01010101;
    }
    if (kind !== 'screen') return { colors, ...(veil && { veil }) };
    if (++this.blends > FEW) return { colors, raw: true };
    let last = 0;
    return { colors: colors.map((light, i) => (last = i && light === colors[i - 1] ? last : this.looked(light))) };
  }
}
