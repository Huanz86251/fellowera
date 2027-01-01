import { readExcalidrawImageCrop } from './image-crop.js';
import { nativeImageRotation, readImageFlip, rotateImageFrame } from './image-orientation.js';
import { affinePoint } from '../pdf/affine.js';
import { boxCorners, fitImportedContour, importedBox, importedOutline, sampleDrawingPath } from './imported-geometry.js';
import { embeddedRasterAssets } from './imported-raster.js';
import { boxItem, clamp, imageBoxLimit, importedCaption, inkItem, isNode, maxDiagramObjects, maxEdgeWaypoints, maxStrokePoints,
  nearestPort, throughPort } from './model.js';
import { makePage } from './pages.js';
import { maxFigurePanels, maxPanelName } from './panels.js';
import { importedLayers, importedProject } from './project-import.js';
import { displayName } from './project-file.js';
import { measureFigureText } from './scene.js';
import { sourceIssue } from './source-xml.js';

import { excalidrawCardinality } from './excalidraw-style.js';

const nodes = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'image', 'line', 'arrow']);
const arrows = new Map([
  ['arrow', 'open'], ['bar', 'bar'], ['triangle', 'triangle'], ['triangle_outline', 'hollow'],
  ['diamond', 'diamond'], ['diamond_outline', 'hollow-diamond'], ['circle', 'dot'],
  ['circle_outline', 'circle'], ['dot', 'dot'], ['crowfoot_many', 'crow'],
  ['crowfoot_one', 'bar'], ['crowfoot_one_or_many', 'er-one-many'],
  ['cardinality_one', 'bar'], ['cardinality_many', 'crow'],
  ...[...excalidrawCardinality].map(([native, source]) => [source, native]),
]);
const validColor = (value) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const coordinate = (value) => Number.isFinite(value) && Math.abs(value) <= 1e9;
const renderAngle = (value) => Number.isFinite(value) ? Math.atan2(Math.sin(value), Math.cos(value)) : 0;
const boxDimensions = (element) => [element.x, element.y, element.width, element.height].every(coordinate) &&
  element.width >= 0 && element.height >= 0;
const paintColor = (value, fallback) => validColor(value) ? value.toLowerCase() : fallback;

function artworkStyle(element, label, warn) {
  const color = paintColor(element.strokeColor, '#1e1e1e');
  const fill = paintColor(element.backgroundColor, 'none');
  const strokeStyle = { solid: 'solid', dashed: 'dash', dotted: 'dot' }[element.strokeStyle] ?? 'solid';
  if (Number.isFinite(element.opacity) && element.opacity !== 100 || fill !== 'none' && element.fillStyle && element.fillStyle !== 'solid') {
    warn('appearance');
  }
  const fontSize = Number.isFinite(label?.fontSize) ? clamp(label.fontSize, 10, 72) : 20;
  if (label && fontSize !== (label.fontSize ?? 20)) warn('sizes');
  return { color, fill, strokeStyle, weight: clamp(Number.isFinite(element.strokeWidth) ? element.strokeWidth : 2, 1, 16),
    textColor: paintColor(label?.strokeColor, color), fontSize };
}

function readLabel(element, warn) {
  const source = element?.originalText ?? element?.text;
  if (typeof source !== 'string') return '';
  const plain = source.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  if (plain.length > 160) warn('labels');
  return importedCaption(plain);
}

function rotation(box, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y];
}

function outlineBox(shape, original, angle, warn) {
  return Math.abs(angle) < 1e-7 ? importedBox(boxCorners(original), warn) :
    importedOutline(shape, original, rotation(original, angle), warn);
}

function projectedPoints(element) {
  if (!Array.isArray(element.points) || !element.points.length || !element.points.every((position) =>
    Array.isArray(position) && coordinate(position[0]) && coordinate(position[1]))) return null;
  const points = element.points.map(([x, y]) => [x + element.x, y + element.y]);
  const angle = renderAngle(element.angle);
  if (Math.abs(angle) < 1e-7) return points;
  const matrix = rotation(element, angle);
  return points.map((point) => affinePoint(matrix, point));
}

function closedLine(element, points) {
  if (element.type !== 'line' || !points || points.length < 4) return false;
  const [x, y] = points[0];
  const [a, b] = points.at(-1);
  return element.polygon === true || Math.hypot(x - a, y - b) < .01;
}

function outlineFromPoints(points, style, record, warn) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  const box = importedBox([left, top, right, bottom], warn);
  const commands = sampleDrawingPath(points, 599, warn).map(({ point }, index) => ({ type: index ? 'L' : 'M', values: point }));
  commands.push({ type: 'Z', values: [] });
  return { ...boxItem(record.id, 'shape', 'rectangle', box, style, record.label),
    contours: [fitImportedContour(commands, box, Math.max(16, right - left), Math.max(16, bottom - top))] };
}

