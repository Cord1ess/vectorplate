import type { GroupNode, Node, PathNode, TextNode } from '../scene.js';
import { eps } from '../testing/fixtures.js';
import { charString, hex, trueType, trueTypeGlyph, type1Font, type42Font, type GlyphSource } from '../testing/fonts.js';
import { readPostScript } from './read.js';

const flat = (nodes: readonly Node[]): Node[] => nodes.flatMap((n) => (n.type === 'group' ? flat((n as GroupNode).children) : [n]));
const draw = (body: string) => {
  const scene = readPostScript(eps(body));
  return { scene, nodes: flat(scene.layers[0]!.nodes) };
};
const boxes = (nodes: readonly Node[]) => nodes.map((node) => node.bounds.map((v) => Math.round(v * 1000) / 1000));
/** A small square at the current point, to tell where the pen went. */
const mark = 'currentpoint 1 1 rectfill';
const use = (font: string, size = 10) => `/${font} findfont ${size} scalefont setfont`;

/** A is 0.4 wide and 0.7 high, 0.1 from where it starts; the pen moves 0.6 after it. B is a small corner, 0.3 wide. */
const letterA = '0 600 hsbw 100 0 rmoveto 400 hlineto 700 vlineto -400 hlineto closepath endchar';
const made = type1Font('Made', { A: letterA, B: '0 300 hsbw 0 0 rmoveto 100 hlineto 100 vlineto closepath endchar', space: '0 250 hsbw endchar' });
const box: GlyphSource = {
  advance: 600,
  contours: [
    [
      [0, 0],
      [500, 0],
      [500, 700],
      [0, 700],
    ],
  ],
};

