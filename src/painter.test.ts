import { pressColors } from './press.js';
import { lookUp } from './color.js';
import { InkPainter } from './painter.js';
import { reuse } from './reuse.js';
import type { Channels, Node, Scene } from './scene.js';
import { parsePgf } from './pgf.js';
import {
  glyphRun,
  opacityMask,
  pattern,
  patternPaint,
  pgf,
  picture,
  segment,
  square,
  symbol,
  symbolInstance,
  textDocument,
  textObject,
} from './testing/fixtures.js';
import { drawn, fakeBitmaps, plain, read, viewAt } from './testing/pixels.js';

beforeEach(fakeBitmaps);
afterAll(() => vi.unstubAllGlobals());

const CYAN = '1 0 0 0 k';
const MAGENTA = '0 1 0 0 k';
const see = (opacity: number, mode = 0) => `${mode} ${opacity} 0 0 0 Xy`;
/** A group with its own look, which its art starts without. */
const group = (art: string, { opacity = 1, mode = 0, isolated = 0, knockout = 0 } = {}) =>
  `u\n${see(1)}\n${art}\nU\n${mode} ${opacity} ${isolated} ${knockout} 0 Xy\n6 () XW\n${see(1)}`;
const triangle = (x: number, y: number, size: number, paint = 'f') => `${x} ${y} m\n${x + size} ${y} L\n${x} ${y + size} L\n${x} ${y} L\n${paint}`;
const near = (got: readonly number[], wanted: readonly number[], by = 1) => {
  expect(got).toHaveLength(wanted.length);
  got.forEach((v, i) => expect(Math.abs(v - wanted[i]!), `${got.join()} should be ${wanted.join()}`).toBeLessThanOrEqual(by));
};
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const overprinted = { ...plain, overprint: true };

const furthest = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0);
/** A picture of 60 by 40 pixels in which no two are alike. */
const varied = (x: number, y: number, channels: 3 | 4 = 4) =>
  picture(x, y, 60, 40, channels, { samples: Array.from({ length: 2400 * channels }, (_, i) => 60 + ((i * 7919) % 180)) });

describe('what is laid ahead or left out', () => {
  it('shows the same on paper that was laid before', () => {
    const scene = read(`${CYAN}\n${square(10, 10, 30)}\n${MAGENTA}\n${square(25, 25, 40)}`);
    const painter = new InkPainter(scene, pressColors);
    const { page, picture } = drawn(scene, { straight: true, painter });
    const before = [...picture()];
    expect(painter.ahead(page)).toBe(true);
    expect(painter.ahead(page)).toBe(false);
    while (!painter.draw(page, viewAt(), plain).next().done);
    expect([...picture()]).toEqual(before);
  });

  it('needs no paper under a picture that covers everything', () => {
    const view = viewAt(3, { x: 24, top: 86, width: 90, height: 60 });
    for (const art of [varied(20, 90), group(varied(20, 90), { opacity: 0.5 }), `${see(0.5)}\n${varied(20, 90)}`]) {
      const over = `${see(1)}\n${CYAN}\n${square(30, 72, 5)}`;
      // Paper is laid for the second, which starts with another shape.
      const [bare, laid] = [art, `${CYAN}\n${square(150, 10, 5)}\n${art}`].map((all) => drawn(`${all}\n${over}`, { view, straight: true }).picture());
      expect(furthest(bare!, laid!)).toBe(0);
    }
  });

  it('draws an upright picture as it draws one that is turned by next to nothing', () => {
    const scene = (turn: number) => {
      const made = read(varied(20, 90, 3), undefined, true);
      const image = made.layers[0]!.nodes[0] as Extract<Node, { type: 'image' }>;
      image.matrix = [image.matrix[0], turn, turn, ...image.matrix.slice(3)] as unknown as typeof image.matrix;
      return made;
    };
    for (const scale of [1.7, 3, 6.3]) {
      const [upright, turned] = [0, 1e-7].map((turn) => drawn(scene(turn), { view: viewAt(scale), straight: true }).picture());
      expect(furthest(upright!, turned!)).toBeLessThanOrEqual(4);
    }
  });
});

