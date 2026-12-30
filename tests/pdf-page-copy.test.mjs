import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { calculateFormValues, formCalculationRule, formCalculations } from '../src/pdf/edit/form-calculations.js';
import { formResetAction, formResetReview, formResetScope } from '../src/pdf/edit/form-reset.js';
import { formValueDraft } from '../src/pdf/edit/form-values.js';
import { hasMultiplePageParents } from '../src/pdf/edit/page-reorder-inheritance.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { defaultLayerVisibility } from '../src/pdf/layer-state.js';
import { readNativePageDestination } from '../src/pdf/page-extract-links.js';
import { readNativePageBookmarks } from '../src/pdf/page-extract-outline.js';
import { openProtectedLayerCopy, repairProtectedLayerCopy } from '../src/pdf/protected-copy-layers.js';
import { protectionArgs } from '../src/pdf/protection.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits, qpdfObjectKey } from '../src/pdf/qpdf-json.js';
import { annotationEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { preparePdfAssembly, prepareSameDocumentPageCopies, scanPageInsertionRelations, transferPageTags } from '../src/pdf/tagged-pages.js';
import { resetCopyDefault, resetCopyField, resetCopyNamedButton, resetCopyPdf, resetCopyReferenceButton, resetCopyValue,
  resetImportHostPdf } from './pdf-page-copy-fixture.mjs';
import { inheritedPageTreePdf } from './pdf-page-reorder-fixture.mjs';
import { calculatedFormPdf } from './pdf-fixture.mjs';
import { layeredExtractionPdf } from './pdf-page-extract-layer-fixture.mjs';

const name = PDFName.of;
const read = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const write = (pdf) => pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const buttonWidget = (pdf, label = resetCopyNamedButton) => pdf.getForm().getButton(label).acroField.getWidgets()[0].dict;

async function inspectCopy(engine, source, numbers, verify) {
  const original = await engine.open({ kind: 'bytes', bytes: source });
  let working;
  try {
    const prior = await original.download({ mode: 'rewrite' });
    working = await engine.open({ kind: 'bytes', bytes: prior });
    const { pages } = await working.pages.list();
    const change = await working.pages.copy(numbers.map((number) => pages[number - 1].ref), { before: pages[1].ref });
    const native = await working.download({ mode: 'rewrite' });
    const mapping = numbers.map((from, index) => ({ from, to: index + 1 }));
    await verify(native, new Blob([prior], { type: 'application/pdf' }), mapping);
    await working.apply({ undoOf: change.meta.opId });
    assert.deepEqual((await working.pages.list()).pages.map(({ ref }) => ref), pages.map(({ ref }) => ref));
  } finally {
    await working?.close();
    await original.close();
  }
}

function resetRows(snapshot, nameOfButton) {
  const fieldInfo = snapshot.fields.find(({ name }) => name === nameOfButton);
  const widget = snapshot.widgets.find(({ ref }) => ref.objectNumber === fieldInfo.widgets[0].ref.objectNumber);
  const action = formResetAction({ ...widget, fieldInfo });
  const scope = formResetScope(action, snapshot.fields);
  assert.equal(scope.invalid, false);
  return formResetReview(snapshot.fields, new Map(), scope.keys);
}

function destination(pdf, page, label) {
  const { dict } = annotationEntries(pdf.getPage(page - 1)).find(({ dict }) => tagValue(dict, 'Contents')?.decodeText?.() === label);
  return readNativePageDestination(pdf, tagValue(dict, 'Dest') ?? tagValue(tagValue(dict, 'A'), 'D'));
}

const formField = (snapshot, name) => snapshot.fields.find((field) => field.name === name);
const computed = (snapshot, name) => formCalculationRule(formField(snapshot, name));
const formula = (snapshot, name) => formField(snapshot, name).actions.calculate;
const receipt = (label, bytes) => process.env.PDF_CALC_COPY_RECEIPT &&
  writeFile(join(process.env.PDF_CALC_COPY_RECEIPT, label + '.pdf'), bytes);

async function filledCopy(doc, name, value) {
  const snapshot = await doc.forms.list();
  const draft = formValueDraft(formField(snapshot, name), value);
  const evaluation = calculateFormValues(formCalculations(snapshot), [draft]);
  const writes = [draft, ...evaluation.entries];
  await doc.apply({ ops: [
    ...writes.map(({ ref, value }) => ({ type: 'forms.setValue', field: ref, value })),
    ...writes.filter(({ numberAppearance }) => numberAppearance).map(({ ref, numberAppearance }) =>
      ({ type: 'forms.setAppearanceText', field: ref, text: numberAppearance.fallbackText })),
  ] });
  return { review: evaluation.review.map(({ field, display }) => [field.name, display]), bytes: await doc.download({ mode: 'rewrite' }) };
}

test('copies upright and same-size offset sheets across rotated and cropped page tree branches', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const geometry = (page) => [page.getRotation().angle, page.getMediaBox(), page.getCropBox()];
  try {
    const flat = await PDFDocument.create();
    flat.addPage();
    flat.addPage();
    assert.equal(await hasMultiplePageParents(await flat.save()), false);
    for (const rotatedParent of [false, true]) {
      const source = await read(await inheritedPageTreePdf({ rotatedParent }));
      source.getPage(3).node.Parent().delete(name('CropBox'));
      // Same dimensions as the receiving crop box but a different origin.
      if (!rotatedParent) source.getPage(3).setMediaBox(12, 18, 302, 417);
      const expected = [0, 3, 1, 2, 3].map((i) => geometry(source.getPage(i)));
      const input = await write(source);
      assert.equal(await hasMultiplePageParents(input), true);
      await inspectCopy(engine, input, [4], async (bytes, original, mapping) => {
        const result = await prepareSameDocumentPageCopies(bytes, original, mapping);
        const copy = await read(result.bytes);
        assert.deepEqual(copy.getPages().map(geometry), expected);
      });
    }
  } finally { await engine.destroy(); }
});

