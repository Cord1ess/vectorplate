/**
 * Opens the same files with vectorplate and with other libraries, in the same headless Chromium, one after the other.
 * Usage: node limits/compare.mjs [--others <folder>] [names, separated by commas] [--quick] [--accuracy] [--only "mupdf,pdfium"]
 *   [--folder samples/limits] [--code built-folder] [--side 1800] [--rounds 3] [--turns 1] [--limit 30] [--out results.json] [--against earlier.json]
 *   [--speed 100] [--visit-speed 10] [--delay 20] [--visit-size 8] [--no-visit] [--no-judge] [--every 1] [--names]
 * <folder> is one where this was run: npm install --ignore-scripts pdfjs-dist mupdf @embedpdf/pdfium @anaralabs/lector-engine
 *   @xsjk/hayro ai-file illustrator-viewer illustrator-pgf fzstd eps2img pscat
 * They are not dependencies of this project, and run only in the browser, which reaches nothing but this computer. Without it only
 * vectorplate runs. The folder research/bench/others is used when it is there and none is given.
 *
 * Every library and file gets a fresh browser of its own, with the library started before the clock. Measured are, in this order:
 *   cold     the first opening, until the whole first artboard is drawn, `--side` pixels long
 *   warm     `--rounds` more: the median, with the fastest and the slowest, and the time until an unfinished picture shows
 *   zoom     from there four times closer into the middle, and `pan`: half a view aside
 *   off      how far the picture is from Illustrator's own, where one lies beside the file: see judge.mjs
 *   online   the same opening over a connection of `--speed` Mbit/s that takes `--delay` ms to answer
 *   visit    in one more fresh browser, for files up to `--visit-size` MB: the library itself has to come first, packed as a CDN
 *            sends it, over `--visit-speed` Mbit/s
 * with the bytes read, the most memory the browser took until the last warm picture, and the longest the page was held up.
 * No step may take longer than `--limit` seconds, and no more rounds begin once that much is spent.
 * --turns measures a file that many times with all libraries in turn, as a laptop's speed changes from minute to minute. The middle one of the medians counts.
 * --quick is a short run of everything, to see that it works. --accuracy only measures how close all files come to Illustrator.
 * Files from another folder than samples/limits are named by their weight, unless --names is given.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { cpus, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants } from 'node:zlib';
import { build } from 'vite';
import { chromium, watchBrowser } from './browser.mjs';
import { printed } from './eps.mjs';

const root = resolve(import.meta.dirname, '..');
const made = join(root, 'samples', 'limits');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    others: { type: 'string' },
    folder: { type: 'string', default: made },
    code: { type: 'string' },
    only: { type: 'string' },
    side: { type: 'string', default: '1800' },
    rounds: { type: 'string' },
    turns: { type: 'string', default: '1' },
    limit: { type: 'string' },
    speed: { type: 'string', default: '100' },
    'visit-speed': { type: 'string', default: '10' },
    'visit-size': { type: 'string', default: '8' },
    delay: { type: 'string', default: '20' },
    every: { type: 'string', default: '1' },
    visit: { type: 'boolean', default: true },
    judge: { type: 'boolean', default: true },
    names: { type: 'boolean', default: false },
    quick: { type: 'boolean', default: false },
    accuracy: { type: 'boolean', default: false },
    out: { type: 'string' },
    against: { type: 'string' },
  },
});
const kept = join(root, 'research', 'bench', 'others');
if (!values.others && existsSync(kept)) values.others = kept;
const { quick } = values;
const [rounds, limit] = [Number(values.rounds ?? (quick ? 1 : 3)), Number(values.limit ?? (quick ? 8 : 30))];
const AI = ['vectorplate', 'pdf.js', 'mupdf', 'pdfium', 'lector', 'hayro', 'ai-file', 'illustrator-viewer', 'illustrator-pgf'];
const EPS = ['vectorplate', 'vectorplate ps', 'eps2img', 'pscat', 'illustrator-viewer'];
const USUAL = [
  'text-styles.ai',
  'path-compound.eps',
  ...(quick ? [] : ['path-compound.ai', 'art-10000-shapes.ai', 'image-large.ai', 'text-styles.eps', 'art-10000-shapes.eps']),
];
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
/** Bigger ones are more than this computer can hold in several libraries. */
const MOST_BYTES = 1e9;

