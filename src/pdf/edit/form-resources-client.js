import { createWorkerClient } from '../../data/client.js';
import { qpdfRuntimeUrl } from '../qpdf-runtime.js';

export function saveFormResources(bytes, password, signal) {
  return runFormResources('complete', bytes, { password }, signal);
}

export function isolateProtectedFormWidgets(bytes, selected, password, signal) {
  return runFormResources('isolate-widgets', bytes, { password, selected }, signal);
}

async function runFormResources(action, bytes, options, signal) {
  signal.throwIfAborted();
  const client = createWorkerClient(new Worker(new URL('./form-resources.worker.js', import.meta.url), { type: 'module' }),
    'The PDF annotation resources could not be verified.');
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await client.call(action, { bytes, ...options, engine: qpdfRuntimeUrl() }, undefined, [bytes.buffer]);
    signal.throwIfAborted();
    return result.bytes;
  } finally { signal.removeEventListener('abort', stop); stop(); }
}
