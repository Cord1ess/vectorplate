import { decode, identityMap } from './cmap.js';

describe('the character map every interpreter has', () => {
  it('reads two bytes as one code, which is the letter’s number', () => {
    expect(decode(identityMap(false), Uint8Array.of(0, 1, 1, 0))).toEqual([
      [1, 1],
      [256, 256],
    ]);
  });

  it('gives a byte left over at the end the font’s letter for what is missing', () => {
    expect(decode(identityMap(false), Uint8Array.of(0, 1, 7))).toEqual([
      [1, 1],
      [7, 0],
    ]);
  });

  it('says which way its lines run', () => {
    expect([identityMap(false).get('WMode'), identityMap(true).get('WMode')]).toEqual([0, 1]);
  });
});
