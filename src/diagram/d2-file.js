import { d2Source, maxD2Bytes } from './d2-format.js';
import { maxDiagramObjects } from './model.js';
import { cleanPageName, makePage, maxDiagramPages } from './pages.js';
import { importedProject } from './project-import.js';
import { readDrawingText, runDrawingLayout } from './source-layout.js';

async function layoutD2(text, available, signal, insert, progress) {
  signal.throwIfAborted();
  if (new TextEncoder().encode(text).length > maxD2Bytes) return { issue: { code: 'd2Size' } };
  const source = d2Source(text);
  if (!source.trim()) return { issue: { code: 'd2Empty' } };
  if (source.includes('\0')) return { issue: { code: 'd2Syntax' } };
  progress?.({ phase: 'layout' });
  return runDrawingLayout(new Worker(new URL('./d2.worker.js', import.meta.url), { type: 'module' }),
    { source, available, limit: maxDiagramPages, insert }, signal,
    { unavailable: 'd2Engine', timeout: 'd2Timeout', milliseconds: 25_000, progress });
}

export async function readD2Text(text, available, signal, progress) {
  const result = await layoutD2(text, available, signal, true, progress);
  return result.issue ? result : result.pages[0];
}

export async function readD2File(file, signal, labels, progress) {
  const input = await readDrawingText(file, maxD2Bytes, 'd2Size', signal);
  if (input.issue) return input;
  const result = await layoutD2(input.text, maxDiagramObjects, signal, false, progress);
  if (result.issue) return result;
  const title = cleanPageName(file.name.replace(/\.d2$/i, '')) || labels.drawing;
  const reviews = new Map();
  const notes = [];
  const pages = result.pages.map((record, index) => {
    const name = record.name ? cleanPageName(record.name) || labels.page(index + 1) : title;
    const { objects, nodeCount, edgeCount, fieldCount, tableCount } = record;
    const page = makePage(name, { objects, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
    reviews.set(page.id, { summary: { nodeCount, edgeCount, fieldCount, tableCount } });
    for (const note of record.notes) notes.push({ ...note, pageId: page.id, ...(result.pages.length > 1 && { page: name }) });
    return page;
  });
  return { project: importedProject(title, pages, new Map()), reviews, notes };
}
