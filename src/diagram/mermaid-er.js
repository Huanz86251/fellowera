import { entityBox } from './entity-rows.js';
import { layoutMermaidDrawing } from './mermaid-flow.js';
import { parseMermaidEr } from './mermaid-er-source.js';
import { maxDiagramObjects } from './model.js';

export function planMermaidEr(source, available = maxDiagramObjects) {
  const graph = parseMermaidEr(source, available);
  if (graph.issue) return graph;
  const plan = layoutMermaidDrawing(graph, entityBox);
  return plan.issue ? plan : { ...plan, fieldCount: graph.fieldCount };
}
