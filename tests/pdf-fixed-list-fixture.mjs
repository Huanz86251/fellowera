import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';

const name = PDFName.of;

export async function fixedListPdf(labels, { selected, codes = labels.map((_, index) => 'C' + index),
  indices = selected, linked = false, missing = true, top, width = 250, height = 94 } = {}) {
  const pdf = await PDFDocument.create();
  const form = pdf.getForm();
  const list = form.createOptionList('Approved operations');
  list.addOptions(labels);
  list.select(selected.map((index) => labels[index]));
  for (let index = 0; index < (linked ? 2 : 1); index++) {
    const page = pdf.addPage([360, 420]);
    page.drawText('Work order ' + (index + 1), { x: 36, y: 324, size: 18 });
    list.addToPage(page, { x: 34, y: 185, width, height });
  }
  list.setFontSize(12);
  const editable = form.createTextField('Editable ID');
  editable.setText('00074');
  editable.addToPage(pdf.getPage(0), { x: 38, y: 121, width: 100, height: 22 });
  form.updateFieldAppearances();
  const { acroField } = list;
  acroField.setOptions(labels.map((label, index) => ({ value: PDFString.of(codes[index]), display: PDFHexString.fromText(label) })));
  const exports = selected.map((index) => PDFString.of(codes[index]));
  acroField.dict.set(name('V'), exports.length === 1 ? exports[0] : pdf.context.obj(exports));
  if (indices !== null) acroField.dict.set(name('I'), pdf.context.obj(indices));
  else acroField.dict.delete(name('I'));
  const first = acroField.getWidgets()[0].dict;
  if (missing) first.delete(name('AP'));
  if (top !== undefined) first.set(name('TI'), pdf.context.obj(top));
  return pdf.save({ updateFieldAppearances: false, useObjectStreams: false });
}
