/** The fonts installed on this computer, by the PostScript name a design knows them by: name to file. */
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const adobe = 'C:/Program Files/Adobe';
const folders = [
  'C:/Windows/Fonts',
  join(homedir(), 'AppData/Local/Microsoft/Windows/Fonts'),
  // Illustrator brings its default font along without installing it.
  ...(existsSync(adobe) ? readdirSync(adobe).map((name) => join(adobe, name, 'Support Files/Required/Fonts')) : []),
  ...(process.env.FONTS?.split(';') ?? []),
];

function namesIn(path) {
  const file = openSync(path);
  const read = (at, size) => {
    const part = Buffer.alloc(size);
    readSync(file, part, 0, size, at);
    return part;
  };
  try {
    const start = read(0, 12);
    const several = start.toString('latin1', 0, 4) === 'ttcf';
    const count = several ? start.readUInt32BE(8) : 1;
    const starts = several ? Array.from({ length: count }, (_, i) => read(12 + 4 * i, 4).readUInt32BE()) : [0];
    return starts.flatMap((at) => {
      const tables = read(at + 12, 16 * read(at + 4, 2).readUInt16BE());
      const entry = [...Array(tables.length / 16).keys()].find((i) => tables.toString('latin1', 16 * i, 16 * i + 4) === 'name');
      if (entry === undefined) return [];
      const table = read(tables.readUInt32BE(16 * entry + 8), tables.readUInt32BE(16 * entry + 12));
      for (let i = 0; i < table.readUInt16BE(2); i++) {
        const p = 6 + 12 * i;
        if (table.readUInt16BE(p) !== 3 || table.readUInt16BE(p + 6) !== 6) continue;
        const from = table.readUInt16BE(4) + table.readUInt16BE(p + 10);
        return [
          Buffer.from(table.subarray(from, from + table.readUInt16BE(p + 8)))
            .swap16()
            .toString('utf16le'),
        ];
      }
      return [];
    });
  } finally {
    closeSync(file);
  }
}

export const installedFonts = () =>
  new Map(
    folders
      .filter(existsSync)
      .flatMap((folder) => readdirSync(folder).map((name) => join(folder, name)))
      .filter((path) => /\.(ttf|otf|ttc|otc)$/i.test(path))
      .flatMap((path) => namesIn(path).map((name) => [name, path])),
  );