describe('PostScript text in a font the file brings', () => {
  it('draws a letter of a Type 1 font where the pen is, and moves the pen by the letter’s width', () => {
    const { scene, nodes } = draw(`${made} ${use('Made')} 0 1 1 0 setcmykcolor 5 5 moveto (A) show ${mark}`);
    expect(boxes(nodes)).toEqual([
      [6, 5, 10, 12],
      [11, 5, 12, 6],
    ]);
    expect((nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0, 1, 1, 0] });
    expect([scene.unsupported, scene.counts.texts, scene.fonts]).toEqual([{}, 0, []]);
  });

  it('sets a whole string as one shape', () => {
    const { scene, nodes } = draw(`${made} ${use('Made')} 5 5 moveto (AB A) show`);
    expect(boxes(nodes)).toEqual([[5 + 1, 5, 5 + 6 + 3 + 2.5 + 5, 12]]);
    expect(scene.counts.paths).toBe(1);
  });

  it('draws a letter from TrueType data, in the font’s table or handed over on its own', () => {
    const glyphs = [{ advance: 250 }, box];
    const whole = type42Font('True', ['.notdef', 'A'], trueType(glyphs));
    const handed = type42Font(
      'True',
      ['.notdef', 'A'],
      trueType(glyphs, true),
      `/GlyphDirectory 2 dict dup begin 0 <> def 1 ${hex(trueTypeGlyph(box))} def end def`,
    );
    for (const font of [whole, handed]) {
      const { scene, nodes } = draw(`${font} ${use('True')} 5 5 moveto (A) show ${mark}`);
      expect(boxes(nodes)).toEqual([
        [5, 5, 10, 12],
        [11, 5, 12, 6],
      ]);
      expect(scene.unsupported).toEqual({});
    }
  });

  it.each<[string, [number, number]]>([
    ['(AA) show', [17, 5]],
    ['1 2 (AA) ashow', [19, 9]],
    ['3 0 65 (AB) widthshow', [17, 5]],
    ['3 1 65 1 0 (AB) awidthshow', [19, 6]],
    ['(AA) [4 5] xshow', [14, 5]],
    ['(AA) [4 5] yshow', [5, 14]],
    ['(AA) [1 2 3 4] xyshow', [9, 11]],
    // What is missing from the list is the letter's own width.
    ['(AA) [4] xshow', [15, 5]],
    ['{ pop pop 1 0 rmoveto } (AAA) kshow', [25, 5]],
    ['/A glyphshow', [11, 5]],
  ])('moves the pen as %s says', (show, [x, y]) => {
    const { scene, nodes } = draw(`${made} ${use('Made')} 5 5 moveto ${show} ${mark}`);
    expect(boxes(nodes).at(-1)).toEqual([x, y, x + 1, y + 1]);
    expect(scene.unsupported).toEqual({});
  });

  it('measures a string without drawing it, and tells a program each letter’s width', () => {
    const measured = draw(`${made} ${use('Made')} 0 0 (AB) stringwidth 1 add rectfill`);
    expect(boxes(measured.nodes)).toEqual([[0, 0, 9, 1]]);
    const told = draw(
      `${made} ${use('Made')} /codes 0 def /wide 0 def { pop wide add /wide exch def codes add /codes exch def } (AB) cshow 0 0 wide codes rectfill`,
    );
    expect(boxes(told.nodes)).toEqual([[0, 0, 9, 65 + 66]]);
  });

  it('gives the outline of letters to draw along and to cut with', () => {
    const along = draw(`${made} ${use('Made')} 5 5 moveto (A) false charpath 2 setlinewidth stroke`);
    expect(along.nodes).toMatchObject([{ type: 'path', stroke: { width: 2 } }]);
    const cut = draw(`${made} ${use('Made')} 5 5 moveto (A) true charpath clip newpath 0 0 100 100 rectfill`);
    // Where the pen started and where it stopped are no part of the outline.
    expect((cut.scene.layers[0]!.nodes[0] as GroupNode).clip?.bounds).toEqual([6, 5, 10, 12]);
    expect([along.scene.unsupported, cut.scene.unsupported]).toEqual([{}, {}]);
  });

  it('turns and sizes letters by the font’s own matrix and the page’s', () => {
    const { nodes } = draw(`${made} 50 50 translate 90 rotate /Made findfont [20 0 0 10 0 0] makefont setfont 0 0 moveto (A) show`);
    expect(boxes(nodes)).toEqual([[43, 52, 50, 60]]);
  });

  it('counts a letter the font has no shape for, and draws the font’s own stand-in when it has one', () => {
    expect(draw(`${made} ${use('Made')} 5 5 moveto (AC) show`).scene.unsupported).toEqual({ text: 1 });
    const withStandIn = type1Font('Made', { A: letterA, '.notdef': '0 500 hsbw 0 0 rmoveto 500 hlineto 500 vlineto closepath endchar' });
    const { scene, nodes } = draw(`${withStandIn} ${use('Made')} 5 5 moveto (C) show`);
    expect([boxes(nodes), scene.unsupported]).toEqual([[[5, 5, 10, 10]], {}]);
  });

  it('counts text in a font whose data is broken instead of failing', () => {
    const broken = type42Font('True', ['.notdef', 'A'], Uint8Array.of(1, 2, 3, 4, 5, 6));
    const { scene, nodes } = draw(`${broken} ${use('True')} 5 5 moveto (A) show 0 0 1 1 rectfill`);
    expect([nodes.length, scene.unsupported, scene.incomplete]).toEqual([1, { text: 1 }, undefined]);
  });

  it('lets a font draw its letters with ordinary operators, also by showing another font’s', () => {
    const drawn = `/Drawn 8 dict dup begin /FontType 3 def /FontMatrix [0.1 0 0 0.1 0 0] def /FontBBox [0 0 10 10] def
      /Encoding 256 array def 0 1 255 { Encoding exch /.notdef put } for Encoding 65 /bar put
      /BuildGlyph { exch pop /bar eq { 8 0 setcharwidth 0 0 6 2 rectfill } { 3 0 setcharwidth } ifelse } def end definefont pop`;
    const plain = draw(`${drawn} ${use('Drawn')} 5 5 moveto (AA) show ${mark}`);
    expect(boxes(plain.nodes)).toEqual([
      [5, 5, 11, 7],
      [13, 5, 19, 7],
      [21, 5, 22, 6],
    ]);
    // Measuring runs the same drawing without paint.
    expect(boxes(draw(`${drawn} ${use('Drawn')} 0 0 (AB) stringwidth 1 add rectfill`).nodes)).toEqual([[0, 0, 11, 1]]);
    const wrapped = `/Bold 8 dict dup begin /FontType 3 def /FontMatrix [1 0 0 1 0 0] def /FontBBox [0 0 1 1] def /Encoding StandardEncoding def
      /BuildChar { exch pop /Made findfont setfont 0 0 moveto (A) dup 0 4 -1 roll put dup stringwidth setcharwidth show } def end definefont pop`;
    const nested = draw(`${made} ${wrapped} ${use('Bold')} 5 5 moveto (AA) show ${mark}`);
    expect(boxes(nested.nodes)).toEqual([
      [6, 5, 10, 12],
      [12, 5, 16, 12],
      [17, 5, 18, 6],
    ]);
  });
});

