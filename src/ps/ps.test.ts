import { deflateSync } from 'node:zlib';
import type { GroupNode, ImageNode, MeshNode, Node, PathNode } from '../scene.js';
import { bytes, eps, sample } from '../testing/fixtures.js';
import { asciiHex, decodeWith, lzw, runLength } from './decode.js';
import { ascii85, unpredict } from './filters.js';
import { inflateSync } from './inflate.js';
import { Interpreter } from './interpreter.js';
import { addLanguage } from './language.js';
import { limitsFor } from './limits.js';
import { Arr, Name, Str, type PsValue } from './objects.js';
import { readBox, readPostScript } from './read.js';

const plain = (v: PsValue): unknown => (v instanceof Str ? v.toString() : v instanceof Name ? `/${v.text}` : v instanceof Arr ? v.items.map(plain) : v);
/** What a program leaves on the stack. */
function run(program: string, limits = limitsFor(0)): unknown[] {
  const ps = new Interpreter(limits);
  addLanguage(ps);
  ps.run(bytes(program));
  return ps.stack.map(plain);
}

describe('an EPS with data of Illustrator behind its program', () => {
  const art = '0 0 10 10 rectfill\n';
  const count = (tail: string) => readPostScript(eps(`${art}%AI9_PrivateDataBegin\n${tail}`)).counts.paths;

  it('does not run what is kept there', () => expect(count(`${art}%AI9_PrivateDataEnd\n`)).toBe(1));
  it('goes on behind it in a file that was placed in another one', () => expect(count(`%AI9_PrivateDataEnd\n${art}`)).toBe(2));
});

describe('PostScript language', () => {
  it.each<[string, unknown[]]>([
    ['1 2 add 3 mul', [9]],
    ['16#FF 2#101 -1.5e1', [255, 5, -15]],
    ['(a\\(b\\051\\n) length', [5]],
    ['<48 49> <~87cURDZ~>', ['HI', 'Hello']],
    ['1 2 3 3 1 roll', [3, 1, 2]],
    ['7 2 idiv 7 2 mod -7 abs', [3, 1, 7]],
    ['/x 5 def x x mul', [25]],
    ['0 1 1 4 { add } for', [10]],
    ['[1 2 3] { 2 mul } forall', [2, 4, 6]],
    ['1 { dup 100 gt { exit } if 2 mul } loop', [128]],
    ['<< /a 1 /b 2 >> /b get', [2]],
    ['true { 1 } { 2 } ifelse', [1]],
    ['[ 1 2 add ] aload pop', [3]],
    ['(12.5) cvr 10 string cvs', ['12.5']],
    ['(\\200) cvn 4 string cvs 0 get', [128]],
    ['true setshared currentshared', [true]],
  ])('%s', (program, stack) => {
    expect(run(program)).toEqual(stack);
  });

  it('gives a failed operator its operands back', () => {
    expect(run('[1 2] 9 { get } stopped')).toEqual([[1, 2], 9, true]);
  });
  it('gives nothing back when a name is not known', () => {
    expect(run('{ 1 2 add nosuchname } stopped')).toEqual([3, true]);
  });
  it('shares storage between an array and a stretch of it', () => {
    expect(run('/a 4 array def 7 8 a 1 2 getinterval astore pop a')).toEqual([[null, 7, 8, null]]);
  });
  it('looks up bound operators once', () => {
    expect(run('/f { 1 2 add } bind def /add { pop pop 0 } def f')).toEqual([3]);
  });
  it('skips comments and stops at the end', () => {
    expect(run('1 % two\n3')).toEqual([1, 3]);
  });
  it('never hangs on an endless program', () => {
    const ps = new Interpreter({ ...limitsFor(0), steps: 200_000 });
    addLanguage(ps);
    expect(() => ps.run(bytes('{ } loop'))).toThrow('too long');
  });
  it('stops a program that goes round in circles long before one that is getting somewhere', () => {
    const impatient = { ...limitsFor(0), idle: 200_000 };
    for (const program of ['{ } loop', '{ 1 1 add pop } loop', '/x 0 def { /x x 1 add def } loop'])
      expect(() => run(program, impatient), program).toThrow('never ends');
    // Each round reads on in the file or makes something, so this is work and not a circle.
    expect(run(`${'1 1 add pop '.repeat(60_000)} 0 1 150000 { pop 1 array pop } for (done)`, impatient)).toHaveLength(1);
  });
  it('stops a program that makes without end, however it holds on to what it makes', () => {
    const little = { ...limitsFor(0), bytes: 100_000 };
    for (const program of [
      '/d 10 dict def /i 0 def { d i i put /i i 1 add def } loop',
      '0 { [ exch ] } loop',
      '{ gsave } loop',
      '{ 0 0 moveto 1 1 lineto gsave } loop',
      '{ 65535 string } loop',
      '{ gstate } loop',
      '{ /Helvetica findfont 9 scalefont } loop',
      '/a 60000 array def { a 0 60000 getinterval } loop',
      '{ (7879) /ASCIIHexDecode filter 2 string readstring pop } loop',
    ])
      expect(() => runWithGraphics(program, little), program).toThrow('more than a browser can hold');
    expect(() => run('1000000000 string')).toThrow('more than a browser can hold');
    expect(() => run('2147483647 array')).toThrow('more than a browser can hold');
    expect(() => run('-1 array')).toThrow('rangecheck');
  });
  it('lets no stack grow without end', () => {
    expect(() => run('{ 1 } loop')).toThrow('stackoverflow');
    expect(() => run('{ userdict begin } loop')).toThrow('dictstackoverflow');
    expect(run('{ { 1 } loop } stopped exch length 1000000 gt count')).toEqual([true, true, 2]);
  });
});

