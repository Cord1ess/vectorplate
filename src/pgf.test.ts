import { toLatin } from './bytes.js';
import { parseArriving, parsePgf } from './pgf.js';
import type { GroupNode, ImageNode, MeshNode, Node, PathNode, TilesNode } from './scene.js';
import {
  behind,
  bytes,
  linkedPicture,
  noise,
  opacityMask,
  pattern,
  patternPaint,
  pgf,
  picture,
  plainDocument,
  square,
  sublayer,
  symbol,
  symbolInstance,
  textDocument,
} from './testing/fixtures.js';

const read = (body: string, setup?: string, rgb?: boolean) => parsePgf(pgf([{ name: 'Art', body }], setup, rgb));
const flat = (nodes: readonly Node[]): Node[] => nodes.flatMap((n) => (n.type === 'group' ? flat(n.children) : [n]));
const paths = (body: string, setup?: string) => flat(read(body, setup).layers[0]!.nodes) as PathNode[];

const GRADIENT = (stops: string[]) => `%AI5_BeginGradient: (Fade)\n(Fade) 0 ${stops.length} Bd\n[\n${stops.join('\n')}\nBD\n%AI5_EndGradient\n`;

describe('parsePgf', () => {
  it('reads layers, their visibility and who made the file', () => {
    const scene = parsePgf(
      pgf([
        { name: 'Back', body: square(0, 0, 5) },
        { name: 'Notes', visible: false, body: '' },
      ]),
    );
    expect(scene.layers.map((l) => [l.name, l.visible, l.nodes.length])).toEqual([
      ['Back', true, 1],
      ['Notes', false, 0],
    ]);
    expect(scene.creator).toBe('Illustrator 30.1.0');
    expect(scene.artboards[0]).toMatchObject({ width: 200, height: 100 });
  });

  it('keeps ink amounts exactly as written', () => {
    const [path] = paths(`0.5 0 1 0.1 k\n${square(10, 20, 30)}`);
    expect(path!.fill).toEqual({ kind: 'solid', color: [0.5, 0, 1, 0.1] });
    expect(path!.stroke).toBeUndefined();
    expect(path!.bounds).toEqual([10, 20, 40, 50]);
  });

  it('carries the state from one object to the next', () => {
    const [first, second] = paths(`0 1 0 0 k\n${square(0, 0, 5)}\n0 0 0 1 K\n2 w\n${square(9, 9, 5, 'B')}`);
    expect(first!.fill).toEqual(second!.fill);
    expect(second!.stroke).toMatchObject({ width: 2, paint: { kind: 'solid', color: [0, 0, 0, 1] } });
  });

  it('knows a knockout group, one that is none, and one that leaves it to the group around it', () => {
    const group = (knockout: number) =>
      read(`u\n0 1 0 0 0 Xy\n${square(0, 0, 5)}\n${square(3, 0, 5)}\nU\n0 1 0 ${knockout} 0 Xy\n6 () XW`).layers[0]!.nodes[0] as GroupNode;
    expect(group(1).knockout).toBe(true);
    expect(group(0).knockout).toBe(false);
    expect(group(2)).not.toHaveProperty('knockout');
    expect(read(`u\n${square(0, 0, 5)}\nU\n0 1 0 1 0 Xy\n6 () XW`).unsupported).toEqual({});
  });

  it('groups objects and applies the group’s opacity and blend mode', () => {
    const [group] = read(`u\n0 1 0 0 0 Xy\n${square(0, 0, 5)}\n${square(9, 0, 5)}\nU\n1 0.4 0 0 0 Xy\n6 () XW`).layers[0]!.nodes as GroupNode[];
    expect(group).toMatchObject({ type: 'group', opacity: 0.4, blend: 'multiply', isolated: false });
    expect(group!.children).toHaveLength(2);
    expect(group!.children[0]).toMatchObject({ opacity: 1, blend: 'source-over' });
  });

  it('gives a layer inside a layer its own opacity and blend mode, like a group', () => {
    const inner = sublayer('Inner', sublayer('Innermost', square(0, 0, 5)), '0 0.6 0 2 0 Xy');
    const [first, group, last] = read(`${square(20, 0, 5)}\n${inner}\n${square(40, 0, 5)}`).layers[0]!.nodes as [PathNode, GroupNode, PathNode];
    expect(group).toMatchObject({ type: 'group', opacity: 0.6, blend: 'source-over', bounds: [0, 0, 5, 5] });
    // The layer inside it has no look of its own.
    expect(group.children).toMatchObject([{ type: 'group', opacity: 1, children: [{ type: 'path' }] }]);
    expect([first.type, last.type]).toEqual(['path', 'path']);
  });

  it('puts the art of a layer with an opacity or blend mode of its own into one group that has it', () => {
    const scene = read(`${square(0, 0, 5)}\n${square(9, 0, 5)}\n1 0.5 0 0 0 Xy\n7 () XW`);
    expect(scene.layers[0]!.nodes).toMatchObject([{ type: 'group', opacity: 0.5, blend: 'multiply', bounds: [0, 0, 14, 5], children: [{}, {}] }]);
    // A layer with a plain look stays a plain list.
    expect(read(`${square(0, 0, 5)}\n0 1 0 0 0 Xy\n7 () XW`).layers[0]!.nodes).toMatchObject([{ type: 'path' }]);
  });

  describe('a group cut to a shape', () => {
    const content = `1 0 0 0 k\n${square(0, 0, 9)}`;
    const cut = (paint: string) => read(`q\n${content}\n0 0 1 0 k\n0 0 0 1 K\n4 w\n${square(2, 2, 5, `h\nW\n${paint}`)}\nQ`).layers[0]!.nodes[0] as GroupNode;

    it('holds only its content when the shape has no paint', () => {
      const group = cut('n');
      expect(group.clip?.bounds).toEqual([2, 2, 7, 7]);
      expect(group.children).toMatchObject([{ type: 'path', fill: { color: [1, 0, 0, 0] } }]);
    });

    it('is cut to a shape that lies in groups of its own', () => {
      const [group] = read(`q\n${content}\nu\nu\n${square(2, 2, 5, 'h\nW\nn')}\nU\nU\nQ`).layers[0]!.nodes as [GroupNode];
      expect(group.clip?.bounds).toEqual([2, 2, 7, 7]);
    });

    it('lays the shape’s own fill under its content, wherever the file writes the shape', () => {
      const group = cut('f');
      expect(group.clip?.bounds).toEqual([2, 2, 7, 7]);
      expect(group.children).toMatchObject([
        { type: 'path', fill: { color: [0, 0, 1, 0] }, bounds: [2, 2, 7, 7] },
        { type: 'path', fill: { color: [1, 0, 0, 0] } },
      ]);
    });

    it('draws the shape’s own line whole, over the content and outside the cut', () => {
      const group = cut('b');
      expect(group.clip).toBeUndefined();
      const [inner, line] = group.children as [GroupNode, PathNode];
      expect(inner.clip?.bounds).toEqual([2, 2, 7, 7]);
      expect(inner.children).toMatchObject([{ fill: { color: [0, 0, 1, 0] } }, { fill: { color: [1, 0, 0, 0] } }]);
      expect(line).toMatchObject({ type: 'path', stroke: { width: 4, paint: { color: [0, 0, 0, 1] } } });
      expect(line.fill).toBeUndefined();
      // Half the line lies outside the shape, and the group reaches as far.
      expect(group.bounds[0]).toBeLessThan(2);
    });

    it('is cut to all of its shapes when it has more than one, and paints each of them', () => {
      const [group, next] = read(
        `q\n${content}\n${square(2, 2, 5, 'W\nn')}\n0 0 1 0 k\nu\n${square(4, 4, 5, 'W\nf')}\nU\n0 1 0 0 k\n${square(3, 3, 5)}\nQ\n${square(0, 0, 1)}`,
      ).layers[0]!.nodes as [GroupNode, PathNode];
      expect(group.clip?.bounds).toEqual([4, 4, 9, 9]);
      const [inner] = group.children as [GroupNode];
      expect(inner.clip?.bounds).toEqual([2, 2, 7, 7]);
      expect(flat(inner.children)).toMatchObject([{ fill: { color: [0, 0, 1, 0] } }, { fill: { color: [1, 0, 0, 0] } }, { fill: { color: [0, 1, 0, 0] } }]);
      expect(group.bounds).toEqual([4, 4, 7, 7]);
      expect(next).toMatchObject({ type: 'path', bounds: [0, 0, 1, 1] });
      // One shape written twice, to be painted and to cut, cuts once.
      const twice = read(`q\n${square(2, 2, 5, 'W\nf')}\n${square(2, 2, 5, 'W\nn')}\n${content}\nQ`).layers[0]!.nodes[0] as GroupNode;
      expect(twice).toMatchObject({ clip: { bounds: [2, 2, 7, 7] }, children: [{ type: 'path' }, { type: 'path' }] });
    });

    it('cuts all that follows in the layer when the shape is in no group', () => {
      const scene = parsePgf(
        pgf([
          { name: 'Cut', body: `${content}\n0 0 1 0 k\n0 0 0 1 K\n4 w\n${square(2, 2, 5, 'W\nb')}\n${content}\nu\n${content}\nU` },
          { name: 'Whole', body: content },
        ]),
      );
      const [before, group, line] = scene.layers[0]!.nodes as [PathNode, GroupNode, PathNode];
      expect(before).toMatchObject({ type: 'path', bounds: [0, 0, 9, 9] });
      expect(group).toMatchObject({ clip: { bounds: [2, 2, 7, 7] }, bounds: [2, 2, 7, 7] });
      expect(group.children).toMatchObject([{ fill: { color: [0, 0, 1, 0] } }, { fill: { color: [1, 0, 0, 0] } }, { type: 'group' }]);
      // The shape's own line is whole, and over all of it.
      expect(line).toMatchObject({ type: 'path', stroke: { width: 4 } });
      expect(scene.layers[0]!.nodes).toHaveLength(3);
      expect(scene.layers[1]!.nodes).toMatchObject([{ type: 'path' }]);
    });
  });

  it('puts a gradient on the line of a path when it is written for the line', () => {
    const fade = GRADIENT(['1 0 0 0 1 1 6 50 100 %_BS', '0 0 1 0 1 1 6 50 0 %_BS']);
    const use = (paint: string) => `0 1 0 0 k\n0 0 0 1 K\n1 Bb\n1 (Fade) 0 0 0 100 1 0 0 1 0 0 Bg\n${square(0, 0, 5, paint)}\n2 BB`;
    const [line] = paths(use('s'), fade);
    expect(line!.stroke?.paint).toMatchObject({ kind: 'linear', stops: [{ color: [0, 0, 1, 0] }, { color: [1, 0, 0, 0] }] });
    expect(line!.fill).toBeUndefined();
    // The fill of the same path keeps its own colour.
    const [both] = paths(use('b'), fade);
    expect(both).toMatchObject({ fill: { kind: 'solid', color: [0, 1, 0, 0] }, stroke: { paint: { kind: 'linear' } } });
    expect(parsePgf(pgf([{ name: 'A', body: use('s') }], fade)).unsupported).toEqual({});
  });

  it('makes one object of a compound path', () => {
    const all = paths(`*u\n1 0 0 0 k\n${square(0, 0, 20)}\n${square(5, 5, 10)}\n*U`);
    expect(all).toHaveLength(1);
    expect(all[0]!.outlines).toHaveLength(2);
  });

  it('puts the highlight of a radial blend where the file says, counterclockwise on the page', () => {
    const glow = '%AI5_BeginGradient: (Glow)\n(Glow) 1 2 Bd\n[\n1 0 0 0 1 1 6 50 100 %_BS\n0 0 1 0 1 1 6 50 0 %_BS\nBD\n%AI5_EndGradient\n';
    // The highlight sits 6 to the left of the middle and 4 above it: 146.31° at 0.7211 of the radius.
    const use = `Bb\n-6 4 146.31 0.7211 Bh\n1 (Glow) 0 0 0 1 1 0 0 1 0 0 Bg\n10 0 0 -10 50 50 Bm\n${square(40, 40, 20)}\n0 BB`;
    const fill = paths(use, glow)[0]!.fill;
    if (fill?.kind !== 'radial') throw new Error('not a radial blend');
    const [a, b, c, d] = fill.matrix;
    const [x, y] = fill.focus;
    expect([a * x + c * y, b * x + d * y]).toEqual([expect.closeTo(-6, 2), expect.closeTo(4, 2)]);
  });

  it('reads gradient stops from new and old versions alike', () => {
    const use = `Bb\n1 (Fade) 0 0 0 100 1 0 0 1 0 0 Bg\n${square(0, 0, 5)}\n0 BB`;
    const stops = (list: string[]) => {
      const fill = paths(use, GRADIENT(list)).find((p) => p.fill?.kind === 'linear')?.fill;
      return fill?.kind === 'linear' ? fill.stops.map((s) => [s.at, s.color, s.alpha]) : undefined;
    };
    expect(stops(['1 0 0 0 1 0.5 6 50 100 %_BS', '0 0 1 0 1 1 6 50 0 %_BS'])).toEqual([
      [0, [0, 0, 1, 0], 1],
      [1, [1, 0, 0, 0], 0.5],
    ]);
    expect(stops(['1 0 0 0 1 50 100 %_BS', '0 0 1 0 1 50 0 %_BS'])).toEqual([
      [0, [0, 0, 1, 0], 1],
      [1, [1, 0, 0, 0], 1],
    ]);
    // Version 8 hid its stops from older readers, and versions 5 to 7 only their last word.
    for (const old of [
      ['%_1 0 0 0 1 50 100 Bs', '%_0 0 1 0 1 50 0 Bs'],
      ['1 0 0 0 1 50 100 %_Bs', '0 0 1 0 1 50 0 %_Bs'],
    ]) {
      expect(stops(old), old[0]).toEqual([
        [0, [0, 0, 1, 0], 1],
        [1, [1, 0, 0, 0], 1],
      ]);
    }
    // A newer file repeats its stops the old way, without what old readers did not know: its own are the ones read.
    expect(stops(['1 0 0 0 1 0.5 6 50 100 %_BS', '%_1 0 0 0 1 50 100 Bs', '0 0 1 0 1 1 6 50 0 %_BS', '%_0 0 1 0 1 50 0 Bs'])).toEqual([
      [0, [0, 0, 1, 0], 1],
      [1, [1, 0, 0, 0], 0.5],
    ]);
  });

  describe('a document from before layers', () => {
    const old = plainDocument(`1 0 0 0 k\n${square(10, 20, 30)}`);

    it('is read as one layer that runs from the setup to the trailer', () => {
      const scene = parsePgf(old);
      expect(scene.layers.map((layer) => layer.nodes.length)).toEqual([1]);
      expect(scene.layers[0]!.nodes[0]).toMatchObject({ type: 'path', fill: { kind: 'solid', color: [1, 0, 0, 0] }, bounds: [10, 20, 40, 50] });
      // What follows the trailer prints the page: it is no art, and nothing is left out.
      expect(scene.unsupported).toEqual({});
      expect(scene.incomplete).toBeUndefined();
    });

    it('is said to stop when its trailer is missing', () => {
      const whole = toLatin(old);
      const cut = parsePgf(bytes(whole.slice(0, whole.indexOf('%%PageTrailer'))));
      expect(cut.layers[0]!.nodes).toHaveLength(1);
      expect(cut.incomplete).toBe(true);
    });

    it('has no layer when it has no art', () => {
      expect(parsePgf(plainDocument('')).layers).toEqual([]);
    });
  });

  it('starts the art at the first layer, not where the code in front of it names one', () => {
    const scene = read(`1 0 0 0 k\n${square(0, 0, 5)}`, '/layer (%AI5_BeginLayer) def\n1 2 Zq\n');
    expect(scene.layers.map((layer) => layer.nodes.length)).toEqual([1]);
    expect(scene.unsupported).toEqual({});
    expect(scene.incomplete).toBeUndefined();
  });

  it('uses the screen colours of an RGB document', () => {
    const scene = read(`0.1 0.2 0.3 0 1 0.5 0 Xa\n${square(0, 0, 5)}`, '', true);
    expect(scene.colorMode).toBe('rgb');
    expect((scene.layers[0]!.nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [1, 0.5, 0, 0] });
  });

  it('counts art that is kept as a piece of PDF, and leaves the curves behind expanded art alone', () => {
    const foreign = ['/ForeignObject :', '1 /Version ,', '0 0 9 9  /Bounds ,', '/Data ,', '%,u@!!/MSk8%41#ocdN', '%~>', ';'].join('\n');
    expect(read(`${foreign}\n${square(0, 0, 5)}`)).toMatchObject({ unsupported: { foreign: 1 }, counts: { paths: 1 } });
    expect(read(`(00006400) Xt 0 XD\n${square(0, 0, 5)}`).unsupported).toEqual({});
  });

  it('says what it left out', () => {
    expect(read(`5 A\n1 As\n2 Zz\n${square(0, 0, 5)}`).unsupported).toEqual({ instruction: 1 });
    // The resolution of an object, and the marks around art that text runs around, change nothing in the picture.
    expect(read(`800 Ar\n*w\n${square(0, 0, 5)}\n*W`).unsupported).toEqual({});
  });

  it('gives a document on the large canvas its real size', () => {
    const body = `2 w\n0 0 0 1 K\n${square(10, 20, 30, 's')}`;
    const scene = read(body, '%AI24_LargeCanvasScale: 10\n');
    expect(scene.artboards[0]).toMatchObject({ x: 0, top: 1000, width: 2000, height: 1000 });
    const [all] = scene.layers[0]!.nodes as [GroupNode];
    expect(all.matrix).toEqual([10, 0, 0, 10, 0, 0]);
    const [plain] = read(body, '%AI24_LargeCanvasScale: 1\n').layers[0]!.nodes as [PathNode];
    expect(all.children).toEqual([plain]);
    expect(all.bounds).toEqual(plain.bounds.map((v) => v * 10));
  });

  it('reads the cap, the corner, the width, the limit and the dashes of a line, alone or together', () => {
    const strokes = paths(
      `1 J 2 j 0.5 w 4 M [3 -2.5]1.5 d\n${square(0, 0, 5, 's')}\n2 J\n5e-1 w\n${square(0, 0, 5, 's')}\n0 J 0 j 1 w 10 M []0 d\n${square(0, 0, 5, 's')}`,
    ).map(({ stroke }) => [stroke!.cap, stroke!.join, stroke!.width, stroke!.miter, stroke!.dash, stroke!.dashOffset]);
    expect(strokes).toEqual([
      [1, 2, 0.5, 4, [3, -2.5], 1.5],
      [2, 2, 0.5, 4, [3, -2.5], 1.5],
      [0, 0, 1, 10, [], 0],
    ]);
  });

  it('puts a named ink on a plate of its own, at its tint', () => {
    const scene = read(`0 0.5 1 0 (Orange) 0.25 x\n${square(0, 0, 5)}\n0 0.5 1 0 0.9 0.5 0.1 (Orange) 0 1 XX\n${square(9, 0, 5, 's')}`);
    expect(scene.spots).toEqual([{ name: 'Orange', looksLike: [0, 0.5, 1, 0] }]);
    const [fill, stroke] = scene.layers[0]!.nodes as PathNode[];
    expect(fill!.fill).toEqual({ kind: 'solid', color: [0, 0, 0, 0], spots: [[0, 0.75]] });
    expect(stroke!.stroke!.paint).toEqual({ kind: 'solid', color: [0, 0, 0, 0], spots: [[0, 1]] });
  });

  it('mixes a swatch that is not an ink from the press inks', () => {
    const scene = read(`0 0.5 1 0 (Brand orange) 0.5 0 Xk\n${square(0, 0, 5)}`, '%%CMYKCustomColor: 0 0.5 1 0 (Brand orange)\n');
    expect(scene.spots).toEqual([]);
    expect((scene.layers[0]!.nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0, 0.25, 0.5, 0] });
  });

  it('prints the registration colour on every plate', () => {
    const scene = read(`1 1 1 1 ([Registration]) 0 Xs\n${square(0, 0, 5)}\n0 0.5 1 0 (Orange) 0 x\n${square(9, 0, 5)}`);
    expect((scene.layers[0]!.nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [1, 1, 1, 1], spots: [[0, 1]] });
  });

  it('keeps a named ink as a plain colour in an RGB document', () => {
    const scene = read(`0 0.5 1 0 1 0.5 0 (Orange) 0.5 1 Xx\n${square(0, 0, 5)}`, '', true);
    expect(scene.spots.map((spot) => spot.name)).toEqual(['Orange']);
    expect((scene.layers[0]!.nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [1, 0.75, 0.5, 0] });
  });

  it('gives a blend its named inks only when the swatch says they are inks, and only once it is used', () => {
    const gradient = (name: string) =>
      `%AI5_BeginGradient: (${name})\n(${name}) 0 2 Bd\n[\n0 0.5 1 0 (Orange) 0 3 50 100 %_BS\n0 1 1 0 (Brand red) 0 3 50 0 %_BS\nBD\n%AI5_EndGradient\n`;
    const palette = '%AI5_BeginPalette\n0 0.5 1 0 (Orange) 0 x\n(Orange) Pc\n0 1 1 0 (Brand red) 0 0 Xk\n(Brand red) Pc\n%AI5_EndPalette\n';
    const used = `Bb\n1 (Used) 0 0 0 10 1 0 0 1 0 0 Bg\n${square(0, 0, 5)}\n0 BB`;
    const scene = read(used, palette + gradient('Used') + gradient('Unused'));
    const fill = (scene.layers[0]!.nodes[0] as PathNode).fill;
    expect(scene.spots.map((spot) => spot.name)).toEqual(['Orange']);
    expect(fill?.kind === 'linear' && fill.stops).toEqual([
      { at: 0, alpha: 1, color: [0, 1, 1, 0] },
      { at: 1, alpha: 1, color: [0, 0, 0, 0], spots: [[0, 1]] },
    ]);
    expect(read(square(0, 0, 5), palette + gradient('Unused')).spots).toEqual([]);
  });

  it('keeps every named ink of a mesh for its own plate, beside the press inks', () => {
    const corner = (inks: string, x: number, y: number) => `%_[${inks} 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const ink = (mix: string, name: string) => `%_[${mix} /DeviceCMYK (${name}) /Separation]`;
    const mesh = (inks: string[], amounts: string[]) =>
      [
        '/Mesh X!',
        '%_[1 1 ] /Size X#',
        `%_[ ${inks.join('\n').slice(2)}`,
        `%_${inks.length} /NChannel] /CS X#`,
        ...amounts.map((v, i) => corner(v, i === 1 || i === 2 ? 9 : 0, i > 1 ? 9 : 0)),
        '%_/E X#',
        '%_/End X!',
      ].join('\n');
    // The list names the inks last to first, and the amounts come first to last.
    const inks = [ink('0 0.5 1 0', 'Orange'), ink('1 0 0 0', 'Cyan')];
    const read1 = (rgb = false) => parsePgf(pgf([{ name: 'A', body: mesh(inks, ['1 0', '0.5 0.25', '0 1', '0 0']) }], '', rgb));
    const scene = read1();
    expect(scene.unsupported).toEqual({});
    expect(scene.spots).toEqual([{ name: 'Orange', looksLike: [0, 0.5, 1, 0] }]);
    const [node] = scene.layers[0]!.nodes as [MeshNode];
    expect([...node.patches.subarray(24)]).toEqual([1, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(node.named).toMatchObject([{ canvas: 0 }]);
    expect(node.named![0]!.patches.subarray(0, 24)).toEqual(node.patches.subarray(0, 24));
    expect([...node.named![0]!.patches.subarray(24)]).toEqual([0, 0, 0, 0, 0.25, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    // An RGB document has no plates: there it is the mix.
    const [mixed] = read1(true).layers[0]!.nodes as [MeshNode];
    expect(mixed.named).toBeUndefined();
    // The fourteenth ink: past the twelfth there is no plate left, and that is counted.
    const many = Array.from({ length: 14 }, (_, i) => mesh([ink('0 0.5 1 0', `Ink ${i}`)], ['1', '1', '1', '1']));
    const full = read(many.join('\n'));
    expect(full.unsupported).toEqual({ 'named-ink': 2 });
    const nodes = full.layers[0]!.nodes as MeshNode[];
    expect(nodes.map((one) => one.named?.map((part) => part.canvas) ?? [])).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3].map((c) => [c]).concat([[], []]));
    expect([...nodes[13]!.patches.subarray(24, 28)]).toEqual([0, 0.5, 1, 0]);
  });

  it('reads mesh corners in every way numbers are written', () => {
    const corner = (color: string, x: number, y: number) => `%_[${color} 1 ${x} ${y} ${x} ${y} 1 ${x} -0 1 ] /N X#`;
    const mesh = [
      '/Mesh X!',
      '%_[1 1 ] /Size X#',
      '%_/DeviceCMYK /CS X#',
      corner('.5 0 1e-1 0', 0, 0),
      corner('0.5 0 0 0', 10, 0),
      corner('0 0 0 1', 10, 10),
      corner('0 0 0 0.25', 0, 10),
      '%_/E X#',
      '%_/End X!',
    ].join('\n');
    const [node] = read(mesh).layers[0]!.nodes;
    expect(node!.type === 'mesh' && [...node!.patches.slice(24, 28)].map((v) => +v.toFixed(3))).toEqual([0.5, 0, 0.1, 0]);
  });

  it('keeps how opaque each point of a mesh is, and reads plain greys in a mesh that goes on in inks', () => {
    const corner = (color: string, x: number, y: number) => `%_[${color} ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const solid = [corner('1 0 0 0 1', 0, 0), corner('1 0 0 0 1', 9, 0), corner('1 0 0 0 1', 9, 9), corner('1 0 0 0 1', 0, 9)];
    const fading = [corner('0.25 1', 0, 9), corner('0.25 1', 9, 9), '%_/DeviceCMYK /CS X#', corner('0 1 0 0 0', 9, 18), corner('0 1 0 0 0.5', 0, 18)];
    const meshOf = (...patches: string[][]) =>
      read(['/Mesh X!', ...patches.flatMap((patch) => [...patch, '%_/E X#']), '%_/End X!'].join('\n')).layers[0]!.nodes[0] as MeshNode;
    expect(meshOf(solid)).not.toHaveProperty('opacities');
    const both = meshOf(solid, fading);
    expect([...both.opacities!]).toEqual([1, 1, 1, 1, 1, 1, 0, 0.5]);
    expect([...both.patches.slice(40 + 24, 40 + 36)]).toEqual([0, 0, 0, 0.75, 0, 0, 0, 0.75, 0, 1, 0, 0]);
  });

  it('reads a mesh of the first version, whose points have no opacity', () => {
    const corner = (color: string, x: number, y: number) => `%_[${color} ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const grey = [corner('0.25', 0, 0), corner('0.25', 9, 0)];
    const red = [corner('1 0.5 0.25', 9, 9), corner('1 0.5 0.25', 0, 9)];
    const mesh = ['/Mesh X!', '%_1 /Version X#', ...grey, '%_/DeviceRGB /CS X#', ...red, '%_/E X#', '%_/End X!'].join('\n');
    const node = read(mesh, undefined, true).layers[0]!.nodes[0] as MeshNode;
    expect(node).not.toHaveProperty('opacities');
    expect([...node.patches.slice(24, 40)]).toEqual([0.25, 0.25, 0.25, 0, 0.25, 0.25, 0.25, 0, 1, 0.5, 0.25, 0, 1, 0.5, 0.25, 0]);
  });

  it('gives a mesh the look written after it, and none where the file says it has none', () => {
    const corner = (x: number, y: number) => `%_[1 0 0 0 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const mesh = ['/Mesh X!', '%_/DeviceCMYK /CS X#', corner(0, 0), corner(9, 0), corner(9, 9), corner(0, 9), '%_/E X#', '%_/End X!'];
    const nodes = read([...mesh, '1 0.5 0 0 0 Xy', '6 () XW', ...mesh, '9 () XW'].join('\n')).layers[0]!.nodes;
    expect(nodes.map(({ blend, opacity }) => [blend, opacity])).toEqual([
      ['multiply', 0.5],
      ['source-over', 1],
    ]);
  });

  it('cuts a mesh patch at an extra anchor on a side', () => {
    /** A corner with its handles a third of the way to the next corner and to the one before. */
    const corner = (at: number[], next: number[], before: number[]) => {
      const third = (to: number[]) => `${at[0]! + (to[0]! - at[0]!) / 3} ${at[1]! + (to[1]! - at[1]!) / 3}`;
      return `%_[1 0 0 0 1 ${at[0]} ${at[1]} ${third(next)} 1 ${third(before)} 1 ] /N X#`;
    };
    const [a, b, c, d] = [
      [0, 0],
      [90, 0],
      [90, 90],
      [0, 90],
    ] as const;
    // The bottom side dips to an anchor half way along: the point, its handle back, its handle onward.
    const dip = [45, -40];
    const sides = [
      corner([...a], dip, [...d]),
      '%_[45 -40 20 -40 70 -40 ] /S X#',
      corner([...b], [...c], dip),
      corner([...c], [...d], [...b]),
      corner([...d], [...a], [...c]),
    ];
    const [node] = read(['/Mesh X!', '%_/DeviceCMYK /CS X#', ...sides, '%_/E X#', '%_/End X!'].join('\n')).layers[0]!.nodes;
    expect(node!.type).toBe('mesh');
    const patches = node!.type === 'mesh' ? node!.patches : new Float32Array(0);
    expect(patches.length / 40).toBe(2);
    // The first ends in the anchor.
    expect([...patches.subarray(6, 8)]).toEqual(dip);
    expect(node!.bounds[1]).toBeLessThan(-30);
    expect(node!.bounds[3]).toBeCloseTo(90, 4);
  });

  it('gives two patches the same line where they meet, extra anchors and all', () => {
    const corner = (x: number, y: number) => `%_[1 0 0 0 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    // Written the same way for the patch below, where it is the third side, and for the one above, where it is the first.
    const shared = ['%_[30 60 20 55 40 65 ] /S X#', '%_[60 40 50 35 70 45 ] /S X#'];
    const below = [corner(0, 0), corner(90, 0), corner(90, 50), ...shared, corner(0, 50), '%_/E X#'];
    const above = [corner(0, 50), ...shared, corner(90, 50), corner(90, 100), corner(0, 100), '%_/E X#'];
    const [node] = read(['/Mesh X!', '%_/DeviceCMYK /CS X#', ...below, ...above, '%_/End X!'].join('\n')).layers[0]!.nodes as [MeshNode];
    expect(node.patches.length / 40).toBe(6);
    /** Points of a patch, in the order they are asked for. */
    const points = (patch: number, order: number[]) => order.map((i) => [...node.patches.subarray(patch * 40 + i * 2, patch * 40 + i * 2 + 2)].map(Math.round));
    for (const piece of [0, 1, 2]) expect(points(piece, [9, 8, 7, 6])).toEqual(points(piece + 3, [0, 1, 2, 3]));
    expect(points(1, [9, 8, 7, 6])).toEqual([
      [30, 60],
      [40, 65],
      [50, 35],
      [60, 40],
    ]);
  });

  it('counts a mesh patch whose colours do not fit its colour space', () => {
    const corner = (x: number, y: number) => `%_[1 0.5 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const corners = [corner(0, 0), corner(9, 0), corner(9, 9), corner(0, 9)];
    const mesh = ['/Mesh X!', '%_/DeviceRGB /CS X#', ...corners, '%_/E X#', '%_/End X!'].join('\n');
    expect(read(mesh, undefined, true).unsupported.shading).toBe(1);
  });

  it('counts a mesh patch that is missing a corner', () => {
    const corner = (x: number, y: number) => `%_[0 0 0 1 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const whole = [corner(0, 0), corner(9, 0), corner(9, 9), corner(0, 9), '%_/E X#'];
    const short = [corner(20, 0), corner(29, 0), '%_[0 0 0 1 1 29 ] /N X#', corner(20, 9), '%_/E X#'];
    const scene = read(['/Mesh X!', '%_/DeviceCMYK /CS X#', ...whole, ...short, '%_/E X#', '%_/End X!'].join('\n'));
    const [node] = scene.layers[0]!.nodes;
    expect(node!.type === 'mesh' && node!.patches.length).toBe(40);
    expect(scene.unsupported.shading).toBe(1);
  });

  describe('pictures', () => {
    const inks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18];
    const after = `0 0 0 1 k\n${square(50, 0, 5)}`;
    const nodes = (body: string) => read(body).layers[0]!.nodes;

    it('reads a picture whose rows run down from its corner', () => {
      const scene = read(`${picture(10, 50, 2, 2, 4, { samples: inks })}\n${after}`);
      const [image, next] = scene.layers[0]!.nodes as [ImageNode, PathNode];
      expect(image).toMatchObject({ type: 'image', width: 2, height: 2, channels: 4, alpha: false, bounds: [10, 48, 12, 50] });
      expect([...image.samples]).toEqual(inks);
      // The top left corner of the square the picture fills is the corner the file names.
      expect(image.matrix).toEqual([2, 0, 0, 2, 10, 48]);
      expect(next.type).toBe('path');
      expect(scene.unsupported).toEqual({});
    });

    it('keeps the transparency that follows the colours, which the count in the file leaves out', () => {
      const [image, next] = nodes(`${picture(0, 9, 2, 2, 3, { samples: inks.slice(0, 12), transparency: [0, 85, 170, 255] })}\n${after}`) as [
        ImageNode,
        PathNode,
      ];
      expect(image.alpha).toBe(true);
      expect([...image.samples]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14]);
      expect([...image.sheer!]).toEqual([0, 85, 170, 255]);
      // What comes after the picture is art again, not what is left of the samples.
      expect(next).toMatchObject({ type: 'path', bounds: [50, 0, 55, 5] });
    });

    it('keeps only the part that shows of a large picture, where it was', () => {
      const [width, height] = [2048, 1024];
      const see = new Uint8Array(width * height);
      const grey = new Uint8Array(width * height);
      // One pixel shows: the 1001st of the 301st row from the top.
      see[300 * width + 1000] = 255;
      grey[300 * width + 1000] = 77;
      const latin = (bytes: Uint8Array) =>
        Array.from({ length: height }, (_, y) => String.fromCharCode(...bytes.subarray(y * width, (y + 1) * width))).join('');
      const empty = picture(10, 2000, width, height, 1, { samples: [], transparency: [0] });
      const [image] = nodes(empty.replace(/XI\n[^%]*%%EndData/, () => `XI\n${latin(grey)}${latin(see)}%%EndData`)) as [ImageNode];
      expect(image).toMatchObject({ width: 192, height: 192 });
      const at = image.sheer!.indexOf(255);
      expect(image.samples[at]).toBe(77);
      const [column, row] = [at % 192, Math.floor(at / 192)];
      const [a, , , d, x, y] = image.matrix;
      expect(x + (a * column) / 192).toBeCloseTo(10 + 1000, 6);
      expect(y + d - (d * row) / 192).toBeCloseTo(2000 - 300, 6);
    });

    it('reads a picture inside an opacity mask', () => {
      const soft = picture(0, 9, 2, 2, 1, { samples: [0, 64, 128, 255], transparency: [255, 255, 0, 0] });
      const scene = read(`${square(0, 0, 9)}\n${opacityMask(soft)}\n${after}`);
      const [owner, next] = scene.layers[0]!.nodes as [PathNode, PathNode];
      expect(owner.mask?.nodes).toMatchObject([{ type: 'image', width: 2, height: 2, channels: 1, alpha: true }]);
      expect(next).toMatchObject({ type: 'path', bounds: [50, 0, 55, 5] });
      expect(scene.counts).toMatchObject({ paths: 2, images: 0, masks: 1 });
    });

    it('reads the samples of old versions, written as hex or after the sizes', () => {
      for (const way of [{ hex: true }, { hex: true, early: true }, { early: true }]) {
        const [image, next] = nodes(`${picture(0, 9, 2, 2, 4, { samples: inks, ...way })}\n${after}`) as [ImageNode, PathNode];
        expect([...image.samples], JSON.stringify(way)).toEqual(inks);
        expect(next.type).toBe('path');
      }
    });

    it('keeps a picture that comes again once, also in another colour', () => {
      const grey = picture(0, 9, 2, 1, 1, { samples: [64, 128], transparency: [255, 9], coloured: 2 });
      const other = picture(0, 9, 2, 1, 1, { samples: [64, 129], transparency: [255, 9], coloured: 2 });
      const [one, two, three] = nodes(`1 0 0 0 k\n${grey}\n0 1 0 0 k\n${grey}\n${other}`) as [ImageNode, ImageNode, ImageNode];
      expect([two.samples, two.sheer]).toEqual([one.samples, one.sheer]);
      expect(two.samples).toBe(one.samples);
      expect(two.sheer).toBe(one.sheer);
      expect([one.tint, two.tint]).toEqual([{ color: [1, 0, 0, 0] }, { color: [0, 1, 0, 0] }]);
      expect([...three.samples]).toEqual([64, 129]);
    });

    it('counts a picture that is cut short or of a kind it cannot draw', () => {
      expect(read(picture(0, 9, 2, 2, 4, { samples: inks.slice(0, 9) })).unsupported).toEqual({ image: 1 });
      expect(read(picture(0, 9, 1000000, 1000000, 4, { samples: inks, hex: true })).unsupported).toEqual({ image: 1 });
    });

    it('paints a picture of one bit a pixel in the fill and leaves the rest open', () => {
      // Three pixels a row: a 0 leaves the colour, a 1 leaves nothing.
      const bits = picture(0, 9, 3, 2, 1, { samples: [0b01000000, 0b10100000], coloured: 1 });
      const [image] = nodes(`0.2 0.4 0 0 k\n${bits}`) as [ImageNode];
      expect(image).toMatchObject({ width: 3, height: 2, channels: 1, alpha: true, hard: true, tint: { color: [0.2, 0.4, 0, 0] } });
      expect([...image.samples]).toEqual([0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0]);
      const [light] = read(`0 0 0 0 1 0.6 0 Xa\n${bits}`, '', true).layers[0]!.nodes as [ImageNode];
      expect(light.tint).toEqual({ color: [1, 0.6, 0, 0] });
    });

    it('keeps a grey picture in tints of the fill as it is, with the colour beside it', () => {
      const grey = picture(0, 9, 3, 1, 1, { samples: [0, 153, 255], coloured: 2 });
      const [image] = nodes(`0 1 0.5 0 k\n${grey}`) as [ImageNode];
      expect(image).toMatchObject({ channels: 1, alpha: false, tint: { color: [0, 1, 0.5, 0] } });
      expect([...image.samples]).toEqual([0, 153, 255]);
    });

    it('keeps the named ink a picture is painted in, and counts one it cannot tell', () => {
      const grey = picture(0, 9, 2, 1, 1, { samples: [0, 255], coloured: 2 });
      const scene = read(`0 0.5 1 0 (Orange) 0.25 x\n${grey}`);
      expect(scene.layers[0]!.nodes).toMatchObject([{ channels: 1, tint: { color: [0, 0, 0, 0], spots: [[0, 0.75]] } }]);
      expect(scene.spots.map((spot) => spot.name)).toEqual(['Orange']);
      expect(scene.unsupported).toEqual({});
      const other = grey.replace('() 1 XG', '() 1 XG\n[ 0 0.5 1 0 /DeviceCMYK (Orange) /Separation] XC');
      expect(read(`0 0.5 1 0 (Orange) 0 x\n${other}`).unsupported).toEqual({});
      expect(read(`0 0 0 1 k\n${other}`).unsupported).toEqual({ 'named-ink': 1 });
    });

    it('steps over a picture kept for editing only, such as the one a tracing was made from', () => {
      const scene = read(`${behind(picture(0, 9, 2, 2, 4, { samples: inks }))}\n${after}\n(Adobe Vectorized Object) 1 0 0 XP`);
      expect(scene.layers[0]!.nodes).toMatchObject([{ type: 'path', bounds: [50, 0, 55, 5] }]);
      expect([scene.counts.images, scene.unsupported]).toEqual([0, {}]);
    });

    const place = [1, 0, 0, -1, 0, 100];

    it('shows the small copy a file keeps of a picture it links to, and names the picture’s file', () => {
      const linked = linkedPicture('C:\\\\art\\\\photo.jpg', place, [10, 20, 30, 40], { width: 2, height: 1, pixels: [1, 2, 3, 4, 5, 6] });
      const scene = read(`${linked}\n${after}`);
      const [image, next] = scene.layers[0]!.nodes as [ImageNode, PathNode];
      expect(image).toMatchObject({ type: 'image', width: 2, height: 1, channels: 3, alpha: false, matrix: [20, 0, 0, 20, 10, 60], bounds: [10, 60, 30, 80] });
      expect([...image.samples]).toEqual([1, 2, 3, 4, 5, 6]);
      expect(next).toMatchObject({ type: 'path', bounds: [50, 0, 55, 5] });
      expect([scene.links, scene.unsupported]).toEqual([['photo.jpg'], { 'linked-image': 1 }]);
    });

    it('draws a crossed box where a linked picture belongs when the file keeps no copy of it', () => {
      const scene = read(`${linkedPicture('photo.jpg', place, [10, 20, 30, 40])}\n${after}`);
      const [box, next] = scene.layers[0]!.nodes as [PathNode, PathNode];
      expect(box).toMatchObject({ type: 'path', bounds: [10, 60, 30, 80], stroke: { width: 0 } });
      expect(box.fill).toBeUndefined();
      expect(next.bounds).toEqual([50, 0, 55, 5]);
      expect([scene.links, scene.unsupported]).toEqual([['photo.jpg'], { 'linked-image': 1 }]);
    });
  });

  describe('symbols', () => {
    const dot = symbol('Dot', `1 0 0 0 k\n${square(-5, -5, 10)}`);
    // Where the artwork's origin lies on Illustrator's own canvas.
    const ruler = textDocument([], { ruler: '1000 2000' });
    const first = (body: string, setup: string) => read(body, setup).layers[0]!.nodes[0] as GroupNode;

    it('sets a symbol down wherever it is used, as one object that shares the symbol’s art', () => {
      const scene = read(`${symbolInstance('Dot', [2, 0, 0, -2, 50, 40])}\n${symbolInstance('Dot', [1, 0, 0, -1, 100, 40])}`, dot);
      const [one, two] = scene.layers[0]!.nodes as [GroupNode, GroupNode];
      expect(one).toMatchObject({ type: 'group', matrix: [2, 0, 0, -2, 50, 40], bounds: [40, 30, 60, 50] });
      expect(two).toMatchObject({ type: 'group', matrix: [1, 0, 0, -1, 100, 40], bounds: [95, 35, 105, 45] });
      expect(one.children).toMatchObject([{ type: 'path', fill: { color: [1, 0, 0, 0] }, bounds: [-5, -5, 5, 5] }]);
      expect(two.children).toBe(one.children);
      expect(scene.unsupported).toEqual({});
    });

    it('gives a symbol the look that follows it', () => {
      expect(first(symbolInstance('Dot', [1, 0, 0, -1, 9, 9], '1 0.4 0 0 0 Xy\n6 () XW'), dot)).toMatchObject({
        type: 'group',
        opacity: 0.4,
        blend: 'multiply',
      });
    });

    it('turns what a symbol places by a matrix of its own back into the symbol’s space', () => {
      // Only outlines are written in the symbol's space. The rest is written as if it sat on Illustrator's canvas.
      const blend = `Bb\n1 (Fade) 0 0 0 100 1 0 0 1 0 0 Bg\n10 0 0 -10 -990 1995 Xm\n${square(0, 0, 5)}\n0 BB`;
      const art = [symbolInstance('Dot', [1, 0, 0, -1, -980, 2000]), picture(-995, 1990, 2, 2, 4, { samples: Array<number>(16).fill(9) }), blend];
      const setup = dot + symbol('Pair', art.join('\n')) + GRADIENT(['1 0 0 0 1 1 6 50 100 %_BS', '0 0 1 0 1 1 6 50 0 %_BS']) + ruler;
      const scene = read(symbolInstance('Pair', [1, 0, 0, -1, 100, 50]), setup);
      const [pair] = scene.layers[0]!.nodes as [GroupNode];
      const [inner, image, shape] = pair.children as [GroupNode, ImageNode, PathNode];
      expect(inner).toMatchObject({ type: 'group', matrix: [1, 0, 0, 1, 20, 0], bounds: [15, -5, 25, 5] });
      expect(image).toMatchObject({ type: 'image', matrix: [2, 0, 0, -2, 5, 12], bounds: [5, 10, 7, 12] });
      expect(shape.fill).toMatchObject({ kind: 'linear', matrix: [10, 0, 0, 10, 10, 5] });
      expect(pair.bounds).toEqual([100, 38, 125, 55]);
      expect(scene.unsupported).toEqual({});
    });

    it('counts a symbol that is not in the file, and one that holds itself', () => {
      expect(read(symbolInstance('Gone', [1, 0, 0, -1, 0, 0]), dot).unsupported).toEqual({ symbol: 1 });
      const loop = symbol('Loop', `${symbolInstance('Loop', [1, 0, 0, -1, -1000, 2000])}\n0 0 0 1 k\n${square(0, 0, 5)}`);
      const scene = read(symbolInstance('Loop', [1, 0, 0, -1, 0, 0]), loop + ruler);
      expect(scene.unsupported).toEqual({ symbol: 1 });
      expect((scene.layers[0]!.nodes[0] as GroupNode).children).toMatchObject([{ type: 'path', bounds: [0, 0, 5, 5] }]);
    });

    it('counts a symbol that was changed in the one place where it is set down', () => {
      const changes = (inside: string) =>
        read(`${symbolInstance('Dot', [1, 0, 0, -1, 9, 9])}\n${behind(`/ArtDictionary :\n/Dictionary :\n${inside}; (AI19SymbolAppearanceMap) ,\n;`)}`, dot)
          .unsupported;
      expect(changes('/GObjRef :\n(Red) /ArtStyle\n;\n (id1) ,\n')).toEqual({ symbol: 1 });
      expect(changes('')).toEqual({});
    });

    it('counts what a symbol places by a matrix when the file does not say where its canvas lies', () => {
      const pair = symbol('Pair', symbolInstance('Dot', [1, 0, 0, -1, 20, 0]));
      expect(read(symbolInstance('Pair', [1, 0, 0, -1, 0, 0]), dot + pair).unsupported).toEqual({ symbol: 1 });
    });

    it('leaves the artwork’s own look as it was before the symbol was read', () => {
      const [, after] = read(`0 0 1 0 k\n${symbolInstance('Dot', [1, 0, 0, -1, 9, 9])}\n${square(50, 0, 5)}`, dot).layers[0]!.nodes as [GroupNode, PathNode];
      expect(after.fill).toEqual({ kind: 'solid', color: [0, 0, 1, 0] });
    });
  });

  describe('patterns', () => {
    const dots = pattern('Dots', [10, 20, 30, 40], `0 0 1 0 k\n${square(10, 20, 5)}`);
    const onPage = [1, 0, 0, -1, 0, 100];

    it('fills a shape with the tiles of a pattern, cut to the shape', () => {
      const scene = read(`${patternPaint('Dots', onPage)}\n${square(0, 0, 50)}`, dots);
      const [shape] = scene.layers[0]!.nodes as [GroupNode];
      expect(shape).toMatchObject({ type: 'group', bounds: [0, 0, 50, 50], clip: { bounds: [0, 0, 50, 50] } });
      const [tiles] = shape.children as [TilesNode];
      // The matrix places the corner of the tile's box, wherever the box lies in the tile's own space.
      expect(tiles).toMatchObject({ type: 'tiles', matrix: [1, 0, 0, -1, -10, 120], tile: { box: [10, 20, 30, 40] } });
      expect(tiles.tile.art.children).toMatchObject([{ type: 'path', fill: { color: [0, 0, 1, 0] }, bounds: [10, 20, 15, 25] }]);
      expect(tiles.tile.art.clip).toBeUndefined();
      expect(scene.unsupported).toEqual({});
    });

    it('reads a pattern once, however many shapes it fills', () => {
      const [one, two] = read(`${patternPaint('Dots', onPage)}\n${square(0, 0, 9)}\n${square(20, 0, 9)}`, dots).layers[0]!.nodes as [GroupNode, GroupNode];
      expect((two.children[0] as TilesNode).tile).toBe((one.children[0] as TilesNode).tile);
    });

    it('cuts a tile to its box when its art reaches past it', () => {
      const wide = pattern('Wide', [0, 0, 10, 10], square(-5, -5, 30));
      const [shape] = read(`${patternPaint('Wide', onPage)}\n${square(0, 0, 50)}`, wide).layers[0]!.nodes as [GroupNode];
      expect((shape.children[0] as TilesNode).tile.art).toMatchObject({ bounds: [0, 0, 10, 10], clip: { bounds: [0, 0, 10, 10] } });
    });

    it('draws the shape’s own line over its pattern', () => {
      const [shape] = read(`${patternPaint('Dots', onPage)}\n0 0 0 1 K\n2 w\n${square(0, 0, 50, 'B')}`, dots).layers[0]!.nodes as [GroupNode];
      const [filled, line] = shape.children as [GroupNode, PathNode];
      expect(filled.children).toMatchObject([{ type: 'tiles' }]);
      expect(line).toMatchObject({ type: 'path', stroke: { width: 2 } });
      expect(line.fill).toBeUndefined();
    });

    it('shows the tiles of a pattern through a line drawn in it', () => {
      const scene = read(`${patternPaint('Dots', onPage, 'P')}\n4 w\n${square(0, 0, 50, 's')}`, dots);
      const [shape] = scene.layers[0]!.nodes as [GroupNode];
      expect(shape.mask).toMatchObject({ clipping: true, inverted: false });
      const [line] = shape.mask!.nodes as [PathNode];
      // The tiles reach as far as the line does, past the outline.
      expect(line.bounds[0]).toBeLessThan(0);
      expect(shape.children).toMatchObject([{ type: 'tiles', bounds: line.bounds, tile: { box: [10, 20, 30, 40] } }]);
      // Paper white lets all of the tiles through.
      expect(line).toMatchObject({ type: 'path', stroke: { width: 4, paint: { kind: 'solid', color: [0, 0, 0, 0] } } });
      expect(line.fill).toBeUndefined();
      expect(scene.unsupported).toEqual({});
    });

    it('keeps a plain fill under a line drawn in a pattern', () => {
      const [shape] = read(`1 0 0 0 k\n${patternPaint('Dots', onPage, 'P')}\n${square(0, 0, 50, 'B')}`, dots).layers[0]!.nodes as [GroupNode];
      const [filled, line] = shape.children as [PathNode, GroupNode];
      expect(filled).toMatchObject({ type: 'path', fill: { color: [1, 0, 0, 0] } });
      expect(filled.stroke).toBeUndefined();
      expect(line).toMatchObject({ type: 'group', children: [{ type: 'tiles' }], mask: { clipping: true } });
    });

    it('counts a pattern that is not in the file, in a fill or on a line, and paints grey', () => {
      const gone = read(`${patternPaint('Gone', onPage)}\n${square(0, 0, 9)}`, dots);
      expect(gone.unsupported).toEqual({ pattern: 1 });
      expect((gone.layers[0]!.nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0, 0, 0, expect.closeTo(0.2)] });
      const line = read(`${patternPaint('Gone', onPage, 'P')}\n${square(0, 0, 9, 's')}`, dots);
      expect(line.unsupported).toEqual({ pattern: 1 });
      expect((line.layers[0]!.nodes[0] as PathNode).stroke?.paint).toEqual({ kind: 'solid', color: [0, 0, 0, expect.closeTo(0.2)] });
    });
  });

  describe('outlines and plain colours, which the kernel reads many lines at a time', () => {
    // With a space behind each such line it is left to the page, which reads one at a time.
    const oneByOne = (body: string) => body.replace(/^([-+.\de ]*(?:[A-Za-z]|As))(?=\r?$)/gm, '$1 ');
    const both = (body: string, setup?: string, rgb?: boolean) => {
      const scene = read(body, setup, rgb);
      expect(scene).toStrictEqual(read(oneByOne(body), setup, rgb));
      return scene;
    };
    const shapes = (scene: ReturnType<typeof read>) => flat(scene.layers[0]!.nodes) as PathNode[];

    it('come out the same, with every kind of segment, colour and paint', () => {
      const curves = '1 2 m\n3 4 l\n5 6 7 8 9 10 c\n11 12 13 14 V\n15 16 17 18 y\n1 0 v 0 L\n19 20 21 22 v';
      const body = ['f', 'F', 's', 'S', 'b', 'B', 'n', 'N'].map((paint, i) => `0.${i} 0 1 0.${i} k\r\n${i} As\n${curves}\n${paint}`).join('\n');
      const scene = both(`${body}\nf\n0 0 0 0 k\nn\n${square(-3, -2.5, 4)}`);
      expect(shapes(scene)).toHaveLength(7);
      expect(shapes(scene)[0]).toMatchObject({ fill: { kind: 'solid', color: [0, 0, 1, 0] }, bounds: [1, 0, 21, 22] });
      expect(both(`0.2 0.4 0 0.1 k\n${square(0, 0, 5)}`, '', true).colorMode).toBe('rgb');
    });

    it('come out the same however a number is written', () => {
      const numbers = [
        '0',
        '-0',
        '-',
        '.',
        '.5',
        '-.25',
        '+3',
        '1.',
        '007.50',
        '1e2',
        '-1.5E-3',
        '0.123456789012345',
        '0.12345678901234567',
        '0.1000000000000000000001',
      ]
        .concat(['123456789.012345678', '9007199254740993', '123456789012345678901234567890', '3.4e39', '1.2.3', '0.009999999776483'])
        .concat(Array.from(noise(400), (v, i) => `${(v - 128) * 3}.${v * 7919 * (i + 1)}`));
      both(numbers.map((n, i) => `${n} 1 0.5 ${n} k\n${n} ${i} m\n7  ${n} l\n${n} 1 ${n} 2 v\nf`).join('\n'));
    });

    it('leave a line of another kind to the rest of the reader, wherever it comes', () => {
      const lines = `0.5 0 0 0 k\n${square(1, 1, 5)}\n0 0 m\n9 9 l\nb`.split('\n');
      for (const other of [
        '1 XR',
        '1 O',
        '3 w',
        '1 2 3 l',
        '1 m',
        'k',
        '1 1 1 1 1 k',
        '5 5 5',
        '(a) Ln',
        'A',
        'h',
        'W',
        '*',
        '% f',
        '2 Zz',
        '1 1 l 2 2 l',
        '\t1 1 l',
        ' ',
        '1 0 0 K',
      ])
        for (let at = 0; at <= lines.length; at++) both(lines.toSpliced(at, 0, other).join('\n'));
    });

    it('come out the same in compounds, clips, blends, hidden art, patterns and symbols', () => {
      const two = `${square(0, 0, 9)}\n0 1 0 0 k\n${square(2, 2, 3)}`;
      const setup = `${GRADIENT(['0 0 0 1 1 1 6 50 100 %_BS', '0 0 0 0 1 1 6 50 0 %_BS'])}${pattern('Dots', [0, 0, 5, 5], square(0, 0, 3))}${symbol('Star', two)}`;
      const scene = both(
        [
          `*u\n${two}\n*U`,
          `q\n${square(0, 0, 9, 'h\nW\nn')}\n${two}\nQ`,
          `q\n${square(0, 0, 9, 'W\nb')}\n*u\n${square(0, 0, 9, 'W\nn')}\n${square(3, 3, 3, 'n')}\n*U\n${two}\nQ`,
          `Bb\n1 (Fade) 0 0 0 100 1 0 0 1 0 0 Bg\n10 0 0 -10 0 5 Xm\n${two}\n0 BB`,
          `1 Xw\n${two}\n0 Xw`,
          `${patternPaint('Dots', [1, 0, 0, -1, 0, 0])}\n${square(0, 0, 9)}\n${two}`,
          symbolInstance('Star', [2, 0, 0, -2, 50, 40]),
          `*\n${square(0, 0, 9, '*')}\n${two}`,
        ].join('\n'),
        setup,
      );
      expect(scene.unsupported).toEqual({});
      expect(scene.counts).toMatchObject({ gradients: 2 });
    });

    it('come out the same over more text than the kernel takes at once, also of two documents in turns', async () => {
      const body = (from: number) =>
        Array.from({ length: 1500 }, (_, i) => `0.${i} 0 0 0 k\n${square(from + i, i / 7, 5, i % 5 ? 'f' : 'B')}${i % 40 ? '' : '\n1 O'}`).join('\n');
      const [one, two] = [both(body(0)), both(body(-700))];
      expect(one.counts.paths).toBe(1500);
      // Each reads for a moment and then lets the other go on.
      const documents = [0, -700].map((from) => ({
        data: pgf([{ name: 'Art', body: body(from) }]),
        done: false,
        shrunk: new Map(),
        more() {
          this.done = true;
          return Promise.resolve();
        },
      }));
      const time = vi.spyOn(performance, 'now').mockImplementation(() => (at += 4));
      let at = 0;
      try {
        expect(await Promise.all(documents.map((document) => parseArriving(document)))).toStrictEqual([one, two]);
      } finally {
        time.mockRestore();
      }
    });
  });

  it('survives an empty document', () => {
    expect(read('').counts).toEqual({ paths: 0, gradients: 0, meshes: 0, images: 0, masks: 0, texts: 0 });
  });
});
