/**
 * Runs in the browser: how far a library's picture is from Illustrator's own, by one rule for every library.
 *
 * Nothing is ever stretched. Illustrator rounds a picture up to whole pixels, so one of 1601 pixels can show an artboard that is
 * 1600.6 of them long, moved by part of a pixel. The first drawing tells how far it lies off. The library then draws again with
 * the artboard up to one pixel shorter, in steps of a tenth, and moved by quarters of a pixel, and its best picture counts.
 */

/** The pixels of a picture on white paper of a given size, with its corner at whole pixel (x, y). */
export function onPaper(bitmap, width, height, x = 0, y = 0) {
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, x, y);
  return context.getImageData(0, 0, width, height).data;
}

export async function readPicture(address) {
  const bitmap = await createImageBitmap(await (await fetch(address)).blob());
  const { width, height } = bitmap;
  return { width, height, data: onPaper(bitmap, width, height) };
}

/**
 * All in percent of the page. `off`: blocks of 3 by 3 pixels whose mean is more than 40 of 255 off, so an edge drawn a hair
 * differently does not count. `over40` and `over8`: single pixels. `mean`: of 255. `art`: blocks where either picture has
 * something, so `off / art` is the share of the art that is wrong.
 */
export function measure(a, b, width, height) {
  let [over40, over8, sum] = [0, 0, 0];
  for (let i = 0; i < a.length; i += 4) {
    const apart = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    sum += apart;
    if (apart > 8) over8++;
    if (apart > 40) over40++;
  }
  let [off, art, blocks] = [0, 0, 0];
  for (let y = 0; y + 3 <= height; y += 3)
    for (let x = 0; x + 3 <= width; x += 3) {
      let [worst, ink] = [0, 0];
      for (let c = 0; c < 3; c++) {
        let [p, q] = [0, 0];
        for (let row = 0; row < 3; row++)
          for (let at = ((y + row) * width + x) * 4 + c, end = at + 12; at < end; at += 4) {
            p += a[at];
            q += b[at];
          }
        worst = Math.max(worst, Math.abs(p - q) / 9);
        ink = Math.max(ink, 255 - q / 9, 255 - p / 9);
      }
      blocks++;
      if (ink > 8) art++;
      if (worst > 40) off++;
    }
  const share = (n, all) => (100 * n) / (all || 1);
  const pixels = width * height;
  return { off: share(off, blocks), art: share(art, blocks), over40: share(over40, pixels), over8: share(over8, pixels), mean: sum / pixels };
}

/** How far `a` has to move and grow to lie on `b`, by least squares over all slopes: pixels right, pixels down, growth. */
export function drift(a, b, width, height) {
  const [m, v] = [new Float64Array(9), new Float64Array(3)];
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4 + 1;
      const gx = (a[i + 4] - a[i - 4]) / 2;
      const gy = (a[i + width * 4] - a[i - width * 4]) / 2;
      if (!gx && !gy) continue;
      const row = [-gx, -gy, -(gx * x + gy * y)];
      const apart = b[i] - a[i];
      for (let p = 0; p < 3; p++) {
        v[p] += row[p] * apart;
        for (let q = 0; q < 3; q++) m[p * 3 + q] += row[p] * row[q];
      }
    }
  const minor = (r, c) => {
    const [r1, r2, c1, c2] = [(r + 1) % 3, (r + 2) % 3, (c + 1) % 3, (c + 2) % 3];
    return m[r1 * 3 + c1] * m[r2 * 3 + c2] - m[r1 * 3 + c2] * m[r2 * 3 + c1];
  };
  const whole = m[0] * minor(0, 0) + m[1] * minor(0, 1) + m[2] * minor(0, 2);
  if (!(Math.abs(whole) > 1e-6)) return [0, 0, 0];
  return [0, 1, 2].map((c) => (v[0] * minor(0, c) + v[1] * minor(1, c) + v[2] * minor(2, c)) / whole);
}

/** The first and last row and column with anything on it. */
function inkBox(data, width, height) {
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] + data[i + 1] + data[i + 2] > 750) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  return right ? [left, top, right, bottom] : [0, 0, width, height];
}

