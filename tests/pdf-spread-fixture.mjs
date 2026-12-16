import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFPage, PDFString, StandardFonts, degrees, rgb, setTextRenderingMode } from 'pdf-lib';
import { appendPageObjects } from '../src/pdf/page-objects.js';
import { writePageLabelSections } from '../src/pdf/page-label-file.js';

const name = PDFName.of;

export async function spreadBookPdf({ crossed = false, tagged = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const cover = pdf.addPage([352, 480]);
  const leaf = pdf.addPage([720, 480]);
  const rotated = pdf.addPage([500, 744]);
  cover.drawRectangle({ x: 36, y: 65, width: 280, height: 240, color: rgb(.82, .92, .87) });
  cover.drawText('KEEP THIS COVER', { x: 35, y: 385, size: 26 });
  cover.drawText('Jump to left', { x: 54, y: 250, size: 14 });
  cover.drawText('Jump to right', { x: 54, y: 220, size: 14 });
  leaf.setCropBox(10, 12, 700, 446);
  leaf.setTrimBox(14, 18, 688, 432);
  leaf.drawRectangle({ x: 0, y: 0, width: 720, height: 480, color: rgb(.94, .93, .88) });
  leaf.drawRectangle({ x: 30, y: 170, width: 275, height: 80, color: rgb(.18, .55, .35) });
  leaf.drawRectangle({ x: 425, y: 170, width: 260, height: 80, color: rgb(.21, .39, .66) });
  leaf.drawText('LEFT REED', { x: 54, y: 386, size: 25 });
  leaf.drawText('RIGHT FIR', { x: 450, y: 386, size: 25 });
  if (crossed) leaf.drawText('CROSSES CUT', { x: 330, y: 295, size: 25 });
  rotated.setRotation(degrees(90));
  rotated.setCropBox(17, 12, 466, 708);
  rotated.node.set(name('UserUnit'), context.obj(1.25));
  const pixels = new Uint8Array([212, 219, 234, 237, 225, 201, 201, 232, 218, 230, 211, 216]);
  const scan = context.register(context.stream(pixels, { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  appendPageObjects(rotated, [{ ref: scan, matrix: [500, 0, 0, 744, 0, 0], prefix: 'PaperScan' }]);
  const text = await PDFDocument.create();
  const recognition = text.addPage([500, 744]);
  recognition.pushOperators(setTextRenderingMode(3));
  recognition.drawText('ROTATED OAK', { x: 310, y: 54, rotate: degrees(90), size: 20 });
  recognition.drawText('ROTATED PINE', { x: 310, y: 440, rotate: degrees(90), size: 20 });
  await text.flush();
  const [layer] = await pdf.embedPdf(text, [0]);
  appendPageObjects(rotated, [{ ref: layer.ref, matrix: [1, 0, 0, 1, 0, 0], prefix: 'OCR' }]);
  pdf.catalog.set(name('Dests'), context.obj({ chapter: [leaf.ref, name('XYZ'), 54, 386, 1.4] }));
  pdf.catalog.set(name('Names'), context.obj({ Dests: { Names: [PDFString.of('chapter'), [leaf.ref, name('XYZ'), 450, 386, 1.6]] } }));
  cover.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [54, 249, 135, 267], Dest: name('chapter') })));
  cover.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [54, 218, 148, 238], Dest: PDFString.of('chapter') })));
  leaf.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [458, 160, 555, 183],
    A: { S: 'GoTo', D: [rotated.ref, name('XYZ'), 310, 54, 1.1] } })));
  const root = context.nextRef(), left = context.nextRef(), right = context.nextRef();
  context.assign(left, context.obj({ Title: PDFHexString.fromText('Left chapter'), Parent: root, Next: right,
    Dest: [leaf.ref, name('FitR'), 50, 300, 240, 430] }));
  context.assign(right, context.obj({ Title: PDFHexString.fromText('Right chapter'), Parent: root, Prev: left,
    Dest: [leaf.ref, name('XYZ'), 453, 386, 1.8] }));
  context.assign(root, context.obj({ Type: 'Outlines', First: left, Last: right, Count: 2 }));
  pdf.catalog.set(name('Outlines'), root);
  writePageLabelSections(pdf, [{ firstPage: 0, style: null, prefix: 'Cover', firstNumber: 1 },
    { firstPage: 1, style: 'decimal', prefix: 'Scan-', firstNumber: 7 }]);
  if (tagged) pdf.catalog.set(name('StructTreeRoot'), context.obj({ Type: 'StructTreeRoot', K: [] }));
  return pdf.save();
}

