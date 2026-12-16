import {
  PDFDocument, PDFName, PDFString, StandardFonts, concatTransformationMatrix, degrees, drawObject,
  popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';

const name = PDFName.of;

function addScan(pdf, page) {
  const width = 420, height = 300;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const paper = 244 - Math.floor(x / 90) - Math.floor(y / 90);
    const letters = x >= 95 && x <= 280 && y >= 65 && y <= 218 && y % 17 < 4 && x % 15 < 11;
    const stamp = x >= 305 && x < 323 && y >= 247 && y < 255;
    const dust = x === 13 && y === 26;
    const pixel = (y * width + x) * 3;
    data.set(letters ? [60, 61, 62] : stamp ? [230, 219, 207] : dust ? [76, 76, 76] : [paper, paper, paper], pixel);
  }
  const { context } = pdf;
  const image = context.register(context.flateStream(data, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  const key = page.node.newXObject('Scan', image);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, 0, 0), drawObject(key), popGraphicsState());
}

export async function variedMarginPdf() {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const left = pdf.addPage([564, 752]);
  const right = pdf.addPage([670, 480]);
  const rotated = pdf.addPage([500, 700]);
  const links = pdf.addPage([500, 650]);
  const scan = pdf.addPage([420, 300]);
  const pale = rgb(.86, .86, .86);
  left.drawText('Left column gate 014', { x: 86, y: 569, size: 22, font });
  left.drawText('Pale footer on the left', { x: 318, y: 25, size: 11, font, color: pale });
  right.drawText('Right column gate 028', { x: 332, y: 344, size: 21, font });
  right.drawText('Pale footer on the right', { x: 42, y: 35, size: 11, font, color: pale });
  const thumbnail = context.register(context.flateStream(new Uint8Array([120, 130, 120]), {
    Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  for (const page of [left, right]) page.node.set(name('Thumb'), thumbnail);
  rotated.setRotation(degrees(90));
  rotated.setCropBox(21, 35, 455, 631);
  rotated.setTrimBox(27, 42, 437, 612);
  rotated.node.set(name('UserUnit'), context.obj(1.25));
  rotated.drawText('Rotated dispatch slip', { x: 360, y: 164, rotate: degrees(90), size: 22, font });
  const field = pdf.getForm().createTextField('Dispatch reference');
  field.setText('000362');
  field.addToPage(left, { x: 92, y: 436, width: 134, height: 28, font });
  field.addToPage(rotated, { x: 97, y: 497, width: 140, height: 29, rotate: degrees(90), font });
  field.setFontSize(12);

  const target = context.register(context.obj([rotated.ref, name('XYZ'), 360, 164, 1.25]));
  catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of('dispatch'), target] } }));
  const outline = context.nextRef();
  const bookmark = context.register(context.obj({ Title: PDFString.of('Dispatch slip'), Parent: outline, Dest: target }));
  context.assign(outline, context.obj({ Type: 'Outlines', Count: 1, First: bookmark, Last: bookmark }));
  catalog.set(name('Outlines'), outline);
  left.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [84, 510, 259, 542],
    Contents: PDFString.of('Go to dispatch slip'), Border: [0, 0, 1], Dest: PDFString.of('dispatch') })));
  links.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [21, 41, 126, 57],
    Contents: PDFString.of('Go to page one'), Border: [0, 0, 1], Dest: [left.ref, name('Fit')] })));
  addScan(pdf, scan);
  return pdf.save();
}

function setMarginLayers(pdf, page, paperArtwork, screenArtwork) {
  const { context } = pdf;
  const seal = context.register(context.obj({ Type: name('OCG'), Name: PDFString.of('Printed approval seal'),
    Usage: { View: { ViewState: name('OFF') }, Print: { PrintState: name('ON') } } }));
  const flag = context.register(context.obj({ Type: name('OCG'), Name: PDFString.of('Screen review flag'),
    Usage: { View: { ViewState: name('ON') }, Print: { PrintState: name('OFF') } } }));
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [seal, flag], D: { BaseState: name('ON'), Order: [seal, flag], AS: [
    { Event: name('View'), Category: [name('View')], OCGs: [seal, flag] },
    { Event: name('Print'), Category: [name('Print')], OCGs: [seal, flag] },
  ] } }));
  page.node.Resources().set(name('Properties'), context.obj({ Paper: seal, Screen: flag }));
  page.node.addContentStream(context.register(context.flateStream([
    '/OC /Paper BDC q ' + paperArtwork + ' Q EMC',
    '/OC /Screen BDC q ' + screenArtwork + ' Q EMC',
  ].join('\n'))));
}

export async function printableMarginPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([420, 360]);
  page.drawText('Warehouse dispatch', { x: 128, y: 228, size: 17 });
  page.drawRectangle({ x: 122, y: 151, width: 180, height: 65, color: rgb(.15, .28, .45) });
  setMarginLayers(pdf, page, '0.91 0.04 0.18 rg 333 27 41 28 re f', '0.04 0.68 0.15 rg 57 273 29 23 re f');
  return pdf.save({ updateFieldAppearances: false });
}

export async function sparsePrintableMarginPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([420, 360]);
  const adjacent = pdf.addPage([420, 360]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  adjacent.setRotation(degrees(270));
  adjacent.setCropBox(18, 27, 376, 312);
  adjacent.drawText('Control page 72', { x: 90, y: 193, size: 15, font });
  adjacent.drawRectangle({ x: 82, y: 113, width: 171, height: 69, color: rgb(.16, .25, .35) });
  const reference = pdf.getForm().createTextField('Unrelated reference');
  reference.setText('00072');
  reference.addToPage(adjacent, { x: 90, y: 70, width: 143, height: 23, font });
  const dots = Array.from({ length: 31 }, (_, index) => (312 + index * 3) + ' 37 0.82 0.82 re').join(' ');
  setMarginLayers(pdf, page, '0.91 0.04 0.18 rg ' + dots + ' f', '0.11 0.3 0.68 rg 102 138 147 94 re f');
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
