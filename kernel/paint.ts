/**
 * Paints into pages of ink. A pixel is 32 bits: the light that cyan, magenta, yellow and black each leave,
 * cyan in the lowest byte, or red, green, blue and a full byte. Bare paper is 255 all through. A page of a
 * layer has a second one beside it, its veil: how much of each ink's place is covered. Its colours are
 * then already multiplied by that. Addresses are of the pixel (0, 0) of the whole picture, wherever the
 * page begins, so one pixel has one place everywhere. `src/painter.ts` calls all of this.
 */

// ---- where to paint ----

let page: usize = 0;
/** Bytes to a row. */
let pitch: usize = 0;
/** For each row the first pixel to paint and the one after the last, or 0 for all between `minX` and `maxX`. */
let rows: usize = 0;
let minX: i32 = 0;
let minY: i32 = 0;
let maxX: i32 = 0;
let maxY: i32 = 0;

/** Sets the page that everything here paints on, and the part of it that may change. */
export function onto(at: usize, stride: i32, clip: usize, left: i32, top: i32, right: i32, bottom: i32): void {
  page = at;
  pitch = <usize>stride << 2;
  rows = clip;
  minX = left;
  minY = top;
  maxX = right;
  maxY = bottom;
}
@inline
function place(x: i32, y: i32): usize {
  return page + <usize>y * pitch + (<usize>x << 2);
}
@inline
function firstOf(y: i32, left: i32): i32 {
  return max(left, rows ? max(minX, load<i32>(rows + (<usize>y << 3))) : minX);
}
@inline
function lastOf(y: i32, right: i32): i32 {
  return min(right, rows ? min(maxX, load<i32>(rows + (<usize>y << 3), 4)) : maxX);
}

/** Maps the art onto the pixels. */
let ma: f64 = 1;
let mb: f64 = 0;
let mc: f64 = 0;
let md: f64 = 1;
let me: f64 = 0;
let mf: f64 = 0;
export function through(a: f64, b: f64, c: f64, d: f64, e: f64, f: f64): void {
  ma = a;
  mb = b;
  mc = c;
  md = d;
  me = e;
  mf = f;
}

// ---- mixing pixels: `a` of 256 parts of the new one ----

@inline
function mix(d: u32, s: u32, a: u32): u32 {
  const n = 256 - a;
  const low = (((d & 0xff00ff) * n + (s & 0xff00ff) * a + 0x800080) >>> 8) & 0xff00ff;
  return low | ((((d >>> 8) & 0xff00ff) * n + ((s >>> 8) & 0xff00ff) * a + 0x800080) & 0xff00ff00);
}
/** One pixel; `mine` has all bits set for each ink that may change. */
@inline
function dab(at: usize, s: u32, a: u32, mine: u32): void {
  const d = load<u32>(at);
  store<u32>(at, d ^ ((d ^ mix(d, s, a)) & mine));
}
/** Four pixels, with a share for each of their 16 bytes in two halves. */
@inline
function mixFour(d: v128, s: v128, low: v128, high: v128): v128 {
  const all = i16x8.splat(256);
  const half = i16x8.splat(128);
  const l = i16x8.add(i16x8.add(i16x8.mul(i16x8.extend_low_i8x16_u(d), i16x8.sub(all, low)), i16x8.mul(i16x8.extend_low_i8x16_u(s), low)), half);
  const h = i16x8.add(i16x8.add(i16x8.mul(i16x8.extend_high_i8x16_u(d), i16x8.sub(all, high)), i16x8.mul(i16x8.extend_high_i8x16_u(s), high)), half);
  return i8x16.narrow_i16x8_u(i16x8.shr_u(l, 8), i16x8.shr_u(h, 8));
}
/** A share for each of four pixels, as one for each byte of the first two and of the last two. */
@inline
function lowOf(a: v128): v128 {
  return i8x16.shuffle(a, a, 0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5);
}
@inline
function highOf(a: v128): v128 {
  return i8x16.shuffle(a, a, 8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13);
}
/** `n` pixels of one colour. */
function span(at: usize, n: i32, s: u32, a: u32, mine: u32): void {
  const color = i32x4.splat(s);
  const own = i32x4.splat(mine);
  if (a >= 256) for (; n >= 4; n -= 4, at += 16) v128.store(at, v128.bitselect(color, v128.load(at), own));
  else {
    const part = i16x8.splat(<i16>a);
    for (; n >= 4; n -= 4, at += 16) {
      const d = v128.load(at);
      v128.store(at, v128.bitselect(mixFour(d, color, part, part), d, own));
    }
  }
  for (; n > 0; n--, at += 4) dab(at, s, a, mine);
}

// ---- how much of each pixel a shape covers ----

/** For each pixel of the box what the cover changes by there: the running sum along a row is the cover (as in font-rs and FreeType). */
let cells: usize = 0;
let left: i32 = 0;
let top: i32 = 0;
let right: i32 = 0;
let bottom: i32 = 0;
let across: i32 = 0;
/** The rows of the box that any edge crosses. */
let low: i32 = 0;
let high: i32 = 0;

function open(at: usize): void {
  left = max(minX, load<i32>(at, 32));
  top = max(minY, load<i32>(at, 36));
  right = min(maxX, load<i32>(at, 40));
  bottom = min(maxY, load<i32>(at, 44));
  across = right - left + 2;
  low = bottom - top;
  high = 0;
}

/** Adds one edge, in pixels of the box. What lies left of the box counts at its edge, what lies right of it behind it. */
function edge(xa: f32, ya: f32, xb: f32, yb: f32): void {
  if (ya == yb) return;
  let turn: f32 = 1;
  if (ya > yb) {
    turn = -1;
    const x = xa;
    const y = ya;
    xa = xb;
    ya = yb;
    xb = x;
    yb = y;
  }
  const down = <f32>(bottom - top);
  if (yb <= 0 || ya >= down) return;
  const slope: f32 = (xb - xa) / (yb - ya);
  let x = xa;
  if (ya < 0) {
    x -= ya * slope;
    ya = 0;
  }
  const end = min<f32>(yb, down);
  const most = <f32>(across - 2);
  let y = <i32>ya;
  low = min(low, y);
  for (; <f32>y < end; y++) {
    const row = cells + (<usize>(y * across) << 2);
    const dy: f32 = min<f32>(<f32>(y + 1), end) - max<f32>(<f32>y, ya);
    const next: f32 = x + slope * dy;
    const d: f32 = dy * turn;
    const x0 = min<f32>(max<f32>(min<f32>(x, next), 0), most);
    const x1 = min<f32>(max<f32>(max<f32>(x, next), 0), most);
    x = next;
    const start = <i32>x0;
    const f0: f32 = x0 - <f32>start;
    let at = row + (<usize>start << 2);
    const stop = <i32>Mathf.ceil(x1);
    if (stop <= start + 1) {
      const beyond: f32 = d * (<f32>0.5 * (x0 + x1) - <f32>start);
      store<f32>(at, load<f32>(at) + d - beyond);
      store<f32>(at, load<f32>(at, 4) + beyond, 4);
      continue;
    }
    // It crosses several pixels: a triangle in the first, a triangle's rest in the last, even steps between.
    const each: f32 = d / (x1 - x0);
    const l1: f32 = 1 - f0;
    const r1: f32 = x1 - <f32>(stop - 1);
    const first: f32 = <f32>0.5 * each * l1 * l1;
    const last: f32 = <f32>0.5 * each * r1 * r1;
    store<f32>(at, load<f32>(at) + first);
    if (stop == start + 2) store<f32>(at, load<f32>(at, 4) + d - first - last, 4);
    else {
      const second: f32 = each * (l1 + <f32>0.5);
      store<f32>(at, load<f32>(at, 4) + second - first, 4);
      at += 8;
      for (let i = start + 2; i < stop - 1; i++, at += 4) store<f32>(at, load<f32>(at) + each);
      store<f32>(at, load<f32>(at) + d - (second + <f32>(stop - start - 3) * each) - last);
      at -= 4;
    }
    store<f32>(at, load<f32>(at, 8) + last, 8);
  }
  high = max(high, y);
}

/** The pen, in pixels of the box. */
let px: f32 = 0;
let py: f32 = 0;
/** A place in the art, as x and y in pixels of the box. */
@inline
function mapped(x: f64, y: f64): v128 {
  const on = f64x2.add(f64x2.add(f64x2.mul(f64x2.splat(x), f64x2(ma, mb)), f64x2.mul(f64x2.splat(y), f64x2(mc, md))), f64x2(me, mf));
  return f32x4.demote_f64x2_zero(f64x2.sub(on, f64x2(<f64>left, <f64>top)));
}
@inline
function mappedAt(at: usize): v128 {
  return mapped(<f64>load<f32>(at), <f64>load<f32>(at, 4));
}
@inline
function lineTo(to: v128): void {
  const x = f32x4.extract_lane(to, 0);
  const y = f32x4.extract_lane(to, 1);
  edge(px, py, x, y);
  px = x;
  py = y;
}

/** In how many straight pieces a curve is drawn that bends by this much, in pixels: each stays within a sixteenth of a pixel of it. */
@inline
function piecesOf(bend: f32): i32 {
  return <i32>min<f32>(128, Mathf.ceil(Mathf.sqrt(bend * <f32>12)) + 1);
}
/** How far the middle points of a curve lie from an even course, twice over and in both directions together. */
@inline
function bendOf(p0: v128, p1: v128, p2: v128, p3: v128): f32 {
  const one = f32x4.abs(f32x4.add(f32x4.sub(p0, f32x4.add(p1, p1)), p2));
  const two = f32x4.abs(f32x4.add(f32x4.sub(p1, f32x4.add(p2, p2)), p3));
  return max<f32>(f32x4.extract_lane(one, 0) + f32x4.extract_lane(one, 1), f32x4.extract_lane(two, 0) + f32x4.extract_lane(two, 1));
}
@inline
function onCurve(p0: v128, p1: v128, p2: v128, p3: v128, t: f32): v128 {
  const u: f32 = 1 - t;
  return f32x4.add(
    f32x4.add(f32x4.mul(p0, f32x4.splat(u * u * u)), f32x4.mul(p1, f32x4.splat(3 * u * u * t))),
    f32x4.add(f32x4.mul(p2, f32x4.splat(3 * u * t * t)), f32x4.mul(p3, f32x4.splat(t * t * t))),
  );
}

const MOVE = 0;
const LINE = 1;
const CURVE = 2;
let verbs: usize = 0;
let coords: usize = 0;
/** Where the outlines of the design lie, as `Geometry` has them. */
export function outlinesAt(verbsAt: usize, coordsAt: usize): void {
  verbs = verbsAt;
  coords = coordsAt;
}

/** Adds the edges of an outline, each part of it closed. */
function trace(from: i32, to: i32, at: usize): void {
  let start = f32x4.splat(0);
  let begun = false;
  for (let v = from; v < to; v++) {
    const verb = load<u8>(verbs + v);
    if (verb == LINE) {
      lineTo(mappedAt(at));
      at += 8;
    } else if (verb == CURVE) {
      const p0 = f32x4.replace_lane(f32x4.splat(px), 1, py);
      const p1 = mappedAt(at);
      const p2 = mappedAt(at + 8);
      const p3 = mappedAt(at + 16);
      const n = piecesOf(bendOf(p0, p1, p2, p3));
      for (let i = 1; i < n; i++) lineTo(onCurve(p0, p1, p2, p3, <f32>i / <f32>n));
      lineTo(p3);
      at += 24;
    } else {
      if (begun) lineTo(start);
      begun = true;
      if (verb != MOVE) continue;
      start = mappedAt(at);
      px = f32x4.extract_lane(start, 0);
      py = f32x4.extract_lane(start, 1);
      at += 8;
    }
  }
  if (begun) lineTo(start);
}

// ---- lines, as the shapes their pen covers ----

/** Half the width of the line, how far a pointed corner may reach, and the shapes of ends and corners. */
let half: f64 = 0;
let miter: f64 = 0;
let cap: i32 = 0;
let join: i32 = 0;
/** The turn that one straight piece of a round corner takes. */
let turnBy: f64 = 0;
/** Pixels to a point. */
let zoom: f64 = 0;
/** Where the pen is, how it came there, and how the line began. */
let ax: f64 = 0;
let ay: f64 = 0;
let dx: f64 = 0;
let dy: f64 = 0;
let sx: f64 = 0;
let sy: f64 = 0;
let sdx: f64 = 0;
let sdy: f64 = 0;
let drawn = false;

