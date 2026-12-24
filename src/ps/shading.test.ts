import type { GroupNode, MeshNode, Node, PathNode } from '../scene.js';
import { eps } from '../testing/fixtures.js';
import { readPostScript } from './read.js';

const flat = (nodes: readonly Node[]): Node[] => nodes.flatMap((n) => (n.type === 'group' ? flat((n as GroupNode).children) : [n]));
const draw = (body: string) => {
  const scene = readPostScript(eps(body));
  return { scene, nodes: flat(scene.layers[0]!.nodes) };
};
const fn = '/Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0 0] /C1 [0 0 1 0] /N 1 >>';
const shading = (type: number, rest: string) => `<< /ShadingType ${type} /ColorSpace /DeviceCMYK ${rest} >>`;
const near = (list: readonly number[]) => list.map((v) => expect.closeTo(v, 3));
/** The corners of each patch of a mesh, each with its colour. */
const corners = (node: Node | undefined) => {
  const { patches } = node as MeshNode;
  return Array.from({ length: patches.length / 40 }, (_, p) =>
    [0, 1, 2, 3].map((i) => [patches[p * 40 + i * 6], patches[p * 40 + i * 6 + 1], [...patches.subarray(p * 40 + 24 + i * 4, p * 40 + 28 + i * 4)].join('')]),
  );
};

describe('PostScript blends', () => {
  it('stops a blend along a line at its ends unless it is told to go on', () => {
    const band = (extend: string, coords = '20 0 60 0') => draw(`${shading(2, `/Coords [${coords}] ${extend} ${fn}`)} shfill`).nodes;
    expect(band('')).toMatchObject([{ type: 'path', bounds: near([20, 0, 60, 100]), fill: { kind: 'linear', matrix: near([40, 0, 0, 40, 20, 0]) } }]);
    expect(band('/Extend [true false]')[0]!.bounds).toEqual(near([0, 0, 60, 100]));
    expect(band('/Extend [false true]')[0]!.bounds).toEqual(near([20, 0, 100, 100]));
    expect(band('/Extend [true true]')[0]!.bounds).toEqual([0, 0, 100, 100]);
    // A blend that lies beside the page and does not go on leaves nothing on it.
    expect(band('', '200 0 300 0')).toEqual([]);
  });

  it('opens a blend between two circles from the point where they would shrink to nothing', () => {
    // The small circle touches the large one from inside at (20, 50): that is where both would vanish.
    const touching = (extend: string) => draw(`${shading(3, `/Coords [30 50 10 50 50 30] ${extend} ${fn}`)} shfill`).nodes[0] as PathNode;
    const whole = touching('/Extend [true true]');
    expect(whole.fill).toMatchObject({ kind: 'radial', matrix: [30, 0, 0, 30, 50, 50], focus: near([-1, 0]) });
    expect(whole.fill?.kind === 'radial' && whole.fill.stops[0]).toMatchObject({ at: expect.closeTo(1 / 3, 5), color: [1, 0, 0, 0] });
    expect(whole.bounds).toEqual([0, 0, 100, 100]);
    // Left to itself it stays inside the large circle and leaves the small one open.
    expect(touching('')).toMatchObject({ bounds: near([20, 20, 80, 80]), evenOdd: true });
    expect(touching('/Extend [true false]')).toMatchObject({ bounds: near([20, 20, 80, 80]), evenOdd: false });
    expect(touching('/Extend [false true]')).toMatchObject({ bounds: near([0, 0, 100, 100]), evenOdd: true });
  });

  it('draws the cone between two circles that lie apart, and a strip between two of one size', () => {
    const apart = draw(`${shading(3, `/Coords [20 50 5 70 50 20] ${fn}`)} shfill`).nodes[0] as PathNode;
    // From the far side of the small circle to the far side of the large one; curves reach a little past their arcs.
    const [left, bottom, right, top] = apart.bounds;
    expect(left).toBeCloseTo(15, 3);
    expect([Math.round(bottom / 4), Math.round(right / 4), Math.round(top / 4)]).toEqual([7, 23, 18]);
    expect(apart.evenOdd).toBe(false);
    // The point it opens from lies outside the large circle, on the far side of the small one.
    expect(apart.fill).toMatchObject({ kind: 'radial', focus: near([(20 - 50 / 3 - 70) / 20, 0]) });
    const strip = draw(`${shading(3, `/Coords [20 50 10 70 50 10] /Extend [true true] ${fn}`)} shfill`);
    expect(strip.nodes).toMatchObject([{ type: 'path', fill: { kind: 'radial' } }]);
    expect(strip.scene.unsupported).toEqual({});
    expect(draw(`${shading(3, `/Coords [20 50 0 70 50 0] ${fn}`)} shfill`).scene.unsupported).toEqual({ shading: 1 });
  });

  it('paints the background of a blend used as a pattern where the blend does not reach', () => {
    const glow = shading(3, `/Background [0 0 0 1] /Coords [50 50 0 50 50 10] ${fn}`);
    const { nodes } = draw(`<< /PatternType 2 /Shading ${glow} >> matrix makepattern setpattern 0 0 100 100 rectfill`);
    expect(nodes).toMatchObject([
      { type: 'path', bounds: [0, 0, 100, 100], fill: { kind: 'solid', color: [0, 0, 0, 1] } },
      { type: 'path', bounds: near([40, 40, 60, 60]), fill: { kind: 'radial' } },
    ]);
    // Painted on its own, a blend has no background.
    expect(draw(`${glow} shfill`).nodes).toHaveLength(1);
  });

  it('takes the colours of a blend from a procedure too', () => {
    const { nodes } = draw(`${shading(2, '/Coords [0 0 100 0] /Function { 0 exch 0 0 }')} shfill`);
    const fill = (nodes[0] as PathNode).fill;
    expect(fill?.kind === 'linear' && fill.stops.at(-1)).toMatchObject({ at: 1, color: [0, 1, 0, 0] });
  });
});

