/** User paths: a whole path as one object, either a procedure of path operators or two strings of packed numbers and codes. */
import { CLOSE, mapPoint, type Matrix } from '../scene.js';
import { numbersIn } from './functions.js';
import type { Interpreter } from './interpreter.js';
import { OBJECT, SLOT } from './limits.js';
import { Arr, PsError, Str, type PsValue } from './objects.js';
import type { Segment } from './state.js';

/** What a packed path calls each operator by, and how many numbers that takes. */
const CODES: readonly (readonly [name: string, takes: number])[] = [
  ['setbbox', 4],
  ['moveto', 2],
  ['rmoveto', 2],
  ['lineto', 2],
  ['rlineto', 2],
  ['curveto', 6],
  ['rcurveto', 6],
  ['arc', 5],
  ['arcn', 5],
  ['arct', 5],
  ['closepath', 0],
  ['ucache', 0],
];
/** A code above this says how many times the next one is run. */
const TIMES = 32;

/** What user paths need from the rest of the drawing operators. */
export interface PathTools {
  /** Runs something in a state of its own, without a current path. */
  apart(run: () => void): void;
  /** Takes the matrix that only the pen goes through off the stack, if there is one, and gives the way from there to the page. */
  forPen(): Matrix;
  /** Sets the way from user space to the page, and gives the one before. */
  through(ctm: Matrix): Matrix;
  /** The current path, and the way back from the page to user space. */
  path(): { path: readonly Segment[]; back: Matrix };
}

export function addUserPaths(ps: Interpreter, tools: PathTools): void {
  const operator = (name: string): PsValue => ps.systemdict.map.get(name)!;
  const call = (name: string) => ps.exec(operator(name));
  /** Adds a user path to the current one. */
  const trace = (path: Arr) => {
    const [numbers, codes] = path.items;
    if (!(codes instanceof Str)) {
      ps.dicts.push(ps.systemdict);
      ps.exec(path.as(true));
      ps.dicts.pop();
      return;
    }
    const list = numbersIn(numbers);
    let at = 0;
    let times = 1;
    for (const code of codes.bytes) {
      if (code > TIMES) {
        times = code - TIMES;
        continue;
      }
      const [name, takes] = CODES[code] ?? [];
      if (!name || takes === undefined) throw new PsError('typecheck');
      for (; times > 0; times--) {
        ps.push(...list.slice(at, (at += takes)));
        call(name);
      }
      times = 1;
    }
  };
  ps.define('ucache', () => undefined);
  ps.define('uappend', () => trace(ps.as(Arr)));
  for (const name of ['fill', 'eofill'])
    ps.define(`u${name}`, () => {
      const path = ps.as(Arr);
      tools.apart(() => {
        trace(path);
        call(name);
      });
    });
  ps.define('ustroke', () => {
    const ctm = tools.forPen();
    const path = ps.as(Arr);
    tools.apart(() => {
      trace(path);
      tools.through(ctm);
      call('stroke');
    });
  });
  ps.define('ustrokepath', () => {
    const ctm = tools.forPen();
    const path = ps.as(Arr);
    call('newpath');
    trace(path);
    const own = tools.through(ctm);
    call('strokepath');
    tools.through(own);
  });
  ps.define('upath', () => {
    const items: PsValue[] = ps.bool() ? [operator('ucache')] : [];
    call('pathbbox');
    items.push(...ps.numbers(4), operator('setbbox'));
    const { path, back } = tools.path();
    for (const [verb, ...xy] of path) {
      for (let i = 0; i < xy.length; i += 2) items.push(...mapPoint(back, xy[i]!, xy[i + 1]!));
      items.push(operator(verb === CLOSE ? 'closepath' : ['moveto', 'lineto', 'curveto'][verb]!));
    }
    ps.room.take(OBJECT + SLOT * items.length);
    ps.push(new Arr(items, true));
  });
}
