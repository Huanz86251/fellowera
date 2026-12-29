import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { fixFormFields, inspectFixedForm } from '../src/pdf/fixed-form.js';
import { formCalculationScript } from '../src/pdf/form-actions.js';
import { contentOperations } from '../src/pdf/layer-content.js';
import { appearancePlacement } from '../src/pdf/page-objects.js';
import { calculatedFormPdf, fillableWorkOrderPdf } from './pdf-fixture.mjs';
import { staleFormAppearancePdf } from './pdf-fixed-form-appearance-fixture.mjs';
import { fixedListPdf } from './pdf-fixed-list-fixture.mjs';

const name = PDFName.of;
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const save = (pdf) => pdf.save({ updateFieldAppearances: false });
const picked = (scan, ...names) => scan.fields.filter((field) => names.includes(field.name)).map((field) => field.id);

function fixedAppearance(page) {
  const objects = page.node.Resources().lookup(name('XObject'), PDFDict);
  const ref = objects.keys().find((key) => key.decodeText().startsWith('FixedField'));
  return decodePDFRawStream(objects.lookup(ref, PDFRawStream)).decode();
}

function storedWidgetAppearance(field) {
  return field.acroField.getWidgets()[0].dict.lookup(name('AP'), PDFDict).lookup(name('N'), PDFRawStream);
}

function calculationAction(field) {
  return field.acroField.dict.lookup(name('AA'), PDFDict).lookup(name('C'), PDFDict);
}

function link(pdf, page) {
  const { context } = pdf;
  const reference = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [28, 146, 170, 166],
    A: { S: 'URI', URI: PDFString.of('https://example.org/fixed-form-guide') } }));
  page.node.addAnnot(reference);
  return reference;
}

test('fits a transformed appearance box to the widget rectangle without losing its intrinsic rotation', () => {
  assert.deepEqual(appearancePlacement([46, 81, 226, 117], [8, 10, 32, 50], [0, 1, -1, 0, 20, -4]), [4.5, 0, 0, 1.5, 181, 75]);
  assert.equal(appearancePlacement([46, 81, 226, 117], [8, 10, 32, 50], [1, 1, 1, 1, 0, 0]), null);
});

test('fixes all logical fields and preserves native pages, links and a tagged widget’s object association', async () => {
  const source = await open(await fillableWorkOrderPdf());
  const { context } = source;
  const page = source.getPage(0);
  const linkRef = link(source, page);
  const field = source.getForm().getTextField('Applicant');
  const reference = field.acroField.Kids().get(0);
  context.lookup(reference).set(name('StructParent'), context.obj(7));
  const obj = context.obj({ Type: 'OBJR', Obj: reference, Pg: page.ref });
  const tree = context.obj({ Type: 'StructTreeRoot', ParentTreeNextKey: 8 });
  const rootRef = context.register(tree);
  const element = context.register(context.obj({ Type: 'StructElem', S: 'Form', P: rootRef, Pg: page.ref, K: obj }));
  tree.set(name('K'), element);
  tree.set(name('ParentTree'), context.register(context.obj({ Nums: [7, element] })));
  source.catalog.set(name('StructTreeRoot'), rootRef);
  source.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));

  const bytes = await save(source);
  const scan = await inspectFixedForm(bytes);
  assert.equal(scan.fields.length, 8);
  assert.equal(scan.fields.find(({ name }) => name === 'Site access').value, 'Public');
  assert.deepEqual(scan.fields.find(({ name }) => name === 'Applicant').pages, [1, 3]);
  assert.ok(scan.fields.every(({ reason }) => !reason));
  const result = await fixFormFields(bytes, scan.fields.map(({ id }) => id));
  assert.deepEqual([result.fixed, result.painted, result.remaining], [8, 10, 0]);
  const output = await open(result.bytes);
  assert.equal(output.catalog.has(name('AcroForm')), false);
  assert.deepEqual(output.getPage(2).getCropBox(), source.getPage(2).getCropBox());
  assert.equal(output.getPage(2).getRotation().angle, 90);
  assert.deepEqual(output.getPage(0).node.Annots().asArray(), [linkRef]);
  assert.equal(output.context.lookup(linkRef).lookup(name('A')).lookup(name('URI')).decodeText(), 'https://example.org/fixed-form-guide');
  assert.equal(output.context.lookup(reference), undefined);
  const root = output.catalog.lookup(name('StructTreeRoot'), PDFDict);
  const redirected = root.lookup(name('K')).lookup(name('K')).lookup(name('Obj'));
  assert.ok(redirected instanceof PDFRawStream);
  assert.equal(redirected.dict.lookup(name('StructParent')).asNumber(), 7);
  assert.deepEqual(root.lookup(name('ParentTree')).lookup(name('Nums'), PDFArray).asArray(), [context.obj(7), element]);
});