test('keeps copied pages in their existing PDF layers without adding new layer controls', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const source = await layeredExtractionPdf({ unsupported: true });
  const pdf = await read(source);
  const original = pdf.getPage(1);
  const layers = tagValue(pdf.catalog, 'OCProperties');
  const groups = tagValue(layers, 'OCGs').asArray();
  const config = tagValue(layers, 'D');
  config.set(name('Order'), pdf.context.obj([]));
  config.set(name('Locked'), pdf.context.obj([groups[0]]));
  const bytes = await write(pdf);
  try {
    await inspectCopy(engine, bytes, [2], async (native, input, mapping) => {
      const result = await prepareSameDocumentPageCopies(native, input, mapping);
      checkRevisionStructure(qpdf, result.bytes);
      const reopened = await read(result.bytes);
      const properties = tagValue(reopened.catalog, 'OCProperties');
      const nativeGroups = tagValue(properties, 'OCGs').asArray();
      const hidden = tagValue(tagValue(properties, 'D'), 'OFF').get(0);
      const visible = defaultLayerVisibility(reopened);
      assert.deepEqual(nativeGroups, groups);
      assert.equal(tagValue(properties, 'Configs').size(), 1);
      assert.deepEqual(tagValue(tagValue(properties, 'D'), 'Locked').asArray(), [nativeGroups[0]]);
      for (const page of reopened.getPages().slice(1)) {
        const bindings = tagValue(page.node.Resources(), 'Properties');
        assert.equal(bindings.get(name('Alternate')), hidden);
        assert.equal(visible(bindings.get(name('Alternate'))), false);
        assert.equal(bindings.get(name('Operating')), nativeGroups[0]);
        assert.equal(visible(bindings.get(name('Operating'))), true);
      }
      const duplicate = reopened.getPage(1);
      assert.equal(duplicate.getRotation().angle, 90);
      assert.deepEqual(duplicate.getCropBox(), original.getCropBox());
    });
  } finally { await engine.destroy(); }
});

test('keeps a copied PDF layer link on the document’s existing group and refuses chained layer actions', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const pdf = await read(await layeredExtractionPdf());
  const [page] = pdf.getPages();
  const config = tagValue(tagValue(pdf.catalog, 'OCProperties'), 'D');
  const target = tagValue(config, 'OFF').get(0);
  const action = pdf.context.obj({ S: name('SetOCGState'), State: [name('Toggle'), target], PreserveRB: false });
  const link = pdf.context.obj({ Type: name('Annot'), Subtype: name('Link'), Rect: [28, 61, 148, 88], Border: [0, 0, 0], A: action });
  page.node.addAnnot(pdf.context.register(link));
  try {
    await inspectCopy(engine, await write(pdf), [1], async (native, input, mapping) => {
      const result = await prepareSameDocumentPageCopies(native, input, mapping);
      checkRevisionStructure(qpdf, result.bytes);
      const reopened = await read(result.bytes);
      const group = tagValue(tagValue(tagValue(reopened.catalog, 'OCProperties'), 'D'), 'OFF').get(0);
      for (const owner of reopened.getPages().slice(0, 2)) {
        const link = annotationEntries(owner)[0].dict;
        const action = tagValue(link, 'A');
        assert.equal(tagValue(action, 'S'), name('SetOCGState'));
        assert.deepEqual(tagValue(action, 'State').asArray(), [name('Toggle'), group]);
        assert.equal(tagValue(action, 'PreserveRB').asBoolean(), false);
      }
    });
    link.set(name('A'), pdf.context.obj({ S: name('Named'), N: name('NextPage'), Next: [action] }));
    await inspectCopy(engine, await write(pdf), [1], async (native, input, mapping) => {
      await assert.rejects(prepareSameDocumentPageCopies(native, input, mapping), { name: 'PageCopyLayerError' });
    });
  } finally { await engine.destroy(); }
});

const protectedCopyUser = 'Layer copy fixture reader';
const protectedCopyOwner = 'Layer copy fixture owner';

async function protectLayerCopy(qpdf, pdf, assemble = true) {
  qpdf.FS.writeFile('/clear-layer-copy.pdf', await write(pdf));
  try {
    assert.deepEqual(qpdf.withDiagnostics([...protectionArgs({ openPassword: protectedCopyUser, ownerPassword: protectedCopyOwner,
      print: 'full', edit: assemble ? 'pages' : 'none', copy: false }), '/clear-layer-copy.pdf', '/protected-layer-copy.pdf']),
    { status: 0, stderr: '' });
    return qpdf.FS.readFile('/protected-layer-copy.pdf');
  } finally {
    qpdf.FS.unlink('/clear-layer-copy.pdf');
    qpdf.FS.unlink('/protected-layer-copy.pdf');
  }
}

