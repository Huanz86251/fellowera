import { createWorkerClient } from '../data/client.js';

export async function readPortablePdfData(createWorker, input, signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(createWorker(),
    'The PDF data reader stopped. Try opening the file again.');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await worker.call('read', input);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export const openFormData = (input, signal) => readPortablePdfData(
  () => new Worker(new URL('./form-data.worker.js', import.meta.url), { type: 'module' }), input, signal);
