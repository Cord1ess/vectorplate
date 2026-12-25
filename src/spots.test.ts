import type { MeshNode, SpotInk, Tone } from './scene.js';
import { laidOver, mixed, mixedMesh, mixedPaint } from './spots.js';

const inks: SpotInk[] = [
  { name: 'Orange', looksLike: [0, 0.6, 1, 0] },
  { name: 'Violet', looksLike: [0.7, 0.9, 0, 0] },
];
const rounded = (tone: Tone) => mixed(tone, inks).map((v) => +v.toFixed(4));

describe('named inks mixed from the press inks', () => {
  it('shows one named ink as its own mix, tinted', () => {
    expect(rounded({ color: [0, 0, 0, 0], spots: [[0, 0.5]] })).toEqual([0, 0.3, 0.5, 0]);
    expect(mixed({ color: [0.1, 0.2, 0.3, 0.4] }, inks)).toEqual([0.1, 0.2, 0.3, 0.4]);
  });
  it('lays inks over each other: each covers its share of what the others left bare', () => {
    expect(laidOver(0.3, 0.45)).toBeCloseTo(0.615);
    // Half orange with half violet: less magenta than the two halves added up.
    const both: Tone = {
      color: [0, 0, 0, 0],
      spots: [
        [0, 0.5],
        [1, 0.5],
      ],
    };
    expect(rounded(both)).toEqual([0.35, 0.615, 0.5, 0]);
    // Over full cyan, violet adds no cyan.
    expect(rounded({ color: [1, 0, 0, 0], spots: [[1, 1]] })).toEqual([1, 0.9, 0, 0]);
  });
  it('does so for every stop of a blend', () => {
    const blend = mixedPaint(
      {
        kind: 'linear',
        matrix: [1, 0, 0, 1, 0, 0],
        stops: [
          { at: 0, alpha: 1, color: [0, 0, 0, 0], spots: [[0, 1]] },
          { at: 1, alpha: 0.5, color: [0, 0, 0, 0], spots: [[1, 1]] },
        ],
      },
      inks,
    );
    expect(blend).toMatchObject({
      kind: 'linear',
      stops: [
        { at: 0, alpha: 1, color: [0, 0.6, 1, 0] },
        { at: 1, alpha: 0.5, color: [0.7, 0.9, 0, 0] },
      ],
    });
  });
  it('does so for every corner of a mesh, and for the slopes between them', () => {
    const patches = new Float32Array(40).fill(7, 0, 24);
    const named = patches.slice();
    named.set([1, 0, 0, 0, 0, 0.5], 24);
    const slopes = new Float32Array(60);
    slopes.set([1, 0, 0, 0, 0.25]);
    const mesh: MeshNode = { type: 'mesh', bounds: [0, 0, 1, 1], opacity: 1, blend: 'source-over', patches, named: [{ canvas: 0, patches: named, slopes }] };
    const mix = mixedMesh(mesh, inks);
    const near = (list: ArrayLike<number>) => Array.from(list, (v) => +v.toFixed(4));
    expect(mix.named).toBeUndefined();
    expect(near(mix.patches.subarray(20, 32))).toEqual([7, 7, 7, 7, 0, 0.6, 1, 0, 0.35, 0.45, 0, 0]);
    expect(near(mix.slopes!.subarray(0, 6))).toEqual([0, 0.6, 1, 0, 0, 0]);
    expect(patches[25]).toBe(0);
  });
});
