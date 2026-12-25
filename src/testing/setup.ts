/** Before any test: the kernel as the worker has it, beside it the plain loops, which some tests compare it with, the decoder for JPEG and what reads freeform gradients. */
import { readyKernel, readyLoops } from '../kernel.js';
import { readyForeign } from '../pgf.js';
import { useJpeg } from '../ps/decode.js';
import { jpeg } from '../ps/jpeg.js';

await readyKernel();
await readyLoops();
await readyForeign();
useJpeg(jpeg);
