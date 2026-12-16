import { contourPointPosition, contourPoints, insertContourPoint } from './contour-points.js';
import { contourEndpointTolerance, editableContourTopology, projectContourParts, rebindContourConnections, worldContourCommands } from './contour-topology.js';
import { importedBox } from './imported-geometry.js';
import { boundPoint, maxDiagramObjects, nextDiagramId } from './model.js';
import { contourBounds, contourSectionAt, pathCommand, readContours } from './paths.js';

const endpoint = ({ values }) => values.slice(-2);
const distinct = (first, second) => first.some((value, axis) => Math.abs(value - second[axis]) > contourEndpointTolerance);
const movesFrom = (commands, point) => commands.some(({ values }) =>
  values.some((value, axis) => Math.abs(value - point[axis % 2]) > contourEndpointTolerance));

export function contourCutAnchor(item, point) {
  if (!point || point.anchor) return null;
  const { part, refs: [[command]] } = point;
  const { commands } = item.contours[part];
  const section = contourSectionAt(commands, command);
  const { local, closed, offset } = section;
  const at = command - offset;
  if (closed) {
    if (!movesFrom(local.slice(1), local[0].values)) return null;
  } else {
    if (!(at > 0 && at < local.length - 1) ||
      !movesFrom(local.slice(1, at + 1), local[0].values) ||
      !movesFrom(local.slice(at + 1), endpoint(local[at]))) return null;
  }
  return { ...section, part, at };
}

function cutPiece(role, entries, modes, unlinked) {
  const anchorModes = {};
  for (const [index, { source }] of entries.entries()) {
    if (source !== unlinked && modes?.[source]) anchorModes[index] = modes[source];
  }
  return { role, commands: entries.map(({ command }) => command), anchorModes };
}

function openPieces(part, { at, local, offset }) {
  const entries = local.map((command, index) => ({ command, source: index + offset }));
  const cut = pathCommand('M', ...endpoint(local[at]));
  const before = cutPiece(part.role, entries.slice(0, at + 1), part.anchorModes, at + offset);
  const after = cutPiece(part.role, [{ command: cut }, ...entries.slice(at + 1)], part.anchorModes, at + offset);
  return [before, after];
}

function openedLoop(part, { at, local, offset, root }) {
  const closing = distinct(local[0].values, endpoint(local.at(-2)));
  const drawing = local.slice(1, -1).map((command, index) => ({ command, source: offset + index + 1 }));
  if (closing) drawing.push({ command: pathCommand('L', ...local[0].values), source: root });
  else drawing.at(-1).source = root;
  const cut = pathCommand('M', ...endpoint(local[at]));
  const entries = [{ command: cut }, ...drawing.slice(at), ...drawing.slice(0, at)];
  return cutPiece(part.role, entries, part.anchorModes, at + offset);
}

function replaceSection(part, { start, end, root, last, closed }, pieces) {
  const commands = part.commands.slice(0, start);
  const ranges = {};
  for (const piece of pieces) {
    for (const [key, mode] of Object.entries(piece.anchorModes)) ranges[commands.length + Number(key)] = mode;
    commands.push(...piece.commands);
  }
  if (closed && end < last) commands.push(part.commands[root]);
  const shift = commands.length - end;
  for (const [key, mode] of Object.entries(part.anchorModes ?? {})) {
    const index = Number(key);
    if (index < start) ranges[index] = mode;
    if (index >= end) ranges[index + shift] = mode;
  }
  return { role: part.role, commands: commands.concat(part.commands.slice(end)), anchorModes: ranges };
}

function fittingPiece(item, part) {
  const world = { commands: worldContourCommands(item, part.commands) };
  const box = importedBox(contourBounds([world]));
  const [x, y] = boundPoint([box.x, box.y]);
  const frame = { ...box, x, y };
  return { ...item, ...frame, contours: projectContourParts({ ...item, contours: [part] }, frame) };
}

function buildCutShapes(source, pieces, section, nextId) {
  const { part: index, start, closed } = section;
  const part = source.contours[index];
  if (nextId) {
    const preserveFrame = source.label || source.note || source.targetPageId;
    const first = preserveFrame ? { ...source, contours: [pieces[0]] } : fittingPiece(source, pieces[0]);
    const { note, targetPageId, ...style } = source;
    const second = fittingPiece({ ...style, id: nextId, label: '' }, pieces[1]);
    return { shapes: [first, second], base: 0, secondIndex: 0 };
  }
  const contours = source.contours.slice();
  contours[index] = replaceSection(part, section, pieces);
  return { shapes: [{ ...source, contours }], base: start,
    secondIndex: closed ? start : start + pieces[0].commands.length };
}

function side(item, part, command) {
  const point = contourPoints(item).find((candidate) => !candidate.anchor && candidate.part === part &&
    candidate.refs.some(([index]) => index === command));
  return { item: item.id, point: point.id };
}

export function planContourCut(objects, source, target, editable) {
  if (!objects.includes(source) || !editable.has(source.id) || !editableContourTopology(source)) return { issue: 'unavailable' };
  const prepared = target.point ? { item: source, point: target.point } : insertContourPoint(source, target.segment, target.t);
  if (!prepared) return { issue: 'limit' };
  const section = contourCutAnchor(prepared.item, prepared.point);
  if (!section) return { issue: 'unavailable' };
  const { part: index, start, end, closed } = section;
  const part = prepared.item.contours[index];
  const pieces = closed ? [openedLoop(part, section)] : openPieces(part, section);
  const canSeparate = !closed && prepared.item.contours.length === 1 && start === 0 && end === part.commands.length &&
    source.fill === 'none' && part.role === 'outline' && objects.length < maxDiagramObjects;
  const newId = canSeparate ? nextDiagramId(objects) : undefined;
  const { shapes, base, secondIndex } = buildCutShapes(prepared.item, pieces, section, newId);
  let replacements;
  try { replacements = shapes.map((item) => ({ ...item, contours: readContours(item.contours) })); }
  catch { return { issue: 'limit' }; }
  const connections = rebindContourConnections(objects, new Set([source.id]), replacements, editable);
  if (connections.issue) return connections;
  const [first, second = first] = replacements;
  return { objects: objects.flatMap((item) => item === source ? replacements : [connections.edges.get(item.id) ?? item]),
    endpoints: [side(first, index, base + pieces[0].commands.length - 1), side(second, index, secondIndex)],
    position: contourPointPosition(prepared.item, prepared.point), closed,
    detached: connections.detached, changesFill: !closed && part.role !== 'detail' && source.fill !== 'none',
    changesDashes: ['dash', 'dot', 'dash-dot'].includes(source.strokeStyle), separate: replacements.length > 1 };
}
