import { degrees, PDFDocument, PDFName, PDFNumber, PDFString, rgb, StandardFonts } from 'pdf-lib';

export const firstSourceLine = 'North intake stays open through Friday.';
export const secondSourceLine = 'Permit code A17 remains valid.';
export const rotatedSource = 'Rotated permit stays set. Second source line A17.';
export const paragraphDraft = 'North intake closes Monday. Route deliveries through the east service door and ask the dispatch desk to verify shipment 00037 before releasing the gate.';
export const rotatedParagraphDraft = '本次许可 A26。\nKeep the east gate open.\n联系调度台确认编号。';

export async function originalParagraphPdf() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(.07, .23, .18), panel = rgb(.93, .97, .94);
  const [first, second, last] = [pdf.addPage([600, 720]), pdf.addPage([500, 600]), pdf.addPage([600, 720])];
  first.drawRectangle({ x: 42, y: 438, width: 305, height: 208, color: panel });
  for (const [x, y, text, size = 14, font = regular] of [
    [58, 609, 'Shift handover', 21, bold],
    [58, 562, firstSourceLine],
    [376, 562, 'Independent right column.'],
    [58, 544, 'Lock the west gate at 18:00.'],
    [376, 544, 'Control code 00037.'],
    [58, 464, 'Emergency instructions', 15, bold],
    [58, 407, 'Updated by the dispatch desk.', 11],
  ]) first.drawText(text, { x, y, size, font, color: green });
  first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [58, 398, 225, 420], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/handover') } })));
  const field = pdf.getForm().createTextField('Dispatcher');
  field.addToPage(first, { x: 376, y: 407, width: 155, height: 24, font: regular });
  field.setText('Desk A');
  second.setCropBox(22, 34, 451, 530);
  second.setRotation(degrees(90));
  second.node.set(PDFName.of('UserUnit'), PDFNumber.of(1.25));
  second.drawRectangle({ x: 123, y: 76, width: 148, height: 306, color: panel });
  for (const [x, y, text] of [
    [180, 92, 'Rotated intake stays open through Friday.'],
    [180, 405, 'Side column for page two.'],
    [198, 92, 'Lock the north gate at 19:00.'],
    [261, 92, 'Keep the rule and this note.'],
  ]) second.drawText(text, { x, y, size: 14, rotate: degrees(90), font: regular, color: green });
  second.drawLine({ start: { x: 232, y: 82 }, end: { x: 232, y: 363 }, color: green, thickness: .7 });
  last.drawText('Unchanged third page.', { x: 58, y: 562, size: 14, font: regular });
  return pdf.save();
}

export async function originalTextPdf() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const emphasized = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [first, second] = [pdf.addPage([600, 720]), pdf.addPage([500, 600])];
  const green = rgb(.08, .25, .2);
  first.drawRectangle({ x: 42, y: 475, width: 305, height: 126, color: rgb(.92, .96, .93) });
  first.drawText('Service continuity notice', { x: 56, y: 644, font: emphasized, size: 23 });
  const leading = 'North intake stays open';
  first.drawText(leading, { x: 58, y: 562, size: 14, font: regular, color: green });
  first.drawText(' through Friday.', { x: 58 + regular.widthOfTextAtSize(leading, 14), y: 562, size: 14, font: emphasized, color: green });
  first.drawText(secondSourceLine, { x: 58, y: 540, size: 14, font: regular, color: green });
  first.drawText('Next line stays intact.', { x: 58, y: 514, size: 14, font: regular, color: green });
  first.drawText('Adjacent item', { x: 377, y: 562, size: 14, font: emphasized });
  first.drawText('Keep this note intact', { x: 377, y: 540, size: 14, font: regular });
  first.drawText('Do not alter this footer.', { x: 58, y: 425, size: 12, font: regular });
  first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [58, 532, 252, 552], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/permit-info') } })));
  const form = pdf.getForm().createTextField('Filed by');
  form.addToPage(first, { x: 59, y: 310, width: 130, height: 23, font: regular });
  form.setText('Desk A');
  second.setCropBox(22, 34, 451, 530);
  second.setRotation(degrees(90));
  for (const [line, x] of [['Rotated permit stays set.', 104], ['Second source line A17.', 126], ['Adjacent rotation control.', 155]]) {
    second.drawText(line, { x, y: 94, size: 14, rotate: degrees(90), font: regular });
  }
  return pdf.save();
}
