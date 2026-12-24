import type { Channels } from '../scene.js';
import { BitReader } from './functions.js';
import { screenOf, type Space } from './spaces.js';

export interface Picture {
  samples: Uint8Array;
  channels: 1 | 3 | 4;
  alpha: boolean;
  hard?: boolean;
}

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

/** Turns packed image data into plain 8-bit samples: CMYK, or RGB when the picture's colours are screen colours. */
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
  const channels = space.screen ? 3 : 4;
  const samples = new Uint8Array(width * height * channels);
  const put = (at: number, ink: Channels) => {
    for (let c = 0; c < channels; c++) samples[at + c] = Math.round(ink[c]! * 255);
  };
  const colour = space.screen ? (v: readonly number[]) => screenOf(space.toInk(v)) : space.toInk;
  // One component has few possible values: work each out once.
  const table = comps === 1 && bits <= 8 ? Array.from({ length: top + 1 }, (_, v) => colour([map(v, 0)])) : undefined;
  const known = new Map<number, Channels>();
  const v = new Array<number>(comps);
  for (let y = 0, at = 0; y < height; y++) {
    const reader = new BitReader(data, y * row);
    // Whole bytes need no counting of bits.
    let byte = y * row;
    const next = bits === 8 ? () => data[byte++] ?? 0 : () => reader.read(bits);
    for (let x = 0; x < width; x++, at += channels) {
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
      let ink = known.get(key);
      if (!ink) {
        ink = colour(v);
        if (known.size < 1 << 16) known.set(key, ink);
      }
      put(at, ink);
    }
  }
  return { samples, channels, alpha: false };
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
  const n = picture.channels;
  const samples = new Uint8Array(alpha.length * (n + 1));
  for (let i = 0, from = 0, to = 0; i < alpha.length; i++) {
    for (let c = 0; c < n; c++) samples[to++] = picture.samples[from++]!;
    samples[to++] = alpha[i]!;
  }
  return { samples, channels: n, alpha: true };
}

/** A one-bit stencil painted in one colour: four inks, or red, green and blue. `paints` is the bit value that leaves the colour. */
export function stencil(data: Uint8Array, width: number, height: number, color: Channels | readonly [number, number, number], paints: 0 | 1): Picture {
  const channels = color.length;
  const samples = new Uint8Array(width * height * (channels + 1));
  const ink = color.map((v) => Math.round(v * 255));
  const row = Math.ceil(width / 8);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += channels + 1) {
      const bit = ((data[y * row + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
      for (let c = 0; c < channels; c++) samples[at + c] = ink[c]!;
      samples[at + channels] = bit === paints ? 255 : 0;
    }
  }
  return { samples, channels, alpha: true, hard: true };
}
