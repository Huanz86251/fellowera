import { affineBounds, affinePoint, composeAffine } from '../pdf/affine.js';
import { boxCorners, importedBox, importedOutline, sampleDrawingPath } from './imported-geometry.js';
import { embeddedRasterAssets } from './imported-raster.js';
import { boxItem, clamp, inkItem, isNode, maxDiagramObjects, maxEdgeWaypoints, nearestPort, throughPort } from './model.js';
import { cleanPageName, makePage, maxDiagramPages } from './pages.js';
import { maxFigurePanels, maxPanelName } from './panels.js';
import { importedLayers, importedProject } from './project-import.js';
import { displayName } from './project-file.js';
import { measureFigureText } from './scene.js';
import { sourceIssue } from './source-xml.js';
import { tldrawStroke } from './tldraw-ink.js';
import { tldrawLabel, tldrawMarker, tldrawStyle } from './tldraw-style.js';

const geos = new Map([
  ...['rectangle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'octagon', 'star', 'cloud', 'heart',
    'trapezoid', 'parallelogram'].map((shape) => [shape, shape]),
  ['oval', 'pill'], ['rhombus', 'parallelogram'], ['rhombus-2', 'parallelogram-left'],
  ['check-box', 'check-badge'], ['arrow-right', 'block-right'], ['arrow-left', 'block-left'],
  ['arrow-up', 'block-up'], ['arrow-down', 'block-down'],
]);
const artworkTypes = new Set(['geo', 'text', 'note', 'image', 'draw', 'highlight', 'line', 'arrow']);
const coordinate = (value) => Number.isFinite(value) && Math.abs(value) <= 1e9;
const vector = (value) => coordinate(value?.x) && coordinate(value?.y);
const recordId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200;
const byIndex = (first, second) => first.index === second.index ? 0 : first.index < second.index ? -1 : 1;
const terminals = ['start', 'end'];

function collectRecords(input) {
  if (input.length > 50_000) throw sourceIssue('complex');
  const seen = new Set(), pages = [], children = new Map(), bindings = new Map(), images = new Map();
  let name;
  for (const record of input) {
    if (!recordId(record?.id) || seen.has(record.id)) throw sourceIssue('tldrawRecords');
    seen.add(record.id);
    if (record.typeName === 'document') name = record.name;
    if (record.typeName === 'page') {
      if (typeof record.index !== 'string') throw sourceIssue('tldrawRecords');
      pages.push(record);
    } else if (record.typeName === 'shape') {
      if (!recordId(record.parentId) || typeof record.index !== 'string' || typeof record.type !== 'string') throw sourceIssue('tldrawRecords');
      if (!coordinate(record.x) || !coordinate(record.y) || !coordinate(record.rotation ?? 0) ||
          !record.props || typeof record.props !== 'object' || Array.isArray(record.props)) throw sourceIssue('tldrawGeometry');
      if (!children.has(record.parentId)) children.set(record.parentId, []);
      children.get(record.parentId).push(record);
    } else if (record.typeName === 'binding' && record.type === 'arrow' && terminals.includes(record.props?.terminal)) {
      if (!recordId(record.fromId) || !recordId(record.toId)) throw sourceIssue('tldrawRecords');
      if (!bindings.has(record.fromId)) bindings.set(record.fromId, new Map());
      const map = bindings.get(record.fromId);
      if (map.has(record.props.terminal)) throw sourceIssue('tldrawRecords');
      map.set(record.props.terminal, { ...record.props, targetId: record.toId });
    } else if (record.typeName === 'asset' && record.type === 'image') images.set(record.id, record.props);
  }
  if (!pages.length) throw sourceIssue('sceneFormat');
  if (pages.length > maxDiagramPages) throw sourceIssue('pages');
  return { name, pages: pages.sort(byIndex), images, bindings, children };
}

