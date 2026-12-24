/// <reference types="vitest/config" />
import { build, defineConfig, type Plugin } from 'vite';

/** The worker as one file that needs nothing beside it. */
async function bundleWorker(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    build: { target: 'es2022', write: false, modulePreload: false, rollupOptions: { input: 'src/worker.ts', output: { format: 'es' } } },
  });
  const output = Array.isArray(result) ? result[0]!.output : 'output' in result ? result.output : [];
  const [chunk, ...rest] = output;
  if (chunk?.type !== 'chunk' || rest.length) throw new Error('The worker has to be a single file');
  return chunk.code;
}

/** Ships the worker as `worker.js`, named in the one form every bundler recognises. */
function shipWorker(code: string): Plugin {
  const source = "new URL('./worker.ts', import.meta.url)";
  return {
    name: 'ship-worker',
    enforce: 'pre',
    transform: (text, id) => (id.endsWith('/src/start.ts') ? text.replace(source, '__WORKER_ADDRESS__') : undefined),
    renderChunk: { order: 'post', handler: (text) => text.replace('__WORKER_ADDRESS__', 'new URL("./worker.js", import.meta.url)') },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'worker.js', source: code });
    },
  };
}

export default defineConfig(async ({ command }) => {
  const code = command === 'build' ? await bundleWorker() : '';
  return {
    ...(code && { plugins: [shipWorker(code)], define: { WORKER_CODE: JSON.stringify(code) } }),
    build: {
      target: 'es2022',
      lib: { entry: { index: 'src/index.ts', viewer: 'src/viewer/index.ts' }, formats: ['es' as const] },
      rollupOptions: {
        output: { entryFileNames: '[name].js', chunkFileNames: (chunk: { name: string }) => (chunk.name === 'spare' ? 'spare.js' : 'shared.js') },
      },
    },
    // A slow computer, such as the one that checks each push, may need far longer than this one.
    test: { globals: true, testTimeout: 60_000, include: ['src/**/*.test.ts', 'dev/**/*.test.ts'] },
  };
});
