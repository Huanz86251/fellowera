import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

const name = PDFName.of;

export async function inheritedPageTreePdf({ useObjectStreams = true, rotatedParent = false } = {}) {
  const pdf = await PDFDocument.create();
  const { catalog, context } = pdf;
  const pages = ['A', 'B', 'C', 'D'].map((marker, index) => {
    const page = pdf.addPage(index < 2 ? [320, 440] : [425, 565]);
    page.node.addContentStream(context.register(context.flateStream(`BT /F1 25 Tf 26 386 Td (Sheet ${marker}) Tj ET\n`)));
    return page;
  });
  const [a, b, c, d] = pages;
  const form = pdf.getForm();
  const field = form.createTextField('Account ID');
  field.addToPage(b, { x: 30, y: 280, width: 210, height: 25 });
  field.addToPage(c, { x: 44, y: 220, width: 210, height: 27 });
  field.setText('00072');
  form.updateFieldAppearances();
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [26, 308, 272, 332],
    A: { S: 'GoTo', D: [c.ref, 'Fit'] } }));
  a.node.addAnnot(link);
  const root = catalog.get(name('Pages'));
  const left = context.nextRef();
  const inner = context.nextRef();
  const right = context.nextRef();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const courier = await pdf.embedFont(StandardFonts.Courier);
  context.assign(left, context.obj({ Type: 'Pages', Parent: root, Kids: [a.ref, inner], Count: 2,
    MediaBox: [0, 0, 320, 440], CropBox: [8, 12, 310, 429], Resources: { Font: { F1: helvetica.ref } }, ...(rotatedParent && { Rotate: 90 }) }));
  context.assign(inner, context.obj({ Type: 'Pages', Parent: left, Kids: [b.ref], Count: 1 }));
  context.assign(right, context.obj({ Type: 'Pages', Parent: root, Kids: [c.ref, d.ref], Count: 2,
    MediaBox: [0, 0, 425, 565], CropBox: [13, 15, 413, 541], Resources: { Font: { F1: courier.ref } } }));
  for (const [page, parent] of [[a, left], [b, inner], [c, right], [d, right]]) {
    page.node.setParent(parent);
    for (const key of ['MediaBox', 'CropBox', 'Resources']) page.node.delete(name(key));
  }
  catalog.Pages().set(name('Kids'), context.obj([left, right]));
  catalog.Pages().set(name('Count'), context.obj(pages.length));
  catalog.set(name('OpenAction'), context.obj([b.ref, 'FitH', 397]));
  catalog.set(name('PageLabels'), context.obj({ Nums: Array.from('ABCD', (label, index) => [index, { P: PDFString.of(`Sheet ${label}`) }]).flat() }));
  return pdf.save({ useObjectStreams, updateFieldAppearances: false });
}
