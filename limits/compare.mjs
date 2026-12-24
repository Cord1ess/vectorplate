/**
 * Opens the same files with vectorplate and with other libraries, in the same headless Chromium.
 * Usage: node limits/compare.mjs [--others <folder>] [names, separated by commas] [--folder samples/limits] [--rounds 5] [--only pdf.js] [--code built-folder]
 *   [--side 1800] [--timeout 60] [--out results.json] [--against earlier.json] [--accuracy] [--limit 280]
 * <folder> is one where `npm install pdfjs-dist mupdf ai-file` was run. They are not dependencies of this project; without it only vectorplate runs.
 *
 * Every library and file gets a browser of its own. For each: the first time it is opened there (cold), then `--rounds` more
 * (warm: median, 95th percentile, fastest and slowest) until the whole first artboard is drawn, the time until the first picture
 * where a library shows one before, the most memory the browser took, how much of the file was read, and the longest the page was held up.
 * --out writes all of it, every run included. --against tells which files have become slower or faster than in such a file: only
 * when the two ranges of warm times do not even touch, as anything less is chance.
 * --accuracy measures instead how many samples come within 1% of Illustrator's own picture, as check.mjs does.
 */
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { chromium } from './browser.mjs';

const root = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    others: { type: 'string' },
    folder: { type: 'string', default: join(root, 'samples/limits') },
    rounds: { type: 'string', default: '5' },
    side: { type: 'string', default: '1800' },
    only: { type: 'string' },
    accuracy: { type: 'boolean', default: false },
    limit: { type: 'string', default: '280' },
    timeout: { type: 'string', default: '60' },
    code: { type: 'string' },
    out: { type: 'string' },
    against: { type: 'string' },
  },
});
const names =
  positionals[0]?.split(',') ??
  readdirSync(values.folder).filter((name) => name.endsWith('.ai') && existsSync(join(values.folder, name.replace(/\.ai$/, '.png'))));

/** Runs in a worker, one for MuPDF and one for ai-file, so neither holds up the page. */
const WORKERS = {
  mupdf: `import * as mupdf from '/others/mupdf/dist/mupdf.js';
    onmessage = async ({ data: { url, side } }) => {
      try {
        const bytes = await (await fetch(url)).arrayBuffer();
        const file = mupdf.Document.openDocument(bytes, 'application/pdf');
        const page = file.loadPage(0);
        const [x0, y0, x1, y1] = page.getBounds();
        const scale = side / Math.max(x1 - x0, y1 - y0);
        const map = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true, true);
        const picture = new ImageData(new Uint8ClampedArray(map.getPixels()), map.getWidth(), map.getHeight());
        const bitmap = await createImageBitmap(picture);
        for (const used of [map, page, file]) used.destroy();
        postMessage({ bitmap }, [bitmap]);
      } catch (error) { postMessage({ failed: String(error) }); }
    };
    postMessage('ready');`,
  'ai-file': `import { readAiFile, renderArtboardSvg } from '/others/ai-file/dist/index.js';
    onmessage = async ({ data: { url } }) => {
      try {
        const { document } = await readAiFile(await (await fetch(url)).arrayBuffer());
        postMessage({ svg: new Blob([renderArtboardSvg(document, 0)], { type: 'image/svg+xml' }) });
      } catch (error) { postMessage({ failed: String(error) }); }
    };
    postMessage('ready');`,
};

