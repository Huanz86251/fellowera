import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookletPageLimit, bookletPlan } from '../src/pdf/booklet-plan.js';
import { buildBookletPdf } from '../src/pdf/booklet.js';
import { pageSelection } from '../src/pdf/delivery.js';
import { writeLinkRevision } from '../src/pdf/edit/link-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { bookletSourcePdf } from './pdf-booklet-fixture.mjs';

const name = PDFName.of;
const slots = (plan) => plan.sides.map((side) => side.slots.map(({ page }) => page));
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const save = (pdf) => pdf.save({ updateFieldAppearances: false });
const standardFontDataUrl = fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));

test('plans the physical sides in print order, preserving explicit selection and blank positions', () => {
  const indices = [1, 2, 3, 4, 5, 6];
  const left = bookletPlan(indices, { paper: 'letter' });
  assert.deepEqual([left.width, left.height, left.sheetCount, left.blankPages], [792, 612, 2, 2]);
  assert.deepEqual(left.sides.map(({ sheet, side }) => [sheet, side]), [[1, 'front'], [1, 'back'], [2, 'front'], [2, 'back']]);
  assert.deepEqual(slots(left), [[null, 1], [2, null], [6, 3], [4, 5]]);
  assert.deepEqual(left.sides[0].slots, [
    { page: null, x: 18, y: 18, width: 378, height: 576 },
    { page: 1, x: 396, y: 18, width: 378, height: 576 },
  ]);
  assert.deepEqual(slots(bookletPlan(indices, { binding: 'right' })), [[1, null], [null, 2], [3, 6], [5, 4]]);
  assert.deepEqual(slots(bookletPlan([1])), [[null, 1], [null, null]]);
  const reverse = pageSelection('٦،٢-٤', 6, bookletPageLimit);
  assert.deepEqual(slots(bookletPlan(reverse, { binding: 'right' })), [[6, 4], [3, 2]]);
  assert.deepEqual(indices, [1, 2, 3, 4, 5, 6]);
});

test('rejects ambiguous plans and caps the selected source pages', () => {
  for (const selection of [[], [1, 1], [0], [1.5], Array(1), Array.from({ length: bookletPageLimit + 1 }, (_, index) => index + 1)]) {
    assert.throws(() => bookletPlan(selection), /valid PDF pages/);
  }
  assert.throws(() => bookletPlan([1], { paper: 'a3' }), /paper size/);
  assert.throws(() => bookletPlan([1], { binding: 'auto' }), /binding/);
  assert.equal(bookletPlan(Array.from({ length: bookletPageLimit }, (_, index) => index + 1)).sheetCount, 64);
});

function sheetForms(page) {
  const objects = page.node.Resources()?.lookupMaybe(name('XObject'), PDFDict);
  return objects ? objects.values().map((entry) => page.node.context.lookup(entry, PDFRawStream)) : [];
}

async function textBySide(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), standardFontDataUrl });
  try {
    const document = await task.promise;
    const sides = [];
    for (let page = 1; page <= document.numPages; page++) {
      const result = await (await document.getPage(page)).getTextContent();
      sides.push(result.items.filter((item) => item.str?.trim()).map(({ str, transform }) => ({ str, x: transform[4] })));
    }
    return sides;
  } finally { await task.destroy(); }
}

test('writes vector booklet sides and printable appearances with intact source bytes', async () => {
  const source = await bookletSourcePdf();
  const before = Buffer.from(source);
  const indices = [1, 2, 3, 4, 5, 6];
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  for (const [binding, paper] of [['left', 'a4'], ['right', 'letter']]) {
    const stages = [];
    const plan = bookletPlan(indices, { paper, binding });
    const result = await buildBookletPdf(source, { indices, paper, binding }, (stage) => stages.push(stage));
    assert.equal(result.status, 'ready');
    assert.deepEqual([result.sheetCount, result.sideCount, result.blankPages], [2, 4, 2]);
    assert.deepEqual(stages, [{ phase: 'read' }, ...[1, 2, 3, 4].map((done) => ({ phase: 'layout', done, total: 4 })),
      { phase: 'write' }]);
    qpdf.FS.writeFile('/booklet.pdf', result.bytes);
    try {
      const check = qpdf.withDiagnostics(['/booklet.pdf', '--suppress-recovery', '--check']);
      assert.equal(check.status, 0, check.stderr);
    } finally { qpdf.FS.unlink('/booklet.pdf'); }

    const output = await load(result.bytes);
    assert.equal(output.catalog.has(name('AcroForm')), false);
    assert.deepEqual(output.getPages().map((page) => page.getSize()), Array.from({ length: 4 }, () => ({ width: plan.width, height: plan.height })));
    assert(output.getPages().every((page) => !page.node.Annots()?.size()));
    const forms = output.getPages().map(sheetForms);
    assert.deepEqual(forms.map((side) => side.length), [1, 1, 2, 2]);
    assert(forms.flat().every(({ dict }) => dict.lookup(name('Subtype')) === name('Form')));
    const rotated = forms[2][binding === 'left' ? 1 : 0];
    assert.equal(String(rotated.dict.lookup(name('BBox'))), '[ 21 35 476 666 ]');
    assert.equal(String(rotated.dict.lookup(name('Matrix'))), '[ 1 0 0 1 0 0 ]');
    assert.equal(rotated.dict.lookup(name('Group'), PDFDict).lookup(name('S')), name('Transparency'));
    const sheet = output.getPage(2);
    const content = sheet.node.Contents().asArray().flatMap((ref) => {
      const stream = output.context.lookup(ref);
      return stream instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii')] : [];
    }).join('\n');
    assert.match(content, / re\nW\nn\n/u);

    const texts = await textBySide(result.bytes);
    for (const [sideIndex, side] of plan.sides.entries()) {
      for (const [column, slot] of side.slots.entries()) {
        if (slot.page === null) continue;
        const label = texts[sideIndex].find(({ str }) => str === 'Booklet page ' + slot.page);
        assert(label, 'Missing source page ' + slot.page);
        assert.equal(label.x >= plan.width / 2, column === 1, 'The panel stays in its physical column.');
      }
    }
    assert.equal(texts.flat().filter(({ str }) => str === '000362').length, 2);
    assert(texts[0].some(({ str }) => str === 'Printed mark 645'));
    assert(!texts.flat().some(({ str }) => str === 'Screen mark 538'));
  }
  const single = await buildBookletPdf(source, { indices: [1] });
  assert.deepEqual([single.status, single.sheetCount, single.sideCount, single.blankPages], ['ready', 1, 2, 3]);
  const pdf = await load(single.bytes);
  assert.deepEqual(pdf.getPages().map((page) => sheetForms(page).length), [1, 0]);
  assert.deepEqual((await textBySide(single.bytes))[1], []);
  assert.deepEqual(Buffer.from(source), before);
});

