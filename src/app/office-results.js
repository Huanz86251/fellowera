import { portableFilePart, uniquePdfName, writePdfBatchZip } from '../pdf/compression-archive.js';

export function officeNames(rows, archival, handout) {
  const used = new Set(rows.filter(row => row.blob).map(row => row.name.toLowerCase()));
  return rows.map(({ file, blob, name }) => {
    if (blob) return name;
    const suffix = archival ? '-pdfa-2b' : handout && /\.(pptx|odp)$/i.test(file.name) ? '-handout' : '';
    const stem = portableFilePart(file.name.replace(/\.[^.]+$/, '')) + suffix;
    return uniquePdfName(stem, used);
  });
}

export async function packOfficeResults(rows, signal, onEntry) {
  return writePdfBatchZip(rows, signal, onEntry);
}

// Only combine ordinary, freshly converted PDFs. Copying pages would discard
// archive metadata, and could expose a partial result if a conversion failed.
export async function combineOfficeResults(rows, signal, onEntry) {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  let completed = 0;
  for (const { blob } of rows) {
    signal.throwIfAborted();
    const part = await PDFDocument.load(await blob.arrayBuffer());
    signal.throwIfAborted();
    const pages = await pdf.copyPages(part, part.getPageIndices());
    for (const page of pages) pdf.addPage(page);
    onEntry(++completed);
  }
  signal.throwIfAborted();
  const bytes = await pdf.save();
  signal.throwIfAborted();
  return new Blob([bytes], { type: 'application/pdf' });
}

// A handout is a separate print layout of the selected, freshly exported
// slides. Keep the original vector/text content and reserve blank slide slots.
export async function presentationHandout(blob, signal) {
  const { PDFDocument, PDFName, PageSizes } = await import('pdf-lib');
  signal.throwIfAborted();
  const input = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  const output = await PDFDocument.create();
  const language = input.catalog.lookup(PDFName.of('Lang'))?.decodeText?.();
  if (language) output.setLanguage(language);
  const [width, height] = PageSizes.A4;
  const margin = 24;
  const pages = input.getPages();
  const visible = pages.filter(page => page.node.Contents());
  const slides = await output.embedPages(visible);
  let sheet, index = 0;
  for (const [position, page] of pages.entries()) {
    signal.throwIfAborted();
    if (position % 2 === 0) sheet = output.addPage(PageSizes.A4);
    if (!page.node.Contents()) continue;
    const slide = slides[index++];
    const scale = Math.min((width - 2 * margin) / slide.width, (height / 2 - 2 * margin) / slide.height);
    const centre = height * (position % 2 === 0 ? 0.75 : 0.25);
    sheet.drawPage(slide, { x: (width - slide.width * scale) / 2, y: centre - slide.height * scale / 2,
      xScale: scale, yScale: scale });
    await slide.embed();
  }
  const bytes = await output.save();
  signal.throwIfAborted();
  return new Blob([bytes], { type: 'application/pdf' });
}
