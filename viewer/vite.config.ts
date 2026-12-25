import { fileURLToPath, URL } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { samples } from '../dev/samples.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig(({ mode }) => {
  /** Extra folders of designs, separated by `;`, from `.env.local`. */
  const extra = loadEnv(mode, root, 'SAMPLES_')['SAMPLES_DIRS'] ?? '';
  const folders = ['samples', ...extra.split(';').filter(Boolean)].map((folder) => resolve(root, folder.trim()));
  return {
    root: fileURLToPath(new URL('.', import.meta.url)),
    plugins: [samples(folders)],
    resolve: {
      alias: [
        { find: 'vectorplate/viewer', replacement: resolve(root, 'src/viewer/index.ts') },
        { find: 'vectorplate', replacement: resolve(root, 'src/index.ts') },
      ],
    },
    server: { port: 5180, strictPort: true, fs: { allow: [root], deny: ['.env', '.env.*', '**/*.ai', '**/*.eps', '**/samples/**'] } },
    worker: { format: 'es' as const },
    define: { PACKAGE_VERSION: JSON.stringify('dev') },
    build: { outDir: resolve(root, 'dist-viewer'), emptyOutDir: true },
  };
});
