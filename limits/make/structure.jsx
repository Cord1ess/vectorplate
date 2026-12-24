make('blend-steps', function (d) {
  menu(d, [star(d, 60, 80, 45, 20, 5, C), oval(d, 300, 40, 80, 80, M)], 'Path Blend Make');
  menu(
    d,
    [
      pen(
        d,
        [
          [30, 180],
          [120, 280]
        ],
        false,
        null,
        RED,
        1
      ),
      pen(
        d,
        [
          [250, 170],
          [370, 280]
        ],
        false,
        null,
        BLUE,
        6
      )
    ],
    'Path Blend Make'
  );
});
make('envelope-top-object', function (d) {
  menu(d, [words(d, 40, 60, 'ENVELOPE', 50, 'Arial-Black', BLUE), rect(d, 40, 130, 280, 20, RED), star(d, 200, 150, 130, 80, 6, null, K, 1)], 'Make Envelope');
});
make('live-paint', function (d) {
  menu(d, [oval(d, 60, 50, 160, 160, C, K, 3), oval(d, 160, 90, 160, 160, M, K, 3)], 'Make Planet X');
});
var FINDERS = [
  'Live Pathfinder Add',
  'Live Pathfinder Intersect',
  'Live Pathfinder Exclude',
  'Live Pathfinder Subtract',
  'Live Pathfinder Minus Back',
  'Live Pathfinder Divide',
  'Live Pathfinder Trim',
  'Live Pathfinder Merge',
  'Live Pathfinder Crop',
  'Live Pathfinder Outline'
];
make('pathfinder-live', function (d) {
  for (var i = 0; i < 10; i++) {
    var x = 12 + (i % 5) * 78,
      y = 30 + Math.floor(i / 5) * 130;
    var g = group(d, [oval(d, x, y, 48, 70, C), oval(d, x + 22, y + 15, 48, 70, M)]);
    menu(d, [g], FINDERS[i]);
  }
});
make('symbols', function (d) {
  var a = star(d, 60, 60, 40, 18, 5, RED, K, 2),
    s = d.symbols.add(a);
  a.remove();
  for (var i = 0; i < 6; i++) {
    var n = d.symbolItems.add(s);
    n.position = [15 + (i % 3) * 130, H - 15 - Math.floor(i / 3) * 140];
    n.resize(60 + i * 15, 100);
    n.rotate(i * 20);
    if (i > 3) n.opacity = 50;
  }
});
make('symbols-in-symbols', function (d) {
  var a = oval(d, 20, 20, 30, 30, C, K, 2),
    s = d.symbols.add(a);
  a.remove();
  var list = [];
  for (var i = 0; i < 4; i++) {
    var n = d.symbolItems.add(s);
    n.position = [30 + i * 25, 250 - i * 15];
    list.push(n);
  }
  var g = group(d, list),
    t = d.symbols.add(g);
  g.remove();
  for (i = 0; i < 3; i++) {
    var m = d.symbolItems.add(t);
    m.position = [20 + i * 125, 270 - i * 60];
    m.rotate(i * 30);
  }
});
make('brushes', function (d) {
  var y = 15,
    n = '';
  for (var i = 0; i < d.brushes.length; i++) {
    var p = pen(
      d,
      [
        [20, y],
        [140, y + 14],
        [260, y - 8],
        [380, y + 8]
      ],
      false,
      null,
      i % 2 ? RED : K,
      1
    );
    d.brushes[i].applyTo(p);
    y += 28;
    n += d.brushes[i].name + ', ';
  }
  return n;
});
make('brush-on-closed-shapes', function (d) {
  for (var i = 0; i < Math.min(6, d.brushes.length); i++)
    d.brushes[i].applyTo(
      i % 2
        ? oval(d, 20 + (i % 3) * 125, 20 + Math.floor(i / 3) * 140, 100, 100, null, BLUE, 1)
        : rect(d, 20 + (i % 3) * 125, 20 + Math.floor(i / 3) * 140, 100, 100, Y, BLUE, 1)
    );
});
make('styles', function (d) {
  var n = '';
  for (var i = 0; i < d.graphicStyles.length; i++) {
    d.graphicStyles[i].applyTo(
      i % 2 ? oval(d, 20 + (i % 4) * 95, 30 + Math.floor(i / 4) * 130, 75, 75, C) : rect(d, 20 + (i % 4) * 95, 30 + Math.floor(i / 4) * 130, 75, 75, C)
    );
    n += d.graphicStyles[i].name + ', ';
  }
  return n;
});
make('artboards-many', function (d) {
  d.artboards[0].name = 'বাংলা (front)';
  for (var i = 1; i < 60; i++)
    d.artboards.add([(i % 10) * 450, H - Math.floor(i / 10) * 350, (i % 10) * 450 + 400, -Math.floor(i / 10) * 350]).name = 'Board ' + (i + 1);
  for (i = 0; i < 60; i++) oval(d, (i % 10) * 450 + 50, Math.floor(i / 10) * 350 + 50, 300, 200, cmyk(i * 1.6, 100 - i * 1.6, 0, 0));
  d.artboards.setActiveArtboardIndex(0);
});
make('artboard-away-from-zero', function (d) {
  d.artboards[0].artboardRect = [-3000, 5000, -2600, 4700];
  d.rulerOrigin = [77, 33];
  var p = d.pathItems.ellipse(4970, -2970, 340, 240);
  look(p, C, K, 6);
  var q = d.pathItems.rectangle(5050, -3050, 150, 150);
  look(q, M);
});
make('artboard-tiny', function (d) {
  d.artboards[0].artboardRect = [0, 3, 4, 0];
  look(d.pathItems.ellipse(2.8, 0.3, 3.4, 2.6), C, K, 0.1);
});
make(
  'artboard-huge',
  function (d) {
    d.artboards[0].artboardRect = [-7000, 5000, 7000, -5000];
    look(d.pathItems.ellipse(4500, -6500, 13000, 9000), C, K, 200);
    var t = words(d, 0, 0, 'BIG', 1200, 'Arial-Black', Y);
    t.position = [-1500, 700];
  },
  { scale: 8 }
);
make('art-10000-shapes', function (d) {
  for (var i = 0; i < 2500; i++) rect(d, (i % 50) * 8, Math.floor(i / 50) * 6, 6, 4, cmyk(i % 100, (i * 7) % 100, (i * 13) % 100, 0));
  app.executeMenuCommand('selectall');
  app.executeMenuCommand('group');
  var g = d.groupItems[0];
  g.opacity = 70;
  for (i = 1; i < 4; i++) g.duplicate().translate(i * 1.5, i);
});
make('groups-25-deep', function (d) {
  var g = d.groupItems.add();
  for (var i = 0; i < 25; i++) {
    look(g.pathItems.rectangle(H - 5 - i * 2, 5 + i * 3, 390 - i * 6, 290 - i * 4), cmyk(i * 1.6, 100 - i * 1.6, 50, 0));
    g = g.groupItems.add();
  }
});
make('empty-document', function (d) {});
