/**
 * The parts of the engine that most designs never need. In the package each is a file of its own,
 * and `partsapart.ts` stands in for this module.
 */
import type { PartAddresses } from './protocol.js';

/** Reads PostScript: an EPS without Illustrator's data, and the printable part of one that has it. */
export const epsPart = () => import('./eps.js');
/** What does the kernel's work on sites that forbid WebAssembly. */
export const loopsPart = () => import('./loops.js');
/** Finds the whole of the pictures a design links to. */
export const linkedPart = () => import('./linked.js');
/** Reads freeform gradients, which Illustrator keeps as pieces of PDF. */
export const foreignPart = () => import('./foreign.js');
/** The decoder for JPEG pictures. */
export const jpegPart = () => import('./ps/jpeg.js');

/** Tells where the parts are, and how to ask the page for the address of one that is not there. */
export function placeParts(_at?: PartAddresses, _ask?: (part: keyof PartAddresses) => void): void {}
/** What the page answered. */
export function partFound(_part: keyof PartAddresses, _address?: string): void {}