test('fixes a shared field across pages inside an inherited hierarchy and keeps the other field editable', async () => {
  const source = await open(await fillableWorkOrderPdf());
  const { context } = source;
  const form = source.getForm();
  const applicant = form.getTextField('Applicant');
  const processing = form.getDropdown('Processing');
  const group = context.obj({ T: PDFString.of('Details'), Kids: [applicant.ref, processing.ref] });
  const groupRef = context.register(group);
  const roots = form.acroForm.Fields();
  for (const field of [applicant, processing]) {
    roots.remove(roots.indexOf(field.ref));
    field.acroField.dict.set(name('Parent'), groupRef);
  }
  roots.push(groupRef);
  form.acroForm.dict.set(name('CO'), context.obj([applicant.ref, processing.ref]));
  const bytes = await save(source);
  const scan = await inspectFixedForm(bytes);
  const result = await fixFormFields(bytes, picked(scan, 'Details.Applicant'));
  assert.deepEqual([result.fixed, result.painted, result.remaining], [1, 2, 7]);
  const pdf = await open(result.bytes);
  assert.equal(pdf.getForm().getFieldMaybe('Details.Applicant'), undefined);
  const chosen = pdf.getForm().getDropdown('Details.Processing');
  assert.deepEqual(chosen.getSelected(), ['Standard']);
  assert.deepEqual(pdf.getForm().acroForm.dict.lookup(name('CO')).asArray(), [processing.ref]);
  chosen.select('Expedited');
  const again = await open(await pdf.save());
  assert.deepEqual(again.getForm().getDropdown('Details.Processing').getSelected(), ['Expedited']);
  assert.equal((await inspectFixedForm(bytes)).fields.length, 8);
});

test('keeps inputs of surviving verified calculations editable when preparing a partial fixed copy', async () => {
  const bytes = await calculatedFormPdf({ order: 'absent' });
  const source = await open(bytes);
  const scan = await inspectFixedForm(bytes);
  const id = (label) => picked(scan, label)[0];
  const units = id('Units'), subtotal = id('Line subtotal'), total = id('Order total');
  assert.deepEqual(scan.calculationDependencies, [
    { target: subtotal, inputs: [id('Unit amount'), units] },
    { target: total, inputs: [subtotal, id('Delivery charge')] },
  ]);
  assert.deepEqual(await fixFormFields(bytes, [units]), {
    status: 'calculation-dependency', conflicts: [{ target: subtotal, inputs: [units] }],
  });
  assert.deepEqual(await fixFormFields(bytes, [units, subtotal]), {
    status: 'calculation-dependency', conflicts: [{ target: total, inputs: [subtotal] }],
  });

  const unrelated = await fixFormFields(bytes, [id('Order reference')]);
  assert.equal(unrelated.status, 'ready');
  const retained = (await open(unrelated.bytes)).getForm();
  assert.equal(retained.getFieldMaybe('Order reference'), undefined);
  for (const label of ['Line subtotal', 'Order total']) {
    const original = source.getForm().getTextField(label);
    const field = retained.getTextField(label);
    assert.equal(calculationAction(field).toString(), calculationAction(original).toString());
    assert.equal(field.getText(), original.getText());
    assert.equal(field.acroField.getWidgets().length, original.acroField.getWidgets().length);
  }

  const branch = await fixFormFields(bytes, [units, subtotal, total]);
  assert.equal(branch.status, 'ready');
  const remaining = (await open(branch.bytes)).getForm();
  for (const label of ['Units', 'Line subtotal', 'Order total']) assert.equal(remaining.getFieldMaybe(label), undefined);
  assert.equal(remaining.getTextField('Unit amount').getText(), source.getForm().getTextField('Unit amount').getText());
  assert.equal(remaining.acroForm.dict.has(name('CO')), false);
});

