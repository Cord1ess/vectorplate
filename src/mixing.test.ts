import { straightness } from './mixing.js';
import type { Node, Scene } from './scene.js';
import { parsePgf } from './pgf.js';
import { pgf, square } from './testing/fixtures.js';

const read = (...layers: string[]) => parsePgf(pgf(layers.map((body, i) => ({ name: `L${i}`, body }))));
/** The same scene with every object of a layer changed. */
const changed = (scene: Scene, layer: number, change: Partial<Node>): Scene => ({
  ...scene,
  layers: scene.layers.map((one, i) => (i === layer ? { ...one, nodes: one.nodes.map((node) => ({ ...node, ...change }) as Node) } : one)),
});

describe('drawing straight in screen colours', () => {
  it('suits art that hides what lies under it, and no other', () => {
    const scene = read(square(0, 0, 10), square(5, 5, 10));
    expect(straightness(scene)([], true)).toBe(true);
    for (const change of [{ opacity: 0.5 }, { blend: 'multiply' as const }, { mask: { nodes: [], clipping: true, inverted: false } }]) {
      const suits = straightness(changed(scene, 1, change as Partial<Node>));
      expect(suits([], false)).toBe(false);
      // A layer that is not shown mixes with nothing.
      expect(suits([1], false)).toBe(true);
    }
    expect(straightness({ ...scene, colorMode: 'rgb' })([], false)).toBe(false);
  });

  it('does not suit a round blend that leaves some of its shape bare', () => {
    const blend = (x: number) => ({ kind: 'radial', stops: [{ offset: 0, color: [0, 0, 0, 0], alpha: 1 }], matrix: [5, 0, 0, 5, 5, 5], focus: [x, 0] });
    const suits = (x: number) => straightness(changed(read(square(0, 0, 10)), 0, { fill: blend(x) } as Partial<Node>))([], false);
    expect([suits(0), suits(0.5), suits(1), suits(1.5)]).toEqual([true, true, false, false]);
  });

  it('suits overprinting art only while overprint is not shown', () => {
    const suits = straightness(changed(read(square(0, 0, 10)), 0, { fillOverprint: true } as Partial<Node>));
    expect([suits([], false), suits([], true)]).toEqual([true, false]);
  });
});
