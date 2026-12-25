import { constants, deflateSync, inflateSync, zstdCompressSync } from 'node:zlib';
import { memorySource } from './bytes.js';
import { readDesign } from './native.js';
import { rehearse } from './rehearsal.js';
import { REHEARSAL } from './rehearsalfile.js';
import { InkPainter } from './painter.js';
import * as letters from './letters.js';
import * as parts from './parts.js';
import { documentProfile, join, textObject, textSetup } from './testing/fixtures.js';
import { fakeBitmaps } from './testing/pixels.js';
import { cffTable, namesOf, trueType } from './testing/fonts.js';

beforeEach(fakeBitmaps);
afterEach(() => vi.unstubAllGlobals());

/** A profile whose tables are as small as they can be: two steps, 16 bits, and every colour one dark grey. */
function profile(): Uint8Array {
  const table = (ins: number, outs: number) => {
    const values = new Uint8Array((ins * 2 + 2 ** ins * outs + outs * 2) * 2);
    return join('mft2', new Uint8Array(4), Uint8Array.of(ins, outs, 2), new Uint8Array(37), Uint8Array.of(0, 2, 0, 2), values);
  };
  const [toLab, toInk] = [table(4, 3), table(3, 4)];
  const at = 132 + 24;
  const tag = (name: string, from: number) => join(name, Uint8Array.of(0, 0, from >> 8, from), new Uint8Array(4));
  return join(
    new Uint8Array(16),
    'CMYKLab ',
    new Uint8Array(12),
    'acsp',
    new Uint8Array(91),
    Uint8Array.of(2),
    tag('A2B1', at),
    tag('B2A0', at + toLab.length),
    toLab,
    toInk,
  );
}

/** A line, a filled curve and a see-through group on a page of 32 points, and two letters: one of a TrueType font, one of a CFF font. */
function design(): Uint8Array {
  // As short as a text document can be: two fonts, one frame, and a story of two letters, the second in the second font.
  const each = (...items: string[]) => `<< /0 [ ${items.map((item) => `<< /0 ${item} >>`).join(' ')} ] >>`;
  const run = '/6 [ << /99 /F /10 0 /6 [ << /99 /S /15 << /0 2 >> /6 [ << /99 /G /21 << /0 [ 1 1 ] /1 [ 4 9 14 ] >> >> ] >> ] >> ]';
  const looks = '/6 << /0 [ << /0 << /0 << /6 << /0 0 >> >> >> /1 1 >> << /0 << /0 << /6 << /0 1 >> >> >> /1 1 >> ] >>';
  const text = `/0 << /1 ${each('<< /0 << /0 (A) >> >>', '<< /0 << /0 (B) >> >>')} /8 ${each('<< /2 << >> >>')} >>
/1 << /1 [ << /0 << /0 (\xfe\xff\0a\0b) ${looks} >> /1 << /0 [ << /0 0 >> ] /2 << ${run} >> >> >> ] >>`;
  const art = `0 A
u
0.5 0.2 0 0 k
4 4 m
4 20 9 28 20 28 C
28 4 L
4 4 L
f
0 0 0 1 K
2 w
2 2 m
30 9 L
S
U
${textObject(0)}
0 0.5 1 0 k
0 0.5 0 0 0 Xy
8 8 m
24 8 L
24 24 L
8 8 L
f
`;
  const document = `%!PS-Adobe-3.0
%%HiResBoundingBox: 0 0 32 32
%AI5_ArtSize: 32 32
%AI9_ColorModel: 2
${documentProfile(profile())}${textSetup(text, '0 20')}%%EndSetup
%AI5_BeginLayer
1 1 1 1 0 0 1 0 0 0 0 0 50 0 Lb
(A) Ln
${art}LB
%AI5_EndLayer--
%%PageTrailer
`;
  const ring = [
    [0, 0],
    [400, 0],
    [400, 500, false],
    [0, 500],
  ] as const;
  const plain = trueType([{ advance: 500 }, { advance: 500, contours: [[...ring]] }], false, namesOf('', '', ['', '']).slice(1));
  const cff = Uint8Array.from(cffTable(['endchar', '0 hmoveto 400 hlineto 10 20 30 40 50 60 rrcurveto endchar'], { called: ['b'] }));
  const packed = zstdCompressSync(new TextEncoder().encode(document), { params: { [constants.ZSTD_c_compressionLevel]: 22 } });
  const stream = (data: Uint8Array | string) => join(`<</Length ${data.length}>>stream\n`, data, '\nendstream');
  return fileOf([
    '<</Pages 2 0 R>>',
    '<</Kids[3 0 R]>>',
    '<</Type/Page/Resources<</Font<</A 5 0 R/B 8 0 R>>>>/PieceInfo<</Illustrator<</Private<</AIPrivateData1 4 0 R>>>>>>>>',
    stream(join('%AI24_ZStandard_Data', packed)),
    '<</Subtype/Type0/BaseFont/A/DescendantFonts[6 0 R]>>',
    '<</W[1[500]]/FontDescriptor<</FontFile2 7 0 R>>>>',
    stream(plain),
    '<</Subtype/Type1/BaseFont/B/FontDescriptor<</FontFile3 9 0 R>>>>',
    stream(cff),
  ]);
}

