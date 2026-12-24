/** The made-up pictures and SVG drawings that the Illustrator samples are built from. Usage: node parts.mjs <folder> */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const save = (name, data) => writeFileSync(join(out, name), data);
const S = 200;

/** A picture that shows a wrong turn, a flip, swapped channels and a shifted row at a glance: r, g, b, alpha from 0 to 1. */
function pixel(u, v) {
  const line = Math.abs(u - v) < 0.02;
  const corner = u < 0.2 && v < 0.2;
  const hole = Math.hypot(u - 0.7, v - 0.35) < 0.18;
  if (corner) return [1, 0, 0, 1];
  if (line) return [0, 0, 0, 1];
  return [u, v, 1 - u, hole ? 0 : v > 0.8 ? 1 - u : 1];
}
const each = (size, bytes, put) => {
  const data = Buffer.alloc(size * size * bytes);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) data.set(put(pixel(x / size, y / size), x, y), (y * size + x) * bytes);
  return data;
};
const byte = (v) => Math.round(v * 255);
const grey = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b;
const press = ([r, g, b]) => {
  const k = 1 - Math.max(r, g, b);
  return [r, g, b]
    .map((v) => (k === 1 ? 0 : (1 - v - k) / (1 - k)))
    .concat(k)
    .map(byte);
};

function png(name, size, depth, type, row, extra = []) {
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const n = Buffer.alloc(8);
    n.writeUInt32BE(data.length);
    n.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([n.subarray(0, 4), body, n.subarray(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size);
  head.writeUInt32BE(size, 4);
  head[8] = depth;
  head[9] = type;
  const rows = Buffer.concat(Array.from({ length: size }, (_, y) => Buffer.concat([Buffer.from([0]), row(y)])));
  save(
    name,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', head),
      ...extra.map(([k, d]) => chunk(k, d)),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0))
    ])
  );
}
const rows = (data, width) => (y) => data.subarray(y * width, (y + 1) * width);
const bits = (size) => {
  const w = Math.ceil(size / 8),
    b = Buffer.alloc(w * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (grey(pixel(x / size, y / size)) > ((x * 7 + y * 13) % 16) / 16) b[y * w + (x >> 3)] |= 128 >> (x & 7);
  return [b, w];
};
const rgbData = each(S, 3, (p) => p.slice(0, 3).map(byte));
png('rgb.png', S, 8, 2, rows(rgbData, S * 3));
png(
  'alpha.png',
  S,
  8,
  6,
  rows(
    each(S, 4, (p) => p.map(byte)),
    S * 4
  )
);
png(
  'gray.png',
  S,
  8,
  0,
  rows(
    each(S, 1, (p) => [byte(grey(p))]),
    S
  )
);
png('bit.png', S, 1, 0, rows(...bits(S)));
png(
  'deep.png',
  S,
  16,
  2,
  rows(
    each(S, 6, (p) =>
      p.slice(0, 3).flatMap((v) => {
        const n = Math.round(v * 65535);
        return [n >> 8, n & 255];
      })
    ),
    S * 6
  )
);
png(
  'indexed.png',
  S,
  8,
  3,
  rows(
    each(S, 1, ([r, g, b]) => [Math.round(r * 5) * 36 + Math.round(g * 5) * 6 + Math.round(b * 5)]),
    S
  ),
  [['PLTE', Buffer.from(Array.from({ length: 216 }, (_, i) => [Math.floor(i / 36) * 51, (Math.floor(i / 6) % 6) * 51, (i % 6) * 51]).flat())]]
);
png(
  'large.png',
  4000,
  8,
  2,
  rows(
    each(4000, 3, (p, x, y) => p.slice(0, 3).map((v) => byte(v) ^ ((x ^ y) & 15))),
    12000
  )
);

function tiff(name, size, photometric, samples, depth, data) {
  const tags = [
    [256, 3, size],
    [257, 3, size],
    [258, 3, depth],
    [259, 3, 1],
    [262, 3, photometric],
    [273, 4, 0],
    [277, 3, samples],
    [278, 3, size],
    [279, 4, data.length],
    [282, 5, 0],
    [283, 5, 0],
    [296, 3, 2]
  ];
  const start = 8 + 2 + tags.length * 12 + 4,
    b = Buffer.alloc(start + 8 + samples * 2);
  b.write('II*\0', 0, 'latin1');
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, kind, value], i) => {
    const at = 10 + i * 12;
    b.writeUInt16LE(tag, at);
    b.writeUInt16LE(kind, at + 2);
    const many = tag === 258 && samples > 2;
    b.writeUInt32LE(many ? samples : 1, at + 4);
    b.writeUInt32LE(tag === 273 ? b.length : kind === 5 ? start : many ? start + 8 : value, at + 8);
  });
  b.writeUInt32LE(72, start);
  b.writeUInt32LE(1, start + 4);
  for (let i = 0; i < samples; i++) b.writeUInt16LE(depth, start + 8 + i * 2);
  save(name, Buffer.concat([b, data]));
}
const inks = each(S, 4, press);
tiff('cmyk.tif', S, 5, 4, 8, inks);
tiff('rgb.tif', S, 2, 3, 8, rgbData);
tiff(
  'gray.tif',
  S,
  1,
  1,
  8,
  each(S, 1, (p) => [byte(grey(p))])
);
tiff('bit.tif', S, 1, 1, 1, bits(S)[0]);
const psd = Buffer.alloc(26 + 12 + 2);
psd.write('8BPS');
psd.writeUInt16BE(1, 4);
psd.writeUInt16BE(4, 12);
psd.writeUInt32BE(S, 14);
psd.writeUInt32BE(S, 18);
psd.writeUInt16BE(8, 22);
psd.writeUInt16BE(4, 24);
save('cmyk.psd', Buffer.concat([psd, ...[0, 1, 2, 3].map((c) => Buffer.from(Array.from({ length: S * S }, (_, i) => 255 - inks[i * 4 + c])))]));
save(
  'linked.eps',
  '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\n%%EndComments\n0 1 1 0 setcmykcolor 10 10 80 80 rectfill 1 0 0 0 setcmykcolor 50 50 30 0 360 arc fill\n%%EOF\n'
);

