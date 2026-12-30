// Use java.time for the Gregorian calendar and instant conversion, offline.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicationSource } from '../../src/evidence/publication-sources.js';
import { readWebCapture } from '../../src/evidence/web-evidence.js';

const file = fileURLToPath(new URL('CaptureTimes.java', import.meta.url));
const cases = execFileSync('java', [file], { encoding: 'utf8', timeout: 30000 }).trimEnd().split(/\r?\n/u);
const example = { version: 1, kind: 'web', url: 'https://example.invalid/tides', title: 'Tide log', excerpt: 'High tide' };
let rejected = 0;
for (const line of cases) {
  const [accessedAt, expected] = line.split(' ');
  const load = () => readWebCapture({ ...example, accessedAt });
  if (expected === 'invalid') {
    assert.throws(load, /access time/u, accessedAt);
    rejected++;
  } else {
    assert.equal(publicationSource({ capture: load() }).accessedAt, expected, accessedAt);
  }
}
assert.equal(cases.length, 14_400);
assert.equal(rejected, 4_800);
console.log('OpenJDK checked 9,600 UTC access times and 4,800 invalid web capture dates.');
