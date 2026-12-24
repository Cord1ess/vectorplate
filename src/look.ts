/** Ways of looking at a design. None of them change the file. */
import type { DesignInfo, Look } from './protocol.js';

/** Total ink most coated papers take before it smears or sets off, in percent. */
export const INK_LIMIT = 300;
export const ALL_PLATES: Look['plates'] = [true, true, true, true];

/** As the file was saved: hidden layers stay hidden, all inks on. */
export function defaultLook(info: Pick<DesignInfo, 'layers'> & Partial<Pick<DesignInfo, 'inks'>>): Look {
  const plates = info.inks?.length ? info.inks.map(() => true) : ALL_PLATES;
  return { hidden: info.layers.flatMap((layer, i) => (layer.visible ? [] : [i])), plates, overprint: false, outline: false };
}

export function toggleLayer(look: Look, index: number): Look {
  const hidden = look.hidden.includes(index) ? look.hidden.filter((i) => i !== index) : [...look.hidden, index].sort((a, b) => a - b);
  return { ...look, hidden };
}

export function togglePlate(look: Look, index: number): Look {
  const count = Math.max(look.plates.length, index + 1);
  return { ...look, plates: Array.from({ length: count }, (_, i) => (look.plates[i] ?? true) !== (i === index)) };
}
