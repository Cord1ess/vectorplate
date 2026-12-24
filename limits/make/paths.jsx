make('path-fill-rules', function (d) {
  star(d, 90, 80, 70, 30, 5, C);
  var pts = [
    [200, 20],
    [240, 140],
    [150, 60],
    [250, 60],
    [160, 140]
  ];
  var a = pen(d, pts, true, M);
  a.evenodd = false;
  var p2 = [];
  for (var i = 0; i < 5; i++) p2.push([pts[i][0] + 120, pts[i][1]]);
  var b = pen(d, p2, true, M);
  b.evenodd = true;
  pen(
    d,
    [
      [20, 180],
      [100, 180],
      [60, 270]
    ],
    false,
    Y,
    K,
    3
  );
  rect(d, 130, 180, 80, 80, C, M, 8);
  pen(
    d,
    [
      [240, 180],
      [320, 180],
      [320, 260]
    ],
    false,
    null,
    K,
    6
  );
  pen(
    d,
    [
      [360, 200],
      [360, 200]
    ],
    false,
    null,
    K,
    12
  ).strokeCap = StrokeCap.ROUNDENDCAP;
});
make('path-compound', function (d) {
  function ring(x, y, odd) {
    var c = d.compoundPathItems.add();
    var sizes = [100, 70, 40];
    for (var i = 0; i < 3; i++) {
      var p = c.pathItems.add();
      var s = sizes[i];
      p.setEntirePath([
        [x - s / 2, H - y - s / 2],
        [x + s / 2, H - y - s / 2],
        [x + s / 2, H - y + s / 2],
        [x - s / 2, H - y + s / 2]
      ]);
      p.closed = true;
      p.evenodd = odd;
    }
    look(c.pathItems[0], C, K, 2);
    for (i = 0; i < 3; i++) c.pathItems[i].evenodd = odd;
    return c;
  }
  ring(80, 80, true);
  ring(200, 80, false);
  var a = oval(d, 260, 30, 100, 100, M),
    b = oval(d, 285, 55, 50, 50, M);
  menu(d, [a, b], 'compoundPath');
  var t = words(d, 20, 170, 'ABOQ8', 100, 'Arial-Black');
  var g = t.createOutline();
  g.compoundPathItems[0].pathItems[0].fillColor = ramp(d, 'g', false, [
    [0, C],
    [100, M]
  ]);
});
make('stroke-caps-joins', function (d) {
  var caps = [StrokeCap.BUTTENDCAP, StrokeCap.ROUNDENDCAP, StrokeCap.PROJECTINGENDCAP],
    joins = [StrokeJoin.MITERENDJOIN, StrokeJoin.ROUNDENDJOIN, StrokeJoin.BEVELENDJOIN];
  for (var c = 0; c < 3; c++)
    for (var j = 0; j < 3; j++) {
      var x = 20 + j * 125,
        y = 20 + c * 90;
      var p = pen(
        d,
        [
          [x + 10, y + 65],
          [x + 45, y + 15],
          [x + 90, y + 65]
        ],
        false,
        null,
        BLUE,
        16
      );
      p.strokeCap = caps[c];
      p.strokeJoin = joins[j];
      pen(
        d,
        [
          [x + 10, y + 65],
          [x + 45, y + 15],
          [x + 90, y + 65]
        ],
        false,
        null,
        Y,
        1
      );
    }
});
make('stroke-miter-limit', function (d) {
  var limits = [1, 2, 4, 10, 40];
  for (var i = 0; i < 5; i++) {
    var p = pen(
      d,
      [
        [20 + i * 75, 250],
        [40 + i * 75, 80],
        [60 + i * 75, 250]
      ],
      false,
      null,
      K,
      10
    );
    p.strokeJoin = StrokeJoin.MITERENDJOIN;
    p.strokeMiterLimit = limits[i];
  }
});
make('stroke-dashes', function (d) {
  var dashes = [[12], [12, 4], [0, 14], [20, 6, 2, 6], [1, 1], [30, 10, 5, 3, 8, 12]];
  for (var i = 0; i < 6; i++) {
    var p = pen(
      d,
      [
        [20, 25 + i * 28],
        [380, 25 + i * 28]
      ],
      false,
      null,
      K,
      8
    );
    p.strokeDashes = dashes[i];
    if (i % 2 === 0) p.strokeCap = StrokeCap.ROUNDENDCAP;
    p.strokeDashOffset = i * 3;
  }
  var r = rect(d, 30, 200, 130, 80, null, M, 6);
  r.strokeDashes = [18, 9];
  var o = oval(d, 220, 200, 130, 80, C, K, 3);
  o.strokeDashes = [6, 3];
});
make('stroke-widths', function (d) {
  var w = [0.01, 0.1, 0.25, 0.5, 1, 2, 5, 12, 40];
  for (var i = 0; i < w.length; i++)
    pen(
      d,
      [
        [25 + i * 38 + i * i * 0.9, 20],
        [25 + i * 38 + i * i * 0.9, 280]
      ],
      false,
      null,
      K,
      w[i]
    );
});
make('stroke-not-scaled', function (d) {
  var a = oval(d, 30, 40, 100, 100, C, K, 10);
  a.resize(150, 60, true, true, true, true, 100);
  var b = oval(d, 230, 40, 100, 100, C, K, 10);
  b.resize(150, 60, true, true, true, true, 40);
  var c = rect(d, 60, 180, 80, 80, M, K, 8);
  c.rotate(33);
});
make('clip-kinds', function (d) {
  function stripes(x, y) {
    var list = [];
    for (var i = 0; i < 10; i++) list.push(rect(d, x, y + i * 12, 110, 6, i % 2 ? M : C));
    return list;
  }
  function clip(shape, art) {
    var g = group(d, [shape].concat(art));
    shape.clipping = true;
    g.clipped = true;
    return g;
  }
  clip(oval(d, 20, 20, 110, 110), stripes(20, 15));
  clip(star(d, 200, 75, 60, 25, 5), stripes(145, 15));
  var inner = clip(oval(d, 290, 40, 70, 70), stripes(270, 15));
  clip(rect(d, 300, 20, 90, 60), [inner]);
  var a = oval(d, 20, 160, 110, 110),
    b = oval(d, 50, 190, 50, 50);
  menu(d, [a, b], 'compoundPath');
  var hole = d.compoundPathItems[0];
  var arts = stripes(20, 155);
  arts.unshift(hole);
  hole.zOrder(ZOrderMethod.BRINGTOFRONT);
  menu(d, arts, 'makeMask');
  var t = words(d, 150, 160, 'CLIP', 60, 'Arial-Black');
  var s = stripes(150, 160);
  for (var i = 0; i < 10; i++) s[i].width = 200;
  t.zOrder(ZOrderMethod.BRINGTOFRONT);
  menu(d, [t].concat(s), 'makeMask');
  var painted = clip(rect(d, 180, 240, 160, 45), stripes(190, 230));
  painted.pathItems[0].filled = true;
  painted.pathItems[0].fillColor = Y;
  painted.pathItems[0].stroked = true;
  painted.pathItems[0].strokeColor = K;
  painted.pathItems[0].strokeWidth = 4;
});
make('path-many-anchors', function (d) {
  var p = [],
    n = 990;
  for (var i = 0; i < n; i++) {
    var a = (i / n) * Math.PI * 2,
      r = 100 + 25 * Math.sin(a * 40);
    p.push([200 + r * Math.cos(a), 150 + r * Math.sin(a)]);
  }
  pen(d, p, true, C, K, 0.5);
});
make('path-guides-and-hidden', function (d) {
  rect(d, 40, 40, 120, 100, C);
  var g = rect(d, 60, 60, 300, 200, null, K, 1);
  g.guides = true;
  var h = rect(d, 200, 40, 120, 100, M);
  h.hidden = true;
  var l = rect(d, 40, 170, 120, 100, Y);
  l.locked = true;
  var layer = d.layers.add();
  layer.name = 'Hidden';
  rect(layer, 200, 170, 120, 100, K);
  layer.visible = false;
  var np = d.layers.add();
  np.name = 'Not printed';
  rect(np, 230, 190, 60, 60, GREEN);
  np.printable = false;
  var dim = d.layers.add();
  dim.name = 'Dimmed';
  rect(dim, 330, 40, 50, 230, RED);
  dim.dimPlacedImages = true;
});
make('layers-nested', function (d) {
  var layer = d.layers[0];
  for (var i = 0; i < 12; i++) {
    layer = layer.layers.add();
    layer.name = 'Level ' + (i + 1);
    look(layer.pathItems.rectangle(H - 15 - i * 11, 20 + i * 15, 360 - i * 30, 270 - i * 22), cmyk(i * 8, 100 - i * 8, 30, 0));
  }
  d.layers[0].layers[0].layers[0].opacity = 60;
});
make('art-over-the-edge', function (d) {
  oval(d, -80, -60, 250, 250, C);
  rect(d, 300, 200, 300, 300, M);
  pen(
    d,
    [
      [-500, 150],
      [900, 150]
    ],
    false,
    null,
    K,
    5
  );
});
