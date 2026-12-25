/**
 * The soft edges of a see-through object in a knockout group. The object was drawn on a copy of what
 * lies under the group, which has thinned it out at its edges once. Cut to its shape there, it would
 * be thinned out twice, and what is under the group would show as a light seam.
 */
import type { PixelBox } from './reuse.js';

/** One plate of a part of the picture: where the object's box starts on it. */
export interface Part {
  ctx: OffscreenCanvasRenderingContext2D;
  x: number;
  y: number;
}

/** The picture is gone through in squares this wide. Most of an object has no edges, and is then not read. */
const SIDE = 256;

/**
 * Makes the edge pixels of `over`, the object on what lies under the group, what the page is to show
 * there, and counts them as wholly inside `shape`. Of what the page holds, only as much as lies
 * outside the object stays, in place of as much of what lies under the group.
 */
export function thinOnce(over: Part, shape: Part, under: Part, page: Part, { width, height }: Pick<PixelBox, 'width' | 'height'>): void {
  for (let top = 0; top < height; top += SIDE) {
    for (let left = 0; left < width; left += SIDE) {
      const read = ({ ctx, x, y }: Part) => ctx.getImageData(x + left, y + top, Math.min(SIDE, width - left), Math.min(SIDE, height - top));
      const inside = read(shape);
      const a = inside.data;
      const edges: number[] = [];
      for (let i = 0; i < a.length; i += 4) if (a[i + 3]! > 0 && a[i + 3]! < 255) edges.push(i);
      if (!edges.length) continue;
      const mixed = read(over);
      const [o, u, p] = [mixed.data, read(under).data, read(page).data];
      for (const i of edges) {
        const outside = 1 - a[i + 3]! / 255;
        const [ink, below, there] = [o[i + 3]!, u[i + 3]! * outside, p[i + 3]! * outside];
        const all = ink + there - below;
        for (let c = i; c < i + 3; c++) o[c] = all > 0 ? (o[c]! * ink + p[c]! * there - u[c]! * below) / all : 0;
        o[i + 3] = all;
        a[i + 3] = 255;
      }
      over.ctx.putImageData(mixed, over.x + left, over.y + top);
      shape.ctx.putImageData(inside, shape.x + left, shape.y + top);
    }
  }
}