export async function stackedSpreadPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 920]);
  page.drawText('UPPER VAN', { x: 42, y: 805, size: 24 });
  page.drawText('LOWER SUN', { x: 42, y: 365, size: 24 });
  return pdf.save();
}

export async function sharedSpreadResourcesPdf() {
  const pdf = await PDFDocument.load(await spreadBookPdf(), { updateMetadata: false });
  const { context } = pdf;
  const spread = pdf.getPage(2);
  spread.node.set(name('Resources'), context.register(spread.node.Resources()));
  const clone = spread.node.clone();
  const indexRef = context.register(clone);
  const index = pdf.insertPage(3, PDFPage.of(clone, indexRef, pdf));
  index.node.set(name('Annots'), context.obj([
    context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [80, 60, 110, 150], P: indexRef,
      Dest: [spread.ref, 'XYZ', 310, 54, 1.1] })),
    context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [120, 60, 145, 150], P: indexRef,
      A: { S: 'URI', URI: PDFString.of('https://example.invalid/manual') } })),
  ]));
  const tree = pdf.catalog.lookup(name('Outlines'), PDFDict);
  const previous = tree.get(name('Last'));
  const bookmark = context.register(context.obj({ Title: PDFHexString.fromText('Retained optical index'),
    Parent: pdf.catalog.get(name('Outlines')), Prev: previous, Dest: [indexRef, 'XYZ', 310, 440, 1.2] }));
  context.lookup(previous, PDFDict).set(name('Next'), bookmark);
  tree.set(name('Last'), bookmark);
  tree.set(name('Count'), context.obj(3));
  const date = new Date('2026-07-15T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  return pdf.save({ useObjectStreams: false });
}

export async function replacementTextSpreadPdf({ variant = 'crossed', includeControl = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([720, 440]), { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const resources = { Font: { AuditFont: font.ref } };
  const label = 'LEFT LOGICAL LABEL RIGHT LOGICAL LABEL';
  if (variant === 'named-form') resources.Properties = {
    AuditText: context.register(context.obj({ ActualText: PDFString.of(label) })),
  };
  if (variant === 'image') resources.XObject = {
    AuditImage: context.register(context.stream(Uint8Array.of(51, 153, 115), { Type: 'XObject', Subtype: 'Image',
      Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })),
  };
  let content = '0.9 0.91 0.93 rg 15 20 690 400 re f\n';
  const mixed = variant === 'mixed';
  const mark = (text) => '/Span << /ActualText (' + text + ') >> BDC\n';
  if (!mixed) content += variant === 'named-form' ? '/Span /AuditText BDC\n' : mark(label);
  for (const [x, side, word] of [[40, 'LEFT', 'FIR'], [415, 'RIGHT', 'OAK']]) {
    if (mixed) content += mark(side + ' LOGICAL LABEL');
    content += variant === 'image' ? 'q 160 0 0 110 ' + x + ' 120 cm /AuditImage Do Q\n' :
      '0.2 0.6 0.45 rg ' + x + ' 120 160 110 re f\n';
    content += 'BT /AuditFont 16 Tf 3 Tr 1 0 0 1 ' + (x + 10) + ' 180 Tm ( ) Tj ET\n';
    if (mixed) content += 'EMC\nBT /AuditFont 16 Tf 3 Tr 1 0 0 1 ' + (x + 10) + ' 230 Tm (' + side + ' ' + word + ') Tj ET\n';
  }
  if (!mixed) content += 'EMC\n';
  if (variant === 'named-form') {
    const inner = context.register(context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 720, 440], Resources: resources }));
    const outer = context.register(context.flateStream('/AuditForm Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 720, 440],
      Resources: { XObject: { AuditForm: inner } } }));
    appendPageObjects(page, [{ ref: outer, matrix: [1, 0, 0, 1, 0, 0], prefix: 'SemanticOcr' }]);
  } else {
    page.node.set(name('Resources'), context.obj(resources));
    page.node.addContentStream(context.register(context.flateStream(content)));
  }
  if (includeControl) {
    const other = pdf.addPage([720, 440]);
    other.pushOperators(PDFOperator.of('BMC', [name('Artifact')]));
    other.drawRectangle({ x: 20, y: 80, width: 680, height: 48, color: rgb(.7, .8, .85) });
    other.pushOperators(PDFOperator.of('EMC', []));
    other.drawText('UNMARKED LEFT SELECTABLE', { x: 45, y: 350, size: 18 });
    other.drawText('UNMARKED RIGHT SELECTABLE', { x: 415, y: 350, size: 18 });
  }
  const date = new Date('2026-07-16T00:00:00Z');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  return pdf.save({ useObjectStreams: false });
}