/** A corner of a piece: every piece runs round the same way, so what two of them cover never cancels out. */
@inline
function goTo(x: f64, y: f64): void {
  lineTo(mapped(x, y));
}
@inline
function putAt(x: f64, y: f64): void {
  const at = mapped(x, y);
  px = f32x4.extract_lane(at, 0);
  py = f32x4.extract_lane(at, 1);
}
/** The part of a circle round (x, y) from one place on it to another, which lie at these distances, and back to the middle. */
function pie(x: f64, y: f64, fromX: f64, fromY: f64, toX: f64, toY: f64): void {
  putAt(x, y);
  goTo(x + fromX, y + fromY);
  const tiny = half * half * 1e-6;
  // A quarter at a time, until less than half a circle is left.
  while (true) {
    const turn = fromX * toY - fromY * toX;
    if (turn > tiny || (turn >= -tiny && fromX * toX + fromY * toY > 0)) break;
    arc(x, y, fromX, fromY, -fromY, fromX);
    const was = fromX;
    fromX = -fromY;
    fromY = was;
  }
  arc(x, y, fromX, fromY, toX, toY);
  goTo(x, y);
}
/** Goes round (x, y) by less than half a circle, in halves until each is short enough to be straight. */
function arc(x: f64, y: f64, fromX: f64, fromY: f64, toX: f64, toY: f64): void {
  if (fromX * toX + fromY * toY < half * half * (1 - (turnBy * turnBy) / 2)) {
    const mx = fromX + toX;
    const my = fromY + toY;
    const scale = half / lengthOf(mx, my);
    arc(x, y, fromX, fromY, mx * scale, my * scale);
    arc(x, y, mx * scale, my * scale, toX, toY);
  } else goTo(x + toX, y + toY);
}
@inline
function lengthOf(x: f64, y: f64): f64 {
  return Math.sqrt(x * x + y * y);
}
/** Fills the gap on the outer side of a corner. `soft`: a bend between two pieces of one curve. */
function corner(x: f64, y: f64, fromX: f64, fromY: f64, toX: f64, toY: f64, soft: bool): void {
  const turn = fromX * toY - fromY * toX;
  const along = fromX * toX + fromY * toY;
  if (turn == 0 && along > 0) return;
  const side = turn > 0 ? -half : half;
  // The outer side goes from the end of the one piece to the start of the other, or the other way about, always the same way round.
  const x0 = -(turn > 0 ? fromY : toY) * side;
  const y0 = (turn > 0 ? fromX : toX) * side;
  const x1 = -(turn > 0 ? toY : fromY) * side;
  const y1 = (turn > 0 ? toX : fromX) * side;
  if (join == 1 && !soft) {
    pie(x, y, x0, y0, x1, y1);
    return;
  }
  putAt(x, y);
  goTo(x + x0, y + y0);
  if (join == 0 && !soft && 2 <= miter * miter * (1 + along)) goTo(x + (x0 + x1) / (1 + along), y + (y0 + y1) / (1 + along));
  goTo(x + x1, y + y1);
  goTo(x, y);
}
/** The end of a line that runs in the direction (x, y) out of it. */
function endAt(atX: f64, atY: f64, x: f64, y: f64): void {
  const ex = x * half;
  const ey = y * half;
  if (cap == 1) pie(atX, atY, ey, -ex, -ey, ex);
  else if (cap == 2) {
    putAt(atX + ey, atY - ex);
    goTo(atX + ey + ex, atY - ex + ey);
    goTo(atX - ey + ex, atY + ex + ey);
    goTo(atX - ey, atY + ex);
    goTo(atX + ey, atY - ex);
  }
}
function penDown(x: f64, y: f64): void {
  sx = ax = x;
  sy = ay = y;
  drawn = false;
}
/** A straight piece in the direction (ux, uy). */
function penTo(x: f64, y: f64, ux: f64, uy: f64, soft: bool): void {
  if (drawn) corner(ax, ay, dx, dy, ux, uy, soft);
  else {
    sdx = ux;
    sdy = uy;
    drawn = true;
  }
  const nx = -uy * half;
  const ny = ux * half;
  putAt(ax + nx, ay + ny);
  goTo(ax - nx, ay - ny);
  goTo(x - nx, y - ny);
  goTo(x + nx, y + ny);
  goTo(ax + nx, ay + ny);
  ax = x;
  ay = y;
  dx = ux;
  dy = uy;
}
function penUp(closed: bool): void {
  if (!drawn) return;
  if (closed) corner(ax, ay, dx, dy, sdx, sdy, false);
  else {
    endAt(ax, ay, dx, dy);
    endAt(sx, sy, -sdx, -sdy);
  }
  drawn = false;
}

/** Turns the line where it is, to the direction in which a curve really begins or ends and not that of its first or last straight piece. */
function lean(x: f64, y: f64, soft: bool): void {
  const length = lengthOf(x, y);
  if (length < 1e-9) return;
  x /= length;
  y /= length;
  if (drawn) corner(ax, ay, dx, dy, x, y, soft);
  else {
    sdx = x;
    sdy = y;
    drawn = true;
  }
  dx = x;
  dy = y;
}

/** The lengths of dashes and gaps in turn, how many there are, which one the line is in and what is left of it. */
let dashes: usize = 0;
let dashCount: i32 = 0;
let dash: i32 = 0;
let rest: f64 = 0;
let firstDash: i32 = 0;
let firstRest: f64 = 0;
/** The first dash of a closed outline is drawn once more, on from the last one. It is over once `again` is false. */
let again = false;
/** A dash has ended since the outline began. */
let parted = false;
/** What is left of a line by then is only the error of its lengths: no dash begins there. */
const NEARLY: f64 = 1e-4;

/** A straight piece, cut into its dashes. A piece of no length is passed over. */
function drawTo(fromX: f64, fromY: f64, x: f64, y: f64, soft: bool): bool {
  const length = lengthOf(x - fromX, y - fromY);
  if (length < 1e-9) return false;
  const ux = (x - fromX) / length;
  const uy = (y - fromY) / length;
  if (dashCount == 0) {
    penTo(x, y, ux, uy, soft);
    return true;
  }
  let gone: f64 = 0;
  while (rest <= length - gone) {
    gone += rest;
    const cx = fromX + ux * gone;
    const cy = fromY + uy * gone;
    if (dash & 1) penDown(cx, cy);
    else {
      // A dash without length still shows its ends.
      if (rest > 0 || !drawn) penTo(cx, cy, ux, uy, soft);
      penUp(false);
      parted = true;
      if (again) {
        again = false;
        return true;
      }
    }
    dash = dash + 1 == dashCount ? 0 : dash + 1;
    rest = load<f64>(dashes + (<usize>dash << 3));
    soft = false;
  }
  rest -= length - gone;
  if (!(dash & 1) && (gone == 0 || length - gone > NEARLY)) penTo(x, y, ux, uy, soft);
  return true;
}
function startLine(x: f64, y: f64): void {
  dash = firstDash;
  rest = firstRest;
  parted = false;
  penDown(x, y);
}
/** Ends one part of an outline. One that never left its place is a dot, if its ends reach out. */
function endLine(closed: bool, x: f64, y: f64, moved: bool): void {
  if (!moved && cap > 0) {
    dx = sdx = 1;
    dy = sdy = 0;
    ax = sx = x;
    ay = sy = y;
    drawn = true;
    closed = false;
  }
  penUp(closed && !parted);
}

/** `style`: width, miter limit and where the dashes start; then the ends, the corners, how many dashes, and their lengths. */
function stroke(from: i32, to: i32, at: usize, style: usize): void {
  half = load<f64>(style) / 2;
  miter = load<f64>(style, 8);
  cap = load<i32>(style, 24);
  join = load<i32>(style, 28);
  dashCount = load<i32>(style, 32);
  dashes = style + 40;
  zoom = Math.sqrt(Math.abs(ma * md - mb * mc));
  const reach = <f32>(half * zoom);
  turnBy = <f64>min<f32>(1, Mathf.sqrt(<f32>0.5 / max<f32>(reach, <f32>0.1)));
  firstDash = 0;
  firstRest = 0;
  if (dashCount) {
    // The first dash that is not over before the line begins. One without length may begin with it.
    let before = load<f64>(style, 16);
    firstRest = load<f64>(dashes);
    while (before > 0 && before >= firstRest) {
      before -= firstRest;
      firstDash = firstDash + 1 == dashCount ? 0 : firstDash + 1;
      firstRest = load<f64>(dashes + (<usize>firstDash << 3));
    }
    firstRest -= before;
  }
  let bx: f64 = 0;
  let by: f64 = 0;
  let x: f64 = 0;
  let y: f64 = 0;
  let begun = false;
  let moved = false;
  let firstVerb = 0;
  let firstAt: usize = 0;
  let nextVerb = 0;
  let nextAt: usize = 0;
  for (let v = from; v < to; v++) {
    const verb = load<u8>(verbs + v);
    if (verb == LINE) {
      const nx = <f64>load<f32>(at);
      const ny = <f64>load<f32>(at, 4);
      if (drawTo(x, y, nx, ny, false)) moved = true;
      x = nx;
      y = ny;
      at += 8;
    } else if (verb == CURVE) {
      const p0 = f32x4.replace_lane(f32x4.splat(<f32>x), 1, <f32>y);
      const p1 = v128.load64_zero(at);
      const p2 = v128.load64_zero(at, 8);
      const p3 = v128.load64_zero(at, 16);
      // A wide line shows the bends of its curve further out, by how far it turns in all.
      const legs = f32x4.sub(p1, p0);
      const last = f32x4.sub(p3, p2);
      const mid = f32x4.sub(p2, p1);
      const turned = angleOf(legs, mid) + angleOf(mid, last);
      const n = max<i32>(piecesOf(bendOf(p0, p1, p2, p3) * <f32>zoom), <i32>Mathf.ceil(turned / <f32>turnBy));
      let begins = false;
      const on = dashCount == 0 || !(dash & 1);
      if (on) {
        const start = f32x4.sub(nearest(p0, p1, p2, p3), p0);
        lean(<f64>f32x4.extract_lane(start, 0), <f64>f32x4.extract_lane(start, 1), false);
        begins = true;
      }
      for (let i = 1; i <= n; i++) {
        const p = i == n ? p3 : onCurve(p0, p1, p2, p3, <f32>i / <f32>n);
        const nx = <f64>f32x4.extract_lane(p, 0);
        const ny = <f64>f32x4.extract_lane(p, 1);
        if (!drawTo(x, y, nx, ny, begins)) continue;
        begins = moved = true;
        x = nx;
        y = ny;
        if (nextVerb && !again) break;
      }
      if (drawn) {
        const end = f32x4.sub(p3, nearest(p3, p2, p1, p0));
        lean(<f64>f32x4.extract_lane(end, 0), <f64>f32x4.extract_lane(end, 1), true);
      }
      at += 24;
    } else if (verb == MOVE) {
      if (begun) endLine(false, x, y, moved);
      bx = x = <f64>load<f32>(at);
      by = y = <f64>load<f32>(at, 4);
      startLine(x, y);
      begun = true;
      moved = false;
      at += 8;
      firstVerb = v;
      firstAt = at;
    } else if (begun) {
      if (drawTo(x, y, bx, by, false)) moved = true;
      x = bx;
      y = by;
      if (drawn && parted && !(firstDash & 1) && !nextVerb) {
        // The last dash runs on into the first.
        nextVerb = v;
        nextAt = at;
        v = firstVerb;
        at = firstAt;
        dash = firstDash;
        rest = firstRest;
        again = true;
        continue;
      }
      endLine(true, bx, by, moved);
      nextVerb = 0;
      again = false;
      startLine(x, y);
      begun = false;
      moved = false;
    }
    if (nextVerb && !again) {
      v = nextVerb;
      at = nextAt;
      nextVerb = 0;
      x = bx;
      y = by;
      startLine(x, y);
      begun = false;
      moved = false;
    }
  }
  if (begun) endLine(false, x, y, moved);
}
/** The first of the other points of a curve that does not lie on `p`. */
@inline
function nearest(p: v128, a: v128, b: v128, c: v128): v128 {
  return apartFrom(p, a) ? a : apartFrom(p, b) ? b : c;
}
@inline
function apartFrom(a: v128, b: v128): bool {
  return i64x2.extract_lane(a, 0) != i64x2.extract_lane(b, 0);
}
/** How far one direction is turned from another, to within a hundredth. */
function angleOf(a: v128, b: v128): f32 {
  const x0 = f32x4.extract_lane(a, 0);
  const y0 = f32x4.extract_lane(a, 1);
  const x1 = f32x4.extract_lane(b, 0);
  const y1 = f32x4.extract_lane(b, 1);
  const size = Mathf.sqrt((x0 * x0 + y0 * y0) * (x1 * x1 + y1 * y1));
  if (size == 0) return 0;
  const along: f32 = max<f32>(-1, min<f32>(1, (x0 * x1 + y0 * y1) / size));
  const near = Mathf.abs(along);
  const angle: f32 = Mathf.sqrt(1 - near) * (<f32>1.5708 - near * (<f32>0.2121 - near * <f32>0.0555));
  return along < 0 ? <f32>Math.PI - angle : angle;
}

// ---- shapes onto the page or into a mask ----

/** The cover of four pixels from the running sum: for the even-odd rule every second time round is a hole. */
@inline
function coverOf(sum: v128, evenOdd: bool): v128 {
  const once = f32x4.abs(sum);
  if (!evenOdd) return f32x4.pmin(once, f32x4.splat(1));
  const over = f32x4.sub(once, f32x4.mul(f32x4.floor(f32x4.mul(once, f32x4.splat(0.5))), f32x4.splat(2)));
  return f32x4.pmin(over, f32x4.sub(f32x4.splat(2), over));
}
/** The running sum over four cells, on from what it was before. */
@inline
function summed(four: v128, before: f32): v128 {
  const zero = i32x4.splat(0);
  four = f32x4.add(four, i8x16.shuffle(four, zero, 16, 17, 18, 19, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11));
  four = f32x4.add(four, i8x16.shuffle(four, zero, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6, 7));
  return f32x4.add(four, f32x4.splat(before));
}
@inline
function shareOf(sum: f32, evenOdd: bool, full: f32): u32 {
  return <u32>(f32x4.extract_lane(coverOf(f32x4.splat(sum), evenOdd), 0) * full + <f32>0.5);
}

