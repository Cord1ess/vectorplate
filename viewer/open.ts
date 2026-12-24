import { byId, make } from './dom.ts';

const DESIGN = /\.(ai|eps)$/i;

/** Wires up every way to open a file: the picker, dropping one anywhere, and the sample list. */
export function openers(open: (source: File | string, name: string) => void): void {
  const input = byId<HTMLInputElement>('file');
  const stage = byId('stage');
  const take = (files?: FileList | null) => {
    const file = [...(files ?? [])].find((f) => DESIGN.test(f.name));
    if (!file) return;
    byId<HTMLSelectElement>('samples').value = '';
    open(file, file.name);
  };
  byId('open').onclick = () => input.click();
  input.onchange = () => {
    take(input.files);
    input.value = '';
  };
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    stage.classList.add('dropping');
  });
  window.addEventListener('dragleave', (e) => e.relatedTarget === null && stage.classList.remove('dropping'));
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('dropping');
    take(e.dataTransfer?.files);
  });
  void listSamples(open);
}

/** Only the dev server has samples; a built viewer simply shows no list. */
async function listSamples(open: (source: string, name: string) => void): Promise<void> {
  if (!import.meta.env.DEV) return;
  const names = (await fetch('/@samples/').then(
    (r) => (r.ok ? r.json() : []),
    () => [],
  )) as string[];
  if (!names.length) return;
  const list = byId<HTMLSelectElement>('samples');
  list.append(make('option', { value: '', textContent: 'Samples' }), ...names.map((name) => make('option', { value: name, textContent: name })));
  list.onchange = () => list.value && open(`/@samples/${encodeURIComponent(list.value)}`, list.value);
  list.hidden = false;
}
