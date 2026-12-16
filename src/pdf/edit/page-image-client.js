import { createWorkerClient } from '../../data/client.js';

export async function runPageImages(payload, signal, onProgress) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./page-images.worker.js', import.meta.url), { type: 'module' }), 'worker');
  const dispose = () => worker.close();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const result = await worker.call('images', { ...payload, reportProgress: Boolean(onProgress) }, onProgress);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}
