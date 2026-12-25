/** What can be told about the art of a design without drawing it. */
import { opaque } from './mixing.js';
import { around, meets, type PixelBox } from './reuse.js';
import { multiply, type Blend, type GroupNode, type ImageNode, type Matrix, type Node, type Paint, type PathNode, type Scene } from './scene.js';

/** A shrunk picture where it is used, on a layer and in shared art that is put somewhere. */
export interface Placed {
  node: ImageNode;
  layer: number;
  placed?: Matrix;
}
export function shrunkIn({ layers }: Scene): Placed[] {
  const found: Placed[] = [];
  const walk = (nodes: readonly Node[], layer: number, placed?: Matrix): void => {
    for (const node of nodes) {
      if (node.type === 'image' && node.shrunk) found.push({ node, layer, ...(placed && { placed }) });
      else if (node.type === 'group') walk(node.children, layer, node.matrix ? (placed ? multiply(node.matrix, placed) : node.matrix) : placed);
    }
  };
  layers.forEach(({ nodes }, layer) => walk(nodes, layer));
  return found;
}

/** What a shape is cut out with: any paint that hides everything. */
const HOLE: Paint = { kind: 'solid', color: [0, 0, 0, 1] };
/** An object as a hole: all of it, however see-through its shapes are and whatever they print over. */
export function holed<T extends Node>(node: T): T {
  const whole = { ...node, opacity: 1, blend: 'source-over' as const };
  if (whole.type === 'group') return { ...whole, children: whole.children.map(holed) };
  if (whole.type !== 'path') return whole;
  const { fill, stroke } = whole;
  return { ...whole, fillOverprint: false, ...(fill && { fill: HOLE }), ...(stroke && { stroke: { ...stroke, paint: HOLE, overprint: false } }) };
}

const solids = new WeakMap<Node, boolean>();
/** True when an object hides all that lies under it, wherever it lies. */
export function solid(node: Node): boolean {
  let known = solids.get(node);
  if (known === undefined) solids.set(node, (known = node.opacity >= 1 && node.blend === 'source-over' && !node.mask && solidInside(node)));
  return known;
}
export function solidInside(node: Node): boolean {
  switch (node.type) {
    case 'path':
      return opaque(node.fill) && opaque(node.stroke?.paint);
    case 'text':
      return node.runs.every((run) => opaque(run.fill) && opaque(run.stroke?.paint));
    case 'image':
      return !node.alpha;
    case 'mesh':
      return !node.opacities;
    case 'tiles':
      return solid(node.tile.art);
    case 'group':
      return node.children.every(solid);
  }
}

const mixing = new WeakMap<readonly Node[], boolean>();
/** True when any of this art blends with, or prints over, what lies behind all of it. */
export function mixesWithin(nodes: readonly Node[]): boolean {
  let mixes = mixing.get(nodes);
  if (mixes === undefined) {
    mixes = nodes.some((node) => {
      if (node.blend !== 'source-over') return true;
      if (node.type === 'path') return node.fillOverprint || !!node.stroke?.overprint;
      if (node.type === 'text') return node.runs.some((run) => run.fillOverprint || !!run.stroke?.overprint);
      if (node.type === 'image' || node.type === 'mesh') return !!node.overprint;
      if (node.type === 'tiles') return mixesWithin(node.tile.art.children);
      return node.type === 'group' && !node.isolated && mixesWithin(node.children);
    });
    mixing.set(nodes, mixes);
  }
  return mixes;
}

const alikeOnPaper: readonly Blend[] = ['source-over', 'multiply', 'darken'];
/** True when any of this art blends in a way that tells bare paper from something white: on paper it looks as if it did not blend. */
export function tellsPaper(nodes: readonly Node[]): boolean {
  return nodes.some((node) => {
    if (!alikeOnPaper.includes(node.blend)) return true;
    // A group that blends as one piece begins with nothing of its own beneath it.
    if (node.blend !== 'source-over') return false;
    if (node.type === 'tiles') return tellsPaper([node.tile.art]);
    return node.type === 'group' && !node.isolated && tellsPaper(node.children);
  });
}

/** The one shape or picture that a group comes down to. It can be laid down as the group is, without pages for the group. */
export function only(node: Node): { node: PathNode | ImageNode; opacity: number } | undefined {
  let { opacity } = node;
  while (node.type === 'group') {
    if (node.mask || node.clip || node.matrix || node.children.length !== 1 || mixesWithin(node.children)) return undefined;
    node = node.children[0]!;
    opacity *= node.opacity;
  }
  return !node.mask && (node.type === 'image' || (node.type === 'path' && !(node.fill && node.stroke))) ? { node, opacity } : undefined;
}

/** The places of this many objects of a knockout group are compared one by one. */
const MOST_PLACES = 500;
/**
 * The see-through objects of a knockout group that lie on others of the group, each with its place.
 * What lies on none of them meets nothing but what is under the group, however it is drawn.
 */
export function knocking(nodes: GroupNode['children'], place: (node: Node) => PixelBox | undefined): Map<Node, PixelBox> {
  const found = new Map<Node, PixelBox>();
  if (nodes.every(solid)) return found;
  const earlier: PixelBox[] = [];
  for (const node of nodes) {
    const box = node.opacity > 0 ? place(node) : undefined;
    if (!box) continue;
    if (!solid(node) && earlier.some((other) => meets(box, other))) found.set(node, box);
    // Past a number of objects their places are no longer told apart one by one.
    if (earlier.length < MOST_PLACES) earlier.push(box);
    else earlier[MOST_PLACES - 1] = around(earlier[MOST_PLACES - 1]!, box);
  }
  return found;
}
