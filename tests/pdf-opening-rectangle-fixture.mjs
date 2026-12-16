import { PDFDocument, PDFName } from 'pdf-lib';
import { bookmarkUserUnitPdf } from './pdf-bookmark-user-unit-fixture.mjs';

export const openingRectangleCases = [
  { label: 'height-limited rotated CropBox and UserUnit 1.25', page: 2, rectangle: [100, 160, 176, 260],
    area: [960, 420], spare: 0, workspace: { width: 1440, height: 760 } },
  { label: 'width-limited upright CropBox', page: 3, rectangle: [110, 310, 268, 422],
    area: [525, 760], spare: 1, workspace: { width: 1024, height: 1100 } },
];

export async function openingRectanglePdf({ page, rectangle }) {
  const pdf = await PDFDocument.load(await bookmarkUserUnitPdf(), { updateMetadata: false });
  pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of('SinglePage'));
  pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseNone'));
  pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.obj([pdf.getPage(page - 1).ref, 'FitR', ...rectangle]));
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
