import { createWorkerClient } from '../data/client.js';

export function createWorkbookClient() {
  return createWorkerClient(new Worker(new URL('./book.worker.js', import.meta.url), { type: 'module' }));
}
