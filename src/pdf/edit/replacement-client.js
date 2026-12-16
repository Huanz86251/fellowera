import { createWorkerClient } from '../../data/client.js';

export function makeTextEditWorker() {
  return new Worker(new URL('./replacement.worker.js', import.meta.url), { type: 'module' });
}

export function openPdfGlyphReader(file, password, signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(makeTextEditWorker(), 'The character positions could not be read.');
  const close = () => {
    signal.removeEventListener('abort', close);
    worker.close();
  };
  signal.addEventListener('abort', close, { once: true });
  return { close, read: async (page) => (await worker.call('read-glyph-boxes', { file, password, page })).boxes };
}
