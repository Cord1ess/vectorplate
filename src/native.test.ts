import { deflateSync, zstdCompressSync } from 'node:zlib';
import { indexOfBytes, lineStartOf, memorySource, toLatin, type ByteSource } from './bytes.js';
import { dictAt, groupSpans } from './container.js';
import { nativeInEps, pressProfileIn, readDesign } from './native.js';
import { aiFile, bytes, documentProfile, eps, epsWithDocument, join, noise, pgf, plainDocument, sample, square } from './testing/fixtures.js';

const document = pgf([{ name: 'Art', body: `1 0 0 0 k\n${square(10, 10, 20)}` }]);

/** A file in memory that counts what is read from it. */
function counted(file: Uint8Array): { source: ByteSource; log: { reads: number; bytes: number } } {
  const inner = memorySource(file);
  const log = { reads: 0, bytes: 0 };
  const source: ByteSource = {
    size: inner.size,
    read: async (start, end) => {
      const part = await inner.read(start, end);
      log.reads++;
      log.bytes += part.length;
      return part;
    },
  };
  return { source, log };
}

describe('readDesign', () => {
  it.each(['zstd', 'deflate', 'none'] as const)('finds the Illustrator document packed with %s', async (packing) => {
    const { kind, data } = await readDesign(memorySource(aiFile(document, packing, 3)));
    expect(kind).toBe('ai');
    expect(toLatin(data)).toBe(toLatin(document));
  });

  it('leaves the PDF copy of the page unread', async () => {
    const { source, log } = counted(aiFile(document, 'zstd', 2, 4_000_000));
    expect(toLatin((await readDesign(source)).data)).toBe(toLatin(document));
    expect(log.bytes).toBeLessThan(source.size / 2);
  });

  it('fetches many pieces in a few reads', async () => {
    const large = join(document, sample(600_000));
    const { source, log } = counted(aiFile(large, 'none', 40));
    expect(Buffer.compare((await readDesign(source)).data, large)).toBe(0);
    expect(log.reads).toBeLessThan(8);
    // Reading each piece's header by itself cost a quarter more than the file.
    expect(log.bytes).toBeLessThan(source.size * 1.1);
  });

  it('says so when there is no Illustrator data', async () => {
    const plain = toLatin(aiFile(document)).replace('/PieceInfo', '/PieceNone');
    await expect(readDesign(memorySource(bytes(plain)))).rejects.toThrow('without Illustrator editing data');
    await expect(readDesign(memorySource(bytes('hello')))).rejects.toThrow('not an Illustrator or EPS file');
  });

  it('takes the PostScript out of a DOS EPS with a preview picture', async () => {
    const ps = eps('showpage');
    const header = new Uint8Array(30);
    header.set([0xc5, 0xd0, 0xd3, 0xc6]);
    new DataView(header.buffer).setUint32(4, 30, true);
    new DataView(header.buffer).setUint32(8, ps.length, true);
    const { kind, data } = await readDesign(memorySource(join(header, ps, sample(500))));
    expect(kind).toBe('postscript');
    expect(toLatin(data)).toBe(toLatin(ps));
  });
});

