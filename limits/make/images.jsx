function put(d, file, x, y, w, embed) {
  var p = d.placedItems.add();
  p.file = new File(PARTS + file);
  p.width = w;
  p.height = w;
  p.position = [x, H - y];
  if (embed) {
    p.embed();
    return d.rasterItems[0];
  }
  return p;
}
var KINDS = ['rgb.png', 'alpha.png', 'gray.png', 'bit.png', 'deep.png', 'photo.jpg', 'cmyk.tif', 'gray.tif', 'bit.tif', 'rgb.tif', 'cmyk.psd', 'indexed.png'];
for (var n = 0; n < KINDS.length; n++)
  (function (file) {
    make('image-' + file.replace('.', '-'), function (d) {
      rect(d, 0, 100, 400, 80, Y);
      put(d, file, 20, 20, 160, true);
      var r = put(d, file, 220, 60, 120, true);
      r.rotate(30);
      var s = put(d, file, 40, 200, 80, true);
      s.opacity = 50;
    });
  })(KINDS[n]);
make(
  'image-in-rgb',
  function (d) {
    rect(d, 0, 100, 400, 80, rgb(255, 220, 0));
    put(d, 'rgb.png', 20, 20, 160, true);
    put(d, 'alpha.png', 220, 60, 150, true);
    put(d, 'cmyk.tif', 40, 200, 80, true);
  },
  { rgb: true }
);
make('image-linked', function (d) {
  put(d, 'photo.jpg', 20, 20, 170, false);
  var r = put(d, 'alpha.png', 220, 60, 130, false);
  r.rotate(20);
});
make('image-linked-eps', function (d) {
  put(d, 'linked.eps', 60, 30, 240, false);
});
make('image-skewed-and-mirrored', function (d) {
  var a = put(d, 'photo.jpg', 20, 20, 130, true);
  a.transform(app.getScaleMatrix(-100, 100));
  var b = put(d, 'photo.jpg', 200, 40, 130, true),
    m = new Matrix();
  m.mValueA = 1;
  m.mValueB = 0.2;
  m.mValueC = 0.6;
  m.mValueD = 0.8;
  m.mValueTX = m.mValueTY = 0;
  b.transform(m);
});
make('image-clipped-and-multiplied', function (d) {
  rect(d, 0, 0, 400, 300, C);
  var a = put(d, 'photo.jpg', 40, 30, 200, true),
    m = oval(d, 50, 40, 170, 170);
  m.zOrder(ZOrderMethod.BRINGTOFRONT);
  menu(d, [a, m], 'makeMask');
  var b = put(d, 'photo.jpg', 250, 130, 130, true);
  b.blendingMode = BlendModes.MULTIPLY;
});
make('image-coloured-gray', function (d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0));
  var a = put(d, 'gray.tif', 20, 40, 160, true);
  a.colorize(M);
  var b = put(d, 'gray.tif', 210, 40, 160, true);
  b.colorize(tint(s, 100));
});
make(
  'image-large',
  function (d) {
    put(d, 'large.jpg', 20, 20, 260, true);
  },
  { noEps: true }
);
make('image-rasterised', function (d) {
  var a = star(d, 100, 100, 80, 35, 5, RED),
    o = new RasterizeOptions();
  o.resolution = 150;
  o.transparency = true;
  o.antiAliasingMethod = AntiAliasingMethod.ARTOPTIMIZED;
  d.rasterize(a, a.visibleBounds, o);
  var b = words(d, 200, 60, 'Raster', 48, 'Arial-Black', BLUE);
  o.colorModel = RasterizationColorModel.GRAYSCALE;
  d.rasterize(b, b.visibleBounds, o);
});
make('image-traced', function (d) {
  var p = put(d, 'photo.jpg', 60, 20, 250, true).trace();
  app.redraw();
});
