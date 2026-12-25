/**
 * Reads the lines most artwork is made of: outlines, plain colours and what paints them, many at a
 * time. Each means what `split`, `run` and `paint` in `src/pgf.ts` make of it.
 */

/** The kinds of segments, as in `src/scene.ts`. */
const MOVE = 0;
const LINE = 1;
const CURVE = 2;
const CLOSE = 3;

/** In front of the notes lie eight numbers: up to six of the line that is read, then where the pen is. */
const PEN: usize = 6 * 8;
const NOTES: usize = 8 * 8;
/** A note: its operator, how many segments and coordinates there are by then, and four numbers. */
const NOTE: usize = 7 * 8;
/** Up to so many digits fit. The page reads them exactly up to 2^53, and no more than fifteen of them behind the point. */
const DIGITS = 18;
const PARTS: u64 = 1000000000000000;

// @ts-ignore: decorators mean something here
@inline
function isBreak(c: u32): bool {
  return c == 10 || c == 13;
}
// @ts-ignore
@inline
function isDigit(c: u32): bool {
  return c - 48 <= 9;
}
/** The point at `from`, a pair of large numbers, as a pair of small ones. */
// @ts-ignore
@inline
function put(to: usize, from: usize): void {
  v128.store64_lane(to, f32x4.demote_f64x2_zero(v128.load(from)), 0);
}

/**
 * Reads from `text` on, which ends with a zero, up to the first line that is of another kind or not
 * whole. `begun`: an outline was started before. Gives how many notes it made: one for each colour,
 * with its inks, and one for each painted outline, with its box. In front of them it leaves how many
 * bytes it read and how many segments and coordinates they made.
 */
export function readOutlines(text: usize, verbs: usize, coords: usize, numbers: usize, begun: bool): i32 {
  const pen = numbers + PEN;
  let note = numbers + NOTES;
  let read = text;
  let verb = verbs;
  let coord = coords;
  let low = f32x4.splat(Infinity);
  let high = f32x4.splat(-Infinity);
  for (let at = text; ;) {
    let c: u32 = load<u8>(at);
    while (isBreak(c)) c = load<u8>(++at);
    let count = 0;
    while (c == 45 || c == 46 || isDigit(c)) {
      const negative = c == 45;
      if (negative) c = load<u8>(++at);
      let value: u64 = 0;
      let parts: u64 = 1;
      let digits = 0;
      for (; isDigit(c); c = load<u8>(++at), digits++) value = value * 10 + (c - 48);
      if (c == 46) for (c = load<u8>(++at); isDigit(c); c = load<u8>(++at), digits++, parts *= 10) value = value * 10 + (c - 48);
      if (c != 32 || digits > DIGITS || value >> 53 || parts > PARTS || count == 6) {
        c = 0;
        break;
      }
      const size = <f64>value / <f64>parts;
      store<f64>(numbers + ((<usize>count) << 3), negative ? -size : size);
      count++;
      while (c == 32) c = load<u8>(++at);
    }

    if (c == 65) {
      // `As` only matters for editing.
      if (load<u8>(++at) != 115) break;
    }
    if (!c || !isBreak(load<u8>(at, 1))) break;
    const small = c | 32;
    let to = coord;
    if (c == 109 || small == 108) {
      if (count != 2) break;
      store<u8>(verb++, c == 109 ? MOVE : LINE);
      put(to, numbers);
      to += 8;
    } else if (small == 99 || small == 118 || small == 121) {
      if (count != (small == 99 ? 6 : 4)) break;
      store<u8>(verb++, CURVE);
      put(to, small == 118 ? pen : numbers);
      put(to + 8, small == 118 ? numbers : numbers + 16);
      put(to + 16, small == 99 ? numbers + 32 : numbers + 16);
      to += 24;
    } else if (c == 107) {
      if (count != 4) break;
      noted(note, c, verb - verbs, (coord - coords) >> 2, v128.load(numbers), v128.load(numbers, 16));
      note += NOTE;
    } else if (small == 102 || small == 115 || small == 98 || small == 110) {
      if (count || !begun) break;
      if (c == small) store<u8>(verb++, CLOSE);
      noted(note, c, verb - verbs, (coord - coords) >> 2, f64x2.promote_low_f32x4(low), f64x2.promote_low_f32x4(high));
      note += NOTE;
      low = f32x4.splat(Infinity);
      high = f32x4.splat(-Infinity);
      begun = false;
    } else if (c != 65) break;
    if (to > coord) {
      begun = true;
      v128.store(pen, v128.load(numbers + ((<usize>(count - 2)) << 3)));
      for (; coord < to; coord += 8) {
        const point = v128.load64_zero(coord);
        low = f32x4.pmin(low, point);
        high = f32x4.pmax(high, point);
      }
    }
    read = ++at;
  }
  store<f64>(numbers, <f64>(read - text));
  store<f64>(numbers, <f64>(verb - verbs), 8);
  store<f64>(numbers, <f64>((coord - coords) >> 2), 16);
  return <i32>((note - numbers - NOTES) / NOTE);
}

function noted(note: usize, op: u32, verbs: usize, coords: usize, a: v128, b: v128): void {
  store<f64>(note, <f64>op);
  store<f64>(note, <f64>verbs, 8);
  store<f64>(note, <f64>coords, 16);
  v128.store(note, a, 24);
  v128.store(note, b, 40);
}