describe('shapes', () => {
  it('are painted in their inks, and thin where they cover part of a pixel', () => {
    const { ink } = drawn(`0.2 0.4 0.6 0.8 k\n${square(10.5, 20.25, 10)}`);
    near(ink(15, 25), [51, 102, 153, 204]);
    near(ink(10.2, 25), [26, 51, 77, 102]);
    near(ink(15, 20.1), [38, 77, 115, 153]);
    near(ink(10.2, 20.1), [19, 38, 57, 77]);
    expect([ink(9.5, 25), ink(21.5, 25), ink(15, 19.5), ink(15, 31.5)].flat().every((v) => v === 0)).toBe(true);
  });

  it('cover as much as they are large, whatever their form', () => {
    const area = (art: string, scale = 1) =>
      sum(
        drawn(`0 0 0 1 k\n0 0 0 1 K\n${art}`, { view: viewAt(scale) })
          .all()
          .map((inks) => inks[3]!),
      ) /
      255 /
      scale ** 2;
    expect(area(triangle(10.3, 10.7, 50))).toBeCloseTo(1250, 0);
    // A circle from four curves.
    const [r, k] = [40, 40 * 0.5523];
    const circle = (paint: string) =>
      `90 50 m\n90 ${50 + k} ${50 + k} 90 50 90 C\n${50 - k} 90 10 ${50 + k} 10 50 C\n10 ${50 - k} ${50 - k} 10 50 10 C\n${50 + k} 10 90 ${50 - k} 90 50 C\n${paint}`;
    expect(Math.abs(area(circle('f')) - Math.PI * r * r)).toBeLessThan(6);
    // Lines: a ring, a straight one with each end, and corners.
    expect(Math.abs(area(`6 w\n${circle('s')}`) - Math.PI * (43 ** 2 - 37 ** 2))).toBeLessThan(8);
    const line = '20 50 m\n80 50 L\nS';
    expect(area(`8 w\n0 J\n${line}`)).toBeCloseTo(480, 0);
    expect(Math.abs(area(`8 w\n1 J\n${line}`) - 480 - Math.PI * 16)).toBeLessThan(1.5);
    expect(area(`8 w\n2 J\n${line}`)).toBeCloseTo(544, 0);
    const bend = '20 20 m\n60 20 L\n60 60 L\nS';
    expect(area(`0 J\n8 w\n0 j\n10 M\n${bend}`)).toBeCloseTo(640, 0);
    expect(area(`0 J\n8 w\n2 j\n${bend}`)).toBeCloseTo(632, 0);
    expect(Math.abs(area(`0 J\n8 w\n1 j\n${bend}`) - 624 - 4 * Math.PI)).toBeLessThan(1);
    // Six on and four off, begun three into the first.
    expect(area(`0 J\n2 w\n[6 4]3 d\n20 50 m\n80 50 L\nS`)).toBeCloseTo(2 * (3 + 5 * 6 + 3), 0);
    // A line that crosses itself covers each place once.
    expect(area(`0 J\n4 w\n[]0 d\n20 50 m\n80 50 L\n80 50 m\n20 50 L\nS`)).toBeCloseTo(240, 0);
  });

  it('have their corners where their curves really turn', () => {
    // Two curves that meet in a sharp point and leave it straight up and down: the tip is as long as the miter limit allows.
    const tip = (limit: number) => drawn(`0 0 0 1 K\n4 w\n0 j\n${limit} M\n50 20 m\n50 40 40 60 60 70 C\n60 50 54 40 54 20 C\nS`).all();
    expect(tip(20)).not.toEqual(tip(1));
  });

  it('go on in dashes round the corner where their outline closes', () => {
    const { ink } = drawn(`0 0 0 1 K\n0 J\n0 j\n10 M\n4 w\n[10 5]8 d\n20 20 m\n60 20 L\n60 60 L\n20 60 L\n20 20 L\ns`);
    // A side is 40 long, so the last dash is under way when it comes to where the first one began.
    near(ink(18.5, 18.5), [0, 0, 0, 255]);
  });

  it('have a dot where a dash without length begins, and none where a dash would begin at the very end', () => {
    const dots = drawn('0 0 0 1 K\n1 J\n4 w\n[0 10]0 d\n20 50 m\n60 50 L\nS');
    expect([20, 30, 40, 50].map((x) => dots.ink(x, 50.5)[3])).toEqual([255, 255, 255, 255]);
    expect(dots.ink(25, 50.5)[3]).toBe(0);
    const line = drawn('0 0 0 1 K\n1 J\n4 w\n[10 10]0 d\n20 50 m\n60 50 L\nS');
    expect(line.ink(45, 50.5)[3]).toBe(255);
    expect(line.ink(60.5, 50.5)[3]).toBe(0);
  });

  it('are cut to the page and to where the view is', () => {
    const { ink } = drawn(`${CYAN}\n${square(-50, -50, 500)}`, { view: viewAt(2, { x: 30, top: 60, width: 40, height: 30 }) });
    expect(ink(31, 59)).toEqual([255, 0, 0, 0]);
    expect(ink(49, 46)).toEqual([255, 0, 0, 0]);
    const far = drawn(`${CYAN}\n${triangle(-1e5, -1e5, 1e6)}`).all();
    expect(far.every((inks) => inks[0] === 255)).toBe(true);
  });

  it('leave a hole where the even-odd rule asks for one', () => {
    const rings = (rule: string) => `${CYAN}\n${rule} XR\n*u\n${square(10, 10, 60, 'f')}\n${square(20, 20, 40, 'f')}\n*U`;
    expect(drawn(rings('1')).ink(40, 40)).toEqual([0, 0, 0, 0]);
    expect(drawn(rings('0')).ink(40, 40)).toEqual([255, 0, 0, 0]);
  });
});

