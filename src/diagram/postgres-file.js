import { postgresSource, maxPostgresBytes } from './postgres-format.js';
import { maxDiagramObjects } from './model.js';
import { importedDatabaseProject } from './project-import.js';
import { readDrawingText, runDrawingLayout } from './source-layout.js';

export async function readPostgresText(text, available, signal, progress) {
  signal.throwIfAborted();
  if (new TextEncoder().encode(text).length > maxPostgresBytes) return { issue: { code: 'postgresSize' } };
  const source = postgresSource(text);
  if (!source.trim()) return { issue: { code: 'postgresEmpty' } };
  return runDrawingLayout(new Worker(new URL('./postgres.worker.js', import.meta.url), { type: 'module' }),
    { source, available }, signal, { unavailable: 'postgresEngine', timeout: 'postgresTimeout', progress });
}

export async function readPostgresFile(file, signal, labels, progress) {
  const input = await readDrawingText(file, maxPostgresBytes, 'postgresSize', signal);
  if (input.issue) return input;
  const result = await readPostgresText(input.text, maxDiagramObjects, signal, progress);
  return importedDatabaseProject(file.name.replace(/\.sql$/i, ''), result, labels.drawing);
}
