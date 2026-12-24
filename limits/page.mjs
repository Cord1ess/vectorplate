/** Runs in the browser: draws each sample through the public parts of vectorplate and measures how far it is from the picture. */
import { DesignSession, defaultLook, overviewOf } from '/code/index.js';

const LIMIT_MS = 15_000;
const SIDE = 1000;
const { list, jobs, sheets, shrink = 2, fonts: names } = await (await fetch('/list')).json();
const fonts = names.map((name) => ({ name, source: `/font/${encodeURIComponent(name)}` }));
const post = (path, body) => fetch(path, { method: 'POST', body });

function open(address, boardOf, side) {
  return new Promise((resolve) => {
    const started = performance.now();
    const session = new DesignSession(address, undefined, fonts);
    let info;
    const end = (answer) => {
      clearTimeout(timer);
      resolve({ ms: Math.round(performance.now() - started), ...answer });
      setTimeout(() => session.close());
    };
    const timer = setTimeout(() => end({ error: info ? 'drawing took too long' : 'opening took too long' }), LIMIT_MS);
    const look = () => {
      const state = session.snapshot();
      if (state.status === 'failed') return end({ error: state.message });
      if (state.status !== 'ready' || info) return;
      info = state.info;
      const board = boardOf(info.artboards[0], info);
      session.draw('overview', overviewOf(board, side), { ...defaultLook(info), overprint: true });
    };
    session.onFrame('overview', ({ bitmap, done }) => {
      if (!done) return;
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0);
      const { native, colorMode, profile, unsupported, warnings, spots, fonts, counts, artboards, layers, openMs } = info;
      end({
        canvas,
        board: artboards[0],
        profile,
        native,
        colorMode,
        unsupported,
        warnings,
        spots,
        missingFonts: fonts.filter((f) => !f.family).map((f) => f.name),
        counts,
        artboards: artboards.length,
        layers: layers.length,
        openMs: Math.round(openMs),
      });
    });
    session.subscribe(look);
    look();
  });
}

/** Share of the picture that is clearly wrong. Means of 3 by 3 pixels, so edges drawn a hair differently do not count. */
function compare(canvas, wanted) {
  const [w, h] = [Math.min(canvas.width, wanted.width), Math.min(canvas.height, wanted.height)];
  const a = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const b = wanted.getContext('2d').getImageData(0, 0, w, h).data;
  let [sum, far, art, n] = [0, 0, 0, 0];
  for (let y = 0; y + 3 <= h; y += 3)
    for (let x = 0; x + 3 <= w; x += 3) {
      let [worst, ink] = [0, 0];
      for (let c = 0; c < 3; c++) {
        let [p, q] = [0, 0];
        for (let i = 0; i < 9; i++) {
          const at = ((y + ((i / 3) | 0)) * w + x + (i % 3)) * 4 + c;
          p += a[at];
          q += b[at];
        }
        worst = Math.max(worst, Math.abs(p - q) / 9);
        ink = Math.max(ink, 255 - q / 9, 255 - p / 9);
      }
      n++;
      sum += worst;
      if (ink > 8) art++;
      if (worst > 40) far++;
    }
  return { off: (100 * far) / n, offOfArt: art ? (100 * far) / art : 0, mean: sum / n };
}
async function wantedPicture(name) {
  const bitmap = await createImageBitmap(await (await fetch(`/file/${encodeURIComponent(name)}.png`)).blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  return canvas;
}
/** The lower left corner of everything that is not white, in points. */
function inkCorner(canvas, board) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let [left, bottom] = [width, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4] + data[(y * width + x) * 4 + 1] + data[(y * width + x) * 4 + 2] < 750) {
        left = Math.min(left, x);
        bottom = y + 1;
      }
  return [board.x + (left / width) * board.width, board.top - (bottom / height) * board.height];
}
/** How far the picture has to move to lie on the wanted one, in points: first roughly and far, then to the pixel. */
function bestMove(canvas, wanted, board) {
  const [w, h] = [Math.min(canvas.width, wanted.width), Math.min(canvas.height, wanted.height)];
  const a = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const b = wanted.getContext('2d').getImageData(0, 0, w, h).data;
  // What lies past the edge counts as paper.
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 255 : a[(y * w + x) * 4 + 1]);
  const fit = ([nearX, nearY], step, reach, every) => {
    let best = [Infinity, nearX, nearY];
    for (let dy = nearY - reach * step; dy <= nearY + reach * step; dy += step)
      for (let dx = nearX - reach * step; dx <= nearX + reach * step; dx += step) {
        let apart = 0;
        for (let y = 0; y < h; y += every) for (let x = 0; x < w; x += every) apart += Math.abs(at(x - dx, y - dy) - b[(y * w + x) * 4 + 1]);
        if (apart < best[0]) best = [apart, dx, dy];
      }
    return [best[1], best[2]];
  };
  const [dx, dy] = fit(fit([0, 0], 4, 12, 4), 1, 3, 2);
  return [(dx / canvas.width) * board.width, (-dy / canvas.height) * board.height];
}
async function sheet(name, tiles) {
  const [w, h] = [Math.max(...tiles.map(([, c]) => c.width)) / shrink, Math.max(...tiles.map(([, c]) => c.height)) / shrink];
  const canvas = new OffscreenCanvas(tiles.length * (w + 8), h + 24);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ddd';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000';
  g.font = '16px sans-serif';
  tiles.forEach(([label, c], i) => {
    g.fillText(label, i * (w + 8) + 4, 17);
    g.drawImage(c, i * (w + 8), 24, c.width / shrink, c.height / shrink);
  });
  await post(`/sheet?name=${encodeURIComponent(name)}`, await canvas.convertToBlob());
}