describe('filters', () => {
  it('decodes text and run-length data', () => {
    expect(ascii85(bytes('87cURDZ~>')).data).toEqual(bytes('Hello'));
    expect(asciiHex(bytes('48 65 6>')).data).toEqual(bytes('He`'));
    expect(runLength(Uint8Array.of(1, 65, 66, 254, 67, 128)).data).toEqual(bytes('ABCCC'));
  });
  it('asks a procedure for no more text once the mark that ends the data has come', () => {
    // The data lies in comment lines and a procedure hands them out one by one: the program goes on right behind the mark.
    const lines = '/line { currentfile 80 string readline pop (%) anchorsearch { pop } if } def';
    expect(run(`${lines}\n{ /line load /ASCII85Decode filter 5 string readstring pop } exec\n%87cU\n%RDZ~>\n(next)`)).toEqual(['Hello', 'next']);
    expect(run(`${lines}\n{ /line load /ASCIIHexDecode filter 2 string readstring pop } exec\n%48\n%49>\n(next)`)).toEqual(['HI', 'next']);
  });
  it('decodes the LZW example from the PostScript manual', () => {
    expect([...lzw(Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01)).data]).toEqual([45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
  });
  it('unpacks LZW through every code width and codes used as they are made', () => {
    let seed = 7;
    const data = Uint8Array.from({ length: 20_000 }, (_, i) => (i < 40 ? 7 : ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) & 7));
    const packed = lzwPack(data);
    expect(packed.codes).toBeGreaterThan(2048);
    expect(Buffer.compare(lzw(packed.data).data, data)).toBe(0);
  });
  it('gives up on data that unpacks to more than there is room for', () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(1 << 22)));
    expect(() => decodeWith('FlateDecode', bomb, 0, { most: 1 << 20 })).toThrow('more than a browser can hold');
    expect(() => decodeWith('RunLengthDecode', new Uint8Array(4000).fill(129), 0, { most: 1 << 16 })).toThrow('more than a browser can hold');
    expect(() => decodeWith('LZWDecode', lzwPack(new Uint8Array(1 << 20)).data, 0, { most: 1 << 16 })).toThrow('more than a browser can hold');
    expect(decodeWith('FlateDecode', bomb, 0, { most: 1 << 22 })?.data).toHaveLength(1 << 22);
  });
  it('undoes samples kept as their difference from the one before', () => {
    // Two pixels of three colours a row, then samples of four bits and of sixteen.
    expect([...unpredict(Uint8Array.of(10, 20, 30, 1, 2, 3, 250, 0, 0, 10, 0, 0), { kind: 2, colors: 3, bits: 8, columns: 2 })]).toEqual([
      10, 20, 30, 11, 22, 33, 250, 0, 0, 4, 0, 0,
    ]);
    expect([...unpredict(Uint8Array.of(0x12, 0x3f, 0xf1), { kind: 2, colors: 1, bits: 4, columns: 2 })]).toEqual([0x13, 0x32, 0xf0]);
    expect([...unpredict(Uint8Array.of(1, 0, 0, 255, 0, 2), { kind: 2, colors: 1, bits: 16, columns: 3 })]).toEqual([1, 0, 1, 255, 2, 1]);
  });
  it('undoes rows that each say how they are kept', () => {
    const wanted = [10, 20, 30, 40, 50, 60, 12, 25, 33, 47, 52, 69, 200, 100, 0, 3, 250, 9, 7, 7, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6];
    const [row, step] = [6, 3];
    const packed: number[] = [];
    // Rows kept as they are, against the left, the row above, the mean of both, and the nearest of three.
    for (let y = 0; y < 5; y++) {
      packed.push(y);
      for (let i = 0; i < row; i++) {
        const left = i >= step ? wanted[y * row + i - step]! : 0;
        const up = y ? wanted[(y - 1) * row + i]! : 0;
        const corner = y && i >= step ? wanted[(y - 1) * row + i - step]! : 0;
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        const guess = [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][y]!;
        packed.push((wanted[y * row + i]! - guess) & 255);
      }
    }
    expect([...unpredict(Uint8Array.from(packed), { kind: 15, colors: 3, bits: 8, columns: 2 })]).toEqual(wanted);
    expect(
      run(
        `(${String.fromCharCode(...deflateSync(Uint8Array.from(packed))).replace(/[\\()]/g, '\\$&')}) << /Predictor 12 /Colors 3 /Columns 2 >> /FlateDecode filter 30 string readstring pop length`,
      ),
    ).toEqual([30]);
  });
  it('inflates and says where the data ended', () => {
    const data = sample(60_000);
    const packed = new Uint8Array(deflateSync(data));
    const out = inflateSync(packed);
    expect(Buffer.compare(out.data, data)).toBe(0);
    expect(out.end).toBeLessThanOrEqual(packed.length);
  });
});

/** Packs the way PostScript's LZWEncode does. `codes` is the highest code it came to. */
function lzwPack(data: Uint8Array): { data: Uint8Array; codes: number } {
  const out: number[] = [];
  const table = new Map<string, number>();
  let [hold, held, next, codes] = [0, 0, 258, 0];
  const put = (code: number) => {
    const width = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
    hold = (hold << width) | code;
    held += width;
    for (; held >= 8; held -= 8) out.push((hold >> (held - 8)) & 255);
    hold &= (1 << held) - 1;
  };
  const codeOf = (run: string) => (run.length === 1 ? run.charCodeAt(0) : table.get(run)!);
  put(256);
  let run = '';
  for (const byte of data) {
    const longer = run + String.fromCharCode(byte);
    if (!run || table.has(longer)) {
      run = longer;
      continue;
    }
    put(codeOf(run));
    table.set(longer, next++);
    codes = Math.max(codes, next);
    if (next > 4090) {
      put(256);
      table.clear();
      next = 258;
    }
    run = String.fromCharCode(byte);
  }
  put(codeOf(run));
  next++;
  put(257);
  if (held) out.push((hold << (8 - held)) & 255);
  return { data: Uint8Array.from(out), codes };
}