for (const kind of ['artwork', 'action']) {
  test(`preserves encrypted PDF ${kind} layer bindings during an authorized page copy`, async () => {
    const qpdf = await openQpdf(wasm);
    const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
    const pdf = await read(await layeredExtractionPdf({ unsupported: true }));
    const first = pdf.getPage(0);
    const originalConfig = tagValue(tagValue(pdf.catalog, 'OCProperties'), 'D');
    const hidden = tagValue(originalConfig, 'OFF').get(0);
    if (kind === 'action') first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [20, 20, 140, 44], Border: [0, 0, 0], A: { S: 'SetOCGState', State: [name('Toggle'), hidden], PreserveRB: false } })));
    const input = await protectLayerCopy(qpdf, pdf);
    const original = input.slice();
    const index = kind === 'artwork' ? 1 : 0;
    try {
      const opened = await engine.open({ kind: 'bytes', bytes: input }, { password: protectedCopyUser });
      assert(opened.security.allows('doc.pages.assemble'));
      assert(!opened.security.allows('doc.forms.modify'));
      const layout = await opened.pages.list();
      const pageOrder = layout.pages.map(({ ref }) => ref.objectNumber);
      const prior = await opened.download({ mode: 'rewrite' });
      const selected = [index];
      const model = openProtectedLayerCopy(qpdf, prior, { password: protectedCopyUser, pageOrder, selected });
      assert(model);
      const temp = await engine.open({ kind: 'bytes', bytes: prior }, { password: protectedCopyUser });
      const copy = await temp.pages.copy([layout.pages[index].ref], { before: layout.pages[index + 1].ref });
      const bytes = await temp.download({ mode: 'rewrite' });
      const repaired = repairProtectedLayerCopy(qpdf, model, { bytes, index: index + 1, copied: copy.insertedPages[0].objectNumber });
      for (const password of [protectedCopyUser, protectedCopyOwner]) {
        qpdf.FS.writeFile('/verified-layer-copy.pdf', repaired.bytes);
        const strict = qpdf.withDiagnostics(['/verified-layer-copy.pdf', '--password=' + password, '--suppress-password-recovery', '--suppress-recovery', '--check']);
        qpdf.FS.unlink('/verified-layer-copy.pdf');
        assert.deepEqual(strict, { status: 0, stderr: '' });
        const audit = qpdfObjectEdits(qpdf, repaired.bytes, { password, strictRead: true });
        const { encrypt } = audit.readPageAudit();
        assert.equal(encrypt.parameters.R, 6);
        assert.equal(encrypt.capabilities.extract, false);
        assert(encrypt[password === protectedCopyUser ? 'userpasswordmatched' : 'ownerpasswordmatched']);
        const reopened = await engine.open({ kind: 'bytes', bytes: repaired.bytes }, { password });
        try {
          const actual = await reopened.pages.list();
          assert.deepEqual(actual.pages.map(({ ref }) => ref.objectNumber), repaired.order);
          assert.deepEqual(actual.pages[index + 1].pdfCropBox, actual.pages[index].pdfCropBox);
          const [, records] = audit.read();
          const value = (key) => records[qpdfObjectKey(key)].value;
          const page = (position) => value(repaired.order[position] + ' 0 R');
          const sameBindings = (number) => kind === 'artwork' ? page(number)['/Resources']['/Properties'] :
            value(page(number)['/Annots'][0])['/A'];
          assert.deepEqual(sameBindings(index + 1), sameBindings(index));
          assert.deepEqual(repaired.order.filter((_, i) => i !== index + 1), pageOrder);
        } finally { await reopened.close(); }
      }
      await temp.close();
      assert.deepEqual(await opened.pages.list(), layout);
      assert.deepEqual(input, original);
    } finally { await engine.destroy(); }
  });
}

test('withholds an unverified protected layer copy without disabling an unrelated selected page', async () => {
  const qpdf = await openQpdf(wasm);
  const pdf = await read(await layeredExtractionPdf());
  const config = tagValue(tagValue(pdf.catalog, 'OCProperties'), 'D');
  const ref = tagValue(config, 'OFF').get(0);
  const page = pdf.getPage(1);
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 20, 140, 44],
    A: { S: 'Named', N: 'NextPage', Next: [{ S: 'SetOCGState', State: [name('Toggle'), ref] }] } })));
  for (const allowed of [true, false]) {
    const bytes = await protectLayerCopy(qpdf, pdf, allowed);
    const options = { password: protectedCopyUser, pageOrder: qpdfObjectEdits(qpdf, bytes, { password: protectedCopyUser, strictRead: true })
      .readPageAudit().pages.map(({ object }) => Number.parseInt(object, 10)) };
    if (allowed) assert.equal(openProtectedLayerCopy(qpdf, bytes, { ...options, selected: [0] }), null);
    assert.throws(() => openProtectedLayerCopy(qpdf, bytes, { ...options, selected: [1] }), { name: allowed ? 'PageCopyLayerError' : 'NotAllowedError' });
  }
});

test('keeps a flat page copy available in a protected document beyond the staged layer page limit', async () => {
  const qpdf = await openQpdf(wasm);
  const pdf = await read(await layeredExtractionPdf());
  while (pdf.getPageCount() < 129) pdf.addPage([420, 560]);
  const bytes = await protectLayerCopy(qpdf, pdf);
  const { pages } = qpdfObjectEdits(qpdf, bytes, { password: protectedCopyUser, strictRead: true }).readPageAudit();
  const pageOrder = pages.map(({ object }) => Number.parseInt(object, 10));
  assert.equal(pageOrder.length, 129);
  assert.equal(openProtectedLayerCopy(qpdf, bytes, { password: protectedCopyUser, pageOrder, selected: [0] }), null);
  assert.throws(() => openProtectedLayerCopy(qpdf, bytes, { password: protectedCopyUser, pageOrder, selected: [1] }), { name: 'PageCopyLayerError' });
});

