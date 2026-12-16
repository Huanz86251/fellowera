import { contourAnchors, contourCoordinateLimit, contourSpans, interpolatePoint, isLinkedAnchorMode, maxContourCommands, pathCommand, readAnchorModes, segmentPoint, splitCubic } from './paths.js';

export function editableContour(item) {
  return item?.kind === 'shape' && !item.lanePool &&
    item.contours?.some(({ commands }) => commands.some(({ type }) => type === 'L' || type === 'C'));
}

function pointReference(part, command, offset = 0) {
  return { id: [part, command, offset].join('-'), part, refs: [[command, offset]] };
}

export function contourPoints(item) {
  const points = [];
  let number = 0;
  for (const [part, { commands, anchorModes }] of item.contours.entries()) {
    for (const { refs, controls } of contourAnchors(commands)) {
      const id = pointReference(part, ...refs[0]).id;
      const mode = controls.length === 2 ? anchorModes?.[refs[0][0]] ?? 'independent' : undefined;
      const handles = controls.map((ref, index) => ({
        ...pointReference(part, ...ref), anchor: id, number: number + 1, handle: index + 1,
        ...(isLinkedAnchorMode(mode) && { link: { mode, center: refs[0], partner: controls[1 - index] } }),
      }));
      points.push({ id, part, refs, number: ++number, controls: handles, mode }, ...handles);
    }
  }
  return points;
}

export function contourBendPoint(item) {
  if (!editableContour(item) || item.contours.length !== 1) return null;
  const [{ commands }] = item.contours;
  if (commands.length !== 2 || commands[0].type !== 'M' || commands[1].type !== 'C') return null;
  return { id: 'bend', part: 0, refs: [[1, 0], [1, 2]], bend: true };
}

export function contourPointPosition(item, { part, refs, bend }) {
  const commands = item.contours[part].commands;
  const [x, y] = bend ? segmentPoint([[0, 0], ...refs, [1, 4]].map((ref) => pointValues(commands, ref)), .5) :
    pointValues(commands, refs[0]);
  return [item.x + x * item.width / 100, item.y + y * item.height / 100];
}

export function canInsertContourPoint(item) {
  return item.contours.reduce((count, { commands }) => count + commands.length, 0) < maxContourCommands;
}

export function contourSegments(item, points = contourPoints(item)) {
  const anchors = new Map();
  for (const { part, id, refs, anchor } of points) {
    if (anchor) continue;
    for (const [index] of refs) anchors.set(`${part}-${index}`, { id, index: refs[0][0] });
  }
  const segments = [];
  for (const { part, index, commands, from, to, vertices } of contourSpans(item.contours)) {
    if (vertices.every(([x, y]) => x === from.point[0] && y === from.point[1])) continue;
    const projected = vertices.map(([x, y]) => [item.x + x * item.width / 100, item.y + y * item.height / 100]);
    const first = anchors.get(`${part}-${from.index}`), last = anchors.get(`${part}-${to.index}`);
    segments.push({ id: part + '-' + index, part, index, commands, fromIndex: first.index, toIndex: last.index, from: first.id, to: last.id,
      vertices, projected, bounds: controlBounds(projected) });
  }
  return segments;
}

function controlBounds(points) {
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function boundDistance([left, top, right, bottom], [x, y]) {
  return Math.max(left - x, x - right, 0) ** 2 + Math.max(top - y, y - bottom, 0) ** 2;
}

function distanceSquared([a, b], [x, y]) {
  return (a - x) ** 2 + (b - y) ** 2;
}

function closestCubic(vertices, target, limit, precision) {
  let best = null;
  function sample(t, point) {
    const distance = distanceSquared(point, target);
    if (distance < limit) { limit = distance; best = { t, point, distance }; }
  }
  // Each half stays inside its control bounds, including folded and self-crossing curves.
  function visit(points, first, last, depth) {
    const bounds = controlBounds(points);
    if (boundDistance(bounds, target) >= limit) return;
    const [left, right] = splitCubic(points, .5);
    const middle = (first + last) / 2;
    sample(middle, right[0]);
    if (depth === 14 || Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) <= precision) return;
    visit(left, first, middle, depth + 1);
    visit(right, middle, last, depth + 1);
  }
  sample(0, vertices[0]);
  sample(1, vertices[3]);
  visit(vertices, 0, 1, 0);
  return best;
}

