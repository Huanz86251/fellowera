import { createWorksheetWorkerClient } from './locale-client.js';

export function createWorkbookClient() {
  return createWorksheetWorkerClient(new Worker(new URL('./book.worker.js', import.meta.url), { type: 'module' }));
}