const svg = (name, body) =>
  save(name, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="400" height="300" viewBox="0 0 400 300">${body}</svg>`);
const fade = (id, a, b, more = '') =>
  `<linearGradient id="${id}" ${more}><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
svg(
  'mask-luminance.svg',
  `<defs>${fade('w', '#fff', '#000')}<mask id="a" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><circle cx="110" cy="80" r="70" fill="#fff"/></mask><mask id="b" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><rect x="210" y="10" width="170" height="130" fill="#808080"/><circle cx="295" cy="75" r="45" fill="#000"/></mask><mask id="c" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><rect x="20" y="160" width="360" height="120" fill="url(#w)"/></mask></defs><rect width="400" height="300" fill="#ffe680"/><rect x="20" y="10" width="170" height="130" fill="#0a7" mask="url(#a)"/><rect x="210" y="10" width="170" height="130" fill="#c26" mask="url(#b)"/><g mask="url(#c)"><rect x="20" y="160" width="200" height="120" fill="#25c"/><circle cx="250" cy="220" r="60" fill="#d30"/></g>`
);
svg(
  'mask-nested.svg',
  `<defs>${fade('w', '#fff', '#000')}<mask id="in" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><rect width="400" height="300" fill="url(#w)"/></mask><mask id="out" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><g mask="url(#in)"><circle cx="200" cy="150" r="130" fill="#fff"/></g></mask></defs><rect y="100" width="400" height="100" fill="#ffd000"/><g mask="url(#out)" opacity="0.8"><rect width="400" height="300" fill="#147"/><g mask="url(#in)"><rect x="100" y="60" width="200" height="180" fill="#e24"/></g></g>`
);
svg(
  'mask-gradient.svg',
  `<defs>${fade('c', '#0af', '#f0a')}<linearGradient id="t"><stop offset="0" stop-color="#e30" stop-opacity="1"/><stop offset=".5" stop-color="#e30" stop-opacity="0"/><stop offset="1" stop-color="#03e" stop-opacity="1"/></linearGradient><radialGradient id="r"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300"><ellipse cx="200" cy="80" rx="180" ry="65" fill="url(#r)"/></mask></defs><path d="M0 0L400 300M0 300L400 0" stroke="#000" stroke-width="8"/><rect x="20" y="15" width="360" height="130" fill="url(#c)" mask="url(#m)"/><rect x="20" y="165" width="360" height="115" fill="url(#t)"/>`
);
svg(
  'mask-colours.svg',
  `<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="300">${['#f00', '#0f0', '#00f', '#ff0', '#0ff', '#f0f', '#ccc', '#444'].map((c, i) => `<rect x="${10 + i * 48}" y="20" width="44" height="260" fill="${c}"/>`).join('')}</mask></defs><rect width="400" height="300" fill="#000" mask="url(#m)"/>`
);
svg(
  'blend.svg',
  `<rect width="400" height="150" fill="#39c"/><rect y="150" width="400" height="150" fill="#fc3"/>${['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'].map((m, i) => `<circle cx="${40 + (i % 5) * 80}" cy="${50 + Math.floor(i / 5) * 100}" r="35" fill="#c47" style="mix-blend-mode:${m}"/>`).join('')}<g opacity=".5"><rect x="0" y="130" width="400" height="10" fill="#000"/><rect x="190" y="0" width="10" height="300" fill="#fff"/></g>`
);
svg(
  'gradient-matrix.svg',
  `<defs><linearGradient id="a" gradientUnits="userSpaceOnUse" x1="20" y1="20" x2="120" y2="60" gradientTransform="skewX(30)"><stop offset=".1" stop-color="#f00"/><stop offset=".1" stop-color="#ff0"/><stop offset=".9" stop-color="#00f"/></linearGradient><radialGradient id="b" cx=".5" cy=".5" r=".5" fx=".2" fy=".3"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#063"/></radialGradient><radialGradient id="c" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="matrix(80 30 -20 40 100 220)"><stop offset="0" stop-color="#fd0"/><stop offset="1" stop-color="#80f"/></radialGradient></defs><rect x="20" y="15" width="170" height="120" fill="url(#a)"/><circle cx="295" cy="75" r="65" fill="url(#b)"/><rect x="20" y="160" width="170" height="120" fill="url(#c)"/><path d="M220 270Q300 100 380 270" fill="none" stroke="url(#b)" stroke-width="20"/>`
);
const tile = `<rect width="20" height="20" fill="#fe9"/><circle cx="10" cy="10" r="6" fill="#d36"/>`;
svg(
  'pattern-simple.svg',
  `<defs><pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse">${tile}</pattern></defs><rect x="20" y="20" width="170" height="120" fill="url(#p)"/><circle cx="295" cy="80" r="65" fill="url(#p)" stroke="#000"/><path d="M20 240H380" stroke="url(#p)" stroke-width="50"/>`
);
svg(
  'pattern-turned.svg',
  `<defs>${['rotate(30)', 'scale(2.5)', 'skewX(25)', 'translate(7 5) rotate(-15) scale(.5)'].map((t, i) => `<pattern id="p${i}" width="20" height="20" patternUnits="userSpaceOnUse" patternTransform="${t}">${tile}</pattern>`).join('')}</defs>${[0, 1, 2, 3].map((i) => `<rect x="${15 + (i % 2) * 190}" y="${15 + (i >> 1) * 140}" width="180" height="130" fill="url(#p${i})"/>`).join('')}`
);
svg(
  'pattern-rich.svg',
  `<defs>${fade('g', '#0af', '#f0a')}<pattern id="p" width="40" height="30" patternUnits="userSpaceOnUse"><rect width="30" height="20" fill="url(#g)"/><path d="M0 30L40 0" stroke="#000" stroke-width="2" stroke-dasharray="4 2"/><circle cx="30" cy="20" r="8" fill="#fc0" opacity=".5"/></pattern></defs><rect width="400" height="300" fill="#def"/><rect x="20" y="20" width="360" height="120" fill="url(#p)"/><rect x="20" y="160" width="360" height="120" fill="url(#p)" opacity=".5" transform="rotate(5 200 220)"/>`
);