/** Runs in the browser. */
async function run({ names, rounds, side, only, accuracy, timeout }, compare) {
  const { DesignSession, defaultLook, overviewOf } = await import('/code/index.js');
  const post = (path, body = '') => fetch(path, { method: 'POST', body }).then((reply) => reply.text());
  const [wait, late] = [(ms) => new Promise((done) => setTimeout(done, ms)), Symbol('late')];

  const inWorker = async (kind) => {
    const worker = new Worker(`/worker/${kind}`, { type: 'module' });
    const answer = () =>
      new Promise((done, fail) => {
        worker.onmessage = ({ data }) => (data.failed ? fail(new Error(data.failed)) : done(data));
        worker.onerror = (event) => fail(new Error(event.message));
      });
    await answer();
    return (request) => {
      const answered = answer();
      worker.postMessage(request);
      return answered;
    };
  };
  const pdfjs = async () => {
    const lib = await import('/others/pdfjs-dist/build/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = '/others/pdfjs-dist/build/pdf.worker.min.mjs';
    const at = `${location.origin}/others/pdfjs-dist/`;
    return async (url, side) => {
      const task = lib.getDocument({
        url,
        disableAutoFetch: true,
        disableStream: true,
        cMapUrl: `${at}cmaps/`,
        standardFontDataUrl: `${at}standard_fonts/`,
        wasmUrl: `${at}wasm/`,
        iccUrl: `${at}iccs/`,
      });
      const page = await (await task.promise).getPage(1);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: side / Math.max(width, height) });
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(viewport.width), height: Math.round(viewport.height) });
      await page.render({ canvas, viewport }).promise;
      const bitmap = await createImageBitmap(canvas);
      await task.destroy();
      return bitmap;
    };
  };
  /** What the file holds, and when the last design began to show. */
  let [facts, first] = [];
  const ours = async () => (url, side) =>
    new Promise((done, fail) => {
      const session = new DesignSession(url);
      let info;
      first = undefined;
      session.subscribe(() => {
        const state = session.snapshot();
        if (state.status === 'failed') fail(new Error(state.message));
        if (state.status !== 'ready' || info) return;
        info = state.info;
        facts = { ...info.counts, artboards: info.artboards.length };
        session.draw('overview', overviewOf(info.artboards[0], side), { ...defaultLook(info), overprint: accuracy });
      });
      session.onFrame('overview', async (frame) => {
        first ??= performance.now();
        if (!frame.done) return;
        done(await createImageBitmap(frame.bitmap));
        session.close();
      });
    });
  const libraries = {
    vectorplate: ours,
    'pdf.js': pdfjs,
    mupdf: async () => {
      const ask = await inWorker('mupdf');
      return async (url, side) => (await ask({ url, side })).bitmap;
    },
    'ai-file': async () => {
      const ask = await inWorker('ai-file');
      return async (url, side) => {
        const { svg } = await ask({ url });
        const image = new Image();
        image.src = URL.createObjectURL(svg);
        await image.decode();
        const scale = side / Math.max(image.naturalWidth, image.naturalHeight);
        const bitmap = await createImageBitmap(image, {
          resizeWidth: Math.round(image.naturalWidth * scale),
          resizeHeight: Math.round(image.naturalHeight * scale),
        });
        URL.revokeObjectURL(image.src);
        return bitmap;
      };
    },
  };

  let [blocked, last] = [0, performance.now()];
  setInterval(() => {
    const now = performance.now();
    blocked = Math.max(blocked, now - last - 4);
    last = now;
  }, 4);
  const onPaper = (bitmap, width, height) => {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  };
  for (const [library, prepare] of Object.entries(libraries)) {
    if (only !== library) continue;
    let draw = await prepare();
    const close = [];
    for (const name of names) {
      const file = `/file/${encodeURIComponent(name)}`;
      try {
        if (accuracy) {
          const wanted = await createImageBitmap(await (await fetch(file.replace(/\.ai$/, '.png'))).blob());
          const bitmap = await Promise.race([draw(file, Math.max(wanted.width, wanted.height)), wait(20000).then(() => late)]);
          if (bitmap === late) throw new Error('took more than 20 s');
          const { width, height } = wanted;
          close.push([name, compare(onPaper(bitmap, width, height), onPaper(wanted, width, height)).off]);
          continue;
        }
        const [times, firsts, held] = [[], [], []];
        let [read, size] = [];
        for (let i = 0; i <= rounds; i++) {
          await post('/reset');
          await wait(200);
          blocked = 0;
          const started = performance.now();
          first = undefined;
          const bitmap = await Promise.race([draw(`${file}?${i}`, side), wait(timeout * 1000).then(() => late)]);
          if (bitmap === late) throw new Error(`nothing after ${timeout} s`);
          times.push(performance.now() - started);
          if (first) firsts.push(first - started);
          await wait(20);
          held.push(blocked);
          size = `${bitmap.width}x${bitmap.height}`;
          read = await post('/reset');
        }
        await post('/row', JSON.stringify({ name, library, times, firsts, held, read, size, facts }));
      } catch (error) {
        if (accuracy) close.push([name, undefined]);
        else await post('/row', JSON.stringify({ name, library, failed: String(error.message).slice(0, 120) }));
        draw = await prepare();
      }
    }
    if (!accuracy) continue;
    const known = close.filter(([, off]) => off !== undefined);
    const within = (most) => known.filter(([, off]) => off <= most).length;
    await post('/say', `${library.padEnd(12)} within 1%: ${within(1)}, within 5%: ${within(5)}, of ${names.length}; not drawn: ${names.length - known.length}`);
  }
  await post('/done');
}

