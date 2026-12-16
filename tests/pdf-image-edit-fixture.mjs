import { clip, concatTransformationMatrix, degrees, drawObject, endPath, PDFDocument, PDFName, PDFString, popGraphicsState,
  pushGraphicsState, rectangle, StandardFonts } from 'pdf-lib';

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAJklEQVR4nGPcq2nxnwEJpKbpIHMZmFB4WABLumw5isAStiLSTAAA9sEFNfB/IdYAAAAASUVORK5CYII=', 'base64');
export const replacementPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAYAAADgzO9IAAAAKElEQVR4nGPc7DHxPwMU5CmJwpgMTHAWGsApwaKrPB3O4ZApTCXfKABPIwUfZEZMYwAAAABJRU5ErkJggg==', 'base64');

function draw(page, resource, width, height, x, y) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, x, y),
    drawObject(resource), popGraphicsState());
}

export async function pageImageFixture({ clipped = false, signed = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Field report');
  const shared = await pdf.embedPng(image);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('Field report', { x: 68, y: 725, size: 23, font });
  page.drawText('Inspection image', { x: 68, y: 570, size: 14, font });
  page.drawText('Reference image', { x: 368, y: 570, size: 14, font });
  page.drawText('The reference and this note stay in place.', { x: 68, y: 278, size: 13, font });
  const large = page.node.newXObject('SharedImage', shared.ref);
  draw(page, large, 224, 112, 68, 426);
  draw(page, large, 144, 72, 368, 466);
  if (clipped) {
    page.pushOperators(pushGraphicsState(), rectangle(75, 145, 50, 42), clip(), endPath());
    draw(page, large, 112, 56, 75, 145);
    page.pushOperators(popGraphicsState());
  }
  const ref = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [68, 260, 120, 275], A: { S: 'URI', URI: PDFString.of('https://example.org/report') },
  }));
  page.node.addAnnot(ref);
  const rotated = pdf.addPage([540, 720]);
  rotated.setCropBox(38, 57, 468, 614);
  rotated.setRotation(degrees(90));
  rotated.drawText('Side inspection', { x: 90, y: 630, size: 19, font });
  rotated.drawText('Offset and rotated page', { x: 90, y: 260, size: 13, font });
  draw(rotated, rotated.node.newXObject('SharedImage', shared.ref), 232, 116, 146, 389);
  const outline = pdf.context.obj({ Type: 'Outlines', Count: 1 });
  const parent = pdf.context.register(outline);
  const item = pdf.context.register(pdf.context.obj({ Title: PDFString.of('Field report'), Parent: parent, Dest: [page.ref, 'Fit'] }));
  outline.set(PDFName.of('First'), item);
  outline.set(PDFName.of('Last'), item);
  pdf.catalog.set(PDFName.of('Outlines'), parent);
  await pdf.attach(Buffer.from('A synthetic note travels with the PDF.\n'), 'field-note.txt', { mimeType: 'text/plain' });
  if (signed) {
    const stamp = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 120, 180, 80] }));
    pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: stamp }));
  }
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}
