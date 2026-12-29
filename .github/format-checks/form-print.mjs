import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { PDFDocument, PDFHexString, PDFName, degrees } from 'pdf-lib';
import { fixFormFields, inspectFixedForm } from '../../src/pdf/fixed-form.js';

const pdf = await PDFDocument.create();
const form = pdf.getForm();
const reference = form.createTextField('Reference');
reference.setText('REF-417');
const shipment = form.createTextField('Shipment');
shipment.setText('PORT-49');
for (const angle of [0, 90, 180, 270]) {
  const page = pdf.addPage([280, 176]);
  page.setRotation(degrees(angle));
  for (const [field, y, flags] of [[reference, 109, 36], [shipment, 31, 4]]) {
    field.addToPage(page, { x: 26, y, width: 180, height: 28 });
    field.setFontSize(13);
    field.acroField.getWidgets().at(-1).setFlags(flags);
  }
}
const bytes = await pdf.save();
await writeFile(join(argv[2], 'original.pdf'), bytes);
// Rebuild the first shipment widget from the same strings with legal line wrapping.
const wrap = hex => PDFHexString.of(hex.replace(/.{7}/gu, '$& \n'));
const model = shipment.acroField;
model.getWidgets()[0].dict.delete(PDFName.of('AP'));
model.dict.set(PDFName.of('V'), wrap(model.V().asString()));
model.dict.set(PDFName.of('DA'), wrap(Buffer.from(model.getDefaultAppearance()).toString('hex')));
const pending = await pdf.save({ updateFieldAppearances: false });
const scan = await inspectFixedForm(pending);
assert.equal(scan.fields.find(field => field.name === 'Shipment').regenerate, true);
// Use the same default selection as the dialog. An unchanged input should not pass.
const choice = scan.fields.filter(field => field.filled && !field.reason).map(field => field.id);
const fixed = await fixFormFields(pending, choice);
assert.equal(fixed.status, 'ready');
assert.equal(fixed.painted, 4);
const copy = await PDFDocument.load(fixed.bytes);
const kept = copy.getForm();
assert.equal(kept.getFieldMaybe('Shipment'), undefined);
const field = kept.getTextField('Reference');
assert.equal(field.getText(), 'REF-417');
assert.deepEqual(field.acroField.getWidgets().map(widget => widget.getFlags()), [36, 36, 36, 36]);
await writeFile(join(argv[2], 'fixed.pdf'), fixed.bytes);
