import { PDFDocument, drawObject, popGraphicsState, pushGraphicsState, scale } from 'pdf-lib';
import { pageImageLimits, renderPageImage } from './page-image-export.js';

// Write a single DeviceGray sample per pixel. The print copy has no RGB
// images, hidden text, links or interactive fields from the source.
export async function grayscalePdf(reader, signal, progress) {
  const { total, extractAllowed, encrypted } = await reader.info;
  if (!extractAllowed || encrypted || !total || total > pageImageLimits.pages) throw new Error('Check permissions and page count.');
  const pdf = await PDFDocument.create();
  let used = 0;
  for (let number = 1; number <= total; number++) {
    signal.throwIfAborted();
    progress({ done: number - 1, total });
    const settings = { format: 'gray-samples', dpi: 180, marks: true };
    const { data, width, height, paper } = await renderPageImage(reader, number, settings, signal);
    signal.throwIfAborted();
    const page = pdf.addPage([paper.width, paper.height]);
    const stream = pdf.context.flateStream(data, {
      Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
    });
    used += stream.getContentsSize();
    if (used > pageImageLimits.archive) throw new Error('The copy exceeds the page image output limit.');
    const key = page.node.newXObject('Grayscale', pdf.context.register(stream));
    page.pushOperators(pushGraphicsState(), scale(paper.width, paper.height), drawObject(key), popGraphicsState());
  }
  signal.throwIfAborted();
  progress({ done: total, total });
  return { bytes: await pdf.save(), pages: total };
}
