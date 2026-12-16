import { createWorkerClient } from '../data/client.js';

export async function runScanCorrection(file, original, settings, signal, pages, report) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./scan-correction.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const inspected = await worker.call('inspect', { file, pages, ...(original !== file && { original }) });
    signal.throwIfAborted();
    if (!settings || inspected.status !== 'ready') return inspected;
    const result = await worker.call('fix', settings, report);
    signal.throwIfAborted();
    return result.bytes ? { status: result.status, changed: result.changed, file: new Blob([result.bytes], { type: 'application/pdf' }) } : result;
  } finally { signal.removeEventListener('abort', stop); worker.close(); }
}
