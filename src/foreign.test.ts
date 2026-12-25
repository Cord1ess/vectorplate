import { parsePgf } from './pgf.js';
import type { MeshNode } from './scene.js';
import { bytes, commented85, corners, pgf, piece } from './testing/fixtures.js';

/** The document with the piece between its own lines, 10 to the right and 200 up. */
const read = (pdf: Uint8Array, rgb = false) =>
  parsePgf(
    pgf(
      [{ name: 'Art', body: `/ForeignObject :\n1 /Version ,\n10 200 110 250  /Bounds ,\n/Data ,\n${commented85(pdf)}\n;\n0 0 1 0 k\n1 1 m\n5 1 L\n5 5 L\nf` }],
      '',
      rgb,
    ),
  );

describe('art kept as a piece of PDF', () => {
  it('draws a freeform gradient as a mesh in its place', () => {
    const scene = read(piece());
    expect(scene.unsupported).toEqual({});
    expect(scene.counts).toMatchObject({ meshes: 1, paths: 1 });
    const mesh = scene.layers[0]!.nodes[0] as MeshNode;
    expect(mesh.bounds).toEqual([10, 200, 110, 250]);
    // Twelve points around the triangle, then the inks of its corners, the last of them twice.
    expect([...mesh.patches].slice(24)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('takes screen colours over in a document of light', () => {
    const mesh = read(piece({ space: 'RGB', data: corners(3) }), true).layers[0]!.nodes[0] as MeshNode;
    expect([...mesh.patches].slice(24, 32)).toEqual([1, 0, 0, 0, 0, 1, 0, 0]);
  });

  it('counts whatever else such a piece holds, and goes on behind it', () => {
    const others: Uint8Array[] = [
      piece({ contents: '/Gs0 gs /Sh0 sh' }),
      piece({ contents: '10 10 20 20 re W n /Sh0 sh' }),
      piece({ contents: '/Sh1 sh' }),
      piece({ contents: '' }),
      piece({ space: 'N' }),
      piece({ extra: '/Function 7 0 R' }),
      piece({ extra: '/Filter/LZWDecode' }),
      piece().subarray(0, 60),
      bytes('nothing of the kind'),
    ];
    for (const pdf of others) expect(read(pdf)).toMatchObject({ unsupported: { foreign: 1 }, counts: { meshes: 0, paths: 1 } });
  });
});
