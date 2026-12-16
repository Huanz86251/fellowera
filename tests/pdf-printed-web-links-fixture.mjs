import { PDFDocument, PDFName, PDFOperator, PDFString, StandardFonts, TextRenderingMode, clip, degrees, endMarkedContent,
  endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, setTextRenderingMode } from 'pdf-lib';

const name = PDFName.of;
export const printedLinkAddresses = {
  first: 'https://example.invalid/manual?q=pump#check',
  second: 'http://example.invalid/controls',
  unselected: 'https://example.invalid/leave-unselected',
  prelinked: 'https://example.invalid/printed-index',
  existingTarget: 'https://example.invalid/retained-index',
  rotated: 'https://example.invalid/rotated-sheet',
  hidden: 'https://example.invalid/hidden-layer',
  invisible: 'https://example.invalid/invisible-text',
  transparent: 'https://example.invalid/zero-alpha',
  covered: 'https://example.invalid/covered-text',
  white: 'https://example.invalid/white-text',
  clipped: 'https://example.invalid/inside-clip',
  cropped: 'https://example.invalid/outside-crop',
  wrapped: 'https://example.invalid/section/',
};
export const printedLinkFixtureGeometry = {
  size: 16,
  first: { page: 1, x: 74, y: 704 },
  second: { page: 1, x: 74, y: 658 },
  unselected: { page: 1, x: 74, y: 612 },
  prelinked: { page: 1, x: 74, y: 566 },
  rotated: { page: 2, x: 96, y: 570, rotation: 90, cropBox: [52, 76, 410, 580] },
};

export async function printedWebLinksFixture() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([560, 760]);
  const rotated = pdf.addPage([560, 760]);
  const geometry = printedLinkFixtureGeometry;
  const { size } = geometry;
  const addresses = printedLinkAddresses;
  const text = (text, y, options = {}) => page.drawText(text, { x: 74, y, size, font, ...options });
  for (const item of ['first', 'second', 'unselected', 'prelinked']) text(addresses[item], geometry[item].y);
  const linked = geometry.prelinked;
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref,
    Rect: [linked.x - 1, linked.y - 4, linked.x + font.widthOfTextAtSize(addresses.prelinked, size) + 1, linked.y + 16],
    Border: [0, 0, 0], Contents: PDFString.of('Existing index link'), NM: PDFString.of('printed-link-control'),
    A: { S: 'URI', URI: PDFString.of(addresses.existingTarget), Next: { S: 'GoTo', D: [rotated.ref, 'Fit'] } } })));

  const ocg = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Hidden reference') }));
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [ocg], D: { BaseState: 'ON', OFF: [ocg], Order: [ocg] } }));
  page.node.Resources().set(name('Properties'), context.obj({ HiddenReference: ocg }));
  page.pushOperators(PDFOperator.of('BDC', [name('OC'), name('HiddenReference')]));
  text(addresses.hidden, 514);
  page.pushOperators(endMarkedContent());
  page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
  text(addresses.invisible, 474);
  page.pushOperators(popGraphicsState());
  text(addresses.transparent, 434, { opacity: 0 });
  text(addresses.white, 394, { color: rgb(1, 1, 1) });
  text(addresses.covered, 354);
  page.drawRectangle({ x: 70, y: 348, width: 310, height: 24, color: rgb(1, 1, 1) });
  page.pushOperators(pushGraphicsState(), rectangle(70, 308, 49, 26), clip(), endPath());
  text(addresses.clipped, 314);
  page.pushOperators(popGraphicsState());
  text(addresses.wrapped, 274);
  text('phase-02?step=1', 256);
  text('example.invalid/implicit-scheme', 212);
  text('mailto:fixture@example.invalid', 184);
  text('https://reader:password@example.invalid/', 154);

  rotated.setCropBox(...geometry.rotated.cropBox);
  rotated.setRotation(degrees(geometry.rotated.rotation));
  rotated.drawText(addresses.rotated, { x: geometry.rotated.x, y: geometry.rotated.y, size, font });
  rotated.drawText(addresses.cropped, { x: 416, y: 448, size, font });
  const field = pdf.getForm().createTextField('Retained ID');
  field.setText('LINK-007');
  field.addToPage(page, { x: 74, y: 74, width: 136, height: 25, font });
  return pdf.save({ updateFieldAppearances: false });
}
