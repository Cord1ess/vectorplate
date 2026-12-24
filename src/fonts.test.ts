import { cssFont, familyOnDevice, fitOf, fontOnDevice, lookOf } from './fonts.js';

describe('fonts', () => {
  it('reads family, weight and slant from the name a design gives', () => {
    expect(lookOf('MyriadPro-BoldIt')).toMatchObject({ families: ['Myriad Pro', 'Myriad Pro Bold It'], weight: 700, italic: true });
    expect(lookOf('TimesNewRomanPSMT')).toMatchObject({ families: ['Times New Roman'], weight: 400, italic: false, fallback: 'serif' });
    expect(lookOf('ArialMT').families[0]).toBe('Arial');
    expect(lookOf('HelveticaNeueLTStd-LtCn')).toMatchObject({ families: expect.arrayContaining(['Helvetica Neue LT Std']), weight: 300, stretch: 'condensed' });
    expect(lookOf('ABCDEF+SegoeUI-Semibold')).toMatchObject({ families: expect.arrayContaining(['Segoe UI', 'Segoe UI Semibold']), weight: 600 });
    expect(lookOf('CourierNewPS-ItalicMT')).toMatchObject({ italic: true, fallback: 'monospace' });
  });
  it('prefers the style name when the design stores one', () => {
    expect(lookOf('Inter', 'Extra Bold Italic')).toMatchObject({ families: expect.arrayContaining(['Inter']), weight: 800, italic: true });
  });
  it('writes the font the way a canvas wants it', () => {
    const look = lookOf('MyriadPro-BoldCond');
    expect(cssFont(look, 'Myriad Pro', 12)).toBe('700 condensed 12px "Myriad Pro", sans-serif');
    expect(cssFont(lookOf('Minion-Italic'), undefined, 9.5)).toBe('italic 400 9.5px serif');
  });
  it('finds which family is there by measuring against two stand-ins', () => {
    const width = (font: string) => (font.includes('"Myriad Pro Bold"') ? 300 : font.endsWith('monospace') ? 550 : 485);
    expect(familyOnDevice(lookOf('MyriadPro-Bold'), width)).toBe('Myriad Pro Bold');
    expect(familyOnDevice(lookOf('NoSuchFont-Bold'), width)).toBeUndefined();
  });
  it("takes a font supplied under the design's own name as it is, without thickening it again", () => {
    const supplied = (font: string) => (font.includes('"Inter-Bold"') ? 300 : font.endsWith('monospace') ? 550 : 485);
    const font = fontOnDevice({ name: 'Inter-Bold' }, supplied);
    expect(font.family).toBe('Inter-Bold');
    expect(cssFont(font.look, font.family, 10)).toBe('400 10px "Inter-Bold", sans-serif');
    expect(fontOnDevice({ name: 'Gone-Bold' }, supplied)).toEqual({ look: lookOf('Gone-Bold') });
  });
});

describe('fitOf', () => {
  /** A font whose every character is six wide. */
  const natural = (text: string) => text.length * 6;
  const size = 50;

  it("fills a line in the design's own font by opening the gaps between its words", () => {
    expect(fitOf({ text: 'one two six', size, width: 76 }, natural, false)).toEqual({ word: 5, pieces: [['one two six', 0, 0, 1]] });
  });
  it('spaces the letters of a single word, on top of the spacing the design asks for', () => {
    expect(fitOf({ text: '', size, width: 36 }, natural, true)).toEqual({ word: 0, pieces: [['', 0, 0, 1]] });
    expect(fitOf({ text: 'word', size, width: 36, tracking: 2 }, natural, false)).toEqual({ word: 0, pieces: [['word', 0, 3, 1]] });
    expect(fitOf({ text: 'word', size, tracking: 2 }, natural, false)).toEqual({ word: 0, pieces: [['word', 0, 2, 1]] });
  });
  it('moves the letters of a stand-in font together or apart to fill the width, and keeps their shape', () => {
    expect(fitOf({ text: 'word', size, width: 20, tracking: 2 }, natural, true)).toEqual({ word: 0, pieces: [['word', 0, -1, 1]] });
    expect(fitOf({ text: 'word', size, width: 30 }, natural, true).pieces).toEqual([['word', 0, 1.5, 1]]);
  });
  it('draws a stand-in narrower or wider only where moving its letters is not enough, and never beyond what stays readable', () => {
    // At this size the letters move together by 0.8 at most, which leaves 20.8 to fit into 18.
    expect(fitOf({ text: 'word', size: 10, width: 18 }, natural, true).pieces).toEqual([['word', 0, -0.8, expect.closeTo(18 / 20.8)]]);
    expect(fitOf({ text: 'word', size: 10, width: 6 }, natural, true).pieces).toEqual([['word', 0, -0.8, 0.6]]);
    expect(fitOf({ text: 'word', size: 10, width: 240 }, natural, true).pieces).toEqual([['word', 0, 2.5, 1.6]]);
  });
  it("sets the design's own font character by character, a ligature in one piece", () => {
    const fit = fitOf({ text: 'of fi', size, starts: [0, 5, 9, 12, 12] }, natural, false);
    expect(fit).toEqual({
      word: 0,
      pieces: [
        ['o', 0, 0, 1],
        ['f', 5, 0, 1],
        ['fi', 12, 0, 1],
      ],
    });
  });
  it('sets a stand-in word by word, each in the room the design gives that word', () => {
    // The design's words are eight and ten wide, where this font takes twelve for each.
    const fit = fitOf({ text: 'ab cd', size, starts: [0, 4, 8, 30, 35], width: 40 }, natural, true);
    expect(fit.pieces).toEqual([
      ['ab', 0, -2, 1],
      ['cd', 30, -1, 1],
    ]);
  });
  it('keeps a wide gap, such as a tab, out of the fit of the words beside it', () => {
    const [before, after] = fitOf({ text: 'ab cd', size, starts: [0, 6, 12, 300, 306], width: 312 }, natural, true).pieces;
    expect(before).toEqual(['ab', 0, 0, 1]);
    expect(after).toEqual(['cd', 300, 0, 1]);
  });
  it('sets each mark of a row at its own place in a stand-in too, as the dots that lead to a tab stop are', () => {
    const fit = fitOf({ text: '.. a.', size, starts: [0, 9, 18, 20, 24], width: 26 }, natural, true);
    expect(fit.pieces).toEqual([
      ['.', 0, 0, 1],
      ['.', 9, 0, 1],
      // A mark that belongs to a word stays with it.
      ['a.', 20, -3, 1],
    ]);
  });
  it('sets a word of a script that joins its letters whole and as wide as it comes, in any font', () => {
    for (const standIn of [false, true]) {
      expect(fitOf({ text: 'আম ab', size, starts: [0, 10, 20, 26, 31], width: 36, tracking: 2 }, natural, standIn).pieces.slice(0, 1)).toEqual([
        ['আম', 0, 0, 1],
      ]);
    }
  });
  it('keeps the spacing the design asks for when it does not say where the last word of a stand-in ends', () => {
    expect(fitOf({ text: 'w', size, starts: [0], tracking: 2 }, natural, true).pieces).toEqual([['w', 0, 2, 1]]);
  });
});
