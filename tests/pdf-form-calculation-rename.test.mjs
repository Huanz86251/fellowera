import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { formActionScript } from '../src/pdf/form-actions.js';
import * as design from '../src/pdf/edit/form-calculation-design.js';
import { calculateFormValues, formCalculationRule, formCalculations } from '../src/pdf/edit/form-calculations.js';
import { formValueDraft } from '../src/pdf/edit/form-values.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { calculatedFormPdf } from './pdf-fixture.mjs';

const inputName = 'Units';
const newName = 'Quantity';
const resultName = 'Line subtotal';
const finalName = 'Order total';
const results = [[resultName, '4938'], [finalName, '4940.75']];
const find = (form, name) => form.fields.find((field) => field.name === name);
const state = (form) => Object.fromEntries(form.fields.map(({ name, value }) => [name, value]));
const local = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
const renameOperations = design.formCalculationRenameOperations ?? (() => []);
const check = (form, name, value) => calculateFormValues(formCalculations(form), [formValueDraft(find(form, name), value)]);
const preview = ({ review }) => review.map(({ field, display, issue }) => [field.name, display ?? issue]);
const originalBytes = () => process.env.PDF_CALC_RENAME_SOURCE ? readFile(process.env.PDF_CALC_RENAME_SOURCE) : calculatedFormPdf();
const keep = async (name, bytes) => {
  if (process.env.PDF_CALC_RENAME_OUTPUT) await writeFile(resolve(process.env.PDF_CALC_RENAME_OUTPUT, name + '.pdf'), bytes);
};

test('changes verified calculated field references in the same undoable native field rename', async () => {
  const engine = local();
  const source = await originalBytes();
  const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  checkRevisionStructure(qpdf, source);
  const doc = await engine.open({ kind: 'bytes', bytes: source });
  const save = async (label, handle = doc) => {
    const bytes = await handle.download({ mode: 'rewrite' });
    checkRevisionStructure(qpdf, bytes);
    await keep(label, bytes);
    return bytes;
  };
  try {
    const original = await doc.forms.list();
    const input = find(original, inputName);
    assert.deepEqual(preview(check(original, inputName, '4')), results);
    const ops = renameOperations(original, input, newName);
    const change = await doc.apply({ ops: [{ type: 'forms.update', field: input.ref, expect: { name: inputName },
      patch: { name: newName } }, ...ops] });
    assert.equal(change.meta.undoable, true);
    const renamed = await doc.forms.list();
    assert.deepEqual(renamed.calculationOrder, original.calculationOrder);
    const originalState = state(original);
    const renamedState = state(renamed);
    assert.deepEqual(renamedState, Object.fromEntries(Object.entries(originalState).map(([name, value]) => [name === inputName ? newName : name, value])));
    const initial = await save('renamed');
    const undone = await doc.apply({ undoOf: change.meta.opId });
    const restored = await doc.forms.list();
    assert.deepEqual(state(restored), originalState);
    assert.deepEqual(preview(check(restored, inputName, '4')), results);
    assert.deepEqual(restored.calculationOrder, original.calculationOrder);
    await save('undo');
    await doc.apply({ undoOf: undone.meta.opId });
    const restoredRename = await doc.forms.list();
    assert.deepEqual(state(restoredRename), renamedState);
    assert.deepEqual(restoredRename.calculationOrder, original.calculationOrder);
    assert.deepEqual(formCalculationRule(find(restoredRename, resultName)), formCalculationRule(find(renamed, resultName)));
    await save('redo');
    const reopened = await engine.open({ kind: 'bytes', bytes: initial });
    try {
      const snapshot = await reopened.forms.list();
      const value = formValueDraft(find(snapshot, newName), '4');
      const evaluated = check(snapshot, newName, '4');
      const writes = [value, ...evaluated.entries];
      await reopened.apply({ ops: [
        ...writes.map(({ ref, value }) => ({ type: 'forms.setValue', field: ref, value })),
        ...writes.filter(({ numberAppearance }) => numberAppearance).map(({ ref, numberAppearance }) =>
          ({ type: 'forms.setAppearanceText', field: ref, text: numberAppearance.fallbackText })),
      ] });
      const output = await save('filled', reopened);
      const final = await engine.open({ kind: 'bytes', bytes: output });
      try {
        const finalForm = await final.forms.list();
        assert.equal(find(finalForm, newName).value, '4');
        assert.deepEqual(results.map(([name]) => [name, find(finalForm, name).value]), results);
        assert.deepEqual(formCalculationRule(find(finalForm, resultName))?.sources, ['Unit amount', newName]);
        assert.deepEqual(finalForm.calculationOrder, original.calculationOrder);
        assert.deepEqual(preview(evaluated), results);
      } finally { await final.close(); }
    } finally { await reopened.close(); }
  } finally { await doc.close(); await engine.destroy(); }
});

