/** Pattern fills in Illustrator's native data: where a use puts its tile, and the tile as shared art. */
import { CLOSE, intersect, LINE, measure, MOVE, multiply, type Bounds, type Geometry, type GroupNode, type Matrix, type Node, type Tile } from './scene.js';

/** Art this far past the tile's edge, in points, is not worth a clip. */
const ON_THE_EDGE = 0.01;

/**
 * `px py sx sy angle rf r k ka a b c d tx ty`, the numbers before `p`: the tile is scaled,
 * turned and moved by (px, py), then put through the matrix. Current versions write everything
 * into the matrix and leave the rest at rest. `odd`: it is also mirrored or slanted the old way,
 * which is not followed here.
 */
export function patternMatrix(n: readonly number[]): { matrix: Matrix; odd: boolean } | undefined {
  if (n.length < 15 || n.slice(0, 15).some((v) => !Number.isFinite(v))) return undefined;
  const [px, py, sx, sy, angle, mirrored, , slant] = n as unknown as readonly [number, number, number, number, number, number, number, number];
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const own: Matrix = [sx * cos, sx * sin, -sy * sin, sy * cos, px, py];
  return { matrix: multiply(own, n.slice(9, 15) as unknown as Matrix), odd: mirrored !== 0 || slant !== 0 };
}

/** One tile from the art read for it. Art that reaches past the tile's box is cut to the box, as in print. */
export function tileOf(nodes: Node[], box: Bounds, geometry: Geometry): Tile | undefined {
  const [l, b, r, t] = box;
  if (!(r > l && t > b)) return undefined;
  const art: GroupNode = { type: 'group', children: nodes, bounds: [0, 0, 0, 0], opacity: 1, blend: 'source-over', isolated: false };
  const reach = measure(art);
  const past = reach[0] < l - ON_THE_EDGE || reach[1] < b - ON_THE_EDGE || reach[2] > r + ON_THE_EDGE || reach[3] > t + ON_THE_EDGE;
  if (past) {
    const outline = { from: geometry.verbCount, to: 0, coords: geometry.coordCount };
    geometry.add(MOVE, l, b);
    geometry.add(LINE, r, b);
    geometry.add(LINE, r, t);
    geometry.add(LINE, l, t);
    geometry.add(CLOSE);
    outline.to = geometry.verbCount;
    art.clip = { outlines: [outline], evenOdd: false, bounds: box };
    art.bounds = intersect(reach, box);
  }
  return { art, box };
}
