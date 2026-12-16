import {
  PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts,
  beginText, concatTransformationMatrix, degrees, drawObject, endMarkedContent, endText,
  popGraphicsState, pushGraphicsState, rgb, setFontAndSize, setTextMatrix, showText,
} from 'pdf-lib';

const name = PDFName.of;

function addScan(pdf, page, kind) {
  const width = 425, height = 590;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const paper = 246 - Math.floor(x / 110) - Math.floor(y / 170);
    const edge = kind !== 'clean' && (x < 2 || (x - 11) ** 2 + (y - 180) ** 2 < 6 ** 2);
    const stroke = kind === 'marked' && x >= 305 && x < 343 && Math.abs(y - 542 - 4 * Math.sin(x / 3)) < 1.6;
    pixels[y * width + x] = stroke ? 232 : edge ? 98 : paper;
  }
  const { context } = pdf;
  const image = context.register(context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
  }));
  const ref = page.node.newXObject('DuplexScan', image);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(510, 0, 0, 708, 0, 0), drawObject(ref), popGraphicsState());
}

export async function duplexBlankPdf() {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheets = Array.from({ length: 14 }, () => pdf.addPage([510, 708]));
  const [cover, blank, footer, linkOnly, register, edgeScan, markedScan, separator, cleanScan, readingSeparator, clipOnly, drawing, actionTarget, printOnly] = sheets;
  blank.node.set(name('Trans'), context.obj({}));
  blank.node.set(name('AA'), context.register(context.obj({})));
  const blankFont = blank.node.newFontDictionary(font.name, font.ref);
  blank.node.addContentStream(context.register(context.flateStream(`BT ${blankFont} 12 Tf 14.4 TL ET\n`)));
  cover.drawText('Duplex inspection packet', { x: 60, y: 650, size: 22, font });
  cover.drawText('Open the register', { x: 60, y: 583, size: 12, font });
  cover.drawText('Open the reserved separator', { x: 60, y: 546, size: 12, font });
  footer.drawText('Pale separator 003', { x: 22, y: 16, size: 8, font, color: rgb(.90, .90, .90) });
  register.setCropBox(12, 24, 476, 656);
  register.setRotation(degrees(270));
  register.node.set(name('UserUnit'), context.obj(1.25));
  const field = pdf.getForm().createTextField('Register ID');
  field.setText('003021');
  field.addToPage(cover, { x: 60, y: 613, width: 134, height: 22, font });
  field.addToPage(register, { x: 365, y: 580, width: 134, height: 23, rotate: degrees(270), font });
  field.setFontSize(12);

  const root = context.nextRef();
  const heading = context.register(context.obj({ Type: 'StructElem', S: 'H1', P: root, Pg: register.ref, K: 0 }));
  const empty = context.register(context.obj({ Type: 'StructElem', S: 'P', P: root, Pg: readingSeparator.ref, K: 0 }));
  const parents = context.register(context.obj({ Nums: [0, [heading], 1, [empty]] }));
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: [heading, empty], ParentTree: parents, ParentTreeNextKey: 2 }));
  catalog.set(name('StructTreeRoot'), root);
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  register.node.set(name('StructParents'), context.obj(0));
  readingSeparator.node.set(name('StructParents'), context.obj(1));
  const tagged = (role) => PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: 0 })]);
  const fontName = register.node.newFontDictionary(font.name, font.ref);
  register.pushOperators(tagged('H1'), beginText(), setFontAndSize(fontName, 19), setTextMatrix(0, -1, 1, 0, 400, 585),
    showText(font.encodeText('Inspection register')), endText(), endMarkedContent());
  readingSeparator.pushOperators(tagged('P'), endMarkedContent());

  addScan(pdf, edgeScan, 'edge');
  addScan(pdf, markedScan, 'marked');
  addScan(pdf, cleanScan, 'clean');
  clipOnly.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 0, 0), popGraphicsState());
  drawing.drawRectangle({ x: 18, y: 18, width: 2, height: 2, color: rgb(.96, .96, .96) });

  const registerView = context.register(context.obj([register.ref, name('XYZ'), 400, 585, 1.25]));
  catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of('register'), registerView] } }));
  const outline = context.nextRef();
  const item = context.register(context.obj({ Title: PDFString.of('Inspection register'), Parent: outline, Dest: registerView }));
  context.assign(outline, context.obj({ Type: 'Outlines', Count: 1, First: item, Last: item }));
  catalog.set(name('Outlines'), outline);
  catalog.set(name('PageLabels'), context.obj({ Nums: [0, { S: 'r' }, 2, { S: 'D', P: PDFString.of('A-'), St: 7 },
    7, { P: PDFString.of('Reserve') }, 8, { S: 'D', P: PDFString.of('B-'), St: 2 }] }));
  const annotate = (page, options) => page.node.addAnnot(context.register(context.obj({ Type: 'Annot', ...options })));
  const link = (page, width, y, title, action) => annotate(page, { Subtype: 'Link', Rect: [60, y, width, y + 18],
    Contents: PDFString.of(title), Border: [0, 0, 0], ...action });
  link(cover, 195, 580, 'Open the register', { Dest: PDFString.of('register') });
  link(cover, 250, 543, 'Open the reserved separator', { Dest: [separator.ref, name('Fit')] });
  link(linkOnly, 175, 595, 'Return to cover', { Dest: [cover.ref, name('Fit')], F: 36 });
  link(cover, 170, 480, 'Linked supplement', { A: { S: 'GoTo', D: [register.ref, name('Fit')],
    Next: [{ S: 'GoTo', D: [actionTarget.ref, name('Fit')] }] } });
  annotate(printOnly, { Subtype: 'Square', Rect: [40, 47, 57, 65], F: 36, C: [0, 0, 0] });
  return pdf.save();
}
