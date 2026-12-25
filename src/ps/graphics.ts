/** The drawing operators, painting into a scene. */
import {
  CLOSE,
  CURVE,
  LINE,
  MOVE,
  emptyBounds,
  include,
  invert,
  boundsThrough,
  mapPoint,
  multiply,
  unite,
  type Bounds,
  type Channels,
  type Matrix,
  type Paint,
  type Stroke,
  type TextRun,
} from '../scene.js';
import { tileOf } from '../pattern.js';
import type { SceneWriter } from './canvas.js';
import { numbersIn, toFunction, type Fn } from './functions.js';
import type { Interpreter } from './interpreter.js';
import { ENTRY, OBJECT, SEGMENT, SLOT, STATE } from './limits.js';
import { Arr, Dict, File, Held, isProc, Name, PsError, Str, type PsValue } from './objects.js';
import { flattened, reversed, strokeOutline } from './outline.js';
import { toneOf } from './meshes.js';
import { cutOut, keyed, masked, rowBytes, stencil, unpack, unweaveMask, weave, type Picture } from './picture.js';
import { readShading } from './shading.js';
import type { Space, Spaces } from './spaces.js';
import { arcCurves, type Clip, type GState, type Lettering, type Segment } from './state.js';
import { addText } from './text.js';
import { addUserPaths } from './userpath.js';

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const MAX_TILES = 2500;
const MAX_PIXELS = 1.2e8;
/** A pen that comes out this much broader one way than the other, and this broad in points, no longer passes for a round one. */
const LOPSIDED = 1.05;
const BROAD = 1;

/** Without a current path. */
const noPath = (): Pick<GState, 'path' | 'letters' | 'box'> => ({ path: [], letters: [], box: undefined });
/** Paper white, as a mask lets all through. */
const white = (): Paint => ({ kind: 'solid', color: [0, 0, 0, 0] });