const flat = (nodes: readonly Node[]): Node[] => nodes.flatMap((n) => (n.type === 'group' ? flat((n as GroupNode).children) : [n]));
const draw = (body: string) => {
  const scene = readPostScript(eps(body));
  return { scene, nodes: flat(scene.layers[0]!.nodes) };
};

/** Runs a program that may draw; what it draws is thrown away. */
function runWithGraphics(program: string, limits = limitsFor(0)): void {
  readPostScript(eps(program), limits);
}

describe('readPostScript', () => {
  it('shows what a program drew before it was stopped for drawing without end', () => {
    // Every line starts a point further on than the one before.
    const scene = readPostScript(eps('0 { 1 add dup 0 moveto 100 100 lineto stroke } loop'), { ...limitsFor(0), bytes: 1_000_000 });
    expect(scene.incomplete).toBe(true);
    expect(scene.counts.paths).toBeGreaterThan(100);
    expect(scene.counts.paths).toBeLessThan(2500);
  });

  it('paints a shape that is repeated over and over a few times only', () => {
    const scene = readPostScript(eps('{ 0 0 moveto 100 100 lineto stroke } loop'), { ...limitsFor(0), bytes: 1_000_000 });
    expect(scene.incomplete).toBe(true);
    expect(scene.counts.paths).toBe(8);
    // The outlines of the ones left out are not kept either.
    expect(scene.geometry.verbs).toHaveLength(16);
    expect(draw('12 { 0 0 5 5 rectfill } repeat').nodes).toHaveLength(8);
    // Another colour, or another shape in between, is not the same again.
    expect(draw('12 { 0 0 5 5 rectfill } repeat 0.5 setgray 0 0 5 5 rectfill').nodes).toHaveLength(9);
    expect(draw('12 { 0 0 5 5 rectfill 9 9 5 5 rectfill } repeat').nodes).toHaveLength(24);
  });

  it('keeps CMYK exactly and maps user space onto the page', () => {
    const { scene, nodes } = draw('10 20 translate 2 2 scale 0.1 0.2 0.3 0.4 setcmykcolor 0 0 5 5 rectfill');
    expect(scene).toMatchObject({ colorMode: 'cmyk', creator: 'Tests', artboards: [{ x: 0, top: 100, width: 100, height: 100 }] });
    expect(nodes).toHaveLength(1);
    expect((nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0.1, 0.2, 0.3, 0.4] });
    expect(nodes[0]!.bounds).toEqual([10, 20, 20, 30]);
  });

  it('knows an RGB document when it sees one', () => {
    const { scene, nodes } = draw('1 0.5 0 setrgbcolor 0 0 5 5 rectfill');
    expect(scene.colorMode).toBe('rgb');
    const fill = (nodes[0] as PathNode).fill;
    expect(fill?.kind === 'solid' && fill.color.map((v) => +v.toFixed(4))).toEqual([1, 0.5, 0, 0]);
  });

  describe('a document that uses screen colours and press colours', () => {
    const press = '0 0 0 1 setcmykcolor 50 50 5 5 rectfill';
    const colour = (node?: Node) => {
      const fill = (node as PathNode).fill;
      return fill?.kind === 'solid' ? fill.color.map((v) => +v.toFixed(2)) : undefined;
    };

    it('turns a screen colour into the inks a press is asked for, and keeps a grey on the black plate', () => {
      const { scene, nodes } = draw(`1 0.5 0 setrgbcolor 0 0 5 5 rectfill 0.5 0.5 0.5 setrgbcolor 9 9 5 5 rectfill ${press}`);
      expect(scene.colorMode).toBe('cmyk');
      // The plain rule would say 50% magenta: a coated press needs more for this orange.
      const [c, m, y, k] = colour(nodes[0])!;
      expect([c, y, k]).toEqual([0, 1, 0]);
      expect(m).toBeGreaterThan(0.58);
      expect(m).toBeLessThan(0.66);
      expect(colour(nodes[1])).toEqual([0, 0, 0, 0.5]);
      expect(colour(nodes[2])).toEqual([0, 0, 0, 1]);
    });
    it('does so for the colours of a blend, of a mesh and of a pattern tile', () => {
      const fn = '/Function << /FunctionType 2 /Domain [0 1] /C0 [1 0.5 0] /C1 [0 0 1] /N 1 >>';
      const blend = draw(`<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 60 0] ${fn} >> shfill ${press}`).nodes[0] as PathNode;
      const stops = blend.fill?.kind === 'linear' ? blend.fill.stops.map((s) => s.color.map((v) => Math.round(v * 10) / 10)) : [];
      expect(stops.at(0)).toEqual([0, 0.6, 1, 0]);
      expect(stops.at(-1)).toEqual([0.9, 0.8, 0, 0]);

      const corners = '0 0 0 1 0.5 0  0 10 0 1 0.5 0  0 0 10 1 0.5 0';
      const mesh = draw(`<< /ShadingType 4 /ColorSpace /DeviceRGB /DataSource [${corners}] >> shfill ${press}`).nodes[0] as MeshNode;
      expect([...mesh.patches.subarray(24, 28)].map((v) => Math.round(v * 10) / 10)).toEqual([0, 0.6, 1, 0]);

      const tile = '<< /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 4 4] /XStep 4 /YStep 4 /PaintProc { pop 1 0.5 0 setrgbcolor 0 0 2 2 rectfill } >>';
      const { nodes } = draw(`${tile} matrix makepattern setpattern 0 0 20 20 rectfill ${press}`);
      // Each tile is drawn as the art it is.
      const orange = nodes.filter((n) => n.type === 'path' && colour(n)?.[2] === 1);
      expect(orange.length).toBeGreaterThan(20);
      for (const node of orange) expect(colour(node)?.[1]).toBeGreaterThan(0.58);
    });
    it('keeps a picture of screen colours as it is, for the press of the document to turn into inks', () => {
      const table = '<FF8000 0000FF>';
      const image = `<< /ImageType 1 /Width 2 /Height 1 /BitsPerComponent 8 /Decode [0 255] /ImageMatrix [2 0 0 -1 0 1] /DataSource <0001> >> image`;
      const { nodes } = draw(`[/Indexed /DeviceRGB 1 ${table}] setcolorspace 10 10 scale ${image} ${press}`);
      expect(nodes[0]).toMatchObject({ type: 'image', channels: 3 });
      expect([...(nodes[0] as ImageNode).samples]).toEqual([255, 128, 0, 0, 0, 255]);
    });
  });

  it('puts the graphics state and dictionaries back after restore', () => {
    const { nodes } = draw('/w 1 def save /w 9 def 0 0 0 1 setcmykcolor restore w setlinewidth 1 0 0 0 setcmykcolor 0 0 moveto 9 9 lineto stroke');
    expect((nodes[0] as PathNode).stroke).toMatchObject({ width: 1, paint: { color: [1, 0, 0, 0] } });
  });

  it('names the spot inks it finds', () => {
    const { scene, nodes } = draw('[/Separation (PANTONE 7408 C) /DeviceCMYK { 0 exch 0.3 mul 1 0 }] setcolorspace 1 setcolor 0 0 5 5 rectfill');
    expect(scene.spots).toEqual([{ name: 'PANTONE 7408 C', looksLike: [0, 0.3, 1, 0] }]);
    expect((nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0, 0, 0, 0], spots: [[0, 1]] });
  });

  it('splits a mix of named and press inks between their plates', () => {
    const space = '[/DeviceN [/Black (Gold)] /DeviceCMYK { exch pop 0 exch 0.2 mul 0 exch dup 3 mul exch pop 0 }]';
    const { nodes, scene } = draw(`${space} setcolorspace 0.5 0.25 setcolor 0 0 5 5 rectfill`);
    expect(scene.spots.map((spot) => spot.name)).toEqual(['Gold']);
    expect((nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [0, 0, 0, 0.5], spots: [[0, 0.25]] });
  });

  it('prints registration marks on every plate', () => {
    const all = '[/Separation /All /DeviceCMYK { dup dup dup }] setcolorspace 1 setcolor 0 0 5 5 rectfill';
    const spot = '[/Separation (Gold) /DeviceCMYK { 0 exch 0.2 mul 0.8 0 }] setcolorspace 1 setcolor 9 9 5 5 rectfill';
    const { nodes } = draw(`${all} ${spot}`);
    expect((nodes[0] as PathNode).fill).toEqual({ kind: 'solid', color: [1, 1, 1, 1], spots: [[0, 1]] });
  });

  describe('pictures and meshes in named inks', () => {
    const gold = '/Separation (Gold) /DeviceCMYK { 0 exch 0.2 mul 0.8 0 }';
    const picture = (samples: string, more = '/Decode [0 1]', width = 2) =>
      `10 10 scale << /ImageType 1 /Width ${width} /Height 1 /BitsPerComponent 8 ${more} /ImageMatrix [${width} 0 0 -1 0 1] /DataSource <${samples}> >>`;
    const image = (body: string) => {
      const { scene, nodes } = draw(body);
      return { scene, node: nodes[0] as ImageNode };
    };

    it('keeps a picture in one named ink as tints of it', () => {
      const { scene, node } = image(`[${gold}] setcolorspace ${picture('00FF40', '/Decode [0 1]', 3)} image`);
      expect(node).toMatchObject({ channels: 1, tint: { color: [0, 0, 0, 0], spots: [[0, 1]] } });
      expect([...node.samples]).toEqual([255, 0, 191]);
      expect(scene.unsupported).toEqual({});
      // An index into a list of its tints comes to the same.
      const listed = image(`[/Indexed [${gold}] 2 <00FF40>] setcolorspace ${picture('000102', '/Decode [0 255]', 3)} image`);
      expect([...listed.node.samples]).toEqual([255, 0, 191]);
      expect(listed.node.tint).toEqual({ color: [0, 0, 0, 0], spots: [[0, 1]] });
    });

    it('paints a stencil in the named ink in force, and in a screen colour as its press prints it', () => {
      const stencil = (color: string) => image(`${color} 10 10 scale 8 1 true [8 0 0 -1 0 1] <A0> imagemask 1 0 0 0 setcmykcolor 0 0 1 1 rectfill`);
      expect(stencil(`[${gold}] setcolorspace 0.5 setcolor`).node).toMatchObject({ channels: 1, hard: true, tint: { spots: [[0, 0.5]] } });
      expect(stencil(`[${gold}] setcolorspace 0.5 setcolor`).scene.unsupported).toEqual({});
      // The same colour as a fill.
      const [blue, fill] = draw(
        '0 0 1 setrgbcolor 0 0 2 2 rectfill 10 10 scale 8 1 true [8 0 0 -1 0 1] <A0> imagemask 1 0 0 0 setcmykcolor 0 0 1 1 rectfill',
      ).nodes;
      expect((fill as ImageNode).tint!.color).toEqual(((blue as PathNode).fill as { color: unknown }).color);
    });

    it('parts a picture in several inks between its press inks and its named ones', () => {
      const mix = (names: string, comps: number) => `[/DeviceN [${names}] /DeviceCMYK { ${'pop '.repeat(comps)} 0 0 0 0 }]`;
      const both = image(`${mix('/Black (Gold) (Silver)', 3)} setcolorspace ${picture('FF408000FF00', '/Decode [0 1 0 1 0 1]')} image`);
      expect(both.scene.spots.map((spot) => spot.name)).toEqual(['Gold', 'Silver']);
      expect(both.node).toMatchObject({ channels: 4, alpha: false });
      expect([...both.node.samples]).toEqual([0, 0, 0, 255, 0, 0, 0, 0]);
      expect([...both.node.named![0]!]).toEqual([191, 127, 255, 0, 255, 255]);
      // Without press inks nothing but white paper is kept for them.
      const named = image(`${mix('(Gold) (Silver)', 2)} setcolorspace ${picture('FF400080', '/Decode [0 1 0 1]')} image`);
      expect(named.node.channels).toBe(1);
      expect([...named.node.samples]).toEqual([255, 255]);
      expect([...named.node.named![0]!]).toEqual([0, 191, 255, 255, 127, 255]);
      // One colour left out: where it shows is kept apart, for all its canvases.
      const keyed = image(
        `${mix('(Gold) (Silver)', 2)} setcolorspace ${picture('FF400080', '/Decode [0 1 0 1] /MaskColor [0 128]').replace('/ImageType 1', '/ImageType 4')} image`,
      );
      expect([keyed.node.alpha, [...keyed.node.sheer!]]).toEqual([true, [255, 0]]);
      expect([...keyed.node.named![0]!]).toEqual([...named.node.named![0]!]);
    });

    it('counts an ink that has no plate left once for each picture', () => {
      const fills = Array.from({ length: 12 }, (_, i) => `[/Separation (Ink ${i}) /DeviceCMYK { 0 0 0 }] setcolorspace 1 setcolor 0 0 1 1 rectfill`).join(' ');
      const { scene, nodes } = draw(`${fills} [${gold}] setcolorspace ${picture('00FF')} image`);
      expect(scene.unsupported).toEqual({ 'named-ink': 1 });
      expect([...(nodes.at(-1) as ImageNode).samples]).toEqual([0, 0, 204, 0, 0, 51, 204, 0]);
    });

    it('keeps the named inks of a blend of patches', () => {
      const points = '0 0 0 1 0 2 0 3 1 3 2 3 3 3 3 2 3 1 3 0 2 0 1 0';
      const mesh = `<< /ShadingType 6 /ColorSpace [${gold}] /DataSource [0 ${points} 1 0.5 0 0.25] >> shfill`;
      const { scene, nodes } = draw(mesh);
      const [node] = nodes as [MeshNode];
      expect(scene.unsupported).toEqual({});
      expect([...node.patches.subarray(24)]).toEqual(Array(16).fill(0));
      expect(node.named).toMatchObject([{ canvas: 0 }]);
      expect(node.named![0]!.patches.subarray(0, 24)).toEqual(node.patches.subarray(0, 24));
      expect([...node.named![0]!.patches.subarray(24)]).toEqual([1, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0.25, 0, 0, 0]);
      // Registration colour: the named inks of the page are not known while its mesh is read.
      expect(draw(mesh.replace('(Gold)', '/All')).scene.unsupported).toEqual({ 'named-ink': 1 });
    });
  });

  it('reads an inline picture', () => {
    const { nodes } = draw('10 10 scale 2 1 8 [2 0 0 -1 0 1] currentfile /ASCIIHexDecode filter image 00FF>');
    expect(nodes[0]).toMatchObject({ type: 'image', width: 2, height: 1 });
    expect((nodes[0] as ImageNode).samples.length).toBeGreaterThanOrEqual(2);
  });

  it('reads a picture that keeps each ink in a stream of its own', () => {
    const picture = (space: string, bits: number, decode: string, sources: string, first = '') =>
      (
        draw(
          `${first} /${space} setcolorspace 10 10 scale << /ImageType 1 /Width 2 /Height 2 /BitsPerComponent ${bits} /Decode [${decode}] /ImageMatrix [2 0 0 -2 0 2] /MultipleDataSources true /DataSource [${sources}] >> image`,
        ).nodes[0] as ImageNode
      ).samples;
    // Red, green, blue and white. A string holds its ink for the whole picture.
    const colours = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
    expect([...picture('DeviceRGB', 8, '0 1 0 1 0 1', '<FF0000FF> <00FF00FF> <0000FFFF>')]).toEqual(colours);
    // A procedure hands over a row each time it is asked, and each ink is asked in turn.
    const rows = '/r 0 def /g 0 def /b 0 def';
    const procedures = '{ [<FF00> <00FF>] r get /r r 1 add def } { [<00FF> <00FF>] g get /g g 1 add def } { [<0000> <FFFF>] b get /b b 1 add def }';
    expect([...picture('DeviceRGB', 8, '0 1 0 1 0 1', procedures, rows)]).toEqual(colours);
    // Samples of four bits, a row to a byte: full cyan with black, then full magenta with black, twice.
    expect([...picture('DeviceCMYK', 4, '0 1 0 1 0 1 0 1', '<F0F0> <0F0F> <0000> <FFFF>')]).toEqual([
      255, 0, 0, 255, 0, 255, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255,
    ]);
  });

  it('keeps the samples of a plain CMYK picture as they are', () => {
    const { nodes } = draw('/DeviceCMYK setcolorspace 10 10 scale 2 1 8 [2 0 0 -1 0 1] <FF000080 00FF0001> false 4 colorimage');
    expect(nodes[0]).toMatchObject({ type: 'image', width: 2, height: 1 });
    expect([...(nodes[0] as ImageNode).samples]).toEqual([255, 0, 0, 128, 0, 255, 0, 1]);
  });

  it('shows what was drawn before a broken program stopped', () => {
    const { scene, nodes } = draw('0 setgray 0 0 5 5 rectfill nonsense');
    expect(nodes).toHaveLength(1);
    expect(scene.incomplete).toBe(true);
    expect(() => draw('nonsense')).toThrow('undefined');
  });

  it('turns a line into its outline, which fills as the line would draw', () => {
    const { scene, nodes } = draw('4 setlinewidth 10 10 moveto 50 10 lineto strokepath fill');
    expect(nodes).toMatchObject([{ type: 'path', bounds: [10, 8, 50, 12], fill: { kind: 'solid' } }]);
    expect(scene.unsupported).toEqual({});
    // The outline is a path like any other: it can be measured and cut to.
    expect(run('/x { } def')).toEqual([]);
    const cut = draw('4 setlinewidth 10 10 moveto 50 10 lineto strokepath clip newpath 0 0 100 100 rectfill').scene.layers[0]!.nodes[0] as GroupNode;
    expect(cut.clip?.bounds).toEqual([10, 8, 50, 12]);
    const dashed = draw('4 setlinewidth [10 5] 0 setdash 10 10 moveto 30 10 lineto strokepath clip newpath 0 0 100 100 rectfill').scene;
    expect((dashed.layers[0]!.nodes[0] as GroupNode).clip?.outlines[0]).toMatchObject({ from: 0, to: 10 });
    expect(dashed.unsupported).toEqual({});
  });

  it('shows nothing of a form outside its box', () => {
    const form = '<< /FormType 1 /BBox [0 0 10 10] /Matrix [1 0 0 1 0 0] /PaintProc { pop 0 0 40 5 rectfill } >>';
    const shape = draw(`20 30 translate ${form} execform`).scene.layers[0]!.nodes[0] as GroupNode;
    expect(shape).toMatchObject({ type: 'group', clip: { bounds: [20, 30, 30, 40] }, bounds: [20, 30, 30, 35] });
  });

  it('draws a picture as far as its data goes', () => {
    // Two rows of the four the picture asks for.
    const { scene, nodes } = draw(
      '/DeviceGray setcolorspace 10 20 translate 40 40 scale << /ImageType 1 /Width 2 /Height 4 /BitsPerComponent 8 /Decode [0 1] /ImageMatrix [2 0 0 -4 0 4] /DataSource currentfile /ASCIIHexDecode filter >> image\n00FF FF00>',
    );
    expect(nodes).toMatchObject([{ type: 'image', width: 2, height: 2, bounds: [10, 40, 50, 60] }]);
    expect(scene.unsupported).toEqual({});
    // A string is its data again and again, so it never runs short.
    expect(draw('/DeviceGray setcolorspace 2 4 8 [2 0 0 -4 0 4] { <00FF> } image').nodes).toMatchObject([{ height: 4 }]);
    expect(draw('2 4 8 [2 0 0 -4 0 4] currentfile /ASCIIHexDecode filter image\n00>').scene.unsupported).toEqual({ image: 1 });
  });

  describe('pictures with a mask', () => {
    const data = '/ImageType 1 /Width 2 /Height 2 /BitsPerComponent 8 /Decode [0 1 0 1 0 1 0 1] /ImageMatrix [2 0 0 -2 0 2]';
    const pixels = 'FF000000 00FF0000 0000FF00 000000FF';
    const shown = (body: string) => {
      const { scene, nodes } = draw(`/DeviceCMYK setcolorspace 10 10 scale ${body} image`);
      expect(scene.unsupported).toEqual({});
      const image = nodes[0] as ImageNode;
      expect(image).toMatchObject({ width: 2, height: 2, channels: 4, alpha: true });
      // The fifth byte of each pixel says whether it shows.
      return Array.from({ length: 4 }, (_, i) => [[...image.samples.subarray(i * 5, i * 5 + 4)].map((v) => (v ? 1 : 0)).join(''), image.samples[i * 5 + 4]]);
    };
    const all = (alpha: number[]) => ['1000', '0100', '0010', '0001'].map((ink, i) => [ink, alpha[i]]);

    it('leaves out pixels of one colour, or of a range of colours', () => {
      expect(shown(`<< ${data.replace('Type 1', 'Type 4')} /MaskColor [0 255 0 0] /DataSource <${pixels}> >>`)).toEqual(all([255, 0, 255, 255]));
      expect(shown(`<< ${data.replace('Type 1', 'Type 4')} /MaskColor [0 0 0 255 0 255 0 0] /DataSource <${pixels}> >>`)).toEqual(all([255, 0, 0, 255]));
    });

    it('cuts a picture by a mask that has data of its own', () => {
      const mask = (decode: string) =>
        `/MaskDict << /ImageType 1 /Width 2 /Height 2 /BitsPerComponent 1 /Decode [${decode}] /ImageMatrix [2 0 0 -2 0 2] /DataSource <40 80> >>`;
      const both = (decode: string) => shown(`<< /ImageType 3 /InterleaveType 3 /DataDict << ${data} /DataSource <${pixels}> >> ${mask(decode)} >>`);
      // A bit of 0 lets the picture through, unless the mask says the other way round.
      expect(both('0 1')).toEqual(all([255, 0, 0, 255]));
      expect(both('1 0')).toEqual(all([0, 255, 255, 0]));
    });

    it('cuts a picture by a mask written before each pixel, or between its rows', () => {
      const mask = '/MaskDict << /ImageType 1 /Width 2 /Height 2 /BitsPerComponent 1 /Decode [0 1] /ImageMatrix [2 0 0 -2 0 2] >>';
      const eachPixel = '00 FF000000 FF 00FF0000 FF 0000FF00 00 000000FF';
      expect(
        shown(`<< /ImageType 3 /InterleaveType 1 /DataDict << ${data} /DataSource <${eachPixel}> >> ${mask.replace('Component 1', 'Component 8')} >>`),
      ).toEqual(all([255, 0, 0, 255]));
      const eachRow = '40 FF000000 00FF0000 80 0000FF00 000000FF';
      expect(shown(`<< /ImageType 3 /InterleaveType 2 /DataDict << ${data} /DataSource <${eachRow}> >> ${mask} >>`)).toEqual(all([255, 0, 0, 255]));
    });

    it('fits a mask of another size to the picture', () => {
      // Four by four bits over two by two pixels: only the upper left quarter of the mask is 1.
      const mask = '/MaskDict << /ImageType 1 /Width 4 /Height 4 /BitsPerComponent 1 /Decode [1 0] /ImageMatrix [4 0 0 -4 0 4] /DataSource <C0 C0 00 00> >>';
      expect(shown(`<< /ImageType 3 /InterleaveType 3 /DataDict << ${data} /DataSource <${pixels}> >> ${mask} >>`)).toEqual(all([255, 0, 0, 0]));
    });
  });

  it('makes no shape of a path that only moves the pen', () => {
    expect(draw('5 5 moveto stroke 5 5 moveto 9 9 moveto fill 0 0 1 1 rectfill').nodes).toHaveLength(1);
  });

  it('prefers the exact page box', () => {
    expect(readBox(bytes('%!PS\n%%BoundingBox: 0 0 10 10\n%%HiResBoundingBox: 0.5 0.5 9.5 9.25\n'))).toEqual([0.5, 0.5, 9.5, 9.25]);
  });
});

