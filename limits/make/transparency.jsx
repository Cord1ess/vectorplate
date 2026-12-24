var MODES = [
  ['NORMAL', BlendModes.NORMAL],
  ['MULTIPLY', BlendModes.MULTIPLY],
  ['SCREEN', BlendModes.SCREEN],
  ['OVERLAY', BlendModes.OVERLAY],
  ['SOFTLIGHT', BlendModes.SOFTLIGHT],
  ['HARDLIGHT', BlendModes.HARDLIGHT],
  ['COLORDODGE', BlendModes.COLORDODGE],
  ['COLORBURN', BlendModes.COLORBURN],
  ['DARKEN', BlendModes.DARKEN],
  ['LIGHTEN', BlendModes.LIGHTEN],
  ['DIFFERENCE', BlendModes.DIFFERENCE],
  ['EXCLUSION', BlendModes.EXCLUSION],
  ['HUE', BlendModes.HUE],
  ['SATURATION', BlendModes.SATURATIONBLEND],
  ['COLOR', BlendModes.COLORBLEND],
  ['LUMINOSITY', BlendModes.LUMINOSITY]
];
function modes(d, base, top) {
  for (var i = 0; i < 16; i++) {
    var x = 12 + (i % 4) * 97,
      y = 10 + Math.floor(i / 4) * 72;
    for (var k = 0; k < base.length; k++) rect(d, x, y + k * (60 / base.length), 88, 60 / base.length, base[k]);
    for (k = 0; k < top.length; k++) rect(d, x + 8 + k * (72 / top.length), y + 5, 72 / top.length, 50, top[k]).blendingMode = MODES[i][1];
  }
}
make('blend-modes-cmyk', function (d) {
  modes(d, [cmyk(70, 10, 0, 0), cmyk(0, 40, 80, 20), cmyk(0, 0, 0, 60)], [cmyk(0, 80, 20, 0), cmyk(20, 0, 90, 0), cmyk(0, 0, 0, 50)]);
});
make(
  'blend-modes-rgb',
  function (d) {
    modes(d, [rgb(40, 120, 220), rgb(230, 160, 40), rgb(110, 110, 110)], [rgb(220, 40, 120), rgb(200, 230, 30), rgb(128, 128, 128)]);
  },
  { rgb: true }
);
make('blend-spot', function (d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0));
  rect(d, 20, 20, 360, 120, tint(s, 100));
  rect(d, 20, 150, 360, 120, C);
  for (var i = 0; i < 4; i++)
    for (var y = 0; y < 2; y++) rect(d, 35 + i * 88, 45 + y * 130, 65, 70, i % 2 ? tint(s, 60) : cmyk(60, 0, 40, 0)).blendingMode = MODES[[1, 1, 3, 8][i]][1];
});
make('opacity-nesting', function (d) {
  rect(d, 0, 120, 400, 60, K);
  var a = oval(d, 20, 60, 100, 100, C),
    b = oval(d, 70, 100, 100, 100, M);
  a.opacity = 50;
  b.opacity = 50;
  var g = group(d, [oval(d, 210, 60, 100, 100, C), oval(d, 260, 100, 100, 100, M)]);
  g.opacity = 50;
  var in1 = group(d, [rect(d, 40, 215, 100, 60, Y), rect(d, 80, 235, 100, 50, RED)]);
  in1.opacity = 60;
  var out = group(d, [rect(d, 20, 205, 60, 60, BLUE), in1]);
  out.opacity = 60;
  var s = rect(d, 240, 220, 120, 55, C, K, 14);
  s.opacity = 40;
});
make('isolated-and-knockout', function (d) {
  function trio(x, y) {
    return group(d, [oval(d, x, y, 60, 60, C), oval(d, x + 30, y, 60, 60, M), oval(d, x + 15, y + 26, 60, 60, Y)]);
  }
  rect(d, 0, 0, 400, 300, cmyk(0, 20, 60, 0));
  var kinds = [
    [false, KnockoutState.DISABLED],
    [true, KnockoutState.DISABLED],
    [false, KnockoutState.ENABLED],
    [true, KnockoutState.ENABLED]
  ];
  for (var i = 0; i < 4; i++)
    for (var y = 0; y < 2; y++) {
      var g = trio(6 + i * 98, 20 + y * 140);
      g.isolated = kinds[i][0];
      g.artworkKnockout = kinds[i][1];
      for (var k = 0; k < 3; k++)
        if (y) g.pathItems[k].opacity = 50;
        else g.pathItems[k].blendingMode = BlendModes.MULTIPLY;
    }
});
make('blend-in-clip-group', function (d) {
  rect(d, 0, 0, 400, 300, C);
  var m = oval(d, 60, 40, 280, 220),
    a = rect(d, 60, 40, 140, 220, M),
    b = rect(d, 200, 40, 140, 220, Y);
  a.blendingMode = BlendModes.MULTIPLY;
  b.blendingMode = BlendModes.SCREEN;
  var g = group(d, [m, a, b]);
  m.clipping = true;
  g.clipped = true;
  g.opacity = 80;
});
make('mask-luminance', function (d) {}, { open: 'mask-luminance.svg' });
make('mask-nested', function (d) {}, { open: 'mask-nested.svg' });
make('mask-gradient', function (d) {}, { open: 'mask-gradient.svg' });
make('mask-colours', function (d) {}, { open: 'mask-colours.svg' });
make('svg-blend-and-opacity', function (d) {}, { open: 'blend.svg', rgb: true });
make('svg-gradient-matrix', function (d) {}, { open: 'gradient-matrix.svg', rgb: true });
make('pattern-simple', function (d) {}, { open: 'pattern-simple.svg' });
make('pattern-turned', function (d) {}, { open: 'pattern-turned.svg' });
make('pattern-rich', function (d) {}, { open: 'pattern-rich.svg' });
