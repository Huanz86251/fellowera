import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';

export const reviewQuote = 'Review amount 420';

export async function reviewProposalPdf({ croppedText = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([480, 620]);
  for (const [caption, y] of [['Reference record', 516], ['Amount under review', 338]]) {
    page.drawText(caption, { x: 68, y, font, size: 13, color: rgb(.22, .28, .26) });
    page.drawText(reviewQuote, { x: 68, y: y - 29, font, size: 21 });
  }
  const rotated = pdf.addPage([480, 620]);
  rotated.setCropBox(24, 31, 414, 545);
  rotated.setRotation(degrees(270));
  rotated.drawText(reviewQuote, { x: 128, y: croppedText ? 118 : 400, font, size: 21, rotate: degrees(270) });
  const field = pdf.getForm().createTextField('Record code');
  field.setText('00420');
  field.addToPage(page, { x: 67, y: 176, width: 130, height: 26, font });
  return pdf.save();
}