test('rebinds each verified calculation to its independent copied input and output fields', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const source = await calculatedFormPdf();
  checkRevisionStructure(qpdf, source);
  await receipt('source', source);
  try {
    await inspectCopy(engine, source, [1, 2], async (native, original, mapping) => {
      checkRevisionStructure(qpdf, native);
      await receipt('baseline-copy', native);
      const baseline = await engine.open({ kind: 'bytes', bytes: native });
      const originalDoc = await engine.open({ kind: 'bytes', bytes: new Uint8Array(await original.arrayBuffer()) });
      try {
        const fields = await baseline.forms.list();
        assert.deepEqual(computed(fields, 'Line subtotal_2').sources, ['Unit amount', 'Units']);
        const red = await filledCopy(baseline, 'Units_2', '4');
        assert.deepEqual(red.review, []);
        checkRevisionStructure(qpdf, red.bytes);
        await receipt('baseline-filled', red.bytes);

        const prepared = await prepareSameDocumentPageCopies(native, original, mapping, true);
        checkRevisionStructure(qpdf, prepared.bytes);
        await receipt('candidate-copy', prepared.bytes);
        const ready = await engine.open({ kind: 'bytes', bytes: prepared.bytes });
        try {
          const form = await ready.forms.list();
          assert.deepEqual(form.calculationOrder, fields.calculationOrder);
          assert.deepEqual(computed(form, 'Line subtotal_2').sources, ['Unit amount_2', 'Units_2']);
          assert.deepEqual(computed(form, 'Order total_2').sources, ['Line subtotal_2', 'Delivery charge_2']);
          assert.deepEqual(formula(form, 'Line subtotal'), formula(await originalDoc.forms.list(), 'Line subtotal'));
          const expected = [['Line subtotal_2', '4938'], ['Order total_2', '4940.75']];
          const green = await filledCopy(ready, 'Units_2', '4');
          assert.deepEqual(green.review, expected);
          checkRevisionStructure(qpdf, green.bytes);
          await receipt('candidate-filled', green.bytes);
          const saved = await engine.open({ kind: 'bytes', bytes: green.bytes });
          try {
            const savedFields = await saved.forms.list();
            for (const [name, value] of [...expected, ['Units', '10'], ['Line subtotal', '12345'], ['Order total', '12347.75']]) {
              assert.equal(formField(savedFields, name).value, value);
            }
          } finally { await saved.close(); }
        } finally { await ready.close(); }
        const retained = await engine.open({ kind: 'bytes', bytes: prepared.bytes });
        try {
          const changed = await filledCopy(retained, 'Units', '4');
          assert.deepEqual(changed.review, [['Line subtotal', '4938'], ['Order total', '4940.75']]);
        } finally { await retained.close(); }
      } finally { await baseline.close(); await originalDoc.close(); }
    });
  } finally { await engine.destroy(); }
});

test('keeps an uncopied calculation input and declines custom or chained actions', async () => {
  const pdf = await read(await calculatedFormPdf());
  const form = pdf.getForm();
  const [first, second] = pdf.getPages();
  function textField(name, page, row, value) {
    const field = form.createTextField(name);
    field.setText(value);
    field.addToPage(page, { x: 339, y: row, width: 120, height: 18 });
    return field;
  }
  textField('Units_2', second, 390, '999');
  textField('Outside adjustment', second, 360, '0');
  const chained = textField('Chained amount', first, 213, '10');
  const custom = textField('Custom amount', first, 158, '10');
  const script = (text) => pdf.context.obj({ S: 'JavaScript', JS: PDFHexString.fromText(text) });
  const chainedAction = script('AFSimple_Calculate("SUM", ["Units"]);');
  chainedAction.set(name('Next'), pdf.context.obj({ S: 'Named', N: 'NextPage' }));
  chained.acroField.dict.set(name('AA'), pdf.context.obj({ C: chainedAction }));
  custom.acroField.dict.set(name('AA'), pdf.context.obj({ C: script('event.value = this.getField("Units").value;') }));
  const actions = tagValue(form.getTextField('Order total').acroField.dict, 'AA');
  actions.set(name('C'), script('AFSimple_Calculate("SUM", ["Line subtotal", "Delivery charge", "Outside adjustment"]);'));
  const order = tagValue(form.acroForm.dict, 'CO');
  order.push(chained.ref);
  order.push(custom.ref);

  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    await inspectCopy(engine, await write(pdf), [1], async (native, original, mapping) => {
      const prepared = await prepareSameDocumentPageCopies(native, original, mapping, true);
      const baseline = await engine.open({ kind: 'bytes', bytes: native });
      const candidate = await engine.open({ kind: 'bytes', bytes: prepared.bytes });
      try {
        const before = await baseline.forms.list(), after = await candidate.forms.list();
        assert.equal(formField(after, 'Units_2').value, '999');
        assert.deepEqual(computed(after, 'Line subtotal_2').sources, ['Unit amount_2', 'Units_3']);
        assert.deepEqual(computed(after, 'Order total_2').sources, ['Line subtotal_2', 'Delivery charge_2', 'Outside adjustment']);
        assert.deepEqual(formula(after, 'Chained amount_2'), formula(before, 'Chained amount_2'));
        assert.deepEqual(formula(after, 'Custom amount_2'), formula(before, 'Custom amount_2'));
      } finally { await baseline.close(); await candidate.close(); }
    });
  } finally { await engine.destroy(); }
});

