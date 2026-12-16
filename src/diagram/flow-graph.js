import { arrangeFlow, diagramDefaults, edgeItem, edgePath, throughPort } from './model.js';
import { segmentCrossesBox } from './routing.js';

const center = ({ x, y, width, height }) => [x + width / 2, y + height / 2];

function edgeSides(source, target) {
  if (source.id === target.id) return { from: 'right', to: 'top', elbow: 'horizontal' };
  const dx = target.x + target.width / 2 - source.x - source.width / 2;
  const dy = target.y + target.height / 2 - source.y - source.height / 2;
  const across = Math.abs(dx) > (source.width + target.width) / 2 && Math.abs(dx) >= Math.abs(dy) * .75;
  const from = across ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
  const to = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[from];
  return { from, to, elbow: Math.abs(dx) < 1 || Math.abs(dy) < 1 ? null : across ? 'horizontal' : 'vertical' };
}

export function flowConnectors(items, edges, nextId = Math.max(...items.map(({ id }) => id)) + 1) {
  const nodes = new Map(items.map((item) => [item.id, item]));
  const fitting = new Map();
  const usage = (id, side) => {
    const key = id + ':' + side;
    if (!fitting.has(key)) fitting.set(key, []);
    const siblings = fitting.get(key);
    const slot = { index: siblings.length, siblings };
    siblings.push(slot);
    return slot;
  };
  const links = edges.map((edge) => {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    const sides = edgeSides(source, target);
    return { source, target, edge, sides, from: usage(source.id, sides.from), to: usage(target.id, sides.to) };
  });
  const ratio = ({ index, siblings }) => siblings.length === 1 ? .5 : .26 + .48 * index / (siblings.length - 1);
  return links.map(({ source, target, edge: { label, arrow = true, style }, sides, from, to }, index) => {
    const start = throughPort(source, sides.from, ratio(from));
    const end = throughPort(target, sides.to, ratio(to));
    const self = source.id === target.id;
    const edge = edgeItem(nextId + index, [start.point, end.point], { ...diagramDefaults, weight: 2, ...style }, [], 0, arrow, sides.elbow);
    return { ...edge, from: start, to: end, label, fontSize: 14, ...(label && { labelBackground: '#ffffff' }),
      ...(self && { avoidShapes: true }) };
  });
}

export function routeFlowConnector(edge, nodes, rules = [], { detourWhenBlocked = false } = {}) {
  const source = nodes.get(edge.from.port.id);
  const target = nodes.get(edge.to.port.id);
  if (source === target) return edge;
  const crossingCost = 30_000;
  const blockers = [...nodes.values()].filter((node) => node !== source && node !== target).map(({ x, y, width, height }) =>
    ({ left: x - 5, top: y - 5, right: x + width + 5, bottom: y + height + 5 }));
  function cost(item) {
    const path = edgePath(item, nodes);
    const segments = path.slice(1).map((point, index) => [path[index], point]);
    const crossings = blockers.filter((box) => segments.some(([a, b]) => segmentCrossesBox(a, b, box))).length;
    let overlap = 0;
    for (const [[x, y], [nextX, nextY]] of rules) {
      const fixed = x === nextX ? 0 : 1;
      const along = 1 - fixed;
      const low = along ? y : x;
      const high = along ? nextY : nextX;
      const line = fixed ? y : x;
      for (const [a, b] of segments) {
        if (Math.abs(a[fixed] - line) > 11 || Math.abs(b[fixed] - line) > 11) continue;
        const length = Math.min(high, Math.max(a[along], b[along])) - Math.max(low, Math.min(a[along], b[along]));
        overlap += Math.max(0, length);
      }
    }
    return crossings * crossingCost + overlap;
  }
  let best = edge;
  let score = cost(edge);
  if (!score) return edge;
  const [sx, sy] = center(source);
  const [tx, ty] = center(target);
  const across = edge.from.port.side === 'left' || edge.from.port.side === 'right';
  const ends = across ? sy < ty ? ['bottom', 'top'] : ['top', 'bottom'] :
    sx < tx ? ['right', 'left'] : ['left', 'right'];
  const alternate = { ...edge, from: throughPort(source, ends[0], edge.from.port.ratio), to: throughPort(target, ends[1], edge.to.port.ratio),
    elbow: across ? 'vertical' : 'horizontal' };
  for (const option of [edge, alternate]) {
    const positions = option.elbow ? [.5, .35, .65, .2, .8] : [.5];
    for (const bendPosition of positions) {
      const next = bendPosition === .5 ? option : { ...option, bendPosition };
      const penalty = cost(next) + Math.abs(bendPosition - .5) + (option === alternate ? .1 : 0);
      if (penalty < score) { score = penalty; best = next; }
    }
  }
  if (detourWhenBlocked && score >= crossingCost) {
    const detour = { ...best, avoidShapes: true };
    if (cost(detour) < score) return detour;
  }
  return best;
}