function marker(raw, warn) {
  if (raw == null) return 'none';
  if (arrows.has(raw)) return arrows.get(raw);
  warn('markers');
  return 'open';
}

function standaloneBox(element, label, fontSize, warn) {
  const lines = label.split('\n');
  const width = Math.max(element.width, ...lines.map((line) => measureFigureText(line, fontSize) / .89 + .3));
  const height = Math.max(element.height, lines.length * fontSize * 1.19 / .86);
  return importedBox([element.x, element.y, element.x + width, element.y + height], warn);
}

async function materialize(record, context) {
  const { source, id, points, text, label } = record;
  const { warn } = context;
  const style = artworkStyle(source, text, warn);
  const angle = renderAngle(source.angle);
  if (label && Math.abs(angle) > 1e-7) warn('rotatedText');
  if (source.type === 'freedraw') {
    const pressure = source.simulatePressure !== true && Array.isArray(source.pressures) && source.pressures.length === points.length;
    const samples = sampleDrawingPath(points, maxStrokePoints, warn).map(({ point, index }) =>
      [...point, pressure && Number.isFinite(source.pressures[index]) ? clamp(source.pressures[index], 0, 1) : .5]);
    return inkItem(id, samples, style, pressure, pressure);
  }
  if (source.type === 'text') return boxItem(id, 'text', undefined, standaloneBox(source, label, style.fontSize, warn), style, label);
  if (closedLine(source, points)) return outlineFromPoints(points, style, record, warn);
  if (source.type === 'image') {
    const key = typeof source.fileId === 'string' ? source.fileId : null;
    const url = key && context.files && Object.hasOwn(context.files, key) ? context.files[key]?.dataURL : null;
    const image = await context.picture.image(key, url);
    const imageRotation = nativeImageRotation(angle * 180 / Math.PI);
    const limit = imageBoxLimit(imageRotation);
    const box = importedBox(boxCorners(rotateImageFrame(source, imageRotation)), warn, [limit.width, limit.height]);
    const imageCrop = readExcalidrawImageCrop(source.crop);
    const scale = source.scale;
    const nativeScale = Array.isArray(scale) && scale.length === 2 && scale.every((axis) => axis === 1 || axis === -1);
    const imageFlip = nativeScale ? readImageFlip({ horizontal: scale[0] === -1, vertical: scale[1] === -1 }) : undefined;
    if (imageRotation === null || scale != null && !nativeScale || source.crop && !imageCrop) warn('appearance');
    if (image) return { ...boxItem(id, 'image', undefined, box, style, label), asset: image.id,
      ...(imageCrop && { imageCrop }), ...(imageFlip && { imageFlip }), ...(imageRotation && { imageRotation }) };
    warn('images');
    return boxItem(id, 'shape', 'rectangle', box, { ...style, strokeStyle: 'dash', fill: 'none' }, label || context.names.missingImage?.() || 'Image unavailable');
  }
  const shape = source.type === 'rectangle' && source.roundness ? 'rounded' : source.type;
  const { contours, ...box } = outlineBox(shape, source, angle, warn);
  return { ...boxItem(id, 'shape', shape, box, style, label), ...(contours && { contours }) };
}

function insideSite(binding, original, target, position) {
  const fixed = binding.fixedPoint;
  if (binding.mode !== 'inside' || !Array.isArray(fixed) || fixed.length !== 2 ||
      !fixed.every(n => Number.isFinite(n) && n >= 0 && n <= 1) || !original.width || !original.height) return;
  // Bindings use the unrotated frame, independent of the picture's pixel flip.
  // A stale binding must not pull an edited endpoint away from its drawn route.
  const matrix = rotation(original, renderAngle(original.angle));
  const project = ([u, v]) => affinePoint(matrix, [original.x + original.width * u, original.y + original.height * v]);
  const matches = ([x, y]) => Math.hypot(x - position[0], y - position[1]) <= .01;
  const [x, y] = project(fixed);
  // Excalidraw nudges near-center ratios to 0.5001 to stabilize arrow
  // direction. Accept that precise projection without widening the tolerance.
  if (!matches([x, y]) && !matches(project(fixed.map(n => Math.abs(n - .5) < .0001 ? .5001 : n)))) return;
  const site = [(x - target.x) / target.width, (y - target.y) / target.height];
  if (site.every(n => n >= -1e-7 && n <= 1 + 1e-7)) return site.map(n => clamp(n, 0, 1));
}

