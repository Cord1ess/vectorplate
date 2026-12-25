/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { bundleWorker } from './build/worker.ts';

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string };

/** Ships the worker and its parts as files of their own, named in the one form every bundler recognises. */
function shipWorker(files: Record<string, string>): Plugin {
  const names = Object.keys(files);
  return {
    name: 'ship-worker',
    enforce: 'pre',
    resolveId: (id, from) => (from && names.includes(basename(id)) ? { id: `./${basename(id)}`, external: true } : undefined),
    transform: (text, id) =>
      id.endsWith('/src/start.ts')
        ? text.replace(/new URL\('\.\/(?:ps\/)?(\w+)\.ts', import\.meta\.url\)/g, (_, name: string) => `__ADDRESS_${name}__`)
        : undefined,
    renderChunk: { order: 'post', handler: (text) => text.replace(/__ADDRESS_(\w+?)__/g, 'new URL("./$1.js", import.meta.url)') },
    generateBundle() {
      for (const [fileName, source] of Object.entries(files)) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}

/** The viewer takes from `index.js` what both need. A page then has only that to load before the worker, and no third file. */
const viewerApart: Plugin = {
  name: 'viewer-apart',
  enforce: 'pre',
  resolveId: (id, from) => (from && /[\\/]src[\\/]viewer[\\/]/.test(from) && id.startsWith('../') ? { id: './index.js', external: true } : undefined),
};

export default defineConfig(async ({ command }) => ({
  ...(command === 'build' && { plugins: [viewerApart, shipWorker(await bundleWorker(version))] }),
  define: { PACKAGE_VERSION: JSON.stringify(version) },
  build: {
    target: 'es2022',
    lib: { entry: { index: 'src/index.ts', viewer: 'src/viewer/index.ts' }, formats: ['es' as const] },
    rolldownOptions: { output: { entryFileNames: '[name].js', minify: true } },
  },
  // A slow computer, such as the one that checks each push, may need far longer than this one.
  test: { globals: true, setupFiles: ['src/testing/setup.ts'], testTimeout: 60_000, include: ['src/**/*.test.ts', 'dev/**/*.test.ts'] },
}));
