/**
 * The fonts of a program without the rest of it. Illustrator puts each font its text uses, cut
 * down to the letters in use, between two comments, and adds to it the same way once more letters
 * are used. Only these pieces are run, with a few words that stand in for the thousands of lines
 * they are written for.
 */
import { fromLatin, indexOfBytes } from '../bytes.js';
import type { Interpreter } from './interpreter.js';
import { Letters, type PrintedFonts } from './letters.js';
import { Arr, Dict, Name, Operator } from './objects.js';

const START = '%ADOBeginSubsetFont';
const END = '%ADOEndSubsetFont';
/** Right behind a piece its font gets the name that later pieces add to. */
const NAMED = 'ct_VMDictPut';
const NAMED_WITHIN = 400;

/** A font is a dictionary, and a letter an entry of its `GlyphDirectory` or its `CharStrings`. The bytes are the pieces that all fonts with numbered letters share. */
const WORDS = `/ct_T42Dict userdict def /ct_MakeOCF userdict def /ct_GlyphDirProcs userdict def /Adobe_CoolType_Utility userdict def
/ct_VMDictPut{def}def /AllocGlyphStorage{pop}def /PrepFor2015{pop pop}def
/Type42DictBegin{9 dict begin/FontName exch def/CharStrings 9 dict dup/.notdef 0 put def/Encoding exch def 4{pop}repeat/GlyphDirectory 9 dict def/sfnts}def
/Type42DictEnd{FontName currentdict end 2 copy definefont pop def}def
/AddT42Char{/GlyphDirectory get begin def end pop pop}def /T0AddT42Mtx2{pop pop pop}def
/GetGlyphDirectory{pop/CIDFont findresource/GlyphDirectory get begin}def /+{begin}def /|{def}def /!{end}def
/RD{string currentfile exch readstring pop}def /:/RD load def
/ct_ComposeFont{pop pop pop}def /ct_saveCIDInit{}def /ct_restoreCIDInit{}def
/ct_AddStdCIDMap{/GlyphData<06151e272c391c60d8a8cc31fe2bf6e07aa3e541e21c60d8a8c9c3d06d9e1c60d8a8c9c202d79a1c60d8a8491c60d8a8cc3674f41144b13b77>def
CIDFontName currentdict end/CIDFont defineresource pop end}def`;

/** The letters in those pieces. Throws where one of them is written in another way: then the program has to run. */
export function lettersInBlocks(ps: Interpreter, program: Uint8Array): PrintedFonts {
  const fonts = new Set<Dict>();
  for (const name of ['definefont', 'defineresource']) {
    const define = ps.systemdict.map.get(name) as Operator;
    ps.define(name, () => {
      define.run();
      const made = ps.stack.at(-1);
      if (made instanceof Dict) fonts.add(made);
    });
  }
  ps.run(fromLatin(WORDS));
  for (let at = indexOfBytes(program, START); at >= 0; at = indexOfBytes(program, START, at + 1)) {
    let end = indexOfBytes(program, END, at);
    if (end < 0) end = program.length;
    const named = indexOfBytes(program, NAMED, end, Math.min(end + NAMED_WITHIN, program.length));
    if (named >= 0) end = named + NAMED.length;
    ps.run(program.subarray(at, end));
    ps.dicts.length = 3;
    ps.stack.length = 0;
  }
  const letters = new Letters(ps.room);
  const found: PrintedFonts = new Map();
  for (const font of fonts) {
    const numbered = font.get('CIDFontType') !== undefined;
    const held = font.get(numbered ? 'GlyphDirectory' : 'CharStrings');
    if (!(held instanceof Dict)) continue;
    const all = [...held.map.keys()];
    // Here a letter goes by its place in the font, or in this list, and not by a code of the text.
    if (numbered) font.map.set('CIDMap', 0);
    else font.map.set('Encoding', new Arr(all.map((name) => new Name(String(name), false))));
    all.forEach((key, i) => {
      const code = numbered ? Number(key) : i;
      const letter = letters.letter(font, code);
      if (letter) letters.note(font, code, letter, found);
    });
  }
  return found;
}
