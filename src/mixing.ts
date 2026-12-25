/**
 * Straight to the screen. Where nothing in a design mixes with what lies under it, the topmost
 * object alone decides each pixel. Its ink can then be turned into a screen colour before it is
 * painted: once for each colour and not for each pixel. The page of ink, which readings and
 * separations need, is drawn after the picture has been shown.
 */
import type { Node, Paint, Scene } from './scene.js';

/** `plain`: nothing mixes. `overprints`: nothing does while overprint is not shown. */
type Mixing = 'plain' | 'overprints' | 'mixes';

/** A round blend whose highlight lies on its edge or beyond opens like a cone, and paints nothing outside that. */
export const opensOut = (paint: Paint): boolean => paint.kind === 'radial' && Math.hypot(...paint.focus) > 0.999;
/** True when a paint lets nothing through. */
export const opaque = (paint?: Paint): boolean => !paint || paint.kind === 'solid' || (paint.stops.every((stop) => stop.alpha >= 1) && !opensOut(paint));

function mixingOf(nodes: readonly Node[], known: Map<readonly Node[], Mixing>): Mixing {
  const before = known.get(nodes);
  if (before) return before;
  let found: Mixing = 'plain';
  for (const node of nodes) {
    const one = node.opacity <= 0 ? 'plain' : node.opacity < 1 || node.blend !== 'source-over' || node.mask ? 'mixes' : mixingInside(node, known);
    if (one === 'overprints') found = one;
    if (one === 'mixes') {
      found = one;
      break;
    }
  }
  known.set(nodes, found);
  return found;
}
function mixingInside(node: Node, known: Map<readonly Node[], Mixing>): Mixing {
  const paints = (one: { fill?: Paint; fillOverprint: boolean; stroke?: { paint: Paint; overprint: boolean } }): Mixing =>
    !opaque(one.fill) || !opaque(one.stroke?.paint) ? 'mixes' : one.fillOverprint || one.stroke?.overprint ? 'overprints' : 'plain';
  switch (node.type) {
    case 'path':
      return paints(node);
    case 'text': {
      const runs = node.runs.map(paints);
      return runs.includes('mixes') ? 'mixes' : runs.includes('overprints') ? 'overprints' : 'plain';
    }
    case 'image':
      return node.alpha || node.named ? 'mixes' : node.overprint ? 'overprints' : 'plain';
    case 'mesh':
      return 'mixes';
    case 'tiles':
      return mixingOf([node.tile.art], known);
    case 'group':
      return mixingOf(node.children, known);
  }
}

/** Tells whether a design can be drawn straight, with these layers hidden and overprint shown or not. */
export function straightness(scene: Scene): (hidden: readonly number[], overprint: boolean) => boolean {
  const known = new Map<readonly Node[], Mixing>();
  const layers = scene.layers.map((layer) => (scene.colorMode === 'rgb' ? 'mixes' : mixingOf(layer.nodes, known)));
  return (hidden, overprint) => layers.every((layer, i) => layer === 'plain' || (layer === 'overprints' && !overprint) || hidden.includes(i));
}