/** Paints what the cells cover in one colour, `full` of 256 parts of it. */
function pour(ink: u32, full: u32, mine: u32, evenOdd: bool): void {
  const color = i32x4.splat(ink);
  const own = i32x4.splat(mine);
  const lift = f32x4.splat(<f32>full);
  const near = f32x4.splat(0.5);
  for (let row = low; row < high; row++) {
    const y = top + row;
    const start = cells + (<usize>(row * across) << 2) - (<usize>left << 2);
    const from = firstOf(y, left);
    const end = lastOf(y, right);
    let sum: f32 = 0;
    let x = left;
    for (; x < min(from, end); x++) sum += load<f32>(start + (<usize>x << 2));
    const line = page + <usize>y * pitch;
    while (x + 4 <= end) {
      const at = start + (<usize>x << 2);
      const four = v128.load(at);
      if (v128.any_true(four)) {
        const all = summed(four, sum);
        sum = f32x4.extract_lane(all, 3);
        const part = i32x4.trunc_sat_f32x4_u(f32x4.add(f32x4.mul(coverOf(all, evenOdd), lift), near));
        const to = line + (<usize>x << 2);
        const d = v128.load(to);
        v128.store(to, v128.bitselect(mixFour(d, color, lowOf(part), highOf(part)), d, own));
        x += 4;
        continue;
      }
      // No edge in the next four: the cover holds until there is one.
      const begin = x;
      for (x += 4; x + 4 <= end && !v128.any_true(v128.load(start + (<usize>x << 2))); x += 4);
      const part = shareOf(sum, evenOdd, <f32>full);
      if (part) span(line + (<usize>begin << 2), x - begin, ink, part, mine);
    }
    for (; x < end; x++) {
      sum += load<f32>(start + (<usize>x << 2));
      const part = shareOf(sum, evenOdd, <f32>full);
      if (part) dab(line + (<usize>x << 2), ink, part, mine);
    }
  }
}
function wipe(): void {
  if (high > low) memory.fill(cells + (<usize>(low * across) << 2), 0, (<usize>(across * (high - low))) << 2);
}
/** The same into a mask of a byte a pixel, `full` of 255. More than that is cut off, so twice as much makes half covered whole. */
function pourInto(mask: usize, wide: usize, full: u32, evenOdd: bool): void {
  const lift = f32x4.splat(<f32>full);
  const near = f32x4.splat(0.5);
  for (let row = low; row < high; row++) {
    const start = cells + (<usize>(row * across) << 2) - (<usize>left << 2);
    const line = mask + <usize>(top + row) * wide;
    let sum: f32 = 0;
    let x = left;
    while (x + 4 <= right) {
      const four = v128.load(start + (<usize>x << 2));
      if (v128.any_true(four)) {
        const all = summed(four, sum);
        sum = f32x4.extract_lane(all, 3);
        const part = i32x4.trunc_sat_f32x4_u(f32x4.add(f32x4.mul(coverOf(all, evenOdd), lift), near));
        const words = i16x8.narrow_i32x4_u(part, part);
        v128.store32_lane(line + x, i8x16.narrow_i16x8_u(words, words), 0);
        x += 4;
        continue;
      }
      const begin = x;
      for (x += 4; x + 4 <= right && !v128.any_true(v128.load(start + (<usize>x << 2))); x += 4);
      memory.fill(line + begin, <u8>min<u32>(255, shareOf(sum, evenOdd, <f32>full)), x - begin);
    }
    for (; x < right; x++) {
      sum += load<f32>(start + (<usize>x << 2));
      store<u8>(line + x, <u8>min<u32>(255, shareOf(sum, evenOdd, <f32>full)));
    }
  }
}

/** Paints a shape at once that is a rectangle along the pixels, and tells whether it was one. */
function rectangle(from: i32, to: i32, at: usize, ink: u32, full: u32, mine: u32): bool {
  const count = to - from - (load<u8>(verbs + to - 1) == LINE ? 0 : 1);
  if (count < 4 || count > 5 || load<u8>(verbs + from) != MOVE) return false;
  for (let v = from + 1; v < from + count; v++) if (load<u8>(verbs + v) != LINE) return false;
  if (count == 5 && load<u64>(at) != load<u64>(at, 32)) return false;
  const x0 = load<f32>(at);
  const y0 = load<f32>(at, 4);
  const x2 = load<f32>(at, 16);
  const y2 = load<f32>(at, 20);
  const flat = load<f32>(at, 12) == y0 && load<f32>(at, 8) == x2 && load<f32>(at, 28) == y2 && load<f32>(at, 24) == x0;
  const steep = load<f32>(at, 8) == x0 && load<f32>(at, 12) == y2 && load<f32>(at, 24) == x2 && load<f32>(at, 28) == y0;
  if (!flat && !steep) return false;
  const a = f64x2.promote_low_f32x4(mappedAt(at));
  const b = f64x2.promote_low_f32x4(mappedAt(at + 16));
  const least = f64x2.pmax(f64x2.pmin(a, b), f64x2.splat(0));
  const most = f64x2.pmin(f64x2.pmax(a, b), f64x2(<f64>(right - left), <f64>(bottom - top)));
  const l = f64x2.extract_lane(least, 0);
  const t = f64x2.extract_lane(least, 1);
  const r = f64x2.extract_lane(most, 0);
  const d = f64x2.extract_lane(most, 1);
  if (r <= l || d <= t) return true;
  const first = <i32>l;
  const last = <i32>Math.ceil(r) - 1;
  const whole = <f64>full;
  const atLeft = whole * ((first == last ? r : <f64>(first + 1)) - l);
  const atRight = whole * (r - <f64>last);
  for (let row = <i32>t; <f64>row < d; row++) {
    const tall = min<f64>(d, <f64>(row + 1)) - max<f64>(t, <f64>row);
    const y = top + row;
    const start = firstOf(y, left + first);
    const end = lastOf(y, left + last + 1);
    if (start >= end) continue;
    if (start == left + first) dab(place(start, y), ink, <u32>(atLeft * tall + 0.5), mine);
    if (last == first) continue;
    const x = max(start, left + first + 1);
    const inner = min(end, left + last) - x;
    if (inner > 0) span(place(x, y), inner, ink, <u32>(whole * tall + 0.5), mine);
    if (end == left + last + 1) dab(place(end - 1, y), ink, <u32>(atRight * tall + 0.5), mine);
  }
  return true;
}

const ORDER: usize = 48;
const EVEN_ODD = 1;
/** The next order is of the same shape. */
const MORE = 2;

/**
 * Paints shapes in order. An order: first and last verb, first coordinate, flags; the colour, how much of it (of
 * 256), a mask of the inks it may change, the style of a line or 0; and the box of pixels that it can reach.
 * `veil`: how far behind the page its veil lies, which every colour covers, or 0. `mask`, when not 0, is filled in place of the page, `wide` bytes to a row.
 */
export function shapes(orders: usize, count: i32, room: usize, veil: usize, mask: usize, wide: i32): void {
  cells = room;
  const upright = (mb == 0 && mc == 0) || (ma == 0 && md == 0);
  let going = false;
  for (const end = orders + <usize>count * ORDER; orders < end; orders += ORDER) {
    const from = load<i32>(orders);
    const to = load<i32>(orders, 4);
    const at = coords + (<usize>load<i32>(orders, 8) << 2);
    const flags = load<i32>(orders, 12);
    const ink = load<u32>(orders, 16);
    const full = load<u32>(orders, 20);
    const mine = load<u32>(orders, 24);
    const style = <usize>load<u32>(orders, 28);
    const more = (flags & MORE) != 0;
    if (!going) {
      open(orders);
      if (upright && !more && !style && !mask && rectangle(from, to, at, ink, full, mine)) {
        if (veil) {
          page += veil;
          rectangle(from, to, at, 0xffffffff, full, mine);
          page -= veil;
        }
        continue;
      }
    }
    if (style) stroke(from, to, at, style);
    else trace(from, to, at);
    going = more;
    if (going) continue;
    const evenOdd = (flags & EVEN_ODD) != 0;
    if (mask) pourInto(mask, wide, full, evenOdd);
    else pour(ink, full, mine, evenOdd);
    if (veil) {
      page += veil;
      pour(0xffffffff, full, mine, evenOdd);
      page -= veil;
    }
    wipe();
  }
}

/** Whether boxes of pixels (left, top, right, bottom) lie apart, all of them. `bits`: a bit for each pixel, all clear, `words` of 8 bytes to a row. */
export function apart(boxes: usize, count: i32, bits: usize, words: i32): bool {
  for (; count > 0; count--, boxes += 16) {
    const l = load<i32>(boxes);
    const r = load<i32>(boxes, 8) - 1;
    const first = l >> 6;
    const last = r >> 6;
    for (let y = load<i32>(boxes, 4); y < load<i32>(boxes, 12); y++) {
      for (let word = first; word <= last; word++) {
        let mine: u64 = ~0;
        if (word == first) mine &= <u64>~0 << (l & 63);
        if (word == last) mine &= <u64>~0 >>> (63 - (r & 63));
        const at = bits + (<usize>(y * words + word) << 3);
        const there = load<u64>(at);
        if (there & mine) return false;
        store<u64>(at, there | mine);
      }
    }
  }
  return true;
}

// ---- rows of pixels over others ----

/** A mask's cover of 0 to 255 for four pixels, times `alpha` of 256, as shares of 256. */
@inline
function sharesOf(cover: usize, alpha: i32): v128 {
  const bytes = i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(cover)));
  return i32x4.shr_u(i32x4.add(i32x4.mul(i32x4.add(bytes, i32x4.shr_u(bytes, 7)), i32x4.splat(alpha)), i32x4.splat(128)), 8);
}
@inline
function shareAt(cover: usize, alpha: i32): u32 {
  const c = <i32>load<u8>(cover);
  return ((c + (c >> 7)) * alpha + 128) >> 8;
}
/** 0 to 255 of each byte of eight as a share of 256. */
@inline
function filled(a: v128): v128 {
  return i16x8.add(a, i16x8.shr_u(a, 7));
}
@inline
function times(a: v128, b: v128): v128 {
  return i16x8.shr_u(i16x8.add(i16x8.mul(a, b), i16x8.splat(128)), 8);
}

/**
 * Lays `n` pixels at `from` over those at `to`. `see`: how opaque each ink of them is, their colours being multiplied by
 * it, or 0. `cover`: a mask, or 0. `veil`: that of the page, or 0. Fewer than four pixels are done one by one.
 */
function layRow(to: usize, veil: usize, from: usize, see: usize, cover: usize, n: i32, alpha: i32, mine: u32): void {
  const own = i32x4.splat(mine);
  const solid = i32x4.splat(-1);
  const all = i16x8.splat(256);
  let share = i32x4.splat(alpha);
  while (n > 0) {
    let s: v128;
    let a = solid;
    let d: v128;
    const few = n < 4;
    if (few) {
      s = v128.load32_zero(from);
      if (see) a = v128.load32_zero(see);
      d = v128.load32_zero(to);
      if (cover) share = i32x4.splat(shareAt(cover, alpha));
    } else {
      if (cover) {
        const four = load<u32>(cover);
        if (four == 0) {
          to += 16;
          from += 16;
          cover += 4;
          n -= 4;
          if (see) see += 16;
          if (veil) veil += 16;
          continue;
        }
        share = sharesOf(cover, alpha);
      }
      s = v128.load(from);
      if (see) a = v128.load(see);
      d = v128.load(to);
    }
    const l = lowOf(share);
    const h = highOf(share);
    const al = times(i16x8.extend_low_i8x16_u(a), l);
    const ah = times(i16x8.extend_high_i8x16_u(a), h);
    const nl = i16x8.sub(all, filled(al));
    const nh = i16x8.sub(all, filled(ah));
    const color = i8x16.narrow_i16x8_u(
      i16x8.add(times(i16x8.extend_low_i8x16_u(s), l), times(i16x8.extend_low_i8x16_u(d), nl)),
      i16x8.add(times(i16x8.extend_high_i8x16_u(s), h), times(i16x8.extend_high_i8x16_u(d), nh)),
    );
    const out = v128.bitselect(color, d, own);
    if (few) {
      v128.store32_lane(to, out, 0);
      if (veil) {
        const v = v128.load32_zero(veil);
        v128.store32_lane(veil, v128.bitselect(i8x16.narrow_i16x8_u(i16x8.add(al, times(i16x8.extend_low_i8x16_u(v), nl)), al), v, own), 0);
      }
    } else {
      v128.store(to, out);
      if (veil) {
        const v = v128.load(veil);
        const more = i8x16.narrow_i16x8_u(i16x8.add(al, times(i16x8.extend_low_i8x16_u(v), nl)), i16x8.add(ah, times(i16x8.extend_high_i8x16_u(v), nh)));
        v128.store(veil, v128.bitselect(more, v, own));
      }
    }
    const step: usize = few ? 4 : 16;
    to += step;
    from += step;
    if (see) see += step;
    if (cover) cover += step >> 2;
    if (veil) veil += step;
    n -= few ? 1 : 4;
  }
}

// ---- blend modes, on light from 0 to 1 ----

