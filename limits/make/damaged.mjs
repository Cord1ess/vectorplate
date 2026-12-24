/** Broken and hostile files. Each has to end in a message or a picture within seconds, never a hang or a dead page. Usage: node damaged.mjs <folder> */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, zstdCompressSync } from 'node:zlib';
import { aiFile, bytes, eps, pgf, square } from '../../src/testing/fixtures.ts';

const out = process.argv[2];
const save = (name, data) => writeFileSync(join(out, `bad-${name}`), data);
let seed = 11;
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

for (const base of ['symbols.ai', 'text-styles.ai', 'stroke-dashes.eps', 'gradient-linear.ai']) {
  if (!existsSync(join(out, base))) continue;
  const data = readFileSync(join(out, base));
  const [stem, kind] = base.split('.');
  for (const part of [10, 50, 90, 99]) save(`${stem}-first-${part}-percent.${kind}`, data.subarray(0, (data.length * part) / 100));
  for (let n = 1; n <= 4; n++) {
    const copy = Buffer.from(data);
    for (let i = 0; i < 4 ** n; i++) copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
    save(`${stem}-flipped-${4 ** n}.${kind}`, copy);
  }
  const hole = Buffer.from(data);
  hole.fill(0, Math.round(data.length * 0.4), Math.round(data.length * 0.42));
  save(`${stem}-zeroed.${kind}`, hole);
  save(`${stem}-junk-before.${kind}`, Buffer.concat([Buffer.alloc(700, 32), data]));
}
save('empty.ai', Buffer.alloc(0));
save('one-byte.eps', Buffer.from('%'));
save('text-file.ai', Buffer.from('Just some words, not a design.'));
save('picture.ai', readFileSync(join(out, 'parts', 'rgb.png')));
save(
  'other-pdf.ai',
  Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \ntrailer<</Size 3/Root 1 0 R>>\nstartxref\n103\n%%EOF'
  )
);

const body = (art, setup = '') => pgf([{ name: 'One', body: art }], setup);
save('points-not-numbers.ai', aiFile(body(square(10, 10, 50).replaceAll('60', 'NaN') + '\n' + square(1e300, 10, 50) + '\n0 1 1 0 k\n' + square(20, 20, 50))));
save('coordinates-huge.ai', aiFile(body(`0 1 1 0 k\n${square(-1e9, -1e9, 2e9)}\n1 0 0 0 k\n${square(1e12, 1e12, 1e12)}\n0 0 0 1 k\n${square(50, 20, 50)}`)));
save('groups-100000-open.ai', aiFile(body('u\n'.repeat(100_000) + square(10, 10, 50))));
save('groups-closed-too-often.ai', aiFile(body('0 1 1 0 k\n' + 'U\n'.repeat(5000) + square(10, 10, 50))));
save('layers-3000.ai', aiFile(pgf(Array.from({ length: 3000 }, (_, i) => ({ name: `L${i}`, body: `0 1 1 0 k\n${square(i % 180, i % 90, 9)}` })))));
save(
  'dash-of-zero.ai',
  aiFile(body(`0 0 0 1 K\n0 J 0 j 4 w 10 M [0 0]0 d\n${square(20, 20, 50, 's')}\n0 J 0 j 4 w 10 M [0.00001 0.00001]0 d\n${square(100, 20, 50, 's')}`))
);
save('stroke-width-huge.ai', aiFile(body(`0 0 0 1 K\n0 J 0 j 1e30 w 10 M []0 d\n${square(20, 20, 50, 's')}`)));
save(
  'artboard-of-nothing.ai',
  aiFile(
    bytes('%!PS-Adobe-3.0\n%%HiResBoundingBox: 0 0 0 0\n%%EndSetup\n%AI5_BeginLayer\n1 1 1 1 0 0 1 0 79 128 255 0 50 0 Lb\n(a) Ln\n0 A\nLB\n%AI5_EndLayer--\n')
  )
);
save(
  'image-says-1000000-wide.ai',
  aiFile(
    body(
      '%AI5_BeginRaster\n[1 0 0 1 0 0] 0 0 1000000 1000000 1000000 1000000 8 4 0 0 0 0\n%%BeginData: 10 Hex Bytes\nXI\n%0011223344\n%%EndData\nXH\n%AI5_EndRaster'
    )
  )
);
save('shapes-300000.ai', aiFile(body(`0 1 1 0 k\n${Array.from({ length: 300_000 }, (_, i) => square(i % 190, (i * 7) % 90, 3)).join('\n')}`)));
save(
  'path-with-1000000-points.ai',
  aiFile(body(`0 0 0 1 K\n0.1 w\n0 0 m\n${Array.from({ length: 1_000_000 }, (_, i) => `${(i * 37) % 200} ${(i * 53) % 100} L`).join('\n')}\nS`))
);
save('unpacks-to-1-gb.ai', aiFile(Buffer.concat([Buffer.from('%AI24_ZStandard_Data'), zstdCompressSync(Buffer.alloc(2 ** 30, 32))]), 'none'));
save('unpacks-to-1-gb-deflate.ai', aiFile(Buffer.concat([Buffer.from('%AI12_CompressedData'), deflateSync(Buffer.alloc(2 ** 30, 32), { level: 1 })]), 'none'));

save('loops-forever.eps', eps('1 0 0 setrgbcolor 10 10 50 50 rectfill { } loop'));
save('loops-and-draws-forever.eps', eps('{ 0 0 moveto 100 100 lineto stroke } loop'));
save('calls-itself.eps', eps('/f { f } def f'));
save('calls-itself-and-saves.eps', eps('/f { gsave f grestore } def f'));
save('array-of-2-billion.eps', eps('2147483647 array pop 1 0 0 setrgbcolor 10 10 50 50 rectfill'));
save('string-of-1-gb.eps', eps('1 1 40 { pop 65535 string } for 1000000000 string pop 10 10 50 50 rectfill'));
save('dictionary-grows-forever.eps', eps('/d 10 dict def /i 0 def { d i i put /i i 1 add def } loop'));
save('stack-grows-forever.eps', eps('{ 1 } loop'));
save('image-says-1000000-wide.eps', eps('1000000 1000000 8 [1 0 0 1 0 0] { <00> } image'));
save('stops-halfway.eps', eps('1 0 0 setrgbcolor 10 10 50 50 rectfill nosuchthing 0 0 1 setrgbcolor 40 40 50 50 rectfill'));
save('box-missing.eps', Buffer.from('%!PS-Adobe-3.0 EPSF-3.0\n1 0 0 setrgbcolor 10 10 50 50 rectfill\n'));
save('box-upside-down.eps', eps('1 0 0 setrgbcolor 10 10 50 50 rectfill', '100 100 0 0'));
save('reads-a-file.eps', eps('(/etc/passwd) (r) file pop 1 0 0 setrgbcolor 10 10 50 50 rectfill'));
save(
  'shading-of-noise.eps',
  eps(
    `<< /ShadingType 7 /ColorSpace /DeviceRGB /BitsPerCoordinate 32 /BitsPerComponent 16 /BitsPerFlag 8 /Decode [0 100 0 100 0 1 0 1 0 1] /DataSource <${Buffer.from(Array.from({ length: 30000 }, () => Math.floor(random() * 256))).toString('hex')}> >> shfill`
  )
);
