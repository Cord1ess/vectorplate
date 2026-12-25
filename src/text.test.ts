import { parsePgf } from './pgf.js';
import type { GroupNode, Node, Scene, TextNode } from './scene.js';
import {
  bytes,
  glyphRun,
  oldText,
  opacityMask,
  pattern,
  patternPaint,
  pgf,
  segment,
  square,
  textDocument,
  textObject,
  textSetup,
  type StorySource,
} from './testing/fixtures.js';
import { TextDocument } from './textdoc.js';

const read = (stories: StorySource[], body = textObject(0), options?: Parameters<typeof textDocument>[1], rgb?: boolean) =>
  parsePgf(pgf([{ name: 'Art', body }], textDocument(stories, options), rgb));
const flat = (nodes: readonly Node[]): Node[] => nodes.flatMap((n) => (n.type === 'group' ? flat(n.children) : [n]));
const texts = (scene: Scene) => flat(scene.layers[0]!.nodes).filter((n): n is TextNode => n.type === 'text');
const BLACK = { kind: 'solid', color: [0, 0, 0, 1] };

/** "Hello" at (20, 50) on the page: the text's canvas has y down, and the page's origin is 100 down it. */
const hello: StorySource = { text: 'Hello\r', segments: [segment(20, 50, 0, 6, [glyphRun(0, 30, 6)])] };

