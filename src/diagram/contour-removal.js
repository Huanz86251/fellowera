import { shapeGeometry } from './catalog.js';
import { contourPoints } from './contour-points.js';
import { contourAnchors, contourBounds, contourCoordinateLimit, contourSectionAt, contourSpans, pathCommand, segmentPoint, splitCubic } from './paths.js';

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const scale = (point, value) => [point[0] * value, point[1] * value];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const norm = ([x, y]) => Math.hypot(x, y);
const distance = (a, b) => norm(subtract(a, b));
const samePoint = (a, b) => distance(a, b) <= 1e-8;
const valueAt = (commands, [index, offset]) => commands[index].values.slice(offset, offset + 2);
const collapsed = (vertices) => vertices.every((point) => samePoint(point, vertices[0]));

function segmentCommand(vertices) {
  return pathCommand(vertices.length === 4 ? 'C' : 'L', ...vertices.slice(1).flat());
}

function restoreCubic(left, right) {
  const [start, first, leftHandle, join] = left;
  const [, rightHandle, last, end] = right;
  const firstOrder = [subtract(join, leftHandle), subtract(rightHandle, join)];
  const secondOrder = [subtract(firstOrder[0], subtract(leftHandle, first)),
    subtract(subtract(last, rightHandle), firstOrder[1])];
  const thirdOrder = [subtract(secondOrder[0], subtract(subtract(leftHandle, first), subtract(first, start))),
    subtract(subtract(subtract(end, last), subtract(last, rightHandle)), secondOrder[1])];
  for (const [order, adjacent] of [firstOrder, secondOrder, thirdOrder].entries()) {
    const [a, b] = adjacent.map((value) => norm(value) ** (1 / (order + 1)));
    if (a + b <= 1e-8) continue;
    const t = a / (a + b);
    if (t <= 1e-8 || 1 - t <= 1e-8) continue;
    const fitted = [start, add(start, scale(subtract(first, start), 1 / t)),
      add(end, scale(subtract(last, end), 1 / (1 - t))), end];
    if (fitted.flat().some((value) => Math.abs(value) > contourCoordinateLimit)) continue;
    const rebuilt = splitCubic(fitted, t);
    if ([left, right].every((part, side) => part.every((value, index) => samePoint(value, rebuilt[side][index])))) return fitted;
  }
  return null;
}

function exactBridge(left, right) {
  if (collapsed(left)) return right;
  if (collapsed(right)) return left;
  if (left.length === 4 && right.length === 4) {
    const restored = restoreCubic(left, right);
    if (restored) return restored;
  }
  const start = left[0], end = right.at(-1);
  const chord = subtract(end, start);
  const square = dot(chord, chord);
  if (!square) return null;
  const allOnChord = [...left, ...right].every((value) => {
    const t = dot(subtract(value, start), chord) / square;
    return t >= 0 && t <= 1 && samePoint(value, add(start, scale(chord, t)));
  });
  if (allOnChord) {
    const at = (vertices) => vertices.map((point) => dot(subtract(point, start), chord) / square);
    return [left, right].every((vertices) => {
      const times = at(vertices);
      return times.every((time) => time >= times[0] && time <= times.at(-1));
    }) ? [start, end] : null;
  }
  return null;
}

function fitSamples(curve, count) {
  return Array.from({ length: count + 1 }, (_, index) => segmentPoint(curve, index / count));
}

function tangent(vertices) {
  const start = vertices[0];
  const next = vertices.find((point) => !samePoint(point, start));
  if (!next) return [0, 0];
  const delta = subtract(next, start);
  return scale(delta, 1 / norm(delta));
}

function handleLimit(point, axis, max) {
  return Math.min(...axis.map((value, i) => value ? (Math.sign(value) * max[i] - point[i]) / value : Infinity));
}

