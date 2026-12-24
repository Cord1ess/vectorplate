import { parsePgf } from './pgf.js';
import { lookOf } from './fonts.js';
import { newContext, type Surface } from './plates.js';
import type { View } from './protocol.js';
import { plateKinds, Renderer, type DrawOptions } from './render.js';
import type { Scene } from './scene.js';
import { contexts, fakeCanvas, type FakeContext, type Painted } from './testing/canvas.js';
import { glyphRun, pattern, patternPaint, pgf, picture, segment, square, symbol, symbolInstance, textDocument, textObject } from './testing/fixtures.js';

beforeEach(fakeCanvas);
afterAll(() => vi.unstubAllGlobals());

const view = (scale: number): View => ({ x: 0, top: 100, scale, width: 200 * scale, height: 100 * scale });
const options = (overprint = false): DrawOptions => ({ hidden: new Set(), overprint, outline: false });
const surfaceFor = (scene: Scene, { width, height } = view(1)): Surface => ({
  x: 0,
  y: 0,
  width,
  height,
  plates: plateKinds(scene).map((kind) => ({ kind, ctx: newContext(1, 1) })),
});
const read = (body: string, setup?: string) => parsePgf(pgf([{ name: 'A', body }], setup));

/** What was painted on each plate, in order. */
const painted = (surface: Surface): Painted[][] => surface.plates.map(({ ctx }) => (ctx as unknown as FakeContext).painted);
const finish = (steps: Generator<void, void>) => {
  while (!steps.next().done);
};

