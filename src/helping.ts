/** What the helper does, see `helper.ts`. */
import { blobSource, counted, remoteSource } from './bytes.js';
import { Shell } from './container.js';
import { DesignError } from './errors.js';
import { blocksOf, type FromHelper, type Task, type ToHelper } from './helper.js';
import { readyKernel, sharedKernel } from './kernel.js';
import { finerOf, unwrapNative, type Finer, type Taker } from './native.js';

/** The document goes over in parts of this many bytes, */
const CHUNK = 2 << 20;
/** or as much as there is after this time. */
const LATEST_MS = 50;

/** The helper as its messages go out and come in. */
export interface Scope {
  postMessage(message: FromHelper, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToHelper>) => void) | null;
}

export async function help(scope: Scope, { place, plan, room, begun, again }: Task): Promise<void> {
  const send = (message: FromHelper, transfer: Transferable[] = []) => scope.postMessage(message, transfer);
  let chunk = new Uint8Array(CHUNK);
  /** Blocks that came back. New ones would have to be made and cleared, and the old ones lie about for a while. */
  const spare: ArrayBuffer[] = [];
  scope.onmessage = ({ data }) => void (data.type === 'spare' && spare.push(data.block));
  let filled = 0;
  let read = 0;
  let shrunk: Parameters<Taker>[1] = new Map();
  /** How many of those the other side knows of. */
  let named = 0;
  let since = performance.now();
  const post = () => {
    // A part and what is to be known of it go together.
    const part = filled ? chunk.subarray(0, filled) : new Uint8Array(0);
    send({ type: 'part', part, read, shrunk: [...shrunk].slice(named) }, [part.buffer]);
    if (filled) chunk = new Uint8Array(spare.pop() ?? new ArrayBuffer(CHUNK));
    named = shrunk.size;
    filled = read = 0;
    since = performance.now();
  };
  const postLate = () => {
    if (performance.now() - since > LATEST_MS) post();
  };
  const take: Taker = (part, all) => {
    shrunk = all;
    for (let at = 0; at < part.length;) {
      const next = part.subarray(at, at + CHUNK - filled);
      chunk.set(next, filled);
      filled += next.length;
      at += next.length;
      if (filled === CHUNK) post();
    }
    postLate();
  };
  const look = async (finer: Finer, wanted: [number, number][]) => {
    let failed = false;
    try {
      await finer(new Map(wanted), (at, samples) => send({ type: 'picture', at, samples }, [samples.buffer as ArrayBuffer]));
    } catch {
      failed = true;
    }
    send({ type: 'found', failed });
  };
  try {
    // The first word: it has started.
    post();
    await readyKernel();
    if (!sharedKernel()) throw new Error();
    const source = counted(place instanceof Blob ? blobSource(place) : remoteSource(place, begun), (bytes) => {
      read += bytes;
      postLate();
    });
    if (again) {
      const finer = finerOf(again, (read) => Shell.planned(source, plan, read));
      scope.onmessage = ({ data }) => void (data.type === 'finer' && look(finer, data.wanted));
      return await look(finer, again.wanted);
    }
    const outcome = await Shell.planned(source, plan, (parts, size) => unwrapNative(parts, size, room, !!source.near, take));
    if (!outcome) return send({ type: 'failed' });
    post();
    const { marks, packed } = outcome.result;
    if (marks) send({ type: 'end', again: { marks, ...(packed && { packed }) } }, blocksOf({ marks, packed: packed ?? [] }));
    else send({ type: 'end' });
  } catch (error) {
    send({ type: 'failed', ...(error instanceof DesignError && { message: error.message, code: error.code }) });
  }
}
