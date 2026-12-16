import { degrees, PDFDocument, PDFName, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { annotationEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { splitChaptersPdf } from './pdf-page-extract-fixture.mjs';
import { insertionLinkFixture } from './pdf-page-insertion-links-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;

export async function replacementTargetPdf() {
  const pdf = await PDFDocument.load(await splitChaptersPdf());
  const { context } = pdf, [first, second] = pdf.getPages();
  first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [24, 255, 210, 280], Contents: PDFString.of('Go to the guide page'),
    Dest: [second.ref, name('Fit')], Border: [0, 0, 0],
  })));
  second.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Text', P: second.ref, Rect: [325, 232, 346, 255], Contents: PDFString.of('Keep this reviewer note'),
    C: [0.73, 0.80, 0.65], F: 4,
  })));
  return pdf.save();
}

export async function replacementArtworkPdf({ pages = 2 } = {}) {
  const pdf = await PDFDocument.create(), { context } = pdf;
  const first = pdf.addPage([440, 320]);
  first.setMediaBox(-55, -22, 440, 320);
  first.setCropBox(-20, 24, 370, 240);
  first.setRotation(degrees(90));
  first.drawRectangle({ x: -55, y: -22, width: 440, height: 320, color: rgb(1, 0, 1) });
  first.drawRectangle({ x: -20, y: 24, width: 370, height: 240, color: rgb(0.86, 0.95, 0.89) });
  first.drawText('Approved service notice', { x: 310, y: 43, size: 16, rotate: degrees(90) });
  first.drawText('Rotated crop and revised layout', { x: 284, y: 43, size: 12, rotate: degrees(90) });
  first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [30, 35, 150, 51], Contents: PDFString.of('Source-only link'),
    A: { S: 'URI', URI: PDFString.of('https://example.com/source-only') },
  })));
  if (pages > 1) {
    const second = pdf.addPage([480, 350]);
    second.drawRectangle({ x: 25, y: 252, width: 430, height: 60, color: rgb(0.88, 0.93, 0.98) });
    second.drawText('Approved guide revision', { x: 40, y: 278, size: 21 });
    second.drawText('Revision C', { x: 40, y: 228, size: 14 });
    const field = pdf.getForm().createTextField('Source-only field');
    field.addToPage(second, { x: 40, y: 48, width: 180, height: 24 });
    field.setText('Do not import');
  }
  return pdf.save();
}

export const replacementLinkLabel = 'Reference page';
export const replacementLinkValue = 'H-REPLACE-42';

export async function replacementTaggedLinkFixture() {
  const pdf = await PDFDocument.load(await taggedPagesPdf('Original'), { updateMetadata: false });
  const date = new Date('2025-05-01T12:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const { context, catalog } = pdf, [first, second] = pdf.getPages();
  const target = [second.ref, 'XYZ', 32, 414, 1.2];
  const structure = tagValue(catalog, 'StructTreeRoot');
  const section = tagValue(tagValue(structure, 'K'), 'K').lookup(1);
  const link = tagValue(section, 'K').lookup(1);
  const originalLink = annotationEntries(second)[0].dict;
  link.set(name('Alt'), PDFString.of(replacementLinkLabel));
  originalLink.set(name('A'), context.obj({ S: 'GoTo', D: target }));
  originalLink.set(name('P'), second.ref);
  catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of('details'), target] } }));
  catalog.set(name('Dests'), context.obj({ details: [first.ref, 'Fit'] }));
  for (const [index, [label, dest]] of [
    ['Named host details', PDFString.of('details')], ['Direct host details', target], ['Host receipt title', name('details')],
  ].entries()) {
    const y = 360 - index * 32;
    first.drawText(label, { x: 34, y, size: 13 });
    first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [28, y - 4, 195, y + 15],
      NM: PDFString.of(label.toLowerCase().replaceAll(' ', '-')), Contents: PDFString.of(label), Border: [0, 0, 0],
      P: first.ref, Dest: dest })));
  }
  const outline = context.nextRef();
  const bookmark = context.register(context.obj({ Title: PDFString.of('Host reference bookmark'), Parent: outline, Dest: PDFString.of('details') }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: bookmark, Last: bookmark, Count: 1 }));
  catalog.set(name('Outlines'), outline);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const field = pdf.getForm().createTextField('Host reference ID');
  field.setText(replacementLinkValue);
  field.addToPage(second, { x: 45, y: 104, width: 131, height: 30, font });
  return { host: await pdf.save({ useObjectStreams: false }), donor: await insertionLinkFixture({ donor: true }) };
}
