import { memorySource } from './bytes.js';
import { broughtFonts, readScene } from './design.js';
import { readDesign } from './native.js';
import { gatherFonts, lackingFonts, ownFonts, printedFonts, spell } from './ownfonts.js';
import { readLetters } from './ps/read.js';
import type { PathNode, Scene } from './scene.js';
import { traceText } from './letters.js';
import { aiFile, bytes, epsWithDocument, glyphRun, pgf, segment, textDocument, textObject, type BroughtFont, type StorySource } from './testing/fixtures.js';
import { cffTable, charString, hex, namesOf, trueType, trueTypeGlyph, type42Font, type1Font, type FontPoint, type GlyphSource } from './testing/fonts.js';

const NAME = 'Sample-Regular';
/** A box from the baseline up, in thousandths of the size. */
const box = (width: number, height: number): FontPoint[] => [
  [0, 0],
  [width, 0],
  [width, height],
  [0, height],
];
const boxProgram = (width: number, height: number) => `0 hmoveto ${width} hlineto ${height} vlineto -${width} hlineto endchar`;
const shape = (width: number, height: number) => ({ advance: 500, contours: [box(width, height)] });

const EMPTY = { advance: 500 };
/** A cut-down font: it does not say which character a letter draws. */
const copy = (...glyphs: GlyphSource[]) => trueType(glyphs, false, namesOf('', '', ['', '', '']).slice(1));

/** A design of one line in 12 points, whose letters are 1, 2, … in the order of the text. */
const line = (text: string, glyphs = text.length, exceptions: [number, number, number][] = []): StorySource => ({
  text,
  segments: [
    segment(
      20,
      50,
      0,
      text.length,
      [
        glyphRun(
          0,
          glyphs * 10,
          glyphs,
          Array.from({ length: glyphs + 1 }, (_, i) => i * 10),
        ),
      ],
      exceptions,
    ),
  ],
});
const documentOf = (...stories: StorySource[]) =>
  pgf([{ name: 'Art', body: stories.map((_, i) => textObject(i)).join('\n') }], textDocument(stories, { fonts: [NAME] }));

async function open(file: Uint8Array) {
  const design = await readDesign(memorySource(file));
  const { scene, fromNative } = await readScene(design);
  expect(fromNative).toBe(true);
  return { scene, own: await broughtFonts(design, scene) };
}
const withFonts = (story: StorySource, ...fonts: BroughtFont[]) => open(aiFile(documentOf(story), 'zstd', 2, 0, fonts));
const drawn = ({ scene, own }: Awaited<ReturnType<typeof open>>) =>
  [...traceText(scene, [], own).runs.values()].map((shapes) => shapes.map(({ bounds }: PathNode) => bounds.map((v) => Math.round(v * 100) / 100)));
/** A box of 0.4 by 0.5 at 20, and one of 0.4 by 0.6 at 30. */
const AB = [[[20, 50, 34.8, 57.2]]];

