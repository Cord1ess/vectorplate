import { carried, overprintOn } from './overprint.js';
import type { Channels, GradientStop, Paint, Tone } from './scene.js';

const solid = (color: Channels, spots?: Tone['spots']): Paint => ({ kind: 'solid', color, ...(spots && { spots }) });
const blend = (...stops: Partial<GradientStop>[]): Paint => ({
  kind: 'linear',
  matrix: [1, 0, 0, 1, 0, 0],
  stops: stops.map((stop, i) => ({ at: i, alpha: 1, color: [0, 0, 0, 0], ...stop })),
});

describe('overprint', () => {
  it('leaves plates alone that the object has no ink for', () => {
    const black = solid([0, 0, 0, 1]);
    expect(overprintOn('cmy', black, 0)).toBe('skip');
    expect(overprintOn('k', black, 0)).toBe('replace');
    expect(overprintOn('k', solid([1, 0, 0, 0]), 0)).toBe('skip');
    expect(overprintOn(0, black, 2)).toBe('skip');
  });
  it('replaces only the inks the object prints, even with a lighter tint', () => {
    expect(overprintOn('cmy', solid([0.4, 0, 0, 0]), 0)).toBe('some');
    expect(carried(solid([0.4, 0, 0.1, 1]), 'cmy')).toEqual([true, false, true]);
    expect(overprintOn('cmy', solid([0.4, 0.1, 0.1, 0]), 0)).toBe('replace');
  });
  it('keeps a named ink to its own plate, and the plate to that ink', () => {
    const orange = solid([0, 0, 0, 0], [[1, 0.5]]);
    expect(overprintOn('cmy', orange, 2)).toBe('skip');
    expect(overprintOn('k', orange, 2)).toBe('skip');
    expect(overprintOn(0, orange, 2)).toBe('some');
    expect(carried(orange, 0)).toEqual([false, true, false]);
    // Alone on its canvas, or on the last canvas with nothing beside it, the whole canvas is its own.
    expect(overprintOn(0, solid([0, 0, 0, 0], [[0, 0]]), 1)).toBe('replace');
    expect(overprintOn(1, solid([0, 0, 0, 0], [[3, 1]]), 4)).toBe('replace');
  });
  it('treats a blend as carrying all press inks or none', () => {
    const press = blend({ color: [1, 0, 0, 0] }, {});
    expect(overprintOn('cmy', press, 1)).toBe('replace');
    expect(overprintOn('k', press, 1)).toBe('replace');
    expect(overprintOn(0, press, 1)).toBe('skip');
    const named = blend({ spots: [[0, 1]] }, { spots: [[0, 0]] });
    expect(overprintOn('cmy', named, 2)).toBe('skip');
    expect(overprintOn(0, named, 2)).toBe('some');
    expect(overprintOn(0, blend({ spots: [[0, 1]], alpha: 0.5 }, {}), 2)).toBe('replace');
  });
  it('lets the darker colour win where there are no plates', () => {
    expect(overprintOn('rgb', solid([1, 0, 0, 0]), 0)).toBe('darken');
  });
});