describe('live text', () => {
  it('puts a line where the design laid it out, in its font, size and colour', () => {
    const scene = read([hello]);
    const [text] = texts(scene);
    expect(text!.runs).toEqual([
      {
        text: 'Hello',
        font: 0,
        size: 12,
        matrix: [1, 0, 0, 1, 20, 50],
        width: 30,
        smallCaps: false,
        fill: BLACK,
        fillOverprint: false,
        glyphs: { ids: [1, 2, 3, 4, 5], chars: [...'Hello'] },
      },
    ]);
    expect(scene.fonts).toEqual([{ name: 'Sample-Regular' }]);
    expect(scene.counts.texts).toBe(1);
    expect(scene.unsupported).toEqual({});
    // Room around the line's own box for accents and tails.
    expect(text!.bounds).toEqual([14, 42, 56, 64]);
  });

  it('keeps the place of every character when the design stores it, a ligature as one piece', () => {
    const office: StorySource = { text: 'Office\r', segments: [segment(20, 50, 0, 7, [glyphRun(0, 22, 5, [1, 6, 13, 18, 23, 26])], [[1, 1, 3]])] };
    const [run] = texts(read([office]))[0]!.runs;
    // The run ends where its last letter does, which is not where its box ends.
    expect(run).toMatchObject({ text: 'Office', matrix: [1, 0, 0, 1, 21, 50], starts: [0, 5, 5, 5, 12, 17], width: 22 });
  });

  it('starts a new run where the look changes', () => {
    const looks: StorySource['looks'] = [
      [2, '/53 << /0 << /0 2 /1 [ 1 0 1 1 0 ] >> >> /59 true'],
      [3, '/0 1 /1 8 /12 2'],
    ];
    const story: StorySource = { text: 'Hi yo', looks, segments: [segment(0, 0, 0, 5, [glyphRun(0, 25, 5, [0, 5, 10, 15, 20, 25])])] };
    const scene = read([story], undefined, { fonts: ['Sample-Regular', 'Sample-Bold'] });
    expect(texts(scene)[0]!.runs).toMatchObject([
      { text: 'Hi', font: 0, size: 12, matrix: [1, 0, 0, 1, 0, 100], fill: { color: [0, 1, 1, 0] }, fillOverprint: true },
      // Capitals are a look in the design, so the words themselves are stored small.
      { text: ' YO', font: 1, size: 8, matrix: [1, 0, 0, 1, 10, 100], starts: [0, 5, 10] },
    ]);
    expect(scene.fonts.map((font) => font.name)).toEqual(['Sample-Regular', 'Sample-Bold']);
  });

  it('adds the hyphen of a word broken at the end of a line', () => {
    const lines = [segment(0, 10, 0, 3, [glyphRun(0, 18, 3), glyphRun(18, 4, 1)], [[2, 2, 2]]), segment(0, 24, 3, 4, [glyphRun(0, 20, 4)])];
    const runs = texts(read([{ text: 'compact', segments: lines }]))[0]!.runs;
    expect(runs.map((run) => [run.text, run.matrix[4], run.matrix[5]])).toEqual([
      ['com', 0, 90],
      ['-', 18, 90],
      ['pact', 0, 76],
    ]);
  });

  it('follows a turned frame and stretched letters', () => {
    // A quarter turn clockwise on the text's canvas, and letters at half their width.
    const turned: StorySource = { ...hello, frame: '/2 [ 0 1 -1 0 100 0 ]', looks: [[6, '/6 0.5 /8 250']] };
    const [run] = texts(read([turned]))[0]!.runs;
    expect(run!.matrix).toEqual([0, -0.5, 1, expect.closeTo(0), 50, 80]);
    expect(run).toMatchObject({ width: 60, tracking: 3 });
  });

  it('shows each frame of a story with its own lines', () => {
    const frames = '<< /0 0 >> << /0 1 >>';
    const document = new TextDocument(
      bytes(
        `/0 << /1 << /0 [ << /0 << /0 << /0 (F) >> >> >> ] >> /8 << /0 [ << /0 << /2 << >> >> >> << /0 << /2 << /2 [ 1 0 0 1 50 0 ] >> >> >> ] >> >> ` +
          `/1 << /1 [ << /0 << /0 (One\rTwo\r) >> /1 << /0 [ ${frames} ] /2 [ << /99 /PC /6 [ ` +
          `<< /99 /F /10 0 /6 [ ${segment(0, 10, 0, 4, [glyphRun(0, 15, 4)])} ] >> << /99 /F /10 1 /6 [ ${segment(0, 10, 4, 4, [glyphRun(0, 15, 4)])} ] >> ] >> ] >> >> ] >>`,
      ),
      [0, 0],
    );
    expect(document.frame(0, 0)!.runs.map((run) => [run.text, run.matrix[4]])).toEqual([['One', 0]]);
    expect(document.frame(0, 1)!.runs.map((run) => [run.text, run.matrix[4]])).toEqual([['Two', 50]]);
    expect(document.frame(0, 2)).toBeUndefined();
  });

  it('reads documents that name their keys, as files saved for old versions do', () => {
    const strikes =
      '<< /StreamTag /PathSelectGroupCharacter /Children [ << /StreamTag /FrameStrike /Frame 0 /Children [ << /StreamTag /LineStrike /Children [ ' +
      '<< /StreamTag /Segment /Transform << /Origin [ 7 9 ] >> /Mapping << /CharacterCount 3 >> /Children [ << /StreamTag /GlyphStrike /Bounds [ 0 -8 11 2 ] /Glyphs [ 1 2 3 ] >> ] >> ] >> ] >> ] >>';
    const document = new TextDocument(
      bytes(
        '/DocumentResources << /FontSet << /Resources [ << /Resource << /Identifier << /Name (Old-Italic) /Type 0 >> >> >> ] >> ' +
          '/StyleSheetSet << /Resources [ << /Resource << /Name (Normal) /Features << /Font 0 /FontSize 10 >> >> >> ] >> ' +
          '/TextFrameSet << /Resources [ << /Resource << /Data << /Type 0 >> >> >> ] >> >> ' +
          '/DocumentObjects << /DocumentSettings << /NormalStyleSheet 0 >> /TextObjects [ << /Model << /Text (Hi\r) /StyleRun << /RunArray [ ' +
          `<< /RunData << /StyleSheet << /Parent 0 /Features << /FontSize 9 >> >> >> /Length 3 >> ] >> >> /View << /Frames [ << /Resource 0 >> ] /Strikes [ ${strikes} ] >> >> ] >>`,
      ),
      [0, 20],
    );
    expect(document.frame(0, 0)!.runs).toMatchObject([{ text: 'Hi', font: 'Old-Italic', size: 9, matrix: [1, 0, 0, 1, 7, 11], width: 11 }]);
  });

  it('steps over the resources it has no use for, whatever is in them', () => {
    const unused = '/3 << /0 [ << /0 (a\\) >> \\\\) /1 >> ] >> /9 << /not a value';
    const document = (more: string) => new TextDocument(bytes(`/0 << ${more} /1 << /0 [ << /0 << /0 << /0 (Kept) >> >> >> ] >> >> /1 << /1 [ ] >>`), [0, 0]);
    expect(() => document(`${unused} >>`)).not.toThrow();
    // The same anywhere else is damage.
    expect(() => document('/5 << /not a value >>')).toThrow();
  });

  it('takes the colour from the swatch the text names, so a named ink stays on its own plate', () => {
    const styles =
      '%AI9_BeginArtStyles\n/KnownStyle :\n(Anon 7) /Name ,\n/SimpleStyle :\n0 O\n0 0.5 1 0 (Orange) 0.25 x\n0 1 0 0 0 Xy\n/Paint ;\n /Def ;\n%AI9_EndArtStyles\n';
    const inked: StorySource = { ...hello, looks: [[6, '/53 << /0 << /0 2 /1 [ 1 0 0.375 0.75 0 ] >> /5 (Anon 7) >>']] };
    const scene = read([inked], `1 0 0 0 k\n${square(0, 0, 5)}\n${textObject(0)}\n${square(9, 0, 5)}`, { styles });
    expect(scene.spots.map((ink) => ink.name)).toEqual(['Orange']);
    expect(texts(scene)[0]!.runs[0]!.fill).toEqual({ kind: 'solid', color: [0, 0, 0, 0], spots: [[0, 0.75]] });
    // Reading the swatch leaves the artwork's own colour as it was.
    expect(flat(scene.layers[0]!.nodes).at(-1)).toMatchObject({ type: 'path', fill: { color: [1, 0, 0, 0] } });
  });

  it('shows the plain colour of letters whose swatch is a blend, as Illustrator does', () => {
    const styles =
      '%AI9_BeginArtStyles\n/KnownStyle :\n(Anon 8) /Name ,\n/SimpleStyle :\n0 O\n0 1 0 0 0 Xy\nBb\n2 (Warm) 7 8 0 0 1 0 0 1 0 0 1 Bg\n0 BB\n/Paint ;\n /Def ;\n%AI9_EndArtStyles\n';
    const blended: StorySource = { ...hello, looks: [[6, '/53 << /0 << /0 2 /1 [ 1 0 0.375 0.75 0 ] >> /5 (Anon 8) >>']] };
    const scene = read([blended], textObject(0), { styles });
    expect(texts(scene)[0]!.runs[0]!.fill).toMatchObject({ kind: 'solid', color: [0, 0.375, 0.75, 0] });
    expect(scene.unsupported).toEqual({});
  });

  it('gives text the opacity of its object, and leaves out hidden text', () => {
    const scene = read([hello], `${textObject(0)}\n0 0.5 0 0 0 Xy\n6 () XW\n1 Xw\n${textObject(0)}\n0 Xw`);
    expect(texts(scene).map((text) => text.opacity)).toEqual([0.5]);
    expect(scene.fonts).toHaveLength(1);
  });

  it('leaves text plain when the look in force belongs to the object before it', () => {
    // A shadow under the text is written first, at 75% and multiplied. `9 () XW` says the text has no look of its own.
    const scene = read([hello], `1 0.75 0 0 0 Xy\n${square(0, 0, 9)}\n${textObject(0)}\n9 () XW`);
    expect(texts(scene)).toMatchObject([{ opacity: 1, blend: 'source-over' }]);
  });

  it('cuts a group to its text with a mask of the letters, and does not paint the text', () => {
    // `H` with no outline to leave open, in front of the text, is how the file says so.
    const scene = read([hello], `q\n1 0 0 0 k\n${square(0, 0, 90)}\nH\n${textObject(0)}\nQ`);
    const [group] = scene.layers[0]!.nodes as [GroupNode];
    expect(group.children).toMatchObject([{ type: 'path' }]);
    expect(group.mask).toMatchObject({
      clipping: true,
      inverted: false,
      nodes: [{ type: 'text', runs: [{ text: 'Hello', fill: { kind: 'solid', color: [0, 0, 0, 0] } }] }],
    });
    expect([scene.counts.texts, scene.unsupported]).toEqual([1, {}]);
    // Text that only follows an outline left open is text like any other.
    const plain = read([hello], `q\n0 0 m\n9 9 L\nH\nN\n${textObject(0)}\nQ`);
    expect((plain.layers[0]!.nodes[0] as GroupNode).children.map((node) => node.type)).toEqual(['text']);
  });

  it('paints the outline of a text area like any other path', () => {
    const area = `/AI11Text :\n0 /FreeUndo ,\n0 /FrameIndex ,\n0 /StoryIndex ,\n/Art :\nX=\n0 1 0 0 k\n${square(10, 40, 50)}\nX+\n; /ConfiningPath ,\n;`;
    const nodes = flat(read([hello], area).layers[0]!.nodes);
    expect(nodes.map((node) => node.type)).toEqual(['path', 'text']);
  });

  it('counts text it cannot place: on a path or under a line the file does not place, or missing from the file', () => {
    const onPath: StorySource = { ...hello, frame: '/0 2' };
    const underlined: StorySource = { ...hello, looks: [[6, '/16 1']] };
    const scene = read([onPath, underlined], `${textObject(0)}\n${textObject(1)}\n${textObject(5)}`);
    expect(scene.unsupported).toEqual({ text: 3 });
    // The underlined line is still shown, without its line.
    expect(texts(scene).map((text) => text.runs[0]!.text)).toEqual(['Hello']);
  });

  describe('tabs', () => {
    /** "a", a tab that three glyphs fill up to the stop at 30, and "b". The first of them stands 4 beyond where "a" ends. */
    const line = (leader: string): StorySource => ({
      text: 'a\tb\r',
      paragraphs: [[4, [[30, leader]]]],
      segments: leader
        ? [segment(0, 50, 0, 4, [glyphRun(0, 36, 6, [0, 10, 14, 18, 30, 36, 36], { ends: [0, 6, 14, 18, 30, 36, 36] })], [[2, 1, 3]])]
        : [segment(0, 50, 0, 4, [glyphRun(0, 36, 4, [0, 6, 30, 36, 36])])],
    });

    it('fills a tab with the leader of the stop it runs to, each mark where the file has it', () => {
      const scene = read([line('.')]);
      expect(texts(scene)[0]!.runs.map((run) => [run.text, run.matrix[4], run.starts, run.width])).toEqual([
        // The word ends where its last letter does, not where the first mark stands.
        ['a', 0, [0], 6],
        ['...', 10, [0, 4, 8], 20],
        ['b', 30, [0], 6],
      ]);
      expect(scene.unsupported).toEqual({});
    });
    it('keeps the words of a tab without a leader apart', () => {
      expect(texts(read([line('')]))[0]!.runs).toMatchObject([{ text: 'a b', starts: [0, 6, 30], width: 36 }]);
    });
  });

  describe('rules', () => {
    it('draws the line under text where the file keeps it', () => {
      // The baseline is 8 below the top of the box, and the line 1.5 below that.
      const run = glyphRun(0, 30, 6, [0, 6, 12, 18, 24, 30, 30], { corner: [20, 42], down: [8] });
      const underlined: StorySource = { text: 'Hello\r', looks: [[6, '/16 1']], segments: [segment(20, 50, 0, 6, [run], [], { under: [20, 51.5, 50, 52.5] })] };
      const scene = read([underlined]);
      expect(texts(scene)[0]!.runs).toMatchObject([{ text: 'Hello', matrix: [1, 0, 0, 1, 20, 50], rules: [{ from: 0, to: 30, top: -1.5, thickness: 1 }] }]);
      expect(scene.unsupported).toEqual({});
    });
    it('strikes text through along its width, for the font to say how high', () => {
      const scene = read([{ ...hello, looks: [[6, '/15 1']] }]);
      expect(texts(scene)[0]!.runs[0]!.rules).toEqual([{ from: 0, to: 30, thickness: expect.closeTo(0.6) }]);
      expect(scene.unsupported).toEqual({});
    });
  });

  it('sets raised and lowered characters at the size and place the file gives each', () => {
    // "x" on the baseline and a raised "2" at half the size.
    const places = { corner: [0, 40] as [number, number], down: [10, 4, 10] };
    const squared = (sizes?: [number, number, number][]): StorySource => ({
      text: 'x2\r',
      looks: [
        [1, ''],
        [1, '/13 1'],
        [1, ''],
      ],
      segments: [segment(0, 50, 0, 3, [glyphRun(0, 12, 3, [0, 8, 12, 12], { ...places, ...(sizes && { sizes }) })])],
    });
    const sized: [number, number, number][] = [
      [1, 1, 1],
      [1, 0.5, 0.5],
      [1, 1, 1],
    ];
    const scene = read([squared(sized)]);
    expect(texts(scene)[0]!.runs.map((run) => [run.text, run.size, run.matrix[4], run.matrix[5]])).toEqual([
      ['x', 12, 0, 50],
      ['2', 6, 8, 56],
    ]);
    expect(scene.unsupported).toEqual({});
    // Without the size it is shown as large as its neighbours, and counted.
    expect(read([squared()]).unsupported).toEqual({ text: 1 });
  });

  describe('characters with a place of their own', () => {
    const close = (matrix: readonly number[]) => matrix.map((value) => expect.closeTo(value, 6));
    const placed = (frame: string, text: string, run: string, looks?: StorySource['looks']): StorySource => ({
      text,
      frame,
      ...(looks && { looks }),
      segments: [segment(0, 0, 0, text.length, [run])],
    });

    it('turns each character on the spot against the clock', () => {
      const run = glyphRun(0, 20, 3, [0, 10, 20, 20], { corner: [20, 42], down: [8, 8, 8] });
      const scene = read([placed('/2 [ 1 0 0 1 0 0 ]', 'Hi\r', run, [[3, '/10 90']])]);
      expect(texts(scene)[0]!.runs.map((one) => [one.text, one.matrix])).toEqual([
        ['H', close([0, 1, -1, 0, 20, 50])],
        ['i', close([0, 1, -1, 0, 30, 50])],
      ]);
      expect(scene.unsupported).toEqual({});
    });

    it('sets text on a path glyph by glyph, each turned as the file says', () => {
      const turns = [
        [1, 0, 0, 1, 0, 0],
        // A quarter with the clock on the text's canvas: this one runs down the page.
        [0, 1, -1, 0, 0, 0],
        [1, 0, 0, 1, 0, 0],
      ];
      const run = glyphRun(0, 20, 3, [0, 10, 20, 20], { corner: [30, 40], down: [5, 7, 9], turns });
      const scene = read([placed('/0 2', 'Hi\r', run)]);
      expect(texts(scene)[0]!.runs.map((one) => [one.text, one.matrix])).toEqual([
        ['H', close([1, 0, 0, 1, 30, 55])],
        ['i', close([0, -1, 1, 0, 40, 53])],
      ]);
      expect(texts(scene)[0]!.runs[0]).not.toHaveProperty('centred');
      expect(scene.unsupported).toEqual({});
    });

    it('stands the letters of a line that runs downwards upright in the middle of their squares', () => {
      // Each square is 12 high. The file gives the middle of the column once and the top of every square.
      const run = glyphRun(0, 48, 4, [6], { corner: [50, 10], down: [0, 12, 24, 36, 48] });
      const scene = read([placed('/1 2', 'A。「\r', run)]);
      expect(texts(scene)[0]!.runs.map((one) => [one.text, one.centred, one.matrix])).toEqual([
        // The baseline lies 0.88 of the size below the top of the square.
        ['A', true, close([1, 0, 0, 1, 56, 100 - 10 - 0.88 * 12])],
        // A full stop moves from the lower left of its square to the upper right.
        ['。', true, close([1, 0, 0, 1, 56 + 7.2, 100 - 22 - 0.28 * 12])],
        // A bracket lies on its side, turned about the middle of its square.
        ['「', true, close([0, -1, 1, 0, 56 - 0.38 * 12, 100 - 34 - 6])],
      ]);
      expect(scene.unsupported).toEqual({});
    });
  });

  describe('scripts that join their letters', () => {
    const words = (composed: boolean): StorySource => ({
      text: 'আম আম\r',
      segments: [segment(0, 50, 0, 6, [glyphRun(0, 46, 6, [0, 10, 20, 26, 36, 46, 46])], [], { composed })],
    });

    it('starts each word where the file has it when Illustrator set the letters one by one, and says that only its glyphs tell how it looks', () => {
      const scene = read([words(false)]);
      // The browser joins the letters, which the file does not.
      expect(texts(scene)[0]!.runs).toMatchObject([{ text: 'আম আম', starts: [0, 10, 20, 26, 36], width: 46, rough: true }]);
    });
    it('fits the line to its width when Illustrator composed it, as its glyphs are then not its characters', () => {
      const [run] = texts(read([words(true)]))[0]!.runs;
      expect(run).toMatchObject({ text: 'আম আম', width: 46 });
      expect(run).not.toHaveProperty('starts');
    });
  });

  it('leaves out the glyph of a character that has none', () => {
    // An accent the font lacks: Illustrator draws the letter alone.
    const story: StorySource = { text: 'e\u0301a', segments: [segment(0, 50, 0, 3, [glyphRun(0, 20, 2, [0, 10, 20])], [[0, 1, 1]])] };
    const scene = read([story]);
    expect(texts(scene)[0]!.runs).toMatchObject([{ text: 'ea', starts: [0, 10], glyphs: { ids: [1, 2], xs: [0, 10], chars: ['e', 'a'] } }]);
    expect(scene.unsupported).toEqual({});
  });

  it('reads the text of an opacity mask, and steps over text that is kept for editing only', () => {
    const masked = read([hello], `0 0 0 1 k\n${square(0, 0, 90)}\n${opacityMask(textObject(0))}`);
    const [path] = masked.layers[0]!.nodes;
    expect(path!.mask).toMatchObject({ nodes: [{ type: 'text', runs: [{ text: 'Hello', matrix: [1, 0, 0, 1, 20, 50], glyphs: { ids: [1, 2, 3, 4, 5] } }] }] });
    expect(masked.unsupported).toEqual({});
    expect(masked.counts.texts).toBe(0);
    const bent = opacityMask(textObject(0)).replace('/Mask :', '/Envelope :');
    const kept = read([hello], `0 0 0 1 k\n${square(0, 0, 90)}\n${bent}`);
    expect(kept.layers[0]!.nodes[0]!.mask).toBeUndefined();
    expect(kept).toMatchObject({ fonts: [], unsupported: {} });
  });

  it('counts a line in looks of different sizes when the file keeps only its width', () => {
    const looks: StorySource['looks'] = [
      [2, ''],
      [4, '/1 20'],
    ];
    expect(read([{ ...hello, looks }]).unsupported).toEqual({ text: 1 });
  });

  it('counts text whose document cannot be read or is not in the file', () => {
    expect(() => new TextDocument(bytes('/0 << oops >>'), [0, 0])).toThrow();
    expect(parsePgf(pgf([{ name: 'Art', body: textObject(0) }], textSetup('/0 << oops >>'))).unsupported).toEqual({ text: 1 });
    expect(parsePgf(pgf([{ name: 'Art', body: textObject(0) }])).unsupported).toEqual({ text: 1 });
  });
});

