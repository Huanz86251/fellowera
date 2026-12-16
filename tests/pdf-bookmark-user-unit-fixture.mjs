import { PDFDocument, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { inheritedPageTreePdf } from './pdf-page-reorder-fixture.mjs';

const key = PDFName.of;
export const bookmarkControlTitle = 'Original station reference';
export const bookmarkCapturedTitle = 'Meter inspection view';

export async function bookmarkUserUnitPdf(unit = 1.25) {
  const base = await inheritedPageTreePdf({ useObjectStreams: false, rotatedParent: true });
  const pdf = await PDFDocument.load(base, { updateMetadata: false });
  const date = new Date('2026-01-18T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const [first, second] = pdf.getPages();
  second.node.set(key('UserUnit'), PDFNumber.of(unit));
  const { context } = pdf;
  const outline = context.nextRef();
  const item = context.register(context.obj({
    Title: PDFString.of(bookmarkControlTitle), Parent: outline, Dest: [first.ref, 'Fit'],
  }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  pdf.catalog.set(key('Outlines'), outline);
  await pdf.attach(Uint8Array.of(2, 6, 12, 71), 'meter-readings.bin', { creationDate: date, modificationDate: date });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