describe('PostScript paths', () => {
  /** Draws a box as wide and as high as the four numbers a program leaves, from their corner. */
  const box = (body: string) =>
    draw(`${body} 2 index sub exch 3 index sub exch rectfill`)
      .nodes.at(-1)!
      .bounds.map((v) => Math.round(v * 100) / 100);

  it('measures a path without the move at its end, and round the box it has on the page when turned', () => {
    expect(box('10 20 moveto 30 40 lineto 90 90 moveto pathbbox newpath')).toEqual([10, 20, 30, 40]);
    expect(box('5 5 20 20 setbbox 10 10 moveto 12 12 lineto pathbbox newpath')).toEqual([5, 5, 20, 20]);
    // A level line of the page, seen from a space turned by 45 degrees, lies across a square.
    expect(box('gsave 45 rotate 14.142136 0 moveto 28.284271 14.142136 lineto pathbbox grestore newpath')).toEqual([14.14, -0, 28.28, 14.14].map((v) => v + 0));
  });

  it('gives the clip as its outline where one shape makes it, and as a box where several do', () => {
    const triangle = '0 0 moveto 40 0 lineto 0 40 lineto closepath clip newpath';
    const corners = (body: string) => {
      const { scene, nodes } = draw(`${body} initclip fill`);
      const { from, to } = (nodes[0] as PathNode).outlines[0]!;
      return [to - from, nodes[0]!.bounds, scene.unsupported];
    };
    expect(corners(`${triangle} clippath`)).toEqual([4, [0, 0, 40, 40], {}]);
    expect(corners(`0 0 90 90 rectclip ${triangle} clippath`)).toEqual([4, [0, 0, 40, 40], {}]);
    expect(corners(`${triangle} 10 0 moveto 50 0 lineto 50 40 lineto closepath clip clippath`)).toEqual([5, [10, 0, 40, 40], {}]);
  });

  it('goes back to the clip that was set aside', () => {
    const { nodes } = draw('0 0 50 50 rectclip clipsave 0 0 10 10 rectclip cliprestore cliprestore 0 0 90 90 rectfill');
    expect(nodes).toHaveLength(1);
    const outer = draw('0 0 50 50 rectclip clipsave 0 0 10 10 rectclip cliprestore 0 0 90 90 rectfill').scene.layers[0]!.nodes as GroupNode[];
    expect(outer).toMatchObject([{ clip: { bounds: [0, 0, 50, 50] }, children: [{ type: 'path' }] }]);
  });

  it('draws a line whose pen the page squeezes broader one way than the other', () => {
    const { nodes } = draw('3 0.5 scale 8 setlinewidth 10 20 moveto 20 20 lineto stroke 10 80 moveto 10 120 lineto stroke');
    expect(nodes).toMatchObject([
      { type: 'path', bounds: [30, 8, 60, 12], fill: { kind: 'solid' } },
      { type: 'path', bounds: [18, 40, 42, 60] },
    ]);
    // One that is thin, or evenly scaled, stays a line. A matrix can be for the pen alone.
    expect(draw('3 0.5 scale 0.1 setlinewidth 0 0 moveto 9 9 lineto stroke 2 setlinewidth').nodes).toMatchObject([{ stroke: { cap: 0 } }]);
    expect(draw('2 setlinewidth 10 10 20 20 [3 0 0 3 0 0] rectstroke').nodes).toMatchObject([{ stroke: { width: 6 }, bounds: expect.anything() }]);
  });

  it('paints user paths, written out or packed', () => {
    const shape = '{ 0 0 20 10 setbbox 0 0 moveto 20 0 lineto 20 10 lineto closepath }';
    expect(draw(`5 5 translate ${shape} ufill`).nodes).toMatchObject([{ bounds: [5, 5, 25, 15], fill: { kind: 'solid' } }]);
    // The numbers in an array, then as 16-bit ones in a string; a code of 34 runs the next one twice.
    const codes = '<000122030A>';
    const packed = (numbers: string) => draw(`[ ${numbers} ${codes} ] cvx ueofill`).nodes;
    expect(packed('[0 0 20 10 0 0 20 0 20 10]')).toMatchObject([{ bounds: [0, 0, 20, 10], evenOdd: true }]);
    expect(packed('<95 20 000A 0000 0000 0014 000A 0000 0000 0014 0000 0014 000A>')).toMatchObject([{ bounds: [0, 0, 20, 10] }]);
    expect(draw(`2 setlinewidth ${shape} [2 0 0 2 0 0] ustroke 0 0 5 5 rectfill`).nodes).toMatchObject([{ stroke: { width: 4 } }, { type: 'path' }]);
    expect(draw(`2 setlinewidth ${shape} ustrokepath fill`).nodes).toMatchObject([{ fill: { kind: 'solid' } }]);
    // A path taken as one comes back the same in another place.
    expect(draw('0 0 moveto 9 0 lineto 9 9 lineto closepath false upath newpath 10 10 translate ufill').nodes).toMatchObject([{ bounds: [10, 10, 19, 19] }]);
  });
});