/** The shortest file around these objects, numbered from 1, that is read the way Illustrator's are. */
function fileOf(objects: readonly (Uint8Array | string)[]): Uint8Array {
  let file = join('%PDF-1.6\n');
  let index = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((body, i) => {
    index += `${String(file.length).padStart(10, '0')} 00000 n \n`;
    file = join(file, `${i + 1} 0 obj`, body, 'endobj\n');
  });
  return join(file, index, `trailer<</Root 1 0 R>>\nstartxref\n${file.length}\n`);
}

it('opens the design that is described here', async () => {
  const [wanted, packed] = [design(), Buffer.from(REHEARSAL, 'base64')];
  const open = async (file: Uint8Array) => Buffer.from((await readDesign(memorySource(file))).data).toString('latin1');
  const hint = `The packed design is out of date. It should be:\n${deflateSync(wanted, { level: 9 }).toString('base64')}`;
  expect(packed.length, hint).toBeGreaterThan(0);
  expect(await open(new Uint8Array(inflateSync(packed))), hint).toBe(await open(wanted));
});

it('reads its text and draws it in screen colours and in ink', async () => {
  const draw = vi.spyOn(InkPainter.prototype, 'draw');
  const trace = vi.spyOn(letters, 'traceText');
  const part = vi.spyOn(parts, 'epsPart');
  await rehearse();
  // A page that shows no EPS never has to load that.
  expect(part).not.toHaveBeenCalled();
  // Both ways a design comes, a few times each.
  expect(trace.mock.results.length).toBeGreaterThanOrEqual(6);
  expect(trace.mock.results[0]!.value).toMatchObject({ rough: 0, untraced: new Set() });
  for (const [scene] of trace.mock.calls) expect([scene.counts.paths, scene.counts.texts]).toEqual([3, 1]);
  expect(draw.mock.calls.map(([page]) => page.straight)).toEqual([true, false]);
});

it('leaves the drawing out when a design is waiting', async () => {
  const draw = vi.spyOn(InkPainter.prototype, 'draw');
  draw.mockClear();
  await rehearse(() => true);
  expect(draw).not.toHaveBeenCalled();
});

it('starts the kernel by itself, as it is the first thing that a worker does', async () => {
  vi.resetModules();
  const [fresh, kernel] = [await import('./rehearsal.js'), await import('./kernel.js')];
  expect(kernel.hasKernel()).toBe(false);
  await fresh.rehearse();
  expect(kernel.hasKernel()).toBe(true);
});
