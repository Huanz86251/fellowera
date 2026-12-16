import { runPdfTask } from './pdf-task-client.js';

export const makePreflightWorker = () => new Worker(new URL('./preflight.worker.js', import.meta.url), { type: 'module' });

export function readPdfWordStructure(file, checked, signal) {
  return runPdfTask(makePreflightWorker, 'The PDF reading tags could not be read.', 'word-structure', { file, checked }, signal);
}