describe('Renderer', () => {
  it('keeps two pictures apart when they are drawn in turns', () => {
    const scene = read(Array.from({ length: 80 }, (_, i) => square(i, 0, 1)).join('\n'));
    const renderer = new Renderer(scene);
    const [small, large] = [surfaceFor(scene), surfaceFor(scene, view(3))];
    const first = renderer.draw(small, view(1), options());
    first.next();
    first.next();
    finish(renderer.draw(large, view(3), options()));
    finish(first);
    // The squares are black: they lie on the black plate, and the other one stays bare.
    expect(painted(small).map((plate) => plate.map((p) => p.scale))).toEqual([[], Array<number>(80).fill(1)]);
    expect(painted(large).map((plate) => plate.map((p) => p.scale))).toEqual([[], Array<number>(80).fill(3)]);
  });

  it('leaves no clip on a canvas when a picture is given up half way', () => {
    const scene = read(`q\n${square(0, 0, 90, 'W\nn')}\n${Array.from({ length: 80 }, (_, i) => square(i, 0, 1)).join('\n')}\nQ`);
    const surface = surfaceFor(scene);
    const saved = () => surface.plates.map(({ ctx }) => (ctx as unknown as FakeContext).saved);
    const steps = new Renderer(scene).draw(surface, view(1), options());
    steps.next();
    expect(saved()).toEqual([1, 1]);
    steps.return();
    expect(saved()).toEqual([0, 0]);
  });

  it('lays a mesh alone in its clip down in one go, without a canvas for each group around it', () => {
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(readonly data: Uint8ClampedArray) {}
      },
    );
    const corner = (x: number, y: number) => `%_[0 1 1 0 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const mesh = [
      '/Mesh X!',
      '%_[1 1 ] /Size X#',
      '%_/DeviceCMYK /CS X#',
      corner(0, 0),
      corner(90, 0),
      corner(90, 90),
      corner(0, 90),
      '%_/E X#',
      '%_/End X!',
    ].join('\n');
    const draw = (art: string) => {
      const scene = read(`q\n0 0 m\n90 0 L\n0 90 L\n0 0 L\nW\nn\n${art}\nQ`);
      expect(scene.counts.meshes).toBe(1);
      const surface = surfaceFor(scene);
      contexts.length = 0;
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return { plates: painted(surface), canvases: contexts.length };
    };
    const alone = draw(mesh);
    const beside = draw(`${mesh}\n${square(0, 0, 5)}`);
    expect(alone.canvases).toBeLessThan(beside.canvases);
    // In bands of at most 32 rows, from a pixel above its 90.
    for (const plate of alone.plates) {
      expect(plate.map((p) => p.op)).toEqual(['drawImage', 'drawImage', 'drawImage']);
      expect(plate.map((p) => p.rows)).toEqual([
        [9, 41],
        [41, 73],
        [73, 100],
      ]);
    }
  });

  it('cuts art out with smooth edges, and leaves a clip that follows the pixels to the browser', () => {
    const slanted = 'q\n0 0 m\n90 0 L\n0 90 L\n0 0 L\nW\nn\n';
    const draw = (clip: string, look = '') => {
      contexts.length = 0;
      const scene = read(`${clip}${look}${square(0, 0, 50)}\nQ`);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return painted(surface);
    };
    expect(draw(`q\n${square(0, 0, 90, 'W\nn')}\n`)[1]!.map((p) => p.op)).toEqual(['fill']);
    for (const plate of draw(slanted)) expect(plate.map((p) => [p.op, p.blend])).toEqual([['drawImage', 'source-over']]);
    // Art that prints over what is behind it holds a copy of that: the place is emptied through the shape, and the copy is added there.
    for (const plate of draw(slanted, '1 O\n'))
      expect(plate.map((p) => [p.op, p.blend])).toEqual([
        ['drawImage', 'destination-out'],
        ['drawImage', 'lighter'],
      ]);
    // The shape is laid twice, so a pixel half inside is wholly inside, and in a solid colour whatever the canvas painted before.
    const shape = contexts.find(({ painted: all }) => all.length === 2 && all.every((p) => p.op === 'fill' && p.blend === 'lighter'));
    expect(shape?.painted.map((p) => p.style)).toEqual(['#000', '#000']);
  });

  it('cuts art out in a solid colour on a canvas that last held a see-through one', () => {
    const scene = read(`q\n0 0 m\n90 0 L\n0 90 L\n0 0 L\nW\nn\n${square(0, 0, 50)}\nQ`);
    const renderer = new Renderer(scene);
    finish(renderer.draw(surfaceFor(scene), view(1), options()));
    for (const context of contexts) context.fillStyle = 'rgba(0,0,0,0)';
    const before = contexts.map(({ painted: all }) => all.length);
    finish(renderer.draw(surfaceFor(scene), view(1), options()));
    const fresh = contexts.flatMap(({ painted: all }, i) => all.slice(before[i] ?? 0));
    expect(fresh.filter((p) => p.op === 'fill' && p.blend === 'lighter').map((p) => p.style)).toEqual(['#000', '#000']);
  });

  it('draws a line with a radial blend in the space of the page, from the blend laid flat', () => {
    const glow = '%AI5_BeginGradient: (Glow)\n(Glow) 1 2 Bd\n[\n1 0 0 0 1 1 6 50 100 %_BS\n0 0 1 0 1 1 6 50 0 %_BS\nBD\n%AI5_EndGradient\n';
    const scene = read(`4 w\n1 Bb\n1 (Glow) 0 0 0 1 1 0 0 1 0 0 Bg\n30 0 0 -30 50 50 Bm\n${square(20, 20, 60, 's')}\n2 BB`, glow);
    const surface = surfaceFor(scene);
    finish(new Renderer(scene).draw(surface, view(1), options()));
    for (const plate of painted(surface)) {
      // The line is drawn from the corner of the page, the blend from its own middle at (50, 50).
      expect(plate).toMatchObject([{ op: 'stroke', scale: 1, at: [expect.closeTo(0), 100], style: { from: expect.anything() } }]);
      const flat = (plate[0]!.style as { from: { context: FakeContext } }).from.context;
      expect(flat.painted.at(-1)).toMatchObject({ op: 'fill', at: [50, 50], style: { addColorStop: expect.anything() } });
    }
  });

  it('draws a picture with its first row at the top', () => {
    const scene = read(picture(10, 50, 2, 2, 4, { samples: Array<number>(16).fill(9) }));
    const surface = surfaceFor(scene);
    finish(new Renderer(scene).draw(surface, view(1), options()));
    // The page is 100 points high, so the corner at 50 lies 50 pixels down.
    for (const plate of painted(surface)) expect(plate.filter((p) => p.op === 'drawImage').map((p) => p.rows)).toEqual([[50, 52]]);
  });

  it('prints a picture of screen colours with the inks the press is asked for', () => {
    const scene = read(picture(10, 50, 1, 2, 3, { samples: [255, 0, 51, 0, 0, 0] }));
    const surface = surfaceFor(scene);
    finish(new Renderer(scene, [], ([r = 0, g = 0, b = 0]) => [r, g, b, 1 - r]).draw(surface, view(1), options()));
    const pixels = painted(surface).map((plate) => [...(plate.find((p) => p.op === 'drawImage')!.style as { context: FakeContext }).context.pixels!]);
    // The colour plate holds the light that cyan, magenta and yellow leave, the black plate what black leaves.
    expect(pixels[0]).toEqual([0, 255, 204, 255, 255, 255, 255, 255]);
    expect(pixels[1]).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
  });

  it('keeps the pixels of line art when it is shown larger, and smooths any other picture', () => {
    const smoothed = (body: string) => {
      const scene = read(body);
      const surface = surfaceFor(scene, view(3));
      finish(new Renderer(scene).draw(surface, view(3), options()));
      return (surface.plates[0]!.ctx as unknown as { imageSmoothingEnabled: boolean }).imageSmoothingEnabled;
    };
    expect(smoothed(picture(10, 50, 2, 2, 1, { samples: [0b01000000, 0b10000000], coloured: 1 }))).toBe(false);
    expect(smoothed(picture(10, 50, 2, 2, 1, { samples: [1, 2, 3, 4] }))).toBe(true);
  });

  describe('shared art', () => {
    const onPage = [1, 0, 0, -1, 0, 100];
    /** Where each fill on the first plate put the origin of what it painted. */
    const fills = (surface: Surface) =>
      painted(surface)[0]!
        .filter((p) => p.op === 'fill')
        .map((p) => p.at.join());

    it('draws the art of a symbol at every place the symbol is set down', () => {
      const dot = symbol('Dot', `1 0 0 0 k\n${square(-5, -5, 10)}`);
      const scene = read(`${symbolInstance('Dot', [1, 0, 0, -1, 50, 40])}\n${symbolInstance('Dot', [2, 0, 0, -2, 100, 40])}`, dot);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      // The page is 100 points high, so a symbol set down at a height of 40 has its origin 60 pixels down.
      expect(fills(surface)).toEqual(['50,60', '100,60']);
    });

    it('lays the tile of a pattern side by side over the shape it fills', () => {
      const dots = pattern('Dots', [0, 0, 10, 10], `0 0 1 0 k\n${square(2, 2, 5)}`);
      const scene = read(`${patternPaint('Dots', onPage)}\n${square(0, 0, 30)}`, dots);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      const at = fills(surface);
      // The shape covers the lowest 30 pixels of the page: three tiles each way, and no more than a ring around them.
      for (const x of [0, 10, 20]) for (const y of [70, 80, 90]) expect(at).toContain(`${x},${y}`);
      expect(at.length).toBeLessThanOrEqual(25);
      expect(new Set(at).size).toBe(at.length);
    });

    it('draws a fine pattern as one small picture of its tile, made once and repeated', () => {
      const fine = pattern('Fine', [0, 0, 1, 1], `0 0 1 0 k\n${square(0, 0, 1)}`);
      const scene = read(`${patternPaint('Fine', onPage)}\n${square(0, 0, 90)}`, fine);
      const renderer = new Renderer(scene);
      const stamps = () => {
        const surface = surfaceFor(scene);
        finish(renderer.draw(surface, view(1), options()));
        const repeated = painted(surface)[0]!.filter((p) => p.op === 'fillRect');
        return repeated.map((p) => (p.style as { from: { context: FakeContext } }).from.context);
      };
      // Thousands of tiles are in sight, so the tile is drawn on a canvas of its own and the browser repeats that.
      const [stamp, ...others] = stamps();
      expect(others).toEqual([]);
      expect(stamp!.painted.map((p) => p.op)).toEqual(['fill']);
      expect(stamps()[0]).toBe(stamp);
      expect(stamp!.painted).toHaveLength(1);
    });
  });

  describe('a knockout group', () => {
    const pair = `u\n0 0.5 0 0 0 Xy\n1 0 0 0 k\n${square(0, 0, 9)}\n0 1 0 0 k\n${square(5, 0, 9)}\nU`;
    const drawn = (body: string) => {
      const scene = read(body);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return painted(surface).map((plate) => plate.map((p) => `${p.op} ${p.blend}`));
    };

    /** What is painted on every canvas in turn, scratch ones included, without those that stay empty. */
    const everywhere = (body: string) => {
      contexts.length = 0;
      drawn(body);
      return contexts.map((ctx) => ctx.painted.map((p) => `${p.op} ${p.blend}`)).filter((list) => list.length);
    };
    const knocking = (art: string) => `u\n${art}\nU\n0 1 0 1 0 Xy\n6 () XW`;
    const cut = ['fill destination-out', 'fill lighter'];

    it('cuts each object out of the ones beneath it and puts it in their place, then lays the group down once', () => {
      const lists = everywhere(knocking(pair));
      expect(drawn(knocking(pair))).toEqual([['drawImage source-over'], ['drawImage source-over']]);
      expect(lists.filter((list) => list.length === 4)).toEqual([
        [...cut, ...cut],
        [...cut, ...cut],
      ]);
    });
    it('blends an object that mixes with what is under it with what lay under the group', () => {
      const multiplied = `u\n1 0.5 0 0 0 Xy\n1 0 0 0 k\n${square(0, 0, 9)}\n0 1 0 0 k\n${square(5, 0, 9)}\nU\n0 1 0 1 0 Xy\n6 () XW`;
      // The first lies on nothing of the group. For the second, what is there is cleared where it lies, then it comes as it looks on what lay under the group.
      expect(drawn(multiplied)[0]).toEqual(['fill multiply', 'drawImage destination-out', 'drawImage lighter']);
    });
    it('draws objects that lie apart plainly', () => {
      const apart = `0 0.5 0 0 0 Xy\n1 0 0 0 k\n${square(0, 0, 9)}\n${square(30, 0, 9)}`;
      expect(drawn(knocking(apart))).toEqual([['fill source-over', 'fill source-over'], []]);
    });
    it('reaches into a group that leaves it to the group around it, and stops at one that says no', () => {
      const inner = (knockout: number) => knocking(`u\n${pair}\n0 1 0 ${knockout} 0 Xy\n6 () XW\nU`);
      expect(
        everywhere(inner(2))
          .flat()
          .filter((p) => p === 'fill lighter'),
      ).toHaveLength(4);
      expect(drawn(inner(0))).toEqual([['fill source-over', 'fill source-over'], []]);
    });
    it('draws an object that hides what is under it plainly, with its own smooth edge', () => {
      const solid = `1 0 0 0 k\n${square(0, 0, 9)}`;
      const faint = `0 0.5 0 0 0 Xy\n0 1 0 0 k\n${square(5, 0, 9)}\n0 1 0 0 0 Xy`;
      expect(drawn(knocking(`${solid}\n1 0 0 0 k\n${square(5, 0, 9)}`))).toEqual([['fill source-over', 'fill source-over'], []]);
      expect(everywhere(knocking(`${solid}\n${faint}`))).toContainEqual(['fill source-over', ...cut]);
    });
    it('draws any other group object by object', () => {
      // Cyan and magenta: nothing for the black plate.
      expect(drawn(`${pair}\n0 1 0 0 0 Xy\n6 () XW`)).toEqual([['fill source-over', 'fill source-over'], []]);
    });
  });

  const orange = `0 0.5 1 0 (Orange) 0 x\n${square(0, 0, 9)}`;
  const cyan = `1 0 0 0 k\n${square(20, 0, 9)}`;

  it('lays a named ink plainly in a blend mode that cannot work on one ink alone', () => {
    const blended = (mode: number) => {
      const scene = read(`${mode} 1 0 0 0 Xy\n${orange}`);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return painted(surface).map((plate) => plate[0]!.blend);
    };
    // Multiply darkens each ink by itself, the plate of the named ink too.
    expect(blended(1)).toEqual(['multiply', 'multiply', 'multiply']);
    // Difference and the modes that weigh one ink against the others are for the press inks alone.
    expect(blended(10)).toEqual(['difference', 'difference', 'source-over']);
    expect(blended(15)).toEqual(['luminosity', 'luminosity', 'source-over']);
  });

  describe('an object without ink for a plate', () => {
    const white = 'rgb(255.0 255.0 255.0)';
    const full = 'rgb(0.0 255.0 255.0)';
    const styles = (body: string) => {
      const scene = read(body);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return painted(surface).map((plate) => plate.map((p) => (p.op === 'fill' ? p.style : p.op)));
    };

    it('knocks out what the plate holds under it, a named ink included', () => {
      // The cyan square lies half over the orange one: there the orange goes. No other plate held anything under either.
      expect(styles(`${orange}\n1 0 0 0 k\n${square(5, 0, 9)}`)).toEqual([[full], [], [full, white]]);
    });

    it('leaves the plate alone where it is still bare paper', () => {
      expect(styles(`${orange}\n${cyan}`)).toEqual([[full], [], [full]]);
      // Paper on paper, whatever the colour is called and however see-through it is.
      expect(styles(`0 0 0 0 k\n${square(0, 0, 9)}\n0 0.5 0 0 0 Xy\n${square(20, 0, 9)}`)).toEqual([[], []]);
    });

    it('paints paper over a picture and over a group that is drawn as one, which may hold any ink', () => {
      const dot = picture(10, 50, 2, 2, 4, { samples: Array<number>(16).fill(9) });
      const paper = `0 0 0 0 k\n${square(10, 48, 2)}\n${square(100, 0, 5)}`;
      // Only the square on the picture is painted, not the one far from it.
      expect(styles(`${dot}\n${paper}`)).toEqual([
        ['drawImage', white],
        ['drawImage', white],
      ]);
      const faded = `u\n1 0 0 0 k\n${square(10, 48, 2)}\nU\n0 0.5 0 0 0 Xy\n6 () XW\n0 1 0 0 0 Xy`;
      expect(styles(`${faded}\n${paper}`)).toEqual([
        ['drawImage', white],
        ['drawImage', white],
      ]);
    });

    it('paints paper everywhere when some object is blended in a way that tells paper from nothing', () => {
      // Screened over paper a colour disappears; over nothing at all it would stay.
      const screened = `2 1 0 0 0 Xy\n1 0 0 0 k\n${square(40, 0, 9)}`;
      expect(styles(`0 0 0 0 k\n${square(40, 0, 9)}\n${screened}`)).toEqual([
        [white, full],
        [white, white],
      ]);
      // Multiplied, it comes out the same over both.
      expect(styles(`0 0 0 0 k\n${square(40, 0, 9)}\n1 1 0 0 0 Xy\n1 0 0 0 k\n${square(40, 0, 9)}`)).toEqual([[full], [white]]);
    });
  });

  it('lets an overprinting object touch only the plates of its own inks', () => {
    const scene = read(`1 O\n${orange}\n${cyan}\n0 0 0 1 k\n${square(40, 0, 9)}`);
    const surface = surfaceFor(scene);
    finish(new Renderer(scene).draw(surface, view(1), options(true)));
    const [cmy, k, named] = painted(surface).map((plate) => plate.filter((p) => p.op === 'fill'));
    // Cyan is one of three inks on its canvas, so it is painted with a copy of what lies beneath.
    expect(cmy).toHaveLength(1);
    expect(cmy![0]!.style).toHaveProperty('from');
    expect(k!.map((p) => p.style)).toEqual(['rgb(0.0 0.0 0.0)']);
    expect(named!.map((p) => p.style)).toEqual(['rgb(0.0 255.0 255.0)']);
  });

  it('sets each character where the design keeps it, and a ligature in one piece', () => {
    const office = { text: 'Office', segments: [segment(20, 50, 0, 6, [glyphRun(0, 22, 4, [0, 5, 12, 17, 22])], [[1, 1, 3]])] };
    const scene = parsePgf(pgf([{ name: 'A', body: textObject(0) }], textDocument([office])));
    const surface = surfaceFor(scene);
    finish(new Renderer(scene, [{ look: lookOf('Sample-Regular'), family: 'Sample' }]).draw(surface, view(1), options()));
    const [cmy, k] = painted(surface).map((plate) => plate.filter((p) => p.op === 'fillText').map((p) => [p.text, p.x, p.style]));
    const black = 'rgb(0.0 0.0 0.0)';
    expect(k).toEqual([
      ['O', 0, black],
      ['ffi', 5, black],
      ['c', 12, black],
      ['e', 17, black],
    ]);
    // Every plate gets it: a letter may be an emoji, which has colours of its own.
    expect(cmy!.map(([text, , style]) => [text, style])).toEqual(k!.map(([text]) => [text, 'rgb(255.0 255.0 255.0)']));
    expect(surface.laid!.every(Boolean)).toBe(true);
  });

  it('sets a stand-in font word by word with its letters moved together, so each word keeps its place and its room', () => {
    // Each word has 11 points in the design, where this device's font would take 12.
    const tight = { text: 'ab cd', segments: [segment(0, 50, 0, 5, [glyphRun(0, 28, 5, [0, 5.5, 11, 16.5, 22, 27.5])])] };
    const scene = parsePgf(pgf([{ name: 'A', body: textObject(0) }], textDocument([tight])));
    const surface = surfaceFor(scene);
    finish(new Renderer(scene, [{ look: lookOf('Sample-Regular') }]).draw(surface, view(1), options()));
    const k = painted(surface)[1]!.filter((p) => p.op === 'fillText');
    expect(k.map((p) => [p.text, p.x, p.spacing])).toEqual([
      ['ab', 0, '-0.5px'],
      ['cd', 16.5, '-0.5px'],
    ]);
  });

  it('rules text off where the file has its line, and through the middle of the small letters when it only says how wide', () => {
    const run = glyphRun(0, 30, 6, [0, 6, 12, 18, 24, 30, 30], { corner: [20, 42], down: [8] });
    const ruled = {
      text: 'Hello\r',
      looks: [[6, '/15 1 /16 1']] as [number, string][],
      segments: [segment(20, 50, 0, 6, [run], [], { under: [20, 51.5, 50, 52.5] })],
    };
    const scene = parsePgf(pgf([{ name: 'A', body: textObject(0) }], textDocument([ruled])));
    const surface = surfaceFor(scene);
    finish(new Renderer(scene, [{ look: lookOf('Sample-Regular'), family: 'Sample' }]).draw(surface, view(1), options()));
    const k = painted(surface)[1]!;
    // On the canvas y points down from the baseline. The small letters are five high here, and the rule is 0.6 thick.
    expect(k.filter((p) => p.op === 'fillRect').map((p) => p.box)).toEqual([
      [0, expect.closeTo(-2.8), 30, expect.closeTo(0.6)],
      [0, 1.5, 30, 1],
    ]);
    expect(k.filter((p) => p.op === 'fillText').map((p) => p.text)).toEqual(['H', 'e', 'l', 'l', 'o']);
  });

  it('sets an upright letter of a line that runs downwards with its middle at its place', () => {
    const column = { text: 'A\r', frame: '/1 2', segments: [segment(0, 0, 0, 2, [glyphRun(0, 24, 2, [6], { corner: [50, 10], down: [0, 12, 24] })])] };
    const scene = parsePgf(
      pgf(
        [{ name: 'A', body: `${textObject(0)}\n${textObject(1)}` }],
        textDocument([column, { text: 'B\r', segments: [segment(0, 80, 0, 2, [glyphRun(0, 6, 2)])] }]),
      ),
    );
    const surface = surfaceFor(scene);
    finish(new Renderer(scene, [{ look: lookOf('Sample-Regular'), family: 'Sample' }]).draw(surface, view(1), options()));
    // The text after it starts at its place again.
    expect(
      painted(surface)[1]!
        .filter((p) => p.op === 'fillText')
        .map((p) => [p.text, p.align]),
    ).toEqual([
      ['A', 'center'],
      ['B', 'start'],
    ]);
  });

  it('reads a mask by its lightness with named inks mixed in', () => {
    const scene = read(`0 0 0 1 k\n${square(0, 0, 9)}\n${orange}`);
    const [owner, art] = scene.layers[0]!.nodes;
    owner!.mask = { nodes: [art!], clipping: false, inverted: false };
    scene.layers[0]!.nodes = [owner!];
    finish(new Renderer(scene).draw(surfaceFor(scene), view(1), options()));
    const fills = contexts.flatMap((ctx) => ctx.painted.filter((p) => p.op === 'fill').map((p) => p.style));
    expect(fills).toContain('rgb(255.0 127.5 0.0)');
    expect(fills).not.toContain('rgb(0.0 255.0 255.0)');
  });
});
