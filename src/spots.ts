/** Named inks: the plates a design prints on besides cyan, magenta, yellow and black. */
import { SLOPES_SIZE } from './meshflow.js';
import { PATCH_SIZE, type Channels, type MeshNode, type Paint, type SpotInk, type Tone } from './scene.js';

/** Plates share canvases three at a time; a design with more named inks has the rest mixed from the press inks. */
const MAX_SPOTS = 12;
/** The most canvases of three named inks. */
export const CANVASES = MAX_SPOTS / 3;

/** Names that mean every plate at once, as registration marks use. */
const EVERY_PLATE = new Set(['All', '[Registration]', 'Registration']);
export const onEveryPlate = (name: string): boolean => EVERY_PLATE.has(name);

/** The named inks a document turns out to use, in the order they first appear. */
export class SpotList {
  readonly spots: SpotInk[] = [];
  private readonly everywhere: { spots: [number, number][]; amount: number }[] = [];

  /** The place of a named ink among the plates, or nothing when every plate is taken. */
  use(name: string, looksLike: () => Channels): number | undefined {
    const known = this.spots.findIndex((ink) => ink.name === name);
    if (known >= 0) return known;
    return this.spots.length < MAX_SPOTS ? this.spots.push({ name, looksLike: looksLike() }) - 1 : undefined;
  }

  /** A colour on every plate. The named inks join it in `finish`, once all of them are known. */
  everyPlate(amount: number): Tone {
    const spots: [number, number][] = [];
    this.everywhere.push({ spots, amount });
    return { color: [amount, amount, amount, amount], spots };
  }

  finish(): SpotInk[] {
    for (const { spots, amount } of this.everywhere) this.spots.forEach((_, i) => spots.push([i, amount]));
    return this.spots;
  }
}

/**
 * How much of one press ink shows where two layers that each stand for some of it lie over each
 * other: the second covers its share of what the first left bare. Illustrator mixes named inks
 * this way in the PostScript it writes.
 */
export const laidOver = (under: number, over: number): number => under + over - under * over;

/** The same colour mixed from the press inks alone, for where named inks have no plate. */
export function mixed(tone: Tone, spots: readonly SpotInk[]): Channels {
  if (!tone.spots?.length) return tone.color;
  const sum = tone.color.map((v) => Math.min(1, v));
  for (const [ink, amount] of tone.spots) spots[ink]?.looksLike.forEach((v, c) => (sum[c] = laidOver(sum[c]!, v * amount)));
  return sum as unknown as Channels;
}

export const usesSpots = (paint: Paint): boolean => (paint.kind === 'solid' ? [paint] : paint.stops).some((tone) => tone.spots?.length);

export function mixedPaint(paint: Paint, spots: readonly SpotInk[]): Paint {
  if (paint.kind === 'solid') return { kind: 'solid', color: mixed(paint, spots) };
  return { ...paint, stops: paint.stops.map(({ at, alpha, ...tone }) => ({ at, alpha, color: mixed(tone, spots) })) };
}

/** The same mesh mixed from the press inks alone. */
export function mixedMesh({ named = [], ...mesh }: MeshNode, spots: readonly SpotInk[]): MeshNode {
  const patches = mesh.patches.slice();
  const count = patches.length / PATCH_SIZE;
  const slopes = named.some((part) => part.slopes) ? (mesh.slopes?.slice() ?? new Float32Array(count * SLOPES_SIZE)) : mesh.slopes;
  for (const part of named) {
    spots.slice(part.canvas * 3, part.canvas * 3 + 3).forEach(({ looksLike }, ink) =>
      looksLike.forEach((v, c) => {
        // The colours of the four corners end each patch.
        for (let patch = PATCH_SIZE - 16; patch < patches.length; patch += PATCH_SIZE)
          for (let i = patch; i < patch + 16; i += 4) patches[i + c] = laidOver(patches[i + c]!, v * part.patches[i + ink]!);
        // In the slopes the opacity follows each four inks.
        if (part.slopes) for (let i = 0; i < slopes!.length; i += 5) slopes![i + c]! += v * part.slopes[i + ink]!;
      }),
    );
  }
  return { ...mesh, patches, ...(slopes && { slopes }) };
}
