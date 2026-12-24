/** Compiles `kernel.ts` and writes it into `src/kernelcode.ts`. With `--check` it only says whether that file is up to date. */
import { readFile, writeFile } from 'node:fs/promises';
import asc from 'assemblyscript/asc';

const target = new URL('../src/kernelcode.ts', import.meta.url);
let binary;
const { error, stderr } = await asc.main(
  // prettier-ignore
  ['kernel.ts', '--outFile', 'kernel.wasm', '--runtime', 'stub', '--importMemory', '--lowMemoryLimit', '1024', '--use', 'abort=', '--noAssert', '-O3', '--converge',
    '--enable', 'simd', '--enable', 'bulk-memory', '--enable', 'nontrapping-f2i'],
  {
    readFile: (name) => readFile(new URL(name, import.meta.url), 'utf8').catch(() => null),
    writeFile: (name, content) => void (binary = content),
    listFiles: () => [],
  },
);
if (error) throw new Error(`${error.message}\n${stderr}`);
const text = `/** Made from \`kernel/kernel.ts\` by \`pnpm kernel\`: ${binary.length} bytes of WebAssembly. */\nexport const CODE =\n  '${Buffer.from(binary).toString('base64')}';\n`;
if (process.argv.includes('--check')) {
  if ((await readFile(target, 'utf8')) !== text) throw new Error('src/kernelcode.ts is not made from kernel/kernel.ts as it is now: run `pnpm kernel`');
} else {
  await writeFile(target, text);
  console.log(`${binary.length} bytes`);
}
