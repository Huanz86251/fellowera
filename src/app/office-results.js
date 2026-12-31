import { withinOfficeBatch } from './office/batch.js';
import { pdfFilenameKey, portableFilePart, uniquePdfName, writePdfBatchZip } from '../pdf/compression-archive.js';

function completedNames(rows) {
  return new Set(rows.filter(row => row.blob).map(row => pdfFilenameKey(row.name)));
}

export function combinedOfficeName(rows) {
  return uniquePdfName('combined', completedNames(rows));
}

export function officeNames(rows, archival, handout) {
  const used = completedNames(rows);
  return rows.map(({ file, blob, name }) => {
    if (blob) return name;
    const suffix = archival ? '-pdfa-2b' : handout && /\.(pptx|odp)$/i.test(file.name) ? '-handout' : '';
    const stem = portableFilePart(file.name.replace(/\.[^.]+$/, '')) + suffix;
    return uniquePdfName(stem, used);
  });
}

function convertedFiles(rows, signal) {
  signal.throwIfAborted();
  const files = rows.map(row => row.blob);
  if (!files.length || !withinOfficeBatch(files)) throw new RangeError('Converted PDFs exceed the batch limits.');
  return files;
}

export async function packOfficeResults(rows, signal, onEntry) {
  convertedFiles(rows, signal);
  return writePdfBatchZip(rows, signal, onEntry);
}

// PDF/A exports stay separate. Only standard PDF results enter this worker.
export async function combineOfficeResults(rows, signal, onEntry) {
  const files = convertedFiles(rows, signal);
  const { joinOfficePdfs } = await import('../pdf/tagged-pages-client.js');
  const { bytes } = await joinOfficePdfs(files, signal, onEntry);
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
