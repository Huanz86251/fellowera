import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { inspectOffice } from '../../src/app/office/office-input.js';

const file = new File([await readFile(argv[2])], 'reordered.pptx');
assert.deepEqual(await inspectOffice(file), { ext: 'pptx', slides: 2, language: 'fr-FR' });
for (const range of ['2', '2,1', '2,1-2']) {
  assert.equal((await inspectOffice(file, undefined, range)).language, 'en-US', range);
}
console.log('PowerPoint preflight followed the export range after a slide move.');