function fitHandles(left, right, start, end, directions, limits, changeAt) {
  let aa = 0, ab = 0, bb = 0, ar = 0, br = 0;
  const targets = left.map((point, index) => [changeAt * index / (left.length - 1), point])
    .concat(right.slice(1).map((point, index) => [changeAt + (1 - changeAt) * (index + 1) / (right.length - 1), point]));
  for (const [t, point] of targets) {
    const s = 1 - t;
    const a = scale(directions[0], 3 * s * s * t);
    const b = scale(directions[1], 3 * s * t * t);
    const residual = subtract(point, segmentPoint([start, start, end, end], t));
    aa += dot(a, a); ab += dot(a, b); bb += dot(b, b);
    ar += dot(a, residual); br += dot(b, residual);
  }
  const det = aa * bb - ab * ab;
  const [maxA, maxB] = limits;
  const clamp = (value, max) => Math.max(0, Math.min(value, max));
  const choices = [[(ar * bb - br * ab) / det, (br * aa - ar * ab) / det],
    ...[0, maxA].map((a) => [a, clamp((br - ab * a) / bb, maxB)]),
    ...[0, maxB].map((b) => [clamp((ar - ab * b) / aa, maxA), b])];
  let best;
  for (const [a, b] of choices) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || a > maxA || b > maxB) continue;
    const error = a * a * aa + 2 * a * b * ab + b * b * bb - 2 * (a * ar + b * br);
    if (!best || error < best.error) best = { error, vertices: [start, add(start, scale(directions[0], a)), add(end, scale(directions[1], b)), end] };
  }
  if (best) {
    best.error = targets.reduce((sum, [t, point]) => {
      const delta = subtract(point, segmentPoint(best.vertices, t));
      return sum + dot(delta, delta);
    }, 0);
  }
  return best;
}

function fittedBridge(left, right, factors) {
  const start = left[0], end = right.at(-1);
  if (left.length === 2 && right.length === 2) return [start, end];
  const scaled = (vertices) => vertices.map((point) => point.map((value, axis) => value * factors[axis]));
  const a = scaled(left), b = scaled(right);
  const ends = [a[0], b.at(-1)];
  const directions = [tangent(a), tangent(b.slice().reverse())];
  const max = factors.map((value) => value * contourCoordinateLimit);
  const limits = ends.map((point, index) => handleLimit(point, directions[index], max));
  const samples = [fitSamples(a, 24), fitSamples(b, 24)];
  let best;
  for (let index = 1; index < 40; index++) {
    const fitted = fitHandles(...samples, ...ends, directions, limits, index / 40);
    if (fitted && (!best || fitted.error < best.error)) best = fitted;
  }
  return best ? best.vertices.map((point) => point.map((value, axis) =>
    Math.max(-contourCoordinateLimit, Math.min(contourCoordinateLimit, value / factors[axis])))) : [start, end];
}

function pointToLine(point, start, end) {
  const direction = subtract(end, start);
  const square = dot(direction, direction);
  const t = square ? Math.max(0, Math.min(1, dot(subtract(point, start), direction) / square)) : 0;
  return distance(point, add(start, scale(direction, t)));
}

function outlineDifference(before, after, factors) {
  const project = (path) => path.flatMap((vertices) => fitSamples(vertices, 40).map((point) =>
    point.map((value, axis) => value * factors[axis])));
  const a = project(before), b = project(after);
  const oneWay = (source, target) => Math.max(...source.map((point) => {
    let closest = Infinity;
    for (let index = 1; index < target.length; index++) closest = Math.min(closest, pointToLine(point, target[index - 1], target[index]));
    return closest;
  }));
  return Math.max(oneWay(a, b), oneWay(b, a));
}

export function contourRemovalTarget(item, point) {
  if (!point || point.anchor) return null;
  const { part, refs: [[command]] } = point;
  const { commands } = item.contours[part];
  const { last, start, end, continuation, offset, local, closed } = contourSectionAt(commands, command);
  const anchors = contourAnchors(local);
  const at = anchors.findIndex(({ refs: [[index]] }) => index + offset === command);
  if (at < 0 || anchors.length < (closed ? 2 : 3)) return null;
  if (at === 0 && commands.slice(end, last).some(({ type }) => type !== 'Z')) return null;
  const segments = Array.from(contourSpans([{ commands: local }]), ({ index, vertices }) => ({ command: local[index], vertices }));
  // An explicitly closed endpoint already supplies the closing edge.
  if (closed && anchors[0].refs.length > 1) segments.pop();
  if (closed && anchors.length === 3 && segments.every(({ vertices }) => vertices.length === 2)) return null;
  const before = at > 0 ? segments[at - 1] : closed ? segments.at(-1) : null;
  const after = segments[at] ?? null;
  const exact = before && after ? exactBridge(before.vertices, after.vertices) : null;
  if (closed && anchors.length === 2 && (exact?.length !== 4 || collapsed(exact))) return null;
  return { part, start, end, offset, continuation, closed, anchors, at, segments, before, after, exact };
}

