import { createWorkerClient } from '../data/client.js';

export async function compressPdf(file, settings, signal, progress) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./compression.worker.js', import.meta.url), { type: 'module' }));
  const { port1: rasterHost, port2: rasterPort } = new MessageChannel();
  // Keep PDF parsing and serialization in the worker even when its canvas is unavailable.
  rasterHost.onmessage = async ({ data: { image, settings: imageSettings } }) => {
    if (signal.aborted) return;
    let value;
    try {
      const { recodeImage } = await import('./compression-images.js');
      value = await recodeImage(image, imageSettings, signal);
    } catch { value = null; }
    if (!signal.aborted) rasterHost.postMessage(value, value?.bytes ? [value.bytes.buffer] : []);
  };
  // A failed transfer skips this optional recode, just like a canvas failure.
  rasterHost.onmessageerror = () => {
    if (!signal.aborted) rasterHost.postMessage(null);
  };
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const { bytes, ...outcome } = await worker.call('compress', { file, settings, rasterPort }, progress, [rasterPort]);
    signal.throwIfAborted();
    return { ...outcome, compressed: bytes ? new Blob([bytes], { type: 'application/pdf' }) : null };
  } finally {
    signal.removeEventListener('abort', stop);
    rasterHost.close();
    worker.close();
  }
}
