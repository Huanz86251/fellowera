import { runPdfTask } from './pdf-task-client.js';

export function runPrintedWebLinks(input, signal) {
  return runPdfTask(() => new Worker(new URL('./printed-web-links.worker.js', import.meta.url), { type: 'module' }),
    'The PDF address reader stopped.', 'inspect', input, signal);
}
