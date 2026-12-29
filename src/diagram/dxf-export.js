import { previewPointPrefix, previewPrefix } from '../shared/text-segments.js';
import { withBackgroundLayers } from './background.js';
import { shapesById } from './catalog.js';
import { worldContourCommands } from './contour-topology.js';
import { defaultDimensionScale, dimensionModes } from './dimensions.js';
import { createDxfDrawing, dxfPosition } from './dxf-writer.js';
import { layerOf, maxLayerName } from './layers.js';
import { resolveEnd, shapeMap } from './model.js';
import { contourSpans, interpolatePoint, pathCommands } from './paths.js';
import { figureBoard } from './scene.js';

const pointPair = (code, [x, y]) => [[code, x], [code + 10, y]];
const samePoint = ([a, b], [c, d]) => a === c && b === d;
const capRatio = 1 / 1.45;

function layerNames(layers) {
  const taken = new Set(['DEFPOINTS']);
  return layers.map((layer) => {
    const preferred = layer.name?.replace(/[<>/\\":;?*|=\x00-\x1f\x7f]/gu, '_').trim() ?? '';
    const base = previewPointPrefix(preferred, 75).trimEnd() || (layer.id === 0 ? '0' : 'Layer ' + layer.id);
    let name = base;
    for (let copy = 2; taken.has(name.toUpperCase()); copy++) {
      const suffix = '-' + copy;
      name = previewPrefix(base, maxLayerName - suffix.length).trimEnd() + suffix;
    }
    taken.add(name.toUpperCase());
    return { ...layer, name };
  });
}

function pathsIn(commands, project) {
  const paths = [];
  for (const command of commands) {
    if (command.type === 'M') paths.push({ commands: [] });
    paths.at(-1)?.commands.push(command);
  }
  const loops = paths.map(({ commands: path }) => ({ start: project(path[0].values), closed: path.at(-1).type === 'Z', spans: [] }));
  for (const { part, vertices } of contourSpans(paths)) {
    const points = vertices.map(project);
    if (points.some((point) => !samePoint(point, points[0]))) loops[part].spans.push(points);
  }
  return loops.filter(({ spans }) => spans.length > 0);
}

function polylinePoints({ start, spans, closed }) {
  const vertices = [start, ...spans.map((span) => span.at(-1))];
  if (closed && samePoint(vertices[0], vertices.at(-1))) vertices.pop();
  return vertices;
}

function cubicCurve(start, spans) {
  const points = [start];
  for (const [first, ...rest] of spans) {
    if (rest.length === 1) points.push(interpolatePoint(first, rest[0], 1 / 3), interpolatePoint(first, rest[0], 2 / 3), rest[0]);
    else points.push(...rest);
  }
  const knots = [0, 0, 0, 0];
  for (let i = 1; i < spans.length; i++) knots.push(i, i, i);
  knots.push(spans.length, spans.length, spans.length, spans.length);
  return { points, knots };
}

function stroke(doc, path, layer, paint, block) {
  if (path.spans.every((span) => span.length === 2)) {
    const points = polylinePoints(path);
    if (!path.closed && points.length === 2) return doc.entity('LINE', layer, paint,
      [[100, 'AcDbLine'], ...dxfPosition(10, points[0]), ...dxfPosition(11, points[1])], block);
    if (points.length < 2) return null;
    return doc.entity('LWPOLYLINE', layer, paint, [[100, 'AcDbPolyline'], [90, points.length], [70, path.closed ? 129 : 128],
      ...points.flatMap((point) => pointPair(10, point))], block);
  }
  const { points, knots } = cubicCurve(path.start, path.spans);
  return doc.entity('SPLINE', layer, paint, [[100, 'AcDbSpline'], [210, 0], [220, 0], [230, 1],
    [70, path.closed ? 9 : 8], [71, 3], [72, knots.length], [73, points.length], [74, 0],
    ...knots.map((knot) => [40, knot]), ...points.flatMap((point) => dxfPosition(10, point))], block);
}

function ellipseShape(item, project, factor) {
  const center = project([item.x + item.width / 2, item.y + item.height / 2]);
  const radiusX = item.width * factor / 2, radiusY = item.height * factor / 2;
  const major = radiusX >= radiusY ? [radiusX, 0] : [0, radiusY];
  return { center, major, ratio: Math.min(radiusX, radiusY) / Math.max(radiusX, radiusY),
    ...(radiusX === radiusY && { radius: radiusX }) };
}

function hatchBoundary(path) {
  const { start, spans } = path;
  const last = spans.at(-1).at(-1);
  const closed = samePoint(last, start) ? spans : [...spans, [last, start]];
  if (closed.every((span) => span.length === 2)) {
    const points = polylinePoints({ start, spans: closed, closed: true });
    if (points.length < 3) return null;
    return [[92, 2], [72, 0], [73, 1], [93, points.length],
      ...points.flatMap((point) => pointPair(10, point)), [97, 0]];
  }
  const edges = closed.flatMap(([from, ...rest]) => {
    if (rest.length === 1) return [[72, 1], ...pointPair(10, from), ...pointPair(11, rest[0])];
    const { points, knots } = cubicCurve(from, [[from, ...rest]]);
    return [[72, 4], [94, 3], [73, 0], [74, 0], [95, knots.length], [96, points.length],
      ...knots.map((knot) => [40, knot]), ...points.flatMap((point) => pointPair(10, point))];
  });
  // DXF 2000 predates the spline-edge fit point count. The last 97 belongs to the boundary.
  return [[92, 0], [93, closed.length], ...edges, [97, 0]];
}

function fill(doc, loops, ellipse, layer, color, block) {
  const boundary = ellipse ? [[[92, 1], [93, 1], [72, 3], ...pointPair(10, ellipse.center), ...pointPair(11, ellipse.major),
    [40, ellipse.ratio], [50, 0], [51, 360], [73, 1], [97, 0]]] : loops.map(hatchBoundary).filter(Boolean);
  if (!boundary.length) return null;
  return doc.entity('HATCH', layer, { color }, [[100, 'AcDbHatch'], ...dxfPosition(10, [0, 0]),
    [210, 0], [220, 0], [230, 1], [2, 'SOLID'], [70, 1], [71, 0], [91, boundary.length], ...boundary.flat(),
    [75, 0], [76, 1], [98, 0]], block);
}

function drawingPaths(doc, drawing, item, project, factor, layer, block) {
  const members = [];
  const parts = item.kind === 'shape' && !item.lanePool ? item.contours ?? shapesById.get(item.shape)?.parts : null;
  for (const [index, path] of drawing.paths.entries()) {
    const commands = parts?.[index] ? worldContourCommands(item, parts[index].commands) : pathCommands(path.d);
    const ellipse = index === 0 && item.shape === 'ellipse' && !item.contours ? ellipseShape(item, project, factor) : null;
    const loops = ellipse ? [] : pathsIn(commands, project);
    if (path.fill && path.fill !== 'none') members.push(fill(doc, loops, ellipse, layer, path.fill, block));
    if (!path.stroke || path.stroke === 'none') continue;
    const pen = { color: path.stroke, width: path.width, dash: path.dash };
    if (ellipse?.radius) {
      members.push(doc.entity('CIRCLE', layer, pen, [[100, 'AcDbCircle'], ...dxfPosition(10, ellipse.center), [40, ellipse.radius]], block));
    } else if (ellipse) {
      members.push(doc.entity('ELLIPSE', layer, pen, [[100, 'AcDbEllipse'], ...dxfPosition(10, ellipse.center), ...dxfPosition(11, ellipse.major),
        [40, ellipse.ratio], [41, 0], [42, Math.PI * 2]], block));
    } else {
      for (const loop of loops) members.push(stroke(doc, loop, layer, pen, block));
    }
  }
  return members.filter(Boolean);
}

function mtext(value) {
  // DXF escapes a literal caret with a space. An empty formatting group
  // separates adjacent percent signs so CAD readers do not expand %%d etc.
  return value.replace(/[\\{}]/gu, '\\$&').replace(/\r\n|[\r\n]/gu, '\\P').replace(/[\x00-\x1f\x7f]/gu, ' ')
    .replace(/\^/gu, '^ ').replace(/%(?=%)/gu, '%{}');
}

function labelChunks(value) {
  const characters = Array.from(value);
  const result = [];
  for (let i = 0; i < characters.length;) {
    let end = Math.min(i + 60, characters.length);
    if (end < characters.length && characters[end - 1] === '^') end--;
    result.push([end < characters.length ? 3 : 1, characters.slice(i, end).join('')]);
    i = end;
  }
  return result;
}

function textLabels(doc, drawing, item, project, factor, layer, block) {
  return drawing.labels.filter(({ value }) => value.trim()).map((label) => {
    const cap = label.fontSize * capRatio;
    const position = project([label.x, label.y - cap]);
    const attachment = label.anchor === 'start' ? 1 : label.anchor === 'end' ? 3 : 2;
    const font = doc.font(label.value, label, label.fontFace ?? item.fontFace);
    const literal = mtext(label.value);
    const formatted = label.underline ? '\\L' + literal + '\\l' : literal;
    const data = [[100, 'AcDbMText'], ...dxfPosition(10, position), [40, cap * factor], [41, 0], [71, attachment],
      [72, 1], [7, font], ...labelChunks(doc.encode(formatted))];
    return doc.entity('MTEXT', layer, { color: label.color }, data, block);
  });
}

function linearDimension(doc, drawing, item, nodes, project, factor, layer) {
  const { dimension, labels } = drawing;
  const label = labels[0];
  const text = item.label.trim();
  if (text.length > 40 || /[\r\n]/u.test(text) || !label || dimension.span <= 0) return null;
  const block = doc.dimensionBlock();
  drawingPaths(doc, drawing, item, project, factor, 0, block);
  textLabels(doc, drawing, item, project, factor, 0, block);
  const { mode } = item.dimension;
  const { name, overrides } = doc.dimensionStyle(label.fontSize * capRatio * factor);
  const first = project(resolveEnd(item.from, nodes)), second = project(resolveEnd(item.to, nodes));
  return doc.entity('DIMENSION', layer, { color: item.color, width: item.weight }, [[100, 'AcDbDimension'],
    [2, block.name], ...dxfPosition(10, project(dimension.points[1])), ...dxfPosition(11, project([label.x, label.y - label.fontSize * capRatio / 2])),
    [70, mode === 'aligned' ? 33 : 32], [1, doc.encode(text ? mtext(text) : '<>')], [3, name],
    [100, 'AcDbAlignedDimension'], ...dxfPosition(13, first), ...dxfPosition(14, second),
    ...(mode === 'aligned' ? [] : [[50, mode === 'vertical' ? 90 : 0], [100, 'AcDbRotatedDimension']]), ...overrides]);
}

function drawingViewport(scene, project) {
  if (!scene.length) {
    const [left, top] = project([0, 0]);
    const [right, bottom] = project([100, 100]);
    return { left, bottom, right, top };
  }
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const { bounds } of scene) {
    const [minX, maxY] = project([bounds.left, bounds.top]);
    const [maxX, minY] = project([bounds.right, bounds.bottom]);
    left = Math.min(left, minX); right = Math.max(right, maxX);
    bottom = Math.min(bottom, minY); top = Math.max(top, maxY);
  }
  return { left, bottom, right, top };
}

export function exportDxf(page, backgrounds, options, signal) {
  signal.throwIfAborted();
  const board = withBackgroundLayers(page, backgrounds);
  const items = new Map(board.objects.map((item) => [item.id, item]));
  const nodes = shapeMap(board.objects);
  const foregroundLayers = new Set((page.layers ?? []).map(({ id }) => id));
  const scale = board.dimensionScale ?? defaultDimensionScale;
  const coordinate = scale.cadSource ?? { origin: [0, 0], factor: scale.factor };
  const { origin, factor } = coordinate;
  const project = ([x, y]) => [origin[0] + x * factor, origin[1] - y * factor];
  const scene = figureBoard(board).filter(({ image, paths, labels }) => !image && (paths.length || labels.length));
  const visible = new Set((board.layers ?? []).filter(({ hidden }) => !hidden).map(({ id }) => id));
  const centerView = scene.filter((drawing) => visible.has(layerOf(drawing)));
  const doc = createDxfDrawing({ layers: layerNames(board.layers ?? []), coordinate, precision: scale.precision,
    unit: scale.unit, version: options.dxfVersion, viewport: drawingViewport(centerView.length ? centerView : scene, project),
    signal, allowEmpty: options.allowEmpty });
  const groups = new Map();
  for (const drawing of scene) {
    signal.throwIfAborted();
    const item = items.get(drawing.id);
    const layer = layerOf(item);
    const native = foregroundLayers.has(layer) && factor === scale.factor && dimensionModes.includes(item.dimension?.mode) &&
      linearDimension(doc, drawing, item, nodes, project, factor, layer);
    const members = native ? [native] : [
      ...drawingPaths(doc, drawing, item, project, factor, layer),
      ...textLabels(doc, drawing, item, project, factor, layer),
    ];
    const group = drawing.groupIds?.[0];
    if (group === undefined) doc.group(members);
    else {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(...members);
    }
  }
  for (const members of groups.values()) doc.group(members);
  return doc.finish();
}