test('keeps recognized legacy expressions and leaves unsafe or unverifiable dependencies unchanged', async () => {
  const engine = local();
  const doc = await engine.open({ kind: 'bytes', bytes: await originalBytes() });
  try {
    const original = await doc.forms.list();
    const getPlan = (mutate) => {
      const form = structuredClone(original);
      const subject = find(form, inputName);
      const output = find(form, resultName);
      return mutate(form, subject, output) ?? renameOperations(form, subject, newName);
    };
    const variants = [
      'AFSimple_Calculate("PRD", ["Unit amount", "Units"]);',
      'AFSimple_Calculate("PRD", "Unit amount,Units");',
      'AFSimple_Calculate("PRD", new Array("Unit amount", "Units")); /* pdf24: decimal comma */ ' +
        'var a = new Array("Unit amount", "Units"); var v = 0; for (var i = 0; i < a.length; i++) { var g = this.getField(a[i]); ' +
        'var n = g ? AFMakeNumber(g.value) : 0; if (n == null || isNaN(n)) n = 0; v = i ? v * n : n; } ' +
        'event.value = Math.round(v * 1e6) / 1e6;',
    ];
    for (const expression of variants) {
      const edits = getPlan((_, __, result) => { result.actions.calculate.root.script = expression; });
      assert.equal(edits.length, 1);
      const script = edits[0].patch.actions.calculate.script;
      if (expression.includes('pdf24: decimal comma')) {
        assert.equal(script, expression.replaceAll('"Units"', '"Quantity"'));
      } else {
        assert.equal(script, 'AFSimple_Calculate("PRD", new Array("Unit amount", "Quantity"));');
      }
      const current = find(structuredClone(original), resultName);
      current.actions.calculate.root.script = script;
      assert.deepEqual(formCalculationRule(current), { operation: 'PRD', sources: ['Unit amount', newName] });
    }
    assert.deepEqual(getPlan((form) => { form.calculationOrder = []; }), []);
    assert.deepEqual(getPlan((form) => { delete form.calculationOrder; }), []);
    assert.deepEqual(getPlan((form) => { form.formKind = 'xfa'; }), []);
    assert.deepEqual(getPlan((form, subject) => { form.fields.push({ ...subject, ref: { ...subject.ref, objectNumber: 900 } }); }), []);
    assert.deepEqual(getPlan((form) => {
      find(form, 'Delivery charge').name = newName;
      find(form, 'Order reference').name = newName;
    }), []);
    assert.deepEqual(getPlan((form) => { find(form, 'Delivery charge').name = newName + '.Other'; }), []);
    assert.deepEqual(getPlan((_, subject) => { subject.name = 'Group.Units'; }), []);
    assert.deepEqual(getPlan((_, __, result) => { result.actions.calculate.root.script += 'event.value = 9;'; }), []);
    assert.deepEqual(getPlan((_, __, result) => { result.actions.calculate.root.next.push({ type: 'javascript', script: 'event.value = 9;' }); }), []);
    assert.deepEqual(getPlan((_, __, result) => {
      result.actions.calculate.root.script = 'AFSimple_Calculate("PRD", ["Unknown input", "Units"]);';
    }), []);
    assert.equal(formActionScript(find(original, resultName).actions.calculate),
      'AFSimple_Calculate("PRD", new Array("Unit amount", "Units"));');
  } finally { await doc.close(); await engine.destroy(); }
});