function pageArtwork(page, children, visited, names, warn) {
  const artwork = [], panels = [];
  function visit(parent, transform, groupPath, parentLocked, depth) {
    if (depth > 64) throw sourceIssue('complex');
    for (const source of (children.get(parent) ?? []).sort(byIndex)) {
      const { id, x, y, rotation = 0, type, props } = source;
      if (visited.has(id)) throw sourceIssue('parents');
      visited.add(id);
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      const matrix = composeAffine(transform, [cos, sin, -sin, cos, x, y]);
      const locked = parentLocked || source.isLocked === true;
      const container = type === 'group' || type === 'frame';
      if (props.url && type !== 'embed') warn('externalLinks');
      if (type === 'frame') {
        if (panels.length === maxFigurePanels) throw sourceIssue('capacity');
        const number = panels.length + 1;
        const box = importedBox(affineBounds(matrix, boxCorners(dimensions(source))), warn, [24_000, 24_000]);
        if (typeof props.name === 'string' && props.name.trim().length > maxPanelName) warn('labels');
        panels.push({ ...box, id: number, name: displayName(props.name, names.frame?.(number) ?? 'Frame ' + number, maxPanelName), label: '' });
        warn('sceneFrames');
      } else if (artworkTypes.has(type)) {
        if (artwork.length === maxDiagramObjects) throw sourceIssue('capacity');
        artwork.push({ source, id: artwork.length + 1, matrix, locked, path: groupPath });
      } else if (type !== 'group') warn('sceneUnsupported');
      if (children.has(id)) visit(id, matrix, container ? [...groupPath, id] : groupPath, locked, depth + 1);
    }
  }
  visit(page.id, [1, 0, 0, 1, 0, 0], [], false, 0);
  return { artwork, panels };
}

function dimensions(source) {
  const { type, props } = source;
  const note = type === 'note' ? 200 * (coordinate(props.scale) && props.scale > 0 ? props.scale : 1) : undefined;
  const width = props.w ?? note, height = (props.h ?? note) + (props.growY ?? 0);
  if (!coordinate(width) || !coordinate(height) || width <= 0 || height <= 0) throw sourceIssue('tldrawGeometry');
  return { x: 0, y: 0, width, height };
}

function drawableBox(source, label, style, matrix, warn) {
  if (source.type !== 'text') return dimensions(source);
  const { props } = source;
  const scale = coordinate(props.scale) && props.scale > 0 ? props.scale : 1;
  if (!coordinate(props.w) || props.w <= 0) throw sourceIssue('tldrawGeometry');
  const lines = label.split('\n');
  const width = Math.max(props.w * scale, ...lines.map((line) => measureFigureText(line, style.fontSize) / .89 + 1));
  const height = style.fontSize * 1.45 * lines.length;
  if (Math.abs(matrix[1]) > 1e-7 || matrix[0] < 0) warn('rotatedText');
  return { x: 0, y: 0, width, height };
}

async function shapeItem(record, images, picture, names, signal, warn) {
  const { source, id, matrix } = record;
  const { type, props } = source;
  const { label, emphasis } = tldrawLabel(props, warn);
  const style = tldrawStyle(source, emphasis, warn);
  if (type === 'draw' || type === 'highlight') {
    const scaleX = props.scaleX ?? 1, scaleY = props.scaleY ?? 1;
    if (![scaleX, scaleY].every(coordinate)) throw sourceIssue('tldrawGeometry');
    const points = tldrawStroke(props.segments, ([x, y]) => affinePoint(matrix, [x * scaleX, y * scaleY]), props.isClosed === true, signal, warn);
    if (props.isClosed && props.fill && props.fill !== 'none') warn('appearance');
    if (!points.length) { warn('sceneUnsupported'); return null; }
    return inkItem(id, points, style, props.dash === 'draw' && type !== 'highlight', props.isPen === true);
  }
  const box = drawableBox(source, label, style, matrix, warn);
  record.box = box;
  if (type === 'text') return boxItem(id, 'text', null, importedBox(affineBounds(matrix, boxCorners(box)), warn), style, label);
  const rotated = Math.abs(matrix[1]) > 1e-7 || matrix[0] < 0;
  if (type === 'image') {
    const bounds = importedBox(affineBounds(matrix, boxCorners(box)), warn);
    const assetId = typeof props.assetId === 'string' ? props.assetId : null;
    const asset = await picture.image(assetId, images.get(assetId)?.src);
    if (rotated || props.flipX || props.flipY || props.crop) warn('appearance');
    if (asset) return { ...boxItem(id, 'image', null, bounds, style, ''), asset: asset.id };
    warn('images');
    return boxItem(id, 'shape', 'rectangle', bounds, { ...style, strokeStyle: 'dash', fill: 'none' },
      names.missingImage?.() ?? 'Image unavailable');
  }
  const shape = type === 'note' ? 'note' : geos.get(props.geo) ?? 'rectangle';
  if (type === 'geo' && !geos.has(props.geo)) warn('shapes');
  if (rotated && label) warn('rotatedText');
  if (label && (props.align && props.align !== 'middle' || props.verticalAlign && props.verticalAlign !== 'middle')) warn('labels');
  const flip = props.flipX || props.flipY;
  const shapeMatrix = flip ? composeAffine(matrix, [props.flipX ? -1 : 1, 0, 0, props.flipY ? -1 : 1,
    props.flipX ? box.width : 0, props.flipY ? box.height : 0]) : matrix;
  const { contours, ...bounds } = rotated || flip ? importedOutline(shape, box, shapeMatrix, warn) :
    importedBox(affineBounds(matrix, boxCorners(box)), warn);
  return { ...boxItem(id, 'shape', shape, bounds, style, label), ...(contours && { contours }) };
}

