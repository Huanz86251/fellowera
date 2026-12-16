import { layerOf, putOnLayer } from './layers.js';
import { flowBounds, flowConnectors, routeFlowConnector } from './flow-graph.js';
import { mindMapTopology, topicDisplayLabel, unfoldTopic } from './mind-map.js';
import { boundPoint, boxItem, clamp, diagramDefaults, edgeItem, edgePath,
  maxDiagramObjects, nextDiagramId, refreshSwimlaneMembership, shapeMap, throughPort } from './model.js';
import { segmentCrossesBox } from './routing.js';
import { measureFigureText, wrapFigureText } from './scene.js';

export const topicRankGap = 58;
export const topicBranchGap = 25;
const leafStyle = { ...diagramDefaults, color: '#607d70', textColor: '#263e35', weight: 1.6, fill: '#ffffff', fontSize: 20 };
const primaryStyle = { ...leafStyle, color: '#3a6b56', fill: '#edf5ee', bold: true };
const rootStyle = { ...primaryStyle, color: '#255143', fill: '#255143', textColor: '#ffffff', fontSize: 24 };
const wire = { ...diagramDefaults, color: '#739083', weight: 1.8 };
const opposite = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' };
const verticalSide = (side) => side === 'top' || side === 'bottom';

export function mindMapTopic(id, label, depth, layout, note = '', { shape = 'rounded', completed, ...paint } = {}) {
  const style = { ...(depth === 0 ? rootStyle : depth === 1 ? primaryStyle : leafStyle), ...paint };
  const size = style.fontSize;
  const measure = (text, fontSize) => measureFigureText(text, fontSize, style);
  const caption = topicDisplayLabel({ label, completed });
  const width = clamp(measure(caption, size) / .89 + 30, 126, 296);
  const lines = wrapFigureText(caption, width * .89, size, measure);
  const height = Math.max(48, Math.ceil(lines.length * size * 1.19 / .86 + 10));
  return { ...boxItem(id, 'shape', shape, { x: 0, y: 0, width, height }, style, label), topic: layout, note,
    ...(completed !== undefined && { completed }) };
}

export function mindMapBranch(id, parent, child, side, bendAt) {
  const vertical = verticalSide(side);
  const from = throughPort(parent, side), to = throughPort(child, opposite[side]);
  const axis = vertical ? 1 : 0;
  const span = to.point[axis] - from.point[axis];
  const bendPosition = span && Number.isFinite(bendAt) ? clamp((bendAt - from.point[axis]) / span, .08, .92) : .5;
  return { ...edgeItem(id, [from.point, to.point], wire, [], 0, false, vertical ? 'vertical' : 'horizontal'),
    from, to, bendPosition, topicBranch: true };
}

function topicTree(topic, direction, depth = 0) {
  const box = mindMapTopic(topic.id, topic.label, depth, direction, topic.notes.join('\n\n'), { ...topic.appearance, completed: topic.completed });
  const item = topic.folded ? { ...box, folded: true } : box;
  return { item, side: topic.side, children: topic.children.map((child) => topicTree(child, direction, depth + 1)) };
}

function splitRootBranches(branches, direction, crossSpan) {
  if (direction === 'down') return [branches, []];
  if (direction === 'up') return [[], branches];
  if (branches.some(({ side }) => side)) {
    return [branches.filter(({ side }) => side !== 'left'), branches.filter(({ side }) => side === 'left')];
  }
  if (direction === 'left') return [[], branches];
  let split = branches.length;
  if (direction === 'balanced' && split > 1) {
    const total = crossSpan(branches);
    let best = Infinity, span = 0;
    for (let index = 0; index < branches.length - 1; index++) {
      span += branches[index].span + (index ? topicBranchGap : 0);
      const mismatch = Math.abs(total - 2 * span - topicBranchGap);
      if (mismatch < best) { best = mismatch; split = index + 1; }
    }
  }
  return [branches.slice(0, split), branches.slice(split)];
}