async function one({ name, ai, eps, picture, art }) {
  const result = { name };
  const wanted = picture ? await wantedPicture(name) : undefined;
  const tiles = wanted ? [['Illustrator', wanted]] : [];
  const file = (kind, more = '') => `/file/${encodeURIComponent(name)}.${kind}${more}`;
  const ways = [
    ...(ai ? [['ai', file('ai')]] : []),
    ...(eps
      ? [
          ['eps', file('eps')],
          ['printed', file('eps', '?printed')],
        ]
      : []),
  ];
  let sheetBoard = { x: 0, top: 300, width: 400, height: 300 };
  // PostScript counts from the corner of the box around the art. Illustrator's word for that corner is off when art is clipped, so the picture gives a second guess.
  const corners = name.startsWith('ps-') ? [[0, 0]] : wanted ? [...(art ? [[art[0], art[3]]] : []), inkCorner(wanted, sheetBoard)] : [];
  // Illustrator moves hand-written PostScript when it opens it, and the box it writes around text is not
  // the box around the ink. So the last tries line the art up: by its corner, then by what fits best around it.
  const lineUp = (canvas) => {
    const [a, b] = [inkCorner(canvas, sheetBoard), inkCorner(wanted, sheetBoard)];
    return [b[0] - a[0], b[1] - a[1]];
  };
  const side = wanted ? Math.max(wanted.width, wanted.height) : SIDE;
  const drawn = async (address, way) => {
    if (way === 'ai') return open(address, (own) => (sheetBoard = own), side);
    let best;
    let linedUp = 0;
    const tries = corners.length ? [...corners] : [[0, 0]];
    for (let i = 0; i < tries.length; i++) {
      const [x, y] = tries[i];
      const answer = await open(
        address,
        (own, info) =>
          info.native ? { ...own, ...sheetBoard } : { ...sheetBoard, x: own.x + sheetBoard.x - x, top: own.top - own.height + sheetBoard.top - y },
        side,
      );
      const { off = 100 } = answer.canvas && wanted ? compare(answer.canvas, wanted) : {};
      if (!best || off < best.off) best = { off, answer };
      if (off < 1) break;
      if (i === tries.length - 1 && linedUp < 4 && !answer.native && answer.canvas && wanted) {
        const [dx, dy] = linedUp++ ? bestMove(answer.canvas, wanted, sheetBoard) : lineUp(answer.canvas);
        if (dx || dy) tries.push([x + dx, y + dy]);
      }
    }
    return best.answer;
  };
  for (const [way, address] of ways) {
    const { canvas, ...rest } = await drawn(address, way);
    result[way] = { ...rest, ...(canvas && wanted && compare(canvas, wanted)) };
    if (canvas) tiles.push([`${way} ${result[way].off?.toFixed(1) ?? ''}%`, canvas]);
  }
  if (sheets && tiles.length) await sheet(name, tiles);
  await post('/result', JSON.stringify(result));
}
let next = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (next < list.length) {
      const item = list[next++];
      await post('/start', item.name);
      await one(item).catch((error) => post('/result', JSON.stringify({ name: item.name, ai: { error: String(error) } })));
    }
  }),
);
await post('/done', '');
