import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { formCalculationRenameOperations } from '../src/pdf/edit/form-calculation-design.js';
import { formResetAction, formResetReview, formResetScope, resetActionsForFieldRename } from '../src/pdf/edit/form-reset.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { calculatedFormPdf } from './pdf-fixture.mjs';
import { deletedResetField, namedResetButton, referencedResetButton, resetTargetDeletionPdf,
  retainedResetDefault, retainedResetField } from './pdf-form-reset-deletion-fixture.mjs';

const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const engineFor = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const named = PDFString.of;
const key = PDFName.of;
const afterName = 'Archive ID';
const namedInclude = 'Reset archive by name';
const namedExclude = 'Reset except named archive';
const unsupported = ['Reset with unknown name', 'Reset with a named chain', 'Reset with extra event', 'Submit two by name'];
const fieldNamed = (form, name) => form.fields.find((field) => field.name === name);
const rename = (field, name) => ({ type: 'forms.update', field: field.ref, expect: { name: field.name }, patch: { name } });

function placeButton(pdf, label, action, y) {
  const button = pdf.getForm().createButton(label);
  button.addToPage(label, pdf.getPages()[1], { x: 33, y, width: 190, height: 27 });
  const widget = button.acroField.getWidgets()[0].dict;
  widget.set(key('A'), pdf.context.obj(action));
  return widget;
}

async function extendedSource() {
  const pdf = await PDFDocument.load(await resetTargetDeletionPdf(), { updateMetadata: false });
  const reference = pdf.getForm().getTextField(retainedResetField).ref;
  const oldName = named(deletedResetField);
  placeButton(pdf, namedInclude, { S: 'ResetForm', Fields: [oldName, reference] }, 300);
  placeButton(pdf, namedExclude, { S: 'ResetForm', Fields: [oldName, reference], Flags: 1 }, 260);
  placeButton(pdf, unsupported[0], { S: 'ResetForm', Fields: [oldName, named('Missing field')] }, 220);
  placeButton(pdf, unsupported[1], { S: 'ResetForm', Fields: [oldName], Next: { S: 'Named', N: 'NextPage' } }, 180);
  const withExtraEvent = placeButton(pdf, unsupported[2], { S: 'ResetForm', Fields: [oldName] }, 140);
  withExtraEvent.set(key('AA'), pdf.context.obj({ U: { S: 'Named', N: 'NextPage' } }));
  placeButton(pdf, unsupported[3], { S: 'SubmitForm', Fields: [oldName, named(retainedResetField)], Flags: 4,
    F: { Type: 'Filespec', FS: 'URL', F: named('https://forms.invalid/receipt') }, CharSet: named('UTF-8') }, 100);
  pdf.catalog.set(key('Version'), key('2.0'));
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function widgetNamed(form, name) {
  const fieldInfo = fieldNamed(form, name);
  return { ...form.widgets.find(({ ref }) => ref.objectNumber === fieldInfo.widgets[0].ref.objectNumber), fieldInfo };
}

function scopeOf(form, name) {
  return formResetScope(formResetAction(widgetNamed(form, name)), form.fields);
}

function review(form, name) {
  return formResetReview(form.fields, new Map(), scopeOf(form, name).keys);
}

const reviewedNames = (form, name) => review(form, name).map(({ field }) => field.name);

async function checkedBytes(qpdf, name, doc) {
  const bytes = await doc.download({ mode: 'rewrite' });
  checkRevisionStructure(qpdf, bytes);
  await receipt(name, bytes);
  return bytes;
}

async function receipt(name, bytes) {
  if (process.env.PDF_RESET_RENAME_RECEIPT) await writeFile(resolve(process.env.PDF_RESET_RENAME_RECEIPT, name + '.pdf'), bytes);
}

test('keeps named reset scope attached when a field is renamed, saved, undone and redone', async () => {
  const source = await extendedSource();
  const engine = engineFor();
  const qpdf = await openQpdf(wasm);
  checkRevisionStructure(qpdf, source);
  await receipt('source', source);
  const doc = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const before = await doc.forms.list();
    assert.deepEqual(reviewedNames(before, namedResetButton), [deletedResetField, retainedResetField]);
    const field = fieldNamed(before, deletedResetField);
    const baseline = await doc.apply({ ops: [rename(field, afterName)] });
    const red = await checkedBytes(qpdf, 'baseline-renamed', doc);
    const oldOutput = await engine.open({ kind: 'bytes', bytes: red });
    try {
      const form = await oldOutput.forms.list();
      assert.equal(scopeOf(form, namedResetButton).invalid, true);
      assert.deepEqual(reviewedNames(form, namedResetButton), [retainedResetField]);
      assert.deepEqual(reviewedNames(form, referencedResetButton), [afterName, retainedResetField]);
    } finally { await oldOutput.close(); }
    await doc.apply({ undoOf: baseline.meta.opId });

    const updates = resetActionsForFieldRename(before, field, afterName);
    assert.deepEqual(updates.map(({ widget }) => widget.objectNumber), [namedResetButton, namedInclude, namedExclude]
      .map((name) => widgetNamed(before, name).ref.objectNumber));
    const stale = { ...updates[2], expect: { actions: widgetNamed(before, namedInclude).actions } };
    await assert.rejects(doc.apply({ ops: [rename(field, afterName), ...updates.slice(0, 2), stale] }), { code: 'ChangeConflict' });
    assert.deepEqual(await doc.forms.list(), before);

    const saved = await doc.apply({ ops: [rename(field, afterName), ...updates] });
    const output = await checkedBytes(qpdf, 'candidate-renamed', doc);
    const reopened = await engine.open({ kind: 'bytes', bytes: output });
    try {
      const form = await reopened.forms.list();
      for (const name of [namedResetButton, namedInclude, namedExclude, referencedResetButton]) {
        assert.equal(scopeOf(form, name).invalid, false);
      }
      assert.deepEqual(reviewedNames(form, namedResetButton), [afterName, retainedResetField]);
      assert.deepEqual(reviewedNames(form, namedInclude), [afterName, retainedResetField]);
      assert.deepEqual(reviewedNames(form, namedExclude), ['Unchanged note']);
      assert.deepEqual(Object.keys(widgetNamed(form, namedResetButton).actions), ['mouseUp']);
      for (const name of [referencedResetButton, ...unsupported]) {
        assert.deepEqual(widgetNamed(form, name).actions, widgetNamed(before, name).actions);
      }
      const scope = review(form, namedResetButton);
      await reopened.apply({ ops: [{ type: 'forms.reset', fields: scope.map(({ field }) => field.ref) }] });
      const reset = await reopened.forms.list();
      assert.equal(fieldNamed(reset, afterName).value, 'ARCHIVE-DEFAULT');
      assert.equal(fieldNamed(reset, retainedResetField).value, retainedResetDefault);
      assert.equal(fieldNamed(reset, 'Unchanged note').value, 'KEEP');
      await checkedBytes(qpdf, 'candidate-reset', reopened);
    } finally { await reopened.close(); }

    const undo = await doc.apply({ undoOf: saved.meta.opId });
    assert.deepEqual(await doc.forms.list(), before);
    await checkedBytes(qpdf, 'candidate-undo', doc);
    await doc.apply({ undoOf: undo.meta.opId });
    const redone = await doc.forms.list();
    assert.deepEqual(reviewedNames(redone, namedResetButton), [afterName, retainedResetField]);
    await checkedBytes(qpdf, 'candidate-redo', doc);
  } finally { await doc.close(); await engine.destroy(); }
});