describe('art that is seen through', () => {
  it('mixes with what is under it, ink by ink', () => {
    const { ink } = drawn(`${CYAN}\n${square(0, 0, 20)}\n${see(0.4)}\n${MAGENTA}\n${square(10, 0, 20)}`);
    near(ink(15, 10), [153, 102, 0, 0]);
    near(ink(25, 10), [0, 102, 0, 0]);
  });

  it('is as see-through as a whole when it is a group, wherever its objects lie over each other', () => {
    const both = `${CYAN}\n${square(20, 20, 20)}\n${MAGENTA}\n${square(30, 20, 20)}`;
    const { ink } = drawn(`0 0 1 0 k\n${square(0, 0, 90)}\n${group(both, { opacity: 0.5 })}`);
    near(ink(25, 30), [128, 0, 128, 0]);
    near(ink(35, 30), [0, 128, 128, 0]);
    near(ink(10, 30), [0, 0, 255, 0]);
    // Objects that do not touch come out the same, by a shorter way.
    const apart = drawn(group(`${CYAN}\n${square(20, 20, 9)}\n${see(0.5)}\n${MAGENTA}\n${square(40, 20, 9)}`, { opacity: 0.5 }));
    near(apart.ink(25, 25), [128, 0, 0, 0]);
    near(apart.ink(45, 25), [0, 64, 0, 0]);
  });

  it('blends by its mode, alone and as a group', () => {
    const under = `0.5 0 0 0 k\n${square(0, 0, 90)}`;
    const top = `0.5 0.5 0 0 k\n${square(20, 20, 20)}`;
    // Multiplied, half the light leaves a quarter.
    near(drawn(`${under}\n${see(1, 1)}\n${top}`).ink(30, 30), [191, 128, 0, 0]);
    near(drawn(`${under}\n${group(`${top}\n${square(25, 25, 5)}`, { mode: 1 })}`).ink(30, 30), [191, 128, 0, 0]);
    near(drawn(`${under}\n${group(`${top}\n${square(25, 25, 5)}`, { mode: 1, opacity: 0.5 })}`).ink(30, 30), [159, 64, 0, 0]);
    // Screened, what is lighter stays light.
    near(drawn(`${under}\n${see(1, 2)}\n${top}`).ink(30, 30), [64, 0, 0, 0], 2);
  });

  it('blends with other art, but not with the bare paper', () => {
    const glow = `${see(1, 2)}\n${CYAN}\n${square(20, 20, 40)}`;
    const design = `0 0 0 0 k\n${square(0, 0, 30)}\n0 0 0 1 k\n${square(40, 0, 60)}\n${glow}`;
    const { ink, all } = drawn(design);
    near(ink(35, 35), [255, 0, 0, 0]);
    // White art is not bare: on it, light stays light.
    near(ink(25, 25), [0, 0, 0, 0]);
    near(ink(50, 30), [0, 0, 0, 0]);
    near(ink(90, 30), [0, 0, 0, 255]);
    near(drawn(`${design}\n${group(CYAN)}`).ink(10, 80), [0, 0, 0, 0]);
    // The same in a clip that thins out what it cuts, and in a group that is see-through as a whole.
    near(drawn(group(glow, { opacity: 0.5 })).ink(35, 35), [128, 0, 0, 0]);
    expect(all()).toEqual(drawn(design).all());
  });

  it('meets what lies behind its group, unless the group keeps it in', () => {
    const inside = `${see(1, 1)}\n0 0.5 0 0 k\n${square(20, 20, 20)}\n${square(50, 20, 5)}`;
    const over = (isolated: number) => drawn(`${CYAN}\n${square(0, 0, 90)}\n${group(inside, { isolated })}`).ink(30, 30);
    near(over(0), [255, 128, 0, 0]);
    near(over(1), [0, 128, 0, 0]);
  });

  it('multiplies what is see-through, on the page and in a group kept to itself', () => {
    const [d, e, a, b] = [0.6, 0.5, 0.5, 0.8];
    const top = `${see(a, 1)}\n${1 - e} 0 1 0 k\n${square(20, 20, 20)}`;
    const ink = (light: number) => Math.round((1 - light) * 255);
    const under = `${1 - d} 0.2 0 0 k\n${square(0, 0, 90)}`;
    near(drawn(`${under}\n${top}`).ink(30, 30), [ink(d * (1 - a + a * e)), ink(0.8), ink(1 - a), 0], 2);
    // In the group it lies on art that covers 0.4 of what is behind, and beside that on nothing.
    const own = `${see(0.4)}\n0.7 0 0 0 k\n${square(0, 0, 30)}`;
    const { ink: at } = drawn(`${1 - b} 0 0 0 k\n${square(0, 0, 90)}\n${group(`${own}\n${top}`, { isolated: 1 })}`);
    const both = 0.4 * 0.3 * (1 - a + a * e) + a * e * 0.6;
    near(at(25, 25), [ink(both + b * (1 - 0.4) * (1 - a)), 0, ink(0.4 * (1 - a) + 0.6 * (1 - a)), 0], 2);
    near(at(35, 35), [ink(a * e + (1 - a) * b), 0, ink(1 - a), 0], 2);
  });
});

