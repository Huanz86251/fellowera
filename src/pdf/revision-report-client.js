import { createWorkerClient } from '../data/client.js';
import { revisionSourcePages } from './revision-findings.js';
import { renderRevisionPage } from './revision-page-image.js';

function imageCrop(regions) {
  if (!regions?.length) return null;
  const left = Math.min(...regions.map(({ x }) => x));
  const top = Math.min(...regions.map(({ y }) => y));
  const right = Math.max(...regions.map(({ x, width }) => x + width));
  const bottom = Math.max(...regions.map(({ y, height }) => y + height));
  const padX = Math.max(.025, (.32 - right + left) / 2);
  const padY = Math.max(.025, (.16 - bottom + top) / 2);
  const x = Math.max(0, left - padX);
  const y = Math.max(0, top - padY);
  return { x, y, width: Math.min(1, right + padX) - x, height: Math.min(1, bottom + padY) - y };
}

export async function exportRevisionReport({ model, readers, includeImages, signal, progress }) {
  const worker = createWorkerClient(new Worker(new URL('./revision-report.worker.js', import.meta.url), { type: 'module' }),
    'The comparison report worker stopped. Try exporting fewer pages.');
  const close = () => worker.close();
  const canvas = document.createElement('canvas');
  signal.addEventListener('abort', close, { once: true });
  let imageBytes = 0;
  try {
    signal.throwIfAborted();
    await worker.call('start', { model, base: document.baseURI });
    for (const [i, row] of model.rows.entries()) {
      signal.throwIfAborted();
      const pictures = [];
      const transfers = [];
      if (includeImages && model.options.text && (row.sources || row.appearance || row.order === 'added' || row.order === 'removed')) {
        const crop = imageCrop(row.appearance?.regions);
        const pages = { earlier: revisionSourcePages(row, 'earlier'), revised: revisionSourcePages(row, 'revised') };
        for (let j = 0; j < Math.max(pages.earlier.length, pages.revised.length); j++) {
          const frame = { crop, pages: { earlier: pages.earlier[j], revised: pages.revised[j] } };
          for (const side of ['earlier', 'revised']) {
            const rendered = await renderRevisionPage(readers[side], frame.pages[side], canvas, 790, signal, crop);
            if (!rendered?.blob) continue;
            imageBytes += rendered.blob.size;
            if (imageBytes > 72 * 1024 * 1024) throw new Error('Export fewer pages or clear Include page images to keep the PDF within the local image limit.');
            frame[side] = await rendered.blob.arrayBuffer();
            transfers.push(frame[side]);
          }
          pictures.push(frame);
        }
      }
      signal.throwIfAborted();
      await worker.call('append', pictures, undefined, transfers);
      progress(i + 1, model.rows.length);
    }
    return new Blob([await worker.call('finish')], { type: 'application/pdf' });
  } finally {
    signal.removeEventListener('abort', close);
    close();
    canvas.width = canvas.height = 0;
  }
}
