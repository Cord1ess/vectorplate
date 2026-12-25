/** Runs in a worker of the browser: illustrator-pgf's own worker, with the zstd reader it asks its host for. */
import { installIllustratorWorker } from '/others/illustrator-pgf/dist/src/worker-runtime.js';
import { decompress } from '/others/fzstd/esm/index.mjs';

installIllustratorWorker(self, { zstdDecoder: (bytes) => decompress(bytes) });
