/** Stands in for `parts.ts` in the package: loads each part from its own file. */
import { DesignError } from './errors.js';
import type { PartAddresses } from './protocol.js';

type Part = keyof PartAddresses;
/** `import()` of an address known only now, in a form that no bundler tries to follow. The build fills it in. */
declare const importFrom: (address: string) => Promise<never>;

let addresses: PartAddresses | undefined;
let ask: ((part: Part) => void) | undefined;
const asked = new Map<Part, (address?: string) => void>();
const parts = new Map<Part, Promise<never>>();

export function placeParts(at?: PartAddresses, askFor?: (part: Part) => void): void {
  addresses = at;
  ask = askFor;
}
export const partFound = (part: Part, address?: string): void => asked.get(part)?.(address);

async function load(part: Part): Promise<never> {
  try {
    return await importFrom(addresses![part]);
  } catch {
    // Some bundlers leave the file behind. The page then finds where they put it.
    const address = await new Promise<string | undefined>((answer) => {
      asked.set(part, answer);
      ask!(part);
    });
    if (address) return importFrom(address);
    throw new DesignError('A file of the viewer is missing on this site', 'no-worker');
  }
}
/** One that failed is tried again for the next design. */
function once(part: Part): Promise<never> {
  if (!parts.has(part)) parts.set(part, load(part));
  return parts.get(part)!.catch((error: unknown) => {
    parts.delete(part);
    throw error;
  });
}
export const epsPart = (): Promise<typeof import('./eps.js')> => once('eps');
export const loopsPart = (): Promise<typeof import('./loops.js')> => once('loops');
export const linkedPart = (): Promise<typeof import('./linked.js')> => once('linked');
export const foreignPart = (): Promise<typeof import('./foreign.js')> => once('foreign');
export const jpegPart = (): Promise<typeof import('./ps/jpeg.js')> => once('jpeg');
