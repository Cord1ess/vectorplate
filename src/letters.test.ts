import { FontFile } from './fontfile.js';
import { traceText } from './letters.js';
import { parsePgf } from './pgf.js';
import type { GroupNode, PathNode, TextNode } from './scene.js';
import { glyphRun, pattern, patternPaint, pgf, segment, square, textDocument, textObject, type StorySource } from './testing/fixtures.js';
import { cffTable, namesOf, openType, trueType, type FontPoint } from './testing/fonts.js';

/** A box from the baseline up, as wide and as tall as given, in thousandths of the size. */
const box = (width: number, height: number): FontPoint[] => [
  [0, 0],
  [width, 0],
  [width, height],
  [0, height],
];
const NAME = 'Sample-Regular';
/** Letters 1 to 4 draw a, b, a joined "ab" no character stands for, and H. */
const glyphs = [{ advance: 500 }, ...[box(400, 500), box(400, 600), box(900, 700), box(500, 800)].map((ring) => ({ advance: 500, contours: [ring] }))];
const file = (version = 'Version 1', chars = ['', 'a', 'b', '', 'H'], name = NAME) => trueType(glyphs, false, namesOf(name, version, chars));
const font = (...args: Parameters<typeof file>) => FontFile.open(file(...args), NAME);

const read = (story: StorySource, version?: string) => parsePgf(pgf([{ name: 'Art', body: textObject(0) }], textDocument([story], { version })));
/** The corners of what each run is drawn with. */
const boxes = ({ runs }: ReturnType<typeof traceText>) =>
  [...runs.values()].map((shapes) => shapes.map((shape: PathNode) => shape.bounds.map((v) => Math.round(v * 100) / 100)));
const line = (text: string, run: string, ...rest: [exceptions?: [number, number, number][], options?: { composed?: boolean }]): StorySource => ({
  text,
  segments: [segment(20, 50, 0, text.length, [run], ...rest)],
});

describe('text drawn from the file of its font', () => {
  it('puts each letter where the design has it', () => {
    const scene = read(line('ab', glyphRun(0, 20, 2, [0, 10, 20])));
    const traced = traceText(scene, [font()]);
    // 12 points: a box of 0.4 by 0.5 at 20, and one of 0.4 by 0.6 at 30.
    expect(boxes(traced)).toEqual([[[20, 50, 34.8, 57.2]]]);
    expect(traced).toMatchObject({ rough: 0, untraced: new Set() });
  });

  it('spaces the letters out to the stored width when the design keeps no more than that', () => {
    const scene = read(line('ab', glyphRun(0, 24, 2)));
    // Twice 6 points of the font's own, and 12 to share: b starts at 12.
    expect(boxes(traceText(scene, [font()]))).toEqual([[[20, 50, 36.8, 57.2]]]);
  });

  const RED = '/53 << /0 << /0 2 /1 [ 1 0 1 1 0 ] >> >>';
  it('draws a line in two colours from its letters where the design keeps only its width', () => {
    const story = {
      ...line('ab', glyphRun(0, 24, 2)),
      looks: [
        [1, ''],
        [1, RED],
      ] as StorySource['looks'],
    };
    const scene = read(story);
    const traced = traceText(scene, [font()]);
    // Each letter stands where it does in a line of one colour.
    expect(boxes(traced)).toEqual([[[20, 50, 24.8, 56]], [[32, 50, 36.8, 57.2]]]);
    expect([...traced.runs.values()].map(([shape]) => shape!.fill)).toMatchObject([{ color: [0, 0, 0, 1] }, { color: [0, 1, 1, 0] }]);
    expect(traced.rough).toBe(0);
    expect(scene.unsupported).toEqual({});
    // A browser sets the line once and in one colour, so that counts.
    const bare = traceText(scene, [undefined]);
    expect(bare).toMatchObject({ rough: 1 });
  });

  it('takes no notice of the look of spaces that end a line', () => {
    const story = {
      ...line('ab  ', glyphRun(0, 42, 4, undefined, { letters: [1, 2, 9, 9] })),
      looks: [
        [2, ''],
        [2, `${RED} /8 250`],
      ] as StorySource['looks'],
    };
    const scene = read(story);
    expect(scene.unsupported).toEqual({});
    // The spaces are spaced out by 3 points each, which is not shared with the letters.
    expect(scene.layers[0]!.nodes[0]).toMatchObject({ runs: [{ text: 'ab  ', width: 36 }] });
  });

  it('believes letter numbers of the same edition only, unless they are the plain letters here too', () => {
    // Glyph 3 of the font is no character's own letter: a ligature.
    const story = line('abab', glyphRun(0, 30, 3, [0, 10, 20, 30]), [[1, 2, 2]]);
    const same = read(story, 'Version 1');
    expect(traceText(same, [font()]).runs.size).toBe(1);
    const other = read(story, 'Version 2');
    expect(traceText(other, [font()])).toMatchObject({ untraced: new Set([0]), rough: 0 });
    const plain = read(line('ab', glyphRun(0, 20, 2, [0, 10, 20])), 'Version 2');
    expect(traceText(plain, [font()]).runs.size).toBe(1);
    // A font that has fewer letters than that is another one, whatever it says.
    expect(traceText(read(line('ababab', glyphRun(0, 60, 6)), 'Version 1'), [font()]).runs.size).toBe(0);
  });

  it('draws joined scripts as Illustrator joined them, and counts them only where it cannot', () => {
    const run = glyphRun(0, 30, 3, [0, 10, 20, 30], { corner: [20, 45], down: [5, 5, 2] });
    const scene = read(line('আমি আ', run, [], { composed: true }), 'Version 1');
    expect(scene.unsupported).toEqual({});
    const traced = traceText(scene, [font()]);
    // The third letter is raised by 3 points.
    expect(boxes(traced)).toEqual([[[20, 50, 50.8, 61.4]]]);
    expect(traced.rough).toBe(0);
    expect(traceText(scene, [undefined])).toMatchObject({ rough: 1, untraced: new Set([0]) });
  });

  it('draws lines through letters as shapes of their own, half as high as a small letter', () => {
    const scene = read({ ...line('ab', glyphRun(0, 20, 2, [0, 10, 20])), looks: [[2, '/15 1']] });
    const x = font('Version 1', ['', 'a', 'b', 'x', 'H']);
    // An x is 0.7 high here, so the line's middle is 4.2 up.
    expect(boxes(traceText(scene, [x]))).toEqual([
      [
        [20, 50, 34.8, 57.2],
        [20, 53.9, 40, 54.5],
      ],
    ]);
  });
});

