import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument } from 'pdf-lib';
import { formCalculationDeletionBlocker, planFormCalculation } from '../src/pdf/edit/form-calculation-design.js';
import { calculateFormValues, formCalculationRule, formCalculations } from '../src/pdf/edit/form-calculations.js';
import { fieldKey, formValueDraft } from '../src/pdf/edit/form-values.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { calculatedFormPdf } from './pdf-fixture.mjs';

const find = (form, name) => form.fields.find((field) => field.name === name);
const engineForTest = () => localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });

test('identifies only resolved inputs of calculations the form designer can edit', async () => {
  const engine = engineForTest();
  try {
    const document = await engine.open({ kind: 'bytes', bytes: await calculatedFormPdf() });
    const form = await document.forms.list();
    assert.equal(formCalculationDeletionBlocker(form, find(form, 'Units')).name, 'Line subtotal');
    assert.equal(formCalculationDeletionBlocker(form, find(form, 'Line subtotal')).name, 'Order total');
    for (const name of ['Order total', 'Order reference']) assert.equal(formCalculationDeletionBlocker(form, find(form, name)), undefined);
    assert.equal(formCalculationDeletionBlocker({ ...form, calculationOrder: [] }, find(form, 'Units')).name, 'Line subtotal');
    const ambiguous = structuredClone(form);
    ambiguous.fields.push({ ...find(ambiguous, 'Units'), ref: { kind: 'objectNumber', objectNumber: 9999 } });
    assert.equal(formCalculationDeletionBlocker(ambiguous, find(ambiguous, 'Units')), undefined);
    const custom = structuredClone(form);
    find(custom, 'Line subtotal').actions.calculate.root.script += 'event.value = 2;';
    assert.equal(formCalculationDeletionBlocker(custom, find(custom, 'Units')), undefined);
  } finally { await engine.destroy(); }
});

test('permits ordinary deletion after a reviewed rule change and reopens usable calculations', async () => {
  const engine = engineForTest();
  try {
    const document = await engine.open({ kind: 'bytes', bytes: await calculatedFormPdf() });
    const original = await document.forms.list();
    const target = find(original, 'Line subtotal');
    const change = planFormCalculation(original, fieldKey(target), {
      operation: 'PRD', sources: ['Unit amount', 'Discount rate'], readOnly: true,
    });
    assert.equal(change.issue, undefined);
    await document.apply({ ops: change.operations });
    const edited = await document.forms.list();
    const units = find(edited, 'Units');
    assert.equal(formCalculationDeletionBlocker(edited, units), undefined);
    const deletion = await document.forms.delete(units.ref);
    assert.equal(find(await document.forms.list(), 'Units'), undefined);
    const undo = await document.apply({ undoOf: deletion.meta.opId });
    assert.equal(find(await document.forms.list(), 'Units').value, '10');
    await document.apply({ undoOf: undo.meta.opId });

    const working = await document.download({ mode: 'rewrite' });
    const reopened = await engine.open({ kind: 'bytes', bytes: working });
    const snapshot = await reopened.forms.list();
    assert.equal(find(snapshot, 'Units'), undefined);
    assert.deepEqual(formCalculationRule(find(snapshot, 'Line subtotal')).sources, ['Unit amount', 'Discount rate']);
    const input = formValueDraft(find(snapshot, 'Unit amount'), '80');
    const calculated = calculateFormValues(formCalculations(snapshot), [input]);
    assert.deepEqual(calculated.review.map(({ field, display, issue }) => [field.name, display, issue]),
      [['Line subtotal', '10', undefined], ['Order total', '12.75', undefined]]);
    const values = [input, ...calculated.entries];
    await reopened.apply({ ops: [
      ...values.map(({ ref, value }) => ({ type: 'forms.setValue', field: ref, value })),
      ...values.map(({ ref, numberAppearance }) => ({ type: 'forms.setAppearanceText', field: ref, text: numberAppearance.fallbackText })),
    ] });
    const output = await reopened.download({ mode: 'rewrite' });
    const qpdf = await openQpdf(fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
    qpdf.FS.writeFile('/updated.pdf', output);
    assert.deepEqual(qpdf.withDiagnostics(['/updated.pdf', '--check', '--suppress-recovery']), { status: 0, stderr: '' });
    const stored = (await PDFDocument.load(output, { updateMetadata: false })).getForm();
    assert.equal(stored.getTextField('Line subtotal').getText(), '10');
    assert.equal(stored.getTextField('Order total').getText(), '12.75');
    assert.equal(stored.getTextField('Order total').acroField.getWidgets().length, 2);
  } finally { await engine.destroy(); }
});
