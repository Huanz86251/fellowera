import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectRepeatedPages } from '../src/pdf/duplicate-pages-file.js';
import { duplicateCandidates, keepPageCopy, repeatedPageGroups, suggestDuplicateRemovals } from '../src/pdf/duplicate-pages.js';
import { repeatedInspectionPdf } from './pdf-duplicate-pages-fixture.mjs';

test('native repeated page inspection retains separate paper boundaries and protected copy identities', async () => {
  const { status, rows } = await inspectRepeatedPages(await repeatedInspectionPdf());
  assert.equal(status, 'ready');
  assert.equal(rows.length, 13);
  assert.deepEqual(rows.filter(({ protection }) => protection).map(({ page, protection }) => [page, protection]),
    [[5, 'annotations'], [6, 'referenced'], [13, 'annotations']]);
  assert.equal(rows[8].geometry, rows[9].geometry);
  assert.notEqual(rows[8].geometry, rows[11].geometry);
});

test('only fine matches with identical selectable wording receive removal suggestions', () => {
  const row = (page, options) => ({ page, geometry: 'letter', protection: null, textKey: 'wording',
    visual: { key: 'small', aspect: 1, grid: Uint8Array.from({ length: 320 }, () => 32) }, confirmed: 'same fine raster',
    ...options });
  const rows = [row(1), row(2), row(3, { confirmed: 'different fine raster' }), row(4, { textKey: 'additional invisible word' }),
    row(5, { protection: 'annotations' }), row(6, { protection: 'referenced' }),
    row(7, { scan: true, visual: { ...row(7).visual, key: 'scan a' } }),
    row(8, { scan: true, visual: { ...row(8).visual, key: 'scan b' } }), row(9, { failed: true, visual: null, confirmed: null })];
  assert.deepEqual(duplicateCandidates(rows).map(({ page }) => page), [1, 2, 3, 5, 6]);
  const { groups, unchecked } = repeatedPageGroups(rows);
  assert.deepEqual(unchecked, [9]);
  assert.deepEqual(groups.map(({ kind, pages }) => [kind, pages.map(({ page }) => page)]),
    [['matching', [1, 2, 5, 6]], ['similar', [7, 8]]]);
  assert.deepEqual([...suggestDuplicateRemovals(groups, 'first')], [1, 2]);
  assert.deepEqual([...keepPageCopy(groups[0], 1, new Set([1, 2, 8]))], [2, 8]);
});

test('keeps pages whose native image is too large for the comparison renderer', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 500]);
  const width = 12_000, height = 4200;
  const pixels = new Uint8Array(width * height / 8);
  const image = pdf.context.register(pdf.context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 1, ColorSpace: 'DeviceGray',
  }));
  page.node.newXObject('Scan', image);
  pdf.addPage([400, 500]);
  const { rows } = await inspectRepeatedPages(await pdf.save());
  assert.equal(rows[0].geometry, null);
  assert.ok(rows[1].geometry);
});

test('recognizes the same page bounds regardless of which PDF corner comes first', async () => {
  const pdf = await PDFDocument.create();
  for (const box of [[10, 30, 380, 480], [380, 480, 10, 30], [379, 480, 10, 30], [380, 480, 380, 30]]) {
    const page = pdf.addPage([400, 500]);
    page.node.set(PDFName.of('CropBox'), pdf.context.obj(box));
  }
  const { rows } = await inspectRepeatedPages(await pdf.save());
  assert.ok(rows[0].geometry);
  assert.equal(rows[1].geometry, rows[0].geometry);
  assert.notEqual(rows[2].geometry, rows[0].geometry);
  assert.equal(rows[3].geometry, null);
});
