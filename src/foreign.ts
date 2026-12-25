/**
 * Art that Illustrator keeps as a piece of PDF among its own data, such as a freeform gradient: a
 * page with nothing but a shading on it. Only pieces that hold just that are read. Any other is
 * left for the caller to count.
 */
import { indexOfBytes, toLatin } from './bytes.js';
import { dictAt, numberOf, refTo } from './container.js';
import { inflateSync } from './ps/inflate.js';
import { patchMesh, triangleMesh, type Mesh } from './ps/meshes.js';
import { Arr, Dict, Str } from './ps/objects.js';
import { multiply, type Channels, type Matrix } from './scene.js';

/** Where a bundler put this file. */
export const address = import.meta.url;

export type Device = 'Gray' | 'RGB' | 'CMYK';
const SIZES: Record<Device, number> = { Gray: 1, RGB: 3, CMYK: 4 };

interface Part {
  dict: string;
  data: () => Uint8Array | undefined;
}

/** Every object of the piece by its number. */
function partsOf(b: Uint8Array): Map<number, Part> {
  const parts = new Map<number, Part>();
  for (let at = indexOfBytes(b, ' obj'); at >= 0; at = indexOfBytes(b, ' obj', at + 4)) {
    const id = /(?:^|[\r\n\s])(\d+) \d+$/.exec(toLatin(b.subarray(Math.max(0, at - 24), at)))?.[1];
    const text = toLatin(b.subarray(at + 4, at + 4096));
    const dict = /^\s*<</.test(text) ? dictAt(text, 0) : undefined;
    if (id === undefined || !dict) continue;
    const lead = text.indexOf('<<') + dict.length;
    const mark = /^\s*stream\r?\n/.exec(text.slice(lead, lead + 32));
    const from = at + 4 + lead + (mark?.[0].length ?? 0);
    const length = numberOf(dict, 'Length');
    parts.set(Number(id), {
      dict,
      data: () => {
        if (!mark || length === undefined || /\/DecodeParms/.test(dict)) return undefined;
        const kept = b.subarray(from, from + length);
        if (!/\/Filter/.test(dict)) return kept;
        return /\/Filter\s*\[?\s*\/FlateDecode\s*\]?\s*(?:\/|>>)/.test(dict) ? inflateSync(kept).data : undefined;
      },
    });
  }
  return parts;
}

const listed = (dict: string, key: string): number[] | undefined => new RegExp(`/${key}\\s*\\[([^\\]]*)\\]`).exec(dict)?.[1]?.trim().split(/\s+/).map(Number);

/** The meshes on the page of a piece of PDF, placed by `place`, or nothing when it holds anything else. */
export function foreignMeshes(pdf: Uint8Array, place: Matrix, color: (device: Device, v: readonly number[]) => Channels): Mesh[] | undefined {
  const parts = partsOf(pdf);
  const page = [...parts.values()].find(({ dict }) => /\/Type\s*\/Page\b/.test(dict))?.dict;
  const box = page ? listed(page, 'MediaBox') : undefined;
  const contents = page && parts.get(refTo(page, 'Contents') ?? -1)?.data();
  if (!page || !box || box.length < 4 || !contents) return undefined;
  const named = refTo(page, 'Resources');
  const resources = named === undefined ? page : (parts.get(named)?.dict ?? '');

  const shading = (name: string, ctm: Matrix): Mesh | undefined => {
    const part = parts.get(refTo(resources, name) ?? -1);
    const type = part && numberOf(part.dict, 'ShadingType');
    const device = part && (/\/ColorSpace\s*\/Device(Gray|RGB|CMYK)/.exec(part.dict)?.[1] as Device | undefined);
    const data = part?.data();
    if (!device || !data || !type || type < 4 || /\/Function\b/.test(part.dict)) return undefined;
    const dict = new Dict();
    dict.map.set('DataSource', new Str(data));
    for (const key of ['BitsPerCoordinate', 'BitsPerComponent', 'BitsPerFlag', 'VerticesPerRow']) dict.map.set(key, numberOf(part.dict, key) ?? 8);
    dict.map.set('Decode', new Arr(listed(part.dict, 'Decode') ?? []));
    const space = { size: SIZES[device], toInk: (v: readonly number[]) => color(device, v) };
    return type < 6 ? triangleMesh(dict, space, ctm, type as 4 | 5) : patchMesh(dict, space, ctm, type as 6 | 7);
  };

  const meshes: Mesh[] = [];
  const saved: Matrix[] = [];
  let ctm = multiply([1, 0, 0, 1, -box[0]!, -box[1]!], place);
  let held: string[] = [];
  for (const word of toLatin(contents).trim().split(/\s+/)) {
    if (/^[-+.\d/]/.test(word)) {
      held.push(word);
      continue;
    }
    if (word === 'q') saved.push(ctm);
    else if (word === 'Q') ctm = saved.pop() ?? ctm;
    else if (word === 'cm' && held.length === 6) ctm = multiply(held.map(Number) as unknown as Matrix, ctm);
    else if (word === 're') {
      // The edge of the page is the only cut that may be left out.
      const [x, y, width, height] = held.map(Number) as [number, number, number, number];
      if (x > box[0]! + 0.1 || y > box[1]! + 0.1 || x + width < box[2]! - 0.1 || y + height < box[3]! - 0.1) return undefined;
    } else if (word === 'sh') {
      const mesh = shading((held[0] ?? '').slice(1), ctm);
      if (!mesh) return undefined;
      meshes.push(mesh);
    } else if (!['W', 'W*', 'n', 'BX', 'EX'].includes(word)) return undefined;
    held = [];
  }
  return meshes.length ? meshes : undefined;
}
