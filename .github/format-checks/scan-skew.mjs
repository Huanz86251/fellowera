import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument } from 'pdf-lib';
import { straightenPdf } from '../../src/pdf/scan-correction.js';

const folder = argv[2];
const pdf = await PDFDocument.create();
const angles = [];
for (const [index, angle] of argv.slice(3).entries()) {
  const number = index + 1;
  const image = await pdf.embedPng(await readFile(join(folder, 'scan-' + number + '.png')));
  const page = pdf.addPage([520, 620]);
  const crop = { x: 53, y: 17, width: 450, height: 550 };
  page.setCropBox(crop.x, crop.y, crop.width, crop.height);
  page.drawImage(image, crop);
  angles.push([number, Number(angle)]);
}
const source = await pdf.save();
await writeFile(join(folder, 'original.pdf'), source);
for (const [label, fit, sign] of [['fit', true, 1], ['full', false, 1], ['wrong', true, -1]]) {
  const result = await straightenPdf(source, { fit, angles: angles.map(([number, angle]) => [number, sign * angle]) });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.changed, [1, 2]);
  await writeFile(join(folder, label + '.pdf'), result.bytes);
}