export function layoutMindMap(outline, direction) {
  const tree = topicTree(outline, direction);
  const vertical = direction === 'down' || direction === 'up';
  const rank = vertical ? 'height' : 'width';
  const cross = vertical ? 'width' : 'height';
  const rankSizes = [];
  const nodes = [], connections = [];
  function crossSpan(children) {
    return children.reduce((sum, branch) => sum + branch.span, Math.max(0, children.length - 1) * topicBranchGap);
  }
  function measure(node, depth) {
    rankSizes[depth] = Math.max(rankSizes[depth] ?? 0, node.item[rank]);
    for (const child of node.children) measure(child, depth + 1);
    node.span = Math.max(node.item[cross], crossSpan(node.children));
  }
  measure(tree, 0);
  const positions = [0];
  for (let depth = 1; depth < rankSizes.length; depth++) {
    positions.push(positions[depth - 1] + rankSizes[depth - 1] / 2 + topicRankGap + rankSizes[depth] / 2);
  }
  function place(item, across, ahead) {
    const [x, y] = vertical ? [across, ahead] : [ahead, across];
    const placed = { ...item, x: x - item.width / 2, y: y - item.height / 2 };
    nodes.push(placed);
    return placed;
  }
  function placeBranches(children, parent, depth, center, sign) {
    let top = center - crossSpan(children) / 2;
    for (const child of children) {
      const across = top + child.span / 2;
      const placed = place(child.item, across, sign * positions[depth]);
      const branchAt = sign * (positions[depth - 1] + rankSizes[depth - 1] / 2 + topicRankGap / 2);
      connections.push({ from: parent.id, to: placed.id, sign, branchAt });
      placeBranches(child.children, placed, depth + 1, across, sign);
      top += child.span + topicBranchGap;
    }
  }
  const root = place(tree.item, 0, 0);
  const [forward, back] = splitRootBranches(tree.children, direction, crossSpan);
  placeBranches(forward, root, 1, 0, 1);
  placeBranches(back, root, 1, 0, -1);
  const [limit] = boundPoint([Infinity, Infinity]);
  const bounds = flowBounds(nodes);
  if (bounds.width > 2 * (limit - 32) || bounds.height > 2 * (limit - 32)) return null;
  const center = [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
  const centered = nodes.map((node) => ({ ...node, x: node.x - center[0], y: node.y - center[1] }));
  const byId = new Map(centered.map((item) => [item.id, item]));
  const axis = vertical ? 1 : 0;
  const edges = connections.map(({ from, to, sign, branchAt }, index) => {
    // Sibling connectors share the middle of the gap between ranks, regardless of topic width.
    const exit = vertical ? (sign === 1 ? 'bottom' : 'top') : (sign === 1 ? 'right' : 'left');
    return mindMapBranch(nodes.length + index + 1, byId.get(from), byId.get(to), exit, branchAt - center[axis]);
  });
  return [...centered, ...edges];
}

export function assembleMindMap(root, direction, links, floating = []) {
  const main = layoutMindMap(root, direction);
  if (!main) return null;
  const bounds = flowBounds([...shapeMap(main).values()]);
  const objects = [...main];
  const gap = 72;
  const rowWidth = Math.max(bounds.width, 800);
  let x = bounds.x, y = bounds.y + bounds.height + gap, height = 0;
  for (const topic of floating) {
    const tree = layoutMindMap(topic, topic.direction ?? 'right');
    if (!tree) return null;
    const box = flowBounds([...shapeMap(tree).values()]);
    if (x > bounds.x && x + box.width > bounds.x + rowWidth) {
      x = bounds.x;
      y += height + gap;
      height = 0;
    }
    const dx = x - box.x, dy = y - box.y;
    const movePort = (end) => ({ ...end, point: [end.point[0] + dx, end.point[1] + dy] });
    for (const item of tree) {
      objects.push(item.kind === 'edge' ? { ...item, from: movePort(item.from), to: movePort(item.to) } :
        { ...item, x: item.x + dx, y: item.y + dy });
    }
    x += box.width + gap;
    height = Math.max(height, box.height);
  }
  const nodes = shapeMap(objects);
  let id = Math.max(...nodes.keys()) + 1;
  const connectors = objects.filter(({ kind }) => kind === 'edge').map((edge) => ({ ...edge, id: id++ }));
  const extra = flowConnectors([...nodes.values()], links, id)
    .map((edge) => routeFlowConnector(edge, nodes, [], { detourWhenBlocked: true }));
  return [...nodes.values(), ...connectors, ...extra];
}

function branchSide(parent, incoming, children) {
  if (incoming) return incoming.from.port.side;
  if (parent.topic === 'down') return 'bottom';
  if (parent.topic === 'up') return 'top';
  if (parent.topic !== 'balanced') return parent.topic;
  const onLeft = children.filter((edge) => edge.from.port.side === 'left').length;
  const onRight = children.filter((edge) => edge.from.port.side === 'right').length;
  return onLeft < onRight ? 'left' : 'right';
}

function positionTopic(item, parent, side, neighbors, boxes) {
  const vertical = verticalSide(side);
  const [ahead, across, size, crossSize] = vertical ? ['y', 'x', 'height', 'width'] : ['x', 'y', 'width', 'height'];
  const forward = side === 'right' || side === 'bottom';
  const [limit] = boundPoint([Infinity, Infinity]);
  const clear = parent[ahead] + (forward ? parent[size] + topicRankGap : -topicRankGap);
  const neighborsAt = neighbors.map((node) => node[ahead] + (forward ? 0 : node[size]));
  const firstNeighbor = neighborsAt.length ? (forward ? Math.min(...neighborsAt) : Math.max(...neighborsAt)) : clear;
  const entry = forward ? Math.max(clear, firstNeighbor) : Math.min(clear, firstNeighbor);
  const rank = forward ? entry : entry - item[size];
  if (rank < -limit || rank + item[size] > limit) return null;
  const maxCross = limit - item[crossSize];
  const first = neighbors.length ? Math.max(...neighbors.map((node) => node[across] + node[crossSize])) + topicBranchGap :
    parent[across] + (parent[crossSize] - item[crossSize]) / 2;
  const preferred = clamp(first, -limit, maxCross);
  const blocked = boxes.filter((box) => rank < box[ahead] + box[size] + 8 && rank + item[size] > box[ahead] - 8)
    .map((box) => [box[across] - item[crossSize] - topicBranchGap, box[across] + box[crossSize] + topicBranchGap]);
  const free = [preferred, ...blocked.flat()].filter((at) => at >= -limit && at <= maxCross &&
    !blocked.some(([start, end]) => at > start && at < end));
  const next = free.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))[0];
  return next === undefined ? null : { ...item, [ahead]: rank, [across]: next };
}

