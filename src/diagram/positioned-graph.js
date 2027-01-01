import { flowBounds, flowConnectors, layoutFlowBoxes, routeFlowConnector, sharedFlowPath } from './flow-graph.js';
import { boxItem, clamp, diagramDefaults, labelOrigin, nearestPort, resolveEnd, shapeMap, validLabelOffset } from './model.js';

const layoutLimits = { width: 11_500, height: 11_500 };
const canvasEdge = 11_800;
const framePadding = 24;
const frameHeader = 40;
const hasPosition = (node) => node.x !== undefined && node.y !== undefined;

export function cubicPoint(a, b, c, d, t) {
  const u = 1 - t;
  return a.map((start, axis) => u ** 3 * start + 3 * u ** 2 * t * b[axis] +
    3 * u * t ** 2 * c[axis] + t ** 3 * d[axis]);
}

function dimensions(record, frame, warn) {
  const size = record.style.fontSize ?? 17;
  const rows = record.label.split('\n');
  const width = Math.max(144, Math.min(290, 36 + Math.max(...rows.map((value) => [...value].reduce((sum, char) =>
    sum + (char.codePointAt(0) > 0x2ff ? size : size * .63), 0)))));
  const height = Math.max(64, 24 + Math.min(8, rows.length) * size * 1.3);
  const box = { width: record.width ?? frame?.width ?? width, height: record.height ?? frame?.height ?? height };
  if (box.width < 16 || box.width > 2400 || box.height < 16 || box.height > 1800 || size < 10 || size > 72 ||
      record.style.weight !== undefined && (record.style.weight < 1 || record.style.weight > 16)) warn('sizes', record.line);
  return { width: clamp(box.width, 16, 2400), height: clamp(box.height, 16, 1800), fontSize: clamp(size, 10, 72) };
}

function shifted(item, dx, dy) {
  return { ...item, x: item.x + dx, y: item.y + dy };
}

function scopesFor(nodes) {
  const scopes = new Map();
  for (const node of nodes) {
    const parent = node.parents.at(-1);
    if (!scopes.has(parent)) scopes.set(parent, []);
    scopes.get(parent).push(node);
  }
  return scopes;
}

function placeNodes(graph, warn) {
  const scopes = scopesFor(graph.nodes);
  const attachedKeys = new Set(graph.links.flatMap(({ from, to }) => [from, to]));
  function childId(key, within) {
    const node = graph.byKey.get(key);
    const at = within === undefined ? -1 : node.parents.indexOf(within);
    return within !== undefined && at < 0 ? undefined : node.parents[at + 1] ?? node.id;
  }
  function arrange(parent) {
    const entries = (scopes.get(parent?.id) ?? []).map((record) => {
      const children = record.grouped ? arrange(record) : [];
      const kids = children.flatMap(({ members }) => members);
      const bounds = kids.length ? flowBounds(kids) : null;
      const infer = bounds ? { x: bounds.x - framePadding, y: bounds.y - frameHeader,
        width: bounds.width + 2 * framePadding, height: bounds.height + frameHeader + framePadding } : null;
      const { width, height, fontSize } = dimensions(record, infer, warn);
      const positioned = hasPosition(record);
      const fixed = positioned || children.some((part) => part.fixed);
      const groupFrame = record.grouped && !record.groupHeader;
      const style = { ...diagramDefaults, weight: 2, ...record.style, fontSize, ...(groupFrame && { fill: record.frameFill ?? 'none' }) };
      style.weight = clamp(style.weight, 1, 16);
      const text = record.kind === 'text' && !record.grouped && !attachedKeys.has(record.key);
      const groupIds = record.grouped ? [...record.parents, record.id] : record.parents;
      const item = { ...boxItem(record.id, text ? 'text' : 'shape', record.shape,
        { x: positioned ? record.x : infer?.x ?? 0, y: positioned ? record.y : infer?.y ?? 0, width, height },
        style, record.label), ...(groupIds.length && { groupIds }), ...((groupFrame || record.frame) && { groupFrame: true }),
        ...(!text && record.contours && { contours: record.contours }) };
      return { item, members: [item, ...kids], fixed };
    });
    const fixed = entries.filter((entry) => entry.fixed);
    const remaining = entries.filter((entry) => !entry.fixed);
    if (!remaining.length) return entries;
    const ids = new Set(remaining.map(({ item }) => item.id));
    const links = graph.links.flatMap(({ from, to }) => {
      const source = childId(from, parent?.id);
      const target = childId(to, parent?.id);
      return ids.has(source) && ids.has(target) && source !== target ? [[source, target]] : [];
    });
    const position = layoutFlowBoxes(remaining.map(({ item }) => item), links, 'LR', layoutLimits);
    if (!position) return [];
    const bounds = fixed.length ? flowBounds(fixed.map(({ item }) => item)) : null;
    const x = bounds ? bounds.x + bounds.width + 96 : (parent?.x ?? 0) + framePadding;
    const y = bounds?.y ?? (parent?.y ?? 0) + frameHeader;
    for (const [index, removed] of remaining.entries()) {
      const next = position[index];
      const dx = next.x + x - removed.item.x;
      const dy = next.y + y - removed.item.y;
      removed.members = removed.members.map((item) => shifted(item, dx, dy));
      removed.item = removed.members[0];
    }
    return entries;
  }
  return arrange().flatMap(({ members }) => members);
}