test('leaves ambiguous names and ambiguous widget ownership out of the rename plan', async () => {
  const engine = engineFor();
  const doc = await engine.open({ kind: 'bytes', bytes: await resetTargetDeletionPdf() });
  try {
    const form = await doc.forms.list();
    const source = fieldNamed(form, deletedResetField);
    const other = fieldNamed(form, retainedResetField);
    const button = form.widgets.find(({ ref }) => ref.objectNumber === widgetNamed(form, namedResetButton).ref.objectNumber);
    const withOtherName = (name) => ({ ...form, fields: form.fields.map((item) => item === other ? { ...item, name } : item) });
    assert.equal(resetActionsForFieldRename(form, source, afterName).length, 1);
    for (const name of [deletedResetField, deletedResetField + '.child', afterName, afterName + '.child']) {
      assert.deepEqual(resetActionsForFieldRename(withOtherName(name), source, afterName), []);
    }
    assert.deepEqual(resetActionsForFieldRename({ ...form, widgets: [...form.widgets, button] }, source, afterName), []);
  } finally { await doc.close(); await engine.destroy(); }
});

test('applies supported calculation and reset retargeting in the same history item', async () => {
  const pdf = await PDFDocument.load(await calculatedFormPdf(), { updateMetadata: false });
  const label = 'Reset order inputs';
  placeButton(pdf, label, { S: 'ResetForm', Fields: [named('Units'), named('Unit amount')] }, 220);
  const engine = engineFor();
  const doc = await engine.open({ kind: 'bytes', bytes: await pdf.save({ updateFieldAppearances: false }) });
  try {
    const before = await doc.forms.list();
    const field = fieldNamed(before, 'Units');
    const calculations = formCalculationRenameOperations(before, field, 'Quantity');
    const resets = resetActionsForFieldRename(before, field, 'Quantity');
    assert.equal(calculations.length, 1);
    assert.equal(resets.length, 1);
    const saved = await doc.apply({ ops: [rename(field, 'Quantity'), ...calculations, ...resets] });
    let form = await doc.forms.list();
    assert.match(fieldNamed(form, 'Line subtotal').actions.calculate.root.script, /"Quantity"/u);
    assert.deepEqual(formResetAction(widgetNamed(form, label)).fields.map(({ name }) => name), ['Quantity', 'Unit amount']);
    const undo = await doc.apply({ undoOf: saved.meta.opId });
    assert.deepEqual(await doc.forms.list(), before);
    await doc.apply({ undoOf: undo.meta.opId });
    form = await doc.forms.list();
    assert.deepEqual(form.calculationOrder, before.calculationOrder);
    assert.deepEqual(formResetAction(widgetNamed(form, label)).fields.map(({ name }) => name), ['Quantity', 'Unit amount']);
  } finally { await doc.close(); await engine.destroy(); }
});
