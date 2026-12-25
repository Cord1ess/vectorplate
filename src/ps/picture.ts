import type { ImageNode, Tone } from '../scene.js';
import { BitReader } from './functions.js';
import { screenOf, type Space } from './spaces.js';

export type Picture = Pick<ImageNode, 'samples' | 'channels' | 'alpha' | 'sheer' | 'hard' | 'tint' | 'named'>;

/** Bytes one row takes; rows start on a whole byte. */
export const rowBytes = (width: number, bits: number, comps: number) => Math.ceil((width * bits * comps) / 8);

/**
 * A picture that keeps each ink in a plane of its own, as rows that hold every ink of each pixel in
 * turn, eight bits a sample. Samples of fewer or more bits are brought to eight.
 */
export function weave(planes: readonly Uint8Array[], width: number, height: number, bits: number): Uint8Array {
  const comps = planes.length;
  const out = new Uint8Array(width * height * comps);
  const top = 2 ** bits - 1;
  const row = rowBytes(width, bits, 1);
  planes.forEach((plane, c) => {
    if (bits === 8) for (let i = 0, at = c; i < width * height; i++, at += comps) out[at] = plane[i]!;
    else {
      for (let y = 0, at = c; y < height; y++) {
        const reader = new BitReader(plane, y * row);
        for (let x = 0; x < width; x++, at += comps) out[at] = Math.round((reader.read(bits) / top) * 255);
      }
    }
  });
  return out;
}

/** Turns packed image data into plain 8-bit samples: CMYK, or RGB when the picture's colours are screen colours. A named ink goes apart, or is what a grey picture is in tints of. */
export function unpack(
  data: Uint8Array,
  width: number,
  height: number,
  bits: number,
  space: Space,
  decode: readonly number[],
  device: { readonly rgb: Space; readonly cmyk: Space },
): Picture {
  const comps = space.size;
  const top = 2 ** bits - 1;
  const row = rowBytes(width, bits, comps);
  const map = (raw: number, i: number) => {
    const [d0, d1] = [decode[i * 2] ?? 0, decode[i * 2 + 1] ?? (space.kind === 'indexed' ? top : 1)];
    return d0 + (raw / top) * (d1 - d0);
  };
  const straight = Array.from({ length: comps }, (_, i) => map(0, i) === 0 && map(top, i) === 1).every(Boolean);
  // Samples that are already what is kept are copied as they are. RGB pixels stay RGB: the renderer turns them into inks.
  if ((space === device.rgb || space === device.cmyk) && bits === 8 && straight) {
    // Asking for one colour tells the space that it is used.
    space.toInk([1, 0, 0, 0]);
    const samples = new Uint8Array(width * height * comps);
    samples.set(data.subarray(0, samples.length));
    return { samples, channels: space === device.rgb ? 3 : 4, alpha: false };
  }
  /** What gives the samples of a row one after the other. Whole bytes need no counting of bits. */
  const samplesOf = (y: number): (() => number) => {
    let byte = y * row;
    if (bits === 8) return () => data[byte++] ?? 0;
    const reader = new BitReader(data, byte);
    return () => reader.read(bits);
  };
  const tint = space.tints?.full();
  if (space.tints && tint?.spots) {
    const { share } = space.tints;
    const light = (raw: number) => Math.round(255 * (1 - share([map(raw, 0)])));
    const lights = bits <= 8 ? Uint8Array.from({ length: top + 1 }, (_, raw) => light(raw)) : undefined;
    const samples = new Uint8Array(width * height);
    for (let y = 0, at = 0; y < height; y++) {
      const next = samplesOf(y);
      for (let x = 0; x < width; x++) samples[at++] = lights ? lights[next()]! : light(next());
    }
    return { samples, channels: 1, alpha: false, tint };
  }
  const pixels = width * height;
  const channels = space.screen ? 3 : 4;
  const samples = new Uint8Array(pixels * channels);
  const named: Record<number, Uint8Array> = {};
  let pressed = false;
  const put = (pixel: number, { color, spots }: Tone) => {
    for (let c = 0; c < channels; c++) if ((samples[pixel * channels + c] = Math.round(color[c]! * 255))) pressed = true;
    for (const [ink, amount] of spots ?? []) {
      const three = (named[Math.floor(ink / 3)] ??= new Uint8Array(pixels * 3).fill(255));
      three[pixel * 3 + (ink % 3)] = Math.round(255 * (1 - amount));
    }
  };
  const colour = (v: readonly number[]): Tone => space.toTone?.(v) ?? { color: space.screen ? screenOf(space.toInk(v)) : space.toInk(v) };
  // One component has few possible values: work each out once.
  const table = comps === 1 && bits <= 8 ? Array.from({ length: top + 1 }, (_, v) => colour([map(v, 0)])) : undefined;
  const known = new Map<number, Tone>();
  /** All samples of a pixel make one number, as long as that can be told from every other. */
  const told = comps * bits <= 52;
  const v = new Array<number>(comps);
  for (let y = 0, at = 0; y < height; y++) {
    const next = samplesOf(y);
    for (let x = 0; x < width; x++, at++) {
      if (table) {
        put(at, table[next()]!);
        continue;
      }
      let key = 0;
      for (let i = 0; i < comps; i++) {
        const raw = next();
        key = key * (top + 1) + raw;
        v[i] = map(raw, i);
      }
      let tone = told ? known.get(key) : undefined;
      if (!tone) {
        tone = colour(v);
        if (told && known.size < 1 << 16) known.set(key, tone);
      }
      put(at, tone);
    }
  }
  if (!Object.keys(named).length) return { samples, channels, alpha: false };
  // Without press inks one white channel says as much as four empty ones.
  return pressed ? { samples, channels, alpha: false, named } : { samples: new Uint8Array(pixels).fill(255), channels: 1, alpha: false, named };
}