describe('text of a file from before version 11', () => {
  const old = (body: string) => parsePgf(pgf([{ name: 'Art', body }]));

  it('sets words from a point in their font, size and colour', () => {
    const scene = old(`0 0.6 1 0 k\n${oldText(20, 50, '(\\114\\151\\166\\145) Tx 1 0 Tk\n(\\r) TX')}`);
    const [text] = texts(scene);
    expect(text!.runs).toEqual([
      { text: 'Live', font: 0, size: 12, matrix: [1, 0, 0, 1, 20, 50], fill: { kind: 'solid', color: [0, 0.6, 1, 0] }, fillOverprint: false },
    ]);
    expect(scene.fonts).toEqual([{ name: 'Arial-BoldMT' }]);
    expect(scene.counts.texts).toBe(1);
    expect(scene.unsupported).toEqual({});
    // Roomy, as only the device knows how wide its font sets the words.
    const [left, bottom, right, top] = text!.bounds;
    expect(left <= 20 && bottom <= 47 && right >= 20 + 4 * 12 * 0.6 && top >= 62).toBe(true);
  });

  it('takes the colour written inside the text, and outlines letters that are not filled', () => {
    const scene = old(oldText(0, 0, '0 0 0 1 k\n1 0 0 0 K\n2 w\n1 Tr\n(A) Tx\nT*\n2 Tr\n(B) Tx', { settings: '15 0 Tl' }));
    const [outlined, both] = texts(scene)[0]!.runs;
    expect(outlined).toMatchObject({ text: 'A', matrix: [1, 0, 0, 1, 0, 0], stroke: { width: 2, paint: { color: [1, 0, 0, 0] } } });
    expect(outlined!.fill).toBeUndefined();
    // The next line lies its leading lower.
    expect(both).toMatchObject({ text: 'B', matrix: [1, 0, 0, 1, 0, -15], fill: BLACK, stroke: { width: 2 } });
  });

  it('fills letters with a pattern by laying its tiles in their shape', () => {
    const tile = pattern('Dots', [0, 0, 5, 5], `0 1 0 0 k\n${square(1, 1, 3)}`);
    const settings = `${patternPaint('Dots', [2, 0, 0, 2, 7, 9])}\n2 Tr\n1 0 0 0 K`;
    const scene = parsePgf(pgf([{ name: 'Old', body: oldText(0, 0, '(A) Tx', { settings }) }], tile));
    const [{ children }] = scene.layers[0]!.nodes as [GroupNode];
    expect(children).toMatchObject([
      {
        type: 'group',
        children: [{ type: 'tiles', matrix: [2, 0, 0, 2, 7, 9] }],
        mask: { clipping: true, nodes: [{ runs: [{ text: 'A', fill: { color: [0, 0, 0, 0] } }] }] },
      },
      { type: 'text', runs: [{ text: 'A', stroke: { paint: { color: [1, 0, 0, 0] } } }] },
    ]);
    expect(scene.unsupported).toEqual({});
  });

  it('lays a pattern along the outline of letters, and leaves one that is only in force alone', () => {
    const tile = pattern('Dots', [0, 0, 5, 5], `0 1 0 0 k\n${square(1, 1, 3)}`);
    const read = (settings: string) => {
      const scene = parsePgf(pgf([{ name: 'Old', body: oldText(0, 0, '(A) Tx', { settings }) }], tile));
      return (scene.layers[0]!.nodes as [GroupNode])[0].children;
    };
    const along = patternPaint('Dots', [2, 0, 0, 2, 7, 9], 'P');
    expect(read(`1 0 0 0 k\n${along}\n2 Tr`)).toMatchObject([
      { type: 'text', runs: [{ text: 'A', fill: { color: [1, 0, 0, 0] } }] },
      { children: [{ type: 'tiles' }], mask: { clipping: true, nodes: [{ runs: [{ text: 'A', rough: true, stroke: { paint: { color: [0, 0, 0, 0] } } }] }] } },
    ]);
    // Letters that are only filled have no outline to lay it along, and those only outlined nothing to fill.
    expect(read(`1 0 0 0 k\n${along}`)).toMatchObject([{ type: 'text', runs: [{ fill: { color: [1, 0, 0, 0] } }] }]);
    expect(read(`${patternPaint('Dots', [2, 0, 0, 2, 7, 9])}\n1 0 0 0 K\n1 Tr`)).toMatchObject([
      { type: 'text', runs: [{ stroke: { paint: { color: [1, 0, 0, 0] } } }] },
    ]);
  });

  it('keeps the letters of other languages, and a line set around its middle', () => {
    const [text] = texts(old(oldText(100, 50, '(caf\\351 \\200) Tx', { settings: '1 Ta\n50 Tt' })));
    expect(text!.runs[0]).toMatchObject({ text: 'café €', centred: true, tracking: 0.6 });
  });

  it('counts text that is drawn without all of its look', () => {
    // Room added between two letters by hand, and a line set from the right.
    expect(old(oldText(0, 0, '(A) Tx 0 -80 Tk\n(V) Tx 1 0 Tk')).unsupported).toEqual({ text: 1 });
    const right = old(oldText(0, 0, '(Right) Tx', { settings: '2 Ta' }));
    expect(texts(right)).toHaveLength(1);
    expect(right.unsupported).toEqual({ text: 1 });
  });

  it('counts text in a shape or along a path, whose words it would have to place itself', () => {
    const scene = old(oldText(0, 0, '(Wrapped in a box) Tx', { kind: 1 }));
    expect(texts(scene)).toEqual([]);
    expect(scene.unsupported).toEqual({ text: 1 });
  });

  it('reads on behind text that never ends', () => {
    const open = oldText(0, 0, '(Open) Tx').replace(/\nTO$/, '');
    const scene = parsePgf(
      pgf([
        { name: 'One', body: open },
        { name: 'Two', body: square(0, 0, 5) },
      ]),
    );
    expect(scene.layers.map((layer) => layer.nodes.length)).toEqual([1, 1]);
  });
});