function closestLine([from, to], target) {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const t = Math.min(1, Math.max(0, ((target[0] - from[0]) * dx + (target[1] - from[1]) * dy) / (dx ** 2 + dy ** 2)));
  const point = interpolatePoint(from, to, t);
  return { t, point, distance: distanceSquared(point, target) };
}

export function nearestContourSegment(segments, point, radius, clearance) {
  let limit = radius ** 2;
  let closest = null;
  for (const segment of segments) {
    if (boundDistance(segment.bounds, point) >= limit) continue;
    const candidate = segment.projected.length === 2 ? closestLine(segment.projected, point) :
      closestCubic(segment.projected, point, limit, radius / 64);
    if (candidate && candidate.distance < limit) {
      closest = { ...candidate, segment };
      limit = candidate.distance;
    }
  }
  if (closest && [closest.segment.projected[0], closest.segment.projected.at(-1)].every((end) =>
    distanceSquared(end, closest.point) > clearance ** 2)) return closest;
  return null;
}

export function insertContourPoint(item, { part, index, commands, vertices, fromIndex, toIndex }, t) {
  if (!(t > 0 && t < 1) || item.contours[part]?.commands !== commands || !canInsertContourPoint(item)) return null;
  const { type } = commands[index];
  const replacement = type === 'C' ? splitCubic(vertices, t).map((points) => pathCommand('C', ...points.slice(1).flat())) :
    [pathCommand('L', ...interpolatePoint(vertices[0], vertices[1], t)), commands[index]];
  const updated = [...commands.slice(0, index), ...replacement, ...commands.slice(index + 1)];
  const modes = {};
  let revisedAnchors;
  for (const [key, mode] of Object.entries(item.contours[part].anchorModes ?? {})) {
    const original = Number(key);
    const anchor = original < index ? original : original + 1;
    modes[anchor] = mode;
    if (mode === 'mirrored' && type === 'C' && (original === fromIndex || original === toIndex)) {
      revisedAnchors ??= contourAnchors(updated);
      const { refs: [ref], controls: [first, last] } = revisedAnchors.find(({ refs: [[at]] }) => at === anchor);
      const center = pointValues(updated, ref);
      const a = pointValues(updated, first), b = pointValues(updated, last);
      if (center.some((value, axis) => Math.abs(a[axis] + b[axis] - 2 * value) > 1e-8)) modes[anchor] = 'aligned';
    }
  }
  return { item: replaceContour(item, part, updated, modes), point: pointReference(part, index, replacement[0].values.length - 2) };
}

export function convertContourSegment(item, { part, index, commands, vertices, toIndex }) {
  const type = commands[index]?.type;
  if (item.contours[part]?.commands !== commands || !['L', 'C', 'Z'].includes(type)) return { issue: 'unavailable' };
  const start = vertices[0], end = vertices.at(-1);
  if (type === 'C' && start[0] === end[0] && start[1] === end[1]) return { issue: 'coincidentEnds' };
  const closes = type === 'Z';
  if (closes && !canInsertContourPoint(item)) return { issue: 'limit' };

  const command = type === 'C' ? pathCommand('L', ...end) :
    pathCommand('C', ...interpolatePoint(start, end, 1 / 3), ...interpolatePoint(start, end, 2 / 3), ...end);
  const updated = [...commands.slice(0, index), command, ...commands.slice(closes ? index : index + 1)];
  const originalModes = item.contours[part].anchorModes;
  const remapped = closes && originalModes ? Object.fromEntries(Object.entries(originalModes).map(([key, mode]) =>
    [Number(key) < index ? key : Number(key) + 1, mode])) : originalModes;
  const modes = readAnchorModes(remapped, updated);
  const point = command.type === 'C' ? pointReference(part, index) :
    pointReference(part, toIndex, updated[toIndex].values.length - 2);
  return { item: replaceContour(item, part, updated, modes), command, point };
}

function replaceContour(item, part, commands, modes) {
  const contours = item.contours.slice();
  const contour = { ...contours[part], commands };
  if (modes && Object.keys(modes).length) contour.anchorModes = modes;
  else delete contour.anchorModes;
  contours[part] = contour;
  return { ...item, contours };
}

function pointValues(commands, [index, offset]) {
  return commands[index].values.slice(offset, offset + 2);
}

