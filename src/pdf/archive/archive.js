import { readerPdfByteLimit } from '../engine-limits.js';
import { paintPage, startPdf } from '../engine.js';
import { archiveDpi, archiveError, archiveGeometry, archiveWriter, maxArchivePages } from './archive-file.js';

export { archiveDpi };

async function renderPage(page, writer, dpi, signal) {
  const canvas = document.createElement('canvas');
  try {
    const geometry = archiveGeometry(page.getViewport({ scale: 1 }), dpi);
    if (!canvas.getContext('2d', { alpha: false, willReadFrequently: true })) throw archiveError('unsupported');
    let checked = false;
    let omitted = false;
    const onImageLimit = (skipped) => { checked = true; omitted ||= skipped; };
    await paintPage(page, canvas, geometry.scale, 1, signal, undefined, 'display', undefined, undefined, geometry.area, { onImageLimit });
    if (!checked || omitted) throw archiveError('unsupported');
    await writer.append(canvas, geometry, signal);
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

// Rasterize the visible page box, including its rotation and default annotation
// appearances. A signature's appearance is a picture, never a valid signature.
export async function createArchivePdf({ file, reader, dpi = 200, signal = new AbortController().signal, progress }) {
  signal.throwIfAborted();
  if (!archiveDpi.includes(dpi) || typeof CompressionStream === 'undefined') throw archiveError('unsupported');
  if (file?.size > readerPdfByteLimit) throw archiveError('large');
  let owned;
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
    const writer = await archiveWriter();
    for (let done = 0; done < info.total; done++) {
      signal.throwIfAborted();
      progress?.({ done, total: info.total });
      signal.throwIfAborted();
      const page = await reader.page(done + 1);
      await renderPage(page, writer, dpi, signal);
    }
    const blob = await writer.finish(signal);
    progress?.({ done: info.total, total: info.total });
    signal.throwIfAborted();
    return blob;
  } catch (error) {
    signal.throwIfAborted();
    if (locked || error?.name === 'PasswordException') throw archiveError('protected');
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
