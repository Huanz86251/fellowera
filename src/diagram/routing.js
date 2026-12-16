import { shapeBounds } from './catalog.js';

const turnCost = 18;
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

function obstacle(node, clearance) {
  const [[left, top], [right, bottom]] = shapeBounds(node.shape, node);
  const margin = clearance + node.weight / 2;
  return { id: node.id, left: left - margin, top: top - margin, right: right + margin, bottom: bottom + margin };
}

function terminal(point, port, box) {
  if (!box) return { point };
  if (port.side === 'left' || port.side === 'right') return { point: [box[port.side], point[1]], axis: 0 };
  return { point: [point[0], box[port.side]], axis: 1 };
}

export function segmentCrossesBox(a, b, { left, top, right, bottom }) {
  if (samePoint(a, b)) return false;
  let start = 0;
  let end = 1;
  for (const [axis, low, high] of [[0, left, right], [1, top, bottom]]) {
    const delta = b[axis] - a[axis];
    if (Math.abs(delta) < .00001) {
      if (a[axis] <= low || a[axis] >= high) return false;
      continue;
    }
    const enter = (low - a[axis]) / delta;
    const leave = (high - a[axis]) / delta;
    start = Math.max(start, Math.min(enter, leave));
    end = Math.min(end, Math.max(enter, leave));
    if (start >= end) return false;
  }
  return true;
}

function clearSegment(a, b, boxes, ignoredId) {
  const left = Math.min(a[0], b[0]);
  const right = Math.max(a[0], b[0]);
  const top = Math.min(a[1], b[1]);
  const bottom = Math.max(a[1], b[1]);
  return !boxes.some((box) => box.id !== ignoredId && left < box.right && right > box.left && top < box.bottom && bottom > box.top);
}

function compact(points) {
  const result = [];
  for (const point of points) {
    if (result.length && samePoint(result.at(-1), point)) continue;
    while (result.length >= 2) {
      const [a, b] = result.slice(-2);
      const axis = a[0] === point[0] && a[0] === b[0] ? 1 : a[1] === point[1] && a[1] === b[1] ? 0 : -1;
      if (axis < 0 || b[axis] < Math.min(a[axis], point[axis]) || b[axis] > Math.max(a[axis], point[axis])) break;
      result.pop();
    }
    result.push(point);
  }
  return result;
}

function bypassAlignedSegment(a, b, boxes) {
  const horizontal = a[1] === b[1];
  const axis = horizontal ? 0 : 1;
  const cross = 1 - axis;
  const [inner, outer, near, far] = horizontal ? ['left', 'right', 'top', 'bottom'] : ['top', 'bottom', 'left', 'right'];
  const blocking = boxes.filter((box) => !clearSegment(a, b, [box]));
  const first = Math.min(...blocking.map((box) => box[inner]));
  const last = Math.max(...blocking.map((box) => box[outer]));
  const [leave, returnAt] = a[axis] <= b[axis] ? [first, last] : [last, first];
  const lanes = [Math.min(...blocking.map((box) => box[near])), Math.max(...blocking.map((box) => box[far]))];
  lanes.sort((one, two) => Math.abs(one - a[cross]) - Math.abs(two - a[cross]));
  const point = (along, across) => horizontal ? [along, across] : [across, along];
  for (const lane of lanes) {
    const path = [a, point(leave, a[cross]), point(leave, lane), point(returnAt, lane), point(returnAt, b[cross]), b];
    if (path.slice(1).every((at, index) => clearSegment(path[index], at, boxes))) return path;
  }
  return null;
}

function simpleRoute(start, end, boxes) {
  const { point: a } = start;
  const { point: b } = end;
  if (a[0] === b[0] || a[1] === b[1]) {
    return clearSegment(a, b, boxes) ? [a, b] : bypassAlignedSegment(a, b, boxes);
  }
  const horizontalFirst = (start.axis === undefined || start.axis === 0 ? 0 : 1) + (end.axis === 0 ? 1 : 0);
  const verticalFirst = (start.axis === undefined || start.axis === 1 ? 0 : 1) + (end.axis === 1 ? 1 : 0);
  const horizontalCorner = [b[0], a[1]];
  const verticalCorner = [a[0], b[1]];
  const corners = horizontalFirst <= verticalFirst ? [horizontalCorner, verticalCorner] : [verticalCorner, horizontalCorner];
  for (const corner of corners) {
    if (clearSegment(a, corner, boxes) && clearSegment(corner, b, boxes)) return [a, corner, b];
  }
  return null;
}

function addCandidate(queue, candidate) {
  let index = queue.length;
  queue.push(candidate);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (queue[parent].rank <= candidate.rank) break;
    queue[index] = queue[parent];
    index = parent;
  }
  queue[index] = candidate;
}

function takeCandidate(queue) {
  const best = queue[0];
  const tail = queue.pop();
  if (!queue.length) return best;
  let index = 0;
  while (index * 2 + 1 < queue.length) {
    let child = index * 2 + 1;
    if (child + 1 < queue.length && queue[child + 1].rank < queue[child].rank) child++;
    if (queue[child].rank >= tail.rank) break;
    queue[index] = queue[child];
    index = child;
  }
  queue[index] = tail;
  return best;
}