/** The whole move within 48 pixels that brings `a` closest to `b`, looked for in steps of 4 and then of 1. */
function roughMove(a, b, width, height) {
  let best = [Infinity, 0, 0];
  const look = (step, reach, every) => {
    const [, nearX, nearY] = best;
    best[0] = Infinity;
    for (let dy = nearY - reach * step; dy <= nearY + reach * step; dy += step)
      for (let dx = nearX - reach * step; dx <= nearX + reach * step; dx += step) {
        let apart = 0;
        for (let y = 0; y < height; y += every)
          for (let x = 0; x < width; x += every) {
            const [p, q] = [x - dx, y - dy];
            const own = p < 0 || q < 0 || p >= width || q >= height ? 255 : a[(q * width + p) * 4 + 1];
            apart += Math.abs(own - b[(y * width + x) * 4 + 1]);
          }
        if (apart < best[0]) best = [apart, dx, dy];
      }
  };
  look(4, 12, 4);
  look(1, 3, 2);
  return [best[1], best[2]];
}

const quarter = (v) => Math.round(v * 4) / 4;

/**
 * The best of a few drawings of an open document. `known.scale` is given for an EPS, whose box is smaller than the artboard on
 * the picture; `known.art` is where its art lies there, if that is known. An EPS does not say where it lies, so those places,
 * the corners of the ink and the best fit within 48 pixels are tried first. `late()` ends the search early.
 */
export async function judge(doc, wanted, known = {}, late = () => false) {
  const { width, height, data } = wanted;
  const { box } = doc;
  const [long, own] = [Math.max(width, height), Math.max(box.width, box.height)];
  /** The nearest scale that is allowed. */
  const fitting = (scale) => known.scale ?? Math.min(long, Math.max(long - 1, Math.round(scale * own * 10) / 10)) / own;
  const start = fitting(long / own);
  let best;
  const weigh = (bitmap, scale, x, y) => {
    const pixels = onPaper(bitmap, width, height, Math.floor(x), Math.floor(y));
    const result = { ...measure(pixels, data, width, height), scale, x, y, pixels };
    const better = !best || result.mean < best.mean;
    if (better) best = result;
    return better;
  };
  /** The whole box, moved by the part of a pixel that is left of (x, y). */
  const picture = (scale, x = 0, y = 0) => {
    const [partX, partY] = [x - Math.floor(x), y - Math.floor(y)];
    const size = (points, part) => Math.max(1, doc.wholePixels ? Math.round(points * scale) : Math.ceil(points * scale + part - 0.05));
    return doc.draw({ scale, left: -partX / scale, top: -partY / scale, width: size(box.width, partX), height: size(box.height, partY) });
  };
  const first = await picture(start);
  weigh(first, start, 0, 0);
  if (known.scale && best.off > 0.5) {
    const scale = start;
    const ink = inkBox(best.pixels, width, height);
    const goal = inkBox(data, width, height);
    const under = (points) => height - (points + box.height) * scale;
    const places = [
      [goal[0] - ink[0], goal[1] - ink[1]],
      [goal[2] - ink[2], goal[3] - ink[3]],
      [0, under(0)],
      [(box.x ?? 0) * scale, under(box.y ?? 0)],
      ...(known.art ? [[known.art[0] * scale, under(known.art[3])]] : []),
    ];
    for (const [x, y] of places) weigh(first, scale, Math.round(x), Math.round(y));
    if (best.off > 0.5) {
      const [dx, dy] = roughMove(best.pixels, data, width, height);
      weigh(first, scale, best.x + dx, best.y + dy);
    }
  }
  for (let i = 0; i < 3 && best.over8 > 0.2 && !late(); i++) {
    const [dx, dy, growth] = drift(best.pixels, data, width, height);
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) break;
    const scale = fitting(best.scale * (1 + growth));
    // What the scale leaves over of the growth is shared out from the middle.
    const more = scale / best.scale - 1;
    const place = (at, move, room) => at * (1 + more) + move + ((growth - more) * room) / 2;
    let [x, y] = [place(best.x, dx, width), place(best.y, dy, height)].map(doc.wholePixels ? Math.round : quarter);
    if (scale === best.scale && x === best.x && y === best.y) break;
    if (!weigh(await picture(scale, x, y), scale, x, y)) break;
  }
  const { pixels, scale, ...result } = best;
  return { ...result, rows: Number((scale * own).toFixed(2)) };
}