describe('PostScript meshes', () => {
  const C = '1000';
  const M = '0100';
  const Y = '0010';
  const K = '0001';

  it('reads triangles one by one, each new corner joined to an edge of the last', () => {
    const data = '0 0 0 1 0 0 0  0 10 0 0 1 0 0  0 0 10 0 0 1 0  1 10 10 0 0 0 1  2 20 0 1 0 0 0';
    const { scene, nodes } = draw(`${shading(4, `/DataSource [${data}]`)} shfill`);
    // A triangle is a patch with two corners in one place.
    expect(corners(nodes[0])).toEqual([
      [
        [0, 0, C],
        [10, 0, M],
        [0, 10, Y],
        [0, 10, Y],
      ],
      [
        [10, 0, M],
        [0, 10, Y],
        [10, 10, K],
        [10, 10, K],
      ],
      [
        [10, 0, M],
        [10, 10, K],
        [20, 0, C],
        [20, 0, C],
      ],
    ]);
    expect(nodes[0]!.bounds).toEqual([0, 0, 20, 10]);
    expect(scene.unsupported).toEqual({});
  });

  it('reads triangles from packed bits, each corner from a whole byte on', () => {
    const packed = `/BitsPerFlag 2 /BitsPerCoordinate 8 /BitsPerComponent 8 /Decode [0 255 0 255 0 1 0 1 0 1 0 1]`;
    // Two bits of flag, then x, y and four inks; the six bits left in the last byte are skipped.
    const corner = (x: number, y: number, ink: number[]) =>
      [0, x, y, ...ink].map((v, i) => (i ? v : 0).toString(2).padStart(i ? 8 : 2, '0')).join('') + '000000';
    const bits = corner(0, 0, [255, 0, 0, 0]) + corner(10, 0, [0, 255, 0, 0]) + corner(0, 10, [0, 0, 255, 0]);
    const hex = bits.replace(/.{8}/g, (byte) => parseInt(byte, 2).toString(16).padStart(2, '0'));
    expect(corners(draw(`${shading(4, `${packed} /DataSource <${hex}>`)} shfill`).nodes[0])).toEqual([
      [
        [0, 0, C],
        [10, 0, M],
        [0, 10, Y],
        [0, 10, Y],
      ],
    ]);
  });

  it('reads a net of corners row by row, two triangles to each square', () => {
    const data = '0 0 1 0 0 0  10 0 0 1 0 0  0 10 0 0 1 0  10 10 0 0 0 1  0 20 1 0 0 0  10 20 0 1 0 0';
    const { nodes } = draw(`${shading(5, `/VerticesPerRow 2 /DataSource [${data}]`)} shfill`);
    expect(corners(nodes[0])).toEqual([
      [
        [0, 0, C],
        [10, 0, M],
        [0, 10, Y],
        [0, 10, Y],
      ],
      [
        [10, 0, M],
        [0, 10, Y],
        [10, 10, K],
        [10, 10, K],
      ],
      [
        [0, 10, Y],
        [10, 10, K],
        [0, 20, C],
        [0, 20, C],
      ],
      [
        [10, 10, K],
        [0, 20, C],
        [10, 20, M],
        [10, 20, M],
      ],
    ]);
  });

  it('draws a colour for every point of a rectangle as a net of small squares', () => {
    const { scene, nodes } = draw(`${shading(1, '/Domain [0 1 0 1] /Matrix [100 0 0 50 0 0] /Function { 0 0 }')} shfill`);
    const squares = corners(nodes[0]);
    expect(squares).toHaveLength(32 * 32);
    expect(nodes[0]!.bounds).toEqual([0, 0, 100, 50]);
    // Cyan grows to the right and magenta upwards.
    expect(squares[0]![0]).toEqual([0, 0, '0000']);
    expect(squares.at(-1)![2]).toEqual([100, 50, '1100']);
    expect(squares[31]![1]).toEqual([100, 0, '1000']);
    expect(scene.unsupported).toEqual({});
  });
});