export function addMindMapTopic(objects, selectedId, label, sibling = false) {
  if (objects.length + 2 > maxDiagramObjects) return null;
  const { topics, parents, children } = mindMapTopology(objects);
  const peer = sibling ? parents.get(selectedId) : undefined;
  const parent = topics.get(sibling ? peer?.from.port.id : selectedId);
  if (!parent) return null;
  const branches = children.get(parent.id) ?? [];
  const side = peer?.from.port.side ?? branchSide(parent, parents.get(parent.id), branches);
  const sameSide = branches.filter((edge) => edge.from.port.side === side);
  const anchors = sameSide.map((edge) => topics.get(edge.to.port.id));
  const boxes = objects.filter((item) => !item.lanePool && Number.isFinite(item.width));
  const layerId = layerOf(topics.get(selectedId));
  const topic = mindMapTopic(nextDiagramId(objects), label, parents.has(parent.id) ? 2 : 1, parent.topic);
  const positioned = positionTopic(topic, parent, side, anchors, boxes);
  if (!positioned) return null;
  const child = putOnLayer(positioned, layerId);
  const trunk = sameSide.find((edge) => !edge.avoidShapes && !edge.waypoints?.length && edge.elbow === (verticalSide(side) ? 'vertical' : 'horizontal'));
  const bend = trunk && edgePath(trunk, topics)[1][verticalSide(side) ? 1 : 0];
  let edge = mindMapBranch(nextDiagramId([...objects, child]), parent, child, side, bend);
  const points = edgePath(edge, topics);
  const crosses = boxes.some(({ id, x, y, width, height }) => id !== parent.id &&
    points.slice(1).some((point, index) => segmentCrossesBox(points[index], point, { left: x, top: y, right: x + width, bottom: y + height })));
  if (crosses) edge = { ...edge, avoidShapes: true };
  const next = [...objects.map((item) => item.id === parent.id ? unfoldTopic(item) : item), child, putOnLayer(edge, layerId)];
  return { objects: refreshSwimlaneMembership(next, new Set([child.id])), parent, child };
}
