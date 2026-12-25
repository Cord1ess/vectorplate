/** Bundles the worker, and beside it each part that it loads only when needed, as files that need nothing else. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type Plugin, type Rolldown } from 'vite';
import { shorten } from './shorten.ts';

const root = join(import.meta.dirname, '..');
const src = join(root, 'src').replaceAll('\\', '/');
const PARTS = { eps: 'eps.ts', loops: 'loops.ts', linked: 'linked.ts', foreign: 'foreign.ts', jpeg: 'ps/jpeg.ts' };
const HOST = '\0host:';
/** Marks a module of which a part holds its own copy, for what the worker has no use for. */
const OWN = '?own';
/** What the parts take from the worker instead of holding it a second time, by module and name, as `self.vp[place]`. */
type Shared = Map<string, Map<string, number>>;

const stem = (id: string) => id.replaceAll('\\', '/').split('?')[0]!;
const exportsOf = (id: string) =>
  [...readFileSync(id, 'utf8').matchAll(/^export (?:async )?(?:const|let|function\*?|class) (\w+)/gm)].map((match) => match[1]!);

async function bundle(input: string, plugins: Plugin[], minify: boolean, version: string): Promise<Rolldown.OutputChunk> {
  const result = (await build({
    configFile: false,
    root,
    logLevel: 'warn',
    plugins,
    define: { PACKAGE_VERSION: JSON.stringify(version) },
    build: {
      target: 'es2022',
      write: false,
      minify: false,
      modulePreload: false,
      rolldownOptions: { input, preserveEntrySignatures: 'strict', output: { format: 'es', minify } },
    },
  })) as Rolldown.RolldownOutput;
  const [chunk, ...rest] = result.output;
  if (rest.length) throw new Error(`${input} has to become a single file`);
  return chunk;
}

/** In the package the parts are loaded by address, see `partsapart.ts`. */
const apart: Plugin = {
  name: 'parts-apart',
  enforce: 'pre',
  resolveId: (id, from) => (id === './parts.js' && from ? join(src, 'partsapart.ts') : undefined),
};
/** Lets the worker offer what its parts take from it. */
const offering = (shared: Shared): Plugin => ({
  name: 'offer',
  transform(code, id) {
    if (stem(id) !== `${src}/worker.ts`) return;
    const modules = [...shared].filter(([, names]) => names.size);
    const imports = modules.map(([module, names]) => `import { ${[...names].map(([name, at]) => `${name} as shared${at}`).join(', ')} } from '${module}';`);
    const places = modules.flatMap(([, names]) => [...names.values()]).sort((a, b) => a - b);
    return `${imports.join('\n')}\n${code}\nself['vp'] = [${places.map((at) => `shared${at}`).join(', ')}];`;
  },
});
/** A module that remembers something between calls, or whose classes tell objects apart, must exist only once. */
const SINGLE = /^(?:export )?(?:let |(?:abstract )?class |const \w+[^=\n]*= new (?:Weak)?(?:Map|Set)\b)/m;
/** What the worker holds of each module: what it uses itself, or all of a module that must exist only once. */
type Held = Map<string, ReadonlySet<string>>;
function heldBy({ modules }: Rolldown.OutputChunk): Held {
  const held: Held = new Map();
  for (const [id, { renderedExports }] of Object.entries(modules)) {
    const module = stem(id);
    if (!module.startsWith(src)) continue;
    held.set(module, new Set(SINGLE.test(readFileSync(module, 'utf8')) ? exportsOf(module) : renderedExports));
  }
  return held;
}
/** Has a part take from the worker what the worker holds. */
const taking = (held: Held, shared: Shared): Plugin => ({
  name: 'take',
  enforce: 'pre',
  async resolveId(id, from) {
    if (!from || id.startsWith(HOST) || id.endsWith(OWN)) return;
    const found = await this.resolve(id, from, { skipSelf: true });
    return found && held.has(stem(found.id)) ? HOST + stem(found.id) : undefined;
  },
  load(id) {
    if (!id.startsWith(HOST)) return;
    const module = id.slice(HOST.length);
    const names = shared.get(module);
    const taken = held.get(module)!;
    const own = exportsOf(module).filter((name) => !taken.has(name));
    return [
      ...exportsOf(module)
        .filter((name) => taken.has(name))
        .map((name) => `export const ${name} = /*#__PURE__*/ self['vp'][${names?.get(name) ?? -1}];`),
      ...(own.length ? [`export { ${own.join(', ')} } from '${module}${OWN}';`] : []),
    ].join('\n');
  },
});

const IMPORT = /\bimportFrom\(/g;
/** Bundlers must not try to follow an address that is known only once the worker runs. */
const withImports = (code: string) => code.replace(IMPORT, 'import(/* webpackIgnore: true *//* @vite-ignore */');

/** The files of the worker, by name. */
export async function bundleWorker(version: string): Promise<Record<string, string>> {
  const shared: Shared = new Map();
  const worker = `${src}/worker.ts`;
  const plain = await bundle(worker, [apart], false, version);
  const held = heldBy(plain);
  // What each part takes is known once it is bundled: what it does not use is dropped from it.
  const trials = await Promise.all(Object.values(PARTS).map((file) => bundle(`${src}/${file}`, [taking(held, shared), apart], false, version)));
  let places = 0;
  for (const { modules } of trials)
    for (const [id, { renderedExports }] of Object.entries(modules)) {
      if (!id.startsWith(HOST) || !renderedExports.length) continue;
      const module = id.slice(HOST.length);
      const names = shared.get(module) ?? new Map<string, number>();
      shared.set(module, names);
      for (const name of renderedExports) if (held.get(module)!.has(name) && !names.has(name)) names.set(name, places++);
    }
  const files = await Promise.all([
    bundle(worker, [apart, offering(shared)], true, version).then((chunk) => ['worker.js', chunk] as const),
    ...Object.entries(PARTS).map(async ([part, file]) => [`${part}.js`, await bundle(`${src}/${file}`, [taking(held, shared), apart], true, version)] as const),
  ]);
  return shorten(Object.fromEntries(files.map(([name, { code }]) => [name, withImports(code)])), src);
}