function materializeEdge(record, shapes, originals, warn) {
  const { source, id, points, text, label } = record;
  function endpoint(position, binding) {
    if (!binding?.elementId) return { point: position };
    const target = shapes.get(binding.elementId);
    if (isNode(target)) {
      const end = nearestPort([target], position, Infinity, undefined, { outlineRatios: true });
      const fixed = insideSite(binding, originals.get(binding.elementId), target, position);
      return fixed && end ? throughPort(target, end.port.side, end.port.ratio, fixed) : end ?? { point: position };
    }
    warn('attachments');
    return { point: position };
  }
  const from = endpoint(points[0], source.startBinding);
  const to = endpoint(points.at(-1), source.endBinding);
  const inside = points.slice(1, -1);
  const waypoints = inside.length > maxEdgeWaypoints ? sampleDrawingPath(inside, maxEdgeWaypoints, warn).map(({ point }) => point) : inside;
  const startMarker = marker(source.startArrowhead, warn);
  const endMarker = marker(source.endArrowhead, warn);
  const style = artworkStyle(source, text, warn);
  const noLine = source.strokeColor === 'transparent' && startMarker === 'none' && endMarker === 'none';
  const markerOnly = source.customData?.strataMarkerOnly === style.color && (startMarker !== 'none' || endMarker !== 'none');
  return { id, kind: 'edge', from, to, ...((noLine || markerOnly) && { hideShaft: true }), startMarker, endMarker, arrow: endMarker !== 'none',
    elbow: null, color: style.color, weight: style.weight, strokeStyle: style.strokeStyle, textColor: style.textColor, fontSize: style.fontSize, label, ...(waypoints.length && { waypoints }) };
}

export async function assembleExcalidrawDrawing(filename, scene, signal, names = {}) {
  if (scene?.type !== 'excalidraw' || ![1, 2].includes(scene.version) || !Array.isArray(scene.elements)) throw sourceIssue('sceneFormat');
  const sources = scene.elements.filter((item) => item && !item.isDeleted);
  if (sources.length > maxDiagramObjects * 2 + maxFigurePanels) throw sourceIssue('capacity');
  const notes = new Map();
  const warn = (code) => notes.set(code, (notes.get(code) ?? 0) + 1);
  const originals = new Map(), boundLabels = new Map();
  for (const source of sources) {
    if (typeof source.id !== 'string' || !source.id || source.id.length > 200 || originals.has(source.id) || !boxDimensions(source)) throw sourceIssue('sceneObjects');
    originals.set(source.id, source);
    if (source.type === 'text' && typeof source.containerId === 'string' && !boundLabels.has(source.containerId)) {
      boundLabels.set(source.containerId, source);
    }
  }
  const consumedLabels = new Set(), records = [], panels = [];
  const pictureContext = { files: scene.files, picture: embeddedRasterAssets(signal), warn, names };
  for (const source of sources) {
    if (source.link) warn('externalLinks');
    if (source.type === 'frame' || source.type === 'magicframe') {
      if (panels.length >= maxFigurePanels) throw sourceIssue('capacity');
      const name = displayName(source.name, names.frame?.(panels.length + 1) ?? 'Frame ' + (panels.length + 1), maxPanelName);
      warn('sceneFrames');
      panels.push({ id: panels.length + 1, name, label: '', ...importedBox(boxCorners(source), warn, [24_000, 24_000]) });
      continue;
    }
    if (!nodes.has(source.type) && source.type !== 'freedraw') { warn('sceneUnsupported'); continue; }
    const linear = source.type === 'arrow' || source.type === 'line';
    const points = linear || source.type === 'freedraw' ? projectedPoints(source) : null;
    if ((linear || source.type === 'freedraw') && (!points || linear && points.length < 2)) throw sourceIssue('sceneObjects');
    const text = source.type === 'text' ? source : boundLabels.get(source.id);
    if (text && text !== source) consumedLabels.add(text.id);
    records.push({ source, id: records.length + 1, text, points, label: readLabel(text, warn), edge: linear && !closedLine(source, points) });
  }
  const members = records.filter(({ source }) => !consumedLabels.has(source.id));
  if (members.length > maxDiagramObjects) throw sourceIssue('capacity');
  const shapes = new Map();
  for (const record of members) if (!record.edge) {
    signal.throwIfAborted();
    shapes.set(record.source.id, await materialize(record, pictureContext));
  }
  const { objects, layers } = importedLayers(members.map((record) => {
    const { source } = record;
    const item = record.edge ? materializeEdge(record, shapes, originals, warn) : shapes.get(source.id);
    const path = Array.isArray(source.groupIds) ? [...new Set(source.groupIds.slice(0, 48).filter((id) => typeof id === 'string' && id.length <= 200))].reverse() : [];
    return { item, path, locked: Boolean(source.locked) };
  }), names.locked);
  if (typeof scene.appState?.viewBackgroundColor === 'string' && scene.appState.viewBackgroundColor.toLowerCase() !== '#ffffff') warn('appearance');
  const title = displayName(filename.replace(/\.(?:excalidraw(?:\.(?:svg|png))?|svg|png)$/i, ''), names.drawing);
  const page = makePage(names.page?.(1) ?? 'Page 1', { objects, layers, panels,
    settings: { tool: 'select', hintDismissed: true, gridOn: scene.appState?.gridModeEnabled === true } });
  const project = importedProject(title, [page], pictureContext.picture.assets);
  return { project, notes: [...notes].map(([code, count]) => ({ code, count })) };
}
