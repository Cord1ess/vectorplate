// Shared by every group of samples. Each sample is one small document, saved as .ai and .eps beside Illustrator's own picture of it.
app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
// Pure black as the press profile shows it, not brightened to the screen's black. Put back at the end of every run.
app.preferences.setIntegerPreference('blackPreservation/Export', 0);
var OUT = '%OUT%/',
  PARTS = '%PARTS%/';
var W = 400,
  H = 300;
var CRASHED = '%CRASHED%';
var log = [];

function cmyk(c, m, y, k) {
  var v = new CMYKColor();
  v.cyan = c;
  v.magenta = m;
  v.yellow = y;
  v.black = k;
  return v;
}
function rgb(r, g, b) {
  var v = new RGBColor();
  v.red = r;
  v.green = g;
  v.blue = b;
  return v;
}
function gray(g) {
  var v = new GrayColor();
  v.gray = g;
  return v;
}
var C = cmyk(100, 0, 0, 0),
  M = cmyk(0, 100, 0, 0),
  Y = cmyk(0, 0, 100, 0),
  K = cmyk(0, 0, 0, 100),
  RED = cmyk(0, 100, 100, 0),
  BLUE = cmyk(100, 80, 0, 0),
  GREEN = cmyk(80, 0, 100, 0),
  NONE = new NoColor();

function spot(d, name, color, kind) {
  var s = d.spots.add();
  s.name = name;
  s.color = color;
  s.colorType = kind || ColorModel.SPOT;
  return s;
}
function tint(s, amount) {
  var v = new SpotColor();
  v.spot = s;
  v.tint = amount;
  return v;
}
function look(o, fill, stroke, width) {
  o.filled = !!fill;
  if (fill) o.fillColor = fill;
  o.stroked = !!stroke;
  if (stroke) {
    o.strokeColor = stroke;
    o.strokeWidth = width || 1;
  }
  return o;
}
// Places count from the top left, as on screen.
function rect(d, x, y, w, h, fill, stroke, width) {
  return look(d.pathItems.rectangle(H - y, x, w, h), fill, stroke, width);
}
function oval(d, x, y, w, h, fill, stroke, width) {
  return look(d.pathItems.ellipse(H - y, x, w, h), fill, stroke, width);
}
function star(d, x, y, r, r2, n, fill, stroke, width) {
  return look(d.pathItems.star(x, H - y, r, r2, n), fill, stroke, width);
}
function pen(d, points, closed, fill, stroke, width) {
  var p = d.pathItems.add(),
    list = [];
  for (var i = 0; i < points.length; i++) list.push([points[i][0], H - points[i][1]]);
  p.setEntirePath(list);
  p.closed = !!closed;
  return look(p, fill, stroke, width);
}
function curve(p, handles) {
  for (var i = 0; i < handles.length; i++) {
    var q = p.pathPoints[i],
      a = q.anchor;
    q.leftDirection = [a[0] + handles[i][0], a[1] - handles[i][1]];
    q.rightDirection = [a[0] + handles[i][2], a[1] - handles[i][3]];
  }
  return p;
}
function ramp(d, name, radial, stops) {
  var g = d.gradients.add();
  g.name = name;
  g.type = radial ? GradientType.RADIAL : GradientType.LINEAR;
  while (g.gradientStops.length < stops.length) g.gradientStops.add();
  for (var i = 0; i < stops.length; i++) {
    var s = g.gradientStops[i];
    s.rampPoint = stops[i][0];
    s.color = stops[i][1];
    if (stops[i][2] !== undefined) s.opacity = stops[i][2];
    if (stops[i][3] !== undefined) s.midPoint = stops[i][3];
  }
  var v = new GradientColor();
  v.gradient = g;
  return v;
}
function words(d, x, y, text, size, font, color) {
  var t = d.textFrames.add();
  t.contents = text;
  t.position = [x, H - y];
  var a = t.textRange.characterAttributes;
  a.size = size || 24;
  a.textFont = app.textFonts.getByName(font || 'ArialMT');
  a.fillColor = color || K;
  return t;
}
function effect(o, name, data, inner) {
  o.applyEffect('<LiveEffect name="' + name + '"><Dict data="' + data + '">' + (inner || '') + '</Dict></LiveEffect>');
  return o;
}
function menu(d, items, command) {
  app.redraw();
  d.selection = null;
  for (var i = 0; i < items.length; i++) items[i].selected = true;
  app.executeMenuCommand(command);
  var s = d.selection;
  d.selection = null;
  return s;
}
function group(d, items) {
  var g = d.groupItems.add();
  for (var i = 0; i < items.length; i++) items[i].move(g, ElementPlacement.PLACEATEND);
  return g;
}

function picture(d, name, scale) {
  var o = new ExportOptionsPNG24();
  o.antiAliasing = true;
  o.artBoardClipping = true;
  o.transparency = false;
  o.horizontalScale = o.verticalScale = scale || 250;
  d.exportFile(new File(OUT + name + '.png'), ExportType.PNG24, o);
}
function saveAi(d, name, change) {
  var o = new IllustratorSaveOptions();
  o.pdfCompatible = true;
  o.compressed = true;
  o.embedICCProfile = true;
  o.embedLinkedFiles = false;
  for (var k in change || {}) o[k] = change[k];
  d.saveAs(new File(OUT + name + '.ai'), o);
}
function saveEps(d, name, change) {
  var o = new EPSSaveOptions();
  o.embedAllFonts = true;
  o.embedLinkedFiles = true;
  o.cmykPostScript = true;
  o.postScript = EPSPostScriptLevelEnum.LEVEL3;
  o.preview = EPSPreview.None;
  for (var k in change || {}) o[k] = change[k];
  d.saveAs(new File(OUT + name + '.eps'), o);
}
/** Draws one sample. What a script cannot do in this version ends in the log instead of stopping the rest. */
function make(name, draw, opts) {
  opts = opts || {};
  // Kept samples are not made again, and one that brings Illustrator down is left out of the next try.
  if (new File(OUT + name + '.png').exists || CRASHED.indexOf('|' + name + '|') >= 0) return;
  var now = new File(OUT + 'now.txt');
  now.open('w');
  now.write(name);
  now.close();
  var d,
    started = new Date().getTime();
  try {
    d = opts.open
      ? app.open(new File(PARTS + opts.open), opts.rgb ? DocumentColorSpace.RGB : DocumentColorSpace.CMYK)
      : app.documents.add(opts.rgb ? DocumentColorSpace.RGB : DocumentColorSpace.CMYK, W, H);
    if (!opts.open) {
      d.rulerOrigin = [0, 0];
    }
    var note = draw(d) || '';
    app.redraw();
    picture(d, name, opts.scale);
    if (!opts.own) {
      saveAi(d, name, opts.ai);
      if (!opts.noEps) saveEps(d, name, opts.eps);
    }
    var b = d.visibleBounds;
    note = 'art ' + [b[0], b[1], b[2], b[3]].join(' ') + '\t' + note;
    log.push(name + '\tok\t' + (new Date().getTime() - started) + '\t' + note);
  } catch (e) {
    log.push(name + '\tfailed\t' + e.message + ' (line ' + e.line + ')');
  }
  var kept = new File(OUT + 'made.log');
  kept.encoding = 'UTF-8';
  kept.open('a');
  kept.writeln(log[log.length - 1]);
  kept.close();
  if (d)
    try {
      d.close(SaveOptions.DONOTSAVECHANGES);
    } catch (e) {}
}
