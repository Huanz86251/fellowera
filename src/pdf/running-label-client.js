import { createWorkerClient } from '../data/client.js';

export function runningLabelWorker() {
  return new Worker(new URL('./running-labels.worker.js', import.meta.url), { type: 'module' });
}

export function openRunningLabels(signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(runningLabelWorker(), 'Header and footer preparation stopped. Try preparing the same settings again.');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  async function call(action, payload) {
    signal.throwIfAborted();
    const result = await worker.call(action, payload);
    signal.throwIfAborted();
    return result;
  }
  return { inspect: (file, original) => call('inspect', { file, original }), prepare: (payload) => call('prepare', payload),
    close: () => { signal.removeEventListener('abort', stop); stop(); } };
}

export async function preparePageLabels(payload, signal) {
  const worker = openRunningLabels(signal);
  try {
    return await worker.prepare(payload);
  } finally { worker.close(); }
}
