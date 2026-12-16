import { PDFDocument, PDFName, PDFNull, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib';

const name = PDFName.of;

export async function mixedPaperPdf({ crossing = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cover = pdf.addPage([240, 360]);
  const target = pdf.addPage([500, 740]);
  const appendix = pdf.addPage([720, 480]);
  target.setRotation(degrees(90));
  target.setCropBox(22, 38, 449, 660);
  target.setTrimBox(36, 49, 410, 632);
  target.node.set(name('UserUnit'), context.obj(1.25));
  const ink = rgb(.11, .23, .40);
  cover.drawText('Delivery packet', { x: 25, y: 310, size: 22, font, color: ink });
  cover.drawText('Open the rotated sheet', { x: 25, y: 252, size: 14, font });
  target.drawRectangle({ x: 4, y: 38, width: 13, height: 660, color: rgb(1, 0, 1) });
  target.drawRectangle({ x: 42, y: 50, width: 408, height: 636, borderWidth: 3, borderColor: ink });
  target.drawText('Quarterly worksheet', { x: 365, y: 112, rotate: degrees(90), size: 23, font, color: ink });
  target.drawText('Values and units', { x: 247, y: 200, rotate: degrees(90), size: 15, font });
  appendix.drawText('Original appendix size', { x: 70, y: 400, size: 22, font });

  const form = pdf.getForm();
  const field = form.createTextField('Shipment reference');
  field.setText('007419');
  field.addToPage(cover, { x: 27, y: 150, width: 149, height: 26, font });
  field.addToPage(appendix, { x: 66, y: 300, width: 149, height: 26, font });
  field.setFontSize(11);
  const notes = form.createTextField('Batch note');
  notes.enableMultiline();
  notes.setText('Count twice\nKeep the original');
  notes.addToPage(target, { x: 110, y: 436, width: 162, height: 74, rotate: degrees(90), font });

  const destinations = {
    exact: context.register(context.obj([target.ref, name('XYZ'), 365, 112, 1.25])),
    vertical: context.register(context.obj([target.ref, name('XYZ'), PDFNull, 200, 1.5])),
    width: context.register(context.obj([target.ref, name('FitH'), 200])),
    height: context.register(context.obj([target.ref, name('FitV'), 247])),
    rectangle: context.register(context.obj([target.ref, name('FitR'), 240, 195, 375, 455])),
  };
  catalog.set(name('Names'), context.obj({ Dests: { Names: Object.entries(destinations).sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, ref]) => [PDFString.of(key), ref]) } }));
  const root = context.nextRef();
  const item = context.register(context.obj({ Title: PDFString.of('Quarterly worksheet'), Parent: root, Dest: destinations.exact }));
  context.assign(root, context.obj({ Type: 'Outlines', Count: 1, First: item, Last: item }));
  catalog.set(name('Outlines'), root);
  const annotate = (page, spec) => page.node.addAnnot(context.register(context.obj({ Type: 'Annot', ...spec })));
  annotate(cover, { Subtype: 'Link', Rect: [24, 240, 182, 270], Contents: PDFString.of('Go to worksheet'),
    Border: [0, 0, 1, [2, 3]], Dest: PDFString.of('exact') });
  annotate(appendix, { Subtype: 'Link', Rect: [55, 370, 230, 430], Dest: destinations.rectangle });
  annotate(target, { Subtype: 'Highlight', Rect: [240, 188, 268, 320], QuadPoints: [240, 188, 268, 188, 240, 320, 268, 320],
    Contents: PDFString.of('Verify totals'), C: [1, 1, 0], F: 4 });
  if (crossing) annotate(target, { Subtype: 'Link', Rect: [6, 40, 99, 81], Dest: destinations.vertical });
  return pdf.save();
}
