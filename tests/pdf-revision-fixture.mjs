import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { replacementPng } from './pdf-image-edit-fixture.mjs';

const chapters = {
  delivery: ['Service report', 'Delivery date: 22 November', 'Call dispatch when the visit is complete. Check the pump.'],
  updated: ['Service report', 'Delivery date: 3 December', 'Call dispatch when the visit is complete. Check the sensor.'],
  field: ['Site requirements', 'Inspect the pump and sensor.'],
  review: ['Reviewed by the site team', 'No follow-up was needed.'],
  diagram: ['Inspection image', 'Original appearance'],
  added: ['Additional scope', 'Check the electrical isolation switch.'],
  appendix: ['Appendix', 'Retain the reference for the next visit.'],
};

export async function revisionFixture(revised, { scan = false, sizeChanged = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  if (scan) {
    const page = pdf.addPage(revised && sizeChanged ? [572, 782] : [612, 792]);
    const image = await pdf.embedPng(replacementPng);
    page.drawImage(image, { x: revised ? 76 : 60, y: 282, width: 490, height: 340 });
  } else {
    const order = revised ? ['updated', 'review', 'added', 'field', 'diagram', 'appendix'] : ['delivery', 'field', 'review', 'diagram', 'appendix'];
    for (const name of order) {
      const page = pdf.addPage([612, 792]);
      page.drawText('Service report  /  Reference SR-017', { x: 48, y: 746, size: 11, font });
      for (const [index, line] of chapters[name].entries()) {
        page.drawText(line, { x: 48, y: 675 - index * 25, size: index === 0 ? 22 : 14, font });
      }
      if (name === 'diagram') {
        page.drawRectangle({ x: 48, y: 392, width: 300, height: 159, color: revised ? rgb(.72, .29, .15) : rgb(.18, .41, .62) });
      }
    }
  }
  return Buffer.from(await pdf.save());
}
