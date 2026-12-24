var LINE = 'Sphinx of black quartz';
make('text-point', function (d) {
  words(d, 20, 20, LINE, 30);
  words(d, 20, 70, LINE, 30, 'Arial-BoldMT', RED);
  words(d, 20, 120, LINE, 30, 'Arial-ItalicMT', BLUE);
  words(d, 20, 170, LINE, 30, 'TimesNewRomanPSMT');
  words(d, 20, 220, LINE, 28, 'CourierNewPSMT', GREEN);
});
make('text-turned', function (d) {
  var a = [0, 30, 90, 180, 215];
  for (var i = 0; i < 5; i++) {
    var t = words(d, 40 + i * 70, 100, 'Turn' + a[i], 24, 'Arial-BoldMT', BLUE);
    t.rotate(a[i]);
  }
  var s = words(d, 40, 210, 'Stretched', 40);
  s.resize(180, 60);
  var k = words(d, 250, 200, 'Mirror', 40, 'Georgia', RED);
  k.resize(-100, 100);
});
make('text-area', function (d) {
  var P =
    'Pack my box with five dozen liquor jugs. The quick brown fox jumps over the lazy dog, then sleeps for a while in the warm sun.\rA second paragraph starts here.';
  var kinds = [Justification.LEFT, Justification.CENTER, Justification.RIGHT, Justification.FULLJUSTIFYLASTLINELEFT, Justification.FULLJUSTIFY];
  for (var i = 0; i < 5; i++) {
    var box = rect(d, 12 + (i % 3) * 130, 12 + Math.floor(i / 3) * 145, 118, 130);
    var t = d.textFrames.areaText(box);
    t.contents = P;
    t.textRange.characterAttributes.size = 10;
    t.textRange.characterAttributes.textFont = app.textFonts.getByName('ArialMT');
    t.textRange.paragraphAttributes.justification = kinds[i];
    t.textRange.paragraphAttributes.hyphenation = i > 2;
  }
  var o = d.textFrames.areaText(oval(d, 272, 157, 118, 130));
  o.contents = P;
  o.textRange.characterAttributes.size = 9;
});
make('text-columns-and-threads', function (d) {
  var P = '';
  for (var i = 0; i < 14; i++) P += 'Threaded words run on from box to box. ';
  var a = d.textFrames.areaText(rect(d, 15, 15, 110, 120)),
    b = d.textFrames.areaText(rect(d, 145, 40, 110, 120), TextOrientation.HORIZONTAL, a),
    c = d.textFrames.areaText(rect(d, 275, 65, 110, 120), TextOrientation.HORIZONTAL, b);
  a.contents = P;
  a.textRange.characterAttributes.size = 10;
  var m = d.textFrames.areaText(rect(d, 15, 195, 370, 90));
  m.contents = P + P;
  m.textRange.characterAttributes.size = 8;
  m.columnCount = 3;
  m.columnGutter = 14;
  m.spacing = 6;
});
make('text-on-path', function (d) {
  var p = pen(
    d,
    [
      [30, 120],
      [200, 120],
      [370, 120]
    ],
    false
  );
  curve(p, [
    [0, 0, 60, -90],
    [-60, -70, 60, 70],
    [-60, 90, 0, 0]
  ]);
  var t = d.textFrames.pathText(p);
  t.contents = 'Text that follows a curved path along';
  t.textRange.characterAttributes.size = 22;
  t.textRange.characterAttributes.fillColor = BLUE;
  var c = d.textFrames.pathText(oval(d, 130, 170, 120, 120));
  c.contents = 'around and around a circle it goes';
  c.textRange.characterAttributes.size = 16;
});
make('text-vertical', function (d) {
  var a = words(d, 60, 20, '縦書きテスト。「あ」', 24, 'YuGothic-Regular');
  a.orientation = TextOrientation.VERTICAL;
  var b = words(d, 160, 20, 'VERTICAL', 26, 'Arial-BoldMT', RED);
  b.orientation = TextOrientation.VERTICAL;
});
make('text-styles', function (d) {
  function s(x, y, text, change) {
    var t = words(d, x, y, text, 24);
    var a = t.textRange.characterAttributes;
    for (var k in change) a[k] = change[k];
  }
  s(15, 15, 'Underline', { underline: true });
  s(205, 15, 'Struck out', { strikeThrough: true });
  s(15, 55, 'All caps', { capitalization: FontCapsOption.ALLCAPS });
  s(205, 55, 'Small Caps', { capitalization: FontCapsOption.SMALLCAPS });
  s(15, 95, 'Tracked', { tracking: 200 });
  s(205, 95, 'Tight set', { tracking: -80 });
  s(15, 135, 'Wide', { horizontalScale: 170 });
  s(205, 135, 'Tall', { verticalScale: 160 });
  s(15, 180, 'Raised', { baselineShift: 8 });
  s(205, 180, 'Turned', { rotation: 25 });
  var t = words(d, 15, 220, 'H2O x2', 30),
    c = t.characters;
  c[1].characterAttributes.baselinePosition = FontBaselineOption.SUBSCRIPT;
  c[5].characterAttributes.baselinePosition = FontBaselineOption.SUPERSCRIPT;
  var k = words(d, 205, 220, 'AVAToWa', 30);
  k.textRange.characterAttributes.kerningMethod = AutoKernType.OPTICAL;
});
make('text-mixed-looks', function (d) {
  var t = words(d, 15, 30, 'Big small Bold colour italic', 26),
    n = [3, 9, 14, 21, 28],
    w = t.words;
  w[0].characterAttributes.size = 60;
  w[1].characterAttributes.size = 12;
  w[2].characterAttributes.textFont = app.textFonts.getByName('Arial-Black');
  w[3].characterAttributes.fillColor = RED;
  w[4].characterAttributes.textFont = app.textFonts.getByName('Georgia-Italic');
  var u = words(d, 15, 130, 'Line one\rLine two is longer\r\rLine four', 22);
  u.textRange.characterAttributes.autoLeading = false;
  u.textRange.characterAttributes.leading = 34;
});
make('text-spot', function (d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0));
  words(d, 15, 10, 'SPOT', 60, 'Arial-Black', tint(s, 100));
  words(d, 15, 90, 'TINT', 60, 'Arial-Black', tint(s, 40));
});
make('text-stroked', function (d) {
  var o = words(d, 15, 10, 'LINE', 60, 'Arial-Black').textRange.characterAttributes;
  o.strokeColor = RED;
  o.strokeWeight = 2;
  o.fillColor = NONE;
  var b = words(d, 15, 90, 'BOTH', 60, 'Arial-Black', Y).textRange.characterAttributes;
  b.strokeColor = K;
  b.strokeWeight = 4;
});
make('text-overprint', function (d) {
  rect(d, 10, 40, 300, 70, C);
  words(d, 15, 30, 'OVER', 60, 'Arial-Black', M).textRange.characterAttributes.overprintFill = true;
});
make('text-see-through', function (d) {
  rect(d, 10, 60, 380, 120, C);
  words(d, 15, 20, 'FADE', 60, 'Arial-Black', M).opacity = 40;
  words(d, 15, 130, 'MULT', 60, 'Arial-Black', Y).blendingMode = BlendModes.MULTIPLY;
});
make('text-bangla-arabic-cjk', function (d) {
  words(d, 15, 15, 'আমার সোনার বাংলা ক্ষ্ম স্ত্রী', 28, 'NirmalaUI');
  words(d, 15, 65, 'প্রাকৃতিক সাবান ১০০ গ্রাম', 26, 'NirmalaUI-Bold', RED);
  words(d, 15, 115, 'السلام عليكم ورحمة الله', 30, 'ArialMT', BLUE);
  words(d, 15, 165, '你好世界 こんにちは 안녕', 28, 'MicrosoftYaHei');
  words(d, 15, 215, 'नमस्ते สวัสดี שלום', 28, 'NirmalaUI', GREEN);
});
make('text-latin-extras', function (d) {
  words(d, 15, 15, 'fi ffl Æ ß ø ñ ž ő ı €£¥', 28, 'Calibri');
  words(d, 15, 65, '“Quotes” – — … • ™ ® © ½ °', 26, 'Georgia');
  words(d, 15, 115, 'Ελληνικά Русский', 28);
  words(d, 15, 165, 'e\u0301 a\u0308 \u200Bzero\u00A0width\u00ADsoft', 26);
  words(d, 15, 215, 'Smile \uD83D\uDE00 \u2764', 28, 'SegoeUIEmoji');
});
make('text-tabs-and-lists', function (d) {
  var t = d.textFrames.areaText(rect(d, 20, 20, 360, 250));
  t.contents = 'Item\tAmount\tPrice\rSoap\t100 g\t4.50\rLip balm\t4.8 g\t12.00\rShampoo\t250 ml\t9.75';
  t.textRange.characterAttributes.size = 18;
  var a = new TabStopInfo(),
    b = new TabStopInfo();
  a.position = 130;
  a.alignment = TabStopAlignment.Left;
  b.position = 330;
  b.alignment = TabStopAlignment.Decimal;
  b.leader = '.';
  t.textRange.paragraphAttributes.tabStops = [a, b];
  t.paragraphs[1].paragraphAttributes.leftIndent = 20;
  t.paragraphs[2].paragraphAttributes.spaceBefore = 20;
  t.paragraphs[3].paragraphAttributes.firstLineIndent = 30;
});
make('text-wrapped-around', function (d) {
  var o = oval(d, 140, 80, 120, 120, C);
  var P = '';
  for (var i = 0; i < 12; i++) P += 'Words make room for the shape in the middle. ';
  var t = d.textFrames.areaText(rect(d, 20, 20, 360, 260));
  t.contents = P;
  t.textRange.characterAttributes.size = 12;
  o.zOrder(ZOrderMethod.BRINGTOFRONT);
  o.wrapped = true;
  o.wrapOffset = 10;
});
make('text-outlined', function (d) {
  var t = words(d, 20, 40, 'Outlined ক্ষ্ম', 60, 'NirmalaUI-Bold', BLUE);
  t.createOutline();
  var u = words(d, 20, 160, LINE, 32, 'Georgia', RED);
  u.createOutline();
});
make('text-in-clip-and-symbol', function (d) {
  var a = words(d, 20, 20, 'CLIPPED WORDS', 44, 'Arial-Black', M),
    m = oval(d, 60, 10, 220, 70);
  m.zOrder(ZOrderMethod.BRINGTOFRONT);
  menu(d, [a, m], 'makeMask');
  var t = words(d, 20, 120, 'In a symbol', 30),
    s = d.symbols.add(t);
  t.remove();
  for (var i = 0; i < 3; i++) {
    var n = d.symbolItems.add(s);
    n.position = [20 + i * 90, 180 - i * 45];
  }
});
make(
  'text-in-rgb',
  function (d) {
    words(d, 20, 40, LINE, 32, 'ArialMT', rgb(230, 30, 90));
    words(d, 20, 120, LINE, 32, 'Georgia', rgb(20, 90, 230));
  },
  { rgb: true }
);
make('text-every-size', function (d) {
  var y = 5,
    s = [3, 5, 7, 9, 12, 18, 28, 44, 72];
  for (var i = 0; i < s.length; i++) {
    words(d, 15, y, LINE, s[i], 'ArialMT');
    y += s[i] * 1.25 + 3;
  }
});
make('text-bangla-composed', function (d) {
  function s(y, text, size, font, color) {
    var t = words(d, 15, y, text, size, font, color);
    t.textRange.paragraphAttributes.composerEngine = ComposerEngineType.optycaComposer;
    app.redraw();
  }
  s(15, 'আমার সোনার বাংলা ক্ষ্ম স্ত্রী', 28, 'NirmalaUI');
  s(75, 'প্রাকৃতিক সাবান ১০০ গ্রাম', 26, 'NirmalaUI-Bold', RED);
  s(135, 'السلام عليكم ورحمة الله', 30, 'ArialMT', BLUE);
  s(195, 'नमस्ते สวัสดี', 28, 'NirmalaUI', GREEN);
});
make('text-gradient', function (d) {
  var g = ramp(d, 'warm', false, [
      [0, M],
      [100, Y]
    ]),
    r = ramp(d, 'round', true, [
      [0, C],
      [100, K]
    ]);
  function fill(t, paint) {
    t.textRange.characterAttributes.fillColor = paint;
  }
  fill(words(d, 15, 20, 'Gradient words', 48, 'Arial-BoldMT'), g);
  fill(words(d, 15, 90, 'Round ramp', 48, 'Georgia-Bold'), r);
  var t = words(d, 15, 160, 'Two looks', 48, 'Arial-BoldMT', BLUE);
  t.textRange.words[1].characterAttributes.fillColor = g;
  var s = words(d, 15, 230, 'Outline', 48, 'Arial-BoldMT', Y);
  s.textRange.characterAttributes.strokeColor = g;
  s.textRange.characterAttributes.strokeWeight = 3;
});