function linePoints(props) {
  if (props.points && typeof props.points === 'object') return Object.values(props.points).sort(byIndex);
  if (props.handles && typeof props.handles === 'object') return Object.values(props.handles).sort(byIndex);
  return [props.start, props.end];
}

// tldraw uses the specified anchor for both ends on the same shape and
// for the outer end when one bound shape contains the other in page space.
function forcedAnchors(targets, nodes) {
  const [a, b] = targets.map(binding => binding && nodes.get(binding.targetId));
  if (!a?.box || !b?.box) return [false, false];
  if (a === b) return [true, true];
  const bounds = record => affineBounds(record.matrix, boxCorners(record.box));
  const contains = (outer, inner) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
  const first = bounds(a), second = bounds(b);
  return contains(first, second) ? [true, false] : [false, contains(second, first)];
}

function boundTerminal(point, binding, nodes, matrix, warn, forcePrecise) {
  const fallback = affinePoint(matrix, vector(point) ? [point.x, point.y] : [0, 0]);
  const target = binding && nodes.get(binding.targetId);
  if (!isNode(target?.item)) {
    if (binding) warn('attachments');
    if (!vector(point) && !binding) throw sourceIssue('endpoints');
    return { point: fallback };
  }
  const { box, item } = target;
  const center = [item.x + item.width / 2, item.y + item.height / 2];
  const anchor = binding.normalizedAnchor;
  // isExact controls clipping to the rim. isPrecise selects the anchor.
  // Older inline bindings predate isPrecise and use a supplied off-center point.
  const precise = forcePrecise || binding.isPrecise === true ||
    (binding.type === 'binding' && binding.isPrecise === undefined && vector(anchor));
  if (!precise) return { point: center, center, item, fixed: binding.isExact === true ? [.5, .5] : undefined };
  if (!vector(anchor)) {
    if (binding.isExact) warn('attachments');
    return { point: center, center, item };
  }
  // Rotate the anchor with its owner before normalizing into the editable
  // frame. Large contours shrink to fit, small ones have extra padding.
  const [left, top, right, bottom] = affineBounds(target.matrix, boxCorners(box));
  // Match the editor's 0.1% inset for handles at the edge of the box.
  const [x, y] = affinePoint(target.matrix, [box.width * clamp(anchor.x, .001, .999), box.height * clamp(anchor.y, .001, .999)]);
  const u = clamp((x - item.x) / Math.max(right - left, item.width), 0, 1);
  const v = clamp((y - item.y) / Math.max(bottom - top, item.height), 0, 1);
  const reference = [item.x + u * item.width, item.y + v * item.height];
  const exact = binding.isExact === true && anchor.x >= 0 && anchor.x <= 1 && anchor.y >= 0 && anchor.y <= 1;
  if (binding.isExact && !exact) warn('attachments');
  return { point: reference, center, item, precise, fixed: exact ? [u, v] : undefined };
}

function facingPort(terminal, other) {
  const { point, center, item, precise, fixed } = terminal;
  if (!item) return { point };
  const aim = precise && Math.hypot(point[0] - center[0], point[1] - center[1]) > 1e-7 ? point : other.point;
  const [dx, dy] = aim.map((value, index) => value - center[index]);
  const direction = dx || dy ? [dx, dy] : [1, 0];
  const ratio = Math.max(Math.abs(direction[0]) * 2 / item.width, Math.abs(direction[1]) * 2 / item.height);
  const rim = center.map((value, index) => value + direction[index] / ratio);
  const nearest = nearestPort([item], rim, Infinity, undefined, { outlineRatios: true });
  if (fixed && nearest) return throughPort(item, nearest.port.side, nearest.port.ratio, fixed);
  return nearest ?? { point };
}

function curveWaypoints(start, end, bend) {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  const length = Math.hypot(dx, dy);
  if (length < .1 || Math.abs(bend) < .1) return [];
  const halfAngle = 2 * Math.atan2(2 * Math.abs(bend), length);
  const radius = length ** 2 / (8 * Math.abs(bend)) + Math.abs(bend) / 2;
  const sign = Math.sign(bend);
  // The arc goes through the two terminals and a midpoint offset by the signed bend.
  return Array.from({ length: 11 }, (_, index) => {
    const angle = halfAngle * ((index + 1) / 6 - 1);
    const along = radius * Math.sin(angle);
    const across = bend + sign * radius * (Math.cos(angle) - 1);
    return [start[0] + dx / 2 + (dx * along - dy * across) / length,
      start[1] + dy / 2 + (dy * along + dx * across) / length];
  });
}

