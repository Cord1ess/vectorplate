import { defaultLook, toggleLayer, togglePlate } from './look.js';

const layer = (visible: boolean) => ({ name: 'L', visible, locked: false, color: '#000', objects: 1 });

describe('look', () => {
  it('starts as the file was saved', () => {
    expect(defaultLook({ layers: [layer(true), layer(false)] })).toMatchObject({ hidden: [1], plates: [true, true, true, true] });
  });
  it('switches layers and inks without touching the look it was given', () => {
    const look = defaultLook({ layers: [layer(true), layer(false)] });
    expect(toggleLayer(look, 0).hidden).toEqual([0, 1]);
    expect(toggleLayer(look, 1).hidden).toEqual([]);
    expect(togglePlate(look, 3).plates).toEqual([true, true, true, false]);
    expect(look.hidden).toEqual([1]);
  });
  it('has a switch for every named ink, shown until switched off', () => {
    const inks = ['Cyan', 'Magenta', 'Yellow', 'Black', 'Orange'].map((name) => ({ name, hex: '#000' }));
    expect(defaultLook({ layers: [], inks }).plates).toEqual([true, true, true, true, true]);
    const short = defaultLook({ layers: [] });
    expect(togglePlate(short, 5).plates).toEqual([true, true, true, true, true, false]);
    expect(togglePlate(togglePlate(short, 5), 5).plates[5]).toBe(true);
  });
});
