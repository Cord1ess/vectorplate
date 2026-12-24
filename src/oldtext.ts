/**
 * Text as Illustrator wrote it before version 11: plain instructions between `To` and `TO`. The
 * file keeps the words and where each line starts, not where the letters fall, so every line is
 * one run that the device's font sets. Wrapping words inside a shape or along a path was left to
 * the program that opens the file, and is not done here: only text set from a point is read.
 */
import { multiply, type Matrix } from './scene.js';

/** One line of old text. `look` is whatever the caller had in force when the line began. */
export interface OldLine<Look> {
  text: string;
  /** The font's name as the file has it. */
  font: string;
  size: number;
  /** Maps the line's own space onto the page: it starts at (0, 0) and x runs along the baseline. */
  matrix: Matrix;
  /** 0 fills the letters, 1 draws their outlines, 2 does both, 3 shows nothing. */
  render: number;
  /** Space after each character, in points. */
  tracking: number;
  /** The line is set with its middle on its start instead of beginning there. */
  centred: boolean;
  look: Look;
}

const TOKEN = /\((?:[^()\\]|\\[\s\S])*\)|[^\s()[\]]+/g;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
const NATIVE = new TextDecoder('windows-1252');

/** A string as written: bytes of the Windows character set, with a backslash in front of brackets, of itself and of byte numbers. */
function written(token: string): string {
  const latin = token
    .slice(1, -1)
    .replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c: string) => (c >= '0' && c <= '7' ? String.fromCharCode(parseInt(c, 8) & 255) : (ESCAPES[c] ?? c)));
  return NATIVE.decode(Uint8Array.from(latin, (c) => c.charCodeAt(0) & 255));
}

export class OldText<Look> {
  readonly lines: OldLine<Look>[] = [];
  /** Something of the text's look could not be kept. */
  rough = false;
  private start: Matrix = [1, 0, 0, 1, 0, 0];
  private font = '';
  private size = 0;
  private leading = 0;
  private render = 0;
  private align = 0;
  private stretch: [number, number] = [1, 1];
  private rise = 0;
  private tracking = 0;
  /** The line more words are added to, until the next one starts. */
  private open: OldLine<Look> | undefined;

  constructor(private readonly look: () => Look) {}

  /** Takes one line of the file that ends in an instruction for text. */
  take(line: string): void {
    const numbers: number[] = [];
    let [name, text] = ['', ''];
    for (const [token] of line.matchAll(TOKEN)) {
      if (token.startsWith('(')) text = written(token);
      else if (token.startsWith('/')) name = token.slice(1);
      else if (/^[-+.\d]/.test(token)) numbers.push(Number(token));
      else {
        this.run(token, numbers, name, text);
        numbers.length = 0;
        [name, text] = ['', ''];
      }
    }
  }

  private run(op: string, n: readonly number[], name: string, text: string): void {
    const [a = 0, b = 0] = n;
    switch (op) {
      case 'Tp':
      case 'Tm':
        if (n.length >= 6) this.from(n.slice(0, 6) as unknown as Matrix);
        break;
      case 'Td':
        this.from(multiply([1, 0, 0, 1, a, b], this.start));
        break;
      case 'T*':
        this.from(multiply([1, 0, 0, 1, 0, -(this.leading || 1.2 * this.size)], this.start));
        break;
      case 'Tf':
        // Illustrator names its own copy of a font with a line in front.
        this.font = name.replace(/^_/, '');
        this.size = a;
        break;
      case 'Tl':
        this.leading = a;
        break;
      case 'Tr':
        // From 4 on the letters also cut what follows, which is not done.
        if (a > 3) this.rough = true;
        this.render = a & 3;
        break;
      case 'Ta':
        this.align = a;
        break;
      case 'Tz':
        this.stretch = [a / 100 || 1, (n[1] ?? a) / 100 || 1];
        break;
      case 'Ts':
        this.rise = a;
        break;
      case 'Tt':
        this.tracking = a;
        break;
      case 'Tk':
        // Room added by hand between two letters.
        if (b) this.rough = true;
        break;
      case 'Tx':
      case 'Tj':
        this.show(text);
        break;
    }
  }

  private from(start: Matrix): void {
    this.start = start;
    this.open = undefined;
  }

  private show(text: string): void {
    // A return ends a paragraph; the next line's place is written after it.
    const words = text.replace(/[\0-\x1f]/g, '');
    if (!words || !this.size) return;
    const open = this.open;
    if (open) {
      // One line in several looks: where the later ones start depends on a font this reader does not have.
      if (open.font !== this.font || open.size !== this.size || open.render !== this.render) this.rough = true;
      open.text += words;
      return;
    }
    // Lines set to the right or to both sides need the width of their words.
    if (this.align > 1) this.rough = true;
    this.open = {
      text: words,
      font: this.font,
      size: this.size,
      matrix: multiply([this.stretch[0], 0, 0, this.stretch[1], 0, this.rise], this.start),
      render: this.render,
      tracking: (this.tracking * this.size) / 1000,
      centred: this.align === 1,
      look: this.look(),
    };
    this.lines.push(this.open);
  }
}