describe('letters with a pattern on their outline', () => {
  const tile = pattern('Dots', [0, 0, 5, 5], `0 1 0 0 k\n${square(1, 1, 3)}`);
  const style = `%AI9_BeginArtStyles\n/KnownStyle :\n(Anon 5) /Name ,\n/SimpleStyle :\n0 O\n${patternPaint('Dots', [2, 0, 0, 2, 7, 9])}\n/Paint ;\n /Def ;\n%AI9_EndArtStyles\n`;
  const plain = '/0 << /0 2 /1 [ 1 0 0 0 1 ] >>';
  /** Two letters with an outline of two points, filled as said. */
  const outlined = (fill: string) => {
    const story = {
      ...line('ab', glyphRun(0, 20, 2, [0, 10, 20])),
      looks: [[2, `${fill} /54 << ${plain} /5 (Anon 5) >> /57 true /63 2`]] as StorySource['looks'],
    };
    return parsePgf(pgf([{ name: 'Art', body: textObject(0) }], tile + textDocument([story], { styles: style })));
  };
  const tiled = { type: 'group', children: [{ type: 'tiles', matrix: [2, 0, 0, 2, 7, 9] }] };

  it('shows the tiles through the line around the shapes of the letters', () => {
    const scene = outlined('/56 false');
    const [text] = scene.layers[0]!.nodes as [GroupNode];
    expect(text.children).toMatchObject([
      { ...tiled, mask: { clipping: true, nodes: [{ runs: [{ text: 'ab', stroke: { width: 2, paint: { color: [0, 0, 0, 0] } } }] }] } },
    ]);
    const mask = (text.children[0]!.mask!.nodes[0] as TextNode).runs[0]!;
    expect(mask.fill).toBeUndefined();
    const traced = traceText(scene, [font()]);
    expect(boxes(traced)).toEqual([[[14.32, 44.32, 40.48, 62.88]]]);
    expect(traced.runs.get(mask)).toMatchObject([{ stroke: { width: 2, paint: { color: [0, 0, 0, 0] } } }]);
    expect(traced.rough).toBe(0);
    expect(scene.unsupported).toEqual({});
  });

  it('has tiles as far as the corners of the outline reach', () => {
    const [text] = outlined('/56 false').layers[0]!.nodes as [GroupNode];
    const [narrow] = read(line('ab', glyphRun(0, 20, 2, [0, 10, 20]))).layers[0]!.nodes as [TextNode];
    // An outline of 2 points whose corners may be 4 times as long as it is wide.
    const [reach, own] = [1.42 * 4, 2];
    const [group] = text.children as [GroupNode];
    expect(group.children[0]!.bounds[3]).toBeCloseTo(narrow.bounds[3] + own + reach);
    expect(text.bounds).toEqual(group.children[0]!.bounds);
  });

  it('keeps the fill of the letters under it, plain or a pattern too', () => {
    const [plainly] = outlined(`/53 << ${plain} >>`).layers[0]!.nodes as [GroupNode];
    expect(plainly.children).toMatchObject([{ type: 'text', runs: [{ fill: { color: [0, 0, 0, 1] } }] }, tiled]);
    expect((plainly.children[0] as TextNode).runs[0]!.stroke).toBeUndefined();
    const [both] = outlined(`/53 << ${plain} /5 (Anon 5) >>`).layers[0]!.nodes as [GroupNode];
    expect(both.children).toMatchObject([
      { ...tiled, mask: { nodes: [{ runs: [{ fill: { color: [0, 0, 0, 0] } }] }] } },
      { ...tiled, mask: { nodes: [{ runs: [{ stroke: { width: 2 } }] }] } },
    ]);
  });

  it('is counted where the shapes of the letters are not known', () => {
    expect(traceText(outlined('/56 false'), [undefined])).toMatchObject({ rough: 1, untraced: new Set([0]) });
  });
});