// Changes in segment coverage come from rectangle boundaries. The segment on a boundary stays open.
function segmentGrid(xs, ys, boxes) {
  const stride = xs.size;
  const count = stride * ys.size;
  const segments = new Uint8Array(count);
  const changes = new Int16Array(count);
  for (const { left, right, top, bottom } of boxes) {
    for (let row = ys.get(top) + 1; row < ys.get(bottom); row++) {
      changes[row * stride + xs.get(left)]++;
      changes[row * stride + xs.get(right)]--;
    }
  }
  for (let row = 0; row < ys.size; row++) {
    let covered = 0;
    for (let site = row * stride; site < (row + 1) * stride; site++) {
      covered += changes[site];
      if (covered) segments[site] = 1;
    }
  }
  changes.fill(0);
  for (const { left, right, top, bottom } of boxes) {
    for (let col = xs.get(left) + 1; col < xs.get(right); col++) {
      changes[ys.get(top) * stride + col]++;
      changes[ys.get(bottom) * stride + col]--;
    }
  }
  for (let col = 0; col < stride; col++) {
    let covered = 0;
    for (let site = col; site < count; site += stride) {
      covered += changes[site];
      if (covered) segments[site] |= 2;
    }
  }
  return segments;
}

const sortedAxis = (a, b, boxes, low, high) =>
  [...new Set([a, b, ...boxes.flatMap((box) => [box[low], box[high]])])].sort((x, y) => x - y);
const coordinateIndex = (values) => new Map(values.map((value, index) => [value, index]));

function gridRoute(start, end, boxes) {
  const [ax, ay] = start.point;
  const [bx, by] = end.point;
  const xs = sortedAxis(ax, bx, boxes, 'left', 'right');
  const ys = sortedAxis(ay, by, boxes, 'top', 'bottom');
  const xIndex = coordinateIndex(xs);
  const yIndex = coordinateIndex(ys);
  const segments = segmentGrid(xIndex, yIndex, boxes);
  const stride = xs.length;
  const first = yIndex.get(ay) * stride + xIndex.get(ax);
  const last = yIndex.get(by) * stride + xIndex.get(bx);
  const queue = [];
  const costs = new Float64Array(segments.length * 2).fill(Infinity);
  const parents = new Int32Array(costs.length).fill(-1);

  // Keep arrival axes distinct so that turns can be charged during shortest-path search.
  function visit(site, axis, cost, parent) {
    const state = site * 2 + axis;
    const turn = (parent >= 0 && parent % 2 !== axis ? turnCost : 0) + (site === last && end.axis !== undefined && end.axis !== axis ? turnCost : 0);
    const total = cost + turn;
    if (total >= costs[state]) return;
    costs[state] = total;
    parents[state] = parent;
    const remaining = Math.abs(xs[site % stride] - bx) + Math.abs(ys[Math.floor(site / stride)] - by);
    addCandidate(queue, { state, total, rank: total + remaining });
  }
  if (start.axis !== 1) visit(first, 0, 0, -1);
  if (start.axis !== 0) visit(first, 1, 0, -1);

  while (queue.length) {
    const { state, total } = takeCandidate(queue);
    if (costs[state] !== total) continue;
    const site = state >> 1;
    if (site === last) {
      const path = [];
      for (let at = state; at >= 0; at = parents[at]) {
        const index = at >> 1;
        path.push([xs[index % stride], ys[Math.floor(index / stride)]]);
      }
      return path.reverse();
    }
    const col = site % stride;
    const row = Math.floor(site / stride);
    if (col + 1 < stride && !(segments[site] & 1)) visit(site + 1, 0, total + xs[col + 1] - xs[col], state);
    if (col > 0 && !(segments[site - 1] & 1)) visit(site - 1, 0, total + xs[col] - xs[col - 1], state);
    if (row + 1 < ys.length && !(segments[site] & 2)) visit(site + stride, 1, total + ys[row + 1] - ys[row], state);
    if (row > 0 && !(segments[site - stride] & 2)) visit(site - stride, 1, total + ys[row] - ys[row - 1], state);
  }
  return null;
}

function searchRoute(start, end, boxes) {
  // Search nearby shapes first. A route along the search boundary still has to clear the whole drawing.
  if (boxes.length > 32) {
    const [a, b] = [start.point, end.point];
    const margin = 160;
    const left = Math.min(a[0], b[0]) - margin;
    const right = Math.max(a[0], b[0]) + margin;
    const top = Math.min(a[1], b[1]) - margin;
    const bottom = Math.max(a[1], b[1]) + margin;
    const nearby = boxes.filter((box) => left < box.right && right > box.left && top < box.bottom && bottom > box.top);
    if (nearby.length < boxes.length) {
      const local = gridRoute(start, end, nearby);
      if (local?.slice(1).every((point, index) => clearSegment(local[index], point, boxes))) return local;
    }
  }
  return gridRoute(start, end, boxes);
}

export function routeConnector(start, end, fromPort, toPort, nodes, weight) {
  const fromGroups = nodes.get(fromPort?.id)?.groupIds;
  const toGroups = nodes.get(toPort?.id)?.groupIds;
  const blockers = [...nodes.values()].filter((node) => {
    const frame = node.groupFrame && node.groupIds?.at(-1);
    if (!frame || node.id === fromPort?.id || node.id === toPort?.id) return true;
    return !fromGroups?.includes(frame) && !toGroups?.includes(frame);
  });
  // Retry with just the stroke clearance when a port is close to another node.
  for (const clearance of [10 + weight, weight / 2]) {
    const boxes = blockers.map((node) => obstacle(node, clearance));
    const from = terminal(start, fromPort, boxes.find(({ id }) => id === fromPort?.id));
    const to = terminal(end, toPort, boxes.find(({ id }) => id === toPort?.id));
    if (!clearSegment(start, from.point, boxes, fromPort?.id) || !clearSegment(end, to.point, boxes, toPort?.id)) continue;
    const path = simpleRoute(from, to, boxes) ?? searchRoute(from, to, boxes);
    if (path) return compact([start, ...path, end]);
  }
  return null;
}
