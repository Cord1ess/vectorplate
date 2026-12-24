import { boundsThrough, CLOSE, CURVE, emptyBounds, Geometry, LINE, measure, MOVE, unite, type Bounds, type GroupNode, type PathNode } from './scene.js';

const shape = (bounds: Bounds): PathNode => ({ type: 'path', outlines: [], bounds, evenOdd: false, fillOverprint: false, opacity: 1, blend: 'source-over' });
const group = (children: GroupNode['children'], more: Partial<GroupNode> = {}): GroupNode => ({
  type: 'group',
  children,
  bounds: emptyBounds(),
  opacity: 1,
  blend: 'source-over',
  isolated: false,
  ...more,
});

describe('squared outlines', () => {
  const squared = (points: number[][], closed = true) => {
    const geometry = new Geometry();
    points.forEach((p, i) => geometry.add(i === 0 ? MOVE : p.length === 6 ? CURVE : LINE, ...p));
    if (closed) geometry.add(CLOSE);
    return geometry.squared([{ from: 0, to: geometry.verbCount, coords: 0 }]);
  };
  it('knows lines and flat curves that run straight across or up', () => {
    expect(
      squared([
        [5, 5],
        [9, 5],
        [9, 9],
        [5, 9],
      ]),
    ).toBe(true);
    expect(
      squared([
        [5, 5],
        [6, 5, 8, 5, 9, 5],
        [9, 9],
        [5, 9],
      ]),
    ).toBe(true);
    expect(
      squared([
        [5, 5],
        [9, 5],
        [9, 9],
      ]),
    ).toBe(false);
    expect(
      squared(
        [
          [5, 5],
          [9, 5],
          [9, 9],
        ],
        false,
      ),
    ).toBe(false);
    expect(
      squared([
        [5, 5],
        [6, 4, 8, 4, 9, 5],
        [9, 9],
        [5, 9],
      ]),
    ).toBe(false);
  });
});

describe('bounds', () => {
  it('widens a box to hold another, and not at all for an empty one', () => {
    const box: Bounds = [0, 0, 10, 10];
    unite(box, [5, -5, 20, 5]);
    expect(box).toEqual([0, -5, 20, 10]);
    unite(box, emptyBounds());
    expect(box).toEqual([0, -5, 20, 10]);
  });

  it('measures a group that holds an empty group by the rest of what it holds', () => {
    // A group left empty, such as one whose only picture could not be read, has no size to add.
    expect(measure(group([group([]), shape([1, 2, 3, 4])]))).toEqual([1, 2, 3, 4]);
  });

  it('boxes what a matrix has moved, turned or mirrored', () => {
    expect(boundsThrough([2, 0, 0, -2, 50, 40], [-5, -5, 5, 5])).toEqual([40, 30, 60, 50]);
    expect(boundsThrough([0, 1, -1, 0, 0, 0], [0, 0, 10, 2])).toEqual([-2, 0, 0, 10]);
    expect(boundsThrough([2, 0, 0, 2, 9, 9], emptyBounds())).toEqual(emptyBounds());
  });

  it('takes the size of shared art as it was measured where it is set down', () => {
    const placed = group([shape([-5, -5, 5, 5])], { matrix: [1, 0, 0, -1, 100, 40], bounds: [95, 35, 105, 45] });
    expect(measure(group([placed]))).toEqual([95, 35, 105, 45]);
  });
});
