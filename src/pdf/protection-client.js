import { createWorkerClient } from '../data/client.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';

export async function runPdfProtection(operation, data, signal, progress) {
  signal.throwIfAborted();
  const client = createWorkerClient(new Worker(new URL('./protection.worker.js', import.meta.url), { type: 'module' }), 'engine');
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await client.call(operation, { ...data, ...(operation === 'save' && {
      engine: qpdfRuntimeUrl(),
    }) }, progress);
  } finally { signal.removeEventListener('abort', stop); stop(); }
}
