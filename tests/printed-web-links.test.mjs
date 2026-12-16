import assert from 'node:assert/strict';
import test from 'node:test';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { detectPrintedWebLinks } from '../src/pdf/printed-web-links.js';
import { printedLinkAddresses as address, printedLinkFixtureGeometry as geometry,
  printedWebLinksFixture } from './pdf-printed-web-links-fixture.mjs';

let runtime;
const name = PDFName.of;
test.before(async () => {
  runtime = await initialize({ thisProgram: 'strata-printed-web-links-check' });
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
});
test.after(() => { runtime?._EPDF_ShutdownThread(); runtime?._FPDF_DestroyLibrary(); });

const scan = (file, page = 1) => detectPrintedWebLinks({ file, page, allowCopy: true }, () => runtime);
const noRuntime = () => assert.fail('The native reader should not start for this input.');
const load = (pdf) => pdf.save({ updateFieldAppearances: false }).then((bytes) => new Blob([bytes]));

function assertPrintedBox(candidate, baseline) {
  const { left, bottom, right, top } = candidate.pdfRect;
  assert.ok(left >= baseline.x && left < baseline.x + 3, 'The left edge begins on the printed address.');
  assert.ok(top > baseline.y && top < baseline.y + geometry.size);
  assert.ok(bottom <= baseline.y && bottom > baseline.y - geometry.size / 2);
  assert.ok(right > left + geometry.size);
}

test('finds only explicit unlinked addresses supported by the actual page drawing', async () => {
  const source = await printedWebLinksFixture();
  const file = new Blob([source]);
  const result = await scan(file);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.candidates.map(({ text, href }) => [text, href]),
    [address.first, address.second, address.unselected].map((value) => [value, value]));
  assert.equal(new Set(result.candidates.map(({ id }) => id)).size, 3);
  result.candidates.forEach((candidate, index) => assertPrintedBox(candidate,
    geometry[['first', 'second', 'unselected'][index]]));
  assert.deepEqual(await scan(file), result);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), source);
});

test('uses native absolute coordinates on a rotated crop without listing the cut-off address', async () => {
  const result = await scan(new Blob([await printedWebLinksFixture()]), 2);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.candidates.map(({ href }) => href), [address.rotated]);
  assertPrintedBox(result.candidates[0], geometry.rotated);
});

test('retains independent close lines and repeated printed addresses without accepting a wrapped fragment', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([560, 760]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const line = (value, y, x = 74) => page.drawText(value, { x, y, size: 16, font });
  line('https://example.invalid/close-first', 701);
  line('https://example.invalid/close-second', 683);
  line('https://example.invalid/close-second', 665);
  line(address.wrapped, 600);
  line('nested-index.html?mode=4', 582, 129);
  line('https://example.invalid/end', 522);
  const result = await scan(await load(pdf));
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.candidates.map(({ text }) => text), [
    'https://example.invalid/close-first', 'https://example.invalid/close-second',
    'https://example.invalid/close-second', 'https://example.invalid/end',
  ]);
  assert.equal(new Set(result.candidates.map(({ id }) => id)).size, 4);
});

test('declines ambiguous punctuation, malformed escapes and normalized numeric hosts', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([560, 760]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  [
    'https://example.invalid/path?', 'https://example.invalid/note.', '(https://example.invalid/path)',
    'https://example.invalid/bad%2q', 'https:///example.invalid/', 'http://127.1/local',
    'See HTTPS://example.invalid/pump%20room?slot=2#west for details',
  ].forEach((value, index) => page.drawText(value, { x: 74, y: 710 - index * 48, size: 16, font }));
  const result = await scan(await load(pdf));
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.candidates.map(({ text, href }) => [text, href]), [
    ['HTTPS://example.invalid/pump%20room?slot=2#west', 'https://example.invalid/pump%20room?slot=2#west'],
  ]);
});

test('skips intersecting existing links using native quadrilaterals or rectangle, with no target change', async () => {
  const pdf = await PDFDocument.load(await printedWebLinksFixture(), { updateMetadata: false });
  const page = pdf.getPage(0);
  const quadLink = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref,
    Rect: [6, 7, 8, 9], QuadPoints: [74, 718, 420, 718, 74, 698, 420, 698],
    Dest: [pdf.getPage(1).ref, 'Fit'] }));
  page.node.addAnnot(quadLink);
  const result = await scan(await load(pdf));
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.candidates.map(({ text }) => text), [address.second, address.unselected]);
});

test('refuses uncertain annotation geometry without reading native text', async () => {
  const pdf = await PDFDocument.load(await printedWebLinksFixture(), { updateMetadata: false });
  const existing = pdf.getPage(0).node.Annots().lookup(0);
  existing.set(name('QuadPoints'), pdf.context.obj([74, 718, 420, 718, 74, 698, 420]));
  assert.deepEqual(await detectPrintedWebLinks({ file: await load(pdf), page: 1, allowCopy: true }, noRuntime),
    { status: 'unsupported', reason: 'layout', candidates: [] });
});

test('refuses disallowed, oversized, misdirected, signed, and dynamic form scans before native loading', async () => {
  const bytes = await printedWebLinksFixture();
  const file = new Blob([bytes]);
  const run = (options) => detectPrintedWebLinks({ file, page: 1, allowCopy: true, ...options }, noRuntime);
  const protectedInput = { get size() { assert.fail('Copy permission must be checked first.'); } };
  assert.equal((await run({ file: protectedInput, allowCopy: false })).reason, 'permission');
  assert.equal((await run({ file: { size: 32 * 1024 * 1024 + 1, arrayBuffer: noRuntime } })).reason, 'size');
  assert.equal((await run({ page: 0 })).reason, 'selection');
  assert.equal((await run({ page: 3 })).reason, 'selection');

  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const form = pdf.catalog.lookup(name('AcroForm'));
  form.set(name('XFA'), pdf.context.register(pdf.context.flateStream('Dynamic form placeholder')));
  assert.equal((await run({ file: await load(pdf) })).reason, 'layout');
  form.delete(name('XFA'));
  const signature = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 100, 150, 50] }));
  pdf.catalog.set(name('Perms'), pdf.context.obj({ DocMDP: signature }));
  assert.equal((await run({ file: await load(pdf) })).reason, 'signed');
});
