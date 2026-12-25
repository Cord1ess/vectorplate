/** Says how large the package is, and fails when a page would have to download more than it may. */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const kB = (...names) =>
  names.reduce((sum, name) => sum + gzipSync(readFileSync(new URL(`../dist/${name}.js`, import.meta.url)), { level: 9 }).length, 0) / 1000;
/** What a page downloads with the viewer, in kilobytes as servers send it. */
const limits = { 'an .ai': [['index', 'viewer', 'worker'], 110], 'an EPS': [['index', 'viewer', 'worker', 'eps'], 147] };
let over = false;
for (const [kind, [names, most]] of Object.entries(limits)) {
  const size = kB(...names);
  console.log(`To show ${kind}: ${size.toFixed(1)} kB of at most ${most} kB, compressed`);
  over ||= size > most;
}
if (over) process.exitCode = 1;
