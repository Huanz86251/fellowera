import { placeBpmnCaptions } from './bpmn-captions.js';
import { maxBpmnSource, readBpmnViews } from './bpmn-source.js';
import { cleanPageName, makePage, maxDiagramPages } from './pages.js';
import { assembleGraphDrawing } from './positioned-graph.js';
import { importedProject } from './project-import.js';
import { decodeSourceXml } from './source-xml.js';

const issue = (code) => ({ issue: { code } });

export async function readBpmnFile(file, signal, labels) {
  signal?.throwIfAborted();
  if (file.size > maxBpmnSource) return issue('size');
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch { signal?.throwIfAborted(); return issue('read'); }
  signal?.throwIfAborted();
  let source;
  try { source = decodeSourceXml(bytes); }
  catch { return issue('encoding'); }
  try {
    const name = cleanPageName(file.name.replace(/\.bpmn(?:\.xml)?$/i, '')) || labels.drawing;
    const views = readBpmnViews(source, maxDiagramPages);
    const pages = [], reviews = new Map(), notes = [];
    for (const [index, view] of views.entries()) {
      const result = assembleGraphDrawing(view);
      if (result.issue) return result;
      const title = cleanPageName(view.title) || (views.length === 1 ? name : labels.page(index + 1));
      const objects = placeBpmnCaptions(result.objects, view.automaticCaptions);
      const page = makePage(title, { objects, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
      pages.push(page);
      reviews.set(page.id, { summary: { ...view.counts, edges: result.edgeCount } });
      notes.push(...result.notes.map((note) => ({ ...note, pageId: page.id, ...(views.length > 1 && { page: page.name }) })));
    }
    return { project: importedProject(name, pages, new Map()), reviews, notes };
  } catch (error) {
    return error.sourceIssue ? { issue: error.sourceIssue } : issue('read');
  }
}
