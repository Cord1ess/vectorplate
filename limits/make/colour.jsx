make('colour-cmyk-steps', function (d) {
  for (var i = 0; i < 11; i++) {
    var x = 18 + i * 33;
    rect(d, x, 15, 33, 40, cmyk(i * 10, 0, 0, 0));
    rect(d, x, 55, 33, 40, cmyk(0, i * 10, 0, 0));
    rect(d, x, 95, 33, 40, cmyk(0, 0, i * 10, 0));
    rect(d, x, 135, 33, 40, cmyk(0, 0, 0, i * 10));
    rect(d, x, 175, 33, 40, cmyk(i * 10, i * 8, i * 8, 0));
    rect(d, x, 215, 33, 40, cmyk(75, 68, 67, i * 10));
    rect(d, x, 255, 33, 30, gray(i * 10));
  }
});
make(
  'colour-rgb-steps',
  function (d) {
    for (var i = 0; i < 11; i++) {
      var x = 18 + i * 33,
        v = i * 25.5;
      rect(d, x, 15, 33, 45, rgb(v, 0, 0));
      rect(d, x, 60, 33, 45, rgb(0, v, 0));
      rect(d, x, 105, 33, 45, rgb(0, 0, v));
      rect(d, x, 150, 33, 45, rgb(v, v, v));
      rect(d, x, 195, 33, 45, rgb(255, v, 0));
      rect(d, x, 240, 33, 45, rgb(v, 255 - v, 255));
    }
  },
  { rgb: true }
);
make('colour-spots', function (d) {
  var a = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0)),
    b = spot(d, 'Ink Violet', cmyk(70, 90, 0, 0)),
    g = spot(d, 'Global mix', cmyk(80, 10, 45, 0), ColorModel.PROCESS),
    r = d.spots.getByName('[Registration]');
  for (var i = 0; i < 5; i++) {
    var t = 100 - i * 20;
    rect(d, 20 + i * 72, 20, 60, 50, tint(a, t));
    rect(d, 20 + i * 72, 80, 60, 50, tint(b, t));
    rect(d, 20 + i * 72, 140, 60, 50, tint(g, t));
  }
  rect(d, 20, 205, 100, 70, null, tint(a, 100), 12);
  rect(d, 150, 205, 100, 70, tint(b, 50), tint(g, 100), 6);
  pen(
    d,
    [
      [280, 210],
      [380, 210]
    ],
    false,
    null,
    tint(r, 100),
    2
  );
  pen(
    d,
    [
      [330, 200],
      [330, 280]
    ],
    false,
    null,
    tint(r, 100),
    2
  );
});
make('colour-spots-15', function (d) {
  for (var i = 0; i < 15; i++) {
    var s = spot(d, 'Ink ' + (i + 1), cmyk(i * 6, 100 - i * 6, (i * 37) % 100, 0));
    rect(d, 20 + (i % 5) * 73, 20 + Math.floor(i / 5) * 90, 65, 80, tint(s, 100));
  }
});
make('colour-spot-names', function (d) {
  var n = ['PANTONE 7473 C', 'Gold (foil)', 'Back\\slash', 'বেগুনি', 'Straße é', 'All', 'None', '金色', 'a/b%c', 'Black 2'];
  for (var i = 0; i < n.length; i++)
    try {
      rect(d, 20 + (i % 5) * 73, 20 + Math.floor(i / 5) * 130, 65, 110, tint(spot(d, n[i], cmyk(i * 10, 90 - i * 9, 60, 0)), 100));
    } catch (e) {}
});
make(
  'colour-spots-in-rgb',
  function (d) {
    var a = spot(d, 'Ink Orange', rgb(255, 120, 0));
    for (var i = 0; i < 5; i++) rect(d, 20 + i * 72, 40, 60, 200, tint(a, 100 - i * 20));
  },
  { rgb: true }
);
make('colour-lab-spot', function (d) {
  d.swatches.add();
  var v = new LabColor();
  v.l = 60;
  v.a = 70;
  v.b = 50;
  var s = d.spots.add();
  s.name = 'Lab ink';
  s.colorType = ColorModel.SPOT;
  s.color = v;
  rect(d, 30, 30, 150, 240, tint(s, 100));
  rect(d, 210, 30, 150, 240, tint(s, 40));
});
make('overprint', function (d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0));
  rect(d, 20, 20, 360, 110, cmyk(80, 0, 0, 0));
  rect(d, 20, 160, 360, 110, tint(s, 100));
  var tops = [K, cmyk(0, 100, 0, 0), cmyk(40, 0, 0, 0), cmyk(0, 0, 0, 0), tint(s, 50)];
  for (var i = 0; i < 5; i++)
    for (var y = 0; y < 2; y++) {
      var p = rect(d, 30 + i * 70, 40 + y * 140, 55, 30, tops[i]);
      p.fillOverprint = true;
      var q = rect(d, 34 + i * 70, 84 + y * 140, 47, 26, null, tops[i], 6);
      q.strokeOverprint = true;
    }
});
make('gradient-linear', function (d) {
  var two = ramp(d, 'two', false, [
      [0, C],
      [100, M]
    ]),
    many = ramp(d, 'many', false, [
      [0, C],
      [20, Y],
      [45, M],
      [46, K],
      [80, GREEN],
      [100, cmyk(0, 0, 0, 0)]
    ]),
    mid = ramp(d, 'mid', false, [
      [0, K, 100, 20],
      [100, cmyk(0, 0, 0, 0)]
    ]),
    part = ramp(d, 'part', false, [
      [30, RED],
      [60, BLUE]
    ]);
  rect(d, 20, 20, 170, 55, two);
  rect(d, 210, 20, 170, 55, many);
  rect(d, 20, 90, 170, 55, mid);
  rect(d, 210, 90, 170, 55, part);
  var a = [30, 90, 145, 270];
  for (var i = 0; i < 4; i++) {
    var o = rect(d, 20 + i * 92, 170, 80, 100, two);
    o.rotate(0);
    var g = o.fillColor;
    g.angle = a[i];
    o.fillColor = g;
  }
});
make('gradient-radial', function (d) {
  var r = ramp(d, 'r', true, [
    [0, Y],
    [50, RED],
    [100, K]
  ]);
  oval(d, 20, 20, 110, 110, r);
  rect(d, 150, 20, 110, 110, r);
  rect(d, 280, 20, 100, 60, r);
  var o = oval(d, 20, 160, 110, 110, r),
    g = o.fillColor;
  g.hiliteLength = 70;
  g.hiliteAngle = 45;
  o.fillColor = g;
  var e = oval(d, 170, 160, 100, 100, r);
  e.resize(180, 60, true, true, true);
  e.rotate(25);
  var s = rect(d, 310, 170, 70, 90, r);
  s.fillColor.origin = [320, 100];
});
make('gradient-see-through', function (d) {
  for (var i = 0; i < 14; i++) rect(d, 0, i * 22, 400, 11, K);
  var a = ramp(d, 'a', false, [
      [0, C, 100],
      [100, C, 0]
    ]),
    b = ramp(d, 'b', true, [
      [0, M, 100],
      [60, Y, 30],
      [100, M, 0]
    ]),
    c = ramp(d, 'c', false, [
      [0, RED, 0],
      [50, RED, 100],
      [100, BLUE, 0]
    ]);
  rect(d, 20, 20, 160, 110, a);
  oval(d, 220, 20, 150, 110, b);
  rect(d, 20, 160, 160, 110, c);
  var r = rect(d, 230, 165, 130, 100, a);
  r.rotate(30);
  r.opacity = 70;
});
make('gradient-stroke', function (d) {
  var a = ramp(d, 'a', false, [
      [0, C],
      [50, Y],
      [100, M]
    ]),
    r = ramp(d, 'r', true, [
      [0, Y],
      [100, BLUE]
    ]);
  rect(d, 40, 40, 130, 90, null, a, 20);
  oval(d, 230, 40, 130, 90, null, r, 20);
  pen(
    d,
    [
      [40, 180],
      [120, 260],
      [200, 180],
      [360, 260]
    ],
    false,
    null,
    a,
    16
  );
});
make('gradient-spot', function (d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0)),
    v = spot(d, 'Ink Violet', cmyk(70, 90, 0, 0));
  rect(
    d,
    20,
    20,
    360,
    75,
    ramp(d, 'a', false, [
      [0, tint(s, 100)],
      [100, tint(s, 0)]
    ])
  );
  rect(
    d,
    20,
    110,
    360,
    75,
    ramp(d, 'b', false, [
      [0, tint(s, 100)],
      [100, tint(v, 100)]
    ])
  );
  rect(
    d,
    20,
    200,
    360,
    75,
    ramp(d, 'c', true, [
      [0, C],
      [100, tint(v, 100)]
    ])
  );
});
make(
  'gradient-rgb',
  function (d) {
    rect(
      d,
      20,
      20,
      360,
      75,
      ramp(d, 'a', false, [
        [0, rgb(255, 0, 0)],
        [100, rgb(0, 255, 0)]
      ])
    );
    rect(
      d,
      20,
      110,
      360,
      75,
      ramp(d, 'b', false, [
        [0, rgb(0, 0, 255)],
        [50, rgb(255, 255, 0)],
        [100, rgb(255, 0, 255)]
      ])
    );
    oval(
      d,
      120,
      195,
      160,
      90,
      ramp(d, 'c', true, [
        [0, rgb(255, 255, 255)],
        [100, rgb(20, 40, 160)]
      ])
    );
  },
  { rgb: true }
);
make('gradient-on-group-of-shapes', function (d) {
  var g = ramp(d, 'g', false, [
      [0, C],
      [100, RED]
    ]),
    c = d.compoundPathItems.add();
  for (var i = 0; i < 6; i++) {
    var p = c.pathItems.add();
    p.setEntirePath([
      [20 + i * 62, 60],
      [65 + i * 62, 60],
      [65 + i * 62, 240],
      [20 + i * 62, 240]
    ]);
    p.closed = true;
  }
  look(c.pathItems[0], g);
});
