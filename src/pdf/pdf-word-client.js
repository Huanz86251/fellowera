import { createWorkerClient } from '../data/client.js';

export async function exportPdfWord(model, signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./pdf-word.worker.js', import.meta.url), { type: 'module' }),
    'The Word export worker stopped. Try a smaller page range.');
  const close = () => worker.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const transfers = [];
    const pages = [];
    for (const page of model.pages) {
      const blocks = [];
      for (const block of page.blocks) {
        signal.throwIfAborted();
        if (!block.blob) { blocks.push(block); continue; }
        const { blob, ...image } = block;
        const data = await blob.arrayBuffer();
        transfers.push(data);
        blocks.push({ ...image, data });
      }
      pages.push({ ...page, blocks });
    }
    signal.throwIfAborted();
    const bytes = await worker.call('export', { ...model, pages }, null, transfers);
    signal.throwIfAborted();
    return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
