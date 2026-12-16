import { createWorkerClient } from '../../data/client.js';

export function openPhotoProcessor() {
  return createWorkerClient(new Worker(new URL('./image.worker.js', import.meta.url), { type: 'module' }),
    'The photo processor stopped. Retry this photo.');
}

export async function readPhotoThumbnail(file, settings, signal) {
  return processPhotoFile(file, settings, { preview: true, thumbnail: true }, signal);
}

export async function processPhotoFile(file, settings, options, signal) {
  signal.throwIfAborted();
  const worker = openPhotoProcessor();
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try { return await worker.call('process', { file, settings, ...options }); }
  finally { signal.removeEventListener('abort', stop); stop(); }
}
