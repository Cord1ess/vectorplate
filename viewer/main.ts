import { INK_LIMIT, defaultLook, type Look } from 'vectorplate';
import { createViewer } from 'vectorplate/viewer';
import { byId, make } from './dom.ts';
import { openers } from './open.ts';
import { fillPanel, showCoverage } from './panel.ts';

const notice = byId('notice');
const panel = byId('panel');
const boards = byId<HTMLSelectElement>('boards');
const ink = byId('ink');
const timing = byId('timing');

const say = (text?: string) => {
  notice.hidden = !text;
  notice.textContent = text ?? '';
};
let mark: (label: string) => void = () => undefined;

const viewer = createViewer(byId('stage'), {
  // The page has its own keys, which work wherever the focus is.
  keyboard: false,
  onZoom: (percent) => (byId('zoom').textContent = `${Math.round(percent)}%`),
  onInk: (amounts) => {
    const percents = (amounts ?? []).map((v) => Math.round(v * 100));
    const names = ['C', 'M', 'Y', 'K', ...(viewer.info?.spots ?? [])];
    const total = percents.reduce((sum, v) => sum + v, 0);
    ink.textContent = amounts ? `${percents.map((v, i) => `${names[i]} ${v}`).join('  ')}  Total ${total}%` : '';
  },
  onError: say,
  onMeasure: showCoverage,
  onOpen: (info) => {
    mark('Read');
    say();
    boards.replaceChildren(...info.artboards.map((b, i) => make('option', { value: String(i), textContent: b.name || `Artboard ${i + 1}` })));
    boards.hidden = info.artboards.length < 2;
    showPanel();
  },
});

const look = (): Look => viewer.look ?? defaultLook({ layers: [] });
const changeLook = (next: Look) => void (viewer.look = next);
function showPanel(): void {
  if (!viewer.info) return;
  fillPanel(panel, viewer.info, look, changeLook);
  const state = viewer.session?.snapshot();
  if (state?.status === 'ready' && state.measured) showCoverage(state.coverage);
}

function open(source: File | string, name: string): void {
  panel.hidden = boards.hidden = true;
  ink.textContent = timing.textContent = '';
  byId('name').textContent = name;
  say('Opening…');

  const started = performance.now();
  const times: string[] = [];
  mark = (label) => {
    times.push(`${label} ${((performance.now() - started) / 1000).toFixed(2)} s`);
    timing.textContent = times.join('  ');
  };
  let [first, sharp] = [false, false];
  viewer.open(source).onFrame('detail', ({ done }) => {
    if (!first) mark('First picture');
    if (!sharp && done) mark('Sharp');
    first = true;
    sharp ||= done;
  });
}

const flip = (key: 'outline' | 'overprint') => () => changeLook({ ...look(), [key]: !look()[key] });
const inks = (run: () => void) => () => viewer.info?.colorMode === 'cmyk' && run();
const KEYS: Record<string, () => unknown> = {
  '0': () => viewer.fit(),
  '4': () => viewer.fitArtwork(),
  '+': () => viewer.zoom(1.5),
  '=': () => viewer.zoom(1.5),
  '-': () => viewer.zoom(1 / 1.5),
  o: flip('outline'),
  p: inks(flip('overprint')),
  l: inks(() => changeLook({ ...look(), inkLimit: look().inkLimit ? undefined : INK_LIMIT })),
};
window.addEventListener('keydown', (e) => {
  if (!viewer.info || e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof HTMLElement && e.target.matches('select, input:not([type=checkbox])'))) return;
  const run = KEYS[e.key.toLowerCase()];
  if (!run) return;
  run();
  showPanel();
});

boards.onchange = () => viewer.showArtboard(Number(boards.value));
byId('fit').onclick = () => viewer.fit();
byId('art').onclick = () => viewer.fitArtwork();
openers(open);