function forwardLinks(units, links) {
  const outgoing = new Map(units.map(({ id }) => [id, []]));
  const degree = new Map(units.map(({ id }) => [id, 0]));
  for (const [from, to] of links) {
    outgoing.get(from).push(to);
    degree.set(to, degree.get(to) + 1);
  }
  const active = new Set();
  const visited = new Set();
  const edges = [];
  function visit(from) {
    if (visited.has(from)) return;
    visited.add(from);
    active.add(from);
    for (const to of outgoing.get(from)) {
      if (active.has(to)) continue;
      edges.push({ kind: 'edge', from: { port: { id: from } }, to: { port: { id: to } } });
      visit(to);
    }
    active.delete(from);
  }
  for (const { id } of units) if (!degree.get(id)) visit(id);
  for (const { id } of units) visit(id);
  return edges;
}

export function flowBounds(items) {
  const x = Math.min(...items.map((item) => item.x));
  const y = Math.min(...items.map((item) => item.y));
  return { x, y, width: Math.max(...items.map((item) => item.x + item.width)) - x,
    height: Math.max(...items.map((item) => item.y + item.height)) - y };
}

function fits(area, limits) {
  return area.width <= limits.width && area.height <= limits.height;
}

function grid(units, horizontal, limits) {
  // Compact long or very wide graphs inside the existing canvas and group bounds.
  const primary = horizontal ? 'width' : 'height';
  const cross = horizontal ? 'height' : 'width';
  const goal = Math.ceil(Math.sqrt(units.length));
  const sizes = Array.from({ length: units.length }, (_, i) => i + 1).sort((a, b) => Math.abs(a - goal) - Math.abs(b - goal));
  for (const length of sizes) {
    let across = 0;
    const arranged = [];
    for (let i = 0; i < units.length; i += length) {
      const band = units.slice(i, i + length);
      let ahead = 0;
      for (const item of band) {
        arranged.push({ ...item, x: horizontal ? ahead : across, y: horizontal ? across : ahead });
        ahead += item[primary] + 80;
      }
      across += Math.max(...band.map((item) => item[cross])) + 58;
    }
    if (fits(flowBounds(arranged), limits)) return arranged;
  }
  return null;
}

export function layoutFlowBoxes(units, links, direction, limits) {
  const horizontal = direction === 'LR' || direction === 'RL';
  const reverse = direction === 'RL' || direction === 'BT';
  const ordered = units.map(({ id, width, height }, index) => ({ id, kind: 'shape', shape: 'rectangle', x: 0, y: index, width, height }));
  const forward = forwardLinks(ordered, links);
  const items = [...ordered, ...forward];
  const axis = horizontal ? 'horizontal' : 'vertical';
  const ranked = (rankGap) => arrangeFlow(items, axis, { crossGap: 68, rankGap })?.slice(0, units.length);
  let boxes = ranked(96);
  // Keep the source direction when shorter rank gaps still leave room for connectors.
  if (!boxes || !fits(flowBounds(boxes), limits)) boxes = ranked(32);
  if (!boxes || !fits(flowBounds(boxes), limits)) boxes = grid(units, horizontal, limits);
  if (!boxes) return null;
  const area = flowBounds(boxes);
  return boxes.map((box) => {
    const x = box.x - area.x;
    const y = box.y - area.y;
    return { ...box, x: horizontal && reverse ? area.width - box.width - x : x,
      y: !horizontal && reverse ? area.height - box.height - y : y };
  });
}

export function sharedFlowPath(left, right) {
  const path = [];
  for (let index = 0; index < left.length && left[index] === right[index]; index++) path.push(left[index]);
  return path;
}