describe('clips', () => {
  const clip = (shape: string, art: string) => `q\n${shape}\nW\nn\n${art}\nQ`;
  it('cut along whole pixels where they are rectangles', () => {
    const { ink } = drawn(clip(square(10.4, 10.6, 20, '').trimEnd(), `${CYAN}\n${square(0, 0, 90)}`));
    expect([ink(10.5, 20), ink(9.5, 20), ink(29.5, 20), ink(30.5, 20)].map(([c]) => c)).toEqual([255, 0, 255, 0]);
    expect([ink(20, 11.5), ink(20, 10.5)].map(([c]) => c)).toEqual([255, 0]);
  });

  it('count a pixel that is half inside as wholly inside elsewhere, and mix with what is there', () => {
    const under = `0 0 1 0 k\n${square(0, 0, 90)}`;
    const half = clip(triangle(10, 10, 40, '').trimEnd(), `${CYAN}\n${square(0, 0, 90)}\n${see(0.5)}\n${MAGENTA}\n${square(0, 0, 20)}`);
    const { ink } = drawn(`${under}\n${half}`);
    // The slanted edge halves the pixels on it.
    expect(ink(30.5, 29.5)).toEqual([255, 0, 0, 0]);
    expect(ink(40, 40)).toEqual([0, 0, 255, 0]);
    near(ink(15, 15), [128, 128, 0, 0]);
  });
});

describe('masks', () => {
  const masked = (mask: string, kind = {}) => `${CYAN}\n${square(10, 10, 40)}\n${opacityMask(mask, kind)}\n6 () XW`;
  it('open art as far as they are light', () => {
    const grey = `0 0 0 0.25 k\n${square(10, 10, 20)}\n0 0 0 1 k\n${square(30, 10, 20)}`;
    const { ink } = drawn(masked(grey, { clipping: true }));
    near(ink(20, 20), [191, 0, 0, 0]);
    expect(ink(40, 20)).toEqual([0, 0, 0, 0]);
    // Where a clipping mask has no art it is closed. Any other is open there.
    expect(ink(20, 40)).toEqual([0, 0, 0, 0]);
    expect(drawn(masked(grey)).ink(20, 40)).toEqual([255, 0, 0, 0]);
    near(drawn(masked(grey, { inverted: true })).ink(20, 20), [64, 0, 0, 0]);
  });
  it('weigh colours as PDF does, with black added to each', () => {
    near(drawn(masked(`1 0 1 0 k\n${square(10, 10, 40)}`, { clipping: true })).ink(20, 20), [150, 0, 0, 0], 2);
    expect(drawn(masked(`0.75 0.68 0.67 0.9 k\n${square(10, 10, 40)}`, { clipping: true })).ink(20, 20)).toEqual([0, 0, 0, 0]);
  });
});

describe('a knockout group', () => {
  const pair = (look: string) => `${look}\n${CYAN}\n${square(10, 10, 20)}\n${look}\n${MAGENTA}\n${square(20, 10, 20)}`;
  it('shows what is under the group through each object, and not the objects before it', () => {
    const { ink } = drawn(`0 0 1 0 k\n${square(0, 0, 90)}\n${group(pair(see(0.5)), { knockout: 1 })}`);
    near(ink(15, 20), [128, 0, 128, 0]);
    near(ink(25, 20), [0, 128, 128, 0]);
    near(ink(35, 20), [0, 128, 128, 0]);
  });
  it('thins out the edge of an object once', () => {
    const { ink } = drawn(group(`${see(0.5)}\n${CYAN}\n${square(10, 10, 20)}\n${MAGENTA}\n${square(20.5, 10, 20)}`, { knockout: 1 }));
    near(ink(20.2, 20), [64, 64, 0, 0]);
  });
  it('blends each with what is under the group', () => {
    const { ink } = drawn(`0 0 0.5 0 k\n${square(0, 0, 90)}\n${group(pair(see(1, 1)), { knockout: 1 })}`);
    near(ink(25, 20), [0, 255, 128, 0]);
  });
});