describe('a file that is cut off or damaged', () => {
  const large = join(document, noise(600_000));
  const isStartOf = (part: Uint8Array, whole: Uint8Array) => Buffer.compare(part, whole.subarray(0, part.length)) === 0;

  it('opens whole when it is cut off behind Illustrator’s data, though its index is gone', async () => {
    const file = aiFile(document, 'zstd', 3, 5000);
    const { data } = await readDesign(memorySource(file.subarray(0, file.length - 3000)));
    expect(toLatin(data)).toBe(toLatin(document));
  });

  it.each(['zstd', 'deflate', 'none'] as const)('gives the start of a document packed with %s when the file is cut off inside it', async (packing) => {
    const file = aiFile(large, packing, 8);
    const { data } = await readDesign(memorySource(file.subarray(0, Math.floor(file.length * 0.6))));
    expect(data.length).toBeGreaterThan(100_000);
    expect(data.length).toBeLessThan(large.length);
    expect(isStartOf(data, large)).toBe(true);
  });

  it('finds the pieces where they lie when the index points elsewhere', async () => {
    const file = aiFile(document, 'zstd', 3);
    // Each line of the index is twenty bytes. The three pieces are objects 6 to 8, and now all are said to lie at the start of the file.
    const table = indexOfBytes(file, 'xref\n0 10\n') + 10;
    for (const id of [6, 7, 8]) file.set(bytes('0000000000'), table + 20 * id);
    expect(toLatin((await readDesign(memorySource(file))).data)).toBe(toLatin(document));
  });

  it('reads the small objects that newer files pack together, when it has to look for them', async () => {
    const data = join('%AI24_ZStandard_Data', zstdCompressSync(document));
    const small = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /PieceInfo << /Illustrator 4 0 R >> >>',
      '<< /Private 5 0 R >>',
      '<< /AIPrivateData1 7 0 R >>',
    ];
    const list = `${small.map((_, i) => `${i + 1} ${small.slice(0, i).join(' ').length + (i ? 1 : 0)}`).join(' ')} `;
    const packed = deflateSync(bytes(list + small.join(' ')));
    const file = join(
      '%PDF-1.6\n',
      `6 0 obj\n<< /Type /ObjStm /N 5 /First ${list.length} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
      packed,
      '\nendstream\nendobj\n',
      `7 0 obj\n<< /Length ${data.length} >>\nstream\n`,
      data,
      '\nendstream\nendobj\n',
    );
    expect(toLatin((await readDesign(memorySource(file))).data)).toBe(toLatin(document));
  });

  it('says what is wrong when nothing of the document is left', async () => {
    const file = aiFile(document);
    const cut = file.subarray(0, indexOfBytes(file, '5 0 obj'));
    await expect(readDesign(memorySource(cut))).rejects.toThrow('What is left of this damaged file has no Illustrator editing data');
  });
});

describe('nativeInEps', () => {
  it('finds old-style editing data and leaves plain EPS alone', async () => {
    expect((await nativeInEps(document))?.data).toBe(document);
    expect(await nativeInEps(eps('1 0 0 setrgbcolor'))).toBeUndefined();
  });
  it('unpacks the editing data behind the line that starts it, under its old name and its new one', async () => {
    // The printable part names that line too, in the middle of a line of its own.
    for (const mark of ['%AI9_DataStream', '%AI24_DataStream']) {
      const found = await nativeInEps(epsWithDocument(document, mark));
      expect(found && Buffer.compare(found.data, document), mark).toBe(0);
    }
  });
  it('takes a document from before layers as it is, and no file whose code only names a layer', async () => {
    const old = plainDocument(square(10, 10, 20));
    expect((await nativeInEps(old))?.data).toBe(old);
    expect(await nativeInEps(eps('/mark (%AI5_BeginLayer) def'))).toBeUndefined();
  });
});

describe('pressProfileIn', () => {
  /** As much of a profile as says what it is for: its colour space, sixteen bytes in. */
  const profile = (space: string) => join(sample(16), space, sample(300));
  const art = [{ name: 'Art', body: square(0, 0, 5) }];

  it('finds the press profile a document keeps, whichever way round it is written', () => {
    const press = profile('CMYK');
    for (const sizeFirst of [true, false]) {
      const found = pressProfileIn(pgf(art, documentProfile(press, sizeFirst)));
      expect(found && Buffer.compare(found, press), `size first: ${sizeFirst}`).toBe(0);
    }
  });
  it('leaves a screen profile alone, and a document that has none', () => {
    expect(pressProfileIn(pgf(art, documentProfile(profile('RGB '))))).toBeUndefined();
    expect(pressProfileIn(pgf(art))).toBeUndefined();
  });
  it('reads the PDF copy only when asked to', async () => {
    const { source, log } = counted(aiFile(pgf(art, documentProfile(profile('CMYK')))));
    const file = await readDesign(source);
    const before = log.reads;
    expect(pressProfileIn(file.data)).toBeDefined();
    expect(log.reads).toBe(before);
    expect(await file.copyProfile?.()).toBeUndefined();
  });
});

describe('container helpers', () => {
  it('finds whole dictionaries around nested ones and strings', () => {
    expect(dictAt('x << /A << /B 1 >> /C (>> \\) () ) >> y', 0)).toBe('<< /A << /B 1 >> /C (>> \\) () ) >>');
    expect(dictAt('none', 0)).toBeUndefined();
  });
  it('fetches neighbours together and distant pieces apart', () => {
    const span = (start: number, length: number) => ({ start, length });
    expect(groupSpans([span(0, 100), span(120, 100), span(200, 50), span(90_000, 10)])).toEqual([
      { start: 0, end: 250 },
      { start: 90_000, end: 90_010 },
    ]);
    // No request grows past 4 MB.
    expect(groupSpans([span(0, 3_000_000), span(3_000_000, 3_000_000)])).toHaveLength(2);
  });
  it('searches bytes for text', () => {
    expect(indexOfBytes(bytes('abcabd'), 'abd')).toBe(3);
    expect(indexOfBytes(bytes('abc'), 'z')).toBe(-1);
    expect(indexOfBytes(bytes('aaab aab'), 'aab')).toBe(1);
    expect(indexOfBytes(bytes('%AI5_Begin %AI5_BeginLayer'), '%AI5_BeginLayer')).toBe(11);
    // Only a whole match between the two ends counts.
    expect(indexOfBytes(bytes('abcabc'), 'abc', 1)).toBe(3);
    expect(indexOfBytes(bytes('abcabc'), 'abc', 1, 5)).toBe(-1);
    expect(indexOfBytes(bytes('abc'), 'abc')).toBe(0);
    expect(indexOfBytes(bytes('ab'), 'abc')).toBe(-1);
    // Against the plain way of searching, on text that repeats itself.
    const hay = sample(20_000);
    for (const needle of ['!', toLatin(hay.subarray(9000, 9003)), toLatin(hay.subarray(15_000, 15_040)), toLatin(hay.subarray(19_990))]) {
      expect(indexOfBytes(hay, needle)).toBe(toLatin(hay).indexOf(needle));
      expect(indexOfBytes(hay, needle, 9001)).toBe(toLatin(hay).indexOf(needle, 9001));
    }
    // A marker is one only where it starts a line: program code may name it too.
    expect(lineStartOf(bytes('(%%EndSetup) def\r%%EndSetup\n'), '%%EndSetup')).toBe(17);
    expect(lineStartOf(bytes('%x a %y'), '%x')).toBe(0);
    expect(lineStartOf(bytes('%x a %y'), '%y')).toBe(-1);
  });
});
