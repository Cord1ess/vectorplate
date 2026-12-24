function everything(d) {
  var s = spot(d, 'Ink Orange', cmyk(0, 60, 100, 0));
  rect(d, 15, 15, 110, 80, C, K, 3);
  var o = oval(d, 80, 45, 90, 80, M);
  o.blendingMode = BlendModes.MULTIPLY;
  rect(
    d,
    200,
    15,
    80,
    80,
    ramp(d, 'g', false, [
      [0, Y],
      [100, BLUE]
    ])
  );
  oval(
    d,
    300,
    15,
    80,
    80,
    ramp(d, 'r', true, [
      [0, cmyk(0, 0, 0, 0)],
      [100, RED]
    ])
  );
  rect(d, 15, 140, 80, 60, tint(s, 100));
  var t = words(d, 110, 140, 'Live words', 34, 'Arial-BoldMT', GREEN);
  var c = pen(
    d,
    [
      [15, 220],
      [130, 285],
      [250, 220]
    ],
    false,
    null,
    K,
    7
  );
  c.strokeDashes = [14, 7];
  var p = d.placedItems.add();
  p.file = new File(PARTS + 'photo.jpg');
  p.width = p.height = 90;
  p.position = [300, H - 190];
  p.embed();
  var f = rect(
    d,
    200,
    105,
    170,
    25,
    ramp(d, 'f', false, [
      [0, K, 100],
      [100, K, 0]
    ])
  );
}
var AI = [
  ['cs', Compatibility.ILLUSTRATOR11],
  ['cs2', Compatibility.ILLUSTRATOR12],
  ['cs3', Compatibility.ILLUSTRATOR13],
  ['cs4', Compatibility.ILLUSTRATOR14],
  ['cs5', Compatibility.ILLUSTRATOR15],
  ['cs6', Compatibility.ILLUSTRATOR16],
  ['cc', Compatibility.ILLUSTRATOR17],
  ['2020', Compatibility.ILLUSTRATOR24],
  ['v10', Compatibility.ILLUSTRATOR10],
  ['v9', Compatibility.ILLUSTRATOR9],
  ['v8', Compatibility.ILLUSTRATOR8],
  ['v3', Compatibility.ILLUSTRATOR3]
];
for (var i = 0; i < AI.length; i++)
  (function (v) {
    make('format-ai-' + v[0], everything, { ai: { compatibility: v[1] }, noEps: true });
    if (i !== 6 && i !== 7)
      make(
        'format-eps-' + v[0],
        function (d) {
          everything(d);
          picture(d, 'format-eps-' + v[0]);
          saveEps(d, 'format-eps-' + v[0], { compatibility: v[1] });
        },
        { own: true }
      );
  })(AI[i]);
make('format-ai-no-pdf', everything, { ai: { pdfCompatible: false }, noEps: true });
make('format-ai-no-pdf-not-packed', everything, { ai: { pdfCompatible: false, compressed: false }, noEps: true });
make('format-ai-not-packed', everything, { ai: { compressed: false }, noEps: true });
make('format-ai-no-profile', everything, { ai: { embedICCProfile: false }, noEps: true });
make(
  'format-eps-level2-tiff-preview',
  function (d) {
    everything(d);
    picture(d, 'format-eps-level2-tiff-preview');
    saveEps(d, 'format-eps-level2-tiff-preview', { postScript: EPSPostScriptLevelEnum.LEVEL2, preview: EPSPreview.COLORTIFF });
  },
  { own: true }
);
make(
  'format-eps-tiff-preview-see-through',
  function (d) {
    everything(d);
    picture(d, 'format-eps-tiff-preview-see-through');
    saveEps(d, 'format-eps-tiff-preview-see-through', { preview: EPSPreview.TRANSPARENTCOLORTIFF });
  },
  { own: true }
);
make(
  'format-eps-fonts-not-inside',
  function (d) {
    everything(d);
    picture(d, 'format-eps-fonts-not-inside');
    saveEps(d, 'format-eps-fonts-not-inside', { embedAllFonts: false, includeDocumentThumbnails: true });
  },
  { own: true }
);
