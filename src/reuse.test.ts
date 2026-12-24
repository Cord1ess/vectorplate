import { reuse } from './reuse.js';

const old = { x: 10, top: 90, scale: 2, width: 100, height: 80 };

describe('reuse', () => {
  it('keeps what is still in sight and lists the rest once', () => {
    const next = { ...old, x: 15, top: 88 };
    const found = reuse(old, next)!;
    expect(found.from).toEqual({ x: 10, y: 4, width: 90, height: 76 });
    expect(found.to).toEqual({ x: 0, y: 0, width: 90, height: 76 });
    const drawn = found.missing.reduce((n, b) => n + b.width * b.height, 0);
    expect(drawn + 90 * 76).toBe(100 * 80);
  });
  it('works in every direction and when the picture changes size', () => {
    const found = reuse(old, { x: 5, top: 95, scale: 2, width: 120, height: 90 })!;
    expect(found.to).toEqual({ x: 10, y: 10, width: 100, height: 80 });
    expect(found.missing.reduce((n, b) => n + b.width * b.height, 0) + 100 * 80).toBe(120 * 90);
  });
  it('starts over after a zoom, a part-pixel move or a long jump', () => {
    expect(reuse(old, { ...old, scale: 2.1 })).toBeUndefined();
    expect(reuse(old, { ...old, x: 10.2 })).toBeUndefined();
    expect(reuse(old, { ...old, x: 55 })).toBeUndefined();
  });
});
