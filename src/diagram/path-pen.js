import { fitImportedContour, importedBox } from './imported-geometry.js';
import { boundPoint, boxItem } from './model.js';
import { contourBounds, maxContourCommands, pathCommand } from './paths.js';

export const pathPenTool = 'path-pen';
export const maxPenAnchors = maxContourCommands - 2;

function snapAngle(dx, dy) {
  const increment = Math.PI / 12;
  const angle = Math.round(Math.atan2(dy, dx) / increment) * increment;
  const length = Math.hypot(dx, dy);
  return [Math.cos(angle) * length, Math.sin(angle) * length];
}

export function penAnchor(previous, start, end, scale, constrained) {
  const origin = previous?.point;
  let point = start;
  if (constrained && origin) {
    const offset = snapAngle(start[0] - origin[0], start[1] - origin[1]);
    point = boundPoint(origin.map((value, i) => value + offset[i]));
  }
  let vector = end.map((value, i) => value - start[i]);
  if (Math.hypot(...vector) * scale < 4) return { point };
  if (constrained) vector = snapAngle(...vector);
  const outgoing = boundPoint(point.map((value, i) => value + vector[i]));
  const incoming = boundPoint(point.map((value, i) => value - vector[i]));
  const tangent = vector.map((value, i) => Math.sign(value) * Math.min(
    Math.abs(outgoing[i] - point[i]), Math.abs(point[i] - incoming[i])));
  return tangent.some(Boolean) ? { point, tangent } : { point };
}

export function canClosePenPath(anchors) {
  return anchors.length > 2 || anchors.length === 2 && anchors.some(({ tangent }) => tangent);
}

function penSegment(from, to) {
  if (!from.tangent && !to.tangent) return pathCommand('L', ...to.point);
  const first = from.tangent ? from.point.map((value, i) => value + from.tangent[i]) : from.point;
  const second = to.tangent ? to.point.map((value, i) => value - to.tangent[i]) : to.point;
  return pathCommand('C', ...first, ...second, ...to.point);
}

export function penPathCommands(anchors, closed = false) {
  if (anchors.length < 2 || anchors.length > maxPenAnchors || closed && !canClosePenPath(anchors)) return null;
  const first = anchors[0];
  const last = anchors.at(-1);
  const commands = [pathCommand('M', ...first.point)];
  anchors.slice(1).forEach((anchor, index) => commands.push(penSegment(anchors[index], anchor)));
  if (closed) {
    if (first.tangent || last.tangent) commands.push(penSegment(last, first));
    commands.push(pathCommand('Z'));
  }
  return commands;
}

export function contourPathItem(id, commands, style) {
  const box = importedBox(contourBounds([{ commands }]), () => {});
  [box.x, box.y] = boundPoint([box.x, box.y]);
  const item = boxItem(id, 'shape', 'rectangle', box, commands.at(-1).type === 'Z' ? style : { ...style, fill: 'none' });
  return { ...item, contours: [fitImportedContour(commands, box, box.width, box.height)] };
}

export function penPathItem(id, anchors, closed, style) {
  const commands = penPathCommands(anchors, closed);
  return commands ? contourPathItem(id, commands, style) : null;
}
