import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

const name = PDFName.of;
const text = PDFString.of;
const epoch = new Date('2025-05-01T12:00:00Z');
export const insertionLinkUri = 'https://example.invalid/technical-guide';
export const insertionHostPages = ['Host receipt', 'Host administrative details'];
export const insertionDonorPages = ['Donor index', 'Donor omitted draft', 'Donor technical details'];

export async function insertionLinkFixture({ donor = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = pdf;
  pdf.setCreationDate(epoch);
  pdf.setModificationDate(epoch);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = (donor ? insertionDonorPages : insertionHostPages).map((title) => {
    const page = pdf.addPage([420, 530]);
    page.drawText(title, { x: 44, y: 477, size: 24, font });
    return page;
  });
  const last = pages.at(-1);
  const details = [last.ref, 'XYZ', 45, 470, 1.2];
  const omitted = [pages[1].ref, 'Fit'];
  catalog.set(name('Names'), context.obj({ Dests: { Names: [text('details'), details, ...(donor ? [text('omitted'), omitted] : [])] } }));
  catalog.set(name('Dests'), context.obj({ details: donor ? details : [pages[0].ref, 'Fit'] }));
  const links = donor ? [
    ['Named donor details', { Dest: text('details') }],
    ['Named donor action', { A: { S: 'GoTo', D: text('details') } }],
    ['Direct donor details', { Dest: details }],
    ['Omitted donor draft', { Dest: text('omitted') }],
    ['Legacy donor details', { Dest: name('details') }],
    ['Technical web guide', { A: { S: 'URI', URI: text(insertionLinkUri) } }],
  ] : [
    ['Named host details', { Dest: text('details') }],
    ['Legacy host receipt', { Dest: name('details') }],
  ];
  for (const [index, [label, action]] of links.entries()) {
    const y = 415 - index * 47;
    pages[0].drawText(label, { x: 48, y, size: 13, font });
    const annotation = context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [42, y - 5, 223, y + 17],
      NM: text(label.toLowerCase().replaceAll(' ', '-')), Contents: text(label), Border: [0, 0, 0], P: pages[0].ref, ...action });
    pages[0].node.addAnnot(context.register(annotation));
  }
  const outline = context.nextRef();
  const bookmark = context.register(context.obj({ Title: text(donor ? 'Donor destination' : 'Host destination'), Parent: outline,
    ...(donor ? { Dest: details } : { Dest: text('details') }) }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: bookmark, Last: bookmark, Count: 1 }));
  catalog.set(name('Outlines'), outline);
  const field = pdf.getForm().createTextField(donor ? 'Donor ID' : 'Host ID');
  field.setText(donor ? 'D-003' : 'H-002');
  field.addToPage(last, { x: 62, y: 105, width: 126, height: 30, font });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: true });
}
