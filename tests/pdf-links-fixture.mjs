import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

const name = PDFName.of;

export async function linkFixture() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cover = pdf.addPage([600, 720]);
  const plan = pdf.addPage([600, 720]);
  const appendix = pdf.addPage([600, 720]);
  cover.drawText('Station overview', { x: 64, y: 652, size: 29, font });
  cover.drawText('Original maintenance index', { x: 64, y: 600, size: 18, font });
  cover.drawText('Primary procedure and checklist', { x: 64, y: 535, size: 19, font });
  cover.drawText('Secondary checklist and contact', { x: 64, y: 500, size: 19, font });
  cover.drawText('Valve inventory with published measurements', { x: 64, y: 351, size: 16, font });
  plan.setCropBox(40, 64, 510, 580);
  plan.setRotation(degrees(90));
  plan.drawText('North inspection station', { x: 74, y: 564, size: 25, font });
  plan.drawText('Pressure valve reference', { x: 186, y: 329, size: 22, font });
  plan.drawText('Pump reference and safety checks', { x: 126, y: 230, size: 16, font });
  appendix.drawText('Physical appendix retained after reordering', { x: 55, y: 635, size: 22, font });
  appendix.drawText('Imported contact block', { x: 90, y: 458, size: 16, font });

  const identifier = pdf.getForm().createTextField('Retained ID');
  identifier.setText('G-007');
  identifier.addToPage(cover, { x: 84, y: 154, width: 155, height: 27, font });
  const title = (text) => PDFHexString.fromText(text);
  function addLink(page, rect, contents, data) {
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref, Rect: rect, Border: [0, 0, 0],
      Contents: title(contents), ...data })));
  }
  addLink(cover, [61, 592, 310, 620], 'Original index', { NM: PDFString.of('imported-index'),
    A: { S: 'URI', URI: PDFString.of('https://example.invalid/retained-index'), Next: { S: 'GoTo', D: [appendix.ref, 'Fit'] } } });
  addLink(plan, [170, 220, 410, 255], 'Imported named link', { NM: PDFString.of('imported-destination'),
    Dest: PDFString.of('maintenance-appendix'),
    QuadPoints: [170, 255, 350, 255, 170, 244, 350, 244, 180, 232, 410, 232, 180, 220, 410, 220] });
  addLink(appendix, [84, 451, 273, 479], 'Locked contact link', { NM: PDFString.of('locked-contact'), F: 128,
    A: { S: 'URI', URI: PDFString.of('mailto:fixture@example.invalid') } });
  pdf.catalog.set(name('Names'), context.obj({ Dests: { Names: [
    PDFString.of('maintenance-appendix'), { D: [appendix.ref, 'Fit'] },
  ] } }));
  pdf.catalog.set(name('PageLabels'), context.obj({ Nums: [
    0, { P: title('Overview') }, 1, { P: title('Plan A') }, 2, { P: title('Appendix') },
  ] }));
  return pdf.save({ useObjectStreams: false });
}

export async function denseReaderLinkFixture() {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  // Fit-page on the compact reader must still exercise sub-four-pixel links.
  const source = pdf.addPage([1050, 666]);
  const target = pdf.addPage([540, 666]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [title, rect, y] of [
    ['Upper native section', [98.987, 316.239, 189.507, 328.299], 608],
    ['Lower native section', [98.987, 306.466, 196.371, 315.875], 264],
  ]) {
    source.drawText(title, { x: 99, y: rect[1] + 2, font, size: 9 });
    target.drawText(title, { x: 85, y, font, size: 20 });
    source.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: source.ref,
      Rect: rect, Border: [0, 0, 0], Contents: PDFHexString.fromText(title), Dest: [target.ref, 'XYZ', 85, y, 1.5] })));
  }
  return pdf.save({ useObjectStreams: false });
}

export const longReaderLinkTitle = 'Maintenance instructions and recovery notes for the equipment at the loading station';

export async function readerLinkFixture() {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const contents = pdf.addPage([600, 720]);
  const review = pdf.addPage([600, 720]);
  const appendix = pdf.addPage([600, 720]);
  const size = 16;
  contents.setCropBox(40, 64, 510, 580);
  contents.setRotation(degrees(90));
  review.drawText('Valve schedule under review', { x: 120, y: 610, size: 24, font });
  appendix.drawText('Maintenance appendix', { x: 80, y: 620, size: 24, font });

  function link(rect, target, title) {
    const dictionary = { Type: 'Annot', Subtype: 'Link', P: contents.ref, Rect: rect, Border: [0, 0, 0], ...target };
    if (title !== undefined) dictionary.Contents = PDFHexString.fromText(title);
    contents.node.addAnnot(context.register(context.obj(dictionary)));
  }
  function printed(text, y, target, title, leader = '') {
    contents.drawText(text + leader, { x: 100, y, size, font });
    link([99, y - 5, 101 + font.widthOfTextAtSize(text, size), y + size], target, title);
  }
  catalog.set(name('Names'), context.obj({ Dests: { Names: [
    PDFString.of('valve-schedule'), { D: [review.ref, 'XYZ', 120, 610, 1.5] },
  ] } }));
  printed('2.3 Valve schedule', 578, { Dest: PDFString.of('valve-schedule') }, '   ', ' . . . . . 2');
  printed('Printed control instructions', 515, { Dest: [appendix.ref, 'Fit'] }, 'Reviewed controls');
  printed('Reference online', 445, { A: { S: 'URI', URI: PDFString.of('https://example.invalid/reference') } }, longReaderLinkTitle);
  contents.drawRectangle({ x: 300, y: 333, width: 35, height: 24 });
  link([298, 331, 337, 359], { Dest: [appendix.ref, 'Fit'] });
  link([298, 260, 337, 281], { Dest: PDFString.of('missing-target') });
  return pdf.save({ useObjectStreams: false });
}
