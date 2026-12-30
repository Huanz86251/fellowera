import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { photoTransform } from '../../src/shared/image-exif.js';

const cases = JSON.parse(readFileSync(0, 'utf8'));
const results = [];
for (const { name, hex } of cases) {
  const file = new File([Buffer.from(hex, 'hex')], name, { type: 'image/webp' });
  const result = await photoTransform(file);
  assert.equal(Buffer.from(await file.arrayBuffer()).toString('hex'), hex, name);
  const source = result?.source ?? file;
  assert.equal(source.type, file.type, name);
  results.push({
    managed: typeof result?.correct === 'function',
    orientation: result?.orientation ?? 1,
    hex: Buffer.from(await source.arrayBuffer()).toString('hex'),
  });
}
console.log(JSON.stringify(results));
