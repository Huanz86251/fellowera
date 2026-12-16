import { PDFDocument, PDFName, PDFString, StandardFonts, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb } from 'pdf-lib';

export const clippedSourceText = 'Old order 17';
export const clippedReplacementText = 'New order 42';
export const clippedRunRect = [66, 392, 51, 15];
const name = PDFName.of;
const text = PDFString.of;
const date = new Date('2025-03-07T12:00:00Z');

export async function clippedReplacementPdf({ clipped = true, wording = clippedSourceText, bounds = clippedRunRect, size = 16, panel = true } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = pdf;
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const first = pdf.addPage([420, 530]);
  const second = pdf.addPage([440, 530]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  first.drawText('Service run layout', { x: 44, y: 460, size: 20, font });
  if (panel) first.drawRectangle({ x: 62, y: 380, width: 93, height: 38, color: rgb(.91, .93, .96) });
  if (clipped) first.pushOperators(pushGraphicsState(), rectangle(...bounds), clip(), endPath());
  first.drawText(wording, { x: 66, y: 397, size, font, color: rgb(0, .22, .5) });
  if (clipped) first.pushOperators(popGraphicsState());
  first.drawText('Link controls remain', { x: 66, y: 332, size: 13, font });
  first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: first.ref,
    Rect: [65, 328, 200, 345], Border: [0, 0, 0], Contents: text('Retained manual link'),
    A: { S: 'URI', URI: text('https://example.invalid/manual') } })));
  first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Text', P: first.ref,
    Rect: [300, 389, 318, 407], Contents: text('Control note outside the text clip'), NM: text('kept-note'), F: 4, Name: 'Note' })));
  second.drawText('Assembly detail page', { x: 64, y: 472, size: 22, font });
  const field = pdf.getForm().createTextField('Retained ID');
  field.setText('QR-442');
  field.addToPage(second, { x: 55, y: 184, width: 165, height: 26, font });
  const outline = context.nextRef();
  const bookmark = context.register(context.obj({ Title: text('Assembly detail bookmark'), Parent: outline, Dest: [second.ref, 'Fit'] }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: bookmark, Last: bookmark, Count: 1 }));
  catalog.set(name('Outlines'), outline);
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: true });
}
