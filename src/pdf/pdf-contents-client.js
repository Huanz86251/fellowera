import { runPdfTask } from './pdf-task-client.js';

export const contentsWorker = () => new Worker(new URL('./pdf-contents.worker.js', import.meta.url), { type: 'module' });

export function prepareContentsCopy(payload, signal) {
  return runPdfTask(contentsWorker, 'Contents preparation stopped. You can try again.', 'prepare', payload, signal);
}