test('leaves unresolved, chained and cyclic calculations on the existing partial fixed-copy path', async () => {
  for (const behavior of ['missing input', 'chain', 'cycle']) {
    const source = await open(await calculatedFormPdf());
    const action = calculationAction(source.getForm().getTextField('Line subtotal'));
    if (behavior === 'chain') action.set(name('Next'), source.context.obj({ S: 'JavaScript', JS: PDFString.of('event.value = 0;') }));
    else action.set(name('JS'), PDFHexString.fromText(formCalculationScript('PRD', ['Units', behavior === 'cycle' ? 'Order total' : 'Absent'])));
    const bytes = await save(source);
    const scan = await inspectFixedForm(bytes);
    assert.deepEqual(scan.calculationDependencies, [], behavior);
    const result = await fixFormFields(bytes, picked(scan, 'Units'));
    assert.equal(result.status, 'ready', behavior);
    const form = (await open(result.bytes)).getForm();
    assert.equal(form.getFieldMaybe('Units'), undefined, behavior);
    assert.equal(calculationAction(form.getTextField('Line subtotal')).toString(), action.toString(), behavior);
    assert.deepEqual(form.acroForm.dict.lookup(name('CO'), PDFArray).asArray(),
      source.getForm().acroForm.dict.lookup(name('CO'), PDFArray).asArray(), behavior);
  }
});

test('rebuilds a missing appearance from its current value and decodes the result as native PDF text', async () => {
  const source = await open(await fillableWorkOrderPdf());
  const field = source.getForm().getTextField('Applicant');
  field.setText('Current application 526');
  field.acroField.getWidgets()[0].dict.delete(name('AP'));
  source.getForm().acroForm.dict.set(name('NeedAppearances'), PDFBool.True);
  const bytes = await save(source);
  const scan = await inspectFixedForm(bytes);
  assert.equal(scan.fields.find(({ name }) => name === 'Applicant').regenerate, true);
  const result = await fixFormFields(bytes, picked(scan, 'Applicant'));
  const pdf = await open(result.bytes);
  const contents = pdf.context.enumerateIndirectObjects().flatMap(([, object]) =>
    object instanceof PDFRawStream && object.dict.lookup(name('Subtype')) === name('Form') ?
      [Buffer.from(decodePDFRawStream(object).decode()).toString('ascii')] : []).join('\n');
  assert.match(contents, new RegExp(Buffer.from('Current application 526').toString('hex'), 'i'));
  assert.doesNotMatch(contents, new RegExp(Buffer.from('Initial draft').toString('hex'), 'i'));
  assert.equal(pdf.getForm().acroForm.dict.lookup(name('NeedAppearances')), PDFBool.True);
});

test('keeps pending rich text editable and uses its stored appearance when no regeneration is pending', async () => {
  const bytes = await staleFormAppearancePdf();
  const scan = await inspectFixedForm(bytes);
  const rich = scan.fields.find(({ name }) => name === 'Inspection note');
  assert.equal(rich.value, 'Valve released 042');
  assert.equal(rich.reason, 'appearance');
  await assert.rejects(() => fixFormFields(bytes, picked(scan, 'Inspection note', 'Dispatch code')), /supported page appearance/);

  const source = await open(bytes);
  const result = await fixFormFields(bytes, picked(scan, 'Dispatch code'));
  assert.deepEqual([result.fixed, result.painted, result.remaining], [1, 1, 2]);
  const output = await open(result.bytes);
  const original = source.getForm().getTextField('Inspection note');
  const retained = output.getForm().getTextField('Inspection note');
  assert.equal(retained.acroField.V().decodeText(), 'Valve released 042');
  assert.equal(retained.acroField.dict.lookup(name('RV')).decodeText(), original.acroField.dict.lookup(name('RV')).decodeText());
  assert.deepEqual(storedWidgetAppearance(retained).getContents(), storedWidgetAppearance(original).getContents());
  const linkRef = source.getPage(0).node.Annots().asArray().at(-1);
  assert.equal(output.context.lookup(linkRef).lookup(name('A')).lookup(name('URI')).decodeText(), 'https://example.invalid/form-audit');

  const stableBytes = await staleFormAppearancePdf({ pending: false });
  const stable = await open(stableBytes);
  const stableScan = await inspectFixedForm(stableBytes);
  assert.equal(stableScan.fields.find(({ name }) => name === 'Inspection note').reason, undefined);
  const stableResult = await fixFormFields(stableBytes, picked(stableScan, 'Inspection note'));
  const fixed = await open(stableResult.bytes);
  assert.equal(fixed.getForm().getFieldMaybe('Inspection note'), undefined);
  assert.deepEqual(fixedAppearance(fixed.getPage(1)), decodePDFRawStream(storedWidgetAppearance(
    stable.getForm().getTextField('Inspection note'))).decode());
});

