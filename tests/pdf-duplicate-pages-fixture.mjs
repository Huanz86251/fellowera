import {
  PDFDocument, PDFName, PDFString, StandardFonts, TextRenderingMode, beginText, concatTransformationMatrix, degrees,
  drawObject, endText, popGraphicsState, pushGraphicsState, rgb, setFontAndSize, setTextMatrix, setTextRenderingMode, showText,
} from 'pdf-lib';

const name = PDFName.of;

export async function repeatedInspectionPdf() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = Array.from({ length: 13 }, () => pdf.addPage([480, 620]));
  for (const [index, page] of pages.slice(0, 6).entries()) {
    page.drawText('Inspection card 071', { font, size: 24, x: 54, y: 552 });
    page.drawText('Verify the sample and add the correct status.', { font, size: 12, x: 54, y: 507 });
    page.drawRectangle({ x: 58, y: 469, width: 12, height: 12, color: index === 2 ? rgb(.1, .65, .35) : rgb(.7, .16, .22) });
  }
  const hidden = pages[3].node.newFontDictionary(font.name, font.ref);
  pages[3].pushOperators(pushGraphicsState(), beginText(), setFontAndSize(hidden, 10), setTextMatrix(1, 0, 0, 1, 57, 470),
    setTextRenderingMode(TextRenderingMode.Invisible), showText(font.encodeText('OCR CONTROL 00913')), endText(), popGraphicsState());
  const destination = PDFString.of('signature-copy');
  const destinations = context.register(context.obj({ Names: [destination, [pages[5].ref, name('XYZ'), 42, 528, 1.25]] }));
  pdf.catalog.set(name('Names'), context.obj({ Dests: destinations }));
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [52, 498, 354, 528], Border: [0, 0, 0],
    Contents: PDFString.of('Go to signature copy'), F: 32, Dest: destination }));
  pages[4].node.addAnnot(link);
  const outline = context.nextRef();
  const item = context.register(context.obj({ Title: PDFString.of('Signature copy'), Parent: outline, Dest: [pages[5].ref, name('Fit')] }));
  context.assign(outline, context.obj({ Type: 'Outlines', Count: 1, First: item, Last: item }));
  pdf.catalog.set(name('Outlines'), outline);

  for (const [index, page] of pages.slice(6, 8).entries()) {
    const w = 480, h = 620, data = new Uint8Array(w * h).fill(249);
    for (let y = 86; y < 313; y++) for (let x = 94; x < 361; x++) {
      if (y % 31 < 5 && x % 14 < 8) data[y * w + x] = 77;
    }
    for (let y = 535; y < 541; y++) for (let x = 353 + index * 2; x < 370 + index * 2; x++) data[y * w + x] = 153;
    data[10 * w + 8 + index] = 216;
    const image = context.register(context.flateStream(data, {
      Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    const resource = page.node.newXObject('Scan', image);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(480, 0, 0, 620, 0, 0), drawObject(resource), popGraphicsState());
  }

  for (const page of pages.slice(8, 12)) {
    page.setCropBox(36, 42, 409, 530);
    page.setRotation(degrees(270));
    page.node.set(name('UserUnit'), context.obj(1.25));
    page.drawText('Maintenance copy 022', { font, size: 22, x: 59, y: 522 });
    page.drawRectangle({ x: 51, y: 450, width: 320, height: 36, color: rgb(.93, .96, .98) });
  }
  pages[9].node.set(name('Trans'), context.register(context.obj({})));
  pages[10].drawRectangle({ x: 65.5, y: 448.2, width: .7, height: .8, color: rgb(.56, .28, .22) });
  pages[11].setTrimBox(37, 42, 408, 530);
  pages[12].drawText('Editable register', { font, size: 23, x: 45, y: 556 });
  const field = pdf.getForm().createTextField('Register ID');
  field.setText('003021');
  field.addToPage(pages[12], { x: 46, y: 483, width: 162, height: 33, font });
  field.addToPage(pages[12], { x: 46, y: 426, width: 162, height: 33, font });
  pdf.catalog.set(name('PageLabels'), context.obj({
    Nums: [0, { S: 'D', P: PDFString.of('Packet-') }, 5, { P: PDFString.of('Signature') }, 6, { S: 'D', P: PDFString.of('Scan-') },
      8, { S: 'D', P: PDFString.of('R-') }, 12, { P: PDFString.of('Register') }],
  }));
  return pdf.save({ updateFieldAppearances: false });
}