const inFolder = (name) => join(values.folder, name);
const pictureOf = (name) =>
  [name.replace(/\.(ai|eps)$/i, '.png'), ...(/\.eps$/i.test(name) ? [name.replace(/\.eps$/i, '-eps.png')] : [])]
    .reverse()
    .find((one) => existsSync(inFolder(one)));
const own = resolve(values.folder) === made;
/** Where the art of a made-up sample lies on its artboard: an EPS does not say so itself. */
const log = existsSync(inFolder('made.log')) ? readFileSync(inFolder('made.log'), 'utf8') : '';
const arts = new Map([...log.matchAll(/^\uFEFF?(\S+)\tok\t\d+\tart ([-\d.e ]+)/gm)].map(([, name, box]) => [name, box.trim().split(' ').map(Number)]));
const chosen =
  positionals[0]?.split(',') ??
  (values.accuracy
    ? readdirSync(values.folder).filter((name) => /\.(ai|eps)$/i.test(name) && pictureOf(name))
    : USUAL.filter((name) => existsSync(inFolder(name))));
/** The page only ever sees a number, so no message of a library can hold the name of a design. */
const files = chosen
  .map((name) => ({ name, bytes: statSync(inFolder(name)).size }))
  .filter(({ bytes }) => bytes < MOST_BYTES)
  .filter((_, i) => !(values.accuracy && i % Number(values.every)))
  .map(({ name, bytes }, id) => {
    const eps = /\.eps$/i.test(name);
    const picture = pictureOf(name);
    return {
      id,
      name,
      bytes,
      eps,
      label: own || values.names ? name : `${Math.round(bytes / 1e6)} MB${extname(name)}`,
      address: `/file/${id}`,
      ...(picture && { picture: `/picture/${id}` }),
      // Made-up samples are exported at 250%.
      ...(eps && own && { scale: 2.5, art: arts.get(name.slice(0, -4)) }),
    };
  });
if (!files.length) throw new Error(`No files in ${values.folder}`);
const only = values.only?.split(',').map((name) => name.trim());
const wanted = ({ eps }) => (eps ? EPS : AI).filter((name) => (values.others || name.startsWith('vectorplate')) && (!only || only.includes(name)));

const code = values.code ? resolve(values.code) : mkdtempSync(join(tmpdir(), 'vectorplate-compare-'));
if (!values.code) await build({ root, logLevel: 'error', build: { outDir: code, emptyOutDir: true } });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** The connection: bits in a millisecond, or nothing for as fast as it goes, and when its next part may leave. */
let [rate, free] = [0, 0];
/** What the page is doing: its task, bytes sent since the last question, the row it fills, and when it was last heard. */
let [job, sent, row, heard, memory, ended] = [{}, 0, {}, Date.now()];
const judged = new Map();
let current;

/** Sends in parts of 16 kB. All answers share one connection, and one that is given up stops. */
async function deliver(response, part, length) {
  const closed = once(response, 'close');
  if (rate) await sleep(Number(values.delay));
  const step = rate ? 2 ** 14 : 2 ** 18;
  for (let at = 0; at < length && !response.destroyed; at += step) {
    const bytes = part(at, Math.min(length, at + step));
    if (rate) {
      // Timers are late by up to a tick of Windows, which the next parts may catch up.
      free = Math.max(free, performance.now() - 16) + (bytes.length * 8) / rate;
      const early = free - performance.now();
      if (early > 1) await sleep(early);
      if (response.destroyed) return;
    }
    sent += bytes.length;
    if (!response.write(bytes)) await Promise.race([once(response, 'drain'), closed]);
  }
  response.end();
}

const packed = new Map();
/** A library's file as a CDN sends it. A `.br` that a library brings along is what its makers tell to serve. */
function pack(path) {
  if (!packed.has(path)) {
    const plain = readFileSync(path);
    const quality = plain.length > 1e6 ? 9 : 11;
    packed.set(
      path,
      existsSync(`${path}.br`) ? readFileSync(`${path}.br`) : brotliCompressSync(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } }),
    );
  }
  return packed.get(path);
}
/** The files each library asked for, so that they are packed before the clock of a first visit runs. */
const asked = new Map();

