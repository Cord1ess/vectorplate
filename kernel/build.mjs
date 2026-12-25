/** Compiles `kernel.ts` and writes it into `src/kernelcode.ts`. With `--check` it only says whether that file is up to date. */
import { readFile, writeFile } from 'node:fs/promises';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import asc from 'assemblyscript/asc';

const target = new URL('../src/kernelcode.ts', import.meta.url);
let binary;
const { error, stderr } = await asc.main(
  // prettier-ignore
  ['kernel.ts', '--outFile', 'kernel.wasm', '--runtime', 'stub', '--importMemory', '--lowMemoryLimit', '1024', '--use', 'abort=', '--noAssert', '-O3', '--shrinkLevel', '1', '--converge',
    '--enable', 'simd', '--enable', 'bulk-memory', '--enable', 'nontrapping-f2i'],
  {
    readFile: (name) => readFile(new URL(name, import.meta.url), 'utf8').catch(() => null),
    writeFile: (name, content) => void (binary = Buffer.from(content)),
    listFiles: () => [],
  },
);
if (error) throw new Error(`${error.message}\n${stderr}`);
if (process.argv.includes('--check')) {
  // Not every version of zlib packs the same, so what comes out is compared.
  const packed = (await readFile(target, 'utf8')).match(/'(.*)'/)?.[1] ?? '';
  if (!inflateRawSync(Buffer.from(packed, 'base64')).equals(binary))
    throw new Error('src/kernelcode.ts is not made from kernel/kernel.ts as it is now: run `pnpm kernel`');
} else {
  const packed = deflateRawSync(binary, { level: 9, memLevel: 9 });
  const text = `/** Made from \`kernel/kernel.ts\` by \`pnpm kernel\`: ${binary.length} bytes of WebAssembly, deflated to ${packed.length}. */\nexport const CODE =\n  '${packed.toString('base64')}';\n`;
  await writeFile(target, text);
  console.log(`${binary.length} bytes, ${packed.length} deflated`);
}
