import { degrees, PDFDocument, PDFName, PDFNumber, PDFString, rgb, StandardFonts } from 'pdf-lib';

export const pdfCode = 'KIT-014';
export const revisedCode = 'KIT-021';
export const firstCodeLine = 'Kit KIT-014 still pending; KIT-014 shipped today';
export const secondCodeLine = 'Warehouse KIT-014 inventory; KIT-014 is linked to row 5';

export async function batchReplacementPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const green = rgb(.08, .28, .18);
  const [first, second, last] = [[612, 792], [540, 640], [612, 792]].map((size) => pdf.addPage(size));
  const line = (page, text, x, y, turn = 0) => page.drawText(text, { x, y, font, size: 14, rotate: degrees(turn), color: green });
  first.drawRectangle({ x: 45, y: 657, width: 510, height: 80, color: rgb(.92, .96, .93) });
  line(first, firstCodeLine, 60, 712);
  line(first, 'Long identifier KIT-0140 and lowercase kit-014 stay', 60, 675);
  line(first, 'The numbers below are not part of the shipping code.', 60, 638);
  const form = pdf.getForm().createTextField('Approval reference');
  form.addToPage(first, { x: 61, y: 567, width: 162, height: 23, font });
  form.setText(pdfCode);

  second.setCropBox(27, 35, 470, 564);
  second.setRotation(degrees(90));
  second.node.set(PDFName.of('UserUnit'), PDFNumber.of(1.25));
  line(second, secondCodeLine, 112, 83, 90);
  line(second, 'Retain this page validation note', 193, 83, 90);
  second.drawLine({ start: { x: 136, y: 82 }, end: { x: 136, y: 524 }, color: green, thickness: .8 });
  second.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [98, 259, 125, 441], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/shipping') } })));
  line(last, 'Archive KIT-014 also appears here', 60, 712);
  return pdf.save();
}