test('copied standalone named reset buttons change only their copied field in plain and tagged PDFs', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const qpdf = await openQpdf(wasm);
  const copied = resetCopyField + '_3';
  try {
    for (const plain of [true, false]) {
      const source = await resetCopyPdf({ plain });
      checkRevisionStructure(qpdf, source);
      await inspectCopy(engine, source, [1, 3], async (native, original, mapping) => {
        const baseline = await read(native);
        assert.equal(tagValue(tagValue(buttonWidget(baseline, resetCopyNamedButton + '_2'), 'A'), 'Fields').lookup(0).decodeText(), resetCopyField);
        const prepared = await prepareSameDocumentPageCopies(native, original, mapping);
        checkRevisionStructure(qpdf, prepared.bytes);
        const reopened = await engine.open({ kind: 'bytes', bytes: prepared.bytes });
        try {
          const document = await read(await reopened.download({ mode: 'rewrite' }));
          const fields = document.getForm();
          const pages = document.getPages();
          assert.deepEqual(fields.getTextField(copied).acroField.getWidgets().map(({ dict }) => dict.get(name('P'))),
            [pages[1].ref, pages[2].ref]);
          if (!plain) {
            assert.deepEqual(destination(document, 2, 'Forward to selected'), { page: 3, type: 'Fit', values: [] });
            assert.deepEqual(destination(document, 2, 'Named tail'), { page: 6, type: 'Fit', values: [] });
            assert.deepEqual(destination(document, 3, 'Back to selected'), { page: 2, type: 'XYZ', values: [30, 370, 1] });
            assert.equal(destination(document, 3, 'Next original').page, 4);
            assert.deepEqual(readNativePageBookmarks(document).map(({ title, pageNumber }) => [title, pageNumber]), [['Original tail', 6]]);
          }
          const snapshot = await reopened.forms.list();
          for (const button of [resetCopyNamedButton, resetCopyReferenceButton]) {
            assert.deepEqual(resetRows(snapshot, button).map(({ field }) => field.name), [resetCopyField]);
            assert.deepEqual(resetRows(snapshot, button + '_2').map(({ field, before, after }) => [field.name, before, after]),
              [[copied, resetCopyValue, resetCopyDefault]]);
          }
          const rows = resetRows(snapshot, resetCopyNamedButton + '_2');
          await reopened.apply({ ops: [{ type: 'forms.reset', fields: rows.map(({ field }) => field.ref) }] });
          const saved = await reopened.download({ mode: 'rewrite' });
          checkRevisionStructure(qpdf, saved);
          const result = (await read(saved)).getForm();
          assert.equal(result.getTextField(copied).getText(), resetCopyDefault);
          assert.equal(result.getTextField(resetCopyField).getText(), resetCopyValue);
          assert.equal(result.getTextField('Case ID_2').getText(), 'KEEP-999');
        } finally { await reopened.close(); }
      });
    }
  } finally { await engine.destroy(); }
});

test('keeps mouse-up activation and exact unselected targets when copying one repeated widget', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const original = await read(await resetCopyPdf({ plain: true }));
    const widget = buttonWidget(original), action = tagValue(widget, 'A');
    action.set(name('Fields'), original.context.obj([PDFHexString.fromText(resetCopyField), PDFHexString.fromText('Case ID_2')]));
    widget.delete(name('A'));
    widget.set(name('AA'), original.context.obj({ U: action }));
    await inspectCopy(engine, await write(original), [1], async (native, source, mapping) => {
      const after = await read((await prepareSameDocumentPageCopies(native, source, mapping)).bytes);
      const copiedWidget = buttonWidget(after, resetCopyNamedButton + '_2');
      assert.equal(tagValue(copiedWidget, 'A'), undefined);
      const event = tagValue(tagValue(copiedWidget, 'AA'), 'U');
      assert.deepEqual(tagValue(event, 'Fields').asArray().map((term) => term.decodeText()), [resetCopyField + '_3', 'Case ID_2']);
      assert.equal(after.getForm().getTextField(resetCopyField + '_3').acroField.getWidgets().length, 1);
      assert.equal(after.getForm().getTextField(resetCopyField).acroField.getWidgets().length, 2);
    });
  } finally { await engine.destroy(); }
});

test('leaves exclusion, all-fields and chained actions on their existing native path', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const mode of ['exclude', 'all', 'chained']) {
      const original = await read(await resetCopyPdf({ plain: true }));
      const action = tagValue(buttonWidget(original), 'A');
      if (mode === 'exclude') action.set(name('Flags'), original.context.obj(1));
      else if (mode === 'all') action.delete(name('Fields'));
      else action.set(name('Next'), original.context.obj({ S: 'Named', N: 'NextPage' }));
      await inspectCopy(engine, await write(original), [1, 3], async (native, source, mapping) => {
        const after = await read((await prepareSameDocumentPageCopies(native, source, mapping)).bytes);
        const before = await read(native);
        const actionText = (pdf) => String(tagValue(buttonWidget(pdf, resetCopyNamedButton + '_2'), 'A'));
        assert.equal(actionText(after), actionText(before));
      });
    }
  } finally { await engine.destroy(); }
});