describe('PostScript state', () => {
  it('paints again after a stretch that only measured', () => {
    expect(draw('gsave nulldevice 0 0 5 5 rectfill grestore 0 0 9 9 rectfill').nodes).toMatchObject([{ bounds: [0, 0, 9, 9] }]);
  });
  it('tells a saved state from a dictionary, and describes its screen', () => {
    // Illustrator 8 asks for both around every blend.
    const program = '/s save def 0 0 9 9 rectclip s type /savetype eq { s restore } if currenthalftone /HalftoneType get 1 eq { 0 0 20 20 rectfill } if';
    expect(draw(program).scene.layers[0]!.nodes).toMatchObject([{ type: 'path', bounds: [0, 0, 20, 20] }]);
  });
  it('counts a curve the inks are put through, but not one that changes nothing', () => {
    expect(draw('{ } settransfer { dup pop } settransfer 0 0 5 5 rectfill').scene.unsupported).toEqual({});
    expect(draw('{ 1 exch sub } settransfer 0 0 5 5 rectfill').scene.unsupported).toEqual({ instruction: 1 });
  });
});

describe('PostScript stencils', () => {
  const stencil = '10 10 scale 2 1 true [2 0 0 -1 0 1] { <80> } imagemask';
  it('paints a pattern through a stencil', () => {
    const tiled = '<< /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /PaintProc { pop 0 1 0 0 setcmykcolor 0 0 9 9 rectfill } >>';
    expect(draw(`${tiled} matrix makepattern setpattern ${stencil}`).nodes).toContainEqual(
      expect.objectContaining({ type: 'path', fill: { kind: 'solid', color: [0, 1, 0, 0] } }),
    );
  });
});