test('refuses a selected unpaintable printable appearance without changing other pages or the input', async () => {
  const source = await load(await bookletSourcePdf());
  const printable = source.getPage(0).node.Annots().asArray().map((ref) => source.context.lookup(ref, PDFDict))
    .find((dict) => dict.lookup(name('Subtype')) === name('Square') && dict.lookup(name('F')).asNumber() === (4 | 32));
  printable.delete(name('AP'));
  const bytes = await save(source);
  const before = Buffer.from(bytes);
  await assert.rejects(buildBookletPdf(bytes, { indices: [7] }), /selected booklet pages changed/);
  assert.deepEqual(await buildBookletPdf(bytes, { indices: [1] }), { status: 'print-appearance', page: 1 });
  assert.equal((await buildBookletPdf(bytes, { indices: [2] })).status, 'ready');
  assert.deepEqual(Buffer.from(bytes), before);

  const missing = await load(await bookletSourcePdf());
  missing.getForm().getTextField('Dispatch reference').acroField.getWidgets()[1].dict.delete(name('AP'));
  assert.deepEqual(await buildBookletPdf(await save(missing), { indices: [3] }), { status: 'print-appearance', page: 3 });
});

test('prepares a booklet from an explicitly borderless link revision and keeps the visible-link guard', async () => {
  const source = await PDFDocument.create();
  source.addPage([360, 420]).drawText('Harbor checklist');
  const selected = source.addPage([360, 420]);
  const href = 'https://example.invalid/berth-check';
  selected.drawText(href, { x: 54, y: 235, size: 12 });
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  const original = await source.save({ updateFieldAppearances: false, useObjectStreams: false });
  const { bytes } = await writeLinkRevision(qpdf, original, { page: selected.ref.objectNumber,
    links: [{ href, text: href, rect: [54, 230, 256, 254] }] });
  const options = { indices: [1, 2], paper: 'letter' };
  const control = await buildBookletPdf(original, options);
  const linked = await buildBookletPdf(bytes, options);
  assert.equal(linked.status, 'ready');
  assert.deepEqual(await textBySide(linked.bytes), await textBySide(control.bytes));

  const pdf = await load(bytes);
  const link = pdf.getPage(1).node.Annots().lookup(0, PDFDict);
  const dict = (value) => pdf.context.obj(value);
  const border = name('Border');
  const style = name('BS');
  link.set(border, dict([0, 0, 2]));
  link.set(style, dict({ W: 0, S: 'S' }));
  const modern = await buildBookletPdf(await save(pdf), options);
  assert.equal(modern.status, 'ready');
  assert.deepEqual(await textBySide(modern.bytes), await textBySide(control.bytes));

  const refused = { status: 'print-appearance', page: 2 };
  link.set(border, dict([0, 0, 0]));
  link.set(style, dict({ W: 2, S: 'S' }));
  assert.deepEqual(await buildBookletPdf(await save(pdf), options), refused);
  link.delete(style);
  // A fourth entry specifies the legacy dash pattern. It does not make a zero-width border visible.
  for (const pattern of [dict([3, 2]), pdf.context.register(dict([0, 2])), dict([])]) {
    link.set(border, dict([0, 0, 0, pattern]));
    const dashed = await buildBookletPdf(await save(pdf), options);
    assert.equal(dashed.status, 'ready');
    assert.deepEqual(await textBySide(dashed.bytes), await textBySide(control.bytes));
  }
  for (const malformedOrVisible of [[0, 0, 1, [3, 2]], [0, 0, 0, [-1, 2]], [0, 0, 0, [0, 0]],
    [0, 0, 0, 3], [0, 0, 0, ['invalid']], [0, 0, 0, [2, 1], 3]]) {
    link.set(border, dict(malformedOrVisible));
    assert.deepEqual(await buildBookletPdf(await save(pdf), options), refused);
  }
  link.delete(border);
  assert.deepEqual(await buildBookletPdf(await save(pdf), options), refused);
  link.set(border, dict([0, 0, 0]));
  link.set(name('AP'), dict({ N: pdf.context.register(pdf.context.flateStream(Buffer.from('0 0 20 10 re f'), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 10], Resources: {},
  })) }));
  assert.deepEqual(await buildBookletPdf(await save(pdf), options), refused);
});
