import { giveFonts, matchFonts, type DeviceShelf } from './devicefonts.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A browser that has the given families, each once it was measured for so many times, and the given names once they were asked for so often. */
function shelf(slow: boolean, families: Record<string, number>, names: Record<string, number> = {}) {
  const asked = { measured: 0, names: [] as string[] };
  const known = new Set<string>();
  const there = (family: string) => known.has(family) || (families[family] ?? Infinity) < asked.measured;
  const browser: DeviceShelf = {
    slow,
    measure: () => {
      asked.measured++;
      return (font) => (there(/"(.+)"/.exec(font)![1]!) ? 300 : font.endsWith('monospace') ? 550 : 485);
    },
    take: async (name) => {
      asked.names.push(name);
      if (!((names[name] ?? Infinity) <= asked.names.filter((one) => one === name).length)) throw new Error('Not there');
      known.add(name);
    },
  };
  return { browser, asked };
}
const match = async (used: string[], needed: number[], browser: DeviceShelf) => {
  const started = Date.now();
  const found = matchFonts(
    used.map((name) => ({ name })),
    new Set(needed),
    browser,
  );
  await vi.runAllTimersAsync();
  return { families: (await found).map((font) => font.family), ms: Date.now() - started };
};

describe('matchFonts', () => {
  it('looks once, and only for fonts that text is left to', async () => {
    const { browser, asked } = shelf(false, { Georgia: 0, Calibri: 0 });
    expect(await match(['Georgia', 'Calibri', 'Gone'], [0, 2], browser)).toEqual({ families: ['Georgia', undefined, undefined], ms: 0 });
    expect(asked).toEqual({ measured: 1, names: [] });
  });

  it('asks a slow browser again until the font is there, on a canvas of its own each time', async () => {
    const { browser, asked } = shelf(true, { Georgia: 0, Calibri: 2 });
    expect(await match(['Georgia', 'Calibri-Bold'], [0, 1], browser)).toEqual({ families: ['Georgia', 'Calibri'], ms: 40 });
    expect(asked).toEqual({ measured: 3, names: ['Calibri-Bold', 'Calibri-Bold'] });
  });

  it('takes a font by its exact name when its family is not listed yet', async () => {
    const { browser } = shelf(true, {}, { ArialNarrow: 2 });
    expect(await match(['ArialNarrow'], [0], browser)).toEqual({ families: ['ArialNarrow'], ms: 40 });
  });

  it('believes the browser that it has a font of signs, whose letters measure like those of a stand-in', async () => {
    const { browser, asked } = shelf(true, {}, { Signs: 1 });
    const measure = () => (font: string) => (font.endsWith('monospace') ? 550 : 485);
    expect(await match(['Signs'], [0], { ...browser, measure })).toEqual({ families: ['Signs'], ms: 20 });
    expect(asked.names).toEqual(['Signs']);
  });

  it('gives a font up after a while, and does not wait for it a second time', async () => {
    const { browser } = shelf(true, {});
    const first = await match(['NoSuchFont'], [0], browser);
    expect(first).toEqual({ families: [undefined], ms: 400 });
    expect(await match(['NoSuchFont'], [0], browser)).toEqual({ families: [undefined], ms: 0 });
  });
});

describe('giveFonts', () => {
  it('hands the browser only fonts that text is left to, and goes on when it refuses one', async () => {
    const [a, b, c] = [new ArrayBuffer(1), new ArrayBuffer(2), new ArrayBuffer(3)];
    const added: [string, ArrayBuffer][] = [];
    const used = ['Traced', 'Refused', 'Kept', 'NotGiven'].map((name) => ({ name }));
    await giveFonts(used, new Set([1, 2, 3]), [{ data: a }, { data: b }, { data: c }, undefined], async (name, data) => {
      if (name === 'Refused') throw new Error('Not a font');
      added.push([name, data]);
    });
    expect(added).toEqual([['Kept', c]]);
  });
});
