/** Hand-written EPS files for what other programs write. Illustrator opens each to make the picture beside it. Usage: node postscript.mjs <folder> */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const out = process.argv[2];
const names = [];
const eps = (name, body, { head = '', data, end = '\n' } = {}) => {
  names.push(name);
  const text = `%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 400 300\n%%LanguageLevel: 3\n${head}%%EndComments\n`.replaceAll('\n', end);
  const parts = Array.isArray(body) ? body : [body];
  const all = [text, ...parts.map((p) => (typeof p === 'string' ? p.replaceAll('\n', end) : p)), `${end}showpage${end}%%EOF${end}`];
  writeFileSync(join(out, `ps-${name}.eps`), Buffer.concat(all.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p))));
};
const hex = (b) =>
  Buffer.from(b)
    .toString('hex')
    .replace(/.{1,72}/g, '$&\n') + '>\n';
const N = 32;
const px = (comps, f) =>
  Buffer.from(
    Array.from({ length: N * N }, (_, i) => f((i % N) / (N - 1), Math.floor(i / N) / (N - 1)))
      .flat()
      .map((v) => Math.round(v * 255))
      .slice(0, N * N * comps)
  );
const red = (u, v) => (u < 0.25 && v < 0.25 ? [1, 0, 0] : [u, v, 1 - u]);
const rgb = px(3, red),
  gray = px(1, (u, v) => [u < 0.25 && v < 0.25 ? 0 : (u + v) / 2]),
  cmyk = px(4, (u, v) => (u < 0.25 && v < 0.25 ? [0, 1, 1, 0] : [u, v, 0, 0.1]));
const bits = Buffer.from(Array.from({ length: 32 * 4 }, (_, i) => (Math.floor(i / 4) % 8 < 4 ? 0xf0 : 0x33)));
const place = (x, y, s = 80) => `gsave ${x} ${y} translate ${s} dup scale\n`;
const dict = (bpc, decode, source, more = '') =>
  `<< /ImageType 1 /Width ${N} /Height ${N} /BitsPerComponent ${bpc} /Decode [${decode}] /ImageMatrix [${N} 0 0 -${N} 0 ${N}] /DataSource ${source} ${more} >>`;
const A85 = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 4) {
    const k = Math.min(4, b.length - i);
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (b[i + j] ?? 0);
    let g = '';
    for (let j = 0; j < 5; j++) {
      g = String.fromCharCode(33 + (v % 85)) + g;
      v = Math.floor(v / 85);
    }
    s += k === 4 && g === '!!!!!' ? 'z' : g.slice(0, k + 1);
  }
  return s.replace(/.{1,72}/g, '$&\n') + '~>\n';
};
const RLE = (b) =>
  Buffer.concat([
    ...Array.from({ length: Math.ceil(b.length / 128) }, (_, i) => {
      const p = b.subarray(i * 128, i * 128 + 128);
      return Buffer.concat([Buffer.from([p.length - 1]), p]);
    }),
    Buffer.from([128])
  ]);

