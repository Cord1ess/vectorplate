/**
 * Letter shapes from a Type 1 font. Each letter is a small program of moves, lines and curves,
 * stored scrambled, that may call the font's shared pieces.
 */
import { CLOSE, CURVE, LINE, MOVE } from '../scene.js';
import type { Segment } from './state.js';

/** A letter's outline and how far the pen moves after it, in the font's own units. */
export interface Letter {
  path: Segment[];
  advance: number;
}

/** A letter's program may call pieces this deep. */
const DEEPEST = 10;

/** Undoes the scrambling of a letter's program and drops the bytes of noise at its start. */
export function unscramble(bytes: Uint8Array, noise: number): Uint8Array {
  if (noise < 0) return bytes;
  const plain = new Uint8Array(bytes.length);
  let key = 4330;
  for (let i = 0; i < bytes.length; i++) {
    plain[i] = bytes[i]! ^ (key >> 8);
    key = ((bytes[i]! + key) * 52845 + 22719) & 0xffff;
  }
  return plain.subarray(noise);
}

interface Pen {
  stack: number[];
  /** What a helper outside the letter's program handed back, for `pop` to fetch. */
  handed: number[];
  x: number;
  y: number;
  /** The points of a nearly flat double curve while they are being collected. */
  flex?: number[];
  path: Segment[];
  advance: number;
  /** Where the letter's left edge lies. */
  left: number;
  ended: boolean;
}

export class Type1 {
  constructor(
    /** A letter's scrambled program by its name. */
    private readonly programs: (name: string) => Uint8Array | undefined,
    private readonly pieces: (index: number) => Uint8Array | undefined,
    /** How many bytes of noise each program starts with, or -1 when programs are not scrambled. */
    private readonly noise: number,
    /** The name of a letter by its place in the standard encoding, for accented letters made of two. */
    private readonly standard: (code: number) => string | undefined,
  ) {}

  letter(name: string, depth = 0): Letter | undefined {
    const program = this.programs(name);
    if (!program) return undefined;
    const pen: Pen = { stack: [], handed: [], x: 0, y: 0, path: [], advance: 0, left: 0, ended: false };
    this.run(unscramble(program, this.noise), pen, depth);
    return { path: pen.path, advance: pen.advance };
  }

  private run(code: Uint8Array, pen: Pen, depth: number): void {
    const { stack } = pen;
    const move = (dx: number, dy: number) => {
      pen.x += dx;
      pen.y += dy;
      if (pen.flex) pen.flex.push(pen.x, pen.y);
      else pen.path.push([MOVE, pen.x, pen.y]);
    };
    const line = (dx: number, dy: number) => {
      pen.x += dx;
      pen.y += dy;
      pen.path.push([LINE, pen.x, pen.y]);
    };
    const curve = (dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number) => {
      const [x1, y1] = [pen.x + dx1, pen.y + dy1];
      const [x2, y2] = [x1 + dx2, y1 + dy2];
      pen.x = x2 + dx3;
      pen.y = y2 + dy3;
      pen.path.push([CURVE, x1, y1, x2, y2, pen.x, pen.y]);
    };
    const n = (i: number) => stack[i] ?? 0;
    for (let i = 0; i < code.length && !pen.ended;) {
      const v = code[i++]!;
      if (v >= 32) {
        if (v <= 246) stack.push(v - 139);
        else if (v <= 250) stack.push((v - 247) * 256 + (code[i++] ?? 0) + 108);
        else if (v <= 254) stack.push(0 - (v - 251) * 256 - (code[i++] ?? 0) - 108);
        else {
          stack.push(((code[i] ?? 0) << 24) | ((code[i + 1] ?? 0) << 16) | ((code[i + 2] ?? 0) << 8) | (code[i + 3] ?? 0));
          i += 4;
        }
        continue;
      }
      const op = v === 12 ? 32 + (code[i++] ?? 0) : v;
      // What a command leaves on the stack is for the next one; every other command empties it.
      let keep = false;
      if (op === 13) {
        [pen.left, pen.advance] = [n(0), n(1)];
        [pen.x, pen.y] = [pen.left, 0];
      } else if (op === 32 + 7) {
        [pen.left, pen.advance] = [n(0), n(2)];
        [pen.x, pen.y] = [n(0), n(1)];
      } else if (op === 21) move(n(0), n(1));
      else if (op === 22) move(n(0), 0);
      else if (op === 4) move(0, n(0));
      else if (op === 5) line(n(0), n(1));
      else if (op === 6) line(n(0), 0);
      else if (op === 7) line(0, n(0));
      else if (op === 8) curve(n(0), n(1), n(2), n(3), n(4), n(5));
      else if (op === 30) curve(0, n(0), n(1), n(2), n(3), 0);
      else if (op === 31) curve(n(0), 0, n(1), n(2), 0, n(3));
      else if (op === 9) {
        if (pen.path.length && pen.path.at(-1)![0] !== CLOSE) pen.path.push([CLOSE]);
      } else if (op === 10) {
        const piece = this.pieces(stack.pop() ?? -1);
        keep = true;
        if (piece && depth < DEEPEST) this.run(unscramble(piece, this.noise), pen, depth + 1);
      } else if (op === 11) return;
      else if (op === 14) pen.ended = true;
      else if (op === 32 + 6) {
        // An accented letter: the plain letter, and the accent moved to where its left edge belongs.
        const [accentLeft, dx, dy, base, accent] = [n(0), n(1), n(2), n(3), n(4)];
        const [under, over] = [base, accent].map((code) => (depth < DEEPEST ? this.letter(this.standard(code) ?? '', depth + 1) : undefined));
        const shift = pen.left + dx - accentLeft;
        const moved = (over?.path ?? []).map(([verb, ...xy]): Segment => [verb, ...xy.map((value, k) => value + (k % 2 ? dy : shift))]);
        pen.path.push(...(under?.path ?? []), ...moved);
        pen.ended = true;
      } else if (op === 32 + 12) {
        const by = stack.pop() ?? 1;
        stack.push((stack.pop() ?? 0) / by);
        keep = true;
      } else if (op === 32 + 16) {
        const helper = stack.pop() ?? -1;
        const count = Math.max(0, stack.pop() ?? 0);
        const given = stack.splice(Math.max(0, stack.length - count));
        keep = true;
        if (helper === 1) pen.flex = [];
        else if (helper === 0 && pen.flex && pen.flex.length >= 14) {
          // Seven points were collected: one to measure from, then two curves of three points each.
          const f = pen.flex;
          pen.path.push([CURVE, f[2]!, f[3]!, f[4]!, f[5]!, f[6]!, f[7]!], [CURVE, f[8]!, f[9]!, f[10]!, f[11]!, f[12]!, f[13]!]);
          pen.flex = undefined;
          pen.handed.push(pen.y, pen.x);
        } else if (helper !== 2) pen.handed.push(...given.reverse());
      } else if (op === 32 + 17) {
        stack.push(pen.handed.pop() ?? 0);
        keep = true;
      } else if (op === 32 + 33) [pen.x, pen.y] = [n(0), n(1)];
      // Everything else only helps a rasteriser keep stems even.
      if (!keep) stack.length = 0;
    }
  }
}