test('refuses a mixed simple-action scope when a known copied field has unverifiable companions', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const source = await resetCopyPdf({ plain: true });
    for (const companion of ['Team', 'Team.Code', resetCopyReferenceButton, 'field reference']) {
      const pdf = await read(source);
      const code = pdf.getForm().createTextField('Team.Code');
      code.setText('OTHER');
      code.addToPage(pdf.getPage(2), { x: 32, y: 187, width: 170, height: 24 });
      const action = tagValue(buttonWidget(pdf), 'A');
      action.set(name('Fields'), pdf.context.obj([
        PDFHexString.fromText(resetCopyField), companion === 'field reference' ? code.ref : PDFHexString.fromText(companion),
      ]));
      await inspectCopy(engine, await write(pdf), [1, 3], async (native, original, mapping) => {
        await assert.rejects(prepareSameDocumentPageCopies(native, original, mapping), /copied form reset targets could not be verified/);
      });
    }
    const pdf = await read(source);
    const teamCode = pdf.getForm().createTextField('Team.Code');
    teamCode.addToPage(pdf.getPage(1), { x: 32, y: 187, width: 170, height: 24 });
    const outside = [PDFHexString.fromText('Case ID_2'), PDFHexString.fromText('Team')];
    tagValue(buttonWidget(pdf), 'A').set(name('Fields'), pdf.context.obj(outside));
    await inspectCopy(engine, await write(pdf), [1, 3], async (native, original, mapping) => {
      const after = await read((await prepareSameDocumentPageCopies(native, original, mapping)).bytes);
      const action = tagValue(buttonWidget(after, resetCopyNamedButton + '_2'), 'A');
      assert.deepEqual(tagValue(action, 'Fields').asArray().map((term) => term.decodeText()), ['Case ID_2', 'Team']);
    });
  } finally { await engine.destroy(); }
});

test('refuses a copied reset field widget with more than one owning page', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    await inspectCopy(engine, await resetCopyPdf({ plain: true }), [1, 3], async (native, source, mapping) => {
      const pdf = await read(native);
      const field = pdf.getForm().getTextField(resetCopyField + '_3');
      const placement = tagValue(field.acroField.dict, 'Kids').get(0);
      pdf.getPage(0).node.addAnnot(placement);
      await assert.rejects(prepareSameDocumentPageCopies(await write(pdf), source, mapping), /copied form reset targets could not be verified/);
    });
  } finally { await engine.destroy(); }
});

async function nativeFormInsertion(engine, host, donor, numbers) {
  const source = await engine.open({ kind: 'bytes', bytes: donor });
  let chosen, total;
  try {
    const { pages } = await source.pages.list();
    total = pages.length;
    chosen = numbers.length === total && numbers.every((number, index) => number === index + 1) ? donor :
      await source.pages.extract(numbers.map((number) => pages[number - 1].ref));
  } finally { await source.close(); }
  const doc = await engine.open({ kind: 'bytes', bytes: host });
  try {
    const { pages } = await doc.pages.list();
    const result = await doc.pages.insert(chosen, { before: pages[1].ref });
    const mapping = result.insertedPages.map((ref, index) => ({
      from: numbers[index], to: result.layout.pages.find(({ ref: page }) => page.objectNumber === ref.objectNumber).index,
    }));
    const file = new File([donor], 'donor.pdf', { type: 'application/pdf' });
    const relations = await scanPageInsertionRelations([{ file, numbers, total, index: 0 }]);
    return { bytes: await doc.download({ mode: 'rewrite' }), source: { file, mapping }, relations };
  } finally { await doc.close(); }
}

async function prepareFormInsertion(engine, host, donor, numbers) {
  const native = await nativeFormInsertion(engine, host, donor, numbers);
  assert.deepEqual(native.relations, { links: [], formResets: [0] });
  return { ...native, source: { ...native.source, keepResetActions: true } };
}

const pdf24CalculatedOrder = () => readFile(new URL('fixtures/pdf24-calculated-order.pdf', import.meta.url));

