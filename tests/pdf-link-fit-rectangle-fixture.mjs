import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { bookmarkUserUnitPdf } from './pdf-bookmark-user-unit-fixture.mjs';

const name = PDFName.of;
export const linkTitle = 'Inspect the meter strip';
export const rectangle = [100, 90, 160, 350];
export const pointLinkTitle = 'Focus the sensor note';
export const pointDestination = [75, 377, 4.25];

export async function linkRectanglePdf({ includePoint = false } = {}) {
  const pdf = await PDFDocument.load(await bookmarkUserUnitPdf(), { updateMetadata: false });
  const { context, catalog } = pdf;
  const [first, second, third] = pdf.getPages();
  const anchor = context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', P: first.ref, Rect: [40, 235, 130, 286], Border: [0, 0, 0],
    Contents: PDFString.of(linkTitle), A: { S: 'GoTo', D: [second.ref, 'FitR', ...rectangle] },
  }));
  first.node.addAnnot(anchor);
  if (includePoint) first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', P: first.ref, Rect: [160, 235, 205, 286], Border: [0, 0, 0],
    Contents: PDFString.of(pointLinkTitle), A: { S: 'GoTo', D: [third.ref, 'XYZ', ...pointDestination] },
  })));
  catalog.set(name('PageLayout'), name('TwoPageRight'));
  catalog.set(name('PageMode'), name('UseNone'));
  catalog.set(name('OpenAction'), context.obj([first.ref, 'Fit']));
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
