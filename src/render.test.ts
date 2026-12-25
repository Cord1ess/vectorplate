import { parsePgf } from './pgf.js';
import { lookOf } from './fonts.js';
import { newContext, type Surface } from './plates.js';
import type { View } from './protocol.js';
import type { DrawOptions } from './painting.js';
import { plateKinds, Renderer } from './render.js';
import type { ImageNode, Scene } from './scene.js';
import { contexts, fakeCanvas, type FakeContext, type Painted } from './testing/canvas.js';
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

  describe('meshes', () => {
    /** Runs from one amount of cyan to another, `size` wide and high from (x, y) on. */
    const mesh = (x: number, y: number, size: number, [from, to] = [1, 1], opacity = 1) => {
      const corner = (right: number, up: number) => {
        const [px, py] = [x + right * size, y + up * size];
        return `%_[${right ? to : from} 0 0 0 ${opacity} ${px} ${py} ${px} ${py} 1 ${px} ${py} 1 ] /N X#`;
      };
      const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
      return ['/Mesh X!', '%_[1 1 ] /Size X#', '%_/DeviceCMYK /CS X#', ...corners, '%_/E X#', '%_/End X!'].join('\n');
    };
    const clipped = (art: string) => `q\n0 0 m\n90 0 L\n0 90 L\n0 0 L\nW\nn\n${art}\nQ`;
    const draw = (body: string) => {
      const surface = surfaceFor(read(body));
      contexts.length = 0;
      finish(new Renderer(read(body)).draw(surface, view(1), options()));
      return { ops: painted(surface).map((plate) => plate.map((p) => p.op)), plates: painted(surface), canvases: contexts.length };
    };
    /** The cyan and how solid it is, at a pixel of what was put on a canvas last. */
    const at = (plate: Painted[], x: number, y: number) => {
      const pixels = plate.findLast((p) => p.op === 'putImageData')!.style as Uint8ClampedArray;
      return [pixels[(y * 200 + x) * 4], pixels[(y * 200 + x) * 4 + 3]];
    };

    it('come on the page in one piece, cut to their clips in memory, without a canvas for any', () => {
      const { ops, plates, canvases } = draw([clipped(mesh(0, 0, 90)), mesh(100, 10, 20, [0, 0]), clipped(mesh(20, 20, 10))].join('\n'));
      expect(canvases).toBe(0);
      expect(ops).toEqual([['putImageData'], ['putImageData']]);
      // Page points up, pixels down.
      expect(at(plates[0]!, 10, 90)).toEqual([0, 255]);
      expect(at(plates[0]!, 80, 20)).toEqual([0, 0]);
      expect(at(plates[0]!, 110, 80)).toEqual([255, 255]);
      expect(plates[0]![0]!.box).toEqual([0, 0, 121, 100]);
    });

    it('mix in memory as they would on a canvas', () => {
      const { plates } = draw([mesh(0, 0, 40), mesh(10, 10, 40, [0, 0], 0.4), mesh(60, 0, 10, [1, 1], 0.4), mesh(60, 0, 10, [0, 0], 0.4)].join('\n'));
      expect(at(plates[0]!, 5, 90)).toEqual([0, 255]);
      // White at 40% over full cyan, then alone, then over cyan at 40%.
      expect(at(plates[0]!, 20, 80)).toEqual([102, 255]);
      expect(at(plates[0]!, 45, 55)).toEqual([255, 102]);
      expect(at(plates[0]!, 65, 95)).toEqual([159, 163]);
    });

    it('are laid down before something is painted over them, and wait while it lies elsewhere', () => {
      const [one, two] = [mesh(0, 0, 20), mesh(24, 0, 20)];
      const black = (x: number) => `0 0 0 1 k\n${square(x, 0, 10)}`;
      expect(draw([one, black(100), two].join('\n')).ops[1]).toEqual(['fill', 'putImageData']);
      expect(draw([one, black(5), two].join('\n')).ops[1]).toEqual(['putImageData', 'fill', 'putImageData']);
      // In a box where something was painted before, they have to be laid over it.
      expect(draw([black(5), one, two].join('\n')).ops[1]).toEqual(['fill', 'drawImage']);
      expect(draw([one, `q\n${square(0, 0, 90, 'W\nn')}\n${two}\n${black(70)}\nQ`].join('\n')).ops[1]).toEqual(['putImageData', 'fill', 'drawImage']);
    });

    it('are thinned by a mask in memory: only its own art takes canvases', () => {
      const masked = (art: string) => `${art}\n${opacityMask(`0 0 0 0.5 k\n${square(0, 0, 90)}`)}`;
      const { plates, canvases } = draw(masked(mesh(0, 0, 40)));
      const { pixels } = (plates[0]!.at(-1)!.style as FakeContext['canvas']).context;
      // The stand-in for a canvas reads as white all over, which opens the mask: the mesh comes through as it is.
      const middle = (pixels!.length >> 3) & ~3;
      expect([pixels![middle], pixels![middle + 3]]).toEqual([0, 255]);
      expect(canvases).toBeLessThan(draw(masked(`u\n${mesh(0, 0, 40)}\n${square(50, 0, 5)}\nU`)).canvases);
    });

    it('do not come on another picture when theirs is given up', () => {
      const scene = read([mesh(0, 0, 20), ...Array.from({ length: 80 }, () => square(100, 0, 1))].join('\n'));
      const renderer = new Renderer(scene);
      const [first, second] = [surfaceFor(scene), surfaceFor(scene)];
      const steps = renderer.draw(first, view(1), options());
      steps.next();
      steps.return();
      finish(renderer.draw(second, view(1), { ...options(), hidden: new Set([0]) }));
      expect([...painted(first), ...painted(second)].flat().filter((p) => p.op !== 'fill')).toEqual([]);
      finish(renderer.draw(second, view(1), options()));
      expect(painted(second)[0]!.filter((p) => p.op === 'putImageData')).toHaveLength(1);
    });
  });

  it('puts the named inks of a picture and of a mesh on their own plates, and in a mask what they are mixed from', () => {
    /** The middle pixel of what was last laid on each plate, as red, green and blue. */
    const laid = (surface: Surface) =>
      painted(surface).map((plate) => {
        const { pixels } = (plate.at(-1)!.style as FakeContext['canvas']).context;
        const at = (pixels!.length >> 3) & ~3;
        return [...pixels!.subarray(at, at + 3)];
      });
    const draw = (scene: Scene) => {
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return surface;
    };
    const show = (scene: Scene) => laid(draw(scene));
    const orange = '0 0.5 1 0 (Orange) 0 x';
    const grey = picture(0, 90, 2, 1, 1, { samples: [51, 51], coloured: 2 });
    const others = ['Violet', 'Green', 'Gold'].map((name) => `0 1 0 0 (${name}) 0 x\n${square(0, 0, 1)}`).join('\n');
    // Four fifths of the ink: white paper on the other plates, that of an ink with a canvas of its own among them.
    expect(show(read(`${orange}\n${grey}\n${others}\n${orange}\n${grey}`))).toEqual([
      [255, 255, 255],
      [255, 255, 255],
      [51, 255, 255],
      [255, 255, 255],
    ]);
    expect(show(read(`0.5 0 1 0.25 k\n${grey}`))).toEqual([
      [153, 255, 51],
      [204, 204, 204],
    ]);
    const corner = (x: number, y: number) => `%_[0.5 1 1 ${x} ${y} ${x} ${y} 1 ${x} ${y} 1 ] /N X#`;
    const inks = '%_[ [0 0.5 1 0 /DeviceCMYK (Orange) /Separation] [1 0 0 0 /DeviceCMYK (Cyan) /Separation] 2 /NChannel] /CS X#';
    const mesh = ['/Mesh X!', '%_[1 1 ] /Size X#', inks, corner(0, 0), corner(90, 0), corner(90, 90), corner(0, 90), '%_/E X#', '%_/End X!'].join('\n');
    expect(show(read(`${mesh}\n${others}\n${mesh}`))).toEqual([
      [128, 255, 255],
      [255, 255, 255],
      [0, 255, 255],
      [255, 255, 255],
    ]);
    // A mask has no plates of named inks.
    contexts.length = 0;
    draw(read(`${square(0, 0, 90)}\n${opacityMask(mesh.replace(/^%_/gm, ''))}`));
    const mixes = contexts.map(({ pixels }) => pixels && [...pixels.subarray((pixels.length >> 3) & ~3).subarray(0, 3)].join());
    expect(mixes).toContain('128,128,0');
  });

  it('cuts art out with smooth edges, and leaves a clip that follows the pixels to the browser', () => {
    // The black square leaves the plate of the other inks alone.
    const slanted = 'q\n0 0 m\n90 0 L\n0 90 L\n0 0 L\nW\nn\n';
    const draw = (clip: string, look = '') => {
      contexts.length = 0;
      const scene = read(`${clip}${look}${square(0, 0, 50)}\nQ`);
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options()));
      return painted(surface);
    };
    expect(draw(`q\n${square(0, 0, 90, 'W\nn')}\n`)[1]!.map((p) => p.op)).toEqual(['fill']);
    expect(draw(slanted).map((plate) => plate.map((p) => [p.op, p.blend]))).toEqual([[], [['drawImage', 'source-over']]]);
    // Art that prints over what is behind it holds a copy of that: the place is emptied through the shape, and the copy is added there.
    expect(draw(slanted, '1 O\n').map((plate) => plate.map((p) => [p.op, p.blend]))).toEqual([
      [],
      [
        ['drawImage', 'destination-out'],
        ['drawImage', 'lighter'],
      ],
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
    const placed = ['drawImage destination-out', 'drawImage lighter'];
    const over = (look: string, art: string) => `${look}\n1 0 0 0 k\n${square(0, 0, 9)}\n${look}\n${art}`;
    it('thins the edge of an object out once: its paint is laid all over and then cut to its shape', () => {
      const lists = everywhere(knocking(over('1 0.5 0 0 0 Xy', `0 1 0 0 k\n${square(5, 0, 9)}`)));
      expect(lists).toContainEqual(['drawImage source-over', 'fill multiply', 'drawImage destination-in']);
      // The line's paint goes all over, then the fill and the line on it, in one piece that is blended.
      const both = everywhere(knocking(over('1 0.5 0 0 0 Xy', `0 1 0 0 k\n0 0 1 0 K\n1 w\n${square(5, 0, 9, 'b')}`)));
      expect(both).toContainEqual(['fill source-over', 'fill source-over', 'stroke source-over']);
    });
    it('draws a group that is see-through as a whole once, and adds it after the cut', () => {
      const group = (mode: number) => `u\n0 1 0 0 0 Xy\n0 1 0 0 k\n${square(5, 0, 9)}\nU\n${mode} 0.5 0 0 0 Xy\n6 () XW`;
      const mixing = `1 0.5 0 0 0 Xy\n${square(40, 0, 9)}`;
      const plain = knocking(`${over('0 0.5 0 0 0 Xy', group(0))}\n${mixing}`);
      expect(everywhere(plain)).toContainEqual(['drawImage source-over', 'drawImage destination-in', 'drawImage lighter']);
      expect(drawn(plain)[0]!.slice(1, 3)).toEqual(placed);
      // One that blends is laid over itself till its edge is hard, on one canvas for a plate after the other.
      const blended = knocking(over('0 0.5 0 0 0 Xy', group(1)));
      expect(everywhere(blended)).toContainEqual(Array(10).fill('drawImage source-over'));
      expect(everywhere(blended)).toContainEqual(['drawImage source-over', 'drawImage multiply', 'drawImage destination-in']);
    });
    it('cuts out all of a group whose shapes are see-through', () => {
      const inner = `u\n0 0.5 0 0 0 Xy\n0 1 0 0 k\n${square(5, 0, 9)}\n0 1 0 0 0 Xy\nU`;
      const scene = read(knocking(over('0 0.5 0 0 0 Xy', inner)));
      contexts.length = 0;
      finish(new Renderer(scene).draw(surfaceFor(scene), view(1), options()));
      // On the black plate magenta is paper: what is black there is the hole.
      expect(contexts.flatMap((ctx) => ctx.painted).filter((p) => p.op === 'fill' && p.style === 'rgb(0.0 0.0 0.0)')).toHaveLength(1);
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

    it('paints paper over a picture and over a group that is drawn as one, and only on the plates these have ink for', () => {
      const dot = picture(10, 50, 2, 2, 4, { samples: Array<number>(16).fill(9) });
      const paper = `0 0 0 0 k\n${square(10, 48, 2)}\n${square(100, 0, 5)}`;
      // Only the square on the picture is painted, not the one far from it.
      expect(styles(`${dot}\n${paper}`)).toEqual([
        ['drawImage', white],
        ['drawImage', white],
      ]);
      const faded = `u\n1 0 0 0 k\n${square(10, 48, 2)}\n${square(11, 48, 2)}\nU\n0 0.5 0 0 0 Xy\n6 () XW\n0 1 0 0 0 Xy`;
      expect(styles(`${faded}\n${paper}`)).toEqual([['drawImage', white], []]);
      // Around one shape alone a group needs no canvas.
      expect(styles(faded.replace(`${square(11, 48, 2)}\n`, ''))).toEqual([[full], []]);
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

  it('lets an overprinting picture in one colour touch only its own inks, and one in press inks all but the named ones', () => {
    const drawn = (more: Partial<ImageNode>, overprint = true) => {
      const scene = read(`${orange}`);
      const bounds = [0, 0, 10, 10] as const;
      const node = {
        type: 'image',
        width: 1,
        height: 1,
        samples: Uint8Array.of(0),
        channels: 1,
        alpha: false,
        matrix: [10, 0, 0, 10, 0, 0],
        bounds,
        opacity: 1,
        blend: 'source-over',
      };
      scene.layers[0]!.nodes = [{ ...node, overprint: true, ...more } as unknown as ImageNode];
      const surface = surfaceFor(scene);
      finish(new Renderer(scene).draw(surface, view(1), options(overprint)));
      return painted(surface).map((plate) => plate.map((p) => p.op));
    };
    const cyanInk = { tint: { color: [1, 0, 0, 0] } } as const;
    // Over a copy of what is there, as cyan shares its canvas with two more.
    expect(drawn(cyanInk)).toEqual([['fillRect'], [], []]);
    expect(drawn({ tint: { color: [0, 0, 0, 1] } })).toEqual([[], ['drawImage'], []]);
    expect(drawn({ tint: { color: [0, 0, 0, 0], spots: [[0, 1]] } })).toEqual([[], [], ['drawImage']]);
    expect(drawn({ samples: Uint8Array.of(9, 9, 9, 9), channels: 4 })).toEqual([['drawImage'], ['drawImage'], []]);
    // Without overprint it takes away what lies under it, but for bare paper.
    expect(drawn(cyanInk, false)[0]).toEqual(['drawImage']);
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