// Nothing the page runs can reach another address.
const SAFE = { 'content-security-policy': "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'", 'cache-control': 'no-store' };
const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://x');
  const path = decodeURIComponent(pathname);
  const send = (type, body, status = 200, more = {}) =>
    response.writeHead(status, { ...SAFE, 'content-type': type, 'content-length': body.length, ...more }).end(request.method === 'HEAD' ? undefined : body);
  if (request.method === 'POST') {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = String(Buffer.concat(parts));
    const answer = String(sent);
    heard = Date.now();
    if (path === '/reset') sent = 0;
    if (path === '/speed') rate = Number(body) * 1000;
    if (path === '/memory') row.memory = memory.sofar();
    if (path === '/row') Object.assign(row, JSON.parse(body));
    if (path === '/start') current = Number(body);
    if (path === '/judged') {
      const { id, ...result } = JSON.parse(body);
      judged.set(id, result);
    }
    send('text/plain', Buffer.from(answer));
    if (path === '/done') ended();
    return;
  }
  try {
    const [, where, ...rest] = path.split('/');
    if (rest.includes('..')) throw new Error('not here');
    if (path === '/') return send('text/html', Buffer.from('<!doctype html><script type="module" src="/limits/race.mjs"></script>'));
    if (path === '/job') {
      await memory.ready;
      return send(TYPES['.json'], Buffer.from(JSON.stringify(job)));
    }
    if (where === 'limits') return send(TYPES['.mjs'], readFileSync(join(import.meta.dirname, rest.join('/'))));
    if (where === 'picture') return send('image/png', readFileSync(inFolder(pictureOf(files[rest[0]].name))));
    if (where === 'code' || where === 'others') {
      const file = where === 'code' ? join(code, ...rest) : join(values.others, 'node_modules', ...rest);
      asked.get(job.library)?.add(file);
      const type = TYPES[extname(file)] ?? 'application/octet-stream';
      const br = rate && /\bbr\b/.test(request.headers['accept-encoding'] ?? '');
      const body = br ? pack(file) : readFileSync(file);
      // The library is loaded once and kept, as on any site.
      response.writeHead(200, {
        ...SAFE,
        'cache-control': 'max-age=3600',
        'content-type': type,
        'content-length': body.length,
        ...(br && { 'content-encoding': 'br' }),
      });
      return await deliver(response, (from, to) => body.subarray(from, to), body.length);
    }
    const { name, bytes } = files[rest[0]];
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const [start, end] = range ? [Number(range[1]), Math.min(bytes - 1, Number(range[2] || bytes - 1))] : [0, bytes - 1];
    response.writeHead(range ? 206 : 200, {
      ...SAFE,
      'accept-ranges': 'bytes',
      'content-type': 'application/octet-stream',
      'content-length': end - start + 1,
      ...(range && { 'content-range': `bytes ${start}-${end}/${bytes}` }),
    });
    if (request.method === 'HEAD') return response.end();
    if (searchParams.has('printed')) {
      const data = printed(readFileSync(inFolder(name)));
      return await deliver(response, (from, to) => data.subarray(start + from, start + to), end - start + 1);
    }
    const handle = openSync(inFolder(name));
    const read = (from, to) => {
      const part = Buffer.allocUnsafe(to - from);
      return part.subarray(0, readSync(handle, part, 0, part.length, start + from));
    };
    await deliver(response, read, end - start + 1).finally(() => closeSync(handle));
  } catch {
    if (response.headersSent) response.destroy();
    else send('text/plain', Buffer.alloc(0), 404);
  }
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));

