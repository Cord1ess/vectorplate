/**
 * Runs in the browser: how each library is asked for a picture, in the way its own guide gives for a quick first one.
 *
 * Starting a library gives `open(url, side, early)`. That gives an open document with its first artboard drawn, `side` pixels
 * long: `{ bitmap, box, draw, close }`. `box` is the artboard's size in points. `draw({ scale, left, top, width, height })`
 * draws a part of it: the point (left, top), counted from the artboard's upper left corner, comes on the first pixel.
 * `wholePixels` marks a library that can only start a part on a whole pixel. `early` is called when an unfinished picture shows.
 */
const OTHERS = `${location.origin}/others/`;
const whole = (box, side) => {
  const scale = side / Math.max(box.width, box.height);
  return { scale, left: 0, top: 0, width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)) };
};

const ours =
  (more = '') =>
  async ({ overprint }) => {
    const { DesignSession, defaultLook, overviewOf, prepare } = await import('/code/index.js');
    prepare?.();
    return (url, side, early) =>
      new Promise((done, fail) => {
        const session = new DesignSession(`${url}${more}`);
        let [info, answer, broken] = [undefined, undefined, fail];
        /** The whole artboard is drawn as an overview, a part of it as the sharp cut on screen. */
        const draw = (target, view) =>
          new Promise((ready, stop) => {
            [answer, broken] = [ready, stop];
            session.draw(target, view, overprint ? { ...defaultLook(info), overprint } : defaultLook(info));
          });
        const shown =
          (keep) =>
          ({ bitmap, done: finished }) => {
            early?.();
            if (finished) answer?.(keep(bitmap));
          };
        session.onFrame(
          'overview',
          shown((bitmap) => bitmap),
        );
        // A sharp cut has to be taken over at once. It goes onto a canvas, as in the viewer, and is looked at there.
        const take = (bitmap) => {
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          canvas.getContext('bitmaprenderer').transferFromImageBitmap(bitmap);
          return canvas;
        };
        session.onFrame('detail', shown(take));
        session.subscribe(async () => {
          const state = session.snapshot();
          if (state.status === 'failed') broken(new Error(state.message));
          if (state.status !== 'ready' || info) return;
          info = state.info;
          const [board] = info.artboards;
          const part = ({ scale, left, top, width, height }) => ({ x: board.x + left, top: board.top - top, scale, width, height });
          const all = (view) => view.left <= 0 && view.top <= 0;
          draw('overview', overviewOf(board, side)).then(
            (bitmap) =>
              done({
                bitmap,
                box: { x: 0, y: 0, width: board.width, height: board.height },
                facts: { ...info.counts, artboards: info.artboards.length },
                draw: (view) => draw(all(view) ? 'overview' : 'detail', part(view)),
                close: () => session.close(),
              }),
            fail,
          );
        });
      });
  };

async function pdfjs() {
  const lib = await import(`${OTHERS}pdfjs-dist/build/pdf.min.mjs`);
  const at = `${OTHERS}pdfjs-dist/`;
  lib.GlobalWorkerOptions.workerSrc = `${at}build/pdf.worker.min.mjs`;
  const worker = new lib.PDFWorker();
  await worker.promise;
  return async (url, side) => {
    const task = lib.getDocument({
      url,
      worker,
      disableAutoFetch: true,
      disableStream: true,
      cMapUrl: `${at}cmaps/`,
      standardFontDataUrl: `${at}standard_fonts/`,
      wasmUrl: `${at}wasm/`,
      iccUrl: `${at}iccs/`,
    });
    const page = await (await task.promise).getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    const box = { width, height };
    const draw = async (view) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: view.width, height: view.height });
      const viewport = page.getViewport({ scale: view.scale, offsetX: -view.left * view.scale, offsetY: -view.top * view.scale });
      await page.render({ canvas, viewport }).promise;
      return createImageBitmap(canvas);
    };
    return { bitmap: await draw(whole(box, side)), box, draw, close: () => task.destroy() };
  };
}

/** A library in rivalworker.mjs. */
async function inWorker(kind) {
  const worker = new Worker(`/limits/rivalworker.mjs?kind=${kind}`, { type: 'module' });
  const answer = () =>
    new Promise((done, fail) => {
      worker.onmessage = ({ data }) => (data.failed ? fail(new Error(data.failed)) : done(data.answer));
      worker.onerror = (event) => fail(new Error(event.message || 'the worker did not start'));
    });
  await answer();
  return (...request) => {
    const answered = answer();
    worker.postMessage(request);
    return answered;
  };
}
const simple = (kind) => async () => {
  const ask = await inWorker(kind);
  return async (url, side) => ({ ...(await ask('open', url, side)), draw: (view) => ask('draw', view), close: () => ask('close') });
};

async function aiFile() {
  const ask = await inWorker('ai-file');
  return async (url, side) => {
    const { svg } = await ask('open', url);
    const image = new Image();
    image.src = URL.createObjectURL(svg);
    await image.decode();
    const box = { width: image.naturalWidth, height: image.naturalHeight };
    const draw = async ({ scale, left, top, width, height }) => {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d').drawImage(image, -left * scale, -top * scale, box.width * scale, box.height * scale);
      return canvas.transferToImageBitmap();
    };
    return { bitmap: await draw(whole(box, side)), box, draw, close: () => URL.revokeObjectURL(image.src) };
  };
}

