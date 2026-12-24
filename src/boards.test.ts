import { boardMm, boardSize, cropTo, detailOf, overviewOf, placeOf, PX_PER_PT, toPage } from './boards.js';

const board = { name: 'A4', x: 100, top: 700, width: 72, height: 144 };

describe('artboard geometry', () => {
  it('measures in millimetres and canvas pixels', () => {
    expect(boardMm(board)).toEqual({ w: 25.4, h: 50.8 });
    expect(boardSize(board).w).toBeCloseTo(101.6);
  });
  it('turns canvas points into page points, y up', () => {
    expect(toPage(board, { x: 0, y: 0 })).toEqual({ x: 100, y: 700 });
    expect(toPage(board, { x: 0, y: 203.2 }).y).toBeCloseTo(556);
  });
  it('fits the whole artboard into the overview', () => {
    expect(overviewOf(board, 288)).toEqual({ x: 100, top: 700, scale: 2, width: 144, height: 288 });
  });

  it('cuts the sharp picture on the screen’s own pixels', () => {
    const camera = { x: -30.4, y: 10.3, scale: 3 };
    for (const density of [1, 1.5, 2]) {
      const view = detailOf(board, camera, { w: 200, h: 150 }, density)!;
      const place = placeOf(board, view);
      const left = (place.x * camera.scale + camera.x) * density;
      const top = (place.y * camera.scale + camera.y) * density;
      expect(left).toBeCloseTo(Math.round(left), 6);
      expect(top).toBeCloseTo(Math.round(top), 6);
      expect(place.w * camera.scale * density).toBeCloseTo(view.width, 6);
      expect(view.scale).toBeCloseTo(3 * PX_PER_PT * density);
    }
  });
  it('never draws more than the screen or anything out of sight', () => {
    const view = detailOf(board, { x: -5000, y: -9000, scale: 64 }, { w: 300, h: 200 }, 1)!;
    expect([view.width, view.height]).toEqual([300, 200]);
    expect(detailOf(board, { x: 400, y: 0, scale: 1 }, { w: 300, h: 200 }, 1)).toBeUndefined();
  });

  it('crops to the artwork with air, inside the sheet', () => {
    const crop = cropTo(board, { x: 0.5, y: 0, w: 0.5, h: 0.5 }, 0.1);
    expect(crop.top).toBe(700);
    expect(crop.x).toBeCloseTo(100 + 36 - 7.2);
    expect(crop.x + crop.width).toBeCloseTo(172);
    expect(crop.height).toBeCloseTo(79.2);
  });
});
