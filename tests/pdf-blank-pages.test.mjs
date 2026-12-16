import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { inspectBlankPages } from '../src/pdf/blank-pages-file.js';
import { classifyBlankScan } from '../src/pdf/page-margin-scan.js';
import { duplexBlankPdf } from './pdf-blank-pages-fixture.mjs';

const name = PDFName.of;

test('blank page inventory preserves tiny text, a print-only mark, tags and indirect page targets', async () => {
  const evidence = await inspectBlankPages(await duplexBlankPdf());
  assert.equal(evidence.status, 'ready');
  assert.deepEqual(evidence.rows.map(({ kind }) => kind), [
    'annotations', 'blank', 'text', 'annotations', 'annotations', 'scan', 'scan', 'referenced',
    'scan', 'structure', 'blank', 'artwork', 'referenced', 'annotations',
  ]);
});

test('native legacy destinations pin preceding pages while remote page numbers retain their own scope', async () => {
  const pdf = await PDFDocument.load(await duplexBlankPdf());
  const first = pdf.getPage(0);
  const remote = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 110, 30],
    A: { S: 'GoToR', F: PDFString.of('separate.pdf'), D: [10, name('Fit')] } }));
  first.node.addAnnot(remote);
  const evidence = (bytes) => inspectBlankPages(bytes).then(({ rows }) => rows.map(({ kind }) => kind));
  assert.equal((await evidence(await pdf.save()))[10], 'blank');
  pdf.catalog.set(name('OpenAction'), pdf.context.obj({ S: 'GoTo', D: [10, name('Fit')] }));
  const kinds = await evidence(await pdf.save());
  assert.equal(kinds[1], 'numbered-target');
  assert.equal(kinds[10], 'numbered-target');
  assert.equal(kinds[12], 'referenced');
});

test('keeps pages with real transitions, actions and unclosed text objects', async () => {
  const pdf = await PDFDocument.create(), { context } = pdf;
  const [transition, action, incomplete] = Array.from({ length: 3 }, () => pdf.addPage());
  transition.node.set(name('Trans'), context.obj({ S: 'Dissolve', D: 2 }));
  action.node.set(name('AA'), context.obj({ O: { S: 'URI', URI: PDFString.of('https://example.invalid') } }));
  incomplete.node.addContentStream(context.register(context.flateStream('BT /F1 12 Tf')));
  const { rows } = await inspectBlankPages(await pdf.save());
  assert.deepEqual(rows.map(({ kind }) => kind), ['page-data', 'page-data', 'unreadable']);
});

test('certified, encrypted and XFA originals use the shared source guard', async () => {
  const signed = await readFile(new URL('./fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  const encrypted = await readFile(new URL('./pdf-password-fixture.pdf', import.meta.url));
  assert.deepEqual(await inspectBlankPages(signed), { status: 'signed' });
  assert.deepEqual(await inspectBlankPages(encrypted), { status: 'encrypted' });
  const xml = await PDFDocument.load(await duplexBlankPdf());
  xml.catalog.lookup(name('AcroForm')).set(name('XFA'), xml.context.obj([]));
  assert.deepEqual(await inspectBlankPages(await xml.save()), { status: 'xfa' });
});

test('a scan with edge damage needs review and faint interior ink keeps its page', () => {
  const width = 120, height = 160;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const write = (x, y, shade, r = shade, b = shade) => rgba.set([r, shade, b, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) write(x, y, 246 - Math.floor(x / 45) - Math.floor(y / 51));
  assert.equal(classifyBlankScan(rgba, width, height), 'clear-scan');
  for (let y = 0; y < height; y++) write(1, y, 100);
  for (let y = 30; y < 33; y++) for (let x = 2; x < 6; x++) write(x, y, 120);
  assert.equal(classifyBlankScan(rgba, width, height), 'scan-review');
  write(63, 134, 232);
  assert.equal(classifyBlankScan(rgba, width, height), 'scan-ink');
  write(63, 134, 242, 253, 237);
  assert.equal(classifyBlankScan(rgba, width, height), 'scan-ink');
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) write(x, y, 210);
  assert.equal(classifyBlankScan(rgba, width, height), 'scan-review');
});