/** PDFium again, in the build and with the reading by ranges of lector-engine. It starts a worker for each document. */
async function lector() {
  const { createPageRenderer, preloadPdfium, supportsModernWasm } = await import(`${OTHERS}@anaralabs/lector-engine/dist/index.js`);
  const at = `${OTHERS}@anaralabs/lector-engine/dist/`;
  const [wasmUrl, modernWasmUrl] = [`${at}pdfium.wasm`, `${at}pdfium-modern.wasm`];
  await preloadPdfium(supportsModernWasm() ? modernWasmUrl : wasmUrl);
  const lib = createPageRenderer({ wasmUrl, modernWasmUrl, pdfiumAssets: `${at}pdfium-assets/`, workerUrl: `${at}raster-worker.js` });
  const sizes = new Map();
  return async (url, side) => {
    const name = url.split('?')[0];
    // It takes the width alone, and a page that stands upright needs its size for that: a single point of it is asked for first.
    const note = (page) => {
      sizes.set(name, { width: page.w, height: page.h });
      return { x: 0, y: 0, w: 1, h: 1 };
    };
    if (!sizes.has(name)) await lib.render(url, { page: 0, region: note, width: 1 });
    const box = sizes.get(name);
    const { bitmap } = await lib.render(url, { page: 0, width: whole(box, side).width });
    const draw = async ({ scale, left, top, width, height }) => {
      const region = { x: Math.max(0, left), y: Math.max(0, top), w: width / scale, h: height / scale };
      return (await lib.render(url, { page: 0, region, width })).bitmap;
    };
    return { bitmap, box, draw, close: () => lib.close(url), wholePixels: true };
  };
}

/** The smallest PDF, kept open: hayro ends its worker with the last document, and a library may get ready before the clock starts. */
const EMPTY_PDF =
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
async function hayro() {
  const { openPdf } = await import(`${OTHERS}@xsjk/hayro/dist/index.js`);
  await openPdf(new TextEncoder().encode(EMPTY_PDF).buffer);
  return async (url, side) => {
    const file = await openPdf(await (await fetch(url)).arrayBuffer());
    const page = file.getPage(0);
    const { width, height } = await page.getViewport();
    const box = { width, height };
    const draw = async ({ scale, left, top, width: w, height: h }) => {
      const region = [Math.max(0, Math.round(left * scale)), Math.max(0, Math.round(top * scale)), w, h];
      return (await page.render({ scale, dpr: 1, region })).bitmap;
    };
    const { bitmap } = await page.render({ scale: side / Math.max(width, height), dpr: 1 });
    return { bitmap, box, draw, close: () => file.close(), wholePixels: true };
  };
}

/** It reads in a worker and draws in the page. */
async function illustratorViewer() {
  const { AIWorkerClient, CanvasRenderer } = await import(`${OTHERS}illustrator-viewer/dist/illustrator-viewer-core.js`);
  const client = new AIWorkerClient({ wasmUrl: `${OTHERS}illustrator-viewer/dist/wasm/ai_viewer_wasm.wasm` });
  return async (url, side) => {
    const result = await client.parse(await (await fetch(url)).blob());
    if (!result.ok) throw new Error(`${result.error?.code} ${result.error?.message}`);
    const { scene } = result.report;
    const rect = scene?.artboards?.[0]?.rect;
    if (!rect) throw new Error('found nothing to draw');
    const box = { width: rect.width, height: rect.height };
    const draw = async ({ scale, left, top, width, height }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const renderer = new CanvasRenderer(canvas, { padding: 0 });
      renderer.document = scene;
      renderer.zoom = scale / Math.min(width / box.width, height / box.height);
      renderer.panX = -left * scale - (width - box.width * scale) / 2;
      renderer.panY = -top * scale - (height - box.height * scale) / 2;
      renderer.render();
      return createImageBitmap(canvas);
    };
    return { bitmap: await draw(whole(box, side)), box, draw, close: () => undefined };
  };
}

async function illustratorPgf() {
  const { createIllustratorEngine } = await import(`${OTHERS}illustrator-pgf/dist/src/index.js`);
  // Its own limits would refuse the larger files unseen.
  const limits = { maxFileBytes: 2 ** 30, maxDecodedBytes: 2 ** 30 };
  const engine = await createIllustratorEngine({ limits, workerFactory: () => new Worker('/limits/pgfworker.mjs', { type: 'module' }) });
  return async (url, side) => {
    const file = await engine.open(await (await fetch(url)).blob(), { limits });
    const [board] = await file.getArtboards();
    if (!board) throw new Error('found no artboard');
    const { bounds } = board;
    const box = { width: bounds.right - bounds.left, height: bounds.top - bounds.bottom };
    const draw = ({ scale, left, top, width, height }) => {
      const [x, y] = [bounds.left + left, bounds.top - top];
      const viewport = { left: x, top: y, right: x + width / scale, bottom: y - height / scale };
      return file.renderToBitmap({ artboardId: board.id, viewport, width, height, dpr: 1, background: '#ffffff' });
    };
    return { bitmap: await draw(whole(box, side)), box, draw, close: () => file.dispose() };
  };
}

export const libraries = {
  vectorplate: ours(),
  /** An EPS from its PostScript alone, as the other EPS libraries read it. */
  'vectorplate ps': ours('&printed'),
  'pdf.js': pdfjs,
  mupdf: simple('mupdf'),
  pdfium: simple('pdfium'),
  lector,
  hayro,
  'ai-file': aiFile,
  'illustrator-viewer': illustratorViewer,
  'illustrator-pgf': illustratorPgf,
  eps2img: simple('eps2img'),
  pscat: simple('pscat'),
};
