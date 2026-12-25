/** Matching the fonts of a design to those of this device, also where the browser needs a moment to find them. */
import { exactFont, fontOnDevice, lookOf, type DeviceFont } from './fonts.js';
import type { FontUse } from './scene.js';

/** What a browser can say about the fonts of its device. */
export interface DeviceShelf {
  /** Measures in a canvas of its own each time: one that asked for a font too early goes on without it. */
  measure(): (font: string) => number;
  /** Takes the font that has exactly this name on the device, and makes it known under that name. Fails when there is none, or not yet. */
  take(name: string): Promise<void>;
  /** Fonts are read only after a worker first asks for them. Until then the browser answers as if they were not there. */
  slow: boolean;
}

/** How long a slow browser is given, and how often it is asked. Most fonts that are there take 0.05 to 0.3 s. One that is not costs all of it. */
const TURN_MS = 20;
const WAIT_MS = 400;
/** Fonts that were waited for in vain. They are not waited for twice. */
const absent = new Set<string>();

/**
 * Makes the font files that the page gave known to the browser, for the fonts in `needed` alone. Text
 * that is drawn from its letter shapes has no use for them, and a font of 20 MB can cost a browser a
 * second to take in, or Firefox far more. One that the browser refuses is as good as missing.
 */
export async function giveFonts(
  used: readonly FontUse[],
  needed: ReadonlySet<number>,
  given: readonly ({ data: ArrayBuffer } | undefined)[],
  add: (name: string, data: ArrayBuffer) => Promise<void>,
): Promise<void> {
  await Promise.allSettled([...needed].map(async (i) => given[i] && add(used[i]!.name, given[i].data)));
}

/**
 * Looks for the fonts in `needed`, given by their place in `used`. A browser takes a few
 * milliseconds for each name, so a font that no text is left to is not looked for.
 */
export async function matchFonts(used: readonly FontUse[], needed: ReadonlySet<number>, shelf: DeviceShelf): Promise<DeviceFont[]> {
  const width = shelf.measure();
  const found = used.map((font, i): DeviceFont => (needed.has(i) ? fontOnDevice(font, width) : { look: lookOf(font.name, font.style) }));
  if (!shelf.slow) return found;
  let left = [...needed].filter((i) => !found[i]!.family && !absent.has(used[i]!.name));
  // By the clock and not by turns: with large fonts loaded, each time a browser is asked can take most of a second.
  const until = performance.now() + WAIT_MS;
  while (left.length && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, TURN_MS));
    // By its exact name a font can be there seconds before the family that the device lists it under.
    const taken = await Promise.allSettled(left.map((i) => shelf.take(used[i]!.name)));
    const now = shelf.measure();
    left.forEach((i, n) => (found[i] = taken[n]!.status === 'fulfilled' ? exactFont(used[i]!) : fontOnDevice(used[i]!, now)));
    left = left.filter((i) => !found[i]!.family);
  }
  for (const i of left) absent.add(used[i]!.name);
  return found;
}