describe('overprint', () => {
  it('leaves the inks alone that an object has none of, once it is asked for', () => {
    const art = `${CYAN}\n${square(0, 0, 50)}\n1 O\n0 0.6 0 0 k\n${square(10, 10, 20)}`;
    near(drawn(art).ink(20, 20), [0, 153, 0, 0]);
    near(drawn(art, { options: overprinted }).ink(20, 20), [255, 153, 0, 0]);
    // In a group that is not see-through it does the same.
    near(
      drawn(`${CYAN}\n${square(0, 0, 50)}\n${group(`1 O\n0 0.6 0 0 k\n${square(10, 10, 20)}\n0 O`)}`, { options: overprinted }).ink(20, 20),
      [255, 153, 0, 0],
    );
  });
  it('keeps a named ink under black, and black under a named ink', () => {
    const art = `0 0.5 1 0 (Orange) 0 x\n${square(0, 0, 50)}\n1 O\n0 0 0 1 k\n${square(10, 10, 20)}`;
    expect(drawn(art).ink(20, 20).slice(0, 5)).toEqual([0, 0, 0, 255, 0]);
    expect(drawn(art, { options: overprinted }).ink(20, 20).slice(0, 5)).toEqual([0, 0, 0, 255, 255]);
  });
  it('darkens in a document of screen colours', () => {
    const scene = read(`0 0 0 1 0 1 0 Xa\n${square(0, 0, 50)}\n1 O\n0 0 0 0 1 0.5 1 Xa\n${square(10, 10, 20)}`, '', true);
    const lit = (overprint: boolean) =>
      drawn(scene, { options: { ...plain, overprint } })
        .ink(20, 20)
        .slice(0, 3);
    expect(lit(true)[0]).toBeGreaterThanOrEqual(lit(false)[0]!);
  });
});

describe('gradients', () => {
  /** The same square with another fill. */
  const filled = (fill: object): Scene => {
    const scene = read(`${CYAN}\n${square(0, 0, 100)}`);
    return { ...scene, layers: scene.layers.map((layer) => ({ ...layer, nodes: layer.nodes.map((node) => ({ ...node, fill }) as Node) })) };
  };
  const stop = (at: number, color: Channels, alpha = 1) => ({ at, color, alpha });
  it('look the same in screen colours whether they are among the first of a design or not', async () => {
    const stops = [stop(0, [0.1, 0.8, 0, 0]), stop(0.4, [0, 0, 1, 0.3]), stop(1, [1, 0.6, 0, 0])];
    const one = () => filled({ kind: 'linear', matrix: [200, 0, 0, 200, 0, 0], stops });
    const many = one();
    // Each a paint of its own, the last on top.
    many.layers[0]!.nodes = Array.from({ length: 20 }, () => one().layers[0]!.nodes[0]!);
    const [first, last] = [drawn(one(), { straight: true }).picture(), drawn(many, { straight: true }).picture()];
    expect(Math.max(...first.map((v, i) => Math.abs(v - last[i]!)))).toBeLessThanOrEqual(1);
    expect(new Set(first).size).toBeGreaterThan(50);
  });
  it('run evenly from stop to stop along their line', () => {
    const { ink } = drawn(
      filled({ kind: 'linear', matrix: [80, 0, 0, 80, 10, 0], stops: [stop(0, [0, 0, 0, 0]), stop(0.5, [1, 0, 0, 0]), stop(1, [0, 0, 0, 1])] }),
    );
    near(ink(5, 50), [0, 0, 0, 0]);
    near(ink(30.5, 50), [131, 0, 0, 0], 2);
    near(ink(70.5, 50), [124, 0, 0, 131], 2);
    near(ink(95, 50), [0, 0, 0, 255]);
  });
  it('run out from their highlight to their circle', () => {
    const round = { kind: 'radial', matrix: [40, 0, 0, 40, 50, 50], stops: [stop(0, [0, 0, 0, 0]), stop(1, [1, 0, 0, 0])] };
    const even = drawn(filled({ ...round, focus: [0, 0] }));
    near(even.ink(70.5, 50.5), [131, 0, 0, 0], 2);
    near(even.ink(5, 5), [255, 0, 0, 0]);
    // Half way to the right the highlight lies: from there it is 20 points to one side and 60 to the other.
    const aside = drawn(filled({ ...round, focus: [0.5, 0] }));
    near(aside.ink(80.5, 50.5), [134, 0, 0, 0], 3);
    near(aside.ink(40.5, 50.5), [125, 0, 0, 0], 3);
    // On the very edge of the circle it opens to one side only, and what lies behind it stays bare.
    const edge = drawn(filled({ ...round, focus: [-1, 0] }));
    near(edge.ink(5, 50), [0, 0, 0, 0]);
    near(edge.ink(50.5, 50.5), [129, 0, 0, 0], 3);
    near(edge.ink(95, 50), [255, 0, 0, 0]);
    // Beyond it, it is a cone.
    const beyond = drawn(filled({ ...round, focus: [-1.2, 0] }));
    near(beyond.ink(50, 95), [255, 0, 0, 0]);
    near(beyond.ink(5, 95), [0, 0, 0, 0]);
  });
  it('let what is under them through where they fade', () => {
    const { ink } = drawn(filled({ kind: 'linear', matrix: [100, 0, 0, 100, 0, 0], stops: [stop(0, [1, 0, 0, 0]), stop(1, [1, 0, 0, 0], 0)] }));
    near(ink(25.5, 50), [190, 0, 0, 0], 2);
    near(ink(75.5, 50), [62, 0, 0, 0], 2);
  });
});

