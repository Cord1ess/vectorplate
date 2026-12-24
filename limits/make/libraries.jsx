// Adobe's own libraries of brushes, styles, patterns and symbols, each put to use on one page.
var ROOT = app.path.fsName + '/Presets/en_US/';
if (!new Folder(ROOT).exists) ROOT = new File(app.path).parent.parent.parent.fsName + '/Presets/en_US/';
function library(name, file, draw) {
  make(
    'library-' + name,
    function (d) {
      for (var i = d.layers.length - 1; i >= 0; i--) {
        d.layers[i].locked = false;
        d.layers[i].visible = true;
      }
      app.executeMenuCommand('unlockAll');
      app.executeMenuCommand('selectall');
      app.executeMenuCommand('clear');
      d.artboards[0].artboardRect = [0, H, W, 0];
      return draw(d);
    },
    { open: '../' + 'parts/lib-' + name + '.ai' }
  );
}
function cells(n, most) {
  n = Math.min(n, most || 30);
  var cols = Math.ceil(Math.sqrt((n * 4) / 3));
  var rows = Math.ceil(n / cols);
  return {
    n: n,
    at: function (i) {
      return [((i % cols) * W) / cols + 6, (Math.floor(i / cols) * H) / rows + 6, W / cols - 12, H / rows - 12];
    }
  };
}
function styles(d) {
  var c = cells(d.graphicStyles.length);
  for (var i = 0; i < c.n; i++) {
    var b = c.at(i),
      s = Math.min(b[2], b[3]) * 0.8;
    d.graphicStyles[i].applyTo(rect(d, b[0] + 5, b[1] + 5, s, s, C));
  }
  return c.n + ' styles';
}
function brushes(d) {
  var c = cells(d.brushes.length);
  for (var i = 0; i < c.n; i++) {
    var b = c.at(i);
    d.brushes[i].applyTo(
      pen(
        d,
        [
          [b[0], b[1] + b[3] * 0.7],
          [b[0] + b[2] / 2, b[1] + b[3] * 0.3],
          [b[0] + b[2], b[1] + b[3] * 0.7]
        ],
        false,
        null,
        K,
        0.5
      )
    );
  }
  return c.n + ' brushes';
}
function symbols(d) {
  var c = cells(d.symbols.length);
  for (var i = 0; i < c.n; i++) {
    var b = c.at(i),
      s = d.symbolItems.add(d.symbols[i]),
      k = Math.min(b[2] / s.width, b[3] / s.height) * 100;
    s.resize(k, k);
    s.position = [b[0], H - b[1]];
  }
  return c.n + ' symbols';
}
function swatches(d) {
  var list = [];
  for (var i = 0; i < d.swatches.length; i++) {
    var t = d.swatches[i].color.typename;
    if (t === 'PatternColor' || t === 'GradientColor') list.push(d.swatches[i].color);
  }
  var c = cells(list.length);
  for (i = 0; i < c.n; i++) {
    var b = c.at(i);
    rect(d, b[0], b[1], b[2], b[3], list[i]);
  }
  return c.n + ' swatches';
}
var USE = { style: styles, brush: brushes, symbol: symbols, swatch: swatches };
var LIST = ['%LIBRARIES%'];
for (var i = 0; i < LIST.length; i++) library(LIST[i], '', USE[LIST[i].split('-')[0]]);
