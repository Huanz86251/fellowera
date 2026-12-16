import { degrees, endMarkedContent, PDFDocument, PDFName, PDFNumber, PDFOperator, PDFOperatorNames, PDFString, rgb } from 'pdf-lib';
const name = PDFName.of;

export async function nativeScanControl() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Straightening preservation control');
  const first = pdf.addPage([676, 508]);
  first.setCropBox(17, 23, 610, 450);
  first.setRotation({ type: 'degrees', angle: 90 });
  first.node.set(name('UserUnit'), PDFNumber.of(1.2));
  first.drawText('Retain selectable original wording', { x: 70, y: 210, size: 15 });
  const normal = pdf.context.flateStream('0 0.7 0 rg 4 9 60 20 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [4, 9, 64, 29], Matrix: [1, 0, 0, 1, 3, 2], Resources: {},
  });
  const stamp = pdf.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [180, 110, 300, 150], F: 4,
    Contents: PDFString.of('Keep the review discussion'), AP: { N: pdf.context.register(normal) } });
  const link = pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 80, 190, 105],
    A: { S: 'URI', URI: PDFString.of('https://example.com/scan') }, Border: [0, 0, 0] });
  const highlight = pdf.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [70, 210, 240, 227],
    QuadPoints: [70, 227, 240, 227, 70, 210, 240, 210], C: [1, 1, 0], CA: .35, F: 4 });
  first.node.set(name('Annots'), pdf.context.obj([stamp, link, highlight].map((item) => pdf.context.register(item))));
  const second = pdf.addPage([612, 792]);
  second.drawText('Untouched native cover', { x: 50, y: 720 });
  const field = pdf.getForm().createTextField('Tracking ID');
  field.setText('KEEP-041');
  field.addToPage(second, { x: 50, y: 640, width: 180, height: 24 });
  const destination = pdf.context.obj([first.ref, name('XYZ'), 100, 200, null]);
  pdf.catalog.set(name('Dests'), pdf.context.obj({ Reference: destination }));
  await pdf.attach(new TextEncoder().encode('retained control attachment'), 'control.txt');
  return pdf.save();
}

export async function taggedScanControl() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const box = [40, 482, 64, 508];
  const root = context.nextRef(), document = context.nextRef();
  const pages = [pdf.addPage([420, 550]), pdf.addPage([420, 550])];
  const figures = pages.map((page, index) => {
    page.setCropBox(23, 44, 376, 480);
    page.setRotation(degrees(90));
    page.node.set(name('UserUnit'), context.obj(1.25));
    page.node.set(name('StructParents'), context.obj(index));
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name('Figure'), context.obj({ MCID: 0 })]));
    page.drawRectangle({ x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], color: rgb(.84, .05, .06) });
    page.pushOperators(endMarkedContent());
    return context.register(context.obj({ Type: 'StructElem', S: 'Figure', P: document, Pg: page.ref, K: 0, C: 'MarkerBound',
      A: { O: 'Layout', BBox: box }, ...(index === 1 && { Alt: PDFString.of('Control pressure indicator') }) }));
  });
  const parentTree = context.register(context.obj({ Nums: [0, [figures[0]], 1, [figures[1]]] }));
  context.assign(document, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: figures }));
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: [document], ParentTree: parentTree, ParentTreeNextKey: 2,
    ClassMap: { MarkerBound: { O: 'Layout', BBox: box } } }));
  pdf.catalog.set(name('StructTreeRoot'), root);
  pdf.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  pdf.catalog.set(name('Lang'), PDFString.of('en'));
  pdf.catalog.set(name('Dests'), context.obj({ 'Important marking': [pages[0].ref, name('XYZ'), 52, 495, 1] }));
  const field = pdf.getForm().createTextField('Tracking ID');
  field.setText('S-0072');
  field.addToPage(pages[1], { x: 85, y: 275, width: 138, height: 23 });
  pdf.setCreationDate(new Date('2026-05-15T09:00:00Z'));
  pdf.setModificationDate(new Date('2026-05-15T09:00:00Z'));
  return pdf.save({ useObjectStreams: false });
}

