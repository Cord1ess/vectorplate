/**
 * Runs in a worker of the browser: the libraries that leave it to the page to give them one. `?kind=` says which.
 * Each opens a file with its first picture, `side` pixels long, and then draws parts of it: see rivals.mjs.
 */
const OTHERS = '/others/';
const load = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const sizeOf = (box, side) => {
  const scale = side / Math.max(box.width, box.height);
  return { scale, left: 0, top: 0, width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)) };
};
const bitmapOf = (pixels, width, height) => createImageBitmap(new ImageData(new Uint8ClampedArray(pixels), width, height));

async function mupdf() {
  const lib = await import(`${OTHERS}mupdf/dist/mupdf.js`);
  let [file, page, list, corner] = [];
  /** The page itself the first time. After that its list of drawing steps, which MuPDF offers for drawing a page more than once. */
  const draw = ({ scale, left, top, width, height }, again = true) => {
    const map = new lib.Pixmap(lib.ColorSpace.DeviceRGB, [0, 0, width, height], true);
    map.clear(255);
    const device = new lib.DrawDevice(lib.Matrix.identity, map);
    const matrix = [scale, 0, 0, scale, -(corner[0] + left) * scale, -(corner[1] + top) * scale];
    if (again) list ??= page.toDisplayList();
    (again ? list : page).run(device, matrix);
    device.close();
    const picture = bitmapOf(map.getPixels(), width, height);
    device.destroy();
    map.destroy();
    return picture;
  };
  return {
    async open(url, side) {
      file = lib.Document.openDocument(await load(url), 'application/pdf');
      page = file.loadPage(0);
      const [x0, y0, x1, y1] = page.getBounds();
      corner = [x0, y0];
      const box = { width: x1 - x0, height: y1 - y0 };
      return { box, bitmap: await draw(sizeOf(box, side), false) };
    },
    draw,
    close() {
      for (const used of [list, page, file]) used?.destroy();
      [file, page, list] = [];
    },
  };
}

async function pdfium() {
  const { init } = await import(`${OTHERS}@embedpdf/pdfium/dist/index.browser.js`);
  const lib = await init({ wasmBinary: (await load(`${OTHERS}@embedpdf/pdfium/dist/pdfium.wasm`)).buffer });
  lib.PDFiumExt_Init();
  const { malloc, free } = lib.pdfium.wasmExports;
  let [data, file, page] = [];
  const draw = ({ scale, left, top, width, height }) => {
    const [BGRA, ANNOTATIONS, RGB_ORDER] = [4, 1, 16];
    const map = lib.FPDFBitmap_CreateEx(width, height, BGRA, 0, 0);
    if (!map) throw new Error('PDFium has no room for the picture');
    lib.FPDFBitmap_FillRect(map, 0, 0, width, height, 0xffffffff);
    const numbers = malloc(40);
    lib.pdfium.HEAPF32.set([scale, 0, 0, scale, -left * scale, -top * scale, 0, 0, width, height], numbers >> 2);
    lib.FPDF_RenderPageBitmapWithMatrix(map, page, numbers, numbers + 24, ANNOTATIONS | RGB_ORDER);
    const at = lib.FPDFBitmap_GetBuffer(map);
    const picture = bitmapOf(lib.pdfium.HEAPU8.subarray(at, at + width * height * 4), width, height);
    free(numbers);
    lib.FPDFBitmap_Destroy(map);
    return picture;
  };
  return {
    async open(url, side) {
      const bytes = await load(url);
      data = malloc(bytes.length);
      if (!data) throw new Error('PDFium has no room for the file');
      lib.pdfium.HEAPU8.set(bytes, data);
      file = lib.FPDF_LoadMemDocument(data, bytes.length, '');
      page = file && lib.FPDF_LoadPage(file, 0);
      if (!page) throw new Error(`PDFium error ${lib.FPDF_GetLastError()}`);
      const box = { width: lib.FPDF_GetPageWidthF(page), height: lib.FPDF_GetPageHeightF(page) };
      return { box, bitmap: await draw(sizeOf(box, side)) };
    },
    draw,
    close() {
      if (page) lib.FPDF_ClosePage(page);
      if (file) lib.FPDF_CloseDocument(file);
      if (data) free(data);
      [data, file, page] = [];
    },
  };
}

async function aiFile() {
  const { readAiFile, renderArtboardSvg } = await import(`${OTHERS}ai-file/dist/index.js`);
  return {
    async open(url) {
      const { document } = await readAiFile((await load(url)).buffer);
      return { svg: new Blob([renderArtboardSvg(document, 0)], { type: 'image/svg+xml' }) };
    },
    close() {},
  };
}

/** The PostScript of an EPS without the binary preview around it, and the box it says it fills. */
async function epsOf(url) {
  const all = await load(url);
  const head = new DataView(all.buffer);
  const wrapped = all.length > 30 && head.getUint32(0) === 0xc5d0d3c6;
  const bytes = wrapped ? all.subarray(head.getUint32(4, true), head.getUint32(4, true) + head.getUint32(8, true)) : all;
  const text = new TextDecoder('latin1').decode(bytes);
  const found =
    /^%%HiResBoundingBox:\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(text) ??
    /^%%BoundingBox:\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(text);
  const [x, y, right, top] = found ? found.slice(1).map(Number) : [0, 0, 612, 792];
  return { bytes, box: { x, y, width: right - x, height: top - y } };
}
/** Both EPS libraries keep nothing between two pictures: each one runs the program again. */
const epsWith = (paint) => {
  let eps;
  return {
    async open(url, side) {
      eps = await epsOf(url);
      return { box: eps.box, bitmap: await paint(eps, sizeOf(eps.box, side)) };
    },
    draw: (view) => paint(eps, view),
    close: () => (eps = undefined),
  };
};
async function eps2img() {
  const { renderToCanvas } = await import(`${OTHERS}eps2img/src/index.js`);
  return epsWith(({ bytes, box }, { scale, left, top, width, height }) => {
    const [x, y] = [box.x + left, box.y + box.height - top];
    const { canvas } = renderToCanvas(bytes, { scale, boundingBox: [x, y - height / scale, x + width / scale, y] });
    return canvas.transferToImageBitmap();
  });
}
async function pscat() {
  const { createRenderer } = await import(`${OTHERS}pscat/index.js`);
  const lib = await createRenderer();
  return epsWith(({ bytes, box }, { scale, left, top, width, height }) => {
    // Its pages are whole points in size, so what is too much on the right and below is cut off.
    const [wide, high] = [width, height].map((v) => Math.ceil(v / scale));
    const move = new TextEncoder().encode(`${-(box.x + left)} ${high - (box.y + box.height - top)} translate\n`);
    const program = new Uint8Array(move.length + bytes.length);
    program.set(move);
    program.set(bytes, move.length);
    const page = lib.render(program, { width: wide, height: high, dpi: 72 * scale });
    return createImageBitmap(new ImageData(page.data, page.width, page.height), 0, 0, width, height);
  });
}

const engine = { mupdf, pdfium, 'ai-file': aiFile, eps2img, pscat }[new URL(self.location.href).searchParams.get('kind')]();
engine.then(
  () => postMessage({ ready: true }),
  (error) => postMessage({ failed: String(error) }),
);
onmessage = async ({ data: [what, ...rest] }) => {
  try {
    const answer = await (await engine)[what](...rest);
    const bitmap = answer instanceof ImageBitmap ? answer : answer?.bitmap;
    postMessage({ answer }, bitmap ? [bitmap] : []);
  } catch (error) {
    postMessage({ failed: String(error?.message ?? error) });
  }
};
