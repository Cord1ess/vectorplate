import { CLOSE, CURVE, LINE, MOVE } from '../scene.js';
import { charString } from '../testing/fonts.js';
import { Type1, unscramble } from './type1.js';

/** A font of the given letters and shared pieces, each written in words. */
const font = (letters: Record<string, string>, pieces: string[] = [], standard: Record<number, string> = {}) =>
  new Type1(
    (name) => (letters[name] === undefined ? undefined : charString(letters[name])),
    (index) => (pieces[index] === undefined ? undefined : charString(pieces[index])),
    4,
    (code) => standard[code],
  );

describe('Type 1 letters', () => {
  it('draws lines and curves from where the letter’s left edge lies, and tells how far the pen moves', () => {
    const letter = font({ A: '50 600 hsbw 0 100 rmoveto 300 hlineto 200 vlineto -100 50 rlineto 10 20 30 40 50 60 rrcurveto closepath endchar' }).letter('A');
    expect(letter).toEqual({
      advance: 600,
      path: [[MOVE, 50, 100], [LINE, 350, 100], [LINE, 350, 300], [LINE, 250, 350], [CURVE, 260, 370, 290, 410, 340, 470], [CLOSE]],
    });
  });

  it('draws the curves that start or end level', () => {
    const { path } = font({ A: '0 500 hsbw 0 0 rmoveto 10 20 30 40 vhcurveto 10 20 30 40 hvcurveto endchar' }).letter('A')!;
    expect(path).toEqual([
      [MOVE, 0, 0],
      [CURVE, 0, 10, 20, 40, 60, 40],
      [CURVE, 70, 40, 90, 70, 90, 110],
    ]);
  });

  it('runs a shared piece, also one that a helper outside the letter hands back', () => {
    const square = '100 100 rmoveto 200 hlineto 200 vlineto closepath return';
    const letters = font({ plain: '0 500 hsbw 1 callsubr endchar', swapped: '0 500 hsbw 1 1 3 callothersubr pop callsubr endchar' }, ['return', square]);
    const drawn = [[MOVE, 100, 100], [LINE, 300, 100], [LINE, 300, 300], [CLOSE]];
    expect(letters.letter('plain')?.path).toEqual(drawn);
    expect(letters.letter('swapped')?.path).toEqual(drawn);
  });

  it('draws a nearly flat double curve from the points collected for it', () => {
    const pieces = ['3 0 callothersubr pop pop setcurrentpoint return', '0 1 callothersubr return', '0 2 callothersubr return'];
    const step = (dx: number, dy: number) => `${dx} ${dy} rmoveto 2 callsubr`;
    const flex = `0 500 hsbw 0 0 rmoveto 1 callsubr ${step(50, 0)} ${step(-30, 10)} ${step(20, 0)} ${step(10, 0)} ${step(10, 0)} ${step(20, 0)} ${step(20, -10)} 50 100 0 0 callsubr 0 -50 rlineto endchar`;
    expect(font({ A: flex }, pieces).letter('A')?.path).toEqual([
      [MOVE, 0, 0],
      [CURVE, 20, 10, 40, 10, 50, 10],
      [CURVE, 60, 10, 80, 10, 100, 0],
      [LINE, 100, -50],
    ]);
  });

  it('makes an accented letter of the letter and its accent, moved to where it belongs', () => {
    const letters = font(
      { e: '20 400 hsbw 0 0 rmoveto 100 hlineto endchar', acute: '30 200 hsbw 0 500 rmoveto 50 hlineto endchar', eacute: '20 400 hsbw 30 150 40 101 194 seac' },
      [],
      { 101: 'e', 194: 'acute' },
    );
    // The accent's left edge goes from 30 to 20 + 150, and it is raised by 40.
    expect(letters.letter('eacute')).toEqual({
      advance: 400,
      path: [
        [MOVE, 20, 0],
        [LINE, 120, 0],
        [MOVE, 170, 540],
        [LINE, 220, 540],
      ],
    });
  });

  it('divides, reads numbers of every size, and leaves hints alone', () => {
    const { path, advance } = font({ A: '0 1500 hsbw 10 20 hstem 3000 4 div -200 rmoveto 100000 1000 div hlineto endchar' }).letter('A')!;
    expect([advance, path]).toEqual([
      1500,
      [
        [MOVE, 750, -200],
        [LINE, 850, -200],
      ],
    ]);
  });

  it('has no letter for a name the font does not know, and reads programs that are not scrambled', () => {
    expect(font({}).letter('A')).toBeUndefined();
    const plain = new Type1(
      () => charString('0 300 hsbw 5 5 rmoveto endchar', false),
      () => undefined,
      -1,
      () => undefined,
    );
    expect(plain.letter('A')).toEqual({ advance: 300, path: [[MOVE, 5, 5]] });
    expect([...unscramble(charString('7 hmoveto'), 4)]).toEqual([146, 22]);
  });
});