let browser;
/** Runs a task in a browser of its own. Gives why it had to be ended, if it had to. */
async function inBrowser(task) {
  job = { side: Number(values.side), rounds, limit: limit * 1000, judge: values.judge, speed: Number(values.speed), ...task };
  [rate, free, sent, heard] = [task.visit ? Number(values['visit-speed']) * 1000 : 0, 0, 0, Date.now()];
  if (!asked.has(job.library)) asked.set(job.library, new Set());
  if (task.visit) for (const file of asked.get(job.library)) pack(file);
  const home = mkdtempSync(join(tmpdir(), 'vectorplate-browser-'));
  const flags = [
    '--headless',
    '--no-first-run',
    '--enable-unsafe-swiftshader',
    '--disable-background-networking',
    '--proxy-server=127.0.0.1:9',
    '--proxy-bypass-list=127.0.0.1',
  ];
  const over = new Promise((done) => (ended = done));
  browser = spawn(chromium(), [...flags, `--user-data-dir=${home}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const gone = new Promise((done) => browser.on('exit', () => done('the browser gave up')));
  memory = watchBrowser(browser.pid);
  let watch;
  const silent = new Promise((done) => {
    watch = setInterval(() => Date.now() - heard > limit * 1000 + 5000 && done(`over ${limit} s`), 500);
  });
  const why = await Promise.race([over, gone, silent]);
  clearInterval(watch);
  row.memory ??= memory.sofar();
  row.memoryAll = Math.max(row.memoryAll ?? 0, memory() ?? 0);
  browser.kill();
  await gone;
  await sleep(300);
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* the browser can hold on to it for a moment */
  }
  return why;
}

const results = { when: new Date().toISOString(), computer: cpus()[0].model, settings: { ...values, rounds, limit }, rows: [], accuracy: [] };
for (const path of ['folder', 'others', 'code', 'out', 'against']) delete results.settings[path];
function finish(status) {
  browser?.kill();
  if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 1)}\n`);
  if (!values.code) rmSync(code, { recursive: true, force: true, maxRetries: 5 });
  process.exit(status);
}
process.on('SIGINT', () => finish(1)).on('SIGTERM', () => finish(1));

const sorted = (list) => [...list].sort((a, b) => a - b);
const middle = (list) => sorted(list)[(list.length - 1) >> 1];
const MEASURES = { median: 'warm', cold: 'cold', zoom: 'zoom', pan: 'pan', online: 'online', visit: 'visit', memory: 'memory', read: 'bytes read' };

/** One library with one file: the race and, for a small file, the first visit. */
async function measure(file, library) {
  row = { file: file.label, bytes: file.bytes, library };
  const why = await inBrowser({ library, files: [file] });
  if (why) row[row.times ? 'ended' : 'failed'] = why;
  const { times } = row;
  if (row.failed && times) [row.ended, row.failed] = [row.failed, undefined];
  if (!row.failed && !times) row.failed = row.cold ? 'only opened once' : 'no picture';
  if (!row.failed && values.visit && !(quick && file.id) && file.bytes <= Number(values['visit-size']) * 1e6) {
    const kept = row;
    row = {};
    const late = await inBrowser({ library, files: [file], visit: true });
    Object.assign(kept, late || row.failed ? { visitFailed: late ?? row.failed } : { visit: row.visit, sent: row.sent });
    row = kept;
  }
  return row;
}
/** The turns of one file and library as one row. */
function together(turns) {
  const good = turns.filter((one) => !one.failed);
  if (!good.length) return turns[0];
  const all = { ...good[0] };
  for (const key of ['cold', 'online', 'visit', 'onlineFirst']) {
    const known = good.map((one) => one[key]).filter((v) => v !== undefined);
    if (known.length) all[key] = middle(known);
  }
  const every = good.flatMap((one) => one.times);
  const medians = good.map((one) => middle(one.times));
  const firsts = good.map((one) => one.firsts).filter((list) => list?.length);
  return {
    ...all,
    turns: medians,
    median: middle(medians),
    least: Math.min(...every),
    most: Math.max(...every),
    first: firsts.length ? middle(firsts.map(middle)) : undefined,
    zoom: all.zoom && middle(good.flatMap((one) => one.zoom ?? [])),
    pan: all.pan && middle(good.flatMap((one) => one.pan ?? [])),
    held: middle(good.flatMap((one) => one.held)),
    memory: middle(good.map((one) => one.memory ?? 0)),
    all: good.length > 1 ? good.map(({ times, zoom, pan }) => ({ times, zoom, pan })) : { times: every, zoom: all.zoom, pan: all.pan },
  };
}
const ms = (v) => (v === undefined ? '-' : v < 10 ? v.toFixed(1) : String(Math.round(v)));
function print(one) {
  const name = `${one.file.slice(0, 26).padEnd(27)}${one.library.padEnd(19)}`;
  if (one.failed) return console.log(`${name}FAILED ${one.failed}`);
  const { judged: near } = one;
  const cells = [
    [`warm ${ms(one.median)} (${ms(one.least)}-${ms(one.most)})`, 26],
    [`cold ${ms(one.cold)}`, 11],
    [one.first && one.first < one.median * 0.95 ? `first ${ms(one.first)}` : '', 11],
    [`zoom ${ms(one.zoom)} pan ${ms(one.pan)}`, 22],
    [`online ${one.onlineFailed ?? ms(one.online)}`, 14],
    [`visit ${one.visitFailed ?? ms(one.visit)}`, 12],
    [`${one.memory} MB`, 8],
    [`read ${(one.read / 1e6).toFixed(1)}`, 11],
    [`held ${ms(Math.max(one.held, one.heldMoving ?? 0))}`, 10],
    [
      near
        ? `off ${near.off.toFixed(2)}% of art ${((100 * near.off) / (near.art || 1)).toFixed(1)}% >8 ${near.over8.toFixed(1)}% mean ${near.mean.toFixed(2)}`
        : '',
      0,
    ],
    [[one.ended, one.moving].filter(Boolean).join(', '), 0],
  ];
  console.log(name + cells.map(([text, width]) => text.padEnd(width)).join(' '));
}
/** Where another library is ahead, or as good as level. A picture that is a tenth or more off is no rival. */
function lead(rows) {
  const [us, ...rest] = rows;
  if (us?.library !== 'vectorplate' || us.failed) return;
  for (const [key, label] of Object.entries(MEASURES)) {
    const best = rest
      .filter((one) => !one.failed && one[key] !== undefined && !(one.judged?.off > 10) && !one.library.startsWith('vectorplate'))
      .sort((a, b) => a[key] - b[key])[0];
    if (best && us[key] !== undefined && best[key] < us[key] * 1.05)
      console.log(`   ${best[key] < us[key] ? 'BEHIND' : 'level '} ${label}: ${ms(us[key])} against ${ms(best[key])} of ${best.library}`);
  }
}

if (values.accuracy) {
  for (const kind of [false, true]) {
    const those = files.filter(({ eps }) => eps === kind);
    if (!those.length) continue;
    for (const library of wanted(those[0])) {
      judged.clear();
      row = {};
      // A file that brings the browser down is written off, and the rest goes on in a new one.
      for (let left = those; left.length; left = left.filter(({ id }) => !judged.has(id))) {
        current = undefined;
        const why = await inBrowser({ library, files: left, accuracy: true });
        if (!why && !row.failed) break;
        const id = current ?? left[0].id;
        if (!judged.has(id)) judged.set(id, { failed: why ?? row.failed });
        row = {};
      }
      const good = [...judged.values()].filter((one) => !one.failed);
      const within = (most, of = () => 100) => good.filter((one) => (100 * one.off) / (of(one) || 1) <= most).length;
      const mean = (key) => (good.length ? (good.reduce((sum, one) => sum + one[key], 0) / good.length).toFixed(2) : '-');
      const art = ({ art }) => art;
      console.log(
        `${kind ? 'eps' : 'ai '} ${library.padEnd(19)} of ${those.length}: within 1% ${within(1)}, 5% ${within(5)}; of the art 1% ${within(1, art)}, 5% ${within(5, art)};`,
        `over those it drew: pixels over 40 ${mean('over40')}%, over 8 ${mean('over8')}%, mean ${mean('mean')}; not drawn ${those.length - good.length}`,
      );
      results.accuracy.push({ kind: kind ? 'eps' : 'ai', library, files: those.map(({ id, label }) => ({ file: label, ...judged.get(id) })) });
      if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 1)}\n`);
    }
  }
} else {
  const earlier = values.against && JSON.parse(readFileSync(values.against, 'utf8')).rows;
  for (const file of files) {
    const turns = new Map(wanted(file).map((library) => [library, []]));
    for (let turn = 0; turn < Number(values.turns); turn++)
      for (const [library, list] of turns) {
        list.push(await measure(file, library));
        if (Number(values.turns) > 1) console.log(`   turn ${turn + 1} ${library} ${list.at(-1).failed ?? ms(middle(list.at(-1).times))}`);
        else print(together(list));
      }
    const rows = [...turns.values()].map(together);
    for (const one of rows) {
      if (Number(values.turns) > 1) print(one);
      const old = earlier?.find((other) => other.file === one.file && other.library === one.library && !other.failed);
      // Only when the two ranges do not even touch, as anything less is chance.
      if (old && !one.failed)
        console.log(`   ${one.library} ${one.least > old.most ? 'SLOWER than' : one.most < old.least ? 'faster than' : 'as before,'} ${ms(old.median)}`);
    }
    lead(rows);
    results.rows.push(...rows);
    if (values.out) writeFileSync(values.out, `${JSON.stringify(results, null, 1)}\n`);
  }
}
finish(0);