const enum Mode {
  Normal,
  Multiply,
  Screen,
  Overlay,
  SoftLight,
  HardLight,
  Dodge,
  Burn,
  Darken,
  Lighten,
  Difference,
  Exclusion,
  Hue,
  Saturation,
  Color,
  Luminosity,
}
@inline
function screened(b: v128, s: v128): v128 {
  return f32x4.sub(f32x4.add(b, s), f32x4.mul(b, s));
}
function hard(b: v128, s: v128): v128 {
  const two = f32x4.add(s, s);
  return v128.bitselect(f32x4.mul(two, b), screened(b, f32x4.sub(two, f32x4.splat(1))), f32x4.le(s, f32x4.splat(0.5)));
}
function soft(b: v128, s: v128): v128 {
  const one = f32x4.splat(1);
  const two = f32x4.sub(f32x4.add(s, s), one);
  const steep = f32x4.mul(f32x4.add(f32x4.mul(f32x4.sub(f32x4.mul(f32x4.splat(16), b), f32x4.splat(12)), b), f32x4.splat(4)), b);
  const d = v128.bitselect(steep, f32x4.sqrt(b), f32x4.le(b, f32x4.splat(0.25)));
  const reach = v128.bitselect(f32x4.mul(b, f32x4.sub(one, b)), f32x4.sub(d, b), f32x4.le(s, f32x4.splat(0.5)));
  return f32x4.add(b, f32x4.mul(two, reach));
}
@inline
function lightOf(c: v128): f32 {
  return <f32>0.3 * f32x4.extract_lane(c, 0) + <f32>0.59 * f32x4.extract_lane(c, 1) + <f32>0.11 * f32x4.extract_lane(c, 2);
}
@inline
function leastOf(c: v128): f32 {
  return min<f32>(f32x4.extract_lane(c, 0), min<f32>(f32x4.extract_lane(c, 1), f32x4.extract_lane(c, 2)));
}
@inline
function mostOf(c: v128): f32 {
  return max<f32>(f32x4.extract_lane(c, 0), max<f32>(f32x4.extract_lane(c, 1), f32x4.extract_lane(c, 2)));
}
/** The colour made as light as `light`, drawn in where it would leave the range. */
function lit(c: v128, light: f32): v128 {
  c = f32x4.add(c, f32x4.splat(light - lightOf(c)));
  const least = leastOf(c);
  const most = mostOf(c);
  const l = f32x4.splat(light);
  if (least < 0) c = f32x4.add(l, f32x4.mul(f32x4.sub(c, l), f32x4.splat(light / (light - least))));
  if (most > 1) c = f32x4.add(l, f32x4.mul(f32x4.sub(c, l), f32x4.splat((1 - light) / (most - light))));
  return c;
}
function strong(c: v128, much: f32): v128 {
  const least = leastOf(c);
  const range: f32 = mostOf(c) - least;
  return range > 0 ? f32x4.mul(f32x4.sub(c, f32x4.splat(least)), f32x4.splat(much / range)) : f32x4.splat(0);
}
/** What a colour `s` makes of a colour `b` under it. The last four take cyan, magenta and yellow as one colour, and black as a grey. */
function blended(b: v128, s: v128, mode: i32): v128 {
  const one = f32x4.splat(1);
  const zero = f32x4.splat(0);
  switch (mode) {
    case Mode.Screen:
      return screened(b, s);
    case Mode.Overlay:
      return hard(s, b);
    case Mode.SoftLight:
      return soft(b, s);
    case Mode.HardLight:
      return hard(b, s);
    case Mode.Dodge:
      return v128.andnot(v128.bitselect(one, f32x4.pmin(one, f32x4.div(b, f32x4.sub(one, s))), f32x4.ge(s, one)), f32x4.le(b, zero));
    case Mode.Burn:
      return v128.bitselect(one, v128.andnot(f32x4.sub(one, f32x4.pmin(one, f32x4.div(f32x4.sub(one, b), s))), f32x4.le(s, zero)), f32x4.ge(b, one));
    case Mode.Darken:
      return f32x4.pmin(b, s);
    case Mode.Lighten:
      return f32x4.pmax(b, s);
    case Mode.Difference:
      return f32x4.abs(f32x4.sub(b, s));
    case Mode.Exclusion:
      return f32x4.sub(f32x4.add(b, s), f32x4.mul(f32x4.splat(2), f32x4.mul(b, s)));
  }
  const color =
    mode == Mode.Hue
      ? lit(strong(s, mostOf(b) - leastOf(b)), lightOf(b))
      : mode == Mode.Saturation
        ? lit(strong(b, mostOf(s) - leastOf(s)), lightOf(b))
        : mode == Mode.Color
          ? lit(s, lightOf(b))
          : lit(b, lightOf(s));
  return f32x4.replace_lane(color, 3, f32x4.extract_lane(mode == Mode.Luminosity ? s : b, 3));
}
@inline
function partsOf(pixel: u32): v128 {
  const four = i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(i32x4.splat(pixel)));
  return f32x4.mul(f32x4.convert_i32x4_u(four), f32x4.splat(<f32>(1 / 255)));
}
@inline
function pixelOf(parts: v128): u32 {
  const four = i32x4.trunc_sat_f32x4_u(f32x4.add(f32x4.mul(parts, f32x4.splat(255)), f32x4.splat(0.5)));
  const words = i16x8.narrow_i32x4_u(four, four);
  return i32x4.extract_lane(i8x16.narrow_i16x8_u(words, words), 0);
}
/** As `layRow`, in a blend mode. `papered`: white shines through where the page is not covered, and is no part of what the art blends with. */
function blendRow(to: usize, veil: usize, from: usize, see: usize, cover: usize, n: i32, alpha: i32, mine: u32, mode: i32, papered: bool): void {
  const one = f32x4.splat(1);
  const none = f32x4.splat(0);
  let share = f32x4.splat(<f32>alpha / 256);
  for (let i: usize = 0; i < <usize>n << 2; i += 4) {
    if (cover) {
      const c = load<u8>(cover + (i >> 2));
      if (c == 0) continue;
      share = f32x4.splat((<f32>c * <f32>alpha) / 65280);
    }
    let s = partsOf(load<u32>(from + i));
    let a = one;
    if (see) {
      const own = load<u32>(see + i);
      if (own == 0) continue;
      a = partsOf(own);
      s = v128.bitselect(f32x4.pmin(one, f32x4.div(s, a)), none, f32x4.gt(a, none));
    }
    a = f32x4.mul(a, share);
    const was = load<u32>(to + i);
    const d = partsOf(was);
    let under = one;
    let b = d;
    if (veil) {
      under = partsOf(load<u32>(veil + i));
      const own = papered ? f32x4.pmax(none, f32x4.sub(f32x4.add(d, under), one)) : d;
      b = v128.bitselect(f32x4.pmin(one, f32x4.div(own, under)), none, f32x4.gt(under, none));
    }
    const bare = f32x4.sub(one, under);
    const color = f32x4.add(f32x4.mul(bare, s), f32x4.mul(under, blended(b, s, mode)));
    const out = pixelOf(f32x4.add(f32x4.mul(f32x4.sub(one, a), d), f32x4.mul(a, color)));
    store<u32>(to + i, was ^ ((was ^ out) & mine));
    if (!veil) continue;
    const old = load<u32>(veil + i);
    store<u32>(veil + i, old ^ ((old ^ pixelOf(f32x4.add(a, f32x4.mul(f32x4.sub(one, a), under)))) & mine));
  }
}

/**
 * As `blendRow`, for the mode most art blends in. With colours that are multiplied by their cover all of its sum comes down to
 * d * (1 - a + s), and where the page is not covered itself also s * (1 - under).
 */
function multiplyRow(to: usize, veil: usize, from: usize, see: usize, cover: usize, n: i32, alpha: i32, mine: u32, papered: bool): void {
  const own = i32x4.splat(mine);
  const full = i8x16.splat(-1);
  let share = i32x4.splat(alpha);
  while (n > 0) {
    const few = n < 4;
    const step: usize = few ? 4 : 16;
    const four: u32 = !cover ? 1 : few ? load<u8>(cover) : load<u32>(cover);
    const a = !see ? full : few ? v128.load32_zero(see) : v128.load(see);
    if (four && v128.any_true(a)) {
      if (cover) share = few ? i32x4.splat(shareAt(cover, alpha)) : sharesOf(cover, alpha);
      const l = lowOf(share);
      const h = highOf(share);
      const s = few ? v128.load32_zero(from) : v128.load(from);
      const d = few ? v128.load32_zero(to) : v128.load(to);
      const ink = i8x16.sub_sat_u(a, s);
      const left = v128.not(i8x16.narrow_i16x8_u(times(i16x8.extend_low_i8x16_u(ink), l), times(i16x8.extend_high_i8x16_u(ink), h)));
      let color = product(d, left);
      if (veil) {
        const under = few ? v128.load32_zero(veil) : v128.load(veil);
        const shown = i8x16.narrow_i16x8_u(times(i16x8.extend_low_i8x16_u(a), l), times(i16x8.extend_high_i8x16_u(a), h));
        const more = v128.bitselect(i8x16.add_sat_u(shown, product(under, v128.not(shown))), under, own);
        if (few) v128.store32_lane(veil, more, 0);
        else v128.store(veil, more);
        if (!papered) {
          const bare = i8x16.narrow_i16x8_u(times(i16x8.extend_low_i8x16_u(s), l), times(i16x8.extend_high_i8x16_u(s), h));
          color = i8x16.add_sat_u(color, product(bare, v128.not(under)));
        }
      }
      const out = v128.bitselect(color, d, own);
      if (few) v128.store32_lane(to, out, 0);
      else v128.store(to, out);
    }
    to += step;
    from += step;
    if (cover) cover += step >> 2;
    if (see) see += step;
    if (veil) veil += step;
    n -= few ? 1 : 4;
  }
}
/** Each of sixteen bytes times another, where 255 is all of it. */
@inline
function product(a: v128, b: v128): v128 {
  return i8x16.narrow_i16x8_u(
    by255(i16x8.extend_low_i8x16_u(a), i16x8.extend_low_i8x16_u(b)),
    by255(i16x8.extend_high_i8x16_u(a), i16x8.extend_high_i8x16_u(b)),
  );
}

// ---- what is laid down: a colour, a blend between colours, a picture ----

const enum Source {
  Solid,
  Linear,
  Radial,
  Smooth,
  Hard,
  Layer,
}
/** A blend between colours is looked up in so many steps. */
const STEPS: f32 = 1023;

/** The steps of a blend for `n` pixels from (x, y) on, by where they lie in the blend's own space. */
function blendColors(source: i32, at: usize, x: i32, y: i32, n: i32, to: usize, see: usize): void {
  const cx = <f64>x + 0.5;
  const cy = <f64>y + 0.5;
  const du = load<f64>(at);
  const dv = load<f64>(at, 8);
  const fu = load<f64>(at, 48);
  const fv = load<f64>(at, 56);
  const u0 = du * cx + load<f64>(at, 16) * cy + load<f64>(at, 32) - fu;
  const v0 = dv * cx + load<f64>(at, 24) * cy + load<f64>(at, 40) - fv;
  const colors = <usize>load<u32>(at, 64);
  const veils = <usize>load<u32>(at, 68);
  const ramp = f32x4(0, 1, 2, 3);
  let u = f32x4.add(f32x4.splat(<f32>u0), f32x4.mul(ramp, f32x4.splat(<f32>du)));
  let v = f32x4.add(f32x4.splat(<f32>v0), f32x4.mul(ramp, f32x4.splat(<f32>dv)));
  const stepU = f32x4.splat(<f32>(du * 4));
  const stepV = f32x4.splat(<f32>(dv * 4));
  let a: f32 = 1 - <f32>(fu * fu + fv * fv);
  // With its highlight on the edge of the circle or outside it, a blend opens like a cone and leaves the rest bare.
  const cone = a < <f32>1e-3;
  if (cone && a > <f32>-1e-3) a = 0;
  const over = f32x4.splat(1 / a);
  const none = f32x4.splat(0);
  const steps = f32x4.splat(STEPS);
  for (let i = 0; i < n; i += 4) {
    let t = u;
    let open = i32x4.splat(-1);
    if (source == Source.Radial) {
      const b = f32x4.add(f32x4.mul(u, f32x4.splat(<f32>fu)), f32x4.mul(v, f32x4.splat(<f32>fv)));
      const q = f32x4.add(f32x4.mul(u, u), f32x4.mul(v, v));
      const root = f32x4.add(f32x4.mul(b, b), f32x4.mul(f32x4.splat(a), q));
      if (cone) {
        // Of two circles through a point the larger lies on top.
        open = v128.and(f32x4.lt(b, none), f32x4.ge(root, none));
        t = f32x4.div(q, f32x4.neg(f32x4.add(f32x4.sqrt(root), b)));
        if (a == 0) t = f32x4.div(q, f32x4.mul(b, f32x4.splat(-2)));
      } else t = f32x4.mul(f32x4.add(b, f32x4.sqrt(root)), over);
    }
    const step = i32x4.trunc_sat_f32x4_u(f32x4.add(f32x4.mul(f32x4.pmin(f32x4.pmax(t, none), f32x4.splat(1)), steps), f32x4.splat(0.5)));
    const s0 = <usize>i32x4.extract_lane(step, 0) << 2;
    const s1 = <usize>i32x4.extract_lane(step, 1) << 2;
    const s2 = <usize>i32x4.extract_lane(step, 2) << 2;
    const s3 = <usize>i32x4.extract_lane(step, 3) << 2;
    const p = <usize>i << 2;
    const color = i32x4(load<u32>(colors + s0), load<u32>(colors + s1), load<u32>(colors + s2), load<u32>(colors + s3));
    v128.store(to + p, v128.and(color, open));
    if (veils) v128.store(see + p, v128.and(i32x4(load<u32>(veils + s0), load<u32>(veils + s1), load<u32>(veils + s2), load<u32>(veils + s3)), open));
    u = f32x4.add(u, stepU);
    v = f32x4.add(v, stepV);
  }
}

