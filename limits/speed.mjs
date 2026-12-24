/**
 * Measures the engine on a few samples in headless Chromium, and whether opening design after design leaves memory behind.
 * Usage: node limits/speed.mjs [names, separated by commas] [--rounds 5] [--opens 40] [--limit 90] [--folder samples/limits] [--code built-folder]
 * --code measures a folder that is already built, such as an older version: run both and compare.
 * Times are medians in milliseconds, of the whole artboard drawn 1800 pixels large.
 */
import { execFile, spawn } from 'node:child_process';
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { chromium, watchBrowser } from './browser.mjs';

const root = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: 'string', default: '5' },
    opens: { type: 'string', default: '40' },
    folder: { type: 'string', default: join(root, 'samples/limits') },
    code: { type: 'string' },
    limit: { type: 'string', default: '90' },
  },
});
/** Simple, medium, many shapes, pictures, effects and see-through art, text, a large library, an EPS drawn from its PostScript, and one that is cut off. */
const USUAL = [
  'path-compound.ai',
  'text-styles.ai',
  'art-10000-shapes.ai',
  'image-large.ai',
  'effect-stacked.ai',
  'library-symbol-heirloom.ai',
  'ps-paths-and-arcs.eps',
  'bad-stops-halfway.eps',
];
const names = positionals[0]?.split(',') ?? USUAL.filter((name) => statSync(join(values.folder, name), { throwIfNoEntry: false }));
if (!names.length) throw new Error(`No samples in ${values.folder}. Name another folder with --folder`);

/** Runs in the browser. */
async function measure(names, rounds, opens) {
  const { DesignSession, defaultLook, overviewOf } = await import('/code/index.js');
  const median = (list) => Math.round(list.sort((a, b) => a - b)[list.length >> 1]);
  const post = (path, body = '') => fetch(path, { method: 'POST', body }).then((reply) => reply.text());
  /** The longest the page itself could not answer. */
  let [blocked, last] = [0, performance.now()];
  setInterval(() => {
    const now = performance.now();
    blocked = Math.max(blocked, now - last - 4);
    last = now;
  }, 4);
  const once = (name, again) =>
    new Promise((done) => {
      const started = performance.now();
      const session = new DesignSession(`/file/${encodeURIComponent(name)}`);
      let [info, first, drawn] = [];
      const draw = (side) => session.draw('overview', overviewOf(info.artboards[0], side), defaultLook(info));
      const end = (result) => {
        session.close();
        done(result);
      };
      session.subscribe(() => {
        const state = session.snapshot();
        if (state.status === 'failed') end({ failed: state.message, ms: performance.now() - started });
        if (state.status !== 'ready' || info) return;
        info = state.info;
        draw(1800);
      });
      session.onFrame('overview', (frame) => {
        const now = performance.now() - started;
        first ??= now;
        if (!frame.done) return;
        if (drawn !== undefined || !again) return end({ open: info.openMs, first, drawn: drawn ?? now, redraw: frame.ms });
        drawn = now;
        draw(1799);
      });
    });
  for (const name of names) {
    blocked = 0;
    const runs = [];
    for (let i = 0; i < rounds; i++) runs.push(await once(name, true));
    const of = (key) => median(runs.map((run) => run[key]));
    const { failed } = runs[0];
    const row = failed ? { ms: of('ms'), failed } : { open: of('open'), first: of('first'), drawn: of('drawn'), redraw: of('redraw') };
    await post('/row', JSON.stringify({ name, ...row, blocked: Math.round(blocked) }));
  }
  for (let i = 0; i <= opens; i++) {
    if (i % Math.ceil(opens / 4) === 0) await post('/memory', `after ${i} opens`);
    await once(names[i % names.length], false);
  }
  await post('/done');
}

const built = values.code ? resolve(values.code) : mkdtempSync(join(tmpdir(), 'vectorplate-speed-'));
if (!values.code) await build({ root, logLevel: 'error', build: { outDir: built, emptyOutDir: true } });
const home = mkdtempSync(join(tmpdir(), 'vectorplate-browser-'));

/** Memory of the browser with all its processes, in MB. Only known on Windows. */
const memory = () =>
  new Promise((done) => {
    const query = `(Get-CimInstance Win32_Process -Filter "ProcessId=${browser.pid} OR ParentProcessId=${browser.pid}" | Measure-Object PrivatePageCount -Sum).Sum`;
    execFile('powershell', ['-NoProfile', '-Command', query], (_, out) => done(Math.round(Number(out) / 2 ** 20) || '?'));
  });

const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const name = path.split('/').pop();
  const send = (type, body, status = 200, more = {}) => response.writeHead(status, { 'content-type': type, 'content-length': body.length, ...more }).end(body);
  if (request.method === 'POST') {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = String(Buffer.concat(parts));
    if (path === '/row') {
      const { name, failed, ...times } = JSON.parse(body);
      console.log(name.padEnd(36), ...Object.entries(times).map(([key, v]) => `${key} ${v}`.padEnd(13)), failed ?? '');
    } else if (path === '/memory') console.log(`memory ${body}`.padEnd(36), await memory(), 'MB');
    send('text/plain', '');
    if (path === '/done') finish(0);
    return;
  }
  if (path === '/') {
    const call = `(${measure})(${JSON.stringify(names)}, ${Number(values.rounds)}, ${Number(values.opens)})`;
    return send('text/html', Buffer.from(`<!doctype html><script type="module">${call}</script>`));
  }
  try {
    if (path.startsWith('/code/')) return send('text/javascript', readFileSync(join(built, name)));
    const file = join(values.folder, name);
    const { size } = statSync(file);
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    const [start, end] = range ? [Number(range[1]), Math.min(size - 1, Number(range[2]))] : [0, size - 1];
    response.writeHead(range ? 206 : 200, { 'content-length': end - start + 1, ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) });
    createReadStream(file, { start, end }).pipe(response);
  } catch {
    send('text/plain', '', 404);
  }
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const flags = ['--headless', '--no-first-run', '--enable-unsafe-swiftshader', `--user-data-dir=${home}`];
const browser = spawn(chromium(), [...flags, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
const stopWatching = watchBrowser(browser.pid);

/** Nothing may go on in the background, however this ends. */
const limit = setTimeout(() => finish(1, `Stopped after ${values.limit} seconds`), Number(values.limit) * 1000);
process.on('SIGINT', () => finish(1)).on('SIGTERM', () => finish(1));
function finish(code, message = '') {
  if (message) console.log(message);
  clearTimeout(limit);
  stopWatching();
  browser.kill();
  setTimeout(() => {
    for (const path of [home, ...(values.code ? [] : [built])])
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        /* the browser can hold on to it for a moment */
      }
    process.exit(code);
  }, 800);
}
