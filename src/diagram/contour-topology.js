import { convertContourSegment, editableContour } from './contour-points.js';
import { fitImportedContour } from './imported-geometry.js';
import { ordinateKind } from './dimensions.js';
import { mapDimensionEnds, nearestPort, resolveDimensionEnd, shapeMap, validConnectorPoint } from './model.js';
import { projectPathCommands } from './paths.js';

export const contourEndpointTolerance = 1e-8;
const portTolerance = .01;
const separation = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

export function editableContourTopology(item) {
  return editableContour(item) && !item.groupFrame && !item.topic && !item.worksheet && !item.databaseTable && !item.databaseColumn;
}

export function worldContourCommands({ x, y, width, height }, commands) {
  return projectPathCommands(commands, [width / 100, 0, 0, height / 100, x, y]);
}

export function projectContourParts(item, frame) {
  return item.contours.map(({ role, commands, anchorModes }) => ({
    ...fitImportedContour(worldContourCommands(item, commands), frame, frame.width, frame.height, role),
    ...(anchorModes && { anchorModes }),
  }));
}

export function rebindContourConnections(objects, changedIds, replacements, editable, { followPort = false } = {}) {
  const originalNodes = shapeMap(objects);
  const nextNodes = shapeMap(replacements);
  const edges = new Map();
  let detached = 0, moved = 0, protectedConnection = false;
  const redirect = (end, edge) => {
    if (!changedIds.has(end.port?.id)) return end;
    const original = resolveDimensionEnd(edge, end, originalNodes);
    const surviving = nextNodes.has(end.port.id);
    if (surviving && separation(original, resolveDimensionEnd(edge, end, nextNodes)) < contourEndpointTolerance) return end;
    if (!editable.has(edge.id) || !validConnectorPoint(original)) { protectedConnection = true; return end; }
    const ordinate = edge.dimension?.kind === ordinateKind;
    if (surviving && (followPort || ordinate)) { moved++; return end; }
    if (ordinate) { detached++; return { point: original }; }
    let attached, best = Infinity;
    for (const replacement of replacements) {
      const port = nearestPort([replacement], original, portTolerance, undefined, { outlineRatios: true });
      if (!port) continue;
      const delta = separation(port.point, original);
      if (delta < best) { best = delta; attached = port; }
    }
    if (attached) return { ...attached, point: original };
    detached++;
    return { point: original };
  };
  for (const edge of objects) {
    if (edge.kind !== 'edge') continue;
    const next = mapDimensionEnds(edge, (end) => redirect(end, edge));
    if (next !== edge) edges.set(edge.id, next);
  }
  return protectedConnection ? { issue: 'protectedConnection' } : { edges, detached, moved };
}

export function planContourSegmentChange(objects, source, segment, editable) {
  if (!segment || !editableContourTopology(source) || !objects.includes(source) || !editable.has(source.id)) {
    return { issue: 'unavailable' };
  }
  const edit = convertContourSegment(source, segment);
  if (edit.issue) return edit;
  const { item, command, point } = edit;
  const connections = rebindContourConnections(objects, new Set([source.id]), [item], editable, { followPort: true });
  if (connections.issue) return connections;
  const [{ values }] = worldContourCommands(source, [command]);
  const after = [segment.projected[0]];
  for (let index = 0; index < values.length; index += 2) after.push(values.slice(index, index + 2));
  return { item, point, type: command.type, before: segment.projected, after, moved: connections.moved,
    objects: objects.map((original) => original === source ? item : original) };
}
