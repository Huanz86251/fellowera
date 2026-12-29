import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { inspectOffice } from '../../src/app/office/office-input.js';

const file = new File([await readFile(argv[2])], 'reordered.pptx');
assert.deepEqual(await inspectOffice(file), { ext: 'pptx', slides: 2, language: 'fr-FR' });
console.log('PowerPoint preflight used the first slide in reading order after a move.');