const code = values.code ? resolve(values.code) : mkdtempSync(join(tmpdir(), 'vectorplate-compare-'));
if (!values.code) await build({ root, logLevel: 'error', build: { outDir: code, emptyOutDir: true } });
const page = readFileSync(join(import.meta.dirname, 'page.mjs'), 'utf8');
const compare = page.slice(page.indexOf('function compare('), page.indexOf('async function wantedPicture'));
const TYPES = { js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm' };
/** Bytes sent since the last question, and the task and the end of the browser that is open now. */
let [read, job, ended] = [0];
const rows = [];

const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const send = (type, body, status = 200) => response.writeHead(status, { 'content-type': type, 'content-length': body.length }).end(body);
  if (request.method === 'POST') {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = String(Buffer.concat(parts));
    const before = `${(read / 1e6).toFixed(1)} MB`;
    if (path === '/reset') read = 0;
    if (path === '/say') console.log(body);
    if (path === '/row') rows.push(JSON.parse(body));
    send('text/plain', Buffer.from(before));
    if (path === '/done') ended();
    return;
  }
  try {
    if (path === '/')
      return send('text/html', Buffer.from(`<!doctype html><script type="module">${compare}\n(${run})(${JSON.stringify(job)}, compare)</script>`));
    if (path.startsWith('/worker/')) return send(TYPES.js, Buffer.from(WORKERS[path.slice(8)]));
    if (path.startsWith('/code/')) return send(TYPES.js, readFileSync(join(code, path.slice(6))));
    if (path.startsWith('/others/')) {
      const file = join(values.others, 'node_modules', path.slice(8));
      return send(TYPES[file.split('.').pop()] ?? 'application/octet-stream', readFileSync(file));
    }
    const file = join(values.folder, path.slice(6));
    const { size } = statSync(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const [start, end] = range ? [Number(range[1]), Math.min(size - 1, Number(range[2] || size - 1))] : [0, size - 1];
    response.writeHead(range ? 206 : 200, {
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
      ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }),
    });
    createReadStream(file, { start, end })
      .on('data', (part) => (read += part.length))
      .pipe(response);
  } catch {
    send('text/plain', Buffer.from(''), 404);
  }
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));

let browser;
/** The most memory a browser with all its processes had, in MB, looked at three times a second. Only known on Windows. */
function watchMemory(pid) {
  if (process.platform !== 'win32') return () => undefined;
  const look = `while ($true) { (Get-CimInstance Win32_Process -Filter "ProcessId=${pid} OR ParentProcessId=${pid}" | Measure-Object PrivatePageCount -Sum).Sum; Start-Sleep -Milliseconds 300 }`;
  const watcher = spawn('powershell', ['-NoProfile', '-Command', look], { stdio: ['ignore', 'pipe', 'ignore'] });
  let most = 0;
  watcher.stdout.on('data', (part) =>
    String(part)
      .split(/\s+/)
      .forEach((v) => (most = Math.max(most, Number(v) || 0))),
  );
  return () => {
    watcher.kill();
    return Math.round(most / 2 ** 20) || undefined;
  };
}

