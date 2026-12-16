import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

export const deletedResetField = 'Archive mark';
export const retainedResetField = 'Inspection note';
export const retainedResetValue = 'CURRENT';
export const retainedResetDefault = 'NOTE-DEFAULT';
export const referencedResetButton = 'Reset two by reference';
export const namedResetButton = 'Reset two by name';

export async function resetTargetDeletionPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const [first, second] = [pdf.addPage([448, 530]), pdf.addPage([448, 530])];
  first.drawText('Instrument record', { x: 32, y: 478, size: 18 });
  second.drawText('Retired identification', { x: 32, y: 478, size: 18 });
  const form = pdf.getForm();
  function textField(name, value, reset, page, y) {
    const field = form.createTextField(name);
    field.setText(value);
    field.acroField.dict.set(PDFName.of('DV'), PDFString.of(reset));
    field.addToPage(page, { x: 33, y, width: 164, height: 23 });
    return field;
  }
  const removed = textField(deletedResetField, 'RETIRE', 'ARCHIVE-DEFAULT', second, 355);
  const retained = textField(retainedResetField, retainedResetValue, retainedResetDefault, first, 407);
  const control = textField('Unchanged note', 'KEEP', 'CONTROL-DEFAULT', first, 360);
  const filed = textField('Already filed', 'FILED', 'FILED', first, 313);
  const named = PDFString.of;
  const buttons = [
    [referencedResetButton, [removed.ref, retained.ref], 0],
    [namedResetButton, [named(deletedResetField), named(retainedResetField)], 0, 'mouse-up'],
    ['Reset only archive', [removed.ref], 0],
    ['Reset except archive', [removed.ref], 1],
    ['Reset except archive and notes', [removed.ref, control.ref], 1],
    ['Reset with missing target', [removed.ref, retained.ref, named('Missing field')], 0],
    ['Reset already filed', [filed.ref], 0],
    ['Reset chained', [removed.ref, retained.ref], 0, 'next'],
  ];
  for (const [index, [label, targets, flags, event]] of buttons.entries()) {
    const button = form.createButton(label);
    button.addToPage(label, first, { x: 33 + index % 2 * 200, y: 245 - Math.floor(index / 2) * 45, width: 176, height: 29 });
    const action = pdf.context.obj({ S: 'ResetForm', Fields: targets, Flags: flags,
      ...(event === 'next' && { Next: { S: 'Named', N: 'NextPage' } }) });
    const widget = button.acroField.getWidgets()[0].dict;
    if (event === 'mouse-up') widget.set(PDFName.of('AA'), pdf.context.obj({ U: action }));
    else widget.set(PDFName.of('A'), action);
  }
  const outline = pdf.context.nextRef();
  const entry = pdf.context.register(pdf.context.obj({ Title: named('Keep this destination'), Parent: outline,
    Dest: [second.ref, 'Fit'] }));
  pdf.context.assign(outline, pdf.context.obj({ Type: 'Outlines', First: entry, Last: entry, Count: 1 }));
  pdf.catalog.set(PDFName.of('Outlines'), outline);
  await pdf.attach(Uint8Array.from([70, 105, 108, 101, 100, 46]), 'record.txt', { mimeType: 'text/plain' });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
