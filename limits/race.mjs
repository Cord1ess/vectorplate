/**
 * Runs in the browser: one library with one file, or for the accuracy with many. compare.mjs gives the task and writes down the answers.
 * The clock stops for every library when a pixel of the picture can be read, and tidying up comes after that.
 */
import { judge, onPaper, readPicture } from './judge.mjs';
import { libraries } from './rivals.mjs';

const job = await (await fetch('/job')).json();
const post = (path, body = '') => fetch(path, { method: 'POST', body }).then((reply) => reply.text());
const tell = (facts) => post('/row', JSON.stringify(facts));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.now();

/** Ends a step that takes too long. A page that hangs is ended from outside. */
const within = async (step, limit = job.limit) => {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`over ${limit / 1000} s`)), limit)));
  try {
    return await Promise.race([step, late]);
  } finally {
    clearTimeout(timer);
  }
};

const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
/** Waits until the picture is really there: a canvas can put its work off until somebody looks. */
const look = (bitmap) => {
  probe.drawImage(bitmap, 0, 0);
  probe.getImageData(0, 0, 1, 1);
};
const blank = ({ data, width, height }) => {
  // The two outer pixels do not count: some libraries draw a line around the page.
  for (let y = 2; y < height - 2; y++)
    for (let i = (y * width + 2) * 4, end = i + (width - 4) * 4; i < end; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 741) return false;
  return true;
};
const isEmpty = (bitmap) => blank({ data: onPaper(bitmap, bitmap.width, bitmap.height), width: bitmap.width, height: bitmap.height });

let [blocked, last] = [0, now()];
setInterval(() => {
  blocked = Math.max(blocked, now() - last - 4);
  last = now();
}, 4);

let count = 0;
/** Opens a file until its first picture is there. */
async function time(open, address) {
  await post('/reset');
  await wait(120);
  blocked = 0;
  let first;
  const started = now();
  const doc = await within(open(`${address}?n=${count++}`, job.side, () => (first ??= now() - started)));
  look(doc.bitmap);
  const ms = now() - started;
  await wait(20);
  const size = `${doc.bitmap.width}x${doc.bitmap.height}`;
  return { doc, ms, first: first && Math.min(first, ms), held: blocked, size, read: Number(await post('/reset')) };
}
/** A part of an open document, as after a move by the reader. */
async function redraw(doc, view) {
  blocked = 0;
  const started = now();
  look(await within(doc.draw(view)));
  const ms = now() - started;
  await wait(20);
  return { ms, held: blocked };
}

/** Four times closer into the middle at the size of the first picture, then half a view to the right. Each round looks a bit further down. */
async function move(doc) {
  const { box } = doc;
  const scale = (4 * job.side) / Math.max(box.width, box.height);
  const [width, height] = [box.width, box.height].map((v) => Math.max(1, Math.round((v * scale) / 4)));
  const [zoom, pan, held] = [[], [], []];
  const started = now();
  for (let i = 0; i < job.rounds && (!i || now() - started < job.limit / 2); i++) {
    const view = { scale, left: box.width * 0.375, top: box.height * (0.375 + 0.05 * i), width, height };
    const near = await redraw(doc, view);
    const aside = await redraw(doc, { ...view, left: view.left + box.width / 8 });
    zoom.push(near.ms);
    pan.push(aside.ms);
    held.push(near.held, aside.held);
  }
  await tell({ zoom, pan, heldMoving: Math.max(...held) });
}

/** Everything about one file. What is known is told after each part, as the browser may not live to see the next. */
async function race([file]) {
  const started = now();
  const open = await within(libraries[job.library](job));
  await tell({ ready: now() - started });
  if (job.visit) {
    // Here the clock began before the library was asked for.
    const doc = await within(open(`${file.address}?n=visit`, job.side));
    look(doc.bitmap);
    return tell({ visit: now() - started, sent: Number(await post('/reset')) });
  }
  await wait(300);
  const begun = now();
  const spent = () => now() - begun;
  let { doc, ...cold } = await time(open, file.address);
  if (isEmpty(doc.bitmap)) throw new Error('drew an empty page');
  await tell({ cold: cold.ms, size: cold.size, read: cold.read, facts: doc.facts });
  const [times, firsts, held] = [[], [], []];
  for (let i = 0; i < job.rounds && (!i || spent() < job.limit); i++) {
    await doc.close();
    const one = await time(open, file.address);
    doc = one.doc;
    times.push(one.ms);
    held.push(one.held);
    if (one.first) firsts.push(one.first);
    await tell({ times, firsts, held, read: one.read });
  }
  await post('/memory');
  try {
    await move(doc);
  } catch (error) {
    await tell({ moving: String(error.message) });
  }
  if (file.picture && job.judge) {
    const until = now() + job.limit / 2;
    await tell({ judged: await within(judge(doc, await readPicture(file.picture), file, () => now() > until)) });
  }
  await doc.close();
  if (!job.speed) return;
  await post('/speed', String(job.speed));
  try {
    const one = await time(open, file.address);
    await tell({ online: one.ms, onlineFirst: one.first, onlineRead: one.read });
    await one.doc.close();
  } catch (error) {
    await tell({ onlineFailed: String(error.message) });
  }
}

/** One picture of each file, against the one from Illustrator. */
async function weigh(files) {
  let open = await libraries[job.library]({ overprint: true });
  for (const file of files) {
    await post('/start', String(file.id));
    const wanted = await readPicture(file.picture);
    try {
      const doc = await within(open(`${file.address}?n=0`, Math.max(wanted.width, wanted.height)));
      if (isEmpty(doc.bitmap) && !blank(wanted)) throw new Error('drew an empty page');
      const until = now() + job.limit / 2;
      const judged = await within(judge(doc, wanted, file, () => now() > until));
      await post('/judged', JSON.stringify({ id: file.id, ...judged }));
      await doc.close();
    } catch (error) {
      await post('/judged', JSON.stringify({ id: file.id, failed: String(error.message).slice(0, 160) }));
      open = await libraries[job.library]({ overprint: true });
    }
  }
}

try {
  await (job.accuracy ? weigh : race)(job.files);
} catch (error) {
  await tell({ failed: String(error?.message ?? error).slice(0, 160) });
}
await post('/done');
