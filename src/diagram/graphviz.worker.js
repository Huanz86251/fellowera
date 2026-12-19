import { instance } from '@viz-js/viz';
import { planGraphvizDrawing } from './graphviz-drawing.js';

self.onmessage = async ({ data: { id, payload: { source, available } } }) => {
  try {
    const viz = await instance();
    self.postMessage({ id, progress: { phase: 'objects' } });
    // Keep the browser's layout environment independent of DOT-specified file locations.
    const rendered = viz.render(source, { format: 'json' });
    const syntax = rendered.errors.find(({ level, message }) => level === 'error' && /syntax error/i.test(message));
    if (rendered.status !== 'success' || syntax) {
      const line = syntax?.message.match(/\bline\s+(\d+)/i)?.[1];
      self.postMessage({ id, value: { issue: { code: 'dotSyntax', ...(line && { line: Number(line) }) } } });
      return;
    }
    const plan = planGraphvizDrawing(JSON.parse(rendered.output), available);
    if (rendered.errors.length && plan.notes) plan.notes.push({ code: 'dotWarning', count: 1 });
    self.postMessage({ id, value: plan });
  } catch {
    self.postMessage({ id, value: { issue: { code: 'dotEngine' } } });
  }
};