/** So much of the way round `size`, never below zero. */
@inline
function wrapped(v: i32, size: i32): i32 {
  v %= size;
  return v < 0 ? v + size : v;
}
/**
 * `n` pixels of a picture from (x, y) on. It has a column and a row more than it says, a copy of the last ones, or
 * of the first where it `repeats`, so that there is always a next pixel to blend with. `see`: where its veil goes, if it has one.
 */
function pictureRow(source: i32, at: usize, x: i32, y: i32, n: i32, to: usize, see: usize): void {
  const from = <usize>load<u32>(at, 64);
  const veil = <usize>load<u32>(at, 68) - from;
  const cx = <f64>x + 0.5;
  const cy = <f64>y + 0.5;
  const wide = load<i32>(at, 72);
  const tall = load<i32>(at, 76);
  const repeats = load<i32>(at, 80) != 0;
  const line = <usize>(wide + 1) << 2;
  const back: f64 = source == Source.Smooth ? 0.5 : 0;
  let u0 = load<f64>(at) * cx + load<f64>(at, 16) * cy + load<f64>(at, 32) - back;
  let v0 = load<f64>(at, 8) * cx + load<f64>(at, 24) * cy + load<f64>(at, 40) - back;
  if (repeats) {
    u0 -= Math.floor(u0 / wide) * wide;
    v0 -= Math.floor(v0 / tall) * tall;
  }
  let u = <i32>(u0 * 65536);
  let v = <i32>(v0 * 65536);
  const du = <i32>(load<f64>(at) * 65536);
  const dv = <i32>(load<f64>(at, 8) * 65536);
  const sizeU = wide << 16;
  const sizeV = tall << 16;
  if (source == Source.Hard) {
    for (let i = 0; i < n; i++, u += du, v += dv, to += 4) {
      const p = from + <usize>(min(max(v, 0), sizeV - 1) >> 16) * line + (<usize>(min(max(u, 0), sizeU - 1) >> 16) << 2);
      store<u32>(to, load<u32>(p));
      if (!see) continue;
      store<u32>(see, load<u32>(p + veil));
      see += 4;
    }
    return;
  }
  const lastU = sizeU - 65536;
  const lastV = sizeV - 65536;
  for (let i = 0; i < n; i++, u += du, v += dv, to += 4) {
    const pu = repeats ? wrapped(u, sizeU) : min(max(u, 0), lastU);
    const pv = repeats ? wrapped(v, sizeV) : min(max(v, 0), lastV);
    const p = from + <usize>(pv >> 16) * line + (<usize>(pu >> 16) << 2);
    const right = i16x8.splat(<i16>((pu >> 9) & 127));
    const down = i16x8.splat(<i16>((pv >> 9) & 127));
    if (see) {
      const cover = blendedAt(p + veil, line, right, down);
      v128.store32_lane(see, cover, 0);
      see += 4;
      // The colours are multiplied by it, and so nothing there either.
      if (!i32x4.extract_lane(cover, 0)) {
        store<u32>(to, 0);
        continue;
      }
    }
    v128.store32_lane(to, blendedAt(p, line, right, down), 0);
  }
}
/** The pixel between that at `p`, the next one and the two below them. */
@inline
function blendedAt(p: usize, line: usize, right: v128, down: v128): v128 {
  const near = i16x8.splat(64);
  const all = i16x8.splat(128);
  const two = i16x8.shr_u(i16x8.add(i16x8.add(i16x8.mul(v128.load8x8_u(p), i16x8.sub(all, down)), i16x8.mul(v128.load8x8_u(p + line), down)), near), 7);
  const one = i16x8.shr_u(i16x8.add(i16x8.add(i16x8.mul(two, i16x8.sub(all, right)), i16x8.mul(i64x2.shuffle(two, two, 1, 1), right)), near), 7);
  return i8x16.narrow_i16x8_u(one, one);
}

/**
 * A picture that stands upright on the page takes the same steps across in every row, and its rows serve several rows of
 * the page. So each is stretched to the width of the page once, in 128ths of a level, and of two of them comes a row of
 * pixels. These tell which rows of the picture are ready, and where.
 */
let upper: usize = 0;
let lower: usize = 0;
let upperRow: i32 = -1;
let lowerRow: i32 = -1;

/** `n` pixels of the row of a picture at `from`: `u` and `du` are 65536ths of a sample. */
function stretch(from: usize, u: i32, du: i32, last: i32, n: i32, to: usize): void {
  const flip = i64x2(-1, 0);
  const past = i16x8(129, 129, 129, 129, 0, 0, 0, 0);
  for (let i = 0; i < n; i += 2, to += 16) {
    const p = min(max(u, 0), last);
    const q = min(max(u + du, 0), last);
    u += du * 2;
    // The part of the pixel itself, and in the upper half that of the next one.
    const a = i16x8.mul(v128.load8x8_u(from + (<usize>(p >> 16) << 2)), i16x8.add(v128.xor(i16x8.splat(<i16>((p >> 9) & 127)), flip), past));
    const b = i16x8.mul(v128.load8x8_u(from + (<usize>(q >> 16) << 2)), i16x8.add(v128.xor(i16x8.splat(<i16>((q >> 9) & 127)), flip), past));
    v128.store(to, i16x8.add(i64x2.shuffle(a, b, 0, 2), i64x2.shuffle(a, b, 1, 3)));
  }
}
/** `n` pixels between two stretched rows, `down` of 128 parts of the way to the second. */
function betweenRows(a: usize, b: usize, down: i32, n: i32, to: usize): void {
  const near = i16x8.splat(64);
  const part = i16x8.splat(<i16>(down << 8));
  const rest = i16x8.splat(<i16>((128 - down) << 8));
  for (let i = 0; i < n; i += 4, a += 32, b += 32, to += 16) {
    let low = v128.load(a);
    let high = v128.load(a, 16);
    if (down) {
      low = i16x8.add(i16x8.q15mulr_sat_s(low, rest), i16x8.q15mulr_sat_s(v128.load(b), part));
      high = i16x8.add(i16x8.q15mulr_sat_s(high, rest), i16x8.q15mulr_sat_s(v128.load(b, 16), part));
    }
    const four = i8x16.narrow_i16x8_u(i16x8.shr_u(i16x8.add(low, near), 7), i16x8.shr_u(i16x8.add(high, near), 7));
    if (i + 4 <= n) v128.store(to, four);
    else {
      v128.store32_lane(to, four, 0);
      if (i + 1 < n) v128.store32_lane(to, four, 1, 4);
      if (i + 2 < n) v128.store32_lane(to, four, 2, 8);
    }
  }
}
/**
 * What `pictureRow` gives, for a picture that stands upright: `n` pixels of row `y`, the first `skip` after `left`. Rows are
 * stretched for the `width` pixels from `left` on. `room`: for two of them, of colours and then of the veil.
 */
function uprightRow(at: usize, left: i32, width: i32, y: i32, skip: i32, n: i32, room: usize, to: usize, see: usize): void {
  const from = <usize>load<u32>(at, 64);
  const veil = <usize>load<u32>(at, 68);
  const line = <usize>(load<i32>(at, 72) + 1) << 2;
  const last = (load<i32>(at, 72) - 1) << 16;
  const du = <i32>(load<f64>(at) * 65536);
  const u = <i32>((load<f64>(at) * (<f64>left + 0.5) + load<f64>(at, 32) - 0.5) * 65536);
  const v = min(max(<i32>((load<f64>(at, 24) * (<f64>y + 0.5) + load<f64>(at, 40) - 0.5) * 65536), 0), (load<i32>(at, 76) - 1) << 16);
  const row = v >> 16;
  const size = <usize>(width + 1) << 3;
  if (upperRow < 0) {
    upper = room;
    lower = room + size;
  }
  if (upperRow != row) {
    if (lowerRow == row || upperRow == row + 1) {
      const other = upper;
      upper = lower;
      lower = other;
      const otherRow = upperRow;
      upperRow = lowerRow;
      lowerRow = otherRow;
    }
    if (upperRow != row) {
      upperRow = row;
      stretch(from + <usize>row * line, u, du, last, width, upper);
      if (see) stretch(veil + <usize>row * line, u, du, last, width, upper + size * 2);
    }
  }
  const down = (v >> 9) & 127;
  if (down && lowerRow != row + 1) {
    lowerRow = row + 1;
    stretch(from + <usize>(row + 1) * line, u, du, last, width, lower);
    if (see) stretch(veil + <usize>(row + 1) * line, u, du, last, width, lower + size * 2);
  }
  const first = <usize>skip << 3;
  betweenRows(upper + first, lower + first, down, n, to);
  if (see) betweenRows(upper + size * 2 + first, lower + size * 2 + first, down, n, see);
}

@inline
function fully(cover: usize, n: i32): bool {
  let i = 0;
  for (; i + 16 <= n; i += 16) if (!i8x16.all_true(i8x16.eq(v128.load(cover + i), i8x16.splat(-1)))) return false;
  for (; i < n; i++) if (load<u8>(cover + i) != 255) return false;
  return true;
}

/**
 * Lays a colour, a blend, a picture or a layer over a box of the page. `at` describes it: how the pixels map into its own
 * space (6 numbers), the highlight of a round blend (2), then its colours, their veil or 0, its size and whether it
 * repeats. A layer has the address of its pixel (0, 0) and its stride as its width. A solid colour stands in the
 * place of an address. `mask`: a cover for each pixel, `wide` bytes to a row, or 0. `alpha`: of 256. `veil`: that of the page,
 * or 0. `work`: room for ten rows with 8 pixels more each.
 */
export function fill(source: i32, at: usize, x0: i32, y0: i32, x1: i32, y1: i32, mask: usize, wide: i32, alpha: i32, mine: u32, mode: i32, veil: usize, papered: bool, work: usize): void {
  const colors = <usize>load<u32>(at, 64);
  const veils = <usize>load<u32>(at, 68);
  const seen = work + (<usize>(x1 - x0 + 4) << 2);
  if (source == Source.Solid) for (let p = work, stop = work + (<usize>(x1 - x0) << 2); p < stop; p += 4) store<u32>(p, <u32>colors);
  const straight = !veils && alpha >= 256 && mode == Mode.Normal && !veil && mine == 0xffffffff && (source == Source.Smooth || source == Source.Hard);
  const upright = source == Source.Smooth && load<f64>(at, 8) == 0 && load<f64>(at, 16) == 0 && !load<i32>(at, 80);
  const left = max(x0, minX);
  const width = min(x1, maxX) - left;
  upperRow = lowerRow = -1;
  for (let y = max(y0, minY); y < min(y1, maxY); y++) {
    let l = firstOf(y, x0);
    let n = lastOf(y, x1) - l;
    let cover: usize = 0;
    if (mask) {
      // What the mask shuts out at both ends need not be worked out.
      for (; n >= 16 && !v128.any_true(v128.load(mask + <usize>y * wide + l)); n -= 16) l += 16;
      cover = mask + <usize>y * wide + l;
      while (n >= 16 && !v128.any_true(v128.load(cover + n - 16))) n -= 16;
      if (n > 0 && fully(cover, n)) cover = 0;
    }
    if (n <= 0) continue;
    const to = place(l, y);
    let from = work;
    let see: usize = veils ? seen : 0;
    if (source == Source.Linear || source == Source.Radial) blendColors(source, at, l, y, n, from, see);
    else if (source == Source.Layer) {
      const offset = (<usize>y * load<u32>(at, 72) + l) << 2;
      from = colors + offset;
      if (veils) see = veils + offset;
    } else if (source != Source.Solid) {
      const all = straight && !cover;
      if (upright) uprightRow(at, left, width, y, l - left, n, seen + (<usize>(x1 - x0 + 4) << 2), all ? to : from, see);
      else pictureRow(source, at, l, y, n, all ? to : from, see);
      if (all) continue;
    }
    const over: usize = veil ? veil + (to - page) : 0;
    if (mode == Mode.Normal) layRow(to, over, from, see, cover, n, alpha, mine);
    else if (mode == Mode.Multiply) multiplyRow(to, over, from, see, cover, n, alpha, mine, papered);
    else blendRow(to, over, from, see, cover, n, alpha, mine, mode, papered);
  }
}

// ---- groups: what was there is kept, the art is painted over it, and then the two are mixed ----

