import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

export async function linkedCopyPdf() {
  const pdf = await PDFDocument.load(await taggedPagesPdf('Copy control', { pageCount: 4 }), { updateMetadata: false });
  const [first, next, third, last] = pdf.getPages();
  const { context, catalog } = pdf;
  const name = PDFName.of;
  third.setRotation(degrees(90));
  third.setCropBox(12, 15, 320, 442);
  catalog.set(name('Dests'), context.obj({ tail: [last.ref, name('Fit')] }));
  const outline = context.nextRef();
  const entry = context.register(context.obj({ Title: PDFString.of('Original tail'), Parent: outline, Dest: [last.ref, name('Fit')] }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: entry, Last: entry, Count: 1 }));
  catalog.set(name('Outlines'), outline);
  function link(page, label, y, target) {
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref,
      Rect: [34, y, 198, y + 20], Contents: PDFString.of(label), Border: [0, 0, 0], ...target })));
  }
  link(first, 'Forward to selected', 302, { Dest: [third.ref, name('Fit')] });
  link(first, 'Named tail', 274, { Dest: name('tail') });
  link(third, 'Back to selected', 302, { A: { S: 'GoTo', D: [first.ref, name('XYZ'), 30, 370, 1] } });
  link(third, 'Next original', 274, { Dest: [next.ref, name('Fit')] });
  const field = pdf.getForm().createTextField('Case ID');
  field.setText('CASE-142');
  for (const page of [first, third]) field.addToPage(page, { x: 32, y: 147, width: 158, height: 24 });
  return pdf.save();
}

export const resetCopyField = 'Case ID';
export const resetCopyValue = 'CASE-142';
export const resetCopyDefault = 'CASE-000';
export const resetCopyNamedButton = 'Reset named case';
export const resetCopyReferenceButton = 'Reset referenced case';

export async function resetCopyPdf({ plain = false } = {}) {
  const name = PDFName.of;
  const pdf = plain ? await PDFDocument.create() : await PDFDocument.load(await linkedCopyPdf(), { updateMetadata: false });
  const epoch = new Date('2025-05-01T12:00:00Z');
  pdf.setCreationDate(epoch);
  pdf.setModificationDate(epoch);
  if (plain) for (let index = 1; index <= 4; index++) {
    pdf.addPage([350, 480]).drawText('Plain copy control page ' + index, { x: 32, y: 414, size: 16 });
  }
  const [first, second, third] = pdf.getPages();
  const form = pdf.getForm();
  const field = plain ? form.createTextField(resetCopyField) : form.getTextField(resetCopyField);
  if (plain) {
    field.setText(resetCopyValue);
    for (const page of [first, third]) field.addToPage(page, { x: 32, y: 147, width: 158, height: 24 });
  }
  field.acroField.dict.set(name('DV'), PDFString.of(resetCopyDefault));
  const occupied = form.createTextField('Case ID_2');
  occupied.setText('KEEP-999');
  occupied.addToPage(second, { x: 32, y: 147, width: 158, height: 24 });
  for (const [index, [label, target]] of [[resetCopyNamedButton, PDFString.of(resetCopyField)], [resetCopyReferenceButton, field.ref]].entries()) {
    const button = form.createButton(label);
    button.addToPage(label, first, { x: 32, y: 98 - index * 39, width: 174, height: 29 });
    button.acroField.getWidgets()[0].dict.set(name('A'), pdf.context.obj({ S: 'ResetForm', Fields: [target], Flags: 0 }));
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

export async function resetImportHostPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const [first, second] = [pdf.addPage([350, 480]), pdf.addPage([350, 480])];
  first.drawText('Original receiving form', { x: 32, y: 414, size: 16 });
  second.drawText('Original receiving notes', { x: 32, y: 414, size: 16 });
  const form = pdf.getForm();
  for (const [page, fieldName, value, defaultValue] of [
    [first, resetCopyField, 'HOST-731', 'HOST-000'],
    [second, 'Case ID_2', 'KEEP-731', 'KEEP-000'],
  ]) {
    const field = form.createTextField(fieldName);
    field.setText(value);
    field.acroField.dict.set(PDFName.of('DV'), PDFString.of(defaultValue));
    field.addToPage(page, { x: 32, y: 147, width: 158, height: 24 });
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
