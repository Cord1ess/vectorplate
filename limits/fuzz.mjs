/**
 * Damages the samples in every way it can think of and reads what is left. Whatever a file holds,
 * reading it must end soon, and either give a scene or say plainly what is wrong.
 * Usage: node limits/fuzz.mjs [pattern of targets] [--seconds 60] [--seed 1] [--jobs 6]
 * A case that goes wrong is kept in a folder of its own under the system's temporary files, and named at the end.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const samples = join(import.meta.dirname, '../samples/limits');
/** A case may take this long before it counts as stuck. */
const LONGEST_MS = 10_000;

/** The same numbers for the same seed, so a case can be made again. */
function chance(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, below: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

const NUMBERS = ['0', '-1', '1', '127.5', '1e999', '-1e38', 'nan', '65536', '2147483648', '4294967295', '1e-300', '16#FFFFFFFF', '999999999999', '0.0000001'];
const WORDS = {
  postscript:
    'def dup exch pop roll copy index array string dict get put getinterval putinterval forall for repeat loop exit stop stopped if ifelse exec bind load begin end currentfile eexec readstring readhexstring filter token cvx cvs cvi cvr gsave grestore save restore moveto lineto curveto closepath arc arct clip eoclip fill eofill stroke newpath charpath show ashow awidthshow xshow cshow stringwidth findfont scalefont makefont setfont definefont composefont image imagemask colorimage shfill makepattern setpattern setcolorspace setcolor setdash setmatrix concat scale rotate translate currentmatrix pathbbox flattenpath setpagedevice pathforall sin sqrt ln exp idiv mod div { } [ ] << >> /a (x) <00> true false null mark cleartomark counttomark matrix aload astore length known where maxlength search anchorsearch execform ustroke ufill upath initclip rectfill rectclip setgray setcmykcolor setrgbcolor sethsbcolor findresource defineresource resourcestatus'.split(
      ' ',
    ),
  document:
    'm L C V v Y y l c n f F s S b B W h H N q Q u U *u *U A Ap XR D O R j J w M d Xa XA k K x X g G p P Bb Bg Bh Bm Bc Xm BB Bs Lb LB Ln XI XF XG Xh XH To TO Tp Tr Tx T* Tj Te Xw XW X! X# X= Xt XD Xy Xd Xs XP Zq 0 1 [ ] ( ) ; , : /Mesh /AI11Text /Mask /SymbolInstance /ForeignObject %AI5_BeginRaster %AI5_EndRaster %AI5_BeginLayer %AI5_EndLayer %_ %%Trailer'.split(
      ' ',
    ),
};

/** Bytes changed, taken out, doubled or moved, without a thought for what they mean. */
function byBytes(b, r) {
  let out = Uint8Array.from(b);
  for (let n = 1 + r.below(8); n > 0; n--) {
    const at = r.below(out.length || 1);
    const size = Math.min(out.length - at, 1 + r.below(r.pick([1, 4, 64, 4096])));
    const how = r.below(7);
    if (how < 2) out[at] = r.below(256);
    else if (how === 2) out[at] ^= 1 << r.below(8);
    else if (how === 3) out.fill(r.pick([0, 255, 32, 0x80]), at, at + size);
    else if (how === 4) out = Buffer.concat([out.subarray(0, at), out.subarray(at + size)]);
    else if (how === 5) out = Buffer.concat([out.subarray(0, at + size), out.subarray(at, at + size), out.subarray(at + size)]);
    else if (r.below(4) === 0) out = out.slice(0, at);
    else out.copyWithin(at, r.below(out.length), r.below(out.length));
  }
  return new Uint8Array(out);
}

/** Words and lines changed, so that what comes out still reads like a program. */
function byWords(b, r, words) {
  const lines = Buffer.from(b)
    .toString('latin1')
    .split(/(?<=[\r\n])/);
  for (let n = 1 + r.below(12); n > 0; n--) {
    const at = r.below(lines.length);
    const how = r.below(8);
    if (how === 0) lines.splice(at, 1 + r.below(r.pick([1, 3, 40])));
    else if (how === 1) lines.splice(at, 0, ...lines.slice(r.below(lines.length)).slice(0, 1 + r.below(30)));
    else if (how === 2) lines.splice(at, 0, `${Array.from({ length: 1 + r.below(6) }, () => r.pick(r.below(2) ? words : NUMBERS)).join(' ')}\n`);
    else {
      const tokens = (lines[at] ?? '').split(/(\s+)/);
      const place = r.below(tokens.length);
      if (how < 5) tokens[place] = /\d/.test(tokens[place] ?? '') ? r.pick(NUMBERS) : r.pick(words);
      else if (how === 5) tokens.splice(place, 1);
      else tokens.splice(place, 0, ' ', r.pick(r.below(3) ? words : NUMBERS), ' ');
      lines[at] = tokens.join('');
    }
  }
  return new Uint8Array(Buffer.from(lines.join(''), 'latin1'));
}

async function targets(L) {
  const small = (end, most) =>
    readdirSync(samples)
      .filter((name) => name.endsWith(end) && statSync(join(samples, name)).size < most)
      .map((name) => join(samples, name));
  const load = (path) => new Uint8Array(readFileSync(path));
  const seeds = new Map();
  /** Each seed is unpacked once, when it is first asked for. */
  const seed = async (key, make) => {
    if (!seeds.has(key)) seeds.set(key, await make());
    return seeds.get(key);
  };
  const open = async (bytes) => {
    const design = await L.readDesign(L.memorySource(bytes));
    const { scene, fromNative } = await L.readScene(design);
    L.traceText(scene, [], fromNative ? await L.broughtFonts(design, scene) : []);
    return scene;
  };
  const [ai, eps] = [small('.ai', 600_000), small('.eps', 600_000)];
  /** Illustrator's data of a sample. Those that have none, or a great deal, are passed over for another. */
  const native = async (r) => {
    for (;;) {
      const path = r.pick(ai);
      const data = await seed(path, () =>
        L.readDesign(L.memorySource(load(path))).then(
          (design) => design.data,
          () => undefined,
        ),
      );
      if (data && data.length < 4e6) return data;
    }
  };
  const jpegs = readdirSync(samples).filter((name) => /\.jpe?g$/.test(name) && statSync(join(samples, name)).size < 400_000);
  const own = Object.values(L.JPEGS).map((text) => new Uint8Array(Buffer.from(text, 'base64')));
  const fonts = async (r) => {
    const path = r.pick(ai.filter((name) => /text|format/.test(name)));
    return seed(`${path}#fonts`, async () => {
      const found = [];
      const shell = await L.Shell.open(L.memorySource(load(path)));
      for (let id = 1; id < 400; id++) {
        const file = Number(/\/FontFile[23]?\s+(\d+)/.exec(await shell.object(id).catch(() => ''))?.[1]);
        if (file) found.push(await shell.stream(file).catch(() => undefined));
      }
      return found.filter(Boolean);
    });
  };
  return {
    // Its data is unpacked first, and damage there is found by whatever unpacks it.
    ai: { make: async (r) => byBytes(load(r.pick(ai)), r), run: open, allowed: (error) => /^zstd: /.test(error.message) },
    eps: { make: async (r) => byBytes(load(r.pick(eps)), r), run: open },
    document: {
      make: async (r) => (r.below(3) ? byWords(await native(r), r, WORDS.document) : byBytes(await native(r), r)),
      run: async (b) => {
        const scene = L.parsePgf(b);
        L.traceText(scene, []);
        return scene;
      },
    },
    program: {
      make: async (r) => {
        const program = await seed('programs', async () => eps.map(load));
        const b = r.pick(program);
        // Without Illustrator's data, which this target does not look at.
        const end = Buffer.from(b).indexOf('%AI9_PrivateDataBegin');
        return byWords(end < 0 ? b : b.subarray(0, end), r, WORDS.postscript);
      },
      run: async (b) => L.readPostScript(b),
    },
    font: {
      make: async (r) => byBytes(r.pick(await fonts(r)) ?? new Uint8Array(4), r),
      run: async (b) => {
        const font = b[0] === 1 && b[1] === 0 && b[2] < 8 ? new L.Cff(b) : L.FontFile.open(b, 'x');
        for (let glyph = 0; font && glyph < Math.min(font.count, 300); glyph++) {
          font.outline(glyph);
          font.advance(glyph);
        }
        if (font instanceof L.Cff) [font.names(), font.numbersOf()];
      },
      // Whoever reads a font goes on without it when it is damaged.
      allowed: (error) => error instanceof RangeError || error instanceof TypeError,
    },
    jpeg: {
      make: async (r) => byBytes(r.below(3) || !jpegs.length ? r.pick(own) : load(join(samples, r.pick(jpegs))), r),
      run: async (b) => L.jpeg(b, 0, undefined, 2 ** 27),
    },
    packed: {
      make: async (r) => {
        const plain = new Uint8Array(Array.from({ length: 3000 }, (_, i) => (i * i) >> (i % 7)));
        return byBytes(r.below(2) ? deflateSync(plain) : new Uint8Array((await import('node:zlib')).zstdCompressSync(plain)), r);
      },
      run: async (b) => {
        for (const name of ['FlateDecode', 'LZWDecode', 'RunLengthDecode', 'ASCII85Decode', 'ASCIIHexDecode']) L.decodeWith(name, b, 0, { most: 2 ** 26 });
        L.zstdDecode(b, { loose: true });
        L.zstdDecode(b);
      },
      allowed: (error) => /^(?:zstd|inflate): /.test(error.message),
    },
  };
}

const plain = (L, error) => [L.NoNativeData, L.TooMuchWork, L.Unreachable, L.PsError].some((kind) => error instanceof kind);

if (isMainThread) {
  const args = process.argv.slice(2);
  const option = (name, otherwise) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? otherwise : Number(args.splice(at, 2)[1]);
  };
  const [seconds, first, jobs] = [option('seconds', 60), option('seed', 1), option('jobs', 6)];
  const only = new RegExp(args[0] ?? '.');
  const kept = join(tmpdir(), 'vectorplate-fuzz');
  rmSync(kept, { recursive: true, force: true });
  mkdirSync(kept, { recursive: true });
  const { build } = await import('vite');
  const root = join(import.meta.dirname, '..').replaceAll('\\', '/');
  const modules = [
    'bytes',
    'container',
    'native',
    'design',
    'pgf',
    'letters',
    'cff',
    'fontfile',
    'zstd',
    'kernel',
    'ps/read',
    'ps/decode',
    'ps/filters',
    'ps/jpeg',
    'ps/limits',
    'ps/objects',
    'testing/jpegs',
  ];
  const entry = join(kept, 'entry.ts');
  writeFileSync(entry, modules.map((name) => `export * from '${root}/src/${name}';`).join('\n'));
  await build({ configFile: false, logLevel: 'error', build: { ssr: entry, outDir: kept, emptyOutDir: false, minify: false } });
  const code = join(
    kept,
    readdirSync(kept).find((name) => /^entry\.m?js$/.test(name)),
  );

  const names = ['ai', 'eps', 'document', 'program', 'font', 'jpeg', 'packed'].filter((name) => only.test(name));
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  const slowest = Object.fromEntries(names.map((name) => [name, 0]));
  const faults = new Map();
  const until = Date.now() + seconds * 1000;
  let next = first;
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (Date.now() < until) {
        // A worker that is stuck or out of memory is thrown away with its case.
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { code: pathToFileURL(code).href },
          resourceLimits: { maxOldGenerationSizeMb: 1500 },
        });
        for (let alive = true; alive && Date.now() < until;) {
          const seed = next++;
          const name = names[seed % names.length];
          let made;
          const answer = await new Promise((done) => {
            const settle = (result) => {
              clearTimeout(timer);
              for (const [event, listener] of Object.entries(listeners)) worker.off(event, listener);
              done(result);
            };
            const listeners = {
              // First the case itself, which a stuck worker could not hand over any more.
              message: (answer) => (answer.made ? (made = answer.made) : settle(answer)),
              error: (error) => settle({ fault: `worker ended: ${error.message}` }),
              exit: () => settle({ fault: 'worker ended' }),
            };
            const timer = setTimeout(() => settle({ fault: `stuck for ${LONGEST_MS / 1000} s` }), LONGEST_MS + 4000);
            for (const [event, listener] of Object.entries(listeners)) worker.on(event, listener);
            worker.postMessage({ name, seed });
          });
          counts[name]++;
          slowest[name] = Math.max(slowest[name], answer.ms ?? 0);
          if (answer.fault) {
            const key = `${name}: ${answer.fault}`;
            const known = faults.get(key) ?? [];
            faults.set(key, [...known, seed]);
            if (!known.length && made) writeFileSync(join(kept, `${name}-${seed}.bin`), made);
            if (answer.ms === undefined) alive = false;
          }
        }
        await worker.terminate();
      }
    }),
  );
  for (const name of names) console.log(`${name.padEnd(9)} ${String(counts[name]).padStart(7)} cases, the slowest ${(slowest[name] / 1000).toFixed(1)} s`);
  for (const [fault, seeds] of faults) console.log(`\n${fault}\n  ${seeds.length} times, seeds ${seeds.slice(0, 5).join(' ')}`);
  console.log(faults.size ? `\nKept in ${kept}` : '\nNothing went wrong');
  process.exitCode = faults.size ? 1 : 0;
} else {
  const L = await import(workerData.code);
  await L.readyKernel();
  await L.readyForeign();
  L.useJpeg(L.jpeg);
  const known = await targets(L);
  /** A promise nobody waited for that failed: in a page it would be an error in the console. */
  let dropped;
  process.on('unhandledRejection', (error) => (dropped ??= `dropped ${error?.name}: ${error?.message}`));
  parentPort.on('message', async ({ name, seed }) => {
    const { make, run, allowed } = known[name];
    const bytes = await make(chance(seed));
    parentPort.postMessage({ made: bytes });
    const started = performance.now();
    let fault;
    try {
      await run(bytes.slice());
    } catch (error) {
      if (!plain(L, error) && !allowed?.(error)) {
        const place = /\n\s+at (?:new |async )?([\w.$<>]+)[^\n]*(?:\n\s+at (?:new |async )?([\w.$<>]+))?/.exec(error.stack ?? '');
        fault = `${error.name}: ${String(error.message).slice(0, 80)} in ${place?.[1]} < ${place?.[2]}`;
      }
    }
    const ms = performance.now() - started;
    await new Promise((done) => setImmediate(done));
    fault ??= dropped;
    dropped = undefined;
    if (!fault && ms > LONGEST_MS) fault = `took more than ${LONGEST_MS / 1000} s`;
    parentPort.postMessage({ ms, ...(fault && { fault }) });
  });
}
