/** The same EPS without Illustrator's own data in it, so its PostScript has to be run. */
export function printed(data) {
  const copy = Buffer.from(data);
  for (const mark of ['%AI9_DataStream', '%AI24_DataStream', '%AI5_BeginLayer'])
    for (let at = copy.indexOf(mark); at >= 0; at = copy.indexOf(mark, at + 1)) copy[at + 1] = 88;
  return copy;
}
