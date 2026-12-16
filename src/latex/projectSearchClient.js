import { createWorkerClient } from '../data/client.js';
import workerUrl from './project-search.worker.js?worker&url';

export const projectSearchWorkerUrl = workerUrl;

export async function scanProjectSearch(payload, signal) {
  if (signal.aborted) throw signal.reason;
  const client = createWorkerClient(new Worker(projectSearchWorkerUrl, { type: 'module' }));
  let expired = false;
  const stop = () => client.close();
  const deadline = setTimeout(() => { expired = true; stop(); }, 3500);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await client.call('search', payload);
  } catch (error) {
    if (expired) throw new DOMException('Project search exceeded its time limit.', 'TimeoutError');
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
    stop();
  }
}