/** One byte a pixel, 255 where the picture shows: everywhere but in pixels of one colour, or of a range of colours, as the file writes them. */
export function keyed(data: Uint8Array, width: number, height: number, bits: number, comps: number, key: readonly number[]): Uint8Array {
  const ranges = key.length === comps ? key.flatMap((v) => [v, v]) : key;
  const alpha = new Uint8Array(width * height);
  const row = rowBytes(width, bits, comps);
  for (let y = 0, at = 0; y < height; y++) {
    const reader = new BitReader(data, y * row);
    for (let x = 0; x < width; x++, at++) {
      let hidden = true;
      for (let c = 0; c < comps; c++) {
        const v = reader.read(bits);
        if (v < ranges[c * 2]! || v > ranges[c * 2 + 1]!) hidden = false;
      }
      alpha[at] = hidden ? 0 : 255;
    }
  }
  return alpha;
}

/** One byte a pixel from a mask of one bit a sample, which may have a size of its own. `shows`: the bit that lets the picture through. */
export function cutOut(mask: Uint8Array, maskWidth: number, maskHeight: number, shows: 0 | 1, width: number, height: number): Uint8Array {
  const alpha = new Uint8Array(width * height);
  const row = Math.ceil(maskWidth / 8);
  for (let y = 0, at = 0; y < height; y++) {
    const my = Math.min(maskHeight - 1, Math.floor(((y + 0.5) * maskHeight) / height));
    for (let x = 0; x < width; x++, at++) {
      const mx = Math.min(maskWidth - 1, Math.floor(((x + 0.5) * maskWidth) / width));
      const bit = ((mask[my * row + (mx >> 3)] ?? 0) >> (7 - (mx & 7))) & 1;
      alpha[at] = bit === shows ? 255 : 0;
    }
  }
  return alpha;
}

/**
 * Takes apart a picture that brings its mask in the same data: a mask sample before each pixel (1),
 * or rows of mask between rows of picture (2). The picture comes back with eight bits a sample,
 * the mask with one.
 */
export function unweaveMask(
  data: Uint8Array,
  kind: 1 | 2,
  [width, height, bits, comps]: readonly [number, number, number, number],
  [maskWidth, maskHeight]: readonly [number, number],
): { data: Uint8Array; mask: Uint8Array } {
  const top = 2 ** bits - 1;
  const out = new Uint8Array(width * height * comps);
  const maskRow = Math.ceil(maskWidth / 8);
  const mask = new Uint8Array(maskRow * maskHeight);
  if (kind === 1) {
    const row = rowBytes(width, bits, comps + 1);
    for (let y = 0, at = 0; y < height; y++) {
      const reader = new BitReader(data, y * row);
      for (let x = 0; x < width; x++) {
        if (reader.read(bits)) mask[y * maskRow + (x >> 3)]! |= 128 >> (x & 7);
        for (let c = 0; c < comps; c++) out[at++] = Math.round((reader.read(bits) / top) * 255);
      }
    }
    return { data: out, mask };
  }
  // The taller of the two gives several rows for each row of the other.
  const [maskRows, rows] = maskHeight >= height ? [Math.round(maskHeight / height), 1] : [1, Math.round(height / maskHeight)];
  const row = rowBytes(width, bits, comps);
  for (let from = 0, my = 0, y = 0, at = 0; y < height || my < maskHeight;) {
    for (let i = 0; i < maskRows && my < maskHeight; i++, my++, from += maskRow) mask.set(data.subarray(from, from + maskRow), my * maskRow);
    for (let i = 0; i < rows && y < height; i++, y++, from += row) {
      const reader = new BitReader(data, from);
      for (let n = 0; n < width * comps; n++) out[at++] = Math.round((reader.read(bits) / top) * 255);
    }
  }
  return { data: out, mask };
}

/** The same picture, showing only where `alpha` lets it. */
export function masked(picture: Picture, alpha: Uint8Array): Picture {
  // Each canvas of a picture with named inks needs it, so there it stays apart.
  if (picture.named) return { ...picture, sheer: alpha, alpha: true };
  const n = picture.channels;
  const samples = new Uint8Array(alpha.length * (n + 1));
  for (let i = 0, from = 0, to = 0; i < alpha.length; i++) {
    for (let c = 0; c < n; c++) samples[to++] = picture.samples[from++]!;
    samples[to++] = alpha[i]!;
  }
  return { ...picture, samples, alpha: true };
}

/** A one-bit stencil painted in one colour. `paints` is the bit value that leaves the colour. */
export function stencil(data: Uint8Array, width: number, height: number, tint: Tone, paints: 0 | 1): Picture {
  // All of the colour in every pixel, and how much of each one shows.
  const samples = new Uint8Array(width * height * 2);
  const row = Math.ceil(width / 8);
  for (let y = 0, at = 1; y < height; y++) {
    for (let x = 0; x < width; x++, at += 2) {
      const bit = ((data[y * row + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
      if (bit === paints) samples[at] = 255;
    }
  }
  return { samples, channels: 1, alpha: true, hard: true, tint };
}
