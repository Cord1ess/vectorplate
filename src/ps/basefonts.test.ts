import { ENCODINGS, roughWidthsOf, widthsOf } from './basefonts.js';
import { characterOf } from './glyphnames.js';

describe('the fonts every PostScript printer has', () => {
  it.each([
    ['eacute', 'é'],
    ['Euro', '€'],
    ['alpha', 'α'],
    ['a1', '✁'],
    ['uni20AC', '€'],
    ['uni00410042', 'AB'],
    ['u1F600', '😀'],
    ['a.sc', 'a'],
    ['nosuchname', undefined],
  ])('knows the character the letter name %s stands for', (name, character) => {
    expect(characterOf(name)).toBe(character);
  });

  it.each([
    ['Helvetica', 'H', 722],
    ['Helvetica-Bold', 'i', 278],
    ['Helvetica-Oblique', 'i', 222],
    ['Times-Roman', 'A', 722],
    ['Times-Italic', 'A', 611],
    ['Times-BoldItalic', 'A', 667],
    ['Arial-BoldMT', 'i', 278],
    ['TimesNewRomanPS-BoldItalicMT', 'A', 667],
    ['CourierNewPSMT', 'i', 600],
    ['Symbol', 'alpha', 631],
    ['ZapfDingbats', 'a1', 974],
  ])('knows how wide %s sets the letter %s', (font, letter, width) => {
    expect(widthsOf(font)?.(letter)).toBe(width);
  });

  it('claims no widths for a font that is not one of them, and goes by Helvetica or a typewriter when it must', () => {
    expect(widthsOf('Sample-Regular')).toBeUndefined();
    expect(roughWidthsOf('Sample-Regular')('H')).toBe(722);
    expect(roughWidthsOf('Sample Mono')('H')).toBe(600);
  });

  it('knows which letter each code stands for', () => {
    expect([ENCODINGS.Standard[39], ENCODINGS.ISOLatin1[233], ENCODINGS.Symbol[97], ENCODINGS.ZapfDingbats[33], ENCODINGS.Standard[1]]).toEqual([
      'quoteright',
      'eacute',
      'alpha',
      'a1',
      '.notdef',
    ]);
  });
});
