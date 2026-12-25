/** How the numbers lie that the grid of a mesh's patch is worked out from, and those of the grid. `kernel/paint.ts` goes by the same. */
import { SLOPES_SIZE } from './meshflow.js';

/** The most pieces a patch's side is painted in. */
export const FINEST = 128;
/** Numbers kept for a corner of the grid: x, y, four colours and how opaque. */
export const CELL = 7;
export const GRID = (FINEST + 1) * (FINEST + 1) * CELL;
/**
 * What it is worked out from, in this order: the twelve points, the four sides, the four inks and
 * the opacity of each corner in turn, and the slopes.
 */
export const SIDES = 24;
export const VALUES = SIDES + (FINEST + 1) * 8;
export const SLOPES = VALUES + 20;
export const WORK = SLOPES + SLOPES_SIZE;
