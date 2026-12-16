import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { cropPdfPages, inspectPageCrops } from '../src/pdf/page-crop-file.js';
import { changeTrimMargin, pageTrimMargins, suggestCropBox } from '../src/pdf/page-crop-plan.js';
import { containsPageBox } from '../src/pdf/page-crop.js';
import { detectPageMargins } from '../src/pdf/page-margin-scan.js';
import { variedMarginPdf } from './pdf-page-crop-fixture.mjs';

const name = PDFName.of;
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

test('rotated crops preserve page and annotation identities, program streams and native paper boxes', async () => {
  const bytes = await variedMarginPdf();
  const before = await load(bytes);
  const inventory = await inspectPageCrops(bytes);
  assert.equal(inventory.status, 'ready');
  const { frame, protectedArea } = inventory.pages[2];
  assert.deepEqual(frame, { x: 0, y: 0, width: 788.75, height: 568.75 });
  assert.ok(containsPageBox(frame, protectedArea));
  const result = await cropPdfPages(bytes, [
    { page: 1, box: { x: 55, y: 130, width: 447, height: 610 } },
    { page: 3, box: { x: 100, y: 50, width: 655, height: 451.25 } },
  ]);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.updated, [1, 3]);
  const after = await load(result.bytes);
  const page = after.getPage(2);
  assert.deepEqual(page.getCropBox(), { x: 61, y: 115, width: 361, height: 524 });
  assert.deepEqual(page.getMediaBox(), before.getPage(2).getMediaBox());
  assert.deepEqual(page.getTrimBox(), before.getPage(2).getTrimBox());
  assert.equal(page.node.lookup(name('UserUnit')).asNumber(), 1.25);
  assert.equal(page.getRotation().angle, 90);
  assert.equal(after.getPage(0).node.has(name('Thumb')), false);
  assert.equal(String(after.getPage(1).node.get(name('Thumb'))), String(before.getPage(1).node.get(name('Thumb'))));
  assert.deepEqual(after.getPageIndices().map((i) => String(after.getPage(i).ref)), before.getPages().map((p) => String(p.ref)));
  assert.equal(after.getForm().getTextField('Dispatch reference').getText(), '000362');
  for (const key of ['Outlines', 'Names']) assert.equal(String(after.catalog.lookup(name(key))), String(before.catalog.lookup(name(key))));
  for (const i of before.getPageIndices()) {
    const old = before.getPage(i), current = after.getPage(i);
    assert.equal(String(current.node.Annots()), String(old.node.Annots()));
    assert.equal(String(current.node.Contents()), String(old.node.Contents()));
    if (i !== 0 && i !== 2) assert.deepEqual(current.getCropBox(), old.getCropBox());
  }
});

test('keeps the visible part of a partially cropped link and a print-only mark', async () => {
  const pdf = await load(await variedMarginPdf());
  const page = pdf.getPage(3);
  page.setRotation(degrees(270));
  page.setCropBox(30, 50, 451, 580);
  const note = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [280, 200, 300, 220], F: 36 }));
  page.node.addAnnot(note);
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const { pages: [, , , row] } = await inspectPageCrops(bytes);
  assert.deepEqual(row.protectedArea, { x: 410, y: 181, width: 170, height: 270 });
  const crossing = await cropPdfPages(bytes, [{ page: 4, box: { x: 100, y: 120, width: 475, height: 331 } }]);
  assert.deepEqual(crossing, { status: 'annotation-crop', page: 4 });
  const allowed = await cropPdfPages(bytes, [{ page: 4, box: { x: 140, y: 115, width: 440, height: 336 } }]);
  assert.equal(allowed.status, 'ready');
  assert.equal((await load(allowed.bytes)).getPage(3).node.Annots().size(), 2);
});

test('leaves ambiguous view-dependent geometry and restricted files available as originals', async () => {
  const pdf = await load(await variedMarginPdf());
  const page = pdf.getPage(3);
  const note = page.node.Annots().lookup(0);
  note.set(name('F'), pdf.context.obj(8));
  const bytes = await pdf.save();
  const rows = (await inspectPageCrops(bytes)).pages;
  assert.deepEqual(rows[3], { page: 4, issue: 'annotations' });
  assert.equal((await cropPdfPages(bytes, [{ page: 1, box: rows[0].frame }])).status, 'same');
  await assert.rejects(cropPdfPages(bytes, [{ page: 4, box: rows[0].frame }]), /annotations/u);
  await assert.rejects(cropPdfPages(bytes, [{ page: 1, box: { x: 5, y: 10, width: -12, height: 60 } }]), /invalid crop/u);
  const protectedPdf = await readFile(new URL('./pdf-password-fixture.pdf', import.meta.url));
  const signed = await readFile(new URL('./fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  assert.deepEqual(await inspectPageCrops(protectedPdf), { status: 'encrypted' });
  assert.deepEqual(await inspectPageCrops(signed), { status: 'signed' });
});

test('finds pale ink and chromatic marks on softly shaded paper while omitting isolated dust', () => {
  const width = 130, height = 100;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixel = (x, y, r, g, b) => rgba.set([r, g, b, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const paper = 246 - Math.floor(x / 42) - Math.floor(y / 27);
    pixel(x, y, paper, paper, paper);
  }
  pixel(2, 14, 1, 1, 1);
  assert.equal(detectPageMargins(rgba, width, height).status, 'blank');
  for (let y = 28; y <= 31; y++) for (let x = 61; x <= 77; x++) pixel(x, y, 220, 220, 220);
  for (let y = 70; y <= 72; y++) for (let x = 105; x <= 114; x++) pixel(x, y, 250, 238, 215);
  assert.deepEqual(detectPageMargins(rgba, width, height), { status: 'suggested', box: { x: 61, y: 28, width: 54, height: 45 } });
  assert.equal(detectPageMargins(rgba.fill(200), width, height).status, 'blank');
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixel(x, y, 112, 100, 90);
  assert.equal(detectPageMargins(rgba, width, height).status, 'uncertain');
});

test('suggested padding includes protected geometry and manual edits keep an exact minimum side', () => {
  const frame = { x: 0, y: 0, width: 420, height: 300 };
  const protectedArea = { x: 5, y: 80, width: 55, height: 30 };
  const result = { box: { x: 94, y: 63, width: 245, height: 193 } };
  const suggested = suggestCropBox({ frame, protectedArea }, result, 10);
  assert.deepEqual(suggested, { x: 0, y: 53, width: 349, height: 213 });
  assert.equal(suggestCropBox({ frame, protectedArea }, { status: 'blank' }, 10), frame);
  const manual = changeTrimMargin(frame, suggested, 'right', 600);
  assert.equal(manual.width, 12);
  assert.deepEqual(pageTrimMargins(frame, manual), { left: 0, top: 53, right: 408, bottom: 34 });
  assert.equal(containsPageBox(manual, protectedArea), false);
});
