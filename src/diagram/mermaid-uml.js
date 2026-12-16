import { entityBox } from './entity-rows.js';
import { flowNode, layoutMermaidDrawing } from './mermaid-flow.js';
import { parseMermaidUml } from './mermaid-uml-source.js';
import { boxItem, diagramDefaults, maxDiagramObjects } from './model.js';

function stateBox(item, id, path) {
  if (!item.pseudo) return flowNode(item, id, path);
  if (item.pseudo === 'choice') return flowNode({ ...item, shape: 'diamond' }, id, path);
  const start = item.pseudo === 'start';
  const box = { ...boxItem(id, 'shape', start ? 'ellipse' : 'double-circle',
    { x: 0, y: 0, width: 28, height: 28 }, { ...diagramDefaults, color: '#233d35', fill: start ? '#233d35' : '#ffffff', weight: 2 }),
  ...(path.length && { groupIds: path }) };
  return { box, members: [box] };
}

export function planMermaidUml(source, available = maxDiagramObjects) {
  const graph = parseMermaidUml(source, available);
  if (graph.issue) return graph;
  return layoutMermaidDrawing(graph, graph.kind === 'class' ? entityBox : stateBox);
}