function retainedMode(commands, anchor, mode) {
  if (!mode || anchor.controls.length !== 2) return undefined;
  const center = valueAt(commands, anchor.refs[0]);
  const [a, b] = anchor.controls.map((ref) => subtract(valueAt(commands, ref), center));
  const product = norm(a) * norm(b);
  if (product > 1e-12 && (dot(a, b) > 0 || Math.abs(a[0] * b[1] - a[1] * b[0]) > 1e-7 * product)) return undefined;
  return mode === 'mirrored' && norm(add(a, b)) > 1e-7 ? 'aligned' : mode;
}

export function planContourRemoval(item, target) {
  const { part, start, end, offset, continuation, closed, anchors, at, segments, before, after, exact } = target;
  const contour = item.contours[part];
  const keep = anchors.filter((_, index) => index !== at);
  const factors = [item.width / 100, item.height / 100];
  const trim = !before || !after;
  const bridge = trim ? null : exact ?? fittedBridge(before.vertices, after.vertices, factors);
  const newEdge = bridge && { command: segmentCommand(bridge), vertices: bridge };
  let edited;
  if (trim) edited = before ? segments.slice(0, -1) : segments.slice(1);
  else if (at === 0) edited = [...segments.slice(1, -1), newEdge];
  else edited = [...segments.slice(0, at - 1), newEdge, ...segments.slice(at + 1)];
  const local = [pathCommand('M', ...edited[0].vertices[0]), ...edited.map(({ command }) => command)];
  if (closed && local.at(-1).type !== 'Z') local.push(pathCommand('Z'));
  const replacement = continuation ? local.slice(1) : local;
  const commands = [...contour.commands.slice(0, start), ...replacement, ...contour.commands.slice(end)];
  const modes = {};
  for (const [key, mode] of Object.entries(contour.anchorModes ?? {})) {
    const index = Number(key);
    if (index < start) modes[index] = mode;
    if (index >= end) modes[index + replacement.length - (end - start)] = mode;
  }
  for (const anchor of contourAnchors(local)) {
    const [index] = anchor.refs[0];
    if (continuation && index === 0 || !keep[index]) continue;
    const mode = contour.anchorModes?.[keep[index].refs[0][0] + offset];
    const retained = retainedMode(local, anchor, mode);
    if (retained) modes[anchor.refs[0][0] + offset] = retained;
  }
  const contours = item.contours.slice();
  const next = { role: contour.role, commands, ...(Object.keys(modes).length > 0 && { anchorModes: modes }) };
  contours[part] = next;
  const updated = { ...item, contours };
  const nextIndex = offset + Math.max(0, at - 1);
  const remaining = contourPoints(updated).filter(({ part: owner, anchor }) => owner === part && !anchor);
  const point = remaining.find(({ refs: [[index]] }) => index === nextIndex) ?? remaining[0];
  const oldEdges = [before, after].filter(Boolean).map(({ vertices }) => vertices);
  const newEdges = trim ? [before ? edited.at(-1).vertices : edited[0].vertices] : [bridge];
  const previewCommands = (edges) => [pathCommand('M', ...edges[0][0]), ...edges.map(segmentCommand)];
  const preview = [previewCommands(oldEdges), previewCommands(newEdges)];
  const [left, top, right, bottom] = contourBounds(preview.map((commands) => ({ commands })));
  const geometry = preview.map((commands) => shapeGeometry(item.shape, { ...item, contours: [{ role: contour.role, commands }] })[0].d);
  const seam = closed && at === 0 && !['solid', 'double'].includes(item.strokeStyle ?? 'solid');
  const kind = trim ? 'trim' : !exact ? 'fit' : seam ? 'seam' : 'exact';
  return { source: item, item: updated, point, kind, before: geometry[0], after: geometry[1],
    error: kind === 'fit' ? outlineDifference(oldEdges, newEdges, factors) : 0,
    bounds: { x: item.x + left * factors[0], y: item.y + top * factors[1],
      width: (right - left) * factors[0], height: (bottom - top) * factors[1] } };
}
