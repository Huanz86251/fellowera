import { readerPdfByteLimit } from '../engine-limits.js';
import { canvasPng, paintPage, startPdf } from '../engine.js';
import { openRecognition, recognitionAssets, recognitionRasterLimits, recognizeTextLayer } from '../ocr.js';
import { archiveDpi, archiveError, archiveGeometry, archiveWriter, maxArchivePages } from './archive-file.js';
import { vectorSource } from './vector.js';

export { archiveDpi };

// Recognize the actual rendered page, including any visible markups.
// Never extract potentially covered source text onto the flattened image.
async function recognitionImage(canvas, signal) {
  const { width, height } = canvas;
  const { edge, pixels } = recognitionRasterLimits;
  const scale = Math.min(edge / Math.max(width, height), Math.sqrt(pixels / (width * height)));
  if (scale >= 1) return canvasPng(canvas, signal);
  const smaller = document.createElement('canvas');
  try {
    smaller.width = Math.max(1, Math.floor(width * scale));
    smaller.height = Math.max(1, Math.floor(height * scale));
    smaller.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0, smaller.width, smaller.height);
    return await canvasPng(smaller, signal);
  } finally { smaller.width = smaller.height = 0; }
}

async function renderPage(page, writer, geometry, signal, jpeg, recognize) {
  const canvas = document.createElement('canvas');
  try {
    if (!canvas.getContext('2d', { alpha: false, willReadFrequently: true })) throw archiveError('unsupported');
    let checked = false;
    let omitted = false;
    const onImageLimit = (skipped) => { checked = true; omitted ||= skipped; };
    await paintPage(page, canvas, geometry.scale, 1, signal, undefined, 'display', undefined, undefined, geometry.area, { onImageLimit });
    if (!checked || omitted) throw archiveError('unsupported');
    const layer = await recognize?.(canvas);
    await writer.append(canvas, geometry, signal, { jpeg, layer });
    return Boolean(layer);
  } finally { canvas.width = canvas.height = 0; }
}

export async function createArchivePdf({ file, reader, dpi = 200, signal = new AbortController().signal, progress,
  preserve = true, jpeg = false, language, onSummary }) {
  signal.throwIfAborted();
  if (!archiveDpi.includes(dpi) || typeof CompressionStream === 'undefined') throw archiveError('unsupported');
  if (file?.size > readerPdfByteLimit) throw archiveError('large');
  let owned, recognition;
  let locked = false;
  const close = () => owned?.close();
  try {
    if (!reader) {
      owned = startPdf(file, signal, () => { locked = true; close(); });
      signal.addEventListener('abort', close, { once: true });
      reader = owned;
    }
    const info = await reader.info;
    signal.throwIfAborted();
    if (info.encrypted || !info.extractAllowed) throw archiveError('protected');
    if (!Number.isSafeInteger(info.total) || info.total < 1) throw archiveError('unsupported');
    if (info.total > maxArchivePages) throw archiveError('large');
    const source = preserve && owned ? await vectorSource(file, info.total, signal) : undefined;
    const writer = await archiveWriter(source);
    const summary = { vector: 0, image: 0, recognized: 0, imageOnly: [] };

    for (let done = 0; done < info.total; done++) {
      signal.throwIfAborted();
      const current = { done, total: info.total };
      progress?.(current);
      signal.throwIfAborted();
      const page = await reader.page(done + 1);
      try {
        const geometry = archiveGeometry(page.getViewport({ scale: 1 }), dpi);
        if (writer.appendVector?.(done, geometry)) {
          summary.vector++;
          continue;
        }
        const recognize = async canvas => {
          const report = (ocrLoad, fraction) => progress?.({ ...current, recognizing: true, ocrLoad, fraction });
          try {
            report();
            recognition ??= await openRecognition(language, recognitionAssets(), signal, report);
            const input = await recognitionImage(canvas, signal);
            const result = await recognizeTextLayer(recognition, input, {
              progress: event => { if (event.status === 'recognizing text') report(null, event.progress); },
            });
            return result.text ? result : undefined;
          } catch {
            signal.throwIfAborted();
            throw archiveError('ocr');
          }
        };
        if (await renderPage(page, writer, geometry, signal, jpeg, language ? recognize : undefined)) summary.recognized++;
        else summary.imageOnly.push(done + 1);
        summary.image++;
      } finally { page.cleanup(); }
    }
    const blob = await writer.finish(signal);
    progress?.({ done: info.total, total: info.total });
    signal.throwIfAborted();
    onSummary?.(summary);
    return blob;
  } catch (error) {
    signal.throwIfAborted();
    if (locked || error?.name === 'PasswordException') throw archiveError('protected');
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    recognition?.close();
    close();
  }
}
