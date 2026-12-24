function shapes(d) {
  return [
    star(d, 75, 80, 50, 22, 5, RED),
    rect(d, 150, 35, 90, 90, C, K, 4),
    oval(d, 285, 35, 90, 90, M),
    rect(
      d,
      30,
      180,
      90,
      80,
      ramp(d, 'g', false, [
        [0, Y],
        [100, BLUE]
      ])
    ),
    pen(
      d,
      [
        [160, 250],
        [200, 180],
        [240, 250]
      ],
      false,
      null,
      K,
      10
    ),
    words(d, 280, 180, 'Fx', 70, 'Arial-Black', GREEN)
  ];
}
function all(name, effectName, data, inner, opts) {
  make(
    'effect-' + name,
    function (d) {
      var s = shapes(d);
      for (var i = 0; i < s.length; i++) effect(s[i], effectName, data, inner);
    },
    opts
  );
}
all('drop-shadow', 'Adobe Drop Shadow', 'R blur 5 R horz 7 R vert 7 R opac 0.75 I blnd 1 B usePSLBlur 1 I csrc 1 R dark 100 B pair 1 ');
all('blur', 'Adobe PSL Gaussian Blur', 'R blur 6 ');
all('feather', 'Adobe Fuzzy Mask', 'R Radius 12 ');
all('outer-glow', 'Adobe Outer Glow', 'R blur 10 R opac 0.9 I blnd 0 ');
all('inner-glow', 'Adobe Inner Glow', 'R blur 10 R opac 0.9 I blnd 0 I gtyp 1 ');
all('round-corners', 'Adobe Round Corners', 'R radius 12 ');
all('zigzag', 'Adobe Zigzag', 'R amount 6 R ridges 5 R roundness 0 R relAmount 0 R absoluteness 1 ');
all('roughen', 'Adobe Roughen', 'R asiz 5 R size 5 R absoluteness 1 R dtal 10 R roundness 0 ');
all('pucker', 'Adobe Punk and Bloat', 'R d_factor 40 ');
all('twist', 'Adobe Twirl', 'R angle 60 ');
all(
  'transform-copies',
  'Adobe Transform',
  'R scaleH_Percent 85 R scaleV_Percent 85 R scaleH_Factor 0.85 R scaleV_Factor 0.85 R moveH_Pts 8 R moveV_Pts -8 R rotate_Degrees 12 R rotate_Radians 0.2094 I numCopies 4 I pinPoint 4 B scaleLines 0 B transformPatterns 1 B transformObjects 1 B reflectX 0 B reflectY 0 B randomize 0 '
);
all('offset-path', 'Adobe Offset Path', 'R ofst 8 R mlim 4 I jntp 0 ');
all('warp-arc', 'Adobe Deform', 'I DeformStyle 1 R DeformValue 0.5 R DeformHoriz 0 R DeformVert 0 B Rotate 0 ');
all('outline-stroke', 'Adobe Outline Stroke', '');
make('effect-stacked', function (d) {
  var s = shapes(d);
  for (var i = 0; i < s.length; i++) {
    effect(s[i], 'Adobe Round Corners', 'R radius 10 ');
    effect(
      s[i],
      'Adobe Transform',
      'R scaleH_Factor 1 R scaleV_Factor 1 R scaleH_Percent 100 R scaleV_Percent 100 R moveH_Pts 0 R moveV_Pts 0 R rotate_Degrees 20 R rotate_Radians 0.349 I numCopies 2 I pinPoint 4 B transformObjects 1 '
    );
    effect(s[i], 'Adobe PSL Gaussian Blur', 'R blur 1.5 ');
  }
});
make('effect-on-group', function (d) {
  var g = group(d, shapes(d));
  effect(g, 'Adobe Drop Shadow', 'R blur 4 R horz 6 R vert 6 R opac 0.6 I blnd 1 B usePSLBlur 1 I csrc 1 R dark 100 B pair 1 ');
});
make('effect-expanded', function (d) {
  var s = shapes(d);
  for (var i = 0; i < s.length; i++)
    effect(s[i], 'Adobe Drop Shadow', 'R blur 5 R horz 7 R vert 7 R opac 0.75 I blnd 1 B usePSLBlur 1 I csrc 1 R dark 100 B pair 1 ');
  app.redraw();
  app.executeMenuCommand('selectall');
  app.executeMenuCommand('expandStyle');
});
