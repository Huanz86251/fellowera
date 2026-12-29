import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFName, degrees, rgb } from 'pdf-lib';
import { prepareRunningLabelFile } from '../../src/pdf/running-label-file.js';
import { defaultRunningLabels } from '../../src/pdf/running-labels.js';

const doc = await PDFDocument.create();
for (const unit of [1, 2]) {
  for (const angle of [0, 90, 180, 270]) {
    const page = doc.addPage([384 / unit, 324 / unit]);
    page.setRotation(degrees(angle));
    // The two groups describe the same physical crop in different units.
    const corners = unit === 1 ? [37, 19, 325, 235] : [325, 235, 37, 19];
    page.node.set(PDFName.of('CropBox'), doc.context.obj(corners.map(value => value / unit)));
    page.node.set(PDFName.of('UserUnit'), doc.context.obj(unit));
    page.drawRectangle({ x: 175 / unit, y: 121 / unit, width: 12 / unit, height: 12 / unit, color: rgb(0, 0, 0) });
  }
}
let bytes = await doc.save();
const folder = argv[2];
const all = [1, 2, 3, 4, 5, 6, 7, 8];
await writeFile(join(folder, 'original.pdf'), bytes);
async function update(name, options) {
  const file = new File([bytes], 'proof.pdf', { type: 'application/pdf' });
  const next = await prepareRunningLabelFile({ file, ...options, signal: AbortSignal.timeout(10000) });
  assert.equal(next.status, 'ready');
  bytes = next.bytes;
  await writeFile(join(folder, name + '.pdf'), bytes);
}
const settings = { ...defaultRunningLabels, horizontal: 12.7, vertical: 12.7, size: 14 };
await update('top', { selected: all, settings: { ...settings, color: '#ff0000', slots: ['H{page}', '', '', '', '', ''] } });
await update('bottom', { selected: [1, 4, 6, 7], settings: { ...settings, color: '#0000ff', slots: ['', '', '', '', '', 'H{page}'] } });
await update('removed', { selected: all, remove: true });