describe('the fonts an .ai brings along', () => {
  const plain = copy(EMPTY, shape(400, 500), shape(400, 600));

  it('draws text with them when nobody hands over the font', async () => {
    const font = { name: NAME, data: plain, kind: 'Type0', widths: '[1 [500 500]]' } as const;
    expect(drawn(await withFonts(line('ab'), font))).toEqual(AB);
    expect(drawn(await withFonts(line('ab'), { ...font, inGroup: true }))).toEqual(AB);
    expect(drawn(await withFonts(line('ab'), { name: NAME, data: plain, kind: 'TrueType' }))).toEqual(AB);
  });

  it('puts two cut-down copies of one font together', async () => {
    const [first, second] = [copy(EMPTY, shape(400, 500), EMPTY), copy(EMPTY, EMPTY, shape(400, 600))];
    const copies = [first, second].map((data) => ({ name: NAME, data, kind: 'TrueType' }) as const);
    expect(drawn(await withFonts(line('ab'), ...copies))).toEqual(AB);
  });

  it('leaves text alone when a letter of it is in no copy, or the copy belongs to another font', async () => {
    const lacking = { name: NAME, data: copy(EMPTY, shape(400, 500), EMPTY), kind: 'TrueType' } as const;
    expect(drawn(await withFonts(line('ab'), lacking))).toEqual([]);
    expect(drawn(await withFonts(line('ab'), { name: 'Other', data: plain, kind: 'TrueType' }))).toEqual([]);
    expect(drawn(await withFonts(line('ab')))).toEqual([]);
  });

  it('finds the letters of a CFF copy by the numbers it kept', async () => {
    const programs = ['endchar', boxProgram(400, 600), boxProgram(400, 500)];
    const data = Uint8Array.from(cffTable(programs, { parts: [0, 0, 0], called: [2, 1] }));
    expect(drawn(await withFonts(line('ab'), { name: NAME, data, kind: 'Type0' }))).toEqual(AB);
  });

  it('finds those of a copy with new numbers by their names', async () => {
    const programs = ['endchar', boxProgram(400, 600), boxProgram(400, 500)];
    const data = Uint8Array.from(cffTable(programs, { called: ['b', 'a'] }));
    expect(drawn(await withFonts(line('ab'), { name: NAME, data, kind: 'Type1' }))).toEqual(AB);
  });

  it('tells the letters of a line by its text when the design does not say them, also with more spaces at its end', async () => {
    const programs = ['endchar', 'endchar', boxProgram(400, 500), boxProgram(400, 600), boxProgram(900, 700)];
    const data = Uint8Array.from(cffTable(programs, { called: ['space', 'a', 'b', 'f_i'] }));
    // The first line says what its letters draw: a, b and a space. The second has a joined "fi" and three spaces where its text has one.
    const letters = [1, 9, 3, 3, 3];
    const run = glyphRun(0, 50, 5, [0, 10, 20, 30, 40, 50], { corner: [20, 15], down: [5], letters });
    const joined: StorySource = { text: 'afi ', segments: [segment(20, 20, 0, 4, [run], [], { composed: true })] };
    const design = await open(aiFile(documentOf(line('ab '), joined), 'zstd', 2, 0, [{ name: NAME, data, kind: 'Type1' }]));
    expect(drawn(design)).toEqual([...AB, [[20, 80, 40.8, 88.4]]]);
  });

  it('knows the space that ends a line from another weight of the font, since its own copy leaves it out', async () => {
    const names = [NAME, 'Sample-Bold'];
    // The first line tells that letter 3 is a space. The second does not say what its letters draw.
    const run = glyphRun(0, 20, 2, [0, 10, 20], { corner: [20, 15], down: [5], letters: [1, 3] });
    const joined: StorySource = { text: 'a', looks: [[1, '/0 1']], segments: [segment(20, 20, 0, 1, [run], [], { composed: true })] };
    const native = pgf([{ name: 'Art', body: `${textObject(0)}\n${textObject(1)}` }], textDocument([line('ab '), joined], { fonts: names }));
    const fonts = names.map((name) => ({ name, data: plain, kind: 'Type0', widths: name === NAME ? '[1 [500 500 500]]' : '[1 [500]]' }) as const);
    const { scene, own } = await open(aiFile(native, 'zstd', 2, 0, fonts));
    expect(traceText(scene, [], own)).toMatchObject({ rough: 0, untraced: new Set() });
  });

  it('reads the fonts of the pages ahead, and none of them twice', async () => {
    const fonts = [NAME, 'Other'].map((name) => ({ name, data: plain, kind: 'TrueType' }) as const);
    const { copy: shell, data } = await readDesign(memorySource(aiFile(documentOf(line('ab')), 'zstd', 2, 0, fonts)));
    const read = vi.spyOn(shell!, 'stream');
    const gathered = gatherFonts(shell!);
    await vi.waitFor(() => expect(gathered.size).toBe(2));
    await Promise.all(gathered.values());
    expect(read).toHaveBeenCalledTimes(2);
    const { scene } = await readScene({ kind: 'ai', data });
    expect(drawn({ scene, own: await ownFonts(scene, shell!, gathered) })).toEqual(AB);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks again for a font that could not be read ahead', async () => {
    const { copy: shell, data } = await readDesign(memorySource(aiFile(documentOf(line('ab')), 'zstd', 2, 0, [{ name: NAME, data: plain, kind: 'TrueType' }])));
    const read = vi.spyOn(shell!, 'stream').mockRejectedValueOnce(new Error('Not now'));
    const gathered = gatherFonts(shell!);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await vi.waitFor(() => expect(gathered.size).toBe(0));
    const { scene } = await readScene({ kind: 'ai', data });
    expect(drawn({ scene, own: await ownFonts(scene, shell!, gathered) })).toEqual(AB);
  });

  it('tells which fonts a file from the page is of use for', async () => {
    const whole = await withFonts(line('ab'), { name: NAME, data: plain, kind: 'TrueType' });
    expect(lackingFonts(whole.scene, whole.own)).toEqual(new Set());
    const cut = await withFonts(line('ab'), { name: NAME, data: copy(EMPTY, shape(400, 500), EMPTY), kind: 'TrueType' });
    expect(lackingFonts(cut.scene, cut.own)).toEqual(new Set([0]));
    expect(lackingFonts(cut.scene, [])).toEqual(new Set([0]));
  });

  it('keeps the design open when a font is damaged', async () => {
    for (const data of [plain.subarray(0, 40), Uint8Array.from([1, 0, 4, 2, 255, 255, 255]), new Uint8Array(0), new Uint8Array(300).fill(255)]) {
      const { scene, own } = await withFonts(line('ab'), { name: NAME, data, kind: 'Type0' });
      expect(scene.counts.texts).toBe(1);
      expect(traceText(scene, [], own).untraced).toEqual(new Set([0]));
    }
  });
});