describe('pictures', () => {
  it('lie with their first row at the top, in the inks they hold', () => {
    const { ink } = drawn(picture(10, 50, 2, 2, 4, { samples: [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255] }), { view: viewAt(8) });
    expect([ink(10.5, 49.5), ink(11.5, 49.5), ink(10.5, 48.5), ink(11.5, 48.5)]).toEqual([
      [255, 0, 0, 0],
      [0, 255, 0, 0],
      [0, 0, 255, 0],
      [0, 0, 0, 255],
    ]);
    expect([ink(9.9, 49.5), ink(12.1, 49.5), ink(11, 50.1)].flat().every((v) => v === 0)).toBe(true);
  });
  it('run on between their samples when they are little larger', () => {
    const { ink } = drawn(picture(10, 50, 2, 1, 1, { samples: [0, 200] }), { view: viewAt(3) });
    const row = [0, 1, 2, 3, 4, 5].map((i) => ink(10 + (i + 0.5) / 3, 49.5)[3]!);
    expect(row[0]).toBe(255);
    expect(row[5]).toBe(55);
    expect(row).toEqual([...row].sort((a, b) => b - a));
    near([row[2]!, row[3]!], [255 - 200 / 3, 55 + 200 / 3], 2);
  });
  it('are turned into the colours of the press where they are painted straight, though nothing else is', async () => {
    const scene = read(picture(10, 50, 2, 1, 4, { samples: [0, 128, 255, 0, 0, 128, 255, 0] }));
    near(drawn(scene, { straight: true }).shown(11, 49.5), drawn(scene).shown(11, 49.5));
    near(drawn(scene, { straight: true }).shown(11, 49.5), lookUp(pressColors.whole(), [0, 0.5, 1, 0]), 2);
  });

  it('are printed in the inks the press is asked for when they are in screen colours', () => {
    const scene = read(picture(10, 50, 1, 2, 3, { samples: [255, 0, 51, 0, 0, 0] }));
    const painter = new InkPainter(scene, pressColors, [], ([r = 0, g = 0, b = 0]) => [r, g, b, 1 - r]);
    const { ink } = drawn(scene, { painter });
    near(ink(10.5, 49.5), [255, 0, 51, 0]);
    near(ink(10.5, 48.5), [0, 0, 0, 255]);
  });
  it('let what is under them through where they are see-through', () => {
    const dots = picture(10, 50, 3, 1, 1, { samples: [0, 0, 0], transparency: [255, 128, 0] });
    const { ink } = drawn(`${CYAN}\n${square(0, 0, 90)}\n${dots}`);
    near(ink(10.5, 49.5), [0, 0, 0, 255]);
    near(ink(11.5, 49.5), [127, 0, 0, 128]);
    near(ink(12.5, 49.5), [255, 0, 0, 0]);
  });
});