describe('PostScript text in a font that numbers its letters', () => {
  const numbered = (extra = '') => `/Many 12 dict dup begin /CIDFontName /Many def /CIDFontType 2 def /FontType 42 def /FontMatrix [1 0 0 1 0 0] def
    /FontBBox [0 0 1 1] def /CIDSystemInfo 3 dict dup begin /Registry (Adobe) def /Ordering (Identity) def /Supplement 0 def end def
    /GDBytes 2 def /CIDMap <0000 0001 0001> def /CharStrings 1 dict dup begin /.notdef 0 def end def /Encoding [] def
    /sfnts [${hex(Uint8Array.from([...trueType([{ advance: 250 }, box]), 0]))}] def ${extra} end /CIDFont defineresource pop`;
  const across = `/Many-H /Identity-H [/Many] composefont pop`;
  const down = `/Many-V /Identity-V [/Many] composefont pop`;

  it('reads two bytes a letter and finds each through the font’s list', () => {
    const { scene, nodes } = draw(`${numbered()} ${across} ${use('Many-H')} 5 5 moveto <0001 0002> show ${mark}`);
    expect(boxes(nodes)).toEqual([
      [5, 5, 16, 12],
      [17, 5, 18, 6],
    ]);
    expect(scene.unsupported).toEqual({});
  });

  it('hangs the letters of a line that runs downwards from the middle of their width', () => {
    const { nodes } = draw(`${numbered()} ${down} ${use('Many-V')} 50 50 moveto <0001> show ${mark}`);
    expect(boxes(nodes)).toEqual([
      [47, 41.2, 52, 48.2],
      [50, 40, 51, 41],
    ]);
  });

  it('hangs them where the font says, as a list or worked out by its own procedure', () => {
    const listed = draw(`${numbered('/Metrics2 2 dict dup begin 1 [0 -1.5 0.25 0.5] def end def')} ${down} ${use('Many-V')} 50 50 moveto <0001> show ${mark}`);
    expect(boxes(listed.nodes)).toEqual([
      [47.5, 45, 52.5, 52],
      [50, 35, 51, 36],
    ]);
    // The procedure is handed the widths and the letter's box, and here hangs the letter by the right end of its box.
    const worked = draw(`${numbered('/CDevProc { pop pop pop pop pop 0 -2 3 index 0 } def')} ${down} ${use('Many-V')} 50 50 moveto <0001> show ${mark}`);
    expect(boxes(worked.nodes)).toEqual([
      [45, 50, 50, 57],
      [50, 30, 51, 31],
    ]);
  });

  it('reads a character map a program builds, with codes of one and of two bytes', () => {
    const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Mixed def /WMode 0 def
      2 begincodespacerange <00> <7f> <8000> <ffff> endcodespacerange 1 begincidrange <8140> <817f> 1 endcidrange 1 begincidchar <41> 2 endcidchar
      endcmap CMapName currentdict /CMap defineresource pop end end`;
    const { nodes } = draw(`${numbered()} ${map} /Many-M /Mixed [/Many] composefont pop ${use('Many-M')} 5 5 moveto <41 8140 42> show ${mark}`);
    // Two letters, then a code the map has no number for: the font's empty first letter.
    expect(boxes(nodes)).toEqual([
      [5, 5, 16, 12],
      [19.5, 5, 20.5, 6],
    ]);
  });

  it('draws letters kept the Type 1 way, with the pieces they share in the data that follows the font', () => {
    const piece = charString('100 0 rmoveto 400 hlineto 700 vlineto -400 hlineto closepath return');
    const data = Uint8Array.from([2, 2 + piece.length, ...piece]);
    const keyed = `/CIDInit /ProcSet findresource begin 12 dict begin /CIDFontName /Keyed def /CIDFontType 0 def /FontBBox [0 0 1000 1000] def
      /CIDSystemInfo 3 dict dup begin /Registry (Adobe) def /Ordering (Identity) def /Supplement 0 def end def /FDBytes 1 def /GDBytes 1 def
      /FDArray [ 4 dict dup begin /FontType 1 def /FontMatrix [0.001 0 0 0.001 0 0] def
        /Private 4 dict dup begin /SubrMapOffset 0 def /SDBytes 1 def /SubrCount 1 def end def end ] def
      /GlyphDirectory 2 dict dup begin 1 <00 ${hex(charString('0 600 hsbw 0 callsubr endchar')).slice(1)} def end def
      (Hex) ${data.length} StartData ${hex(data).slice(1, -1)}`;
    const { scene, nodes } = draw(`${keyed} /Keyed-H /Identity-H [/Keyed] composefont pop ${use('Keyed-H')} 5 5 moveto <0001> show ${mark}`);
    expect(boxes(nodes)).toEqual([
      [6, 5, 10, 12],
      [11, 5, 12, 6],
    ]);
    expect(scene.unsupported).toEqual({});
  });

  it('counts text in a font put together in a way it does not know', () => {
    const { scene } =
      draw(`/Odd 6 dict dup begin /FontType 0 def /FMapType 2 def /FontMatrix [1 0 0 1 0 0] def /Encoding [0] def /FDepVector [] def end definefont pop
      ${use('Odd')} 5 5 moveto (AA) show 0 0 1 1 rectfill`);
    expect(scene.unsupported).toEqual({ text: 1 });
  });
});

describe('PostScript text in a font the file does not bring', () => {
  const text = (body: string) => {
    const { scene, nodes } = draw(body);
    return { scene, nodes, runs: nodes.filter((node): node is TextNode => node.type === 'text').flatMap((node) => node.runs) };
  };

  it('leaves the text to a font of the device, each letter where a printer’s Helvetica would put it', () => {
    const { scene, nodes, runs } = text(`0 1 1 0 setcmykcolor ${use('Helvetica', 12)} 10 20 moveto (Hi) show ${mark}`);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      text: 'Hi',
      font: 0,
      size: 12,
      matrix: [1, 0, 0, 1, 10, 20],
      fill: { kind: 'solid', color: [0, 1, 1, 0] },
      fillOverprint: false,
    });
    expect(runs[0]!.starts).toEqual([0, expect.closeTo(8.664)]);
    expect(runs[0]!.width).toBeCloseTo(11.328);
    expect(boxes(nodes).at(-1)).toEqual([21.328, 20, 22.328, 21]);
    expect([scene.fonts, scene.counts.texts, scene.unsupported]).toEqual([[{ name: 'Helvetica' }], 1, {}]);
  });

  it('knows the widths of the fonts made to match the base fonts, whatever marks a copy’s name carries', () => {
    const { scene, runs } = text(
      `/Arial-BoldMT findfont dup length dict copy dup /FontName /ABCDEF+Arial-BoldMT*1 put /Copy exch definefont pop ${use('Copy')} 0 0 moveto (Hi) show`,
    );
    expect(scene.fonts).toEqual([{ name: 'Arial-BoldMT' }]);
    expect(runs[0]!.starts).toEqual([0, expect.closeTo(7.22)]);
  });

  it('reads Symbol and ZapfDingbats by their own codes', () => {
    const { scene, runs } = text(`${use('Symbol')} 0 0 moveto (ab) show ${use('ZapfDingbats')} 0 20 moveto (!) show`);
    expect(runs.map((run) => run.text)).toEqual(['αβ', '✁']);
    expect(runs[0]!.starts).toEqual([0, expect.closeTo(6.31)]);
    expect(scene.fonts).toEqual([{ name: 'Symbol' }, { name: 'ZapfDingbats' }]);
  });

  it('lets the device set text in a font whose widths it alone knows, unless the file places each letter', () => {
    const free = text(`${use('Sample-Bold')} 5 5 moveto (Hi) show`).runs[0]!;
    expect([free.text, free.starts, free.width]).toEqual(['Hi', undefined, undefined]);
    const placed = text(`${use('Sample-Bold')} 5 5 moveto (Hi) [7 8] xshow`).runs[0]!;
    expect([placed.starts, placed.width]).toEqual([[0, 7], 15]);
  });

  it('keeps text upright on a page drawn from the top down, as Illustrator writes its pages', () => {
    const { runs } = text(`1 -1 scale 0 -100 translate /Helvetica findfont [10 0 0 -10 0 0] makefont setfont 10 30 moveto (A) show`);
    expect(runs[0]).toMatchObject({ size: 10, matrix: [1, 0, 0, 1, 10, 70] });
  });

  it('starts a new run when a letter leaves the baseline', () => {
    const { runs } = text(`${use('Helvetica')} 5 50 moveto (Hi) [-12 0] yshow`);
    expect(runs.map((run) => [run.text, run.matrix[4], run.matrix[5]])).toEqual([
      ['H', 5, 50],
      ['i', 5, 38],
    ]);
  });

  it('paints the text of a file of light in its own colour', () => {
    const { scene, runs } = text(`0 0 1 setrgbcolor ${use('Helvetica')} 5 5 moveto (A) show`);
    expect([scene.colorMode, runs[0]!.fill]).toEqual(['rgb', { kind: 'solid', color: [0, 0, 1, 0] }]);
  });

  it('draws along the outline of such text, in the space of its own that the text is set in', () => {
    const { scene, runs } = text(`${use('Helvetica')} 5 5 moveto 2 2 scale (Hi) false charpath 1 0 0 0 setcmykcolor 3 setlinewidth [4 2] 0 setdash stroke`);
    expect(runs).toMatchObject([{ text: 'Hi', size: 10, stroke: { width: 3, dash: [4, 2], paint: { color: [1, 0, 0, 0] } } }]);
    expect(runs[0]!.fill).toBeUndefined();
    expect(scene.unsupported).toEqual({});
    // The path is used up, text and all.
    expect(text(`${use('Helvetica')} 5 5 moveto (Hi) false charpath fill stroke fill`).runs).toHaveLength(1);
  });

  it('cuts to such text, and paints it with a pattern: the letters are the mask', () => {
    const cut = text(`${use('Helvetica')} 5 5 moveto (Hi) true charpath clip newpath 1 0 0 0 setcmykcolor 0 0 100 100 rectfill`);
    const group = cut.scene.layers[0]!.nodes[0] as GroupNode;
    expect(group.mask).toMatchObject({ clipping: true, inverted: false, nodes: [{ type: 'text', runs: [{ text: 'Hi', fill: { color: [0, 0, 0, 0] } }] }] });
    expect(group.children).toMatchObject([{ type: 'path', fill: { color: [1, 0, 0, 0] } }]);
    const blend = '<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 9 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 >> >>';
    const filled = text(`${use('Helvetica')} << /PatternType 2 /Shading ${blend} >> matrix makepattern setpattern 5 5 moveto (Hi) show`);
    expect((filled.scene.layers[0]!.nodes[0] as GroupNode).mask?.nodes).toMatchObject([{ type: 'text' }]);
    expect([cut.scene.unsupported, filled.scene.unsupported]).toEqual([{}, {}]);
  });

  it('counts what only letter shapes can do: an exact size or outline, and a code that stands for no letter', () => {
    const measured = text(`${use('Helvetica')} 5 5 moveto (Hi) false charpath pathbbox newpath 3 -1 roll sub 3 1 roll exch sub exch 0 0 4 2 roll rectfill`);
    // The width is known; the height is taken to be that of the capitals.
    expect(boxes(measured.nodes)).toEqual([[0, 0, 9.44, 7.18]]);
    expect(measured.scene.unsupported).toEqual({ text: 1 });
    const outlined = text(`${use('Helvetica')} 5 5 moveto (Hi) false charpath strokepath fill`);
    expect([outlined.nodes, outlined.scene.unsupported]).toEqual([[], { text: 1 }]);
    const empty = text(`${use('Helvetica')} 5 5 moveto (A\\001) show`);
    expect([empty.runs.map((run) => run.text), empty.scene.unsupported]).toEqual([['A'], { text: 1 }]);
  });

  it('has the two encodings a program can ask for by name', () => {
    const { nodes } = draw(`/ISOLatin1Encoding findencoding 233 get /eacute eq StandardEncoding 39 get /quoteright eq and { 0 0 1 1 rectfill } if`);
    expect(nodes).toHaveLength(1);
  });
});