test('rebuilds plain text with the current value and document, parent or terminal quadding', async () => {
  for (const alignment of ['document', 'parent', 'field']) {
    const fieldName = alignment === 'parent' ? 'Group.Dispatch code' : 'Dispatch code';
    const bytes = await staleFormAppearancePdf({ alignment });
    const scan = await inspectFixedForm(bytes);
    const selected = scan.fields.find(({ name }) => name === fieldName);
    assert.equal(selected.regenerate, true);
    assert.equal(selected.value, 'APPROVED-042');
    const result = await fixFormFields(bytes, [selected.id]);
    const output = await open(result.bytes);
    const expected = await open(await staleFormAppearancePdf({ alignment, pending: false }));
    assert.deepEqual(fixedAppearance(output.getPage(0)), decodePDFRawStream(storedWidgetAppearance(
      expected.getForm().getTextField(fieldName))).decode(), alignment);
    assert.equal(output.getForm().getTextField('Retained ID').getText(), '00073');
    assert.deepEqual(storedWidgetAppearance(output.getForm().getTextField('Retained ID')).getContents(),
      storedWidgetAppearance(expected.getForm().getTextField('Retained ID')).getContents());
  }
});

test('rebuilds a coded dropdown from its display label and keeps its valid sibling appearance', async () => {
  const source = await PDFDocument.create();
  const form = source.getForm();
  const decision = form.createDropdown('Decision');
  const label = 'Déchargement autorisé';
  decision.addOptions([label, 'Attente de contrôle']);
  decision.select(label);
  const widget = { x: 30, y: 270, width: 250, height: 28 };
  for (let index = 0; index < 2; index++) decision.addToPage(source.addPage([360, 420]), widget);
  const note = form.createTextField('Note');
  note.setText('Retain editable text');
  note.addToPage(source.getPage(1), { ...widget, y: 178 });
  form.updateFieldAppearances();
  decision.acroField.setOptions([
    { value: PDFString.of('R7'), display: PDFHexString.fromText(label) },
    { value: PDFString.of('H3'), display: PDFHexString.fromText('Attente de contrôle') },
  ]);
  decision.acroField.dict.set(name('V'), PDFString.of('R7'));
  decision.acroField.getWidgets()[0].dict.delete(name('AP'));
  const bytes = await save(source);
  const saved = await open(bytes);
  const originalDecision = saved.getForm().getDropdown('Decision');
  assert.deepEqual(originalDecision.getSelected(), ['R7']);
  const sibling = originalDecision.acroField.getWidgets()[1].dict.lookup(name('AP'), PDFDict).lookup(name('N'), PDFRawStream);
  const scan = await inspectFixedForm(bytes);
  assert.equal(scan.fields.find(({ name }) => name === 'Decision').value, label);
  const result = await fixFormFields(bytes, picked(scan, 'Decision'));
  assert.deepEqual([result.fixed, result.painted, result.remaining], [1, 2, 1]);
  const output = await open(result.bytes);
  const painted = output.getPages().map(fixedAppearance);
  assert.match(Buffer.from(painted[0]).toString('ascii'), new RegExp('<' + Buffer.from(label, 'latin1').toString('hex') + '>', 'i'));
  assert.deepEqual(painted[1], decodePDFRawStream(sibling).decode());
  assert.equal(output.getForm().getFieldMaybe('Decision'), undefined);
  assert.equal(output.getForm().getTextField('Note').getText(), 'Retain editable text');
  assert.deepEqual((await open(bytes)).getForm().getDropdown('Decision').getSelected(), ['R7']);
});

