/** Leaves only the type files that the package's own refer to. All others describe what no page can import. */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const dist = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'dist'));
const needed = new Set();
const follow = (file) => {
  if (needed.has(file) || !existsSync(file)) return;
  needed.add(file);
  for (const [, to] of readFileSync(file, 'utf8').matchAll(/(?:from |import\()['"](\.[^'"]+)\.js['"]/g)) follow(resolve(dirname(file), `${to}.d.ts`));
};
const entries = ['index.d.ts', 'viewer/index.d.ts'].map((name) => join(dist, name));
entries.forEach(follow);
if (needed.size < entries.length) throw new Error('The types of the package are missing');
for (const name of readdirSync(dist, { recursive: true })) {
  const file = join(dist, name);
  if (name.endsWith('.d.ts') && !needed.has(file)) rmSync(file);
}
