import { concatTransformationMatrix, degrees, drawObject, PDFDocument, PDFName, PDFString, popGraphicsState, pushGraphicsState } from 'pdf-lib';

export const splitSizeBoundaryLimit = 3300;

export async function splitSizeBoundaryPdf() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { catalog, context } = pdf;
  const first = pdf.addPage([420, 550]);
  first.drawText('Reviewed sheet A', { x: 40, y: 470, size: 18 });
  for (let index = 0; index < 48; index++) {
    const x = 40 + (index % 8) * 39;
    const y = 430 - Math.floor(index / 8) * 52;
    first.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Text', Rect: [x, y, x + 18, y + 18],
      Contents: PDFString.of(`Review note ${index + 1}. Confirm the recorded clearance on this inspection sheet.`),
      NM: PDFString.of(`Review-${index + 1}`), C: [1, 0.95, 0.2], F: 4,
    })));
  }

  const chapter = pdf.addPage([500, 650]);
  chapter.drawText('Referenced sheet B', { x: 47, y: 530, size: 18 });
  chapter.setCropBox(22, 37, 450, 570);
  chapter.setRotation(degrees(90));
  chapter.node.set(PDFName.of('UserUnit'), context.obj(1.5));
  const field = pdf.getForm().createTextField('Reviewed ID');
  field.addToPage(chapter, { x: 47, y: 448, width: 150, height: 30 });
  field.setText('X00093');

  const independent = pdf.addPage([420, 550]);
  independent.drawText('Independent sheet C', { x: 40, y: 470, size: 18 });
  const pixels = new Uint8Array(750);
  let state = 0x21762163;
  for (let index = 0; index < pixels.length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[index] = state;
  }
  const image = context.register(context.stream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: 25, Height: 10, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  independent.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 40, 40, 400),
    drawObject(independent.node.newXObject('ScanSample', image)), popGraphicsState());

  const root = context.nextRef();
  const bookmark = context.register(context.obj({
    Title: PDFString.of('Control chapter B'), Parent: root, Dest: [chapter.ref, PDFName.of('XYZ'), 91, 392, 1.5],
  }));
  context.assign(root, context.obj({ Type: 'Outlines', First: bookmark, Last: bookmark, Count: 1 }));
  catalog.set(PDFName.of('Outlines'), root);
  return pdf.save({ useObjectStreams: false });
}
