/**
 * Live text as shapes. Illustrator keeps the number of every letter in its font, after ligatures
 * and joined scripts have been worked out, and where each one stands. With the shapes that the
 * design brings along (`ownfonts.ts`), or else with the font's file, the text is drawn from its
 * outlines, and nothing has to be set again.
 */
import type { FontFile } from './fontfile.js';
import { textsOf, type OwnFont } from './ownfonts.js';
import { BASELINE } from './textdoc.js';
import { CLOSE, CURVE, LINE, MOVE, mapPoint, withLine, type Geometry, type Outline, type PathNode, type Scene, type TextRun } from './scene.js';

/** The shapes that draw a run, in order. */
export type Traced = ReadonlyMap<TextRun, readonly PathNode[]>;
export interface TracedText {
  runs: Traced;
  /** Text objects with a run that has no shapes and that a browser cannot set as the design has it. */
  rough: number;
  /** Fonts, by their place in `Scene.fonts`, with a run that has no shapes. */
  untraced: ReadonlySet<number>;
}

/**
 * Letter numbers only mean something in the edition of the font they were written for. They are
 * trusted when the file and the font name the same edition, or when every one of them is the plain
 * letter of its character here too.
 */
function trusted(run: TextRun, font: FontFile, version: string | undefined): boolean {
  const { ids, chars } = run.glyphs!;
  if (ids.some((id) => id >= font.count)) return false;
  const plain = (id: number, i: number) => !!chars?.[i] && font.glyph(chars[i]!) === id;
  if (ids.every(plain)) return true;
  if (!version || version !== font.version) return false;
  // Small capitals the font does not have are its capitals made smaller, and the file does not say how small.
  return !run.smallCaps || !ids.some((id, i) => !!chars?.[i] && chars[i] !== chars[i]!.toUpperCase() && font.glyph(chars[i]!.toUpperCase()) === id);
}

/** Where each letter of a run stands along its baseline. A file that keeps only the width of the run leaves it to the font. */
function placesOf({ glyphs, size, width, tracking = 0 }: TextRun, font: FontFile | OwnFont): readonly number[] {
  const { ids, chars, xs } = glyphs!;
  if (xs) return xs;
  const own = ids.map((id) => font.advance(id) * size + tracking);
  const spare = width === undefined ? 0 : width - own.reduce((sum, w) => sum + w, 0);
  const isGap = (i: number) => chars?.[i] === ' ' && i < ids.length - 1;
  const gaps = ids.filter((_, i) => isGap(i)).length;
  let x = 0;
  return own.map((advance, i) => {
    const at = x;
    x += advance + (gaps ? (isGap(i) ? spare / gaps : 0) : spare / ids.length);
    return at;
  });
}

function trace(run: TextRun, font: FontFile | OwnFont, geometry: Geometry): PathNode[] {
  const { size, rules = [], fill, fillOverprint, stroke } = run;
  const { ids, chars, ys, upright } = run.glyphs!;
  // The font has a letter of its own for this mark, unless it is the plain one after all.
  const m = upright && font.glyph(chars![0]!) !== ids[0] ? upright : run.matrix;
  const lower = run.centred ? (font.standing - BASELINE) * size : 0;
  const start = () => ({ from: geometry.verbCount, coords: geometry.coordCount });
  const finish = (begun: ReturnType<typeof start>): Outline[] => [{ ...begun, to: geometry.verbCount }];
  const letters = start();
  const places = placesOf(run, font);
  const [first, past] = run.part ?? [0, ids.length];
  // Written straight into the geometry: a page can have a million points.
  const [a, b, c, d] = [m[0] * size, m[1] * size, m[2] * size, m[3] * size];
  for (let i = first; i < Math.min(past, ids.length); i++) {
    const id = ids[i]!;
    const x = places[i]! - (run.centred ? (font.advance(id) * size) / 2 : 0);
    const y = (ys?.[i] ?? 0) - lower;
    const e = m[0] * x + m[2] * y + m[4];
    const f = m[1] * x + m[3] * y + m[5];
    for (const s of font.outline(id)) {
      const verb = s[0];
      if (verb === CLOSE) geometry.add(CLOSE);
      else if (verb === CURVE)
        geometry.add(
          CURVE,
          a * s[1]! + c * s[2]! + e,
          b * s[1]! + d * s[2]! + f,
          a * s[3]! + c * s[4]! + e,
          b * s[3]! + d * s[4]! + f,
          a * s[5]! + c * s[6]! + e,
          b * s[5]! + d * s[6]! + f,
        );
      else geometry.add(verb, a * s[1]! + c * s[2]! + e, b * s[1]! + d * s[2]! + f);
    }
  }
  const node = (outlines: Outline[]): PathNode => ({
    type: 'path',
    outlines,
    evenOdd: false,
    bounds: geometry.bounds(outlines),
    opacity: 1,
    blend: 'source-over',
    fillOverprint,
    ...(fill && { fill }),
  });
  // Lines and letters may run round opposite ways, so where they cross they would open a hole in one shape.
  const drawn = [node(finish(letters))];
  if (fill && rules.length) {
    const lines = start();
    for (const { from, to, thickness, top = (font.small * size) / 2 + thickness / 2 } of rules) {
      geometry.add(MOVE, ...mapPoint(m, from, top));
      geometry.add(LINE, ...mapPoint(m, to, top));
      geometry.add(LINE, ...mapPoint(m, to, top - thickness));
      geometry.add(LINE, ...mapPoint(m, from, top - thickness));
      geometry.add(CLOSE);
    }
    drawn.push(node(finish(lines)));
  }
  if (stroke) {
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const { fill: _, ...line } = drawn[0]!;
    const scaled = { ...stroke, width: stroke.width * scale, dash: stroke.dash.map((d) => d * scale), dashOffset: stroke.dashOffset * scale };
    drawn.push({ ...line, bounds: withLine(line.bounds, scaled), stroke: scaled });
  }
  return drawn.filter(({ fill, stroke }) => fill || stroke);
}

/**
 * Turns the text of a scene into shapes where its letters are at hand: `own` are the fonts the
 * design brings along, `files` those given for it, both in the order of `Scene.fonts`.
 */
export function traceText(scene: Scene, files: readonly (FontFile | undefined)[], own: readonly (OwnFont | undefined)[] = []): TracedText {
  const runs = new Map<TextRun, PathNode[]>();
  const untraced = new Set<number>();
  let rough = 0;
  for (const text of textsOf(scene.layers.flatMap((layer) => layer.nodes))) {
    let whole = true;
    for (const run of text.runs) {
      const [file, brought] = [files[run.font], own[run.font]];
      const held = brought?.held(run);
      const font = held ? brought : file && run.glyphs && trusted(run, file, scene.fonts[run.font]!.version) ? file : undefined;
      const { verbCount, coordCount } = scene.geometry;
      try {
        if (font) {
          runs.set(run, trace(held ? { ...run, glyphs: held } : run, font, scene.geometry));
          continue;
        }
      } catch {
        // A damaged letter: the browser's own text takes over.
        Object.assign(scene.geometry, { verbCount, coordCount });
      }
      untraced.add(run.font);
      if (run.rough) whole = false;
    }
    if (!whole) rough++;
  }
  return { runs, rough, untraced };
}
