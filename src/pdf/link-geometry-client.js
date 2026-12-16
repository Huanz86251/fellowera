import { runPdfTask } from './pdf-task-client.js';

export function runLinkGeometry(action, payload, signal) {
  return runPdfTask(() => new Worker(new URL('./link-geometry.worker.js', import.meta.url), { type: 'module' }),
    'The PDF link geometry worker stopped.', action, payload, signal);
}
