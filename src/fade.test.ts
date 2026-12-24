import { parsePgf } from './pgf.js';
import type { GroupNode, PathNode } from './scene.js';
import { opacityMask, pgf, square, symbol, symbolInstance, textDocument } from './testing/fixtures.js';

const gradient = (name: string, from: string, to: string) =>
  `%AI5_BeginGradient: (${name})\n(${name}) 0 2 Bd\n[\n${from} 1 50 0 %_BS\n${to} 1 50 100 %_BS\nBD\n%AI5_EndGradient\n`;
const SETUP = gradient('Green', '1 0 1 0', '0 0 0 0') + gradient('Fade', '0 0 0 0', '0 0 0 1') + gradient('Tint', '0 0 0 0', '0 1 0 0');
const filled = (name: string, x = 0, size = 10) => `Bb\n1 (${name}) 0 0 0 10 1 0 0 1 0 0 Bg\n${square(x, 0, size)}\n0 BB`;
const read = (body: string) => parsePgf(pgf([{ name: 'Art', body }], SETUP));
const alphas = (path: PathNode) => (path.fill?.kind === 'linear' ? path.fill.stops.map((s) => +s.alpha.toFixed(4)) : undefined);

describe('a blend that fades out', () => {
  it('is read as see-through stops when its mask is the same outline with a grey blend in the same place', () => {
    const scene = read(`${filled('Green')}\n${opacityMask(`u\n1 1 0 0 0 Xy\n${filled('Fade')}\nU`)}`);
    const [path] = scene.layers[0]!.nodes as PathNode[];
    expect(path!.mask).toBeUndefined();
    expect(alphas(path!)).toEqual([1, 0]);
    expect(path!.fill).toMatchObject({ stops: [{ color: [1, 0, 1, 0] }, { color: [0, 0, 0, 0] }] });
    // It is still a mask in the file.
    expect(scene.counts.masks).toBe(1);
  });

  it('follows the curve of two fades on top of each other', () => {
    const mask = opacityMask(filled('Fade'));
    const [group] = read(`u\n${filled('Green')}\n${mask}\nU\n${mask}`).layers[0]!.nodes as GroupNode[];
    const [path] = group!.children as PathNode[];
    expect([group!.mask, path!.mask]).toEqual([undefined, undefined]);
    const stops = path!.fill?.kind === 'linear' ? path!.fill.stops : [];
    // Enough stops that straight runs between them stay within half a step of the curve.
    expect(stops).toHaveLength(13);
    for (const stop of stops) {
      expect(stop.alpha).toBeCloseTo((1 - stop.at) ** 2, 10);
      // The colour between the stops is the one the blend had there.
      expect(stop.color[0]).toBeCloseTo(1 - stop.at, 10);
    }
    const middle = (a: number, b: number) => ((1 - a) ** 2 + (1 - b) ** 2) / 2 - (1 - (a + b) / 2) ** 2;
    expect(Math.max(...stops.slice(1).map((stop, i) => middle(stops[i]!.at, stop.at)))).toBeLessThan(0.002);
  });

  it('stays a mask when the art is another shape, another place, coloured, or turned around', () => {
    const masked = (art: string, flags?: { inverted: boolean }) =>
      (read(`${filled('Green')}\n${opacityMask(art, flags)}`).layers[0]!.nodes[0] as PathNode).mask;
    expect(masked(filled('Fade', 0, 9))).toBeDefined();
    expect(masked(filled('Fade').replace('0 0 0 10 1 0 0 1 0 0 Bg', '0 0 0 20 1 0 0 1 0 0 Bg'))).toBeDefined();
    expect(masked(filled('Tint'))).toBeDefined();
    expect(masked(filled('Fade'), { inverted: true })).toBeDefined();
    expect(masked(`0 0.5 0 0 0 Xy\n${filled('Fade')}`)).toBeDefined();
  });

  it('stays a mask on an object with a line around it, which fades with the rest', () => {
    const body = `Bb\n1 (Green) 0 0 0 10 1 0 0 1 0 0 Bg\n0 0 0 1 K\n${square(0, 0, 10, 'B')}\n0 BB\n${opacityMask(filled('Fade'))}`;
    expect((read(body).layers[0]!.nodes[0] as PathNode).mask).toBeDefined();
  });

  it('stays a mask on a symbol, whose art is the same in every place the symbol is used', () => {
    const blend = (name: string, matrix: string) => `Bb\n1 (${name}) 0 0 0 10 1 0 0 1 0 0 Bg\n${matrix} Xm\n${square(0, 0, 10)}\n0 BB`;
    // Inside the symbol the blend is written for a canvas with its y down; on the page it lies as the mask's does.
    const setup = SETUP + symbol('Leaf', blend('Green', '10 0 0 -10 0 0')) + textDocument([], { ruler: '0 0' });
    const body = `${symbolInstance('Leaf', [1, 0, 0, 1, 0, 0])}\n${opacityMask(blend('Fade', '10 0 0 10 0 0'))}`;
    const [leaf] = parsePgf(pgf([{ name: 'Art', body }], setup)).layers[0]!.nodes as GroupNode[];
    expect(leaf!.mask?.nodes).toHaveLength(1);
    expect(alphas(leaf!.children[0] as PathNode)).toEqual([1, 1]);
  });
});
