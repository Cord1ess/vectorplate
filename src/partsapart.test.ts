import { partFound, placeParts } from './partsapart.js';

describe('a part in a file of its own', () => {
  const parts = { eps: '/near/eps.js', loops: '/near/loops.js', linked: '/near/linked.js', foreign: '/near/foreign.js', jpeg: '/near/jpeg.js' };
  afterEach(() => vi.unstubAllGlobals());

  it('is loaded once from where the page says it is', async () => {
    vi.resetModules();
    const apart = await import('./partsapart.js');
    const load = vi.fn(async (address: string) => ({ address }));
    vi.stubGlobal('importFrom', load);
    apart.placeParts(parts);
    expect(await apart.epsPart()).toEqual({ address: '/near/eps.js' });
    await apart.epsPart();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('is asked for when a bundler moved it, and missed with a message when nobody has it', async () => {
    vi.resetModules();
    const apart = await import('./partsapart.js');
    vi.stubGlobal('importFrom', async (address: string) => {
      if (address.startsWith('/near')) throw new Error('Not found');
      return { address };
    });
    const ask = vi.fn();
    apart.placeParts(parts, ask);
    const missing = apart.loopsPart();
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith('loops'));
    apart.partFound('loops');
    await expect(missing).rejects.toMatchObject({ code: 'no-worker' });
    const found = apart.loopsPart();
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    apart.partFound('loops', '/far/loops.js');
    expect(await found).toEqual({ address: '/far/loops.js' });
  });

  it('may be answered without having been asked for', () => {
    placeParts();
    expect(() => partFound('eps', '/far/eps.js')).not.toThrow();
  });
});
