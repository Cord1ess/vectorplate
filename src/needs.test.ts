import { checkBrowser, type BrowserParts } from './needs.js';

const canvas = (context: object | null) =>
  class {
    getContext = () => context;
  } as unknown as typeof OffscreenCanvas;
const whole: BrowserParts = { OffscreenCanvas: canvas({}), DecompressionStream: class {} as unknown as typeof DecompressionStream, Array };

describe('checkBrowser', () => {
  it('lets a browser through that has all parts', () => {
    expect(() => checkBrowser(whole)).not.toThrow();
  });

  it('names the part that is missing', () => {
    expect(() => checkBrowser({ ...whole, OffscreenCanvas: undefined })).toThrow('it has no OffscreenCanvas');
    expect(() => checkBrowser({ ...whole, OffscreenCanvas: canvas(null) })).toThrow('it has no 2D drawing in an OffscreenCanvas');
    expect(() => checkBrowser({ ...whole, DecompressionStream: undefined })).toThrow('it has no DecompressionStream');
    expect(() => checkBrowser({ ...whole, Array: { prototype: {} } as unknown as ArrayConstructor })).toThrow('it has no Array.findLast');
  });
});