export function addGraphics(ps: Interpreter, out: SceneWriter, spaces: Spaces): void {
  const on = (name: string, run: () => void) => ps.define(name, run);
  const fresh = (): GState => ({
    ctm: IDENTITY,
    ...noPath(),
    space: spaces.gray,
    values: [0],
    overprint: false,
    width: 1,
    cap: 0,
    join: 0,
    miter: 10,
    dash: [],
    dashOffset: 0,
    flatness: 1,
  });
  let gs = fresh();
  let saved: { state: GState; barrier: boolean }[] = [];
  const painting = () => !gs.hidden;

  const copyOf = (from: Dict): Dict => {
    ps.room.take(OBJECT + ENTRY * (from.map.size + 1));
    const made = new Dict();
    for (const [k, v] of from.map) made.map.set(k, v);
    return made;
  };
  const matrixOf = (v: PsValue): Matrix => {
    const m = numbersIn(v);
    if (m.length !== 6) throw new PsError('typecheck');
    return m as unknown as Matrix;
  };

  // State
  const push = (barrier: boolean) => {
    ps.room.take(STATE);
    saved.push({ state: { ...gs }, barrier });
  };
  on('gsave', () => push(false));
  on('grestore', () => {
    const top = saved.at(-1);
    if (!top) return;
    gs = { ...top.state };
    if (!top.barrier) saved.pop();
  });
  on('grestoreall', () => {
    while (saved.length && !saved.at(-1)!.barrier) saved.pop();
    if (saved.length) gs = { ...saved.at(-1)!.state };
  });
  on('save', () => {
    push(true);
    const token = new Held('savetype');
    token.map.set('level', saved.length).set('memory', ps.save());
    ps.push(token);
  });
  on('restore', () => {
    const token = ps.as(Dict);
    ps.restore(Number(token.get('memory') ?? 1));
    const level = Number(token.get('level') ?? 0);
    const target = saved[level - 1];
    if (!target) return;
    gs = { ...target.state };
    saved.length = level - 1;
  });
  on('gstate', () => ps.push(holdState(new Held('gstatetype'))));
  const states = new WeakMap<Dict, GState>();
  function holdState(d: Dict): Dict {
    ps.room.take(STATE);
    states.set(d, { ...gs });
    return d;
  }
  on('currentgstate', () => ps.push(holdState(ps.as(Dict))));
  on('setgstate', () => {
    const s = states.get(ps.as(Dict));
    if (s) gs = { ...s };
  });
  on('initgraphics', () => (gs = { ...fresh(), hidden: gs.hidden ?? false, ...(gs.font && { font: gs.font }) }));

  const setter = (name: string, key: 'width' | 'cap' | 'join' | 'miter' | 'flatness') => {
    on(`set${name}`, () => void (gs[key] = ps.number()));
    on(`current${name}`, () => ps.push(gs[key]));
  };
  setter('linewidth', 'width');
  setter('linecap', 'cap');
  setter('linejoin', 'join');
  setter('miterlimit', 'miter');
  setter('flat', 'flatness');
  on('setdash', () => {
    gs.dashOffset = ps.number();
    gs.dash = numbersIn(ps.pop());
  });
  on('currentdash', () => ps.push(new Arr([...gs.dash]), gs.dashOffset));
  on('setoverprint', () => void (gs.overprint = ps.bool()));
  on('currentoverprint', () => ps.push(gs.overprint));
  for (const name of [
    'setstrokeadjust',
    'setsmoothness',
    'setblackgeneration',
    'setundercolorremoval',
    'sethalftone',
    'setcolorrendering',
    'setoverprintmode',
    'setalphaisshape',
    'settrapparams',
  ])
    on(name, () => void ps.pop());
  on('settrapzone', () => void Object.assign(gs, noPath()));
  on('sethalftonephase', () => void ps.numbers(2));
  on('currenthalftonephase', () => ps.push(0, 0));
  on('setscreen', () => {
    for (let i = 0; i < 3; i++) ps.pop();
  });
  on('setcolorscreen', () => {
    for (let i = 0; i < 12; i++) ps.pop();
  });
  /** A curve that every ink is put through on its way to the plate is not followed. One that changes nothing is no loss. */
  const transfer = (count: number) => () => {
    const curves = Array.from({ length: count }, () => ps.pop());
    const changes = (curve: PsValue, v: number) => {
      ps.push(v);
      ps.exec(curve);
      return Math.abs(ps.number() - v) > 0.01;
    };
    if (curves.some((curve) => isProc(curve) && curve.items.length && [0, 0.5, 1].some((v) => changes(curve, v)))) out.warn('instruction');
  };
  on('settransfer', transfer(1));
  on('setcolortransfer', transfer(4));
  const none = new Arr([], true);
  on('currentstrokeadjust', () => ps.push(false));
  on('currentsmoothness', () => ps.push(0.02));
  on('currentoverprintmode', () => ps.push(0));
  on('currenttransfer', () => ps.push(none));
  on('currentblackgeneration', () => ps.push(none));
  on('currentundercolorremoval', () => ps.push(none));
  on('currentcolortransfer', () => ps.push(none, none, none, none));
  on('currentscreen', () => ps.push(60, 45, none));
  on('currentcolorscreen', () => ps.push(60, 45, none, 60, 45, none, 60, 45, none, 60, 45, none));
  const about = (...entries: [string, PsValue][]) => {
    const dict = new Dict();
    for (const [key, value] of entries) dict.map.set(key, value);
    return dict;
  };
  on('currenthalftone', () => ps.push(about(['HalftoneType', 1], ['Frequency', 60], ['Angle', 45], ['SpotFunction', none])));
  on('currentcolorrendering', () => ps.push(about(['ColorRenderingType', 1])));
  on('findcolorrendering', () => {
    ps.pop();
    ps.push(new Name('DefaultColorRendering', false), false);
  });

  // Matrices
  const orMatrix = (n: number): [number[], Arr | undefined] => {
    const top = ps.stack.at(-1);
    if (top instanceof Arr) {
      ps.pop();
      return [ps.numbers(n), top];
    }
    return [ps.numbers(n), undefined];
  };
  const change = (n: number, make: (v: number[]) => Matrix) => () => {
    const [v, into] = orMatrix(n);
    const m = make(v);
    if (into) {
      m.forEach((x, i) => into.set(i, x));
      ps.push(into);
    } else gs.ctm = multiply(m, gs.ctm);
  };
  on(
    'translate',
    change(2, ([x, y]) => [1, 0, 0, 1, x!, y!]),
  );
  on(
    'scale',
    change(2, ([x, y]) => [x!, 0, 0, y!, 0, 0]),
  );
  on(
    'rotate',
    change(1, ([a]) => {
      const quarter = a! % 90 === 0;
      const [c, s] = [Math.cos((a! * Math.PI) / 180), Math.sin((a! * Math.PI) / 180)].map((v) => (quarter ? Math.round(v) : v)) as [number, number];
      return [c, s, -s, c, 0, 0];
    }),
  );
  on('concat', () => void (gs.ctm = multiply(matrixOf(ps.pop()), gs.ctm)));
  on('matrix', () => ps.push(new Arr([...IDENTITY])));
  const give = (into: Arr, m: Matrix) => {
    m.forEach((x, i) => into.set(i, x));
    ps.push(into);
  };
  on('identmatrix', () => give(ps.as(Arr), IDENTITY));
  on('defaultmatrix', () => give(ps.as(Arr), IDENTITY));
  on('currentmatrix', () => give(ps.as(Arr), gs.ctm));
  on('initmatrix', () => void (gs.ctm = IDENTITY));
  on('setmatrix', () => void (gs.ctm = matrixOf(ps.pop())));
  on('concatmatrix', () => {
    const into = ps.as(Arr);
    const b = matrixOf(ps.pop());
    give(into, multiply(matrixOf(ps.pop()), b));
  });
  const inverse = (m: Matrix): Matrix => {
    const i = invert(m);
    if (!i) throw new PsError('undefinedresult');
    return i;
  };
  on('invertmatrix', () => {
    const into = ps.as(Arr);
    give(into, inverse(matrixOf(ps.pop())));
  });
  const mapper = (name: string, back: boolean, distance: boolean) =>
    on(name, () => {
      const [[x, y], own] = orMatrix(2);
      const m = own ? matrixOf(own) : gs.ctm;
      const use = back ? inverse(m) : m;
      ps.push(...mapPoint(distance ? [use[0], use[1], use[2], use[3], 0, 0] : use, x!, y!));
    });
  mapper('transform', false, false);
  mapper('itransform', true, false);
  mapper('dtransform', false, true);
  mapper('idtransform', true, true);

  // Paths
  const at = (x: number, y: number) => mapPoint(gs.ctm, x, y);
  const last = (): [number, number] => {
    for (let i = gs.path.length - 1; i >= 0; i--) {
      const s = gs.path[i]!;
      if (s[0] === CLOSE) {
        for (let k = i - 1; k >= 0; k--) if (gs.path[k]![0] === MOVE) return [gs.path[k]![1]!, gs.path[k]![2]!];
      } else return [s[s.length - 2]!, s[s.length - 1]!];
    }
    throw new PsError('nocurrentpoint');
  };
  const here = (): [number, number] => mapPoint(inverse(gs.ctm), ...last());
  // Paths are shared with saved states, so they grow by copy only after a save.
  const append = (segments: readonly Segment[]) => {
    if (saved.some((s) => s.state.path === gs.path)) {
      ps.room.take(SLOT * gs.path.length);
      gs.path = [...gs.path];
    }
    ps.room.take(SEGMENT * segments.length);
    for (const s of segments) gs.path.push(s);
  };
  const add = (...segments: Segment[]) => append(segments);
  /** Moves the current point. A move that nothing was drawn from is replaced, not kept. */
  const moveTo = (x: number, y: number) => {
    if (gs.path.at(-1)?.[0] === MOVE) gs.path = gs.path.slice(0, -1);
    add([MOVE, ...at(x, y)]);
  };
  const line = (x: number, y: number) => {
    last();
    add([LINE, ...at(x, y)]);
  };
  const curve = (v: readonly number[]) => {
    last();
    add([CURVE, ...at(v[0]!, v[1]!), ...at(v[2]!, v[3]!), ...at(v[4]!, v[5]!)]);
  };
  on('newpath', () => void Object.assign(gs, noPath()));
  on('moveto', () => moveTo(...(ps.numbers(2) as [number, number])));
  on('rmoveto', () => {
    const [dx, dy] = ps.numbers(2) as [number, number];
    const [x, y] = here();
    moveTo(x + dx, y + dy);
  });
  on('lineto', () => line(...(ps.numbers(2) as [number, number])));
  on('rlineto', () => {
    const [dx, dy] = ps.numbers(2) as [number, number];
    const [x, y] = here();
    line(x + dx, y + dy);
  });
  on('curveto', () => curve(ps.numbers(6)));
  on('rcurveto', () => {
    const v = ps.numbers(6);
    const [x, y] = here();
    curve(v.map((d, i) => d + (i % 2 ? y : x)));
  });
  on('closepath', () => {
    if (gs.path.length && gs.path.at(-1)![0] !== CLOSE) add([CLOSE]);
  });
  const arc = (clockwise: boolean) => () => {
    const [x, y, r, a, b] = ps.numbers(5) as [number, number, number, number, number];
    let to = b;
    if (clockwise) while (to > a) to -= 360;
    else while (to < a) to += 360;
    const [from, end] = [(a * Math.PI) / 180, (to * Math.PI) / 180];
    const [sx, sy] = [x + r * Math.cos(from), y + r * Math.sin(from)];
    add([gs.path.length ? LINE : MOVE, ...at(sx, sy)]);
    if (end !== from) arcCurves(x, y, r, from, end).forEach(curve);
  };
  on('arc', arc(false));
  on('arcn', arc(true));
  const arcTo = (keep: boolean) => () => {
    const [x1, y1, x2, y2, r] = ps.numbers(5) as [number, number, number, number, number];
    const [x0, y0] = here();
    const [a, b] = [Math.atan2(y0 - y1, x0 - x1), Math.atan2(y2 - y1, x2 - x1)];
    let turn = b - a;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    const reach = r / Math.abs(Math.tan(turn / 2));
    const p1 = [x1 + reach * Math.cos(a), y1 + reach * Math.sin(a)] as const;
    const p2 = [x1 + reach * Math.cos(b), y1 + reach * Math.sin(b)] as const;
    if (!Number.isFinite(reach) || r === 0) line(x1, y1);
    else {
      const side = Math.sign(turn);
      const [cx, cy] = [p1[0] - side * r * Math.sin(a), p1[1] + side * r * Math.cos(a)];
      const from = Math.atan2(p1[1] - cy, p1[0] - cx);
      let to = Math.atan2(p2[1] - cy, p2[0] - cx);
      while (to - from > Math.PI) to -= 2 * Math.PI;
      while (to - from < -Math.PI) to += 2 * Math.PI;
      line(...p1);
      arcCurves(cx, cy, r, from, to).forEach(curve);
    }
    if (keep) ps.push(...p1, ...p2);
  };
  on('arct', arcTo(false));
  on('arcto', arcTo(true));
  on('currentpoint', () => ps.push(...here()));
  const boxPath = (x: number, y: number, w: number, h: number): Segment[] => [
    [MOVE, ...at(x, y)],
    [LINE, ...at(x + w, y)],
    [LINE, ...at(x + w, y + h)],
    [LINE, ...at(x, y + h)],
    [CLOSE],
  ];
  /** The path without the move at its end that nothing was drawn from. */
  const drawn = (path: Segment[]) => (path.length > 1 && path.at(-1)![0] === MOVE ? path.slice(0, -1) : path);
  /** Text in the path is lost, or its size a guess, where an operator needs its outline. */
  const needsOutlines = () => {
    if (gs.letters.length) out.warn('text');
  };
  on('pathbbox', () => {
    if (!gs.path.length) throw new PsError('nocurrentpoint');
    needsOutlines();
    const box = emptyBounds();
    for (const s of gs.letters.length ? [] : drawn(gs.path)) for (let i = 1; i < s.length; i += 2) include(box, s[i]!, s[i + 1]!);
    for (const { body } of gs.letters) unite(box, body);
    // The box is taken on the page. In a space that is turned it is the box around that box.
    ps.push(...boundsThrough(inverse(gs.ctm), gs.box ?? box));
  });
  on('setbbox', () => void (gs.box = boundsThrough(gs.ctm, ps.numbers(4) as Bounds)));
  const remake = (path: Segment[]) => {
    ps.room.take(SEGMENT * path.length);
    gs.path = path;
  };
  on('flattenpath', () => remake(flattened(gs.path)));
  on('reversepath', () => remake(reversed(gs.path)));
  const lineAround = (path: readonly Segment[], ctm = gs.ctm) => strokeOutline(path, gs, inverse(ctm), ctm);
  on('strokepath', () => {
    needsOutlines();
    const outline = lineAround(gs.path);
    Object.assign(gs, noPath());
    remake(outline);
  });
  on('pathforall', () => {
    needsOutlines();
    const procs = [ps.proc(), ps.proc(), ps.proc(), ps.proc()].reverse();
    const back = inverse(gs.ctm);
    const path = gs.path;
    let i = 0;
    ps.loop(() => {
      const s = path[i++];
      if (!s) return false;
      for (let k = 1; k < s.length; k += 2) ps.push(...mapPoint(back, s[k]!, s[k + 1]!));
      ps.exec(procs[s[0]]!);
      return true;
    });
  });

  // Clipping
  /** The part of the page that a path and the text in it fill. */
  const inside = (path: readonly Segment[], evenOdd: boolean, letters: readonly Lettering[]): Clip =>
    letters.length
      ? out.through(
          [
            ...(marks(path) ? [out.shape(out.outline(path), white(), evenOdd)] : []),
            ...letters.map(({ run, bounds }) => out.text({ ...run, fill: white(), fillOverprint: false }, bounds)),
          ],
          gs.clip,
        )
      : out.clip(path, evenOdd, gs.clip);
  const clip = (evenOdd: boolean) => () => {
    gs.clip = inside(drawn(gs.path), evenOdd, gs.letters);
  };
  on('clip', clip(false));
  on('eoclip', clip(true));
  on('initclip', () => void delete gs.clip);
  on('clippath', () => void Object.assign(gs, noPath(), { path: out.clipped(gs.clip) }));
  on('clipsave', () => {
    ps.room.take(OBJECT);
    gs.kept = { clip: gs.clip, before: gs.kept };
  });
  on('cliprestore', () => {
    const { kept } = gs;
    if (!kept) return;
    if (kept.clip) gs.clip = kept.clip;
    else delete gs.clip;
    if (kept.before) gs.kept = kept.before;
    else delete gs.kept;
  });
  const rects = (): Segment[] => {
    const top = ps.stack.at(-1);
    if (top instanceof Arr || top instanceof Str) {
      const v = numbersIn(ps.pop());
      const all: Segment[] = [];
      for (let i = 0; i + 3 < v.length; i += 4) all.push(...boxPath(v[i]!, v[i + 1]!, v[i + 2]!, v[i + 3]!));
      return all;
    }
    return boxPath(...(ps.numbers(4) as [number, number, number, number]));
  };
  on('rectclip', () => {
    gs.clip = out.clip(rects(), false, gs.clip);
    Object.assign(gs, noPath());
  });

  // Colour
  const use = (space: Space, values: number[]) => {
    gs.space = space;
    gs.values = values;
    delete gs.tile;
  };
  const ink = (): Channels => gs.space.toInk(gs.values);
  on('setgray', () => use(spaces.gray, ps.numbers(1)));
  on('setrgbcolor', () => use(spaces.rgb, ps.numbers(3)));
  on('setcmykcolor', () => use(spaces.cmyk, ps.numbers(4)));
  on('sethsbcolor', () => {
    const [h, s, b] = ps.numbers(3) as [number, number, number];
    const f = (n: number) => {
      const k = (n + h * 6) % 6;
      return b - b * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    use(spaces.rgb, [f(5), f(3), f(1)]);
  });
  const sources = new WeakMap<Space, PsValue>();
  on('setcolorspace', () => {
    const v = ps.pop();
    const space = spaces.read(v);
    if (space.kind === 'pattern' || space !== spaces.bySize(space.size)) sources.set(space, v);
    use(space, [...space.start]);
  });
  on('currentcolorspace', () => {
    const names = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' } as Record<number, string>;
    const v = sources.get(gs.space) ?? new Name(names[gs.space.size] ?? 'DeviceGray', false);
    ps.push(v instanceof Arr ? v : new Arr([v]));
  });
  on('setcolor', () => {
    if (ps.stack.at(-1) instanceof Dict) {
      setPattern();
      return;
    }
    gs.values = ps.numbers(gs.space.size);
    delete gs.tile;
  });
  on('currentcolor', () => ps.push(...gs.values));
  const toRgb = (): [number, number, number] => {
    const [c, m, y, k] = ink();
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  };
  on('currentgray', () => {
    const [r, g, b] = toRgb();
    ps.push(0.3 * r + 0.59 * g + 0.11 * b);
  });
  on('currentrgbcolor', () => ps.push(...toRgb()));
  on('currenthsbcolor', () => {
    const [r, g, b] = toRgb();
    const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
    const d = max - min;
    const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    ps.push(h / 6, max ? d / max : 0, max);
  });
  on('currentcmykcolor', () => ps.push(...ink()));

  // Patterns
  on('makepattern', () => {
    const matrix = matrixOf(ps.pop());
    const made = copyOf(ps.as(Dict));
    made.map.set('.matrix', new Arr([...multiply(matrix, gs.ctm)]));
    ps.push(made);
  });
  on('setpattern', () => {
    if (gs.space.kind !== 'pattern') gs.space = { kind: 'pattern', size: 0, start: [], base: gs.space, toInk: () => [0, 0, 0, 0.2] };
    setPattern();
  });
  function setPattern(): void {
    const dict = ps.as(Dict);
    const own = dict.get('.matrix');
    const base = gs.space.base;
    const tint = dict.get('PaintType') === 2 && base ? { space: base, values: ps.numbers(base.size) } : undefined;
    gs.tile = { dict, matrix: own ? matrixOf(own) : gs.ctm, ...(tint && { tint }) };
  }

  // Painting
  const flat = (space: Space, values: readonly number[]): Paint => ({ kind: 'solid', ...toneOf(space, values) });
  const tone = () => toneOf(gs.space, gs.values);
  const solid = () => flat(gs.space, gs.values);
  /** A function dictionary, or a procedure that does the same. */
  const functionOf = (value: PsValue | undefined, outs: number): Fn | undefined =>
    isProc(value)
      ? (input) => {
          ps.push(...input);
          ps.exec(value);
          return ps.numbers(outs);
        }
      : toFunction(value);
  /**
   * Paints a shading over an area, or over all that the clip leaves when there is none.
   * `asPattern`: a shading used as a pattern also paints its background where the blend does not reach.
   */
  const shade = (dict: Dict, ctm: Matrix, area: Clip | undefined, asPattern: boolean) => {
    const spaceValue = dict.get('ColorSpace');
    const space = spaceValue === undefined ? gs.space : spaces.read(spaceValue);
    const box = area?.bounds ?? out.page;
    const shaded = readShading(dict, space, ctm, box, functionOf(dict.get('Function'), space.size));
    if (!shaded) {
      out.warn('shading');
      return;
    }
    const background = asPattern ? numbersIn(dict.get('Background')) : [];
    if (background.length === space.size) {
      out.fillOutline(out.rectangle(box), flat(space, background), false, false, area);
    }
    if (shaded.kind === 'mesh') {
      // An ink for every plate is on those of the press inks here: which others there will be is not known yet.
      if (space.tints?.full().spots?.length === 0) out.warn('named-ink');
      if (space.screen) spaces.screen.add(shaded.patches);
      out.mesh(shaded, gs.overprint, area);
    } else if (shaded.reach) out.fill(shaded.reach.path, shaded.paint, shaded.reach.evenOdd, false, area);
    else out.fillOutline(out.rectangle(box), shaded.paint, false, false, area);
  };
  /** The state in force with some of it changed, and no path yet. */
  const but = (state: Partial<GState> = {}): GState => ({ ...gs, ...noPath(), ...state });
  /** Runs a drawing of its own in a state of its own. */
  const apart = (state: GState, run: () => void) => {
    const [outer, stackBefore, depth] = [gs, saved, ps.dicts.length];
    saved = [];
    gs = state;
    try {
      run();
    } finally {
      gs = outer;
      saved = stackBefore;
      ps.dicts.length = Math.min(ps.dicts.length, depth);
    }
  };
  /** Runs a pattern's own drawing once per tile, so tiles stay sharp at any zoom. Where there are very many, one is kept and laid over and over. */
  const tile = (area: Clip) => {
    const { dict, matrix, tint } = gs.tile!;
    const proc = dict.get('PaintProc');
    if (!isProc(proc)) return;
    const back = invert(matrix);
    const [l, b, r, t] = numbersIn(dict.get('BBox'));
    const [stepX, stepY] = [Math.abs(Number(dict.get('XStep') ?? 0)), Math.abs(Number(dict.get('YStep') ?? 0))];
    if (!back || !stepX || !stepY || l === undefined || b === undefined || r === undefined || t === undefined) return;
    const lay = (ctm: Matrix, within?: Clip) =>
      apart({ ...fresh(), ctm }, () => {
        gs.clip = out.clip(boxPath(l, b, r - l, t - b), false, within);
        if (tint) use(tint.space, tint.values);
        ps.push(dict);
        ps.exec(proc);
      });
    const need = boundsThrough(back, area.bounds);
    const [i0, i1] = [Math.floor((need[0] - r) / stepX), Math.ceil((need[2] - l) / stepX)];
    const [j0, j1] = [Math.floor((need[1] - t) / stepY), Math.ceil((need[3] - b) / stepY)];
    if ((i1 - i0) * (j1 - j0) > MAX_TILES) {
      const cell: Bounds = [l, b, l + stepX, b + stepY];
      // Tiles that reach over each other cannot be kept as one.
      const whole = r - l <= stepX * 1.001 && t - b <= stepY * 1.001;
      const one = whole
        ? tileOf(
            out.aside(cell, () => lay(IDENTITY)),
            cell,
            out.geometry,
          )
        : undefined;
      if (one) out.tiles(one, matrix, area);
      else {
        out.warn('pattern');
        out.fillOutline(out.rectangle(area.bounds), tint ? flat(tint.space, tint.values) : { kind: 'solid', color: [0, 0, 0, 0.2] }, false, false, area);
      }
      return;
    }
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) lay(multiply([1, 0, 0, 1, i * stepX, j * stepY], matrix), area);
  };
  /** Paints the pattern in force over an area: a shading, or tiles. */
  const patterned = (area: Clip) => {
    const { dict, matrix } = gs.tile!;
    if (dict.get('PatternType') !== 2) tile(area);
    else {
      const shading = dict.get('Shading');
      if (shading instanceof Dict) shade(shading, matrix, area, true);
    }
  };
  /** The pen in force, in points, or in a space that is `by` times as large as the page. */
  const pen = (paint: Paint, by = 1): Stroke => {
    const scale = Math.sqrt(Math.abs(turnOf(gs.ctm))) / by;
    return {
      paint,
      width: gs.width * scale,
      cap: gs.cap,
      join: gs.join,
      miter: gs.miter,
      dash: gs.dash.map((d) => d * scale),
      dashOffset: gs.dashOffset * scale,
      overprint: gs.overprint,
    };
  };
  const turnOf = (m: Matrix) => m[0] * m[3] - m[1] * m[2];
  /** True where the page is squeezed so that a line is broader one way than the other: it is then drawn as its outline. */
  const lopsided = (m: Matrix): boolean => {
    const [sum, twice] = [m[0] ** 2 + m[1] ** 2 + m[2] ** 2 + m[3] ** 2, 2 * Math.abs(turnOf(m))];
    // The broadest and the narrowest a unit gets on the page.
    const [far, near] = [Math.sqrt(sum + twice), Math.sqrt(Math.max(0, sum - twice))];
    return twice > 0 && far + near > LOPSIDED * (far - near) && (gs.width * (far + near)) / 2 > BROAD;
  };
  /** A path that only moves the pen leaves no mark. */
  const marks = (path: readonly Segment[]) => path.some((segment) => segment[0] !== MOVE);
  const fill = (path: readonly Segment[], evenOdd: boolean, letters: readonly Lettering[] = []) => {
    if (!painting() || (!letters.length && !marks(path))) return;
    if (gs.tile) {
      patterned(inside(path, evenOdd, letters));
      return;
    }
    if (marks(path)) out.fill(path, solid(), evenOdd, gs.overprint, gs.clip);
    for (const { run, bounds } of letters) out.write({ ...run, fill: solid(), fillOverprint: gs.overprint }, bounds, gs.clip);
  };
  const stroke = (path: readonly Segment[], letters: readonly Lettering[] = [], ctm = gs.ctm) => {
    if (!painting() || (!letters.length && !marks(path))) return;
    if (ctm !== gs.ctm) {
      apart(but({ ctm }), () => stroke(path));
      return;
    }
    if (!letters.length && lopsided(ctm)) {
      const outline = lineAround(path);
      ps.room.take(SEGMENT * outline.length);
      fill(outline, false);
      return;
    }
    const line = ({ run }: Lettering, paint: Paint): TextRun => ({ ...run, fillOverprint: false, stroke: pen(paint, Math.sqrt(Math.abs(turnOf(run.matrix)))) });
    if (gs.tile) {
      const along = marks(path) ? [out.line(out.outline(path), pen(white()))] : [];
      patterned(out.through([...along, ...letters.map((one) => out.text(line(one, white()), one.bounds))], gs.clip));
      return;
    }
    if (marks(path)) out.stroke(path, pen(solid()), gs.clip);
    for (const one of letters) out.write(line(one, solid()), one.bounds, gs.clip);
  };
  const paints = (name: string, run: () => void) =>
    on(name, () => {
      run();
      Object.assign(gs, noPath());
    });
  paints('fill', () => fill(gs.path, false, gs.letters));
  paints('eofill', () => fill(gs.path, true, gs.letters));
  paints('stroke', () => stroke(gs.path, gs.letters));
  on('rectfill', () => fill(rects(), false));
  /** A matrix on top, which only the pen goes through, and what is under it. */
  const forPen = (): Matrix => {
    const top = ps.stack.at(-1);
    const own = top instanceof Arr && !top.exec && top.items.length === 6;
    return own ? multiply(matrixOf(ps.pop()), gs.ctm) : gs.ctm;
  };
  on('rectstroke', () => {
    const ctm = forPen();
    stroke(rects(), [], ctm);
  });
  addUserPaths(ps, {
    apart: (run) => apart(but(), run),
    forPen,
    through: (ctm) => {
      const before = gs.ctm;
      gs.ctm = ctm;
      return before;
    },
    path: () => ({ path: gs.path, back: inverse(gs.ctm) }),
  });
  on('shfill', () => {
    if (painting()) shade(ps.as(Dict), gs.ctm, gs.clip, false);
    else ps.pop();
  });
  on('erasepage', () => undefined);

  // Images
  interface ImageJob {
    width: number;
    height: number;
    bits: number;
    matrix: Matrix;
    sources: PsValue[];
    space: Space;
    decode: number[];
    mask?: 0 | 1;
    /** Pixels of this colour, or in this range of colours, do not show. */
    key?: number[];
    /** A mask of one bit a sample that the picture brings: in its own data (3), before each pixel (1) or between the rows (2). */
    cut?: { kind: 1 | 2 | 3; width: number; height: number; shows: 0 | 1; source: PsValue };
  }
  /** What programs that hand over samples have given ahead of being asked. */
  const begun = new Map<PsValue, PsValue>();
  /** The next stretch of a picture's samples: a file gives up to `most` bytes, a procedure what it returns, and a string itself, time and again. */
  const stretch = (source: PsValue, most: number): Uint8Array | undefined => {
    if (source instanceof File) {
      const part = source.bytes.subarray(source.pos, source.pos + most);
      source.pos += part.length;
      return part;
    }
    let piece = begun.get(source) ?? source;
    if (begun.delete(source)) return piece instanceof Str ? piece.bytes : undefined;
    if (isProc(source)) {
      ps.exec(source);
      piece = ps.pop();
    }
    return piece instanceof Str ? piece.bytes : undefined;
  };
  const collect = (source: PsValue, need: number): Uint8Array | undefined => {
    if (source instanceof File) return stretch(source, need);
    ps.room.take(need);
    const data = new Uint8Array(need);
    for (let n = 0; n < need;) {
      const piece = stretch(source, need - n);
      if (!piece?.length) return n ? data.subarray(0, n) : undefined;
      data.set(piece.subarray(0, need - n), n);
      n += piece.length;
    }
    return data;
  };
  /**
   * A picture that keeps each ink in a stream of its own: each stream is asked in turn for its next stretch,
   * until all rows are there. If the streams end early, only the rows that all of them hold come back.
   */
  const collectPlanes = (sources: readonly PsValue[], row: number, height: number): Uint8Array[] => {
    const size = row * height;
    ps.room.take(size * sources.length);
    const planes = sources.map(() => new Uint8Array(size));
    const got = sources.map(() => 0);
    for (let more = true; more && got.at(-1)! < size;) {
      sources.forEach((source, i) => {
        const have = got[i]!;
        if (have >= size) return;
        const piece = stretch(source, Math.min(row, size - have));
        if (!piece?.length) more = false;
        else {
          planes[i]!.set(piece.subarray(0, size - have), have);
          got[i] = have + piece.length;
        }
      });
    }
    const whole = Math.floor(Math.min(size, ...got) / row) * row;
    return planes.map((plane) => plane.subarray(0, whole));
  };
  const drawImage = (job: ImageJob) => {
    const { width, height, bits, space } = job;
    if (width <= 0 || height <= 0) return;
    if (width * height > MAX_PIXELS) throw new PsError('limitcheck');
    const comps = job.mask === undefined ? space.size : 1;
    const woven = job.sources.length > 1;
    const cut = job.cut;
    let data: Uint8Array | undefined;
    let alpha: Uint8Array | undefined;
    // The rows the data holds: a picture whose data stops early is drawn as far as it goes.
    let rows = height;
    let eight = woven;
    try {
      if (cut && cut.kind !== 3) {
        const maskBytes = cut.kind === 2 ? Math.ceil(cut.width / 8) * cut.height : 0;
        const all = collect(job.sources[0]!, maskBytes + rowBytes(width, bits, comps + (cut.kind === 1 ? 1 : 0)) * height);
        if (all) {
          ps.room.take(width * height * (comps + 1));
          const parts = unweaveMask(all, cut.kind, [width, height, bits, comps], [cut.width, cut.height]);
          data = parts.data;
          alpha = cutOut(parts.mask, cut.width, cut.height, cut.shows, width, height);
          eight = true;
        }
      } else if (!woven) {
        const row = rowBytes(width, bits, comps);
        data = collect(job.sources[0]!, row * height);
        rows = Math.min(height, Math.floor((data?.length ?? 0) / row));
      } else if (job.sources.length === comps) {
        ps.room.take(width * height * comps);
        const row = rowBytes(width, bits, 1);
        const planes = collectPlanes(job.sources, row, height);
        rows = planes[0]!.length / row;
        data = weave(planes, width, rows, bits);
      }
      if (data && rows) {
        if (job.key && !eight) alpha = keyed(data, width, rows, bits, comps, job.key);
        const mask = cut?.kind === 3 ? collect(cut.source, Math.ceil(cut.width / 8) * cut.height) : undefined;
        if (mask) alpha = cutOut(mask, cut!.width, cut!.height, cut!.shows, width, rows);
      }
    } catch (error) {
      // Mostly JPEG data: say so instead of drawing noise.
      if (!(error instanceof PsError)) throw error;
    }
    const back = invert(job.matrix);
    if (!data || !rows || !back || !painting()) {
      if (painting()) out.warn('image');
      return;
    }
    const m = multiply(multiply([width, 0, 0, -rows, 0, rows], back), gs.ctm);
    const box = emptyBounds();
    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const)
      include(box, ...mapPoint(m, x, y));
    ps.room.take(width * rows * (alpha ? 10 : 5));
    const placed = (picture: Picture) => out.picture(picture, width, rows, m, box);
    if (job.mask === undefined) {
      const picture = unpack(data, width, rows, eight ? 8 : bits, space, job.decode, spaces);
      if (picture.named) ps.room.take(width * rows * 3 * Object.keys(picture.named).length);
      out.image(placed(alpha ? masked(picture, alpha) : picture), gs.overprint, gs.clip);
    } else if (gs.tile) {
      // A pattern cannot be the colour of samples: the stencil lets it through instead.
      patterned(out.through([placed(stencil(data, width, rows, { color: [0, 0, 0, 0] }, job.mask))], gs.clip));
    } else out.image(placed(stencil(data, width, rows, tone(), job.mask)), gs.overprint, gs.clip);
  };
  const fromDict = (dict: Dict, mask: boolean): ImageJob | undefined => {
    const type = dict.get('ImageType') ?? 1;
    if (type === 3) {
      // A picture and the mask it is cut by.
      const [inner, by, kind] = [dict.get('DataDict'), dict.get('MaskDict'), dict.get('InterleaveType')];
      const job = inner instanceof Dict ? fromDict(inner, false) : undefined;
      if (!job || !(by instanceof Dict) || (kind !== 1 && kind !== 2 && kind !== 3) || job.sources.length > 1) {
        out.warn('image-mask');
        return job;
      }
      const shows = numbersIn(by.get('Decode'))[0] === 1 ? 1 : 0;
      return { ...job, cut: { kind, width: Number(by.get('Width')), height: Number(by.get('Height')), shows, source: by.get('DataSource') ?? null } };
    }
    if (type !== 1 && type !== 4) {
      out.warn('image');
      return undefined;
    }
    const source = dict.get('DataSource') ?? null;
    const decode = numbersIn(dict.get('Decode'));
    return {
      width: Number(dict.get('Width')),
      height: Number(dict.get('Height')),
      bits: mask ? 1 : Number(dict.get('BitsPerComponent') ?? 8),
      matrix: matrixOf(dict.get('ImageMatrix') ?? null),
      sources: source instanceof Arr && !source.exec ? source.items : [source],
      space: gs.space,
      decode,
      ...(mask && { mask: decode[0] === 1 ? (1 as const) : (0 as const) }),
      ...(type === 4 && { key: numbersIn(dict.get('MaskColor')) }),
    };
  };
  on('image', () => {
    const top = ps.stack.at(-1);
    if (top instanceof Dict) {
      ps.pop();
      const job = fromDict(top, false);
      if (job) drawImage(job);
      return;
    }
    const source = ps.pop();
    const matrix = matrixOf(ps.pop());
    const [width, height, bits] = ps.numbers(3) as [number, number, number];
    drawImage({ width, height, bits, matrix, sources: [source], space: spaces.gray, decode: [] });
  });
  on('imagemask', () => {
    const top = ps.stack.at(-1);
    if (top instanceof Dict) {
      ps.pop();
      const job = fromDict(top, true);
      if (job) drawImage(job);
      return;
    }
    const source = ps.pop();
    const matrix = matrixOf(ps.pop());
    const paintsOnes = ps.bool();
    const [width, height] = ps.numbers(2) as [number, number];
    drawImage({ width, height, bits: 1, matrix, sources: [source], space: spaces.gray, decode: [], mask: paintsOnes ? 1 : 0 });
  });
  on('colorimage', () => {
    const comps = ps.number();
    const multi = ps.bool();
    const list = Array.from({ length: multi ? comps : 1 }, () => ps.pop()).reverse();
    const matrix = matrixOf(ps.pop());
    const [width, height, bits] = ps.numbers(3) as [number, number, number];
    drawImage({ width, height, bits, matrix, sources: list, space: spaces.bySize(comps), decode: [] });
  });

  // Page and device
  on('showpage', () => undefined);
  on('copypage', () => undefined);
  on('nulldevice', () => (gs = { ...gs, hidden: true, ctm: IDENTITY }));
  on('setpagedevice', () => void ps.pop());
  on('currentpagedevice', () =>
    ps.push(
      about(['PageSize', new Arr([out.page[2], out.page[3]])], ['HWResolution', new Arr([72, 72])], ['ProcessColorModel', new Name('DeviceCMYK', false)]),
    ),
  );
  for (const name of ['letter', 'a3', 'a4', 'a5', 'b5', 'legal', 'ledger', 'note', '11x17', 'lettersmall', 'a4small']) on(name, () => undefined);

  addText(ps, out, {
    get gs() {
      return gs;
    },
    copyOf,
    matrixOf,
    here,
    moveTo,
    append: (path, letters) => {
      // The move that led here is replaced by the first of the letters, as any move is.
      if (path.length) gs.path = [...drawn(gs.path)];
      if (path.length && gs.path.length === 1 && gs.path[0]![0] === MOVE) gs.path = [];
      append(path);
      ps.room.take(OBJECT * (gs.letters.length + letters.length));
      gs.letters = [...gs.letters, ...letters];
    },
    fill,
    apart: (ctm, paints, run) => apart(but({ ctm, hidden: !!gs.hidden || !paints }), run),
  });
  on('execform', () => {
    const form = ps.as(Dict);
    const proc = form.get('PaintProc');
    if (!isProc(proc)) return;
    apart(but({ ctm: multiply(matrixOf(form.get('Matrix') ?? new Arr([...IDENTITY])), gs.ctm) }), () => {
      // Nothing of a form shows outside its box.
      const [l, b, r, t] = numbersIn(form.get('BBox'));
      if (l !== undefined && b !== undefined && r !== undefined && t !== undefined) gs.clip = out.clip(boxPath(l, b, r - l, t - b), false, gs.clip);
      ps.push(form);
      ps.exec(proc);
    });
  });
}
