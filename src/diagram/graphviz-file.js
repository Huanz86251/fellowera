import { readDrawingText, runDrawingLayout } from './source-layout.js';
import { graphvizText, maxGraphvizBytes } from './graphviz-format.js';
import { maxDiagramObjects } from './model.js';
import { cleanPageName, makePage } from './pages.js';
import { importedProject } from './project-import.js';

export async function readGraphvizText(text, available, signal, progress) {
  signal.throwIfAborted();
  if (new TextEncoder().encode(text).length > maxGraphvizBytes) return { issue: { code: 'dotSize' } };
  const source = graphvizText(text);
  if (!source.trim()) return { issue: { code: 'dotEmpty' } };
  if (source.includes('\0')) return { issue: { code: 'dotSyntax' } };
  return runDrawingLayout(new Worker(new URL('./graphviz.worker.js', import.meta.url), { type: 'module' }),
    { source, available }, signal, { unavailable: 'dotEngine', timeout: 'dotTimeout', progress });
}

export async function readGraphvizFile(file, signal, names, progress) {
  const input = await readDrawingText(file, maxGraphvizBytes, 'dotSize', signal);
  if (input.issue) return input;
  const plan = await readGraphvizText(input.text, maxDiagramObjects, signal, progress);
  if (plan.issue) return plan;
  const name = cleanPageName(file.name.replace(/\.(?:dot|gv)$/i, '')) || names.drawing;
  const page = makePage(name, { objects: plan.objects, settings: { hintDismissed: true } });
  return { project: importedProject(name, [page], new Map()), notes: plan.notes,
    summary: { nodeCount: plan.nodeCount, edgeCount: plan.edgeCount, groupCount: plan.groupCount } };
}
