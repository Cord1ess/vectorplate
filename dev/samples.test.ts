import { parseRange } from './samples';

describe('parseRange', () => {
  it.each([
    ['bytes=0-9', [0, 9]],
    ['bytes=90-', [90, 99]],
    ['bytes=-5', [95, 99]],
    ['bytes=50-500', [50, 99]],
  ])('%s', (header, range) => expect(parseRange(header, 100)).toEqual(range));
  it.each(['bytes=100-', 'bytes=9-3', 'bytes=-', 'lines=1-2', 'bytes=1-2,4-5'])('refuses %s', (header) => expect(parseRange(header, 100)).toBeUndefined());
});
