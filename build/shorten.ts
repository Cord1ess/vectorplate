/** Makes the files of the worker smaller in ways a minifier does not dare to, as it cannot see all of them at once. */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parseAst } from 'vite';

interface Part {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isPart = (value: unknown): value is Part => !!value && typeof (value as Part).type === 'string';
function walk(part: Part, visit: (part: Part, above: Part | undefined) => void, above?: Part): void {
  visit(part, above);
  for (const value of Object.values(part)) for (const one of Array.isArray(value) ? value : [value]) if (isPart(one)) walk(one, visit, part);
}

const sources = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !/\.test\.ts$|^testing/.test(name))
    .map((name) => readFileSync(join(dir, name), 'utf8'));
/** Every name that the browser gives a meaning, by TypeScript's own lists. */
function known(): Set<string> {
  const typescript = createRequire(import.meta.url).resolve('typescript/package.json');
  // They lie with the compiler, in a package for each kind of computer.
  const compiler = createRequire(typescript).resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`);
  const lib = join(dirname(compiler), 'lib');
  const lists = readdirSync(lib).filter((name) => /^lib\..*\.d\.ts$/.test(name));
  if (!lists.length) throw new Error('TypeScript no longer lists the names of the browser here');
  return new Set(lists.flatMap((name) => readFileSync(join(lib, name), 'utf8').match(/\b[a-z]\w+/gi) ?? []));
}

/**
 * Names that nothing but a class itself uses, each with a short one. A name stays as it is where it is also that of
 * something else: of a member that is not private, of a value in an object, or of anything in the browser.
 */
function shortNames(dir: string, files: readonly string[]): Map<string, string> {
  const own = new Set<string>();
  const taken = known();
  for (const text of sources(dir)) {
    for (const [, name] of text.matchAll(/^\s+private (?:static |readonly |async |get |set )*\*?(\w+)/gm)) own.add(name!);
    for (const [, name] of text.matchAll(/^\s+(?:(?:public|protected|static|readonly|async|get|set|abstract) )*\*?(\w+)(?:\??:|\(.*\{$|\??\(.*;$| = )/gm))
      taken.add(name!);
  }
  const count = new Map<string, number>();
  for (const file of files)
    walk(parseAst(file) as unknown as Part, (part, above) => {
      if (part.type === 'Literal' && typeof part['value'] === 'string') taken.add(part['value']);
      if (part.type === 'Property' && above?.type === 'ObjectExpression') taken.add((part['key'] as { name?: string }).name ?? '');
      if (part.type === 'Identifier') count.set(part['name'] as string, (count.get(part['name'] as string) ?? 0) + 1);
    });
  const names = [...own]
    .filter((name) => name.length > 2 && count.has(name) && !taken.has(name))
    .sort((a, b) => count.get(b)! - count.get(a)! || (a < b ? -1 : 1));
  return new Map(names.map((name, i) => [name, `$${i.toString(36)}`]));
}

function renamed(code: string, names: ReadonlyMap<string, string>): string {
  const changes: [start: number, end: number, text: string][] = [];
  walk(parseAst(code) as unknown as Part, (part, above) => {
    if (part['computed']) return;
    const key =
      part.type === 'MemberExpression' ? part['property'] : /^(Property|PropertyDefinition|MethodDefinition)$/.test(part.type) ? part['key'] : undefined;
    if (!isPart(key) || key.type !== 'Identifier') return;
    const short = names.get(key['name'] as string);
    if (!short) return;
    if (above?.type === 'ObjectExpression') throw new Error(`${key['name'] as string} is not private`);
    changes.push([key.start, key.end, part['shorthand'] ? `${short}:${key['name'] as string}` : short]);
  });
  let from = 0;
  let out = '';
  for (const [start, end, text] of changes.sort((a, b) => a[0] - b[0])) {
    out += code.slice(from, start) + text;
    from = end;
  }
  return out + code.slice(from);
}

/** Packed data packs badly amid program text, so it goes to the front. */
function packedFirst(code: string): string {
  const found: string[] = [];
  const rest = code.replace(/(["'`])([\w+/=]{1000,})\1/g, (_, __, text: string) => `packed${found.push(text) - 1}`);
  return found.map((text, i) => `const packed${i}="${text}";`).join('') + rest;
}

/** `dir`: where the sources lie. */
export function shorten(files: Readonly<Record<string, string>>, dir: string): Record<string, string> {
  const names = shortNames(dir, Object.values(files));
  return Object.fromEntries(Object.entries(files).map(([name, code]) => [name, packedFirst(renamed(code, names))]));
}