const boundedCoordinate = (value, limit = contourCoordinateLimit) => Math.min(limit, Math.max(-limit, value));

function writePoints(commands, positions) {
  const updated = new Map();
  for (const [[index, offset], [x, y]] of positions) {
    const values = updated.get(index) ?? commands[index].values.slice();
    if (values[offset] === x && values[offset + 1] === y) continue;
    values[offset] = x;
    values[offset + 1] = y;
    updated.set(index, values);
  }
  return updated.size ? commands.map((command, index) => updated.has(index) ?
    { ...command, values: updated.get(index) } : command) : commands;
}

function linkedPositions(item, commands, ref, { mode, center, partner }, target) {
  const anchor = pointValues(commands, center);
  const limit = contourCoordinateLimit;
  const delta = target.map((value, axis) => mode === 'mirrored' ?
    boundedCoordinate(value - anchor[axis], limit - Math.abs(anchor[axis])) : boundedCoordinate(value) - anchor[axis]);
  const lead = delta.map((value, axis) => boundedCoordinate(anchor[axis] + value));
  const opposite = pointValues(commands, partner);
  let proportion = 1;
  if (mode === 'aligned') {
    const length = Math.hypot(delta[0] * item.width, delta[1] * item.height);
    if (!length) return [[ref, lead]];
    const retained = Math.hypot((opposite[0] - anchor[0]) * item.width, (opposite[1] - anchor[1]) * item.height);
    proportion = Math.min(retained / length, ...delta.map((value, axis) =>
      value > 0 ? (limit + anchor[axis]) / value : value < 0 ? (limit - anchor[axis]) / -value : Infinity));
  }
  return [[ref, lead], [partner, delta.map((value, axis) => boundedCoordinate(anchor[axis] - proportion * value))]];
}

export function setContourAnchorMode(item, anchor, active, mode) {
  if (!anchor?.mode || anchor.mode === mode || mode !== 'independent' && !isLinkedAnchorMode(mode)) return item;
  const { part, refs: [center], controls } = anchor;
  const { commands, anchorModes } = item.contours[part];
  const modes = { ...anchorModes };
  const [index] = center;
  if (mode === 'independent') {
    delete modes[index];
    return replaceContour(item, part, commands, modes);
  }
  modes[index] = mode;
  let driven = controls.find(({ id }) => id === active?.id) ?? controls.find(({ refs }) => refs[0][1] === 0) ?? controls[0];
  let other = controls.find((point) => point !== driven);
  const origin = pointValues(commands, center);
  const equalToAnchor = ({ refs: [ref] }) => pointValues(commands, ref).every((value, axis) => value === origin[axis]);
  if (equalToAnchor(driven)) [driven, other] = [other, driven];
  const ref = driven.refs[0];
  const updated = writePoints(commands, linkedPositions(item, commands, ref,
    { mode, center, partner: other.refs[0] }, pointValues(commands, ref)));
  return replaceContour(item, part, updated, modes);
}

export function moveContourPoint(item, point, dx, dy) {
  const { part } = point;
  const { commands, anchorModes } = item.contours[part];
  if (!dx && !dy) return item;
  const refs = [...point.refs, ...(point.controls?.flatMap(({ refs }) => refs) ?? [])];
  const limit = contourCoordinateLimit;
  // At t = 1/2, the two controls together contribute three quarters of the curve's position.
  const factor = point.bend ? 400 / 3 : 100;
  const requested = [dx * factor / item.width, dy * factor / item.height];
  if (point.link) {
    const ref = refs[0];
    const target = pointValues(commands, ref).map((value, axis) => value + requested[axis]);
    const updated = writePoints(commands, linkedPositions(item, commands, ref, point.link, target));
    return updated === commands ? item : replaceContour(item, part, updated, anchorModes);
  }
  const delta = requested.map((value, axis) => {
    const positions = refs.map(([index, offset]) => commands[index].values[offset + axis]);
    return Math.min(limit - Math.max(...positions), Math.max(-limit - Math.min(...positions), value));
  });
  if (!delta.some(Boolean)) return item;
  const positions = refs.map((ref) => [ref, pointValues(commands, ref).map((value, axis) => boundedCoordinate(value + delta[axis]))]);
  return replaceContour(item, part, writePoints(commands, positions), anchorModes);
}
