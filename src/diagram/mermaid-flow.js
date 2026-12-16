import { flowBounds, flowConnectors, layoutFlowBoxes, routeFlowConnector, sharedFlowPath } from './flow-graph.js';
import { boxItem, diagramDefaults, maxDiagramObjects, shapeMap } from './model.js';
import { parseMermaidFlow } from './mermaid-source.js';

const nodeStyle = { ...diagramDefaults, fontSize: 17, weight: 2 };
const groupStyle = { ...diagramDefaults, color: '#607e70', fontSize: 16, weight: 1.5, strokeStyle: 'dash' };
const inset = 28;
const groupHeader = 44;
const groupLimits = { width: 2400 - 2 * inset, height: 1800 - groupHeader - inset };
const canvasLimits = { width: 11_500, height: 11_500 };

function labelSize(label) {
  const lines = label.split('\n').map((line) => [...line].reduce((width, char) => width + (char.codePointAt(0) > 0x2ff ? 16 : 9), 0));
  return { width: Math.min(264, Math.max(152, 40 + Math.max(...lines))),
    rows: Math.min(12, lines.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / 203)), 0)) };
}

function nodeBox(node, id) {
  const { width, rows } = labelSize(node.label);
  const height = Math.max(68, 26 + rows * 23);
  const circle = node.shape === 'ellipse' || node.shape === 'double-circle';
  const diamond = node.shape === 'diamond';
  const diameter = Math.max(height + 16, Math.min(260, width - 28));
  const style = diamond ? { ...nodeStyle, color: '#7d6123', fill: '#fcf2da' } : nodeStyle;
  return boxItem(id, 'shape', node.shape, { x: 0, y: 0, width: circle ? diameter : width,
    height: circle ? diameter : diamond ? Math.max(104, height * 1.55) : height }, { ...style, ...node.style }, node.label);
}

export function planMermaidFlow(source, available = maxDiagramObjects) {
  const graph = parseMermaidFlow(source, available);
  return graph.issue ? graph : layoutMermaidDrawing(graph);
}

export function flowNode(item, id, path) {
  const node = nodeBox(item, id);
  const box = path.length ? { ...node, groupIds: path } : node;
  return { box, members: [box] };
}

export function layoutMermaidDrawing(graph, makeNode = flowNode) {
  const { nodes, groups, edges, direction, title, notes } = graph;
  const scopes = new Map();
  const itemsByKey = new Map([...nodes, ...groups].map((item) => [item.key, item]));
  const nativeIds = new Map();
  for (const item of itemsByKey.values()) {
    if (!scopes.has(item.parent)) scopes.set(item.parent, []);
    scopes.get(item.parent).push(item);
  }
  for (const items of scopes.values()) items.sort((a, b) => a.line - b.line);
  let nextId = 1;
  let issue;
  function layerEndpoint(key, parent) {
    let item = itemsByKey.get(key);
    while (item && item.parent !== parent) item = itemsByKey.get(item.parent);
    return item && nativeIds.get(item.key);
  }
  function layout(parent, inherited, path) {
    const direction = parent?.direction ?? inherited;
    const children = scopes.get(parent?.key);
    if (!children) return [];
    const parts = [];
    for (const item of children) {
      const id = nextId++;
      nativeIds.set(item.key, id);
      if (scopes.has(item.key)) {
        const groupPath = [...path, id];
        const children = layout(item, direction, groupPath);
        if (issue) return [];
        const bounds = flowBounds(children);
        const heading = labelSize(item.label);
        const width = Math.max(bounds.width + 2 * inset, heading.width + 28);
        const header = Math.max(groupHeader, 20 + heading.rows * 20);
        const height = bounds.height + header + inset;
        if (height > 1800) { issue = { code: 'layout', line: item.line }; return []; }
        const frame = { ...boxItem(id, 'shape', 'rectangle', { x: 0, y: 0, width, height },
          { ...groupStyle, ...item.style, fill: 'none' }), groupIds: groupPath };
        const caption = { ...boxItem(nextId++, 'text', null, { x: 14, y: 6, width: width - 28, height: header - 8 },
          { ...groupStyle, bold: true, ...item.style }, item.label), groupIds: groupPath };
        parts.push({ box: frame, members: [frame, caption, ...children.map((child) => ({ ...child, x: child.x + inset, y: child.y + header }))] });
      } else {
        const node = makeNode(item, id, path, () => nextId++);
        if (!node) { issue = { code: 'layout', line: item.line }; return []; }
        parts.push(node);
      }
    }
    const links = edges.flatMap((edge) => {
      const from = layerEndpoint(edge.from, parent?.key);
      const to = layerEndpoint(edge.to, parent?.key);
      return from && to && from !== to ? [[from, to]] : [];
    });
    const positions = layoutFlowBoxes(parts.map(({ box }) => box), links, direction, parent ? groupLimits : canvasLimits);
    if (!positions) { issue = { code: 'layout', line: parent?.line }; return []; }
    return parts.flatMap(({ members }, index) => members.map((item) => ({ ...item, x: item.x + positions[index].x, y: item.y + positions[index].y })));
  }

  const boxes = layout(undefined, direction, []);
  if (issue) return { issue };
  const heading = title ? labelSize(title) : null;
  const top = heading ? heading.rows * 32 + 50 : 44;
  const arranged = boxes.map((box) => ({ ...box, x: box.x + 44, y: box.y + top }));
  if (title) {
    const width = Math.max(flowBounds(arranged).width, heading.width + 48);
    arranged.unshift(boxItem(nextId++, 'text', null, { x: 44, y: 18, width: Math.min(width, 2400), height: top - 28 },
      { ...nodeStyle, fontSize: 25, bold: true }, title));
  }
  const subjectIds = new Set(nativeIds.values());
  const shapeNodes = shapeMap(arranged.filter(({ id }) => subjectIds.has(id)));
  const frames = new Set(groups.map(({ key }) => nativeIds.get(key)));
  const obstacles = [...shapeNodes].filter(([id]) => !frames.has(id));
  const links = edges.filter((edge) => !edge.invisible).map((edge) => ({
    source: nativeIds.get(edge.from), target: nativeIds.get(edge.to), label: edge.label,
    arrow: edge.endMarker !== 'none', style: { weight: edge.weight, strokeStyle: edge.strokeStyle, ...edge.style,
      startMarker: edge.startMarker, endMarker: edge.endMarker },
  }));
  const connectors = flowConnectors([...shapeNodes.values()], links, nextId).map((edge) => {
    const source = shapeNodes.get(edge.from.port.id);
    const target = shapeNodes.get(edge.to.port.id);
    const path = sharedFlowPath(source.groupIds ?? [], target.groupIds ?? []);
    const nodes = frames.size ? new Map([...obstacles, [source.id, source], [target.id, target]]) : shapeNodes;
    const routed = routeFlowConnector(edge, nodes);
    return path.length ? { ...routed, groupIds: path } : routed;
  });
  return { objects: [...arranged, ...connectors], notes, nodeCount: nodes.length, groupCount: groups.length, edgeCount: connectors.length };
}