/** Keeps a box of the page at `to`, `across` pixels to a row. With a mask only what it does not leave alone: where it is fully open nothing is needed. */
export function keep(to: usize, stride: i32, x0: i32, y0: i32, x1: i32, y1: i32, mask: usize, wide: i32): void {
  for (let y = max(y0, minY); y < min(y1, maxY); y++) {
    const l = firstOf(y, x0);
    const n = lastOf(y, x1) - l;
    if (n <= 0) continue;
    const from = place(l, y);
    const at = to + (<usize>(y * stride + l) << 2);
    if (!mask) {
      memory.copy(at, from, <usize>n << 2);
      continue;
    }
    const cover = mask + <usize>y * wide + l;
    let i = 0;
    for (; i + 16 <= n; i += 16) {
      if (!i8x16.all_true(i8x16.eq(v128.load(cover + i), i8x16.splat(-1)))) memory.copy(at + (<usize>i << 2), from + (<usize>i << 2), 64);
    }
    memory.copy(at + (<usize>i << 2), from + (<usize>i << 2), <usize>(n - i) << 2);
  }
}
/** Mixes a box of the page with what was kept: as much of the new as the mask lets through, times `alpha` of 256. */
export function fade(kept: usize, stride: i32, x0: i32, y0: i32, x1: i32, y1: i32, mask: usize, wide: i32, alpha: i32): void {
  let share = i32x4.splat(alpha);
  for (let y = max(y0, minY); y < min(y1, maxY); y++) {
    const l = firstOf(y, x0);
    const n = lastOf(y, x1) - l;
    let to = place(l, y);
    let from = kept + (<usize>(y * stride + l) << 2);
    let cover = mask + <usize>y * wide + l;
    let i = 0;
    for (; i + 4 <= n; i += 4, to += 16, from += 16, cover += 4) {
      if (mask) {
        if (alpha >= 256 && load<u32>(cover) == 0xffffffff) continue;
        share = sharesOf(cover, alpha);
      }
      v128.store(to, mixFour(v128.load(from), v128.load(to), lowOf(share), highOf(share)));
    }
    for (; i < n; i++, to += 4, from += 4, cover++) store<u32>(to, mix(load<u32>(from), load<u32>(to), mask ? shareAt(cover, alpha) : alpha));
  }
}
/**
 * Puts an object of a knockout group on the page. `painted` is the object over what lay `under` the group, and the mask is
 * its shape: there it takes the place of all the group painted before.
 */
export function knock(painted: usize, stride: i32, under: usize, below: i32, x0: i32, y0: i32, x1: i32, y1: i32, mask: usize, wide: i32): void {
  const all = i16x8.splat(256);
  for (let y = max(y0, minY); y < min(y1, maxY); y++) {
    const l = firstOf(y, x0);
    let n = lastOf(y, x1) - l;
    let to = place(l, y);
    let from = painted + (<usize>(y * stride + l) << 2);
    let was = under + (<usize>(y * below + l) << 2);
    let cover = mask + <usize>y * wide + l;
    while (n > 0) {
      const few = n < 4;
      const four: u32 = few ? load<u8>(cover) : load<u32>(cover);
      // Where the object is not, it left what was there as it was.
      if (four) {
        const left = few ? i32x4.splat(shareAt(cover, 256)) : sharesOf(cover, 256);
        const over = few ? v128.load32_zero(from) : v128.load(from);
        const before = few ? v128.load32_zero(to) : v128.load(to);
        const away = few ? v128.load32_zero(was) : v128.load(was);
        const l = i16x8.sub(all, lowOf(left));
        const h = i16x8.sub(all, highOf(left));
        const low = i16x8.sub(i16x8.add(i16x8.extend_low_i8x16_u(over), times(i16x8.extend_low_i8x16_u(before), l)), times(i16x8.extend_low_i8x16_u(away), l));
        const high = i16x8.sub(i16x8.add(i16x8.extend_high_i8x16_u(over), times(i16x8.extend_high_i8x16_u(before), h)), times(i16x8.extend_high_i8x16_u(away), h));
        const out = i8x16.narrow_i16x8_u(low, high);
        if (few) v128.store32_lane(to, out, 0);
        else v128.store(to, out);
      }
      const step: usize = few ? 4 : 16;
      to += step;
      from += step;
      was += step;
      cover += step >> 2;
      n -= few ? 1 : 4;
    }
  }
}

/**
 * Turns the art of a mask into how far it opens each pixel. The black ink is added to each other ink, as the PDF standard
 * has it: rich black closes a mask for good.
 */
export function openMask(mask: usize, wide: i32, x0: i32, y0: i32, x1: i32, y1: i32, inverted: bool): void {
  const turn: u32 = inverted ? 255 : 0;
  for (let y = y0; y < y1; y++) {
    let was: u32 = 0xffffffff;
    let light: u32 = 255;
    for (let x = x0; x < x1; x++) {
      const at = place(x, y);
      const pixel = load<u32>(at);
      if (pixel == was) {
        // Sixteen alike come out alike.
        const all = i32x4.splat(pixel);
        const line = mask + <usize>y * wide;
        while (x + 16 <= x1) {
          const next = place(x, y);
          const off = v128.or(
            v128.or(v128.xor(v128.load(next), all), v128.xor(v128.load(next, 16), all)),
            v128.or(v128.xor(v128.load(next, 32), all), v128.xor(v128.load(next, 48), all)),
          );
          if (v128.any_true(off)) break;
          v128.store(line + x, i8x16.splat(<i8>(light ^ turn)));
          x += 16;
        }
        if (x >= x1) break;
        if (load<u32>(place(x, y)) != was) {
          x--;
          continue;
        }
      } else {
        was = pixel;
        const black = 255 - (pixel >>> 24);
        const c = max<i32>(0, (pixel & 255) - black);
        const m = max<i32>(0, ((pixel >>> 8) & 255) - black);
        const k = max<i32>(0, ((pixel >>> 16) & 255) - black);
        light = (77 * c + 151 * m + 28 * k + 128) >> 8;
      }
      store<u8>(mask + <usize>y * wide + x, <u8>(light ^ turn));
    }
  }
}
/** For each row of a mask the first pixel that it lets through and the one after the last, within those of the page. */
export function rowsOf(mask: usize, wide: i32, x0: i32, y0: i32, x1: i32, y1: i32, to: usize): void {
  for (let y = y0; y < y1; y++) {
    const line = mask + <usize>y * wide;
    let l = firstOf(y, x0);
    let r = lastOf(y, x1);
    while (l + 8 <= r && load<u64>(line + l) == 0) l += 8;
    while (l < r && load<u8>(line + l) == 0) l++;
    while (l + 8 <= r && load<u64>(line + r - 8) == 0) r -= 8;
    while (l < r && load<u8>(line + r - 1) == 0) r--;
    store<i32>(to + (<usize>y << 3), l);
    store<i32>(to + (<usize>y << 3), r, 4);
  }
}

// ---- pictures as the file has them, to pixels of ink ----

@inline
function by255(a: v128, b: v128): v128 {
  const v = i16x8.add(i16x8.mul(a, b), i16x8.splat(128));
  return i16x8.shr_u(i16x8.add(v, i16x8.shr_u(v, 8)), 8);
}
/**
 * `n` samples of `channels` bytes each: one of a tint of the colour `full`, three of light, four of ink. `step` bytes
 * lead from one to the next. `opaque`, when not 0, tells how opaque each is, `every` bytes apart; what they are then goes to `see`,
 * and the colours are multiplied by it. `plain`: the page is of screen colours, which four inks are turned into the plain way.
 */
export function pictureRowIn(from: usize, step: i32, channels: i32, n: i32, full: u32, plain: bool, opaque: usize, every: i32, to: usize, see: usize): void {
  const most = i16x8.splat(255);
  const missing = i16x8.sub(most, i16x8.extend_low_i8x16_u(i32x4.splat(full)));
  for (; n > 0; n--, from += step, to += 4) {
    let color: v128;
    if (channels == 1) color = i16x8.sub(most, by255(missing, i16x8.splat(255 - <i16>load<u8>(from))));
    else if (channels == 3) color = i16x8.extend_low_i8x16_u(i32x4.splat(<u32>load<u8>(from) | (<u32>load<u8>(from, 1) << 8) | (<u32>load<u8>(from, 2) << 16) | 0xff000000));
    else {
      color = i16x8.extend_low_i8x16_u(i32x4.splat(~load<u32>(from)));
      if (plain) color = i16x8.replace_lane(by255(color, i16x8.splat(255 - <i16>load<u8>(from, 3))), 3, 255);
    }
    if (opaque) {
      const a = load<u8>(opaque);
      opaque += every;
      color = by255(color, i16x8.splat(<i16>a));
      store<u32>(see, <u32>a * 0x01010101);
      see += 4;
    }
    v128.store32_lane(to, i8x16.narrow_i16x8_u(color, color), 0);
  }
}

// ---- meshes ----

const SLACK: f64 = 1e-3;
/**
 * How far a patch reaches past its own sides, in pixels: as far as a side may lie from its curve. Two patches
 * can cut a side they share in different places, and what lies behind must not show between them.
 */
const REACH: f64 = 0.25;
/** Pixels past a side go on in the colours of the triangle, for no more than this part of its height. */
const FARTHEST: f64 = 0.25;
/** The sides of a triangle that are sides of its patch: across from its first corner, its second and its third. */
const ACROSS_A: u32 = 1;
const ACROSS_B: u32 = 2;
const ACROSS_C: u32 = 4;
const HALF: f64 = 0.5 + 1e-9;
const CELL: usize = 7 * 8;

/** Places in the numbers a patch's grid is worked out from: see `Work` in `src/mesh.ts`. */
const SIDES: usize = 24 * 8;
const VALUES: usize = SIDES + 129 * 8 * 8;
const SLOPES: usize = VALUES + 20 * 8;

/** Works out the corners of the grid. `sloped`: the colours run by their slopes, else straight. */
export function fillGrid(work: usize, grid: usize, n: u32, sloped: bool, additive: bool): void {
  const one = f64x2.splat(1);
  const zero = f64x2.splat(0);
  const full = f64x2.splat(255);
  const p0 = v128.load(work);
  const p1 = v128.load(work + 48);
  const p2 = v128.load(work + 96);
  const p3 = v128.load(work + 144);
  for (let j: u32 = 0; j <= n; j++) {
    const v = <f64>j / <f64>n;
    const t2 = v * v;
    const t3 = v * v * v;
    const end = sloped ? 3 * t2 - 2 * t3 : v;
    const v0 = f64x2.splat(1 - end);
    const v1 = f64x2.splat(end);
    const v2 = f64x2.splat(t3 - 2 * t2 + v);
    const v3 = f64x2.splat(t3 - t2);
    const up = f64x2.splat(v);
    const down = f64x2.splat(1 - v);
    const sideRow = work + SIDES + (<usize>j << 6);
    const left = v128.load(sideRow, 32);
    const right = v128.load(sideRow, 48);
    // What stays the same along the row: two channels side by side, then the fifth.
    let a0 = zero, a1 = zero, a2 = zero, a3 = zero;
    let b0 = zero, b1 = zero, b2 = zero, b3 = zero;
    let c0 = zero, c1 = zero, c2 = zero, c3 = zero;
    for (let pair: usize = 0; pair < 3; pair++) {
      const at = work + VALUES + pair * 16;
      const s = work + SLOPES + pair * 16;
      let k0 = f64x2.add(f64x2.mul(v0, v128.load(at)), f64x2.mul(v1, v128.load(at, 120)));
      let k1 = f64x2.add(f64x2.mul(v0, v128.load(at, 40)), f64x2.mul(v1, v128.load(at, 80)));
      let k2 = zero;
      let k3 = zero;
      if (sloped) {
        k0 = f64x2.add(k0, f64x2.add(f64x2.mul(v2, v128.load(s, 240)), f64x2.mul(v3, v128.load(s, 280))));
        k1 = f64x2.add(k1, f64x2.add(f64x2.mul(v2, v128.load(s, 80)), f64x2.mul(v3, v128.load(s, 120))));
        k2 = f64x2.add(f64x2.add(f64x2.mul(v0, v128.load(s)), f64x2.mul(v1, v128.load(s, 160))), f64x2.add(f64x2.mul(v2, v128.load(s, 320)), f64x2.mul(v3, v128.load(s, 440))));
        k3 = f64x2.add(f64x2.add(f64x2.mul(v0, v128.load(s, 40)), f64x2.mul(v1, v128.load(s, 200))), f64x2.add(f64x2.mul(v2, v128.load(s, 360)), f64x2.mul(v3, v128.load(s, 400))));
      }
      if (pair == 0) {
        a0 = k0, a1 = k1, a2 = k2, a3 = k3;
      } else if (pair == 1) {
        b0 = k0, b1 = k1, b2 = k2, b3 = k3;
      } else {
        c0 = k0, c1 = k1, c2 = k2, c3 = k3;
      }
    }
    for (let i: u32 = 0; i <= n; i++, grid += CELL) {
      const u = <f64>i / <f64>n;
      const across = f64x2.splat(u);
      const back = f64x2.splat(1 - u);
      const side = work + SIDES + (<usize>i << 6);
      const flat = f64x2.add(
        f64x2.mul(down, f64x2.add(f64x2.mul(back, p0), f64x2.mul(across, p1))),
        f64x2.mul(up, f64x2.add(f64x2.mul(back, p3), f64x2.mul(across, p2))),
      );
      const curved = f64x2.add(
        f64x2.add(f64x2.add(f64x2.mul(down, v128.load(side)), f64x2.mul(up, v128.load(side, 16))), f64x2.mul(back, left)),
        f64x2.mul(across, right),
      );
      v128.store(grid, f64x2.sub(curved, flat));
      const s2 = u * u;
      const s3 = u * u * u;
      const e = sloped ? 3 * s2 - 2 * s3 : u;
      const u0 = f64x2.splat(1 - e);
      const u1 = f64x2.splat(e);
      const u2 = f64x2.splat(s3 - 2 * s2 + u);
      const u3 = f64x2.splat(s3 - s2);
      let ab = f64x2.add(f64x2.add(f64x2.mul(u0, a0), f64x2.mul(u1, a1)), f64x2.add(f64x2.mul(u2, a2), f64x2.mul(u3, a3)));
      let cd = f64x2.add(f64x2.add(f64x2.mul(u0, b0), f64x2.mul(u1, b1)), f64x2.add(f64x2.mul(u2, b2), f64x2.mul(u3, b3)));
      const ef = f64x2.add(f64x2.add(f64x2.mul(u0, c0), f64x2.mul(u1, c1)), f64x2.add(f64x2.mul(u2, c2), f64x2.mul(u3, c3)));
      if (!additive) {
        ab = f64x2.sub(one, ab);
        cd = f64x2.sub(one, cd);
      }
      v128.store(grid, f64x2.mul(full, ab), 16);
      v128.store(grid, f64x2.mul(full, cd), 32);
      store<f64>(grid, 255 * f64x2.extract_lane(ef, 0), 48);
    }
  }
}