/** Runs a task in a browser of its own. Gives the most memory it took. */
async function inBrowser(task) {
  job = { side: Number(values.side), rounds: Number(values.rounds), timeout: Number(values.timeout), accuracy: values.accuracy, ...task };
  const home = mkdtempSync(join(tmpdir(), 'vectorplate-browser-'));
  const flags = ['--headless', '--no-first-run', '--enable-unsafe-swiftshader', `--user-data-dir=${home}`];
  const over = new Promise((done) => (ended = done));
  browser = spawn(chromium(), [...flags, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const gone = new Promise((done) => browser.on('exit', () => done('gone')));
  const memory = watchMemory(browser.pid);
  const early = (await Promise.race([over, gone])) === 'gone';
  const most = memory();
  browser.kill();
  await gone;
  await new Promise((done) => setTimeout(done, 500));
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* the browser can hold on to it for a moment */
  }
  return { most, early };
}

/** Nothing may go on in the background, however this ends. */
const limit = setTimeout(() => finish(1, `Stopped after ${values.limit} seconds`), Number(values.limit) * 1000);
process.on('SIGINT', () => finish(1)).on('SIGTERM', () => finish(1));
function finish(status, message = '') {
  if (message) console.log(message);
  clearTimeout(limit);
  browser?.kill();
  if (values.out && rows.length)
    writeFileSync(values.out, `${JSON.stringify({ when: new Date().toISOString(), computer: cpus()[0].model, side: Number(values.side), rows }, null, 1)}\n`);
  if (!values.code) rmSync(code, { recursive: true, force: true, maxRetries: 5 });
  process.exit(status);
}

const at = (list, share) => Math.round([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))]);
const libraries = ['vectorplate', ...(values.others ? ['pdf.js', 'mupdf', 'ai-file'] : [])].filter((name) => !values.only || values.only === name);
if (values.accuracy) for (const only of libraries) await inBrowser({ names, only });
else {
  const earlier = values.against && JSON.parse(readFileSync(values.against, 'utf8')).rows;
  for (const name of names) {
    for (const only of libraries) {
      const { most, early } = await inBrowser({ names: [name], only });
      if (early || !rows.length || rows.at(-1).name !== name || rows.at(-1).library !== only) rows.push({ name, library: only, failed: 'the browser gave up' });
      const row = rows.at(-1);
      const { times, failed } = row;
      const label = `${name.slice(0, 36).padEnd(37)}${only.padEnd(12)}`;
      if (failed) {
        console.log(label, 'failed:', failed);
        continue;
      }
      const [cold, ...warm] = times;
      Object.assign(row, {
        bytes: statSync(join(values.folder, name)).size,
        cold,
        median: at(warm, 0.5),
        p95: at(warm, 0.95),
        least: at(warm, 0),
        most: at(warm, 1),
        memory: most,
      });
      const old = earlier?.find((other) => other.name === name && other.library === only && !other.failed);
      const verdict = !old ? '' : row.least > old.most ? `SLOWER than ${old.median}` : row.most < old.least ? `faster than ${old.median}` : 'as before';
      const firsts = row.firsts.length > 1 ? ` first ${at(row.firsts.slice(1), 0.5)}` : '';
      console.log(
        label,
        `cold ${Math.round(cold)}`.padEnd(11),
        `warm ${row.median} (${row.least}–${row.most}, p95 ${row.p95})${firsts} ms`.padEnd(54),
        `${most ?? '?'} MB`.padEnd(8),
        `read ${row.read}`.padEnd(15),
        `held ${at(row.held.slice(1), 0.5)} ms`,
        verdict,
      );
    }
  }
}
finish(0);