describe('shared art', () => {
  it('is drawn wherever a symbol is set down', () => {
    const dot = symbol('Dot', `${CYAN}\n${square(-5, -5, 10)}`);
    const { ink } = drawn(read(`${symbolInstance('Dot', [1, 0, 0, -1, 50, 40])}\n${symbolInstance('Dot', [2, 0, 0, -2, 100, 40])}`, dot));
    expect([ink(46, 40), ink(56, 40), ink(91, 40), ink(111, 40)].map(([c]) => c)).toEqual([255, 0, 255, 0]);
  });
  const onPage = [1, 0, 0, -1, 0, 100];
  it('repeats the tile of a pattern over what it fills', () => {
    const dots = pattern('Dots', [0, 0, 10, 10], `0 0 1 0 k\n${square(2, 2, 5)}`);
    const { ink } = drawn(read(`${patternPaint('Dots', onPage)}\n${square(0, 0, 30)}`, dots));
    const yellow = (x: number, y: number) => ink(x, y)[2];
    // The tile hangs from the top of the page.
    for (const x of [0, 10, 20]) for (const y of [0, 10, 20]) expect([yellow(x + 4.5, y + 5.5), yellow(x + 8.5, y + 5.5)]).toEqual([255, 0]);
    expect(yellow(34.5, 5.5)).toBe(0);
  });
  it('makes one picture of the tile of a fine pattern', () => {
    const fine = pattern('Fine', [0, 0, 1, 1], `0 0 1 0 k\n${square(0, 0, 0.5)}\n${square(0.5, 0.5, 0.5)}`);
    const scene = read(`${CYAN}\n${square(0, 0, 90)}\n${patternPaint('Fine', onPage)}\n${square(0, 0, 90)}`, fine);
    const { ink } = drawn(scene);
    // Half of each pixel is covered.
    for (const [x, y] of [
      [10.5, 10.5],
      [51.5, 73.5],
    ] as const)
      near(ink(x, y), [128, 0, 128, 0], 3);
  });
});

describe('text set by the browser', () => {
  /** Lets every letter come out as a solid black box on the left of the canvas, and an emoji of pure red on the right. */
  const context = {
    measureText: (text: string) => ({ width: text.length * 6, actualBoundingBoxAscent: 6 }),
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const pixels = new Uint32Array(width * height).map((_, i) => (i % width < width / 2 ? 0xff000000 : 0xff0000ff));
      return { data: new Uint8ClampedArray(pixels.buffer) };
    },
  };
  class Canvas {
    getContext = () =>
      new Proxy(context, { get: (own, name) => own[name as keyof typeof own] ?? (name === 'canvas' ? this : () => undefined), set: () => true });
  }

  it('is in the ink of the design, and an emoji in colours of its own', () => {
    vi.stubGlobal('OffscreenCanvas', Canvas);
    const story = { text: 'ab', segments: [segment(100, 50, 0, 2, [glyphRun(0, 12, 2)])] };
    const { ink } = drawn(parsePgf(pgf([{ name: 'Art', body: textObject(0) }], textDocument([story]))));
    near(ink(90, 50), [0, 0, 0, 255]);
    const [cyan, magenta, yellow, black] = ink(120, 50) as [number, number, number, number];
    expect(cyan + black).toBeLessThan(40);
    expect(Math.min(magenta, yellow)).toBeGreaterThan(200);
  });
});

describe('named inks', () => {
  const orange = `0 0.5 1 0 (Orange) 0 x\n${square(0, 0, 40)}`;
  it('have pages of their own, and other inks take their place', async () => {
    const { ink, shown } = drawn(`${orange}\n${CYAN}\n${square(20, 0, 40)}`);
    expect(ink(10, 10).slice(0, 5)).toEqual([0, 0, 0, 0, 255]);
    expect(ink(30, 10).slice(0, 5)).toEqual([255, 0, 0, 0, 0]);
    near(await shown(10, 10), lookUp(pressColors.whole(), [0, 0.5, 1, 0]), 2);
  });
  it('are weighed as the mix that looks like them in a mask', () => {
    const mask = `0 0 0 1 (Pitch) 0 x\n${square(10, 10, 40)}`;
    expect(drawn(`${CYAN}\n${square(10, 10, 40)}\n${opacityMask(mask, { clipping: true })}\n6 () XW`).ink(20, 20)[0]).toBe(0);
  });
});