for (const { description, labels, expected } of [
  { description: 'keeps the export code when dropdown labels conflict', labels: ['West dock', 'East dock', 'West dock'], expected: 'R7' },
  { description: 'honors an explicitly empty dropdown label', labels: [''], expected: '' },
]) {
  test(description, async () => {
    const source = await PDFDocument.create();
    const decision = source.getForm().createDropdown('Decision');
    const page = source.addPage([360, 420]);
    decision.addOptions(['R7']);
    decision.select('R7');
    decision.addToPage(page, { x: 30, y: 270, width: 250, height: 28 });
    decision.acroField.setOptions(labels.map((label) => ({
      value: PDFString.of('R7'), display: PDFHexString.fromText(label),
    })));
    decision.acroField.getWidgets()[0].dict.delete(name('AP'));
    const bytes = await save(source);
    const scan = await inspectFixedForm(bytes);
    const result = await fixFormFields(bytes, picked(scan, 'Decision'));
    const output = await open(result.bytes);
    const appearance = Buffer.from(fixedAppearance(output.getPage(0))).toString('ascii');
    const text = [...appearance.matchAll(/<([0-9a-f]*)>\s+Tj\b/gi)].map(([, hex]) => Buffer.from(hex, 'hex').toString('ascii')).join('');
    assert.equal(text, expected);
    assert.equal(scan.fields[0].value, expected);
    assert.equal(scan.fields[0].filled, true);
  });
}

test('checks stacking order and leaves unsupported form formats and signed PDFs available as originals', async () => {
  const source = await open(await fillableWorkOrderPdf());
  const page = source.getPage(0);
  const rectangle = source.getForm().getTextField('Applicant').acroField.getWidgets()[0].getRectangle();
  const { x, y, width, height } = rectangle;
  const overlap = source.context.register(source.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [x, y, x + width, y + height] }));
  page.node.Annots().insert(0, overlap);
  const bytes = await save(source);
  const scan = await inspectFixedForm(bytes);
  await assert.rejects(() => fixFormFields(bytes, picked(scan, 'Applicant')), /above another annotation/);
  assert.equal((await fixFormFields(bytes, picked(scan, 'Needs follow-up'))).status, 'ready');
  const stale = await open(bytes);
  const check = stale.getForm().getCheckBox('Needs follow-up');
  check.check();
  check.acroField.getWidgets()[0].dict.set(name('AS'), name('Off'));
  const staleScan = await inspectFixedForm(await save(stale));
  assert.equal(staleScan.fields.find((field) => field.name === 'Needs follow-up').reason, 'appearance');
  const xfa = await open(bytes);
  xfa.getForm().acroForm.dict.set(name('XFA'), xfa.context.register(xfa.context.flateStream('<xfa/>')));
  assert.deepEqual(await inspectFixedForm(await save(xfa)), { status: 'xfa' });
  const signed = await open(bytes);
  const marker = signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 8, 30, 16] }));
  signed.catalog.set(name('Perms'), signed.context.obj({ DocMDP: marker }));
  assert.deepEqual(await fixFormFields(await save(signed), picked(scan, 'Applicant')), { status: 'signed' });
});

function listRows(page) {
  const drawing = Buffer.from(fixedAppearance(page)).toString('ascii');
  const operators = [...contentOperations(drawing)];
  const rows = [];
  const fills = [];
  for (const [index, operation] of operators.entries()) {
    const { value, operands } = operation;
    if (value === 'Tj') {
      const { at, end } = operands[0];
      const text = Buffer.from(drawing.slice(at + 1, end - 1), 'hex').toString('latin1');
      rows.push({ text, y: Number(operators[index - 1].operands[5].value) });
    } else if (value === 'rg' && operands.map(({ value }) => Number(value)).join(',') === [153 / 255, 193 / 255, 218 / 255].join(',')) {
      const position = operators.slice(index + 1).find(({ value }) => value === 'cm');
      fills.push(Number(position.operands[5].value));
    }
  }
  return { labels: rows.map(({ text }) => text), selected: fills.map((y) => rows.findIndex((row) => Math.abs(row.y - y) < 3)) };
}

