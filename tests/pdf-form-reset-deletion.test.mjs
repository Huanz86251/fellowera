import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import * as resets from '../src/pdf/edit/form-reset.js';
import { readResetFieldGroups } from '../src/pdf/edit/form-reset-structure.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { deletedResetField, namedResetButton, referencedResetButton, retainedResetDefault, retainedResetField, retainedResetValue,
  resetTargetDeletionPdf } from './pdf-form-reset-deletion-fixture.mjs';

const { formResetAction, formResetReview, formResetScope, resetActionsForFieldDeletion } = resets;
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const engineFor = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const fieldNamed = (form, name) => form.fields.find((field) => field.name === name);
const download = (doc) => doc.download({ mode: 'rewrite' });
const directDelete = (field) => ({ type: 'forms.delete', field: field.ref, expect: { name: field.name } });

async function record(name, bytes) {
  if (process.env.PDF_RESET_RECEIPT) await writeFile(resolve(process.env.PDF_RESET_RECEIPT, name + '.pdf'), bytes);
}

async function buttonScope(doc, form, label, groups) {
  const fieldInfo = fieldNamed(form, label);
  const widget = form.widgets.find(({ ref }) => ref.objectNumber === fieldInfo.widgets[0].ref.objectNumber);
  const action = formResetAction({ ...widget, fieldInfo });
  if (!action) return { widget, action, rows: [] };
  let scope = formResetScope(action, form.fields, groups);
  if (scope.missing.length) {
    const inventory = await readResetFieldGroups(new Blob([await download(doc)]), scope.missing, AbortSignal.timeout(5000));
    scope = formResetScope(action, form.fields, inventory);
  }
  const rows = formResetReview(form.fields, new Map(), scope.keys);
  return { widget, action, scope, rows };
}

const names = ({ rows }) => rows.map(({ field }) => field.name);
const value = (form, name) => fieldNamed(form, name)?.value;

test('restores the exact authored widget through an imported scoped radio reset', async () => {
  const pdf = await PDFDocument.load(await resetTargetDeletionPdf(), { updateMetadata: false });
  const form = pdf.getForm();
  const page = pdf.getPage(1);
  const release = form.createRadioGroup('dispatch.release');
  release.addOptionToPage('SEND', page, { x: 295, y: 389, width: 20, height: 20 });
  release.addOptionToPage('SEND', page, { x: 295, y: 333, width: 20, height: 20 });
  const [first, second] = release.acroField.getWidgets();
  release.acroField.setValue(first.getOnValue());
  release.acroField.dict.set(PDFName.of('DV'), second.getOnValue());
  const label = 'Restore dispatch defaults';
  const reset = form.createButton(label);
  reset.addToPage(label, page, { x: 249, y: 260, width: 173, height: 28 });
  const group = release.acroField.dict.get(PDFName.of('Parent'));
  reset.acroField.getWidgets()[0].dict.set(PDFName.of('AA'), pdf.context.obj({
    U: pdf.context.register(pdf.context.obj({ S: 'ResetForm', Fields: [group, PDFString.of(retainedResetField)], Flags: 0 })),
  }));
  const engine = engineFor();
  const doc = await engine.open({ kind: 'bytes', bytes: await pdf.save({ updateFieldAppearances: false }) });
  try {
    const before = await doc.forms.list();
    const review = await buttonScope(doc, before, label);
    assert.equal(review.scope.invalid, false);
    assert.deepEqual(review.action.fields.map(({ kind }) => kind), ['objectNumber', 'name']);
    const row = review.rows.find(({ field }) => field.name === release.getName());
    assert(row, 'the reviewed scope must include the changed same-export widget');
    assert.deepEqual([row.before, row.after, row.beforePlacements, row.afterPlacements, row.writes],
      ['SEND', 'SEND', [1], [2], true]);
    assert.deepEqual(row.radioTarget, { state: '1', widgets: [row.field.widgets[1].objectNumber] });
    assert.equal(review.rows.length, 2);
    const untouched = fieldNamed(before, 'Unchanged note');
    const applied = await doc.apply({ ops: [{ type: 'forms.reset', fields: review.rows.map(({ field }) => field.ref) }] });
    const output = await download(doc);
    checkRevisionStructure(await openQpdf(wasm), output);
    const reopened = await engine.open({ kind: 'bytes', bytes: output });
    try {
      const state = await reopened.forms.list();
      assert(resets.formResetMatches(fieldNamed(state, row.field.name), row.after, row.radioTarget));
      assert.equal(value(state, retainedResetField), retainedResetDefault);
      assert.deepEqual(fieldNamed(state, untouched.name), untouched);
      assert.deepEqual((await buttonScope(reopened, state, label)).action, review.action);
      assert.deepEqual(names(await buttonScope(reopened, state, label)), []);
    } finally { await reopened.close(); }
    const undone = await doc.apply({ undoOf: applied.meta.opId });
    const reopenedReview = await buttonScope(doc, await doc.forms.list(), label);
    const reviewedAgain = reopenedReview.rows.find(({ field }) => field.name === row.field.name);
    assert.deepEqual(reviewedAgain.beforePlacements, [1]);
    assert(resets.sameRadioResetTarget(reviewedAgain.radioTarget, row.radioTarget));
    await doc.apply({ undoOf: undone.meta.opId });
    assert(resets.formResetMatches(fieldNamed(await doc.forms.list(), row.field.name), row.after, row.radioTarget));
  } finally { await doc.close(); await engine.destroy(); }
});