function alignToCanvas(boxes, links) {
  const area = flowBounds(boxes);
  const bends = links.flatMap(({ bends }) => bends);
  const left = Math.min(area.x, ...bends.map(([x]) => x));
  const top = Math.min(area.y, ...bends.map(([, y]) => y));
  const right = Math.max(area.x + area.width, ...bends.map(([x]) => x));
  const bottom = Math.max(area.y + area.height, ...bends.map(([, y]) => y));
  if (![left, top, right, bottom].every(Number.isFinite) || Math.max(Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom)) > 1e9 ||
      right - left > canvasEdge * 2 || bottom - top > canvasEdge * 2) return null;
  return [clamp(0, -canvasEdge - left, canvasEdge - right), clamp(0, -canvasEdge - top, canvasEdge - bottom)];
}

function savedEndpoint(node, raw, name, offset, bend, fallback, fixed) {
  const pos = raw.ports.get(name);
  const point = fixed ? [node.x + node.width * fixed[0], node.y + node.height * fixed[1]] :
    pos ? [node.x + node.width * pos.ratio[0] + pos.offset[0], node.y + node.height * pos.ratio[1] + pos.offset[1]] :
    offset ? [node.x + node.width / 2 + offset[0], node.y + node.height / 2 + offset[1]] : bend;
  if (!point?.every(Number.isFinite)) return fallback;
  const end = nearestPort([node], point, Infinity, undefined, { outlineRatios: true }) ?? fallback;
  return fixed ? { point, port: { ...end.port, fixed } } : end;
}

function bendStyle(from, to, bends) {
  const near = (a, b) => Math.abs(a - b) <= .02;
  if (!bends.length) return { elbow: null };
  if (bends.length === 2) {
    const [one, two] = bends;
    for (const [axis, direction] of [[0, 'horizontal'], [1, 'vertical']]) {
      const cross = 1 - axis;
      const delta = to[axis] - from[axis];
      const turn = (one[axis] - from[axis]) / delta;
      if (turn >= .08 && turn <= .92 && near(one[axis], two[axis]) && near(one[cross], from[cross]) && near(two[cross], to[cross])) {
        return { elbow: direction, ...(Math.abs(turn - .5) > .001 && { bendPosition: turn }) };
      }
    }
  }
  return { elbow: null, waypoints: bends };
}

