// Illustrator only opens these to make the picture beside each.
var LIST = ['%LIBRARIES%'];
for (var i = 0; i < LIST.length; i++)
  (function (name) {
    make(
      name,
      function (d) {
        return d.pageItems.length + ' items, board ' + d.artboards[0].artboardRect.join(' ');
      },
      { open: '../' + name + '.eps', own: true, rgb: false }
    );
  })(LIST[i]);
