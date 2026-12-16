import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

const key = PDFName.of;

export async function pageDeletionFormPdf(merged = false, { indirectPages = [] } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = ['A', 'B', 'C'].map((label) => {
    const page = pdf.addPage([420, 520]);
    page.drawText('Synthetic form page ' + label, { x: 42, y: 430, size: 20, font });
    return page;
  });
  const form = pdf.getForm();
  for (const [name, text, indices] of [['kept', 'Alpha', [0]], ['removed', 'Bravo', [1]],
    ['shared', '00303', [1, 2, 1]], ['unplaced', 'Intentional form entry', []]]) {
    const field = form.createTextField(name);
    field.setText(text);
    for (const [placement, index] of indices.entries()) {
      field.addToPage(pages[index], { x: 42, y: name === 'shared' ? 270 - placement * 36 : 360, width: 210, height: 24 });
    }
  }
  form.updateFieldAppearances();
  if (merged) {
    const field = form.getTextField('removed').acroField;
    const children = field.dict.lookup(key('Kids'));
    const widget = children.get(0);
    for (const [name, value] of children.lookup(0).entries()) if (name !== key('Parent')) field.dict.set(name, value);
    field.dict.delete(key('Kids'));
    const annotations = pages[1].node.Annots();
    annotations.set(annotations.asArray().indexOf(widget), field.ref);
    pdf.context.delete(widget);
  }
  pages[0].node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [42, 410, 245, 440], Border: [0, 0, 0], Dest: [pages[1].ref, 'Fit'] })));
  if (indirectPages.length) pages[2].node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text',
    Rect: [50, 458, 72, 480], Contents: PDFString.of('Retained ordinary note') })));
  for (const index of indirectPages) {
    const page = pages[index];
    page.node.set(key('Annots'), pdf.context.register(page.node.Annots()));
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

export async function nestedPageDeletionFormPdf({ merged = false, indirectPages = [1, 2] } = {}) {
  const bytes = await pageDeletionFormPdf(merged, { indirectPages });
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const { context } = pdf;
  const form = pdf.getForm();
  const group = context.nextRef(), section = context.nextRef();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fields = ['kept', 'removed', 'shared'].map((name) => form.getTextField(name));
  const roots = form.acroForm.Fields();
  const acro = form.acroForm.dict;
  acro.set(key('DR'), context.obj({ Font: { Helv: font.ref } }));
  acro.set(key('DA'), PDFString.of('/Helv 12 Tf 0 g'));
  context.assign(group, context.obj({ T: PDFString.of('Dispatch'), FT: 'Tx', Kids: [section] }));
  context.assign(section, context.obj({ T: PDFString.of('Site'), Parent: group, Q: 1,
    DA: PDFString.of('/Helv 12 Tf 0 g'), Kids: fields.map(({ ref }) => ref) }));
  for (const field of fields) {
    roots.remove(roots.indexOf(field.ref));
    field.acroField.dict.set(key('Parent'), section);
    field.acroField.dict.delete(key('FT'));
    field.acroField.dict.delete(key('DA'));
    for (const { dict } of field.acroField.getWidgets()) dict.delete(key('DA'));
  }
  roots.insert(0, group);
  const date = new Date('2026-01-01T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
