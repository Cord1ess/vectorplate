/**
 * Opens every sample in a real browser with the code in `src/` and compares it with the picture beside it.
 * Usage: node limits/check.mjs [pattern of names] [--jobs 3] [--sheets] [--full] [--no-fonts] [--firefox] [--code built-folder]
 * --full makes the sheets at full size instead of half, to look closely.
 * --no-fonts leaves the text to the fonts the browser finds by itself, as on a page that has no font files to give.
 * --firefox opens them in the Firefox that `FIREFOX` names. Its results go to results-firefox.json, its sheets to sheets-firefox.
 * --code checks a folder that is already built, such as an older version. Its results go to results-given.json.
 * Results: samples/limits/results.json, and with --sheets one picture per sample in samples/limits/sheets.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { chromium } from './browser.mjs';
import { installedFonts } from './fonts.mjs';

const root = resolve(import.meta.dirname, '..');
const folder = join(root, 'samples', 'limits');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name) && args.splice(args.indexOf(name), 1).length > 0;
const jobsAt = args.indexOf('--jobs');
const jobs = jobsAt < 0 ? 3 : Number(args.splice(jobsAt, 2)[1]);
const codeAt = args.indexOf('--code');
const given = codeAt < 0 ? '' : resolve(args.splice(codeAt, 2)[1]);
const firefox = flag('--firefox') ? (process.env.FIREFOX ?? 'C:/Program Files/Mozilla Firefox/firefox.exe') : '';
if (firefox && !existsSync(firefox)) throw new Error('Set FIREFOX to a Firefox');
const sheetsIn = join(folder, firefox ? 'sheets-firefox' : 'sheets');
const full = flag('--full');
const fonts = flag('--no-fonts') ? new Map() : installedFonts();
const sheets = flag('--sheets') || full;
const only = args[0] ?? '';

const files = readdirSync(folder)
  .filter((n) => /\.(ai|eps)$/i.test(n) && new RegExp(only || '.').test(n))
  .sort();
const names = [...new Set(files.map((n) => n.replace(/\.(ai|eps)$/i, '')))];
const log = existsSync(join(folder, 'made.log')) ? readFileSync(join(folder, 'made.log'), 'utf8') : '';
const arts = new Map([...log.matchAll(/^\uFEFF?(\S+)\tok\t\d+\tart ([-\d.e ]+)/gm)].map(([, name, box]) => [name, box.trim().split(' ').map(Number)]));
const list = names.map((name) => ({
  name,
  art: arts.get(name),
  ai: files.includes(`${name}.ai`),
  eps: files.includes(`${name}.eps`),
  picture: existsSync(join(folder, `${name}.png`)),
}));
if (!list.length) throw new Error(`No samples in ${folder}`);
if (sheets) mkdirSync(sheetsIn, { recursive: true });

const built = given || mkdtempSync(join(tmpdir(), 'vectorplate-check-'));
if (!given) await build({ root, logLevel: 'error', build: { outDir: built, emptyOutDir: true } });

/** The same EPS without Illustrator's own data in it, so its PostScript has to be run. */
function printed(data) {
  const copy = Buffer.from(data);
  for (const mark of ['%AI9_DataStream', '%AI24_DataStream', '%AI5_BeginLayer'])
    for (let at = copy.indexOf(mark); at >= 0; at = copy.indexOf(mark, at + 1)) copy[at + 1] = 88;
  return copy;
}
const results = new Map();
const running = new Set();
let together = jobs;
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://x');
  const send = (type, body, status = 200, more = {}) =>
    response.writeHead(status, { 'content-type': type, 'content-length': body.length, ...more }).end(request.method === 'HEAD' ? undefined : body);
  if (request.method === 'POST') {
    const parts = [];
    request
      .on('data', (part) => parts.push(part))
      .on('end', () => {
        const body = Buffer.concat(parts);
        if (url.pathname === '/sheet') writeFileSync(join(sheetsIn, `${url.searchParams.get('name')}.png`), body);
        else if (url.pathname === '/start') running.add(String(body));
        else if (url.pathname === '/result') {
          const one = JSON.parse(body);
          running.delete(one.name);
          results.set(one.name, one);
          process.stdout.write(`${results.size}/${list.length} ${line(one)}\n`);
        } else if (url.pathname === '/done') finish();
        send('text/plain', Buffer.alloc(0));
      });
    return;
  }
  if (url.pathname === '/') return send('text/html', Buffer.from('<!doctype html><script type="module" src="/page.mjs"></script>'));
  if (url.pathname === '/list')
    return send(
      'application/json',
      Buffer.from(
        JSON.stringify({ list: list.filter(({ name }) => !results.has(name)), jobs: together, sheets, shrink: full ? 1 : 2, fonts: [...fonts.keys()] }),
      ),
    );
  if (url.pathname === '/page.mjs') return send('text/javascript', readFileSync(join(import.meta.dirname, 'page.mjs')));
  const [, where, name] = url.pathname.split('/').map(decodeURIComponent);
  const path = where === 'code' ? join(built, name) : where === 'font' ? (fonts.get(name) ?? '') : join(folder, name ?? '');
  if (!name || /[\\/]/.test(name) || !existsSync(path) || !statSync(path).isFile()) return send('text/plain', Buffer.alloc(0), 404);
  const data = url.searchParams.has('printed') ? printed(readFileSync(path)) : readFileSync(path);
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  const type = where === 'code' ? 'text/javascript' : 'application/octet-stream';
  if (!range) return send(type, data, 200, { 'accept-ranges': 'bytes' });
  const [from, to] = [Number(range[1]), Math.min(data.length - 1, range[2] ? Number(range[2]) : data.length - 1)];
  send(type, data.subarray(from, to + 1), 206, { 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${data.length}` });
});
const line = (one) =>
  [
    one.name.padEnd(38),
    ...['ai', 'eps', 'printed'].map((way) => {
      const r = one[way];
      return `${way} ${(!r ? '-' : r.error ? `FAILED ${r.error.slice(0, 50)}` : r.off === undefined ? 'drawn' : `${r.off.toFixed(1)}%`).padEnd(8)}`;
    }),
  ].join(' ');

await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const homes = [];
let chrome;
let over = false;
function start() {
  running.clear();
  homes.push(mkdtempSync(join(tmpdir(), 'vectorplate-browser-')));
  const address = `http://127.0.0.1:${server.address().port}/`;
  chrome = firefox
    ? spawn(firefox, ['-headless', '-no-remote', '-profile', homes.at(-1), address], { stdio: 'ignore' })
    : spawn(
        chromium(),
        ['--headless', '--no-first-run', '--enable-unsafe-swiftshader', '--js-flags=--max-old-space-size=2048', `--user-data-dir=${homes.at(-1)}`, address],
        { stdio: 'ignore' },
      );
  chrome.on('exit', () => {
    if (over) return;
    // With one file open it is known which one did it. With more, they are tried again one at a time.
    if (running.size === 1) {
      const [name] = running;
      const one = { name, [files.includes(`${name}.ai`) ? 'ai' : 'eps']: { error: 'TOOK THE BROWSER DOWN' } };
      results.set(name, one);
      console.log(line(one));
    }
    together = 1;
    if (results.size < list.length) start();
    else finish();
  });
}
start();
// A page that no longer answers counts as down too.
let seen = -1;
const watch = setInterval(() => {
  if (results.size === seen) chrome.kill();
  seen = results.size;
}, 90_000);
function finish() {
  if (over) return;
  over = true;
  clearInterval(watch);
  chrome.kill();
  const file = join(folder, firefox ? 'results-firefox.json' : given ? 'results-given.json' : 'results.json');
  const before = only && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  writeFileSync(file, JSON.stringify({ ...before, ...Object.fromEntries(results) }, null, 1));
  setTimeout(() => {
    for (const path of [...(given ? [] : [built]), ...homes])
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        /* the browser can hold on to it for a moment */
      }
    process.exit(0);
  }, 800);
}
