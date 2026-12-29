import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { tiffPages, tiffPixels } from '../../src/pdf/tiff-pages.js';

const cases = JSON.parse(readFileSync(0, 'utf8'));
const failures = [];
for (const [name, hex, expected] of cases) {
  const buffer = Uint8Array.from(Buffer.from(hex, 'hex')).buffer;
  try {
    const [page] = tiffPages(buffer, 1);
    const rgba = await tiffPixels(buffer, page);
    const reference = Buffer.from(expected, 'hex');
    assert.equal(rgba.length, reference.length);
    const index = rgba.findIndex((v, i) => v !== reference[i]);
    if (index !== -1) failures.push(`${name}: byte ${index} was ${rgba[index]}, expected ${reference[index]}`);
    assert.equal(Buffer.from(buffer).toString('hex'), hex, 'Input was modified');
  } catch (error) {
    failures.push(name + ': ' + error);
  }
}
assert.deepEqual(failures, []);
console.log(`Checked all RGBA bytes in ${cases.length} TIFF scans against Pillow.`);