describe('the letters the printable part of an EPS paints', () => {
  const openEps = (printable: string, story = line('ab')) => open(epsWithDocument(documentOf(story), '%AI24_DataStream', printable));
  const show = (name: string) => `/${name} findfont 12 scalefont setfont 0 0 moveto (ab) show`;

  it('draws the text of Illustrator’s data with them, by number or by name', async () => {
    const font = copy(EMPTY, shape(400, 500), shape(400, 600));
    const marked = `ABCDEF+${NAME}*1`;
    expect(drawn(await openEps(`%%BeginFont: ${NAME}\n${type42Font(marked, ['.notdef', 'a', 'b'], font)}\n${show(marked)}`))).toEqual(AB);
    const box1 = (width: number, height: number) => `0 500 hsbw 0 hmoveto ${width} hlineto ${height} vlineto -${width} hlineto closepath endchar`;
    const letters = { '.notdef': '0 500 hsbw endchar', b: box1(400, 600), a: box1(400, 500) };
    expect(drawn(await openEps(`%%BeginFont: ${NAME}\n${type1Font(marked, letters)}\n${show(marked)}`))).toEqual(AB);
  });

  describe('read from the fonts alone, where they lie apart', () => {
    const block = (what: string, body: string) => `%ADOBeginSubsetFont: ${NAME} ${what}\n${body}\n%ADOEndSubsetFont\n`;
    /** The program itself fails at once, so nothing that is found was painted. */
    const alone = (...blocks: string[]) => `1 0 div\n${blocks.join('10 20 moveto\n')}`;
    const bare = trueType([EMPTY, shape(400, 500), shape(400, 600)], true);
    const [a, b] = [shape(400, 500), shape(400, 600)].map((source) => hex(trueTypeGlyph(source)));
    const FULL = `ABCDEF+${NAME}`;
    const start = `ct_T42Dict begin 0 0 1 1 256 array /${NAME} Type42DictBegin [${hex(bare)} [99] AllocGlyphStorage] def 124 60 PrepFor2015 Type42DictEnd
0 0 1 ${a} ${NAME} AddT42Char ${NAME} /CharStrings get begin /a 1 def end ${NAME} /Encoding get dup 97 /a put pop end`;
    const named = `/${FULL} /${NAME} findfont ct_VMDictPut\n`;

    it('reads letters handed over one by one, and those added later', async () => {
      const more = `ct_T42Dict begin systemdict /gcheck known {currentglobal ${FULL} gcheck setglobal} if
0 0 2 ${b} ${FULL} AddT42Char ${FULL} /CharStrings get begin /b 2 def end systemdict /gcheck known {setglobal} if end`;
      expect(drawn(await openEps(alone(block('Initial', start) + named, block('AddGlyphs', more))))).toEqual(AB);
    });

    it('reads letters drawn the Type 1 way', async () => {
      const program = (height: number) => hex(charString(`0 500 hsbw 0 hmoveto 400 hlineto ${height} vlineto -400 hlineto closepath endchar`));
      const first = `12 dict dup begin /FontType 1 def /FontName /${NAME} def /Encoding 256 array def end systemdict begin
dup /Private 9 dict dup begin /|- {def} def /| {put} def /Subrs 1 array dup 0 ${hex(charString('return'))} | def put
dup /CharStrings 9 dict dup begin /a ${program(500)} |- end put end dup /FontName get exch definefont pop end`;
      const more = `systemdict begin ${FULL} dup /Private get dup rcheck {begin true}{pop false} ifelse exch /CharStrings get begin
/b ${program(600)} |- end {end} if end`;
      expect(drawn(await openEps(alone(block('Initial', first) + named, block('AddGlyphs', more))))).toEqual(AB);
    });

    it('reads a font with numbered letters, whose name says how its lines run', async () => {
      const name = `${FULL}-GBK-EUC-H`;
      const font = `Adobe_CoolType_Utility begin ct_MakeOCF begin 18 dict begin /CIDFontName /${name} def /CIDFontType 2 def /CIDMap [<000000010002>] def
/sfnts [${hex(bare)}] def /GlyphDirectory 16 dict def CIDFontName currentdict end /CIDFont defineresource pop
ct_GlyphDirProcs begin /${name} 10 GetGlyphDirectory 1 ${a} | 2 ${b} | ! end
/${name}-Identity-H /Identity-H 0 [/${name}] ct_ComposeFont pop end end`;
      expect(drawn(await openEps(alone(block('Initial', font))))).toEqual(AB);
    });

    it('runs the program where a font is written in another way', async () => {
      const font = copy(EMPTY, shape(400, 500), shape(400, 600));
      const program = `/AddOther{pop}def ${block('Initial', `${type42Font(NAME, ['.notdef', 'a', 'b'], font)} 1 AddOther`)}${show(NAME)}`;
      expect(drawn(await openEps(program))).toEqual(AB);
    });

    it('keeps the design open when such a font is damaged', async () => {
      for (const text of [start.slice(0, 200), start.replace(hex(bare), '<00>'), start.replace(a!, '<0001>'), '( {{ <'])
        expect(drawn(await openEps(alone(block('Initial', text))))).toEqual([]);
    });
  });

  it('knows how high the letters of a font are, and which of them the text does not use', () => {
    const measures = new Array<number>(96).fill(0);
    [measures[1], measures[86], measures[87], measures[88], measures[89]] = [2, 1, 244, 2, 188];
    const font = trueType([EMPTY, shape(400, 500), shape(400, 600)], false, [['OS/2', measures]]);
    const [own] = printedFonts(
      { fonts: [{ name: NAME }], layers: [] } as unknown as Scene,
      readLetters(bytes(`%%BeginFont: ${NAME}\n${type42Font(NAME, ['.notdef', 'a', 'b'], font)} ${show(NAME)}`)),
    );
    expect([own!.small, own!.standing]).toEqual([0.5, 0.85]);
    expect(['a', 'b', 'A'].map((char) => own!.glyph(char))).toEqual([1, 2, 0]);
  });

  it('opens an EPS whose program fails', async () => {
    const { scene, own } = await openEps('1 0 div');
    expect(scene.counts.texts).toBe(1);
    expect(drawn({ scene, own })).toEqual([]);
  });
});

describe('spell', () => {
  const forms = new Map(['a', 'b', 'f', 'i', 'ff', 'fi', 'ffi'].map((chars) => [chars, []]));
  const told = (ids: number[], text: string, known: [number, string][] = []) => {
    const found = spell(ids, text, new Map(known), forms);
    return found && [...found];
  };

  it('tells which letter is a ligature when the text can be read in one way only', () => {
    expect(told([1, 9, 2], 'afib')).toEqual([
      [1, 'a'],
      [9, 'fi'],
      [2, 'b'],
    ]);
    expect(told([1, 9], 'affi', [[1, 'a']])).toEqual([[9, 'ffi']]);
  });

  it('does not guess', () => {
    // Either letter may be the longer one.
    expect(told([8, 9], 'ffi')).toBeUndefined();
    expect(told([1, 1], 'ab')).toBeUndefined();
    expect(told([1], 'ab')).toBeUndefined();
  });

  it('gives up on a line that would take too long', () => {
    const ids = Array.from({ length: 300 }, (_, i) => i + 1);
    const started = performance.now();
    expect(told(ids, 'fi'.repeat(200))).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
