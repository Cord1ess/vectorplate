import { INK_LIMIT, toggleLayer, togglePlate, type Coverage, type DesignInfo, type Look, type Unsupported, type Warning } from 'vectorplate';
import { make } from './dom.ts';

const megabytes = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

const heading = (text: string) => make('h2', { textContent: text });
const check = (label: string, checked: boolean, onchange: () => void, note = '', swatch?: string) =>
  make('label', {}, make('input', { type: 'checkbox', checked, onchange }), ...(swatch ? [chip(swatch)] : []), label, make('small', { textContent: note }));
const chip = (hex: string) => {
  const el = make('i', { className: 'chip' });
  el.style.background = hex;
  return el;
};

/** Fills the side panel. `current` is read when something is clicked, so quick clicks add up. */
export function fillPanel(panel: HTMLElement, info: DesignInfo, current: () => Look, change: (look: Look) => void): void {
  const look = current();
  const flip = (key: 'outline' | 'overprint') => () => change({ ...current(), [key]: !current()[key] });
  const inks = info.colorMode === 'cmyk';
  const limit = () => change({ ...current(), inkLimit: current().inkLimit ? undefined : INK_LIMIT });
  panel.replaceChildren(
    heading('Layers'),
    ...info.layers.map((layer, i) => check(layer.name, !look.hidden.includes(i), () => change(toggleLayer(current(), i)), String(layer.objects))),
    ...(inks
      ? [heading('Inks'), ...info.inks.map((ink, i) => check(ink.name, look.plates[i] !== false, () => change(togglePlate(current(), i)), '', ink.hex))]
      : []),
    heading('View'),
    check('Outlines', look.outline, flip('outline'), 'O'),
    ...(inks
      ? [check('Overprint preview', look.overprint, flip('overprint'), 'P'), check(`Mark ink above ${INK_LIMIT}%`, look.inkLimit !== undefined, limit, 'L')]
      : []),
    heading('File'),
    facts(info),
    ...missing(info),
  );
  panel.hidden = false;
}

function facts(info: DesignInfo): HTMLElement {
  const rows: [string, string | undefined][] = [
    ['Read from', info.native ? 'Illustrator data' : 'PostScript'],
    ['Made with', info.creator],
    ['Colour', info.colorMode.toUpperCase()],
    ['Profile', info.profile],
    ['Fonts', info.fonts.map((font) => (font.family ? font.name : `${font.name} (missing)`)).join(', ')],
    ['Bytes read', `${megabytes(info.bytesRead)} of ${megabytes(info.size)}`],
  ];
  const list = make('dl');
  for (const [name, value] of rows) if (value) list.append(make('dt', { textContent: name }), make('dd', { textContent: value }));
  if (info.colorMode === 'cmyk') list.append(make('dt', { textContent: 'Heaviest ink' }), make('dd', { id: 'heaviest', textContent: '–' }));
  return list;
}

export function showCoverage(coverage?: Coverage): void {
  const cell = document.getElementById('heaviest');
  if (cell) cell.textContent = coverage ? `${coverage.max}%` : 'Not measured';
}

const LEFT_OUT: Record<Unsupported, string> = {
  text: 'Text not placed or styled as in the file',
  font: 'Fonts not on this device, drawn in another',
  pattern: 'Patterns',
  'linked-image': 'Linked images, shown as a preview or a box',
  symbol: 'Symbols without their art',
  image: 'Images',
  'image-mask': 'Image masks',
  shading: 'Gradients',
  'stroke-outline': 'Outlined strokes',
  'named-ink': 'Named inks mixed from the press inks',
  foreign: 'Freeform gradients and other art kept as PDF',
  instruction: 'Unknown instructions',
};
const WARNINGS: Record<Warning, string> = {
  incomplete: 'The file stopped partway, so artwork is missing',
  profile: 'The press profile could not be read; colours are approximate',
  'given-profile': 'The press profile given for this page could not be read; colours are approximate',
};

/** What the engine knows it left out. Never hide this: a silent gap is worse than a visible one. */
function missing(info: DesignInfo): HTMLElement[] {
  const found = Object.entries(info.unsupported) as [Unsupported, number][];
  const list = (title: string, items: string[]) =>
    items.length ? [heading(title), make('ul', {}, ...items.map((text) => make('li', { textContent: text })))] : [];
  return [
    ...list(
      'Check this',
      info.warnings.map((w) => WARNINGS[w]),
    ),
    ...list(
      'Not drawn as in the file',
      found.map(([kind, count]) => `${LEFT_OUT[kind]}: ${count}`),
    ),
  ];
}
