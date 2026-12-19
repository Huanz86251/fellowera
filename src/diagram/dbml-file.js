import { dbmlSource, maxDbmlBytes } from './dbml-format.js';
import { maxDiagramObjects } from './model.js';
import { importedDatabaseProject } from './project-import.js';
import { readDrawingText, runDrawingLayout } from './source-layout.js';

export async function readDbmlText(text, available, signal, progress) {
  signal.throwIfAborted();
  if (new TextEncoder().encode(text).length > maxDbmlBytes) return { issue: { code: 'dbmlSize' } };
  const source = dbmlSource(text);
  if (!source.trim()) return { issue: { code: 'dbmlEmpty' } };
  return runDrawingLayout(new Worker(new URL('./dbml.worker.js', import.meta.url), { type: 'module' }),
    { source, available }, signal, { unavailable: 'dbmlEngine', timeout: 'dbmlTimeout', progress });
}

export async function readDbmlFile(file, signal, labels, progress) {
  const input = await readDrawingText(file, maxDbmlBytes, 'dbmlSize', signal);
  if (input.issue) return input;
  const result = await readDbmlText(input.text, maxDiagramObjects, signal, progress);
  return importedDatabaseProject(file.name.replace(/\.dbml$/i, ''), result, labels.drawing);
}
