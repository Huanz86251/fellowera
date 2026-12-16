import { createWorkerClient } from '../data/client.js';
import { wordRuntime } from './runtime-config.js';
import { isWordManuscript, wordManuscriptLimit } from './wordManuscriptFormat.js';

export async function loadWordManuscript(file, signal, progress, reload = false) {
  if (!isWordManuscript(file.name) || file.size > wordManuscriptLimit) {
    throw new DOMException('Choose a .docx file up to 24 MiB.', 'InvalidWordFile');
  }
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const client = createWorkerClient(new Worker(new URL('./wordManuscript.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await client.call('read', { bytes, runtime: new URL('../' + wordRuntime, location.href).href, reload }, progress, [bytes]);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
