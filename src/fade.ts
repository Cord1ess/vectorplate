import { between, mix } from './gradient.js';
import type { Geometry, GradientStop, Mask, Node, PathNode } from './scene.js';

/**
 * Illustrator stores a blend that fades out as the blend with an opacity mask on it: the
 * same outline again, filled with a grey blend in the same place, light where the colour
 * shows. Found here, the mask becomes see-through stops of the blend itself, which draws in
 * one go where a mask takes canvases of its own. True when the mask was taken in this way.
 */
export function fadeBy(owner: Node, mask: Mask, geometry: Geometry, rgb: boolean): boolean {
  const path = fading(owner);
  const art = maskArt(mask);
  const [fill, grey] = [path?.fill, art?.fill];
  if (!path || !art || !fill || !grey || fill.kind === 'solid' || grey.kind === 'solid') return false;
  if (path.evenOdd !== art.evenOdd || !geometry.same(path.outlines, art.outlines)) return false;
  const focus = fill.kind === 'radial' && grey.kind === 'radial' ? near(fill.focus, grey.focus) : fill.kind === grey.kind;
  if (!focus || !near(fill.matrix, grey.matrix) || fill.stops.length !== grey.stops.length) return false;
  const lights: number[] = [];
  for (const [i, stop] of grey.stops.entries()) {
    const light = lightOf(stop, rgb);
    if (light === undefined || !near([stop.at], [fill.stops[i]!.at])) return false;
    lights.push(light);
  }
  path.fill = { ...fill, stops: faded(fill.stops, lights) };
  return true;
}

const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 1e-6 * Math.max(1, Math.abs(v)));

/** The one filled outline that a mask on `owner` covers, when letting it show through is all the mask can do. */
function fading(owner: Node): PathNode | undefined {
  let node = owner;
  if (node.type === 'group') {
    const only = node.children[0];
    // Shared art is left as it is: a fade in one place it is used would show in all of them.
    if (!only || node.children.length > 1 || node.clip || node.matrix || node.opacity !== 1 || node.blend !== 'source-over') return undefined;
    // Alone in a group that keeps to itself an object blends with nothing, which it would not outside one.
    if (node.isolated && only.blend !== 'source-over') return undefined;
    node = only;
  }
  return node.type === 'path' && !node.stroke && !node.mask ? node : undefined;
}

/** The one filled outline that is all of a mask's art, laid plainly on the mask's own ground. */
function maskArt(mask: Mask): PathNode | undefined {
  let node = mask.nodes[0];
  if (mask.inverted || mask.nodes.length > 1) return undefined;
  while (node) {
    // On white, or on nothing at all, multiplying a solid colour leaves that colour.
    if (node.opacity !== 1 || node.mask || (node.blend !== 'source-over' && node.blend !== 'multiply')) return undefined;
    if (node.type !== 'group') return node.type === 'path' && !node.stroke ? node : undefined;
    if (node.clip || node.children.length > 1) return undefined;
    node = node.children[0];
  }
  return undefined;
}

/** How light a mask's colour is, 0 to 1, when a blend from one such colour to the next gets lighter evenly. */
function lightOf(stop: GradientStop, rgb: boolean): number | undefined {
  const [a, b, c, k] = stop.color;
  if (stop.alpha !== 1 || stop.spots?.length) return undefined;
  if (rgb) return 0.3 * a + 0.59 * b + 0.11 * c;
  return a === 0 && b === 0 && c === 0 ? 1 - k : undefined;
}

/** A see-through this far off cannot be told apart: half of one of the 255 steps a canvas keeps. */
const UNSEEN = 0.002;

/** The stops, each as solid as it was times as light as the mask is there. */
function faded(stops: readonly GradientStop[], lights: readonly number[]): GradientStop[] {
  const out: GradientStop[] = [];
  stops.forEach((stop, i) => {
    out.push({ ...stop, alpha: stop.alpha * lights[i]! });
    const next = stops[i + 1];
    if (!next || next.at <= stop.at) return;
    // Stops that fade already, times a mask that fades too, make a curve. It is followed in straight
    // runs, as many as keep them close to it: halfway along one, a run is off by a quarter of both changes multiplied.
    const runs = Math.ceil(Math.sqrt(Math.abs((next.alpha - stop.alpha) * (lights[i + 1]! - lights[i]!)) / (4 * UNSEEN)));
    for (let k = 1; k < runs; k++) {
      const t = k / runs;
      out.push({ ...mix(stop, next, t), at: between(stop.at, next.at, t), alpha: between(stop.alpha, next.alpha, t) * between(lights[i]!, lights[i + 1]!, t) });
    }
  });
  return out;
}