test('an ordinary native deletion without retargeting leaves both existing reset scopes blocked across saving', async () => {
  const engine = engineFor();
  const qpdf = await openQpdf(wasm);
  const source = await resetTargetDeletionPdf();
  checkRevisionStructure(qpdf, source);
  await record('source', source);
  const original = await engine.open({ kind: 'bytes', bytes: source });
  try {
    const before = await original.forms.list();
    assert.deepEqual(names(await buttonScope(original, before, referencedResetButton)), [deletedResetField, retainedResetField]);
    const removed = fieldNamed(before, deletedResetField);
    await original.apply({ ops: [directDelete(removed)] });
    const bytes = await download(original);
    checkRevisionStructure(qpdf, bytes);
    await record('baseline-deleted', bytes);
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const form = await doc.forms.list();
      assert.equal(value(form, deletedResetField), undefined);
      assert.equal(value(form, retainedResetField), retainedResetValue);
      for (const label of [referencedResetButton, namedResetButton]) {
        const control = await buttonScope(doc, form, label);
        assert.equal(control.scope.invalid, true);
        assert.deepEqual(names(control), [retainedResetField]);
      }
    } finally { await doc.close(); }
  } finally { await original.close(); await engine.destroy(); }
});

test('updates verified reset choices in the deletion transaction and preserves them after save, undo and redo', async () => {
  const engine = engineFor();
  const qpdf = await openQpdf(wasm);
  const doc = await engine.open({ kind: 'bytes', bytes: await resetTargetDeletionPdf() });
  try {
    const original = await doc.forms.list();
    const removed = fieldNamed(original, deletedResetField);
    const edits = resetActionsForFieldDeletion?.(original, removed) ?? [];
    const deleted = await doc.apply({ ops: [...edits, directDelete(removed)] });
    const output = await download(doc);
    checkRevisionStructure(qpdf, output);
    await record('candidate-deleted', output);
    const reopened = await engine.open({ kind: 'bytes', bytes: output });
    try {
      const form = await reopened.forms.list();
      assert.equal(value(form, deletedResetField), undefined);
      assert.equal(value(form, retainedResetField), retainedResetValue);
      const reference = await buttonScope(reopened, form, referencedResetButton);
      assert.equal(reference.scope.invalid, false);
      assert.deepEqual(names(reference), [retainedResetField]);
      assert.deepEqual(reference.action.fields, [original.fields.find(({ name }) => name === retainedResetField).ref]);
      const named = await buttonScope(reopened, form, namedResetButton);
      assert.deepEqual(Object.keys(named.widget.actions), ['mouseUp']);
      assert.equal(named.scope.invalid, false);
      assert.deepEqual(named.action.fields, [{ kind: 'name', name: retainedResetField }]);
      assert.equal((await buttonScope(reopened, form, 'Reset only archive')).action, null);
      const exclusion = await buttonScope(reopened, form, 'Reset except archive');
      assert.equal(exclusion.action.fields, null);
      assert.deepEqual(names(exclusion), [retainedResetField, 'Unchanged note']);
      const remainingExclusion = await buttonScope(reopened, form, 'Reset except archive and notes');
      assert.equal(remainingExclusion.action.exclude, true);
      assert.deepEqual(names(remainingExclusion), [retainedResetField]);
      const invalid = await buttonScope(reopened, form, 'Reset with missing target');
      assert.equal(invalid.scope.invalid, true);
      assert.deepEqual(invalid.widget.actions, (await buttonScope(doc, original, 'Reset with missing target')).widget.actions);
      assert.deepEqual(names(await buttonScope(reopened, form, 'Reset already filed')), []);
      assert.deepEqual((await buttonScope(reopened, form, 'Reset chained')).widget.actions,
        (await buttonScope(doc, original, 'Reset chained')).widget.actions);
      await reopened.apply({ ops: [{ type: 'forms.reset', fields: reference.rows.map(({ field }) => field.ref) }] });
      const reset = await reopened.forms.list();
      assert.equal(value(reset, retainedResetField), retainedResetDefault);
      assert.equal(value(reset, 'Unchanged note'), 'KEEP');
      const resetBytes = await download(reopened);
      checkRevisionStructure(qpdf, resetBytes);
      await record('candidate-reset', resetBytes);
    } finally { await reopened.close(); }

    const undone = await doc.apply({ undoOf: deleted.meta.opId });
    const restored = await doc.forms.list();
    assert.equal(value(restored, deletedResetField), 'RETIRE');
    for (const label of [referencedResetButton, namedResetButton, 'Reset only archive', 'Reset except archive']) {
      assert.deepEqual((await buttonScope(doc, restored, label)).widget.actions, (await buttonScope(doc, original, label)).widget.actions);
    }
    const undo = await download(doc);
    checkRevisionStructure(qpdf, undo);
    await record('candidate-undo', undo);
    await doc.apply({ undoOf: undone.meta.opId });
    const redone = await doc.forms.list();
    assert.equal(value(redone, deletedResetField), undefined);
    assert.deepEqual(names(await buttonScope(doc, redone, referencedResetButton)), [retainedResetField]);
    assert.equal((await buttonScope(doc, redone, 'Reset only archive')).action, null);
    const redo = await download(doc);
    checkRevisionStructure(qpdf, redo);
    await record('candidate-redo', redo);
  } finally { await doc.close(); await engine.destroy(); }
});

test('a stale native deletion expectation rolls back each planned reset change', async () => {
  const engine = engineFor();
  const doc = await engine.open({ kind: 'bytes', bytes: await resetTargetDeletionPdf() });
  try {
    const original = await doc.forms.list();
    const removed = fieldNamed(original, deletedResetField);
    const edits = resetActionsForFieldDeletion?.(original, removed) ?? [];
    assert.equal(edits.length, 5);
    await assert.rejects(doc.apply({ ops: [...edits, { ...directDelete(removed), expect: { name: 'Different field' } }] }),
      { code: 'ChangeConflict' });
    const after = await doc.forms.list();
    assert.equal(value(after, deletedResetField), 'RETIRE');
    for (const label of [referencedResetButton, namedResetButton, 'Reset only archive', 'Reset except archive']) {
      assert.deepEqual((await buttonScope(doc, after, label)).widget.actions, (await buttonScope(doc, original, label)).widget.actions);
    }
  } finally { await doc.close(); await engine.destroy(); }
});
