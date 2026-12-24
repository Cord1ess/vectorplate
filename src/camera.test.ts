import { clampPan, fitTo, percentForScale, scaleForPercent, screenToContent, zoomAt } from './camera.js';

const viewport = { w: 800, h: 600 };

describe('camera', () => {
  it('centres what it fits', () => {
    const camera = fitTo({ x: 100, y: 50, w: 200, h: 100 }, viewport);
    expect(screenToContent(camera, { x: 400, y: 300 })).toEqual({ x: 200, y: 100 });
    expect(camera.scale).toBeCloseTo(3.6);
  });
  it('keeps the point under the cursor while zooming', () => {
    const before = { x: 10, y: 20, scale: 1 };
    const anchor = { x: 333, y: 222 };
    const was = screenToContent(before, anchor);
    const now = screenToContent(zoomAt(before, 5, anchor), anchor);
    expect(now.x).toBeCloseTo(was.x);
    expect(now.y).toBeCloseTo(was.y);
  });
  it('stays within the zoom range', () => {
    expect(percentForScale(zoomAt({ x: 0, y: 0, scale: 1 }, 1e6, { x: 0, y: 0 }).scale)).toBeCloseTo(6400);
    expect(percentForScale(scaleForPercent(150))).toBeCloseTo(150);
  });
  it('keeps some artwork on screen', () => {
    expect(clampPan({ x: 5000, y: -5000, scale: 1 }, { w: 300, h: 300 }, viewport)).toEqual({ x: 736, y: -236, scale: 1 });
  });
});
