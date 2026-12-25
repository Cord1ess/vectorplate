import type { ImageNode, Node, PathNode } from '../scene.js';
import { eps } from '../testing/fixtures.js';
import { readPostScript } from './read.js';

const WHITE = '/WhitePoint [0.9505 1 1.089] /RangeLMN [0 0.9505 0 1 0 1.089]';
const GAMMA = '{ 2.2 exp } bind';
const SRGB = '/MatrixABC [0.4124 0.2126 0.0193 0.3576 0.7152 0.1192 0.1805 0.0722 0.9505]';
const abc = `[/CIEBasedABC << /DecodeABC [${GAMMA} dup dup] ${SRGB} ${WHITE} >>]`;

/** What a colour of a space comes to on screen, 0–255. */
const shown = (space: string, color: string): number[] => {
  const scene = readPostScript(eps(`${space} setcolorspace ${color} setcolor 0 0 5 5 rectfill`));
  expect([scene.colorMode, scene.unsupported]).toEqual(['rgb', {}]);
  const fill = (scene.layers[0]!.nodes[0] as PathNode).fill;
  return fill?.kind === 'solid' ? fill.color.slice(0, 3).map((v) => Math.round(v * 255)) : [];
};
const near = (list: number[]) => list.map((v) => expect.closeTo(v, -0.5));

describe('measured colours', () => {
  it('puts a colour through its curves and matrix to the light of a screen', () => {
    expect(shown(abc, '0.9 0.2 0.1')).toEqual(near([230, 47, 19]));
    expect(shown(abc, '1 1 1')).toEqual([255, 255, 255]);
    expect(shown(`[/CIEBasedA << /DecodeA ${GAMMA} /MatrixA [0.9505 1 1.089] ${WHITE} >>]`, '0.5')).toEqual(near([128, 128, 128]));
  });

  it('shows the white of any light as white', () => {
    const warm = '/WhitePoint [0.9642 1 0.8249]';
    expect(shown(`[/CIEBasedA << /MatrixA [0.9642 1 0.8249] ${warm} >>]`, '1')).toEqual(near([255, 255, 255]));
    // Lab as programs write it: L 50, a 0, b 0 is a grey.
    const lab = `[/CIEBasedABC << /RangeABC [0 100 -128 127 -128 127] /DecodeABC [{ 16 add 116 div } { 500 div } { 200 div }]
      /MatrixABC [1 1 1 1 0 0 0 0 -1] /RangeLMN [-1 2 -1 2 -1 2]
      /DecodeLMN [{ 3 exp 0.9642 mul } { 3 exp } { 3 exp 0.8249 mul }] ${warm} >>]`;
    expect(shown(lab, '50 0 0')).toEqual(near([119, 119, 119]));
    const [r, g, b] = shown(lab, '50 60 0');
    expect(r).toBeGreaterThan(g! + 60);
    expect(b).toBeGreaterThan(g!);
  });

  it('keeps each number within its range', () => {
    expect(shown(abc, '7 -3 0')).toEqual(shown(abc, '1 0 0'));
  });

  it('finds colours in a table of three or four numbers, and blends between its entries', () => {
    const rest = `/DecodeABC [${GAMMA} dup dup] ${SRGB} ${WHITE} >>]`;
    const three = `[/CIEBasedDEF << /Table [2 2 2 [<000000 0000FF 00FF00 00FFFF> <FF0000 FF00FF FFFF00 FFFFFF>]] ${rest}`;
    expect(shown(three, '1 0.5 0')).toEqual(shown(abc, '1 0.5 0'));
    // Four numbers, the first and last of which do nothing.
    const half = '[<000000 000000 0000FF 0000FF> <00FF00 00FF00 00FFFF 00FFFF>]';
    const four = `[/CIEBasedDEFG << /Table [2 2 2 2 [${half} ${half}]] ${rest}`;
    expect(shown(four, '0.3 0.5 1 0.8')).toEqual(shown(abc, '0 0.5 1'));
  });

  it('becomes the inks a press is asked for beside press colours, greys too', () => {
    const { layers, colorMode } = readPostScript(eps(`${abc} setcolorspace 0.5 0.5 0.5 setcolor 0 0 5 5 rectfill 0 0 0 1 setcmykcolor 9 9 5 5 rectfill`));
    const fill = (layers[0]!.nodes[0] as PathNode).fill;
    expect(colorMode).toBe('cmyk');
    const ink = fill?.kind === 'solid' ? fill.color : [];
    expect(Math.min(ink[0]!, ink[1]!, ink[2]!)).toBeGreaterThan(0.2);
  });

  it('reads a picture in such a space as one of screen colours', () => {
    const image =
      '<< /ImageType 1 /Width 2 /Height 1 /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [2 0 0 -1 0 1] /DataSource <FF0000 FFFFFF> >> image';
    const node = readPostScript(eps(`${abc} setcolorspace 10 10 scale ${image}`)).layers[0]!.nodes[0] as Node as ImageNode;
    expect(node).toMatchObject({ type: 'image', channels: 3 });
    expect([...node.samples]).toEqual([255, 0, 0, 255, 255, 255]);
  });

  it('takes what stands in for a colour profile: the space named beside it, or the number of inks', () => {
    const inks = (dict: string, color: string) => {
      const { layers } = readPostScript(eps(`[/ICCBased ${dict}] setcolorspace ${color} setcolor 0 0 5 5 rectfill`));
      return (layers[0]!.nodes[0] as PathNode).fill;
    };
    expect(inks('<< /N 4 >>', '0.1 0.2 0.3 0.4')).toMatchObject({ color: [0.1, 0.2, 0.3, 0.4] });
    expect(inks('<< /N 1 /Alternate [/Separation (Gold) /DeviceCMYK { 0 exch 0.2 mul 0.8 0 }] >>', '0.5')).toMatchObject({ spots: [[0, 0.5]] });
  });

  it('gives a named ink the inks of its stand-in as the press is asked for them', () => {
    const { spots } = readPostScript(eps('[/Separation (Sky) /DeviceRGB { pop 0 0.5 1 }] setcolorspace 1 setcolor 0 0 5 5 rectfill'));
    // The plain rule would say 100 50 0 0.
    expect(spots[0]!.looksLike[0]).toBeLessThan(0.95);
  });
});