// Convert layout coordinates after snapping ports and moving the drawing
// onto the canvas. GraphML offsets already refer to the start of the edge.
function positionedCaptions(raw, from, to, nodes, dx, dy) {
  const rows = raw.labelPositions ?? raw.labelOffsets;
  if (!rows) return;
  const start = resolveEnd(from, nodes);
  const finish = resolveEnd(to, nodes);
  const anchors = rows.map(({ end, at, vector }) => {
    const [x, y] = labelOrigin(end, start, finish);
    const offset = at ? [at[0] + dx - x, at[1] + dy - y] : [start[0] + vector[0] - x, start[1] + vector[1] - y];
    return { end, offset };
  });
  if (anchors.every(a => validLabelOffset(a.offset))) return anchors;
}

export function assembleGraphDrawing(graph) {
  if (graph.issue) return graph;
  const { notes, links, byKey } = graph;
  function warn(code, line) {
    const prior = notes.find((item) => item.code === code);
    if (prior) prior.count++;
    else notes.push({ code, line, count: 1 });
  }
  const placed = placeNodes(graph, warn);
  const offset = placed.length === graph.nodes.length && alignToCanvas(placed, links);
  if (!offset) return { issue: { code: 'bounds' } };
  const [dx, dy] = offset;
  const boxes = placed.map((box) => shifted(box, dx, dy));
  const nodes = shapeMap(boxes);
  const blockers = [...nodes.values()].filter((item) => !item.groupFrame);
  const linksWithIds = links.map(({ from, to, label, style }) => ({
    source: byKey.get(from).id, target: byKey.get(to).id, label, arrow: style.endMarker !== 'none',
    style: { ...style, weight: clamp(style.weight ?? 2, 1, 16) },
  }));
  const connectors = flowConnectors([...nodes.values()], linksWithIds, graph.nodes.length + 1).map((edge, index) => {
    const raw = links[index];
    const fromData = byKey.get(raw.from);
    const toData = byKey.get(raw.to);
    const fromNode = nodes.get(fromData.id);
    const toNode = nodes.get(toData.id);
    const path = sharedFlowPath(fromNode.groupIds ?? [], toNode.groupIds ?? []);
    const context = blockers.length === nodes.size ? nodes : shapeMap([...blockers, fromNode, toNode]);
    const explicit = raw.bends.length || raw.fromOffset || raw.toOffset || raw.fromFixed || raw.toFixed ||
      fromData.ports.get(raw.sourcePort) || toData.ports.get(raw.targetPort);
    const styled = { ...edge, ...(path.length && { groupIds: path }), fontSize: clamp(raw.fontSize ?? edge.fontSize, 10, 72),
      ...(raw.labelBackground && { labelBackground: raw.labelBackground }) };
    if (raw.hideShaft) {
      styled.hideShaft = true;
      if (!raw.labelBackground) delete styled.labelBackground;
    }
    if (!explicit || !hasPosition(fromData) || !hasPosition(toData)) return routeFlowConnector(styled, context);
    const points = raw.bends.map(([x, y]) => [x + dx, y + dy]);
    const from = savedEndpoint(fromNode, fromData, raw.sourcePort, raw.fromOffset, points[0], edge.from, raw.fromFixed);
    const to = savedEndpoint(toNode, toData, raw.targetPort, raw.toOffset, points.at(-1), edge.to, raw.toFixed);
    const geometry = bendStyle(from.point, to.point, points);
    const anchors = positionedCaptions(raw, from, to, nodes, dx, dy);
    if (anchors) {
      styled.labelAnchors = anchors;
      if (!raw.labelBackground) delete styled.labelBackground;
    }
    return { ...styled, from, to, ...geometry, ...(points.length && { avoidShapes: false }) };
  });
  return { objects: [...boxes, ...connectors], nodeCount: boxes.length, edgeCount: connectors.length,
    groupCount: graph.nodes.filter(({ grouped }) => grouped).length, notes };
}
