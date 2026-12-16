import { shapesById } from './catalog.js';
import { boundPoint, boxItem, clamp, edgeItem, inkItem, nearestPort, throughPort } from './model.js';
import { contourPathItem } from './path-pen.js';
import { pathCommand } from './paths.js';
import { distance } from './recognize.js';

export const shapeDragType = 'application/x-strata-shape';
const connectionSides = ['top', 'right', 'bottom', 'left'];

export function drawnConnectorEnd(objects, point, toward, scale, hit, ignore) {
  if (!scale || (hit && hit.id === ignore)) return { point };
  const nearest = nearestPort(hit ? [hit] : objects, point, (hit ? 4 : 18) / scale, ignore);
  if (nearest || !hit) return nearest ?? { point };
  // A body hit belongs to its visible shape. Choose the boundary port facing the other end.
  let best;
  let gap = Infinity;
  for (const side of connectionSides) {
    const port = throughPort(hit, side);
    const offset = distance(port.point, toward);
    if (offset < gap) { best = port; gap = offset; }
  }
  return best ?? { point };
}

export function shapeBoxAt(center, tool) {
  const ratio = shapesById.get(tool)?.ratio ?? 2.3;
  const width = tool === 'swimlane' ? 630 : Math.round(Math.sqrt(9800 * ratio));
  const height = tool === 'swimlane' ? 300 : Math.round(width / ratio);
  const [x, y] = boundPoint([center[0] - width / 2, center[1] - height / 2]);
  return { x, y, width, height };
}

export function boxBetween(start, end, tool, scale, constrained = false) {
  const width = Math.abs(end[0] - start[0]);
  const height = Math.abs(end[1] - start[1]);
  if (tool === 'ellipse' && constrained && Math.max(width, height) * scale >= 7) {
    const size = clamp(Math.max(width, height), 24, 1800);
    const [x, y] = boundPoint(start.map((value, axis) => end[axis] < value ? value - size : value));
    return { x, y, width: size, height: size };
  }
  if (Math.min(width, height) * scale < 7) return shapeBoxAt(start, tool);
  return { x: Math.min(start[0], end[0]), y: Math.min(start[1], end[1]),
    width: clamp(width, 24, 2400), height: clamp(height, 24, 1800) };
}

export function materializeRecognition(recognition, id, style, objects, magnet) {
  if (recognition.kind === 'shape') {
    const box = { ...recognition, width: clamp(recognition.width, 16, 2400), height: clamp(recognition.height, 16, 1800) };
    [box.x, box.y] = boundPoint([box.x, box.y]);
    return { item: boxItem(id, 'shape', recognition.shape, box, { ...style, fill: style.fill ?? 'none' }), recognized: recognition.shape, magnet };
  }
  if (recognition.kind === 'edge') {
    const item = edgeItem(id, recognition.ends, style, objects, magnet, Boolean(recognition.arrow), recognition.elbow ?? null);
    return { item, recognized: recognition.arrow ? 'arrow' : recognition.elbow ? 'elbow' : 'line' };
  }
  if (recognition.kind === 'arc') {
    const [start, first, second, end] = recognition.vertices;
    const commands = [pathCommand('M', ...start), pathCommand('C', ...first, ...second, ...end)];
    return { item: contourPathItem(id, commands, style), recognized: 'curve' };
  }
  return { item: inkItem(id, recognition.points, style, true, false), recognized: 'check' };
}
