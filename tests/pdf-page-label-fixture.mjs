import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { splitChaptersPdf } from './pdf-page-extract-fixture.mjs';

export async function navigationPacketPdf() {
  const pdf = await PDFDocument.load(await splitChaptersPdf());
  const { context } = pdf;
  pdf.catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [
    0, { S: 'r' }, 2, { S: 'D' }, 4, { P: PDFString.of('Divider') },
    5, { P: PDFString.of('Divider') }, 6, { S: 'D', P: PDFString.of('A-') },
  ] }));
  return pdf.save();
}

export async function multilingualLabelPdf() {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 7; index++) pdf.addPage();
  const { context } = pdf;
  pdf.catalog.set(PDFName.of('Version'), PDFName.of('2.0'));
  pdf.catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [
    0, { S: 'A', St: 25 }, 4, { P: PDFHexString.of('FEFF 0664'), St: 4 },
    5, { P: PDFHexString.of('EFBBBF E7AB A0') }, 6, { S: 'D', P: PDFString.of(' Long prefix - '), St: 19 },
  ] }));
  return pdf.save();
}
