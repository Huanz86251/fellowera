import { PDFDocument, PDFString, StandardFonts } from 'pdf-lib';
import { stockTablePdf } from './pdf-table-fixture.mjs';

export async function inventoryForCorrection(base) {
  const pdf = await PDFDocument.load(await stockTablePdf(base, { returns: 'open-sides' }));
  const page = pdf.getPage(0), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Control copy of 00007', { x: 50, y: 320, font, size: 12 });
  const field = pdf.getForm().createTextField('Control number');
  field.setText('0081');
  field.addToPage(page, { x: 49, y: 235, width: 95, height: 24, font });
  const link = pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [48, 43, 210, 62],
    Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/stock') } });
  page.node.addAnnot(pdf.context.register(link));
  return Buffer.from(await pdf.save());
}