test('rebuilds a coded list by native index and copies the valid linked appearance bytes unchanged', async () => {
  const labels = ['Hold', 'Pressure release', 'Visual inspection', 'Verify lockout'];
  const bytes = await fixedListPdf(labels, { selected: [1, 3], linked: true });
  const source = await open(bytes);
  const sibling = source.getForm().getOptionList('Approved operations').acroField.getWidgets()[1].getNormalAppearance();
  const original = source.context.lookup(sibling, PDFRawStream).getContents();
  const scan = await inspectFixedForm(bytes);
  assert.equal(scan.fields[0].value, 'Pressure release, Verify lockout');
  const result = await fixFormFields(bytes, picked(scan, 'Approved operations'));
  assert.deepEqual([result.fixed, result.painted, result.remaining], [1, 2, 1]);
  const output = await open(result.bytes);
  assert.deepEqual(listRows(output.getPage(0)), { labels, selected: [1, 3] });
  assert.deepEqual(listRows(output.getPage(1)), { labels, selected: [1, 3] });
  assert.deepEqual(output.context.lookup(sibling, PDFRawStream).getContents(), original);
  assert.equal(output.getForm().getFieldMaybe('Approved operations'), undefined);
  assert.equal(output.getForm().getTextField('Editable ID').getText(), '00074');
});

test('uses the exact indexed duplicate and highlights each wrapped segment from the stored top row', async () => {
  const labels = ['Hidden first choice', 'Release', 'Release', 'Hold'];
  const exact = await fixedListPdf(labels, { selected: [2], codes: ['H', 'R', 'R', 'W'], top: 1 });
  const listed = await inspectFixedForm(exact);
  const fixed = await fixFormFields(exact, picked(listed, 'Approved operations'));
  assert.deepEqual(listRows((await open(fixed.bytes)).getPage(0)), { labels: labels.slice(1), selected: [1] });

  const label = 'Confirm release pressure before opening the inlet valve';
  const wrapped = await fixedListPdf(['Skip', 'Leave clear', label, 'Keep open'],
    { selected: [2], indices: null, top: 1, width: 110, height: 124 });
  const scan = await inspectFixedForm(wrapped);
  const output = await fixFormFields(wrapped, picked(scan, 'Approved operations'));
  const { labels: lines, selected } = listRows((await open(output.bytes)).getPage(0));
  assert.equal(lines[0], 'Leave clear');
  assert.equal(lines.at(-1), 'Keep open');
  assert(selected.length > 1);
  assert.deepEqual(selected, Array.from({ length: lines.length - 2 }, (_, index) => index + 1));
  assert.equal(selected.map((index) => lines[index]).join(' '), label);
});

test('keeps unverifiable choice rows editable and refuses to fix a selected choice outside the available geometry', async () => {
  const labels = ['Hold', 'Release', 'Inspect'];
  for (const selection of [{ selected: [1], indices: [0] }, { selected: [1], indices: null, codes: ['A', 'A', 'B'] },
    { selected: [1], top: 2 }, { selected: [0, 1], indices: [1, 0] }]) {
    const source = await fixedListPdf(labels, selection);
    const scan = await inspectFixedForm(source);
    assert.equal(scan.fields[0].reason, 'appearance');
    await assert.rejects(() => fixFormFields(source, picked(scan, 'Approved operations')), /supported page appearance/u);
    const partial = await fixFormFields(source, picked(scan, 'Editable ID'));
    assert.deepEqual([partial.fixed, partial.remaining], [1, 1]);
    const kept = (await open(partial.bytes)).getForm().getOptionList('Approved operations');
    assert.deepEqual(kept.getSelected(), selection.selected.map((index) => selection.codes?.[index] ?? 'C' + index));
    assert.deepEqual(kept.getOptions(), labels);
  }

  const source = await fixedListPdf(labels, { selected: [2], height: 38 });
  const scan = await inspectFixedForm(source);
  await assert.rejects(() => fixFormFields(source, picked(scan, 'Approved operations')), /supported page appearance/u);
});

test('keeps the established field summary when inconsistent indexes still have a valid stored appearance', async () => {
  const labels = ['Hold', 'Release', 'Inspect'];
  const source = await fixedListPdf(labels, { selected: [1], indices: [0], missing: false });
  const original = await open(source);
  const appearance = original.getForm().getOptionList('Approved operations').acroField.getWidgets()[0].getNormalAppearance();
  const scan = await inspectFixedForm(source);
  assert.equal(scan.fields[0].value, 'Release');
  assert.equal(scan.fields[0].filled, true);
  assert.equal(scan.fields[0].reason, undefined);
  assert.equal(scan.fields[0].regenerate, false);
  const output = await fixFormFields(source, picked(scan, 'Approved operations'));
  const fixed = await open(output.bytes);
  assert.deepEqual(listRows(fixed.getPage(0)), { labels, selected: [1] });
  assert.deepEqual(fixed.context.lookup(appearance, PDFRawStream).getContents(),
    original.context.lookup(appearance, PDFRawStream).getContents());
});