let whites: usize = 0;
let whiteCount: usize = 0;
/**
 * Paints the triangles of a patch cut into `n` by `n` pieces, whose corners lie at `grid`: x, y, four
 * colours and how opaque. `always`: bits that every pixel has set. `veil`: takes how opaque each pixel is, by
 * which its colours are then multiplied, or 0 where all are solid. `list`: `count` more pages, and
 * veils among them, on which a solid patch is white.
 */
export function paintGrid(grid: usize, n: u32, always: u32, veil: usize, list: usize, count: usize): void {
  whites = list;
  whiteCount = count;
  const row = <usize>(n + 1) * CELL;
  for (let j: u32 = 0; j < n; j++) {
    for (let i: u32 = 0; i < n; i++) {
      const a = grid + <usize>j * row + <usize>i * CELL;
      triangle(a, a + CELL, a + row, always, veil, (i ? 0 : ACROSS_B) | (j ? 0 : ACROSS_C));
      triangle(a + CELL, a + row + CELL, a + row, always, veil, (j + 1 < n ? 0 : ACROSS_A) | (i + 1 < n ? 0 : ACROSS_C));
    }
  }
}

/** The part of a triangle's height over a side `x`, `y` that `REACH` is, for a triangle of twice the area `area`. */
@inline
function reachOver(x: f64, y: f64, area: f64): f64 {
  return min(FARTHEST, (REACH * Math.sqrt(x * x + y * y)) / Math.abs(area));
}

function triangle(a: usize, b: usize, c: usize, always: u32, veil: usize, rim: u32): void {
  const ax = load<f64>(a);
  const ay = load<f64>(a, 8);
  const bx = load<f64>(b) - ax;
  const by = load<f64>(b, 8) - ay;
  const cx = load<f64>(c) - ax;
  const cy = load<f64>(c, 8) - ay;
  const area = bx * cy - cx * by;
  if (area < 1e-9 && area > -1e-9) return;
  // How far below zero the weight of each corner may go, and how far above one: past a tip no farther than past a side.
  let slackA = -SLACK;
  let slackB = -SLACK;
  let slackC = -SLACK;
  let mostA: f64 = 1;
  let mostB: f64 = 1;
  let mostC: f64 = 1;
  if (rim) {
    const overA = reachOver(cx - bx, cy - by, area);
    const overB = reachOver(cx, cy, area);
    const overC = reachOver(bx, by, area);
    if (rim & ACROSS_A) slackA = -overA;
    if (rim & ACROSS_B) slackB = -overB;
    if (rim & ACROSS_C) slackC = -overC;
    mostA += overA;
    mostB += overB;
    mostC += overC;
  }
  const left = max(minX, i32(Math.floor(ax + min(0, min(bx, cx)) - 0.5)));
  const right = min(maxX - 1, i32(Math.ceil(ax + max(0, max(bx, cx)) - 0.5)));
  const x0 = <f64>left + 0.5 - ax;
  const x1 = <f64>right + 0.5 - ax;
  const above: f64 = min(0, min(by, cy));
  const below: f64 = max(0, max(by, cy));
  const hair = rim ? REACH : (below - above) * 2 * SLACK + 1e-9;
  let y0 = max(minY, i32(Math.ceil(ay + above - 0.5 - hair)));
  let y1 = min(maxY - 1, i32(Math.floor(ay + below - 0.5 + hair)));
  if (rows) {
    while (y0 <= y1 && (load<i32>(rows + (y0 << 3)) > right || load<i32>(rows + (y0 << 3), 4) <= left)) y0++;
    while (y0 <= y1 && (load<i32>(rows + (y1 << 3)) > right || load<i32>(rows + (y1 << 3), 4) <= left)) y1--;
  }
  if (y1 < y0 || x1 < x0) return;
  const share = 1 / area;
  const stepB = cy * share;
  const stepC = -by * share;
  const stepA = -stepB - stepC;
  const perA = 1 / stepA;
  const perB = 1 / stepB;
  const perC = 1 / stepC;
  const downB = -cx * share;
  const downC = bx * share;
  // Every value runs on evenly: from corner a, so much for a pixel to the right and so much for one down.
  const a01 = v128.load(a, 16);
  const a23 = v128.load(a, 32);
  const a4 = load<f64>(a, 48);
  const b01 = f64x2.sub(v128.load(b, 16), a01);
  const b23 = f64x2.sub(v128.load(b, 32), a23);
  const b4 = load<f64>(b, 48) - a4;
  const e01 = f64x2.sub(v128.load(c, 16), a01);
  const e23 = f64x2.sub(v128.load(c, 32), a23);
  const e4 = load<f64>(c, 48) - a4;
  const alongB = f64x2.splat(stepB);
  const alongC = f64x2.splat(stepC);
  const d01 = f64x2.add(f64x2.mul(alongB, b01), f64x2.mul(alongC, e01));
  const d23 = f64x2.add(f64x2.mul(alongB, b23), f64x2.mul(alongC, e23));
  const d4 = stepB * b4 + stepC * e4;
  const half = f64x2.splat(HALF);
  const full = f64x2.splat(255 + HALF);
  const solid = a4 >= 255 && b4 >= 0 && e4 >= 0;
  const over: usize = veil ? veil - page : 0;
  for (let y = y0; y <= y1; y++) {
    const py = <f64>y + 0.5 - ay;
    const rowB = downB * py;
    const rowC = downC * py;
    // The stretch of the row where all three weights are high enough, measured from corner a.
    let low = x0;
    let high = x1;
    const rowA = 1 - rowB - rowC;
    const atA = (slackA - rowA) * perA;
    if (stepA > 0) low = max(low, atA);
    else if (stepA < 0) high = min(high, atA);
    else if (rowA < slackA) continue;
    const atB = (slackB - rowB) * perB;
    if (stepB > 0) low = max(low, atB);
    else if (stepB < 0) high = min(high, atB);
    else if (rowB < slackB) continue;
    const atC = (slackC - rowC) * perC;
    if (stepC > 0) low = max(low, atC);
    else if (stepC < 0) high = min(high, atC);
    else if (rowC < slackC) continue;
    if (rim) {
      if (stepA > 0) high = min(high, (mostA - rowA) * perA);
      else if (stepA < 0) low = max(low, (mostA - rowA) * perA);
      if (stepB > 0) high = min(high, (mostB - rowB) * perB);
      else if (stepB < 0) low = max(low, (mostB - rowB) * perB);
      if (stepC > 0) high = min(high, (mostC - rowC) * perC);
      else if (stepC < 0) low = max(low, (mostC - rowC) * perC);
    }
    let x = i32(Math.ceil(low + ax - 0.5 - 1e-9));
    let end = i32(Math.floor(high + ax - 0.5)) + 1;
    x = firstOf(y, x);
    end = lastOf(y, end);
    if (end <= x) continue;
    if (solid) {
      if (veil) memory.fill(place(x, y) + over, 0xff, <usize>(end - x) << 2);
      for (let i: usize = 0; i < whiteCount; i++) memory.fill(place(x, y) - page + load<u32>(whites + (i << 2)), 0xff, <usize>(end - x) << 2);
    }
    const px = <f64>x + 0.5 - ax;
    const wb = rowB + px * stepB;
    const wc = rowC + px * stepC;
    const shareB = f64x2.splat(wb);
    const shareC = f64x2.splat(wc);
    // Half a level more, as whole numbers are cut off below.
    let c01 = f64x2.add(f64x2.add(f64x2.add(a01, f64x2.mul(shareB, b01)), f64x2.mul(shareC, e01)), half);
    let c23 = f64x2.add(f64x2.add(f64x2.add(a23, f64x2.mul(shareB, b23)), f64x2.mul(shareC, e23)), half);
    let c4 = a4 + wb * b4 + wc * e4 + HALF;
    for (let at = place(x, y), stop = place(end, y); at < stop; at += 4) {
      let l01 = c01;
      let l23 = c23;
      if (veil && !solid) {
        const seen = f64x2.splat(min(255, max(0, c4)) / 255);
        // Past a side a colour can run over the full amount, and no colour may be more than how opaque it is.
        l01 = f64x2.mul(f64x2.min(c01, full), seen);
        l23 = f64x2.mul(f64x2.min(c23, full), seen);
        store<u32>(at + over, <u32>min(255, max(0, i32(c4))) * 0x01010101);
      }
      // Four levels side by side; packing them into bytes also holds them between 0 and 255.
      const four = i8x16.shuffle(i32x4.trunc_sat_f64x2_s_zero(l01), i32x4.trunc_sat_f64x2_s_zero(l23), 0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23);
      const inks: u32 = i32x4.extract_lane(i8x16.narrow_i16x8_u(i16x8.narrow_i32x4_s(four, four), four), 0);
      store<u32>(at, inks | always);
      c01 = f64x2.add(c01, d01);
      c23 = f64x2.add(c23, d23);
      c4 += d4;
    }
  }
}

// ---- ink to screen colours ----

/** How many bytes further the next step of an ink lies in the colour table, which has 17 of each: `TABLE_SIZE` in `src/color.ts`. */
const M_STEP: usize = 17 * 4;
const Y_STEP: usize = M_STEP * 17;
const K_STEP: usize = Y_STEP * 17;

/** Between two entries of the table, both ends of a step of cyan at once. */
@inline
function between(a: v128, b: v128, part: v128): v128 {
  return i16x8.add(a, i16x8.q15mulr_sat_s(i16x8.sub(b, a), part));
}
@inline
function pairAt(at: usize): v128 {
  return i16x8.shl(v128.load8x8_u(at), 7);
}
/** The table's colour at `at`, blended towards the next step of each ink by its share there: red, green, blue and full cover. */
@inline
function colorAt(at: usize, c: v128, m: v128, y: v128, k: v128): u32 {
  const none = between(pairAt(at), pairAt(at + K_STEP), k);
  const magenta = between(pairAt(at + M_STEP), pairAt(at + M_STEP + K_STEP), k);
  const yellow = between(pairAt(at + Y_STEP), pairAt(at + Y_STEP + K_STEP), k);
  const both = between(pairAt(at + Y_STEP + M_STEP), pairAt(at + Y_STEP + M_STEP + K_STEP), k);
  const ends = between(between(none, yellow, y), between(magenta, both, y), m);
  const color = between(ends, i64x2.shuffle(ends, ends, 1, 1), c);
  const bytes = i16x8.shr_u(i16x8.add(color, i16x8.splat(64)), 7);
  return i32x4.extract_lane(i8x16.narrow_i16x8_u(bytes, bytes), 0) | 0xff000000;
}

/** Steps of each ink in a table of screen colours. */
const PRESS_STEPS: usize = 17;

/**
 * Blends a table of a profile, numbers in threes, along its last ink, whose `grid` steps lie side by side, at the place `x`, into `left` numbers.
 * `size`: 8 for numbers worked out here, else the bytes of each number of the file.
 */
