import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

export async function printedBookmarksFixture({ labels = true } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = Array.from({ length: 10 }, () => pdf.addPage([600, 760]));
  const line = (page, text, x, y, size = 11, font = normal) => page.drawText(text, { x, y, size, font });
  const folios = labels ? ['i', 'ii', 'iii', 'iv', '1', '2', '1', '3', 'A-1', 'A-2'] :
    ['i', 'ii', 'iii', 'iv', '1', '2', '3', '4', '5', '6'];
  line(pages[0], 'Station operations', 62, 686, 18, bold);
  line(pages[1], 'Table of Contents', 62, 700, 18, bold);
  line(pages[2], 'Contents continued', 62, 700, 13, bold);
  function row(page, title, folio, y, indent = 0, leaders = true) {
    line(page, title, 62 + indent, y);
    if (leaders) line(page, '........................................................', 244, y);
    line(page, folio, 520 - normal.widthOfTextAtSize(folio, 11), y);
  }
  row(pages[1], 'General notes', 'iv', 650);
  row(pages[1], '1 Station startup', '1', 619);
  line(pages[1], '1.1 Valves and', 80, 590);
  row(pages[1], 'pressure checks', '2', 576, 24);
  row(pages[1], '2 Archive logs', labels ? '1' : '3', 540, 0, false);
  row(pages[1], '2.1 Closeout', labels ? '3–4' : '4', 511, 18, false);
  row(pages[2], 'Appendix A Inspection forms', labels ? 'A-1' : '5', 650);
  row(pages[2], 'Supplemental packets', 'Z-3', 619);
  row(pages[2], 'Appendix B Storage charts', labels ? 'A-2' : '6', 588);

  const titles = ['General notes', '1 Station startup', '1.1 Valves and pressure checks',
    '2 Archive logs', '2.1 Closeout', 'Appendix A Inspection forms', 'Appendix B Storage charts'];
  for (const [index, title] of titles.entries()) {
    const page = pages[index + 3];
    if (index === 2) {
      page.setCropBox(26, 42, 550, 670);
      page.setRotation(degrees(90));
      page.drawText(title, { x: 158, y: 99, size: 11, font: normal, rotate: degrees(90) });
      for (let row = 0; row < 3; row++) page.drawText('Check the equipment and save the inspection record.', {
        x: 195 + row * 16, y: 99, size: 11, font: normal, rotate: degrees(90),
      });
    } else {
      line(page, title, 62, 654);
      for (let row = 0; row < 4; row++) line(page, 'Check the equipment and save the inspection record.', 62, 613 - row * 16);
    }
  }
  for (let page = 0; page < pages.length; page++) {
    if (page !== 5) line(pages[page], folios[page], 290, 26);
  }
  if (labels) {
    catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [0, { S: 'r' }, 4, { S: 'D' }, 6, { S: 'D' },
      7, { S: 'D', St: 3 }, 8, { S: 'D', P: PDFString.of('A-') }] }));
    catalog.set(PDFName.of('Names'), context.obj({
      Dests: { Names: [PDFString.of('station-section'), { D: [pages[4].ref, 'XYZ', 61, 668, 1.25] }] },
    }));
    pages[1].node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [58, 615, 528, 632], Border: [0, 0, 0], Dest: PDFString.of('station-section'),
    })));
  }
  const outline = context.nextRef();
  const existing = context.register(context.obj({
    Title: PDFHexString.fromText('Introductory reference'), Parent: outline, Dest: [pages[0].ref, 'Fit'],
  }));
  catalog.set(PDFName.of('Outlines'), outline);
  context.assign(outline, context.obj({ Type: 'Outlines', First: existing, Last: existing, Count: 1 }));
  const field = pdf.getForm().createTextField('Station ID');
  field.setText('P-031');
  field.addToPage(pages[8], { x: 62, y: 282, width: 131, height: 22, font: normal });
  return pdf.save({ useObjectStreams: false });
}