test('keeps a whole field when any widget prints without appearing on screen', async () => {
  const source = await PDFDocument.create();
  const form = source.getForm();
  const first = source.addPage();
  const second = source.addPage();
  const reference = form.createTextField('Reference');
  reference.setText('Dispatch 31');
  reference.addToPage(first);
  reference.addToPage(second);
  reference.acroField.getWidgets()[1].setFlags(36); // Print and NoView
  for (const flags of [0, 32, 38]) {
    const field = form.createTextField('Control ' + flags);
    field.setText('OK');
    field.addToPage(first, { x: 150, y: 150 + flags * 7 });
    field.acroField.getWidgets()[0].setFlags(flags);
  }
  const bytes = await source.save();
  const scan = await inspectFixedForm(bytes);
  assert.deepEqual(scan.fields.map(({ reason, hidden, screenOnly }) => [reason, hidden, screenOnly]), [
    ['print-only', 1, 0], [undefined, 0, 1], [undefined, 1, 0], [undefined, 1, 0],
  ]);
  await assert.rejects(fixFormFields(bytes, picked(scan, 'Reference')), /supported page appearance/);
  const fixed = await fixFormFields(bytes, picked(scan, 'Control 0', 'Control 32', 'Control 38'));
  assert.deepEqual([fixed.fixed, fixed.remaining, fixed.painted], [3, 1, 1]);
  const kept = (await open(fixed.bytes)).getForm().getTextField('Reference');
  assert.equal(kept.getText(), 'Dispatch 31');
  assert.deepEqual(kept.acroField.getWidgets().map((w) => w.getFlags()), [4, 36]);
});

test('does not move fixed fields behind earlier print-only annotations', async () => {
  const source = await open(await fillableWorkOrderPdf());
  const field = source.getForm().getTextField('Applicant');
  const rect = field.acroField.getWidgets()[0].dict.get(name('Rect'));
  const mark = source.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: rect, F: 36 });
  source.getPage(0).node.Annots().insert(0, source.context.register(mark));
  for (const flags of [36, 38, 32]) {
    mark.set(name('F'), source.context.obj(flags));
    const bytes = await save(source);
    const scan = await inspectFixedForm(bytes);
    const fixed = fixFormFields(bytes, picked(scan, 'Applicant'));
    if (flags === 36) await assert.rejects(fixed, /above another annotation/);
    else assert.equal((await fixed).status, 'ready');
  }
});

const wrappedText = (value) => PDFHexString.of(PDFHexString.fromText(value).asString().replace(/.{7}/gu, '$& \n'));

test('reads spaced hexadecimal field names and rebuilds the same text, size and color as compact strings', async () => {
  const bytes = await staleFormAppearancePdf({ alignment: 'parent' });
  const source = await open(bytes);
  const model = source.getForm().getTextField('Group.Dispatch code').acroField;
  model.getParent().dict.set(name('T'), wrappedText('Group'));
  model.dict.set(name('T'), wrappedText('Dispatch code'));
  model.dict.set(name('TU'), wrappedText('Référence'));
  model.dict.set(name('V'), wrappedText('APPROVED-042'));
  const style = Buffer.from(model.getDefaultAppearance()).toString('hex');
  model.dict.set(name('DA'), PDFHexString.of(style.replace(/.{5}/gu, '$&\t')));
  const spaced = await save(source);
  const scan = await inspectFixedForm(spaced);
  const field = scan.fields.find(({ id }) => id === String(model.ref));
  assert.deepEqual([field.name, field.label, field.value], ['Group.Dispatch code', 'Référence', 'APPROVED-042']);
  const render = async (input) => fixedAppearance((await open((await fixFormFields(input, [field.id])).bytes)).getPage(0));
  assert.deepEqual(await render(spaced), await render(bytes));
});

test('keeps a calculation input with a line-wrapped field name editable', async () => {
  const source = await open(await calculatedFormPdf({ order: 'absent' }));
  const units = source.getForm().getTextField('Units').acroField;
  units.dict.set(name('T'), wrappedText('Units'));
  const result = await fixFormFields(await save(source), [String(units.ref)]);
  assert.equal(result.status, 'calculation-dependency');
});