/** Something of nearly everything. */
const mixture = [
  `0.1 0.2 0.3 0 k\n${triangle(5, 5, 80)}`,
  `0.3 0 0.8 0.1 k\n0 1 0 0 K\n3 w\n${square(40.3, 20.6, 33, 'b')}`,
  picture(100, 90, 6, 5, 3, { samples: Array.from({ length: 90 }, (_, i) => 100 + ((i * 37) % 150)) }),
  `q\n${triangle(110, 20, 60, 'W\nn')}\n${CYAN}\n${square(100, 0, 70)}\nQ`,
];
describe('a page', () => {
  it('drawn straight shows what its inks would', async () => {
    const scene = read(mixture.join('\n'));
    const [inked, straight] = [drawn(scene, { view: viewAt(2) }), drawn(scene, { view: viewAt(2), straight: true })];
    const [a, b] = [inked.picture(), straight.picture()];
    // Where an edge mixes two colours, it does so in ink or on the screen.
    let off = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1) off++;
    expect(off / a.length).toBeLessThan(0.03);
    expect(b.some((v) => v < 100)).toBe(true);
  });

  it('that moves comes out as if it were drawn anew', async () => {
    const scene = read([...mixture, `${see(0.5)}\n${MAGENTA}\n${square(60, 30, 50)}`].join('\n'));
    const { painter, page, picture: seen } = drawn(scene, { view: viewAt(2, { width: 200, height: 120 }) });
    await seen();
    for (const to of [viewAt(2, { x: 20, top: 90, width: 200, height: 120 }), viewAt(2, { x: 5, top: 95, width: 180, height: 140 })]) {
      const from = to.width === 200 ? viewAt(2, { width: 200, height: 120 }) : viewAt(2, { x: 20, top: 90, width: 200, height: 120 });
      const steps = painter.move(page, to, plain, reuse(from, to)!);
      while (!steps.next().done);
      const bytes = (picture: unknown) => new Uint8Array(picture as Uint8ClampedArray);
      expect(Buffer.compare(bytes(painter.show(page, { plates: [] })), bytes(drawn(scene, { view: to }).picture()))).toBe(0);
    }
  });

  it('is told apart from another that is drawn in turns with it', () => {
    const scene = read(
      Array.from({ length: 80 }, (_, i) => group(`${see(0.5)}\n${CYAN}\n${square(i * 2, 0, 3)}\n${square(i * 2 + 1, 1, 3)}`, { opacity: 0.5 })).join('\n'),
    );
    const painter = new InkPainter(scene, pressColors);
    const [small, large] = [painter.page(false), painter.page(false)];
    const first = painter.draw(small, viewAt(1), plain);
    first.next();
    const second = painter.draw(large, viewAt(3), plain);
    for (let going = true; going;) going = [first.next(), second.next()].some(({ done }) => !done);
    const alone = [drawn(scene), drawn(scene, { view: viewAt(3) })];
    for (const [x, y] of [
      [3, 97],
      [100, 98],
    ] as const) {
      expect(painter.inkAt(small, x, y)).toEqual(alone[0]!.painter.inkAt(alone[0]!.page, x, y));
      expect(painter.inkAt(large, x * 3, y * 3)).toEqual(alone[1]!.painter.inkAt(alone[1]!.page, x * 3, y * 3));
    }
  });

  it('gives all its memory back, given up half way or not', () => {
    const art = [
      ...mixture,
      group(`${CYAN}\n${square(20, 20, 20)}\n${see(1, 1)}\n${square(30, 20, 20)}`, { opacity: 0.5, mode: 1 }),
      group(`${see(0.5)}\n${CYAN}\n${square(10, 10, 20)}\n${square(20, 10, 20)}`, { knockout: 1 }),
      `${CYAN}\n${square(10, 10, 40)}\n${opacityMask(`0 0 0 0.5 k\n${square(10, 10, 20)}`)}\n6 () XW`,
    ];
    const painter = new InkPainter(read(Array<string>(30).fill(art.join('\n')).join('\n')), pressColors);
    const held = () => (painter as unknown as { heap: { sizes: Map<number, number> } }).heap.sizes.size;
    const page = painter.page(false);
    const steps = painter.draw(page, viewAt(), plain);
    while (!steps.next().done);
    painter.free(page);
    const before = held();
    for (const count of [1, 3, 4, 9]) {
      const given = painter.draw(page, viewAt(), plain);
      for (let i = 0; i < count; i++) given.next();
      given.return();
      painter.free(page);
      expect(held()).toBe(before);
    }
  });

  it('is measured by its inks', () => {
    const { painter, page } = drawn(`1 0.8 0.7 0.9 k\n${square(20, 30, 40)}\n0 0.5 1 0 (Orange) 0 x\n${square(120, 30, 40)}`);
    const { coverage, art } = painter.measure(page);
    expect(coverage!.max).toBe(340);
    expect(coverage!.heavy).toBeCloseTo(0.5, 2);
    expect(art).toEqual({ x: 0.1, y: 0.3, w: 0.7, h: 0.4 });
  });

  it('shows bare outlines where it is asked to', () => {
    const { ink } = drawn(`${CYAN}\n${square(20, 20, 40)}\n${picture(100, 50, 9, 9, 1, { samples: Array<number>(81).fill(9) })}`, {
      options: { ...plain, outline: true },
    });
    expect(ink(40, 40)).toEqual([0, 0, 0, 0]);
    expect(Math.max(ink(20.5, 40)[3]!, ink(19.5, 40)[3]!)).toBeGreaterThan(100);
    expect(Math.max(ink(100.5, 45)[3]!, ink(99.5, 45)[3]!)).toBeGreaterThan(100);
  });
});