test('keeps inserted Adobe and PDF24 calculations on their own verified fields after reopening', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const qpdf = await openQpdf(wasm);
    const host = await calculatedFormPdf(), donor = await pdf24CalculatedOrder();
    const native = await nativeFormInsertion(engine, host, donor, [2, 1]);
    assert.deepEqual(native.relations, { links: [], formResets: [], calculations: [0] });
    const hostForm = await read(host);
    const nativeForm = await read(native.bytes);
    const output = await transferPageTags(native.bytes, [{ ...native.source, keepCalculations: true }]);
    checkRevisionStructure(qpdf, output.bytes);
    await receipt('pdf24-receiver', host);
    await receipt('pdf24-donor', donor);
    await receipt('pdf24-native-insertion', native.bytes);
    await receipt('pdf24-verified-insertion', output.bytes);
    const savedForm = await read(output.bytes);
    const order = (pdf) => pdf.getForm().acroForm.dict.lookup(name('CO')).asArray().map(String);
    assert.deepEqual(order(savedForm), order(nativeForm));
    const action = (pdf, label) => tagValue(tagValue(tagValue(pdf.getForm().getTextField(label).acroField.dict, 'AA'), 'C'), 'JS').decodeText();
    assert.equal(action(savedForm, 'Order total'), action(hostForm, 'Order total'));
    const copiedScript = action(savedForm, 'Order total_2');
    assert.match(copiedScript, /decimal comma.*new Array\("Delivery charge_2", "Line subtotal_2"\)/u);
    const reopened = await engine.open({ kind: 'bytes', bytes: output.bytes });
    try {
      assert.deepEqual(computed(await reopened.forms.list(), 'Line subtotal_2').sources, ['Unit amount_2', 'Units_2']);
      const donorChange = await filledCopy(reopened, 'Units_2', '4');
      assert.deepEqual(donorChange.review, [['Line subtotal_2', '4938'], ['Order total_2', '4940.75']]);
      checkRevisionStructure(qpdf, donorChange.bytes);
      await receipt('pdf24-donor-filled', donorChange.bytes);
      const donorSaved = (await read(donorChange.bytes)).getForm();
      assert.equal(donorSaved.getTextField('Order total_2').getText(), '4940.75');
      assert.equal(donorSaved.getTextField('Order total').getText(), '12347.75');
      const hostChange = await filledCopy(reopened, 'Units', '11');
      assert.deepEqual(hostChange.review, [['Line subtotal', '13579.5'], ['Order total', '13582.25']]);
      checkRevisionStructure(qpdf, hostChange.bytes);
      await receipt('pdf24-receiver-filled', hostChange.bytes);
      const hostSaved = (await read(hostChange.bytes)).getForm();
      assert.equal(hostSaved.getTextField('Order total').getText(), '13582.25');
      assert.equal(hostSaved.getTextField('Order total_2').getText(), '4940.75');
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('refuses to attach a selected calculation to matching input names in a different PDF', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const donor = await pdf24CalculatedOrder();
    const native = await nativeFormInsertion(engine, await calculatedFormPdf(), donor, [2]);
    assert.deepEqual(native.relations, { links: [], formResets: [], calculations: [0] });
    await assert.rejects(transferPageTags(native.bytes, [{ ...native.source, keepCalculations: true }]),
      { name: 'CopiedFormCalculationError' });
    const distinct = await nativeFormInsertion(engine, await resetImportHostPdf(), donor, [2]);
    const output = await transferPageTags(distinct.bytes, [{ ...distinct.source, keepCalculations: true }]);
    const reopened = await engine.open({ kind: 'bytes', bytes: output.bytes });
    try {
      assert.deepEqual(computed(await reopened.forms.list(), 'Order total').sources, ['Delivery charge', 'Line subtotal']);
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('keeps an originally absent donor calculation input from binding to a receiving field', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const qpdf = await openQpdf(wasm);
    const original = await PDFDocument.create({ updateMetadata: false });
    const page = original.addPage([380, 440]), form = original.getForm();
    const rate = form.createTextField('Donor rate'), subtotal = form.createTextField('Donor subtotal');
    rate.setText('13');
    rate.addToPage(page, { x: 32, y: 330 });
    subtotal.setText('52');
    subtotal.addToPage(page, { x: 32, y: 240 });
    subtotal.enableReadOnly();
    subtotal.acroField.dict.set(name('AA'), original.context.obj({
      C: { S: name('JavaScript'), JS: PDFHexString.fromText('AFSimple_Calculate("PRD", new Array("Donor rate", "Units"));') },
    }));
    form.acroForm.dict.set(name('CO'), original.context.obj([subtotal.ref]));
    const donor = await write(original);
    const host = await calculatedFormPdf();
    const native = await nativeFormInsertion(engine, host, donor, [1]);
    assert.deepEqual(native.relations, { links: [], formResets: [], calculations: [0] });
    await assert.rejects(transferPageTags(native.bytes, [{ ...native.source, keepCalculations: true }]),
      { name: 'CopiedFormCalculationError' });

    const distinct = await nativeFormInsertion(engine, await resetImportHostPdf(), donor, [1]);
    const { bytes } = await transferPageTags(distinct.bytes, [{ ...distinct.source, keepCalculations: true }]);
    checkRevisionStructure(qpdf, bytes);
    const reopened = await engine.open({ kind: 'bytes', bytes });
    try {
      const snapshot = await reopened.forms.list();
      assert.equal(formField(snapshot, 'Units'), undefined);
      assert.deepEqual(computed(snapshot, 'Donor subtotal').sources, ['Donor rate', 'Units']);
      assert.equal(formField(snapshot, 'Donor subtotal').value, '52');
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('retargets a donor reset to its inserted field when an identically named host field already exists', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const qpdf = await openQpdf(wasm);
    const host = await resetImportHostPdf(), donor = await resetCopyPdf({ plain: true });
    const native = await prepareFormInsertion(engine, host, donor, [1, 3]);
    const noButton = await scanPageInsertionRelations([{ file: native.source.file, numbers: [2, 3], total: 4, index: 1 }]);
    assert.deepEqual(noButton, { links: [], formResets: [] });
    const output = await transferPageTags(native.bytes, [native.source]);
    checkRevisionStructure(qpdf, output.bytes);
    const doc = await engine.open({ kind: 'bytes', bytes: output.bytes });
    try {
      const snapshot = await doc.forms.list();
      const rows = resetRows(snapshot, resetCopyNamedButton);
      assert.deepEqual(rows.map(({ field, before, after }) => [field.name, before, after]), [
        [resetCopyField + '_3', resetCopyValue, resetCopyDefault],
      ]);
      assert.deepEqual(resetRows(snapshot, resetCopyReferenceButton).map(({ field }) => field.name), [resetCopyField + '_3']);
      await doc.apply({ ops: [{ type: 'forms.reset', fields: rows.map(({ field }) => field.ref) }] });
      const saved = await doc.download({ mode: 'rewrite' });
      checkRevisionStructure(qpdf, saved);
      const form = (await read(saved)).getForm();
      assert.equal(form.getTextField(resetCopyField).getText(), 'HOST-731');
      assert.equal(form.getTextField('Case ID_2').getText(), 'KEEP-731');
      assert.equal(form.getTextField(resetCopyField + '_3').getText(), resetCopyDefault);
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});

test('rebinds standard calculations for two rows of the same source in a combined PDF', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const source = await calculatedFormPdf();
    const native = await nativeFormInsertion(engine, source, source, [2, 1]);
    const combined = await preparePdfAssembly(native.bytes, [
      { file: new File([source], 'first.pdf'), mapping: [{ from: 1, to: 0 }, { from: 2, to: 3 }] },
      native.source,
    ], { bookmarkMode: 'keep' });
    checkRevisionStructure(await openQpdf(wasm), combined.bytes);
    const order = async (bytes) => (await read(bytes)).getForm().acroForm.dict.lookup(name('CO')).asArray().map(String);
    assert.deepEqual(await order(combined.bytes), await order(native.bytes));
    const reopened = await engine.open({ kind: 'bytes', bytes: combined.bytes });
    try {
      const form = await reopened.forms.list();
      assert.deepEqual(computed(form, 'Order total').sources, ['Line subtotal', 'Delivery charge']);
      assert.deepEqual(computed(form, 'Order total_2').sources, ['Line subtotal_2', 'Delivery charge_2']);
      assert.deepEqual(computed(form, 'Line subtotal_2').sources, ['Unit amount_2', 'Units_2']);
      const filled = await filledCopy(reopened, 'Units_2', '4');
      assert.deepEqual(filled.review, [['Line subtotal_2', '4938'], ['Order total_2', '4940.75']]);
      const fields = (await read(filled.bytes)).getForm();
      assert.equal(fields.getTextField('Order total').getText(), '12347.75');
      assert.equal(fields.getTextField('Order total_2').getText(), '4940.75');
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('withholds a combined PDF when another source would supply an omitted calculation input', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const source = await calculatedFormPdf();
    async function assemble(host) {
      const native = await nativeFormInsertion(engine, host, source, [2]);
      return preparePdfAssembly(native.bytes, [
        { file: new File([host], 'first.pdf'), mapping: [{ from: 1, to: 0 }, { from: 2, to: 2 }] },
        native.source,
      ], { bookmarkMode: 'keep' });
    }
    await assert.rejects(assemble(source), { name: 'CopiedFormCalculationError', message: 'donor.pdf' });
    const { bytes } = await assemble(await resetImportHostPdf());
    const reopened = await engine.open({ kind: 'bytes', bytes });
    try {
      const form = await reopened.forms.list();
      assert.deepEqual(computed(form, 'Order total').sources, ['Line subtotal', 'Delivery charge']);
      assert.equal(formField(form, 'Line subtotal'), undefined);
      assert.equal(formField(form, 'Order total').value, '12347.75');
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('keeps a combined source reset inside its imported fields despite overlapping names', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const host = await resetImportHostPdf(), donor = await resetCopyPdf({ plain: true });
    const native = await prepareFormInsertion(engine, host, donor, [1, 3]);
    const output = await preparePdfAssembly(native.bytes, [
      { file: new File([host], 'host.pdf'), mapping: [{ from: 1, to: 0 }, { from: 2, to: 3 }] },
      native.source,
    ], { bookmarkMode: 'keep' });
    const reopened = await engine.open({ kind: 'bytes', bytes: output.bytes });
    try {
      const snapshot = await reopened.forms.list();
      assert.deepEqual(resetRows(snapshot, resetCopyNamedButton).map(({ field }) => field.name), [resetCopyField + '_3']);
      assert.equal(snapshot.fields.find(({ name }) => name === resetCopyField).value, 'HOST-731');
    } finally { await reopened.close(); }
  } finally { await engine.destroy(); }
});

test('drops omitted donor targets without resetting the host or turning an empty scope into reset all', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const host = await resetImportHostPdf();
    for (const includeCopied of [true, false]) {
      const donor = await read(await resetCopyPdf({ plain: true }));
      const control = buttonWidget(donor);
      const action = tagValue(control, 'A');
      action.set(name('Fields'), donor.context.obj([
        ...(includeCopied ? [PDFHexString.fromText(resetCopyField)] : []), PDFHexString.fromText('Case ID_2'),
      ]));
      control.set(name('AA'), donor.context.obj({ U: action }));
      control.delete(name('A'));
      const native = await prepareFormInsertion(engine, host, await write(donor), [1, 3]);
      const output = await read((await transferPageTags(native.bytes, [native.source])).bytes);
      const copy = buttonWidget(output);
      assert.equal(tagValue(copy, 'A'), undefined);
      const current = tagValue(tagValue(copy, 'AA'), 'U');
      if (includeCopied) {
        const fields = tagValue(current, 'Fields');
        assert.deepEqual(fields.asArray(), [output.getForm().getTextField(resetCopyField + '_3').ref]);
      } else assert.equal(current, undefined);
    }
  } finally { await engine.destroy(); }
});

test('refuses to adopt an insertion when a named reset shares an unverifiable target', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const host = await resetImportHostPdf();
    const donor = await read(await resetCopyPdf({ plain: true }));
    const group = donor.getForm().createTextField('Team.Code');
    group.addToPage(donor.getPage(2), { x: 32, y: 187, width: 170, height: 24 });
    tagValue(buttonWidget(donor), 'A').set(name('Fields'), donor.context.obj([
      PDFHexString.fromText(resetCopyField), PDFHexString.fromText('Team'),
    ]));
    const native = await prepareFormInsertion(engine, host, await write(donor), [1, 3]);
    await assert.rejects(transferPageTags(native.bytes, [native.source]), { name: 'CopiedFormResetError' });
  } finally { await engine.destroy(); }
});
