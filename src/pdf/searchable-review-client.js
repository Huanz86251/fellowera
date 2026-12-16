import { createWorkerClient } from '../data/client.js';
import { changedOcrRegions } from './ocr-review.js';

export async function correctedSearchablePdf(result, edits, signal, progress = () => {}) {
  signal.throwIfAborted();
  const changed = changedOcrRegions(result, edits);
  if (!changed.length) return result.blob;
  const regions = new Map(changed.map((item) => [item.page + ':' + item.region.id, item]));
  const worker = createWorkerClient(new Worker(new URL('./searchable-pdf.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const original = await worker.call('open', { file: result.original });
    if (original.status !== 'ready') throw new Error('The source PDF is unavailable for corrected recognition.');
    const values = changed.flatMap(({ words }) => words.map(({ text }) => text).filter(Boolean));
    await worker.call('review-font', { values, base: document.baseURI });
    const total = result.pages.reduce((count, page) => count + (page.review?.length ?? 0), 0);
    let written = 0;
    progress(written, total);
    for (const page of result.pages) for (const region of page.review ?? []) {
      signal.throwIfAborted();
      const revised = regions.get(page.page + ':' + region.id);
      if (revised) {
        await worker.call('review', { page: page.page, region: { corners: region.corners,
          width: region.width, height: region.height, words: revised.words } });
      } else {
        const layer = new Uint8Array(await region.layer.arrayBuffer());
        signal.throwIfAborted();
        await worker.call('append', { page: page.page, layer, corners: region.corners, prose: region.preview }, undefined, [layer.buffer]);
      }
      progress(++written, total);
    }
    progress(written);
    const bytes = await worker.call('finish');
    signal.throwIfAborted();
    return new Blob([bytes], { type: 'application/pdf' });
  } finally {
    signal.removeEventListener('abort', stop);
    worker.close();
  }
}
