import { artboardList, bytes, pgf, plainDocument } from './testing/fixtures.js';
import { parsePgf } from './pgf.js';

const boardsOf = (setup: string) => parsePgf(pgf([], setup)).artboards;

describe('artboards', () => {
  const two = [
    { name: 'Front', one: [0, 300], two: [400, 0] },
    { name: 'Back', one: [450, 300], two: [850, 0] },
  ] satisfies Parameters<typeof artboardList>[0];
  const expected = [
    { name: 'Front', x: 0, top: 300, width: 400, height: 300 },
    { name: 'Back', x: 450, top: 300, width: 400, height: 300 },
  ];

  it('reads every artboard with its own corners and name', () => {
    expect(boardsOf(artboardList(two))).toEqual(expected);
  });

  it('reads them whatever the order of their keys', () => {
    expect(boardsOf(artboardList(two, true))).toEqual(expected);
  });

  it('keeps an artboard together around a list inside it', () => {
    expect(boardsOf(artboardList(two, false, '%_/Array :\n%_1 /Int ,\n%_; (Guides) ,\n'))).toEqual(expected);
  });

  it('reads a name with brackets and letters from other scripts', () => {
    expect(boardsOf(artboardList([{ ...two[0]!, name: 'বাংলা (front) \\ €' }]))[0]!.name).toBe('বাংলা (front) \\ €');
  });

  it('numbers an artboard that has no name', () => {
    expect(boardsOf(artboardList([two[0]!, { one: [450, 300], two: [850, 0] }]))[1]!.name).toBe('Artboard 2');
  });

  it('takes the crop marks when there is no list', () => {
    expect(boardsOf('%AI3_Cropmarks: 10 20 110 80\n%AI3_TemplateBox: 150.5 99.5 150.5 99.5\n')).toEqual([
      { name: 'Artboard 1', x: 10, top: 80, width: 100, height: 60 },
    ]);
  });

  it('places the page of an old file by its size and its middle, not by the box around the art', () => {
    expect(boardsOf('%AI3_TemplateBox: 150.5 99.5 150.5 99.5\n')).toEqual([{ name: 'Artboard 1', x: 50, top: 150, width: 200, height: 100 }]);
  });

  it('centres the page of a file from before version 5 on its mark, around all the art', () => {
    // The mark lies half a point right of and below the middle, and the art reaches further left of it than right.
    expect(parsePgf(plainDocument('')).artboards).toEqual([{ name: 'Artboard 1', x: 10, top: 90, width: 179, height: 79 }]);
  });

  it('falls back on the box around the art', () => {
    expect(boardsOf('')).toEqual([{ name: 'Artboard 1', x: 0, top: 100, width: 200, height: 100 }]);
  });

  it('takes no page from a box without a size', () => {
    const empty = bytes('%!PS-Adobe-3.0\n%%HiResBoundingBox: 0 0 0 0\n%AI3_Cropmarks: 10 20 10 80\n%%EndSetup\n');
    expect(parsePgf(empty).artboards).toEqual([{ name: 'Artboard 1', x: 0, top: 842, width: 595, height: 842 }]);
  });
});