const utf8Text = (value) => PDFHexString.of(Buffer.from('\uFEFF' + value).toString('hex').replace(/.{7}/gu, '$&\n'));

test('decodes UTF-8 field text only in PDF 2.0 and rebuilds the same appearance as UTF-16', async () => {
  const source = await open(await staleFormAppearancePdf({ alignment: 'parent' }));
  const model = source.getForm().getTextField('Group.Dispatch code').acroField;
  const retained = source.getForm().getTextField('Retained ID').acroField;
  const render = async (bytes) => open((await fixFormFields(bytes, [String(model.ref)])).bytes);
  model.dict.set(name('V'), PDFHexString.fromText('Café 417'));
  const control = await render(await save(source));
  model.getParent().dict.set(name('T'), utf8Text('Group'));
  model.dict.set(name('T'), utf8Text('Dispatch code'));
  model.dict.set(name('TU'), utf8Text('Référence'));
  model.dict.set(name('V'), PDFString.of('\\357\\273\\277Caf\\303\\251 417'));
  retained.dict.set(name('V'), utf8Text('Editable'));
  const preview = async (bytes) => (await inspectFixedForm(bytes)).fields.find(({ id }) => id === String(model.ref));
  assert.equal((await preview(await save(source))).value, 'ï»¿CafÃ© 417');
  source.catalog.set(name('Version'), name('2.0'));
  const bytes = await save(source);
  const field = await preview(bytes);
  assert.deepEqual([field.name, field.label, field.value], ['Group.Dispatch code', 'Référence', 'Café 417']);
  const fixed = await render(bytes);
  assert.deepEqual(fixedAppearance(fixed.getPage(0)), fixedAppearance(control.getPage(0)));
  assert.equal(fixed.getForm().getTextField('Retained ID').acroField.V().asString(), retained.V().asString());
});

test('protects a calculation input named in UTF-8 in a PDF 2.0 header document', async () => {
  const source = await open(await calculatedFormPdf({ order: 'absent' }));
  const units = source.getForm().getTextField('Units').acroField;
  units.dict.set(name('T'), utf8Text('Units'));
  const bytes = await save(source);
  bytes.set(Buffer.from('%PDF-2.0'));
  const result = await fixFormFields(bytes, [String(units.ref)]);
  assert.equal(result.status, 'calculation-dependency');
  assert.equal((await inspectFixedForm(bytes)).calculationDependencies.length, 2);
});

async function checkChoiceText(text, version) {
  const source = await open(await fillableWorkOrderPdf());
  source.catalog.set(name('Version'), name(version));
  const form = source.getForm();
  const dropdown = form.getDropdown('Processing').acroField;
  dropdown.setOptions([{ value: PDFString.of('REF7'), display: PDFString.of('Hold') },
    { value: PDFString.of('REF 7'), display: text('Ready to ship') }]);
  dropdown.dict.set(name('V'), text('REF 7'));
  form.getRadioGroup('Site access').acroField.Opt().set(0, text('Public'));
  const scan = await inspectFixedForm(await save(source));
  assert.equal(scan.fields.find(({ name }) => name === 'Processing').value, 'Ready to ship');
  assert.equal(scan.fields.find(({ name }) => name === 'Site access').value, 'Public');

  const labels = ['Review', 'Ready to ship'];
  const list = await open(await fixedListPdf(labels, { selected: [1], codes: ['REF7', 'REF 7'] }));
  list.catalog.set(name('Version'), name(version));
  const model = list.getForm().getOptionList('Approved operations').acroField;
  model.dict.set(name('V'), text('REF 7'));
  model.Opt().lookup(1).set(1, text(labels[1]));
  const bytes = await save(list);
  const [field] = (await inspectFixedForm(bytes)).fields;
  assert.equal(field.reason, undefined);
  assert.equal(field.value, labels[1]);
  const fixed = await fixFormFields(bytes, [field.id]);
  assert.deepEqual(listRows((await open(fixed.bytes)).getPage(0)), { labels, selected: [1] });
}

test('matches wrapped choice codes without removing spaces from their values or labels', () => checkChoiceText(wrappedText, '1.7'));
test('matches PDF 2.0 UTF-8 choice codes to legacy exports and labels', () => checkChoiceText(utf8Text, '2.0'));
