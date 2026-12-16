import assert from 'node:assert/strict';
import test from 'node:test';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { beginMarkedContent, endMarkedContent, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { rewriteExistingTable } from '../src/pdf/edit/existing-table-file.js';
import { inNativeDocument, nativeGlyphs } from '../src/pdf/edit/native-text-edit.js';

const engine = initialize({ thisProgram: 'strata-pdf-test' }).then((runtime) => {
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
  return runtime;
});

async function source({ marked = false, widget = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 250]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Control 0015', { x: 12, y: 227, font, size: 12 });
  if (marked) page.pushOperators(beginMarkedContent(PDFName.of('Span')));
  page.drawText('0015', { x: 18, y: 190, font, size: 12 });
  if (marked) page.pushOperators(endMarkedContent());
  if (widget) {
    const field = pdf.getForm().createTextField('Stock code');
    field.addToPage(page, { x: 84, y: 183, width: 77, height: 20, font });
  }
  return pdf.save();
}

const address = { label: 'A2', box: { x: 10 / 300, y: 45 / 250, width: 70 / 300, height: 26 / 250 }, before: '0015', value: '0027' };

test('checks the exact cell and preserves the repeated value in another part of the PDF', async () => {
  const runtime = await engine, input = await source();
  await assert.rejects(rewriteExistingTable(runtime, input, { pageIndex: 0, changes: [{ ...address, before: '0016' }] }), /Cell A2/);
  await assert.rejects(rewriteExistingTable(runtime, input, { pageIndex: 0, changes: [address, address] }), /overlap/);
  const { status, bytes } = await rewriteExistingTable(runtime, input, { pageIndex: 0, changes: [address] });
  assert.equal(status, 'ready');
  const glyphs = inNativeDocument(runtime, bytes, 0, (_, page) => nativeGlyphs(runtime, page).position);
  const text = (row) => glyphs.filter(({ y }) => Math.abs(y - row) < 1).map(({ code }) => String.fromCodePoint(code)).join('');
  assert.equal(text(227), 'Control0015');
  assert.equal(text(190), '0027');
});

test('retains tagged characters and native widgets in unsupported source cells', async () => {
  const runtime = await engine;
  const marked = await source({ marked: true });
  await assert.rejects(rewriteExistingTable(runtime, marked, { pageIndex: 0, changes: [address] }), /independently editable page text/);
  const fillable = await source({ widget: true });
  const blank = { label: 'B2', box: { ...address.box, x: 80 / 300, width: 89 / 300 }, before: '', value: '0027' };
  await assert.rejects(rewriteExistingTable(runtime, fillable, { pageIndex: 0, changes: [blank] }), /contains a form field/);
});
