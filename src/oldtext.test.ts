import { OldText } from './oldtext.js';

/** Reads the lines of one text object; every line of text gets the number of looks asked for so far. */
function read(...lines: string[]) {
  let looks = 0;
  const text = new OldText(() => ++looks);
  for (const line of lines) text.take(line);
  return text;
}

describe('OldText', () => {
  it('starts each line where the file moves to, by a step or by the leading', () => {
    const { lines, rough } = read('1 0 0 1 10 100 Tm', '/_Times-Roman 10 9 -2 Tf', '(One) Tx', '5 -20 Td', '(Two) Tx', 'T*', '(Three) Tx');
    expect(lines.map((line) => [line.text, line.matrix, line.look])).toEqual([
      ['One', [1, 0, 0, 1, 10, 100], 1],
      ['Two', [1, 0, 0, 1, 15, 80], 2],
      // No leading is written: a line then lies a fifth more than its size lower.
      ['Three', [1, 0, 0, 1, 15, 68], 3],
    ]);
    expect(lines[0]).toMatchObject({ font: 'Times-Roman', size: 10, render: 0, tracking: 0, centred: false });
    expect(rough).toBe(false);
  });

  it('follows a line that is turned, stretched and raised', () => {
    const { lines } = read('0 1 -1 0 50 60 Tm', '/_F 10 9 -2 Tf', '50 200 Tz', '3 Ts', '(Up) Tx');
    // Along the baseline the page's y grows; the rise moves the words to the left of it.
    expect(lines[0]!.matrix).toEqual([0, 0.5, -2, 0, 47, 60]);
  });

  it('joins the words of one line, and says so when their look changes on the way', () => {
    const same = read('/_F 10 9 -2 Tf', '(Li) Tx 1 0 Tk', '(ve) Tx 1 0 Tk');
    expect(same.lines.map((line) => line.text)).toEqual(['Live']);
    expect(same.rough).toBe(false);
    const mixed = read('/_F 10 9 -2 Tf', '(Big ) Tx', '/_F 5 4 -1 Tf', '(small) Tx');
    expect(mixed.lines).toMatchObject([{ text: 'Big small', size: 10 }]);
    expect(mixed.rough).toBe(true);
  });

  it('shows no words that the file marks as left over, hides or sets without a size', () => {
    expect(read('/_F 10 9 -2 Tf', '(\\r) TX', '(Over) TJ').lines).toEqual([]);
    expect(read('(No font) Tx').lines).toEqual([]);
    expect(read('/_F 10 9 -2 Tf', '3 Tr', '(Hidden) Tx').lines).toMatchObject([{ render: 3 }]);
  });

  it('draws letters that also cut what follows, and says that the cut is not made', () => {
    const cutting = read('/_F 10 9 -2 Tf', '6 Tr', '(Cut) Tx');
    expect(cutting.lines).toMatchObject([{ render: 2 }]);
    expect(cutting.rough).toBe(true);
  });

  it('reads brackets and a backslash inside the words', () => {
    expect(read('/_F 10 9 -2 Tf', '(a \\(b\\) \\\\ c) Tx').lines[0]!.text).toBe('a (b) \\ c');
  });
});