eps(
  'image-types',
  `/DeviceRGB setcolorspace ${place(10, 200)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCIIHexDecode filter')} image\n${hex(rgb)} grestore
/DeviceCMYK setcolorspace ${place(110, 200)} ${dict(8, '0 1 0 1 0 1 0 1', 'currentfile /ASCIIHexDecode filter')} image\n${hex(cmyk)} grestore
/DeviceGray setcolorspace ${place(210, 200)} ${dict(8, '0 1', 'currentfile /ASCIIHexDecode filter')} image\n${hex(gray)} grestore
${place(310, 200)} ${dict(1, '1 0', 'currentfile /ASCIIHexDecode filter')} image\n${hex(bits)} grestore
0 1 1 0 setcmykcolor ${place(10, 100)} ${dict(1, '0 1', 'currentfile /ASCIIHexDecode filter')} imagemask\n${hex(bits)} grestore
/s ${N * 3} string def ${place(110, 100)} ${N} ${N} 8 [${N} 0 0 -${N} 0 ${N}] {currentfile s readhexstring pop} false 3 colorimage\n${hex(rgb).replace('>', '')} grestore
/g ${N} string def ${place(210, 100)} ${N} ${N} 8 [${N} 0 0 -${N} 0 ${N}] {currentfile g readhexstring pop} image\n${hex(gray).replace('>', '')} grestore
[/Indexed /DeviceRGB 3 <ff0000 00ff00 0000ff ffff00>] setcolorspace ${place(310, 100)} << /ImageType 1 /Width 4 /Height 4 /BitsPerComponent 2 /Decode [0 3] /ImageMatrix [4 0 0 -4 0 4] /DataSource <1b b1 e4 4e> >> image grestore
/DeviceGray setcolorspace gsave 60 50 translate 30 rotate 60 40 scale ${dict(4, '0 1', 'currentfile /ASCIIHexDecode filter')} image\n${hex(gray.subarray(0, 512))} grestore`
);
eps(
  'image-filters',
  `/DeviceRGB setcolorspace ${place(10, 200)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCII85Decode filter')} image\n${A85(rgb)} grestore
${place(110, 200)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCII85Decode filter /FlateDecode filter')} image\n${A85(deflateSync(rgb))} grestore
${place(210, 200)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCII85Decode filter /RunLengthDecode filter')} image\n${A85(RLE(rgb))} grestore
${place(10, 100)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCII85Decode filter << /Predictor 2 /Colors 3 /Columns 32 >> /FlateDecode filter')} image\n${A85(deflateSync(Buffer.from(rgb.map((v, i) => (i % 96 < 3 ? v : v - rgb[i - 3])))))} grestore
${place(110, 100)} ${dict(8, '0 1 0 1 0 1', 'currentfile /ASCII85Decode filter << /Predictor 15 /Colors 3 /Columns 32 >> /FlateDecode filter')} image\n${A85(deflateSync(Buffer.concat(Array.from({ length: N }, (_, y) => Buffer.concat([Buffer.from([y ? 2 : 0]), Buffer.from(rgb.subarray(y * 96, y * 96 + 96).map((v, i) => (y ? v - rgb[(y - 1) * 96 + i] : v)))])))))} grestore
${place(210, 100)} ${dict(8, '0 1 0 1 0 1', 'currentfile 3072 () /SubFileDecode filter /ASCIIHexDecode filter')} image\n${rgb.toString('hex').slice(0, 3071)}>\n grestore`
);
eps('image-binary', [`/DeviceRGB setcolorspace ${place(60, 40, 220)} ${dict(8, '0 1 0 1 0 1', 'currentfile')} image\n`, rgb, '\ngrestore']);
eps(
  'image-planes',
  `/DeviceRGB setcolorspace ${place(60, 40, 220)} << /ImageType 1 /Width ${N} /Height ${N} /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [${N} 0 0 -${N} 0 ${N}] /MultipleDataSources true /DataSource [${[0, 1, 2].map((c) => `<${Buffer.from(rgb.filter((_, i) => i % 3 === c)).toString('hex')}>`).join('\n')}] >> image grestore`
);
eps(
  'image-masked',
  `1 0.8 0 setrgbcolor 0 0 400 300 rectfill /DeviceRGB setcolorspace ${place(20, 60, 160)} << /ImageType 4 /Width ${N} /Height ${N} /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [${N} 0 0 -${N} 0 ${N}] /MaskColor [255 0 0] /DataSource currentfile /ASCIIHexDecode filter >> image\n${hex(rgb)} grestore
${place(210, 60, 160)} << /ImageType 3 /InterleaveType 3 /DataDict ${dict(8, '0 1 0 1 0 1', `<${rgb.toString('hex')}>`)} /MaskDict ${dict(1, '0 1', `<${bits.toString('hex')}>`)} >> image grestore`
);
eps('shading-1-function', `<< /ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 1 0 1] /Matrix [360 0 0 260 20 20] /Function { 2 copy add 2 div } >> shfill`);
eps(
  'shading-2-3',
  `gsave 20 160 170 120 rectclip << /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [40 0 170 0] /Extend [true false] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0 0] /C1 [0 1 0 0] /N 1 >> >> shfill grestore
gsave 210 160 170 120 rectclip << /ShadingType 3 /ColorSpace /DeviceRGB /Coords [270 220 10 320 220 60] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 1 0] /C1 [0 0 1] /N 2 >> >> shfill grestore
gsave 20 20 170 120 rectclip << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [20 20 190 140] /Function << /FunctionType 3 /Domain [0 1] /Bounds [.3 .6] /Encode [0 1 1 0 0 1] /Functions [ << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 1 0] /N 1 >> dup dup ] >> >> shfill grestore
gsave 210 20 170 120 rectclip << /ShadingType 2 /ColorSpace /DeviceGray /Coords [210 0 380 0] /Function << /FunctionType 0 /Domain [0 1] /Range [0 1] /Size [5] /BitsPerSample 8 /DataSource <00ff40c010> >> >> shfill grestore`
);
eps('shading-4-triangles', `<< /ShadingType 4 /ColorSpace /DeviceRGB /DataSource [0 40 40 1 0 0  0 360 40 0 1 0  0 200 270 0 0 1  1 380 270 1 1 0] >> shfill`);
eps(
  'shading-5-lattice',
  `<< /ShadingType 5 /ColorSpace /DeviceRGB /VerticesPerRow 3 /DataSource [20 20 1 0 0  200 40 0 1 0  380 20 0 0 1  20 150 1 1 0  180 160 1 1 1  380 150 0 1 1  40 280 0 0 0  200 260 1 0 1  360 280 .5 .5 .5] >> shfill`
);
eps(
  'shading-6-coons',
  `<< /ShadingType 6 /ColorSpace /DeviceRGB /DataSource [0 60 40 20 120 100 180 60 260 140 290 240 220 340 260 380 180 300 120 340 40 260 10 160 80  1 0 0  0 1 0  0 0 1  1 1 0] >> shfill`
);
eps(
  'shading-7-tensor',
  `<< /ShadingType 7 /ColorSpace /DeviceRGB /DataSource [0 60 40 20 120 100 180 60 260 140 290 240 220 340 260 380 180 300 120 340 40 260 10 160 80  200 60 200 240 100 220 260 100  1 0 0  0 1 0  0 0 1  1 1 0] >> shfill`
);
eps(
  'pattern-tiling',
  `<< /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 20 20] /XStep 20 /YStep 20 /PaintProc { pop 1 .9 .5 setrgbcolor 0 0 20 20 rectfill .8 .1 .3 setrgbcolor 10 10 6 0 360 arc fill } >> matrix makepattern /p1 exch def
<< /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 12 /YStep 14 /PaintProc { pop 0 0 moveto 10 10 lineto 2 setlinewidth stroke } >> [1.5 .5 -.5 1.5 0 0] makepattern /p2 exch def
p1 setpattern 20 160 170 120 rectfill /DeviceRGB setcolorspace 0 .3 .9 p2 setpattern 210 160 170 120 rectfill p1 setpattern 20 setlinewidth 40 80 moveto 360 80 lineto stroke`
);
eps(
  'pattern-shading',
  `<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [20 0 380 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0 0] /C1 [0 0 1 0] /N 1 >> >> >> matrix makepattern setpattern 100 150 80 0 360 arc fill 24 setlinewidth 220 60 moveto 300 250 lineto 380 60 lineto stroke`
);
const T = (font, size, x, y, text, op = 'show') => `/${font} ${size} selectfont ${x} ${y} moveto (${text}) ${op}\n`;
eps(
  'text-base-fonts',
  T('Helvetica', 26, 15, 255, 'Helvetica quartz') +
    T('Helvetica-Bold', 26, 15, 220, 'Bold quartz') +
    T('Times-Roman', 26, 15, 185, 'Times quartz') +
    T('Times-Italic', 26, 15, 150, 'Italic quartz') +
    T('Courier', 26, 15, 115, 'Courier quartz') +
    T('Symbol', 26, 15, 80, 'abcdef') +
    T('ZapfDingbats', 26, 15, 45, 'abcdef')
);
eps(
  'text-operators',
  `0 .3 .9 setrgbcolor ${T('Helvetica', 28, 15, 255, 'charpath', 'false charpath 1 setlinewidth stroke')}/Helvetica 24 selectfont 15 215 moveto 4 0 (ashow words) ashow 15 180 moveto 12 0 32 (wide spaces here) widthshow 15 145 moveto [14 16 14 18 14] (xshow) exch xshow 200 145 moveto (kerned) { pop pop 3 0 rmoveto } exch kshow gsave 220 60 translate 25 rotate 0 0 moveto (turned) show grestore /Helvetica findfont [30 0 12 24 0 0] makefont setfont 15 100 moveto (slanted) show gsave ${T('Helvetica-Bold', 60, 15, 30, 'CLIP', 'true charpath clip newpath')} 0 1 60 { 6 mul 0 moveto 0 100 rlineto } for 1 0 0 setrgbcolor 3 setlinewidth stroke grestore`
);
eps(
  'text-type-3',
  `8 dict begin /FontType 3 def /FontMatrix [.01 0 0 .01 0 0] def /FontBBox [0 0 100 100] def /Encoding 256 array def 0 1 255 { Encoding exch /.notdef put } for Encoding 97 /box put Encoding 98 /disc put /BuildGlyph { exch pop 110 0 0 0 100 100 setcachedevice dup /box eq { pop 10 10 80 80 rectfill } { /disc eq { 50 50 40 0 360 arc fill } if } ifelse } bind def /BuildChar { 1 index /Encoding get exch get 1 index /BuildGlyph get exec } bind def currentdict end /Shapes exch definefont pop /Shapes 60 selectfont 1 0 0 0 setcmykcolor 20 180 moveto (abab) show /Shapes 30 selectfont 0 1 0 0 setcmykcolor 20 80 moveto (aabbaabb) show`
);
eps(
  'paths-and-arcs',
  `4 setlinewidth 70 220 50 30 300 arc stroke 190 220 50 300 30 arcn closepath stroke 260 180 moveto 320 290 380 180 30 arcto 4 {pop} repeat 380 180 lineto stroke 20 20 100 80 rectstroke 150 20 moveto 60 0 rlineto 0 60 rlineto -20 20 -40 20 -60 0 rcurveto closepath gsave .2 .8 .4 setrgbcolor fill grestore stroke 250 20 moveto 370 20 lineto 310 110 lineto closepath 330 40 moveto 350 40 lineto 340 60 lineto closepath eofill`
);
eps(
  'path-operators',
  `20 200 moveto 120 200 lineto 70 280 lineto closepath 10 setlinewidth 1 setlinejoin strokepath 1 setlinewidth stroke 150 200 moveto 250 200 lineto 200 280 lineto closepath flattenpath 1 0 0 setrgbcolor fill 0 setgray 280 200 moveto 380 280 lineto 330 200 lineto pathbbox 2 index sub exch 3 index sub exch rectstroke newpath 20 40 moveto 100 150 200 -60 300 90 curveto [12 6 2 6] 5 setdash 5 setlinewidth 1 setlinecap reversepath stroke gsave 340 80 40 0 360 arc clip newpath 300 40 40 80 rectfill 0 0 1 setrgbcolor initclip 370 20 20 20 rectfill grestore`
);
eps(
  'clip-stack',
  `gsave 100 150 90 0 360 arc clip newpath gsave 100 150 100 100 rectclip 1 0 0 0 setcmykcolor 0 0 400 300 rectfill grestore 0 1 0 0 setcmykcolor 0 0 100 150 rectfill grestore gsave 220 60 moveto 380 60 lineto 250 200 lineto 300 20 lineto 350 200 lineto closepath eoclip newpath 0 0 1 0 setcmykcolor 200 0 200 300 rectfill grestore 0 0 0 1 setcmykcolor 200 240 180 40 rectfill`
);
eps(
  'colour-spaces',
  `/b { 40 60 rectfill } def .2 setgray 10 220 b 1 .5 0 setrgbcolor 60 220 b .6 1 1 sethsbcolor 110 220 b .3 .7 0 .1 setcmykcolor 160 220 b
[/CIEBasedABC << /RangeABC [0 1 0 1 0 1] /DecodeABC [{2.2 exp} bind dup dup] /MatrixABC [.4124 .2126 .0193 .3576 .7152 .1192 .1805 .0722 .9505] /WhitePoint [.9505 1 1.089] >>] setcolorspace .9 .2 .1 setcolor 210 220 b
[/CIEBasedA << /DecodeA {2.2 exp} bind /MatrixA [.9505 1 1.089] /WhitePoint [.9505 1 1.089] >>] setcolorspace .5 setcolor 260 220 b
[/Separation (Ink Orange) /DeviceCMYK { 0 exch dup .6 mul exch 0 }] setcolorspace 1 setcolor 10 130 b .5 setcolor 60 130 b
[/Separation /All /DeviceGray { 1 exch sub }] setcolorspace 1 setcolor 110 130 b [/Separation /None /DeviceGray { 1 exch sub }] setcolorspace 1 setcolor 160 130 b
[/DeviceN [/Cyan /Black] /DeviceCMYK { 0 exch 0 exch }] setcolorspace 1 .3 setcolor 210 130 b [/DeviceN [/Magenta (Ink Violet)] /DeviceCMYK { dup .7 mul 3 1 roll .9 mul add dup 1 gt { pop 1 } if 0 0 }] setcolorspace .2 .8 setcolor 260 130 b
[/Separation (Ink Orange) /DeviceCMYK { 0 exch dup .6 mul exch 0 }] setcolorspace 0 1 10 { dup 10 div setcolor 36 mul 10 add 40 34 60 rectfill } for`
);
eps(
  'overprint',
  `1 0 0 0 setcmykcolor 20 40 360 220 rectfill true setoverprint 0 1 0 0 setcmykcolor 40 60 80 180 rectfill 0 0 0 1 setcmykcolor 160 60 80 180 rectfill false setoverprint 0 0 1 0 setcmykcolor 280 60 80 180 rectfill`
);
eps(
  'forms',
  `/f << /FormType 1 /BBox [0 0 50 50] /Matrix [1 0 0 1 0 0] /PaintProc { pop 0 1 1 0 setcmykcolor 0 0 70 30 rectfill 1 0 0 0 setcmykcolor 25 35 20 0 360 arc fill } >> def f execform gsave 100 100 translate 30 rotate 2 2 scale f execform grestore gsave 300 200 translate -1 1 scale f execform grestore`
);
eps(
  'programs',
  `/tree { dup 4 lt { pop } { dup 0 exch rlineto currentpoint stroke moveto gsave currentpoint translate 28 rotate 0 0 moveto dup .7 mul tree grestore gsave currentpoint translate -32 rotate 0 0 moveto .7 mul tree grestore } ifelse } def 0 .5 .2 setrgbcolor 200 20 moveto 70 tree
/n 0 def { n 12 ge { exit } if gsave 40 260 translate n 30 mul rotate n 12 div 1 1 sethsbcolor 8 0 20 5 rectfill grestore /n n 1 add def } loop 1 1 5 { /i exch def 300 i 15 mul add 250 5 0 360 arc i 2 mod 0 eq { fill } { stroke } ifelse } for { 1 0 div } stopped { pop pop } if 0 setgray 340 60 40 40 rectfill`
);
eps('line-ends-cr', '0 1 0 0 setcmykcolor\n60 60 280 180 rectfill % a comment ends here\n0 0 0 1 setcmykcolor 100 100 200 100 rectfill', { end: '\r' });
eps('line-ends-crlf', '0 1 0 0 setcmykcolor\n60 60 280 180 rectfill % a comment\n(a string \\\nbroken) pop 0 0 0 1 setcmykcolor 100 100 200 100 rectfill', {
  end: '\r\n'
});
eps('box-at-end', '1 0 0 0 setcmykcolor 60 60 280 180 rectfill\n%%Trailer\n%%BoundingBox: 0 0 400 300', { head: '' });
writeFileSync(
  join(out, 'ps-box-not-at-zero.eps'),
  '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: -200 500 200 800\n%%EndComments\n1 0 0 0 setcmykcolor -180 520 200 200 rectfill 0 1 0 0 setcmykcolor 0 650 100 0 360 arc fill\n%%EOF\n'
);
names.push('box-not-at-zero');
writeFileSync(join(out, 'postscript.txt'), names.map((n) => `ps-${n}`).join('\n'));
console.log(names.length, 'PostScript samples');