describe('PostScript patterns', () => {
  const tiles = (colour: string) =>
    `<< /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /PaintProc { pop ${colour} 0 0 5 5 rectfill } >> matrix makepattern setpattern`;
  const blend =
    '<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [0 0 20 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0 0] /C1 [0 0 1 0] /N 1 >> >> >> matrix makepattern setpattern';
  const line = '4 setlinewidth 0 10 moveto 20 10 lineto stroke';
  const first = (body: string) => {
    const { scene } = draw(body);
    return { scene, shape: scene.layers[0]!.nodes[0] as GroupNode };
  };

  it('fills a shape with the tiles of a pattern, cut to the shape', () => {
    const { scene, shape } = first(`${tiles('0 1 0 0 setcmykcolor')} 0 0 20 20 rectfill`);
    expect(shape.clip?.bounds).toEqual([0, 0, 20, 20]);
    expect(flat(shape.children).filter((n) => n.type === 'path' && n.fill?.kind === 'solid' && n.fill.color[1] === 1).length).toBeGreaterThanOrEqual(4);
    expect(scene.unsupported).toEqual({});
  });

  it('shows the tiles of a pattern through a line drawn in it', () => {
    const { scene, shape } = first(`${tiles('0 1 0 0 setcmykcolor')} ${line}`);
    expect(shape.clip).toBeUndefined();
    // The line in paper white is the mask: it lets through all that lies under it.
    expect(shape.mask).toMatchObject({ clipping: true, inverted: false, nodes: [{ type: 'path', stroke: { width: 4, paint: { color: [0, 0, 0, 0] } } }] });
    expect(flat(shape.children).some((n) => n.type === 'path' && n.fill?.kind === 'solid' && n.fill.color[1] === 1)).toBe(true);
    expect(scene.unsupported).toEqual({});
  });

  it('draws a blend along a line', () => {
    const { scene, shape } = first(`${blend} ${line}`);
    expect(shape.mask?.nodes).toMatchObject([{ stroke: { width: 4 } }]);
    expect(shape.children).toMatchObject([{ type: 'path', fill: { kind: 'linear' } }]);
    expect(scene.unsupported).toEqual({});
  });

  it('keeps the line white in a document of light, where no ink would be black', () => {
    const { scene, shape } = first(`${tiles('1 0 0 setrgbcolor')} ${line}`);
    expect(scene.colorMode).toBe('rgb');
    expect(shape.mask?.nodes).toMatchObject([{ stroke: { paint: { color: [1, 1, 1, 0] } } }]);
  });

  it('paints a pattern without colours of its own in the colour in force, on its own plate and as the screen colour it is', () => {
    const plain = (tint: string, step = 50) =>
      `<< /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 ${step} ${step}] /XStep ${step} /YStep ${step} /PaintProc { pop 0 0 1 1 rectfill } >> matrix makepattern ${tint} 4 -1 roll setpattern 0 0 100 100 rectfill`;
    const blue = draw(`/DeviceRGB setcolorspace ${plain('0 0.5 1')}`);
    expect(blue.scene.colorMode).toBe('rgb');
    expect(blue.nodes[0]).toMatchObject({ fill: { color: [0, 0.5, 1, 0] } });
    const gold = '[/Separation (Gold) /DeviceCMYK { 0 exch 0.2 mul 0.8 0 }] setcolorspace';
    expect(draw(`${gold} ${plain('1').replace('4 -1 roll', 'exch')}`).nodes[0]).toMatchObject({ fill: { spots: [[0, 1]] } });
    // Where there are very many tiles one is kept.
    const fine = draw(`/DeviceRGB setcolorspace ${plain('0 0.5 1', 1.5)}`);
    expect(fine.scene.unsupported).toEqual({});
    expect(fine.nodes).toMatchObject([
      { type: 'tiles', bounds: [0, 0, 100, 100], tile: { box: [0, 0, 1.5, 1.5], art: { children: [{ children: [{ fill: { color: [0, 0.5, 1, 0] } }] }] } } },
    ]);
  });
});