describe('a font file', () => {
  it('knows its letters by character, how far each moves the pen, and its edition', () => {
    const known = font()!;
    expect([known.glyph('a'), known.glyph('H'), known.glyph('z')]).toEqual([1, 4, 0]);
    expect(known.advance(1)).toBe(0.5);
    expect(known.version).toBe('Version 1');
    // Its capitals, 0.8 high, stand in the middle of a square.
    expect(known.standing).toBeCloseTo(0.9);
  });

  it('is found by its name among several in one file', () => {
    const both = [file('Version 1', undefined, 'Other'), file('Version 7')];
    const head = 12 + 4 * both.length;
    const out = new Uint8Array(head + both.reduce((n, one) => n + one.length, 0));
    const v = new DataView(out.buffer);
    out.set([...'ttcf'].map((c) => c.charCodeAt(0)));
    v.setUint32(8, both.length);
    let at = head;
    both.forEach((one, i) => {
      out.set(one, at);
      v.setUint32(12 + 4 * i, at);
      // Tables are found from the front of the whole file.
      for (let p = at + 12; p < at + 12 + 16 * v.getUint16(at + 4); p += 16) v.setUint32(p + 8, v.getUint32(p + 8) + at);
      at += one.length;
    });
    expect(FontFile.open(out, NAME)?.version).toBe('Version 7');
    expect(FontFile.open(out, 'Third')).toBeUndefined();
  });

  it('may hold its letters as a CFF table', () => {
    const cff = cffTable(['endchar', '0 hmoveto 400 500 -400 hlineto endchar']);
    const known = FontFile.open(openType(cff, [500, 600], namesOf(NAME, 'Version 1', ['', 'a'])), NAME)!;
    expect(known.count).toBe(2);
    expect(known.advance(1)).toBe(0.6);
    expect(known.outline(1)).toHaveLength(5);
  });

  it('is left to the browser when it is packed, damaged, coloured or not there in the weight that is asked for', () => {
    expect(FontFile.open(new Uint8Array(0), NAME)).toBeUndefined();
    expect(
      FontFile.open(
        Uint8Array.from('wOF2 and then some', (c) => c.charCodeAt(0)),
        NAME,
      ),
    ).toBeUndefined();
    expect(FontFile.open(file().slice(0, 60), NAME)).toBeUndefined();
    const plain = namesOf(NAME, 'Version 1', ['', 'a']);
    expect(FontFile.open(trueType(glyphs, false, [...plain, ['COLR', [0]]]), NAME)).toBeUndefined();
    expect(FontFile.open(trueType(glyphs, false, [...plain, ['fvar', [0]]]), 'Sample-Bold')).toBeUndefined();
  });
});
