import { degrees, endMarkedContent, PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { addGeneratedPageTags } from '../src/pdf/tagged-pages.js';

export async function pageTablePdf({ tagged = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const name = PDFName.of;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cover = pdf.addPage([512, 700]);
  const sheet = pdf.addPage([512, 700]);
  function draw(page, role, mcid, value, options) {
    if (tagged) page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: mcid })]));
    page.drawText(value, { font, ...options });
    if (tagged) page.pushOperators(endMarkedContent());
  }
  draw(cover, 'H1', 0, 'Equipment inventory', { x: 58, y: 619, size: 23 });
  draw(cover, 'Link', 1, 'Open the inventory sheet', { x: 58, y: 548, size: 14 });
  const opening = context.register(context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [57, 541, 228, 567], Border: [0, 0, 0], Dest: [sheet.ref, 'Fit'] }));
  cover.node.addAnnot(opening);
  const field = pdf.getForm().createTextField('Control number');
  field.setText('00042');
  field.addToPage(cover, { x: 59, y: 328, width: 130, height: 27, font });
  sheet.setCropBox(41, 62, 450, 600);
  sheet.setRotation(degrees(90));
  draw(sheet, 'P', 0, 'Inventory before delivery', { x: 85, y: 112, size: 20, rotate: degrees(90), color: rgb(.1, .19, .16) });
  draw(sheet, 'Link', 1, 'Original footer', { x: 460, y: 112, size: 12, rotate: degrees(90) });
  const footer = context.register(context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [442, 110, 474, 207], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/inventory') } }));
  sheet.node.addAnnot(footer);
  if (tagged) {
    catalog.set(name('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot' })));
    catalog.set(name('Lang'), PDFString.of('en'));
    addGeneratedPageTags(pdf, [0, 1], (bind) => {
      const part = context.nextRef();
      const refs = [[0, 'H1', 0], [0, 'Link', 1, opening], [1, 'P', 0], [1, 'Link', 1, footer]].map(([index, role, mcid, link]) => {
        const ref = context.nextRef();
        const kids = bind(index, ref, mcid, link);
        context.assign(ref, context.obj({ Type: 'StructElem', S: role, P: part, Pg: pdf.getPage(index).ref, K: kids }));
        return ref;
      });
      context.assign(part, context.obj({ Type: 'StructElem', S: 'Part', K: refs }));
      return part;
    });
  }
  return pdf.save();
}