function along(from: usize, size: i32, grid: u32, x: f64, to: usize, left: u32): void {
  const low = min(<u32>x, grid - 2);
  const part = x - <f64>low;
  let at = from + <usize>low * 3 * size;
  const next = 3 * size;
  const pace = <usize>grid * next;
  for (const end = to + (<usize>left << 3); to < end; to += 24, at += pace) {
    for (let c = 0; c < 3; c++) {
      const a = numberAt(at + c * size, size);
      const b = numberAt(at + c * size + next, size);
      store<f64>(to + (c << 3), a * (1 - part) + b * part);
    }
  }
}
@inline
function numberAt(at: usize, size: i32): f64 {
  if (size == 8) return load<f64>(at);
  return size == 1 ? <f64>load<u8>(at) / 255 : <f64>bswap<u16>(load<u16>(at)) / 65535;
}
/** A curve of a profile at `v`. */
function curved(curve: usize, length: u32, v: f64): f64 {
  const x = max<f64>(0, min<f64>(1, v)) * <f64>(length - 1);
  const i = min(<u32>x, length - 2);
  const at = curve + (<usize>i << 2);
  const low = <f64>load<f32>(at);
  return low + (<f64>load<f32>(at, 4) - low) * (x - <f64>i);
}
@inline
function cubed(f: f64): f64 {
  return f > 6.0 / 29 ? f * f * f : 3 * (6.0 / 29) * (6.0 / 29) * (f - 4.0 / 29);
}
/** Light as a whole level of the screen. `levels`: the light at which each of 257 begins, then the level at each of 4096 steps of light. */
@inline
function levelOf(levels: usize, light: f64): u32 {
  if (!(light > 0)) return 0;
  if (light >= 1) return 255;
  let level: u32 = load<u8>(levels + <usize>(light * 4096), 257 * 8);
  while (light >= load<f64>(levels + (<usize>level << 3), 8)) level++;
  return level;
}
/** The screen colour of what a table of a profile gives. `stretch` and `black` as in `icc.ts`. */
function pressColor(three: usize, curves: usize, length: u32, levels: usize, stretch: f64, black: f64): u32 {
  const next = <usize>length << 2;
  const l = curved(curves, length, load<f64>(three)) * 100 * stretch;
  const a = curved(curves + next, length, load<f64>(three, 8)) * 255 * stretch - 128;
  const b = curved(curves + 2 * next, length, load<f64>(three, 16)) * 255 * stretch - 128;
  const f = (l + 16) / 116;
  const share = 1 / (1 - black);
  const x = (cubed(f + a / 500) - black) * share * 0.9642;
  const y = (cubed(f) - black) * share;
  const z = (cubed(f - b / 200) - black) * share * 0.8249;
  const red = levelOf(levels, 3.1338561 * x - 1.6168667 * y - 0.4906146 * z);
  const green = levelOf(levels, -0.9787684 * x + 1.9161415 * y + 0.033454 * z);
  const blue = levelOf(levels, 0.0719453 * x - 0.2289914 * y + 1.4052427 * z);
  return 0xff000000 | (blue << 16) | (green << 8) | red;
}
/**
 * Works out the screen colours of 17 even steps of each of four inks from the table of a profile, whose numbers lie at
 * `cells` in the file's own order, cyan slowest. It is blended along one ink after the other, so what neighbours share is
 * worked out once. `places`: where the steps of each ink lie in the table. `work`: room for what is left on the way.
 */
export function pressTable(
  cells: usize,
  size: i32,
  grid: u32,
  places: usize,
  curves: usize,
  length: u32,
  levels: usize,
  stretch: f64,
  black: f64,
  work: usize,
  to: usize,
): void {
  const line = grid * 3;
  const plane = line * grid;
  const cube = plane * grid;
  const second = work + (<usize>cube << 3);
  const third = second + (<usize>plane << 3);
  const last = third + (<usize>line << 3);
  const ink = PRESS_STEPS << 3;
  for (let k: usize = 0; k < ink; k += 8) {
    along(cells, size, grid, load<f64>(places + 3 * ink + k), work, cube);
    for (let y: usize = 0; y < ink; y += 8) {
      along(work, 8, grid, load<f64>(places + 2 * ink + y), second, plane);
      for (let m: usize = 0; m < ink; m += 8) {
        along(second, 8, grid, load<f64>(places + ink + m), third, line);
        for (let c: usize = 0; c < ink; c += 8, to += 4) {
          along(third, 8, grid, load<f64>(places + c), last, 3);
          store<u32>(to, pressColor(last, curves, length, levels, stretch, black));
        }
      }
    }
  }
}

/** What `show` needs beside the table: for each of 256 amounts its share of the way to the next step (2 bytes), how far into the table that step of each ink lies (4 bytes), and the last colours. */
const PARTS: usize = 256 * 2;
const KNOWN: usize = PARTS + 4 * 256 * 4;
/** So many colours are remembered. */
const PLACES = 12;
let table: usize = 0;
let looks: usize = 0;

/** Gets ready to show the inks of a press: `colors` is its table, `work` room for 37376 bytes. */
export function useColors(colors: usize, work: usize): void {
  table = colors;
  looks = work;
  for (let v: u32 = 0; v < 256; v++) {
    const step = min<u32>((v * 16) / 255, 15);
    store<u16>(work + (<usize>v << 1), <u16>(((v * 16 - step * 255) * 32767 + 127) / 255));
    let pace: u32 = 4;
    for (let c: usize = 0; c < 4; c++, pace *= 17) store<u32>(work + PARTS + ((c * 256 + v) << 2), step * pace);
  }
  memory.fill(work + KNOWN, 0, 8 << PLACES);
}
/** The colour of four amounts of ink in a byte each, cyan lowest, from those remembered or from the table. */
@inline
function colorOf(ink: u32): u32 {
  const known = looks + KNOWN + (<usize>((ink * 0x9e3779b1) >>> (32 - PLACES)) << 3);
  if (load<u32>(known) == ink && load<u32>(known, 4)) return load<u32>(known, 4);
  const c: usize = ink & 255;
  const m: usize = (ink >> 8) & 255;
  const y: usize = (ink >> 16) & 255;
  const k: usize = ink >>> 24;
  const steps = looks + PARTS;
  const at = table + load<u32>(steps + (c << 2)) + load<u32>(steps + (m << 2), 1024) + load<u32>(steps + (y << 2), 2048) + load<u32>(steps + (k << 2), 3072);
  const color = colorAt(
    at,
    v128.load16_splat(looks + (c << 1)),
    v128.load16_splat(looks + (m << 1)),
    v128.load16_splat(looks + (y << 1)),
    v128.load16_splat(looks + (k << 1)),
  );
  store<u32>(known, ink);
  store<u32>(known, color, 4);
  return color;
}
/** A box of the page in screen colours, at the same places of a picture at `to`. `shown`: which inks to show, a byte of 255 or 0 for each. */
export function show(to: usize, x0: i32, y0: i32, x1: i32, y1: i32, shown: u32): void {
  for (let y = y0; y < y1; y++) showRow(place(x0, y), to + <usize>y * pitch + (<usize>x0 << 2), <usize>(x1 - x0) << 2, shown);
}
function showRow(from: usize, to: usize, end: usize, shown: u32): void {
  let i: usize = 0;
  while (i < end) {
    // Neighbours are mostly alike: what they share is looked up once, and looked for four at a time.
    const pixel = load<u32>(from + i);
    const color = colorOf(~pixel & shown);
    const alike = i32x4.splat(pixel);
    do {
      store<u32>(to + i, color);
      i += 4;
      while (i + 16 <= end && !v128.any_true(v128.xor(v128.load(from + i), alike))) {
        v128.store(to + i, i32x4.splat(color));
        i += 16;
      }
    } while (i < end && load<u32>(from + i) == pixel);
  }
}

/** The colour of four amounts from 0 to 1. */
function colorOfParts(ink: v128): u32 {
  const x = f32x4.mul(f32x4.min(f32x4.max(ink, f32x4.splat(0)), f32x4.splat(1)), f32x4.splat(16));
  const low = f32x4.min(f32x4.floor(x), f32x4.splat(15));
  const parts = i32x4.trunc_sat_f32x4_u(f32x4.mul(f32x4.sub(x, low), f32x4.splat(32767)));
  const step = i32x4.trunc_sat_f32x4_u(low);
  const at = ((<usize>i32x4.extract_lane(step, 3) * 17 + i32x4.extract_lane(step, 2)) * 17 + i32x4.extract_lane(step, 1)) * 17 + i32x4.extract_lane(step, 0);
  return colorAt(
    table + (at << 2),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 0)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 1)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 2)),
    i16x8.splat(<i16>i32x4.extract_lane(parts, 3)),
  );
}
/** What is above the ink limit in orange to red, and the rest in pale grey. */
function overLimit(color: u32, total: f32, limit: f32): u32 {
  if (total <= limit) {
    const grey = <u32>((<f32>(color & 255) * 0.3 + <f32>((color >> 8) & 255) * 0.59 + <f32>((color >> 16) & 255) * 0.11) * 0.45 + 255 * 0.55 + 0.5);
    return 0xff000000 | (grey << 16) | (grey << 8) | grey;
  }
  const t = min<f32>(1, (total - limit) / 40);
  const over = t * t * (3 - 2 * t);
  return 0xff000000 | (levelAt(0.1, 0.16, over) << 16) | (levelAt(0.62, 0.07, over) << 8) | levelAt(1, 0.87, over);
}
function levelAt(from: f32, to: f32, part: f32): u32 {
  return <u32>((from + (to - from) * part) * 255 + 0.5);
}
/** How many pixels from an offset on have no named ink, of `n` at most. The first of the pages holds the press inks. */
function unnamed(pages: usize, count: i32, at: usize, n: i32): i32 {
  for (let p = 1; p < count; p++) {
    const from = <usize>load<u32>(pages + (<usize>p << 2)) + at;
    let i = 0;
    while (i + 4 <= n && i32x4.all_true(i32x4.eq(v128.load(from + (<usize>i << 2)), i32x4.splat(-1)))) i += 4;
    while (i < n && load<u32>(from + (<usize>i << 2)) == 0xffffffff) i++;
    n = i;
  }
  return n;
}
/** Whether the pixels at an offset of every page are those at another. */
@inline
function alike(pages: usize, count: i32, a: usize, b: usize): bool {
  for (let p = 0; p < count; p++) {
    const at = <usize>load<u32>(pages + (<usize>p << 2));
    if (load<u32>(at + a) != load<u32>(at + b)) return false;
  }
  return true;
}
/**
 * As `show`, for pages of named inks beside the first and for an ink limit in percent, or 0. `pages`: the address of
 * each of the `count` pages. `names`: four numbers for each named ink, the press inks it looks like, three to a page.
 */
export function showNamed(pages: usize, count: i32, stride: i32, to: usize, x0: i32, y0: i32, x1: i32, y1: i32, shown: u32, names: usize, limit: f32): void {
  const on = i32x4.ne(v128.and(i32x4.splat(shown), i32x4(255, 0xff00, 0xff0000, 0xff000000)), i32x4.splat(0));
  const one = f32x4.splat(1);
  for (let y = y0; y < y1; y++) {
    let color: u32 = 0;
    let known = false;
    for (let x = x0; x < x1; x++) {
      const at = <usize>(y * stride + x) << 2;
      const bare = limit > 0 ? 0 : unnamed(pages, count, at, x1 - x);
      if (bare) {
        showRow(<usize>load<u32>(pages) + at, to + at, <usize>bare << 2, shown);
        x += bare - 1;
        known = false;
        continue;
      }
      if (known && alike(pages, count, at, at - 4)) {
        store<u32>(to + at, color);
        continue;
      }
      known = true;
      let ink = f32x4.sub(one, partsOf(load<u32>(<usize>load<u32>(pages) + at)));
      let total: f32 = f32x4.extract_lane(ink, 0) + f32x4.extract_lane(ink, 1) + f32x4.extract_lane(ink, 2) + f32x4.extract_lane(ink, 3);
      ink = v128.and(ink, on);
      let left = f32x4.sub(one, ink);
      for (let p = 1; p < count; p++) {
        const pixel = load<u32>(<usize>load<u32>(pages + (<usize>p << 2)) + at);
        if (pixel == 0xffffffff) continue;
        const named = f32x4.sub(one, partsOf(pixel));
        const look = names + <usize>(p - 1) * 48;
        total += f32x4.extract_lane(named, 0) + f32x4.extract_lane(named, 1) + f32x4.extract_lane(named, 2);
        left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look), f32x4.splat(f32x4.extract_lane(named, 0)))));
        left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look + 16), f32x4.splat(f32x4.extract_lane(named, 1)))));
        left = f32x4.mul(left, f32x4.sub(one, f32x4.mul(v128.load(look + 32), f32x4.splat(f32x4.extract_lane(named, 2)))));
      }
      color = colorOfParts(f32x4.sub(one, left));
      if (limit > 0) color = overLimit(color, total * 100, limit);
      store<u32>(to + at, color);
    }
  }
}
/** The four inks of a pixel together, 0 to 1020. */
@inline
function inksOf(pixel: u32): u32 {
  return 1020 - (pixel & 255) - ((pixel >> 8) & 255) - ((pixel >> 16) & 255) - (pixel >>> 24);
}
/**
 * Counts the pixels of finished pages by their total ink in whole percent, in the numbers at `totals`, and puts the
 * box of all that is not paper at `box`: the first and the last column, then the first and the last row.
 */
export function countInk(pages: usize, count: i32, width: i32, height: i32, totals: usize, box: usize): void {
  let least = width;
  let most = -1;
  let first = -1;
  let last = -1;
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const start = x;
      const at = <usize>(y * width + x) << 2;
      let sum: u32 = 0;
      for (let p = 0; p < count; p++) sum += inksOf(load<u32>(<usize>load<u32>(pages + (<usize>p << 2)) + at));
      for (x++; x < width && alike(pages, count, at, <usize>(y * width + x) << 2); x++);
      const slot = totals + (<usize>((sum * 200 + 255) / 510) << 2);
      store<u32>(slot, load<u32>(slot) + (x - start));
      if (!sum) continue;
      least = min(least, start);
      most = max(most, x - 1);
      if (first < 0) first = y;
      last = y;
    }
  }
  store<i32>(box, least);
  store<i32>(box, most, 4);
  store<i32>(box, first, 8);
  store<i32>(box, last, 12);
}
