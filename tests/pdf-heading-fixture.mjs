import { PDFDocument, PDFHexString, PDFName, StandardFonts, degrees } from 'pdf-lib';

const name = PDFName.of;
export const headingChapterTitles = ['1. Daily inspection', '2. Pressure checks', '3. Closing the station'];
export const headingSubtitles = headingChapterTitles.map((_, index) => (index + 1) + '.1 Record checkpoints');
export const rotatedHeadingAnchor = [161.88, 121];

export async function headingFixture({ outline = true, blank = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const { catalog, context } = pdf;
  const pages = headingChapterTitles.map((title, index) => {
    const page = pdf.addPage([600, 760]);
    const turned = index === 1;
    if (turned) {
      page.setCropBox(40, 62, 520, 654);
      page.setRotation(degrees(90));
    }
    if (blank) return page;
    const text = (value, x, top, size, face = font) => page.drawText(value, {
      x: turned ? 40 + top : x, y: turned ? 62 + x : 760 - top,
      rotate: degrees(turned ? 90 : 0), size, font: face,
    });
    text('North station operating guide', 60, 40, 16, bold);
    text(title, 60, 148, 24, bold);
    text('Inspect the station before changing the service state or recording a handover.', 60, 185, 11);
    text(headingSubtitles[index], 60, 235, 16, bold);
    text('Record the date and pressure number before moving to the next step.', 60, 278, 11);
    text('Keep results with the instrument record for the following operator.', 60, 294, 11);
    text('PRESSURE (kPa)', 66, 337, 16, bold);
    text('Volume        A        185.0', 67, 369, 11);
    text('Station log', 58, turned ? 506 : 746, 12, bold);
    return page;
  });
  if (!blank) {
    const field = pdf.getForm().createTextField('Retained ID');
    field.setText('H-008');
    field.addToPage(pages[0], { x: 60, y: 182, width: 120, height: 21, font });
  }
  if (outline) {
    const list = context.nextRef();
    const first = context.register(context.obj({ Title: PDFHexString.fromText(headingChapterTitles[0]),
      Parent: list, Dest: [pages[0].ref, 'Fit'] }));
    context.assign(list, context.obj({ Type: 'Outlines', First: first, Last: first, Count: 1 }));
    catalog.set(name('Outlines'), list);
  }
  catalog.set(name('PageLabels'), context.obj({ Nums: [0, { P: PDFHexString.fromText('Cover') },
    1, { P: PDFHexString.fromText('Plan A') }, 2, { P: PDFHexString.fromText('Archive') }] }));
  return pdf.save({ useObjectStreams: false });
}