function connector(record, nodes, bindings, warn) {
  const { source, id, matrix } = record;
  const { type, props } = source;
  const arrow = type === 'arrow';
  let from, to, route = {};
  if (arrow) {
    const targets = terminals.map((name) => {
      const point = props[name];
      return bindings?.get(name) ?? (point?.type === 'binding' && { ...point, targetId: point.boundShapeId });
    });
    const forced = forcedAnchors(targets, nodes);
    const ends = terminals.map((name, index) => boundTerminal(props[name], targets[index], nodes, matrix, warn, forced[index]));
    from = facingPort(ends[0], ends[1]);
    to = facingPort(ends[1], ends[0]);
    if (props.kind === 'elbow') {
      const horizontal = from.port ? ['right', 'left'].includes(from.port.side) :
        Math.abs(from.point[0] - to.point[0]) >= Math.abs(from.point[1] - to.point[1]);
      const turn = Number.isFinite(props.elbowMidPoint) ? props.elbowMidPoint : .5;
      route = { elbow: horizontal ? 'horizontal' : 'vertical', bendPosition: clamp(turn, .08, .92) };
      if (turn < .08 || turn > .92) warn('paths');
    } else if (coordinate(props.bend) && Math.abs(props.bend) >= .1) {
      route.waypoints = curveWaypoints(from.point, to.point, props.bend);
      warn('paths');
    }
    if (props.labelPosition != null && Math.abs(props.labelPosition - .5) > .01) warn('labels');
  } else {
    const points = linePoints(props);
    if (points.length < 2 || !points.every(vector)) throw sourceIssue('tldrawGeometry');
    const project = ({ x, y }) => affinePoint(matrix, [x, y]);
    from = { point: project(points[0]) };
    to = { point: project(points.at(-1)) };
    route.waypoints = sampleDrawingPath(points.slice(1, -1), maxEdgeWaypoints, warn).map(({ point }) => project(point));
    if (props.spline === 'cubic') warn('paths');
  }
  const { label, emphasis } = tldrawLabel(props, warn);
  const { fill, ...style } = tldrawStyle(source, emphasis, warn);
  const startMarker = arrow ? tldrawMarker(props.arrowheadStart ?? 'none', warn) : 'none';
  const endMarker = arrow ? tldrawMarker(props.arrowheadEnd ?? 'arrow', warn) : 'none';
  return { id, kind: 'edge', ...style, from, to, startMarker, endMarker, arrow: endMarker !== 'none',
    label, elbow: null, ...route };
}

export async function assembleTldrawDrawing(filename, records, session, signal, names = {}) {
  const source = collectRecords(records);
  const notes = new Map(), seen = new Set(), pageIds = new Map(), pages = [];
  const warn = (code) => notes.set(code, (notes.get(code) ?? 0) + 1);
  const picture = embeddedRasterAssets(signal);
  for (const [index, entry] of source.pages.entries()) {
    signal.throwIfAborted();
    const { artwork, panels } = pageArtwork(entry, source.children, seen, names, warn);
    const nodes = new Map();
    for (const record of artwork) {
      signal.throwIfAborted();
      if (['arrow', 'line'].includes(record.source.type)) continue;
      const item = await shapeItem(record, source.images, picture, names, signal, warn);
      if (item) nodes.set(record.source.id, { ...record, item });
    }
    const members = artwork.flatMap((record) => {
      const { id, type } = record.source;
      const item = ['arrow', 'line'].includes(type) ? connector(record, nodes, source.bindings.get(id), warn) : nodes.get(id)?.item;
      return item ? [{ item, path: record.path, locked: record.locked }] : [];
    });
    const name = cleanPageName(typeof entry.name === 'string' ? entry.name : '') || names.page?.(index + 1) || 'Page ' + (index + 1);
    const page = makePage(name, { ...importedLayers(members, names.locked), panels,
      settings: { tool: 'select', hintDismissed: true, gridOn: session?.isGridMode === true } });
    pageIds.set(entry.id, page.id);
    pages.push(page);
  }
  for (const group of source.children.values()) if (group.some(({ id }) => !seen.has(id))) throw sourceIssue('parents');
  const title = displayName(source.name, displayName(filename.replace(/\.tldr$/i, ''), names.drawing));
  const project = importedProject(title, pages, picture.assets);
  return { project: { ...project, activePageId: pageIds.get(session?.currentPageId) ?? project.activePageId },
    notes: [...notes].map(([code, count]) => ({ code, count })) };
}

