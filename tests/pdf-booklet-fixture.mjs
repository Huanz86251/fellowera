import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, StandardFonts, degrees } from 'pdf-lib';
import { writeLinkRevision } from '../src/pdf/edit/link-revision.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { variedMarginPdf } from './pdf-page-crop-fixture.mjs';

const name = PDFName.of;

function mark(page, font, text, y, flags) {
  const { context } = page.node;
  const appearance = context.register(context.flateStream(
    Buffer.from('q .2 .7 .4 rg 0 0 160 22 re f 0 0 0 rg BT /Label 10 Tf 5 6 Td (' + text + ') Tj ET Q\n'),
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 160, 22], Resources: { Font: { Label: font.ref } } },
  ));
  page.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [90, y, 250, y + 22], F: flags, AP: { N: appearance },
  })));
}

export async function bookletSourcePdf() {
  const pdf = await PDFDocument.load(await variedMarginPdf(), { updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([410, 600]);
  for (const [index, page] of pdf.getPages().entries()) {
    const position = index === 2 ? { x: 292, y: 185, rotate: degrees(90) } : { x: 40, y: 106 };
    page.drawText('Booklet page ' + (index + 1), { ...position, font, size: 20 });
  }
  pdf.getPage(2).node.set(name('Group'), pdf.context.obj({
    Type: 'Group', S: 'Transparency', CS: 'DeviceRGB', I: true,
  }));
  mark(pdf.getPage(0), font, 'Printed mark 645', 360, 4 | 32);
  mark(pdf.getPage(0), font, 'Screen mark 538', 260, 0);
  return pdf.save({ updateFieldAppearances: false });
}

export async function bookletLinkRevisionFixture() {
  const pdf = await PDFDocument.load(await bookletSourcePdf(), { updateMetadata: false });
  const page = pdf.getPages().at(-1);
  const href = 'https://example.invalid/berth-check';
  page.drawText(href, { x: 54, y: 411, size: 12 });
  const source = await pdf.save({ updateFieldAppearances: false, useObjectStreams: false });
  const wasm = new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url);
  const qpdf = await openQpdf(fileURLToPath(wasm));
  const { bytes: linked } = await writeLinkRevision(qpdf, source, { page: page.ref.objectNumber,
    links: [{ href, text: href, rect: [54, 405, 282, 426] }] });
  return { source, linked, href };
}
