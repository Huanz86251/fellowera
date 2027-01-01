import { previewPrefix } from '../shared/text-segments.js';
import { mapDatabaseBinding, pruneDatabaseBindings, readDatabaseBinding, validDatabaseBinding } from './database-links.js';
import { outlinePort, shapesById } from './catalog.js';
import { surfaceFields } from './appearance.js';
import { angleReading, angularBasis, angularJunction, angularMode, arcLengthKind, circularGeometry, dimensionEnds, dimensionLayout,
  dimensionOffsetLimit, isCircularArc, minAngleRadius, minRadialLeader, movedArcLengthMark, radialDirection, radialLayout, radialMode,
  radialStart, readDimension, readDimensionScale, seriesMode, ordinateKind } from './dimensions.js';
import { fullImageCrop, imageClipContours, imageCropFrame, readImageCrop } from './image-crop.js';
import { orientedImageSize, readImageFlip, readImageRotation, rotateImageFrame, rotateImagePort, wrapImageRotation } from './image-orientation.js';
import { layerOf, putOnLayer, readDiagramLayers, savedDiagramLayers, validLayerId } from './layers.js';
import { mindMapLayouts, mindMapTopology, withoutTopicBranch } from './mind-map.js';
import { routeConnector } from './routing.js';
import { readFigurePanels } from './panels.js';
import { readContours } from './paths.js';
import { canLinkToDrawingPage, validDrawingPageId, withoutDrawingPageLinks } from './page-links.js';
import { hiddenShaft, validMarker, validStrokeEnds, validStrokeStyle } from './styles.js';
import { readWorksheetOrigin, withoutWorksheetOrigin } from './worksheet-origin.js';
import { spot, worksheetPreviewTextLimit } from '../spreadsheet/cells.js';
import { isLegacyWorksheetEncoding } from '../spreadsheet/legacy-encoding.js';
import { readPlotSource } from './worksheet-plot-source.js';
import { canBelongToLane, fitSwimlaneMembers, laneCenter, laneContains, laneKey, laneMemberBounds, partitionSwimlaneFigures, readSwimlanePool, sizeSwimlanePool, swimlaneBandAxis, swimlaneCell, swimlaneLayout, withoutLane } from './swimlanes.js';

const maxObjects = 2000;
const maxItemId = 1_000_000;
const maxPoints = 1500;
const coordinateLimit = 12_000;
export const diagramBoxLimit = { width: 2400, height: 1800 };
export const imageBoxLimit = (angle) => orientedImageSize(diagramBoxLimit, angle);
const sides = ['top', 'right', 'bottom', 'left'];
const orientations = [null, 'horizontal', 'vertical'];
export const diagramDefaults = { color: '#233d35', fill: '#edf5ee', weight: 3, fontSize: 22 };
export const maxDiagramObjects = maxObjects;
export function diagramObjectCapacity(available, count) {
  return { current: maxObjects - available, limit: maxObjects, count };
}

export function describeDiagramObjectCapacity(t, formatNumber, { current, limit, count }) {
  const values = { current: formatNumber(current), limit: formatNumber(limit) };
  if (count !== undefined) {
    return t('此页已有 {current} 个对象，上限为 {limit}（含连线）。这次操作至少还需添加 {count} 个对象。',
      'This page has {current} of {limit} objects, including connectors. This change needs at least {count} more.',
      { ...values, count: formatNumber(count) });
  }
  return t('此页已有 {current} 个对象，上限为 {limit}（含连线）。请删除一些对象或使用新页面。',
    'This page has {current} of {limit} objects, including connectors. Remove some objects or use a new page.', values);
}

export const maxStrokePoints = maxPoints;
export const maxDiagramLabel = 2000;
export const maxDiagramNote = 12_000;
export const maxEdgeWaypoints = 64;
export const maxLabelAnchors = 64;
export const tableWindow = { rows: 16, columns: 10 };
export const attachmentId = (value) => typeof value === 'string' && /^[a-z0-9-]{16,80}$/i.test(value);
export const isNode = (item) => !item?.lanePool && ['shape', 'image', 'table'].includes(item?.kind);
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const boundPoint = ([x, y]) => [clamp(x, -coordinateLimit, coordinateLimit), clamp(y, -coordinateLimit, coordinateLimit)];

// Imported captions reserve one UTF-16 unit for the ellipsis.
export function importedCaption(text, limit = 160) {
  return text.length > limit ? previewPrefix(text, limit - 1) + '…' : text;
}

export function nextDiagramId(objects) {
  const next = 1 + Math.max(0, ...objects.map(({ id }) => id));
  if (next <= maxItemId) return next;
  const occupied = new Set(objects.map(({ id }) => id));
  let open = 1;
  while (occupied.has(open)) open++;
  return open;
}
const idValid = (value) => Number.isInteger(value) && value >= 1 && value <= maxItemId;
const number = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const pointValid = (point, limit = coordinateLimit) => Array.isArray(point) && point.length >= 2 && number(point[0], -limit, limit) &&
  number(point[1], -limit, limit);
export const validConnectorPoint = (point) => pointValid(point, coordinateLimit + 2400);
// An imported connector can have a separate caption at each end. Only
// associate rows while the label still has exactly one line per anchor.
export function anchoredLabelRows(item) {
  if (!item.labelAnchors?.length || item.labelAnchors.length > maxLabelAnchors || !item.label) return null;
  const rows = item.label.split('\n');
  return rows.length === item.labelAnchors.length && rows.every(row => row.trim()) ? rows : null;
}

export function withEditedLabel(item, label) {
  const next = { ...item, label };
  if (next.labelAnchors && !anchoredLabelRows(next)) delete next.labelAnchors;
  return next;
}

export function labelOrigin(end, from, to) {
  if (end === 'from') return from;
  if (end === 'to') return to;
  return [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
}

// Opposite ends can be at the two extremes of the connector coordinate range.
export const validLabelOffset = point => pointValid(point, 2 * (coordinateLimit + 2400)) && point.length === 2;

function readLabelAnchors(item) {
  const anchors = item.labelAnchors;
  if (anchors === undefined) return;
  if (!Array.isArray(anchors) || !anchors.length || anchors.length > maxLabelAnchors ||
      !anchors.every(a => a && ['from', 'to', 'center'].includes(a.end) && validLabelOffset(a.offset))) {
    throw new Error('Invalid connector label anchors.');
  }
  if (anchoredLabelRows(item)) return anchors.map(({ end, offset }) => ({ end, offset: [...offset] }));
}

const colorValid = (value) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
export function diagramLabelLength(value) {
  let count = 0;
  for (const character of value) count++;
  return count;
}

const labelValid = (value) => typeof value === 'string' && value.length <= 2 * maxDiagramLabel &&
  diagramLabelLength(value) <= maxDiagramLabel;
const indexValid = (value) => Number.isSafeInteger(value) && value >= 0;

function normalizeStyle(item) {
  if (!colorValid(item.color) || !number(item.weight, 1, 16)) throw new Error('Invalid diagram style.');
  return { color: item.color, weight: item.weight };
}

function outlineStyle(item) {
  const { strokeStyle, strokeEnds } = item;
  if (strokeStyle !== undefined && !validStrokeStyle(strokeStyle)) throw new Error('Invalid diagram stroke pattern.');
  if (strokeEnds !== undefined && !validStrokeEnds(strokeEnds)) throw new Error('Invalid diagram stroke geometry.');
  return { ...(strokeStyle && { strokeStyle }),
    ...(strokeEnds && { strokeEnds: { cap: strokeEnds.cap, join: strokeEnds.join, limit: strokeEnds.limit } }) };
}

export function textStyle(item) {
  const fields = {};
  if (item.textColor !== undefined) {
    if (!colorValid(item.textColor)) throw new Error('Invalid text color.');
    fields.textColor = item.textColor;
  }
  for (const key of ['bold', 'italic', 'underline']) {
    if (item[key] === undefined) continue;
    if (typeof item[key] !== 'boolean') throw new Error('Invalid text emphasis.');
    fields[key] = item[key];
  }
  return fields;
}

function tableData(data) {
  if (!data || ![data.row, data.column, data.totalRows, data.totalColumns].every(indexValid) || !Array.isArray(data.cells) ||
      data.cells.length < 1 || data.cells.length > tableWindow.rows ||
      data.cells.some((row) => !Array.isArray(row) || row.length < 1 || row.length > tableWindow.columns ||
        row.some((cell) => typeof cell !== 'string' || cell.length > worksheetPreviewTextLimit))) throw new Error('Invalid worksheet preview.');
  const { layout, clipped, sourceRows, sourceColumns, sourceEncoding } = data;
  if (sourceEncoding !== undefined && !isLegacyWorksheetEncoding(sourceEncoding)) throw new Error('Invalid worksheet encoding.');
  function checkOffsets(indices, length, windowSize, remaining) {
    if (indices !== undefined && (!Array.isArray(indices) || indices.length !== length ||
        !indices.every((offset, i) => indexValid(offset) && offset < windowSize && offset < remaining &&
          (!i || offset > indices[i - 1])))) throw new Error('Invalid worksheet offsets.');
  }
  checkOffsets(sourceRows, data.cells.length, tableWindow.rows, data.totalRows - data.row);
  checkOffsets(sourceColumns, Math.max(...data.cells.map((row) => row.length)), tableWindow.columns, data.totalColumns - data.column);
  if (clipped !== undefined) {
    const seen = new Set();
    if (!Array.isArray(clipped) || clipped.length > tableWindow.rows * tableWindow.columns) throw new Error('Invalid worksheet clipping.');
    for (const entry of clipped) {
      if (!Array.isArray(entry) || entry.length !== 3 || !entry.every(Number.isSafeInteger)) throw new Error('Invalid worksheet clipping.');
      const [key, length, total] = entry;
      const at = spot(key);
      if (seen.has(key) || data.cells[at.row]?.[at.col] === undefined || length < 0 ||
          length >= worksheetPreviewTextLimit || total <= worksheetPreviewTextLimit) throw new Error('Invalid worksheet clipping.');
      seen.add(key);
    }
  }
  const weights = (values, length) => Array.isArray(values) && values.length === length &&
    values.every((value) => number(value, 0, 1) && value > 0);
  if (layout !== undefined && (!layout || !number(layout.header, 0, 1) || layout.header === 1 ||
      !weights(layout.rows, data.cells.length) || !weights(layout.columns, Math.max(...data.cells.map((row) => row.length))))) {
    throw new Error('Invalid worksheet layout.');
  }
  return { row: data.row, column: data.column, totalRows: data.totalRows, totalColumns: data.totalColumns,
    ...(sourceEncoding && { sourceEncoding }),
    ...(sourceRows && { sourceRows: sourceRows.slice() }), ...(sourceColumns && { sourceColumns: sourceColumns.slice() }),
    cells: data.cells.map((row) => row.slice()), ...(clipped?.length && { clipped: clipped.map((entry) => entry.slice()) }),
    ...(layout && { layout: { header: layout.header, rows: layout.rows.slice(), columns: layout.columns.slice() } }) };
}

function connectorMarkers(item) {
  const markers = {};
  for (const key of ['startMarker', 'endMarker']) {
    if (item[key] === undefined) continue;
    if (!validMarker(item[key])) throw new Error('Invalid connector marker.');
    markers[key] = item[key];
  }
  return markers;
}

function readFixedPort(fixed) {
  if (!Array.isArray(fixed) || fixed.length !== 2 ||
      !number(fixed[0], 0, 1) || !number(fixed[1], 0, 1)) throw new Error('Invalid diagram port.');
  return fixed.slice();
}

function normalizeEnd(endpoint) {
  if (!endpoint || !validConnectorPoint(endpoint.point)) throw new Error('Invalid connector endpoint.');
  const result = { point: endpoint.point.slice(0, 2) };
  const port = endpoint.port;
  if (port) {
    if (!idValid(port.id) || !sides.includes(port.side) || !number(port.ratio, 0, 1)) throw new Error('Invalid diagram port.');
    result.port = { id: port.id, side: port.side, ratio: port.ratio };
    if (port.fixed !== undefined) result.port.fixed = readFixedPort(port.fixed);
  }
  return result;
}

export function mapDimensionEnds(item, mapper) {
  const ends = dimensionEnds(item);
  const mapped = ends.map(mapper);
  if (mapped.every((end, index) => end === ends[index])) return item;
  return { ...item, from: mapped[0], to: mapped.at(-1),
    ...(item.dimension?.mode === seriesMode && { dimension: { ...item.dimension, between: mapped.slice(1, -1) } }) };
}

function normalizeGroupPath(groupIds) {
  if (groupIds === undefined) return {};
  if (!Array.isArray(groupIds) || groupIds.length > maxObjects || !groupIds.every(idValid) ||
      new Set(groupIds).size !== groupIds.length) throw new Error('Invalid drawing group.');
  return groupIds.length ? { groupIds: groupIds.slice() } : {};
}

function validateGroupParents(items) {
  const parents = new Map();
  const layers = new Map();
  const sizes = new Map();
  const countMember = (id) => sizes.set(id, (sizes.get(id) ?? 0) + 1);
  for (const item of items) {
    let parent = null;
    for (const id of item.groupIds ?? []) {
      if (parents.has(id)) {
        if (layers.get(id) !== layerOf(item)) throw new Error('A drawing group spans more than one layer.');
        if (parents.get(id) !== parent) throw new Error('A drawing group has inconsistent membership.');
      } else {
        parents.set(id, parent);
        layers.set(id, layerOf(item));
        if (parent !== null) countMember(parent);
      }
      parent = id;
    }
    if (parent !== null) countMember(parent);
  }
  if ([...parents.keys()].some((id) => (sizes.get(id) ?? 0) < 2)) throw new Error('A drawing group needs two members.');
}

function normalizeLane(item) {
  if (item.lane === undefined) return {};
  const { pool, id } = item.lane ?? {};
  if (!canBelongToLane(item) || !idValid(pool) || !idValid(id)) throw new Error('Invalid swimlane membership.');
  return { lane: { pool, id } };
}

function validateLaneMembership(objects) {
  const pools = new Map(objects.filter((item) => item.lanePool).map((item) => [item.id, item]));
  const groups = new Map();
  for (const item of objects) {
    if (item.lane) {
      const pool = pools.get(item.lane.pool);
      if (!pool || layerOf(pool) !== layerOf(item) || !pool.lanePool.lanes.some(({ id }) => id === item.lane.id)) {
        throw new Error('A drawing item refers to a missing or off-layer swimlane.');
      }
    }
    if (!canBelongToLane(item) || !item.groupIds?.length) continue;
    const group = item.groupIds[0];
    const key = laneKey(item.lane);
    if (groups.has(group) && groups.get(group) !== key) throw new Error('A drawing group spans more than one swimlane.');
    groups.set(group, key);
  }
}

function normalizeObject(item) {
  if (!item || !idValid(item.id)) throw new Error('Invalid diagram item.');
  if (item.layerId !== undefined && !validLayerId(item.layerId)) throw new Error('Invalid drawing layer reference.');
  const { targetPageId } = item;
  if (targetPageId !== undefined && (!canLinkToDrawingPage(item) || !validDrawingPageId(targetPageId))) {
    throw new Error('Invalid drawing page link.');
  }
  const pool = readSwimlanePool(item, idValid);
  const base = { id: item.id, kind: item.kind, ...normalizeStyle(item), ...normalizeGroupPath(item.groupIds), ...normalizeLane(item),
    ...readWorksheetOrigin(item, idValid, (shape) => shapesById.has(shape)), ...readDatabaseBinding(item, idValid, maxObjects, maxDiagramNote),
    ...(item.layerId !== undefined && { layerId: item.layerId }), ...(targetPageId !== undefined && { targetPageId }) };
  if (['shape', 'text', 'image', 'table'].includes(item.kind)) {
    const imageRotation = item.kind === 'image' ? readImageRotation(item.imageRotation) : undefined;
    const limit = imageBoxLimit(imageRotation);
    if (!pointValid([item.x, item.y]) || !number(item.width, 16, limit.width) || !number(item.height, 16, limit.height) ||
        !number(item.fontSize, 10, 72) || !labelValid(item.label)) throw new Error('Invalid diagram label or box.');
    const box = { ...base, ...textStyle(item), x: item.x, y: item.y, width: item.width, height: item.height, fontSize: item.fontSize, label: item.label };
    const { note } = item;
    if ((item.kind === 'text' || item.kind === 'shape') && note !== undefined) {
      if (typeof note !== 'string' || note.length > maxDiagramNote) throw new Error('Invalid drawing note.');
      box.note = note;
    }
    if (item.kind === 'text') return { ...box, ...readPlotSource(item, attachmentId) };
    if (item.kind === 'image' || item.kind === 'table') {
      if (!attachmentId(item.asset)) throw new Error('Invalid diagram attachment.');
      if (item.kind === 'image') {
        const imageCrop = readImageCrop(item.imageCrop);
        const imageFlip = readImageFlip(item.imageFlip);
        return { ...box, asset: item.asset, ...(imageCrop && { imageCrop }), ...(imageFlip && { imageFlip }),
          ...(imageRotation && { imageRotation }) };
      }
      if (!indexValid(item.sheet)) throw new Error('Invalid worksheet index.');
      return { ...box, asset: item.asset, sheet: item.sheet, preview: tableData(item.preview) };
    }
    if (!shapesById.has(item.shape) || !(item.fill === 'none' || colorValid(item.fill))) throw new Error('Invalid diagram shape.');
    if (item.groupFrame !== undefined && typeof item.groupFrame !== 'boolean') throw new Error('Invalid group frame.');
    const { topic, folded, completed } = item;
    if (topic !== undefined && (!mindMapLayouts.includes(topic) || pool.lanePool ||
        (folded !== undefined && typeof folded !== 'boolean') ||
        (completed !== undefined && typeof completed !== 'boolean'))) throw new Error('Invalid mind map topic.');
    const contours = readContours(item.contours);
    return { ...box, ...outlineStyle(item), ...surfaceFields({ ...item, contours }), ...pool, shape: item.shape, fill: item.fill,
      ...(topic && { topic, note: note ?? '', ...(folded && { folded: true }), ...(completed !== undefined && { completed }) }),
      ...(contours && { contours }), ...(item.groupFrame && { groupFrame: true }) };
  }
  if (item.kind === 'edge') {
    const label = item.label ?? '';
    const fontSize = item.fontSize ?? 18;
    if (typeof item.arrow !== 'boolean' || !orientations.includes(item.elbow) || !labelValid(label) ||
        (item.topicBranch !== undefined && typeof item.topicBranch !== 'boolean') ||
        (item.sourceOrder !== undefined && typeof item.sourceOrder !== 'boolean') ||
        !number(fontSize, 10, 72) || (item.avoidShapes !== undefined && typeof item.avoidShapes !== 'boolean') ||
        (item.labelBackground !== undefined && !colorValid(item.labelBackground)) ||
        (item.hideShaft !== undefined && typeof item.hideShaft !== 'boolean') ||
        (item.flowLight !== undefined && typeof item.flowLight !== 'boolean') ||
        (item.bendPosition !== undefined && !number(item.bendPosition, .08, .92)) ||
        (item.waypoints !== undefined && (!Array.isArray(item.waypoints) || item.waypoints.length > maxEdgeWaypoints ||
          !item.waypoints.every((point) => pointValid(point, coordinateLimit + 2400))))) throw new Error('Invalid connector.');
    const labelAnchors = readLabelAnchors(item);
    const ends = { from: normalizeEnd(item.from), to: normalizeEnd(item.to) };
    const dimension = readDimension(item.dimension);
    if (dimension?.mode === seriesMode) {
      if (dimension.between.length > maxObjects - 3) throw new Error('Invalid dimension series.');
      dimension.between = dimension.between.map(normalizeEnd);
    }
    if (dimension?.mode === angularMode && (!pointValid(dimension.vertex) || ends.from.port || ends.to.port ||
        !angleReading({ vertex: dimension.vertex, ends: [ends.from.point, ends.to.point] }, false)))
      throw new Error('Invalid angular dimension geometry.');
    if (dimension?.mode === radialMode && (ends.from.port || ends.to.port ||
        !pointValid(radialStart({ ...dimension, center: ends.from.point }), coordinateLimit + 2400)))
      throw new Error('Invalid radial dimension geometry.');
    if (dimension) return { ...base, ...outlineStyle(item), ...textStyle(item), ...ends, arrow: false, elbow: null,
      label, fontSize, dimension };
    return { ...base, ...outlineStyle(item), ...connectorMarkers(item), ...textStyle(item), ...ends,
      arrow: item.arrow, elbow: item.elbow, ...(item.avoidShapes && { avoidShapes: true }), ...(item.flowLight && { flowLight: true }),
      ...(item.topicBranch && { topicBranch: true }), ...(item.sourceOrder && { sourceOrder: true }),
      ...(hiddenShaft(item) && { hideShaft: true }), ...(labelAnchors && { labelAnchors }),
      ...(item.labelBackground && { labelBackground: item.labelBackground }),
      ...(item.bendPosition !== undefined && { bendPosition: item.bendPosition }),
      ...(item.waypoints?.length && { waypoints: item.waypoints.map(([x, y]) => [x, y]) }), label, fontSize };
  }
  if (item.kind === 'ink') {
    if (!Array.isArray(item.points) || !item.points.length || item.points.length > maxPoints ||
        item.points.some((point) => !pointValid(point) || !number(point[2], 0, 1)) ||
        typeof item.polished !== 'boolean' || typeof item.pen !== 'boolean') throw new Error('Invalid pen stroke.');
    return { ...base, ...outlineStyle(item), points: item.points.map((point) => point.slice(0, 3)), polished: item.polished, pen: item.pen };
  }
  throw new Error('Unsupported diagram item type.');
}

export function parseDiagram(text) {
  return readDiagramRecord(JSON.parse(text));
}

export function readDiagramRecord(record) {
  if (!record || record.format !== 'strata-diagram' || record.version !== 1 || !Array.isArray(record.objects)) {
    throw new Error('Unsupported FellowEra diagram.');
  }
  if (record.objects.length > maxObjects) {
    throw Object.assign(new Error('Too many objects on one drawing page.'), {
      sourceIssue: { code: 'capacity', capacity: diagramObjectCapacity(maxObjects, record.objects.length) },
    });
  }
  let objects = record.objects.map(normalizeObject);
  const ids = new Set(objects.map(({ id }) => id));
  if (ids.size !== objects.length) throw new Error('Duplicate diagram items.');
  const layers = savedDiagramLayers(readDiagramLayers(record.layers, objects));
  validateGroupParents(objects);
  validateLaneMembership(objects);
  const nodes = shapeMap(objects);
  const rays = angularSourceMap(objects);
  for (const item of objects) {
    if (!validDatabaseBinding(item, nodes)) throw new Error('A database binding refers to an unrelated table or column.');
    if (item.kind !== 'edge') continue;
    if (item.dimension?.rays?.some(({ id }) => !rays.has(id))) throw new Error('An angle refers to a missing line.');
    if (item.dimension?.source && nodes.get(item.dimension.source)?.kind !== 'shape')
      throw new Error('A radial dimension refers to a missing shape.');
    for (const end of dimensionEnds(item)) {
      if (end.port && !nodes.has(end.port.id)) throw new Error('A connector refers to a missing shape.');
    }
  }
  if (objects.some(({ topicBranch }) => topicBranch)) {
    const { parents } = mindMapTopology(objects);
    objects = objects.map((item) => item.topicBranch && parents.get(item.to.port?.id) !== item ? withoutTopicBranch(item) : item);
  }
  const panels = readFigurePanels(record.panels);
  const dimensionScale = readDimensionScale(record.dimensionScale);
  return { objects: refreshDrawingDimensions(objects), ...(layers && { layers }), ...(panels.length && { panels }), ...(dimensionScale && { dimensionScale }) };
}

export function diagramFile(project) {
  return new Blob([JSON.stringify({ format: 'strata-diagram', version: 1, objects: project.objects, layers: project.layers,
    panels: project.panels, dimensionScale: project.dimensionScale })], { type: 'application/json' });
}

export function boxItem(id, kind, shape, box, style = diagramDefaults, label = '') {
  const { x, y, width, height } = box;
  const base = { id, kind, x, y, width, height, label, color: style.color, weight: style.weight, fontSize: style.fontSize, ...textStyle(style) };
  return kind === 'shape' ? { ...base, ...outlineStyle(style), shape, fill: style.fill } : base;
}

export function inkItem(id, points, style, polished, pen) {
  return { id, kind: 'ink', points, polished, pen, color: style.color, weight: style.weight, ...outlineStyle(style) };
}

function portPoint(item, side, ratio, fixed) {
  const { x, y, width, height } = item;
  if (fixed) return [x + width * fixed[0], y + height * fixed[1]];
  if (item.shape === 'ellipse' && !item.contours) {
    const angle = (sides.indexOf(side) - 1 + ratio - .5) * Math.PI / 2;
    return [x + width / 2 * (1 + Math.cos(angle)), y + height / 2 * (1 + Math.sin(angle))];
  }
  const [nx, ny] = outlinePort(item.shape ?? 'rectangle', side, ratio, item.contours ?? imageClipContours(item.imageCrop));
  return [x + width * nx, y + height * ny];
}

export function nearestPort(objects, point, limit, ignore, { outlineRatios = false } = {}) {
  let nearest;
  let distance = limit;
  for (const item of objects) {
    if (!isNode(item) || item.id === ignore) continue;
    if (item.shape === 'ellipse' && !item.contours) {
      const angle = Math.atan2(2 * (point[1] - item.y) / item.height - 1, 2 * (point[0] - item.x) / item.width - 1);
      const at = angle * 2 / Math.PI + 1;
      const quarter = Math.round(at);
      const side = sides[(quarter + 4) % 4];
      const ratio = at - quarter + .5;
      const edge = portPoint(item, side, ratio);
      const gap = Math.hypot(point[0] - edge[0], point[1] - edge[1]);
      if (gap <= distance) {
        distance = gap;
        nearest = { point: edge, port: { id: item.id, side, ratio } };
      }
      continue;
    }
    for (const side of sides) {
      const horizontal = side === 'top' || side === 'bottom';
      const ratio = outlineRatios || !item.shape || item.shape === 'rectangle' ?
        clamp(horizontal ? (point[0] - item.x) / item.width : (point[1] - item.y) / item.height, 0, 1) : .5;
      const at = portPoint(item, side, ratio);
      const gap = Math.hypot(point[0] - at[0], point[1] - at[1]);
      if (gap > distance) continue;
      distance = gap;
      nearest = { point: at, port: { id: item.id, side, ratio } };
    }
  }
  return nearest;
}

export function resolveEnd(endpoint, nodes) {
  const node = endpoint.port && nodes.get(endpoint.port.id);
  if (!node) return endpoint.point;
  // Fixed interior sites move and scale with their owner. Keep the side for routing.
  const { fixed, side, ratio } = endpoint.port;
  return portPoint(node, side, ratio, fixed);
}

export function resolveDimensionEnd(item, endpoint, nodes) {
  const source = item.dimension?.kind === ordinateKind && nodes.get(endpoint.port?.id);
  return source ? [source.x + source.width / 2, source.y + source.height / 2] : resolveEnd(endpoint, nodes);
}

export function edgeItem(id, ends, style, objects, magnet, arrow = false, elbow = null) {
  const from = (magnet && nearestPort(objects, ends[0], magnet)) || { point: ends[0] };
  const to = (magnet && nearestPort(objects, ends[1], magnet, from.port?.id)) || { point: ends[1] };
  return { id, kind: 'edge', from, to, arrow, elbow, color: style.color, weight: style.weight, label: '', fontSize: 18,
    ...outlineStyle(style), ...connectorMarkers(style), ...textStyle(style) };
}

export function dimensionBoxEnds(node, mode) {
  const sides = mode === 'vertical' ? ['top', 'bottom'] : ['left', 'right'];
  return { from: throughPort(node, sides[0]), to: throughPort(node, sides[1]) };
}

function dimensionFields(id, style) {
  return { id, kind: 'edge', color: style.color, weight: 1.5, fontSize: 16, ...textStyle(style),
    arrow: false, elbow: null, label: '' };
}

function measurableCircle(item) {
  const basis = circularGeometry(item);
  return basis && [basis.center, radialStart(basis)].every((point) => pointValid(point, coordinateLimit + 2400)) ? basis : null;
}

export function radialDimensionFor(id, item, style) {
  const basis = measurableCircle(item);
  if (!basis) return null;
  const closed = !isCircularArc(basis);
  const direction = closed ? 35 :
    radialDirection([Math.cos(basis.start + basis.sweep / 2), Math.sin(basis.start + basis.sweep / 2)]);
  const dimension = { mode: radialMode, kind: closed ? 'diameter' : 'radius', placement: 'outside', direction, leader: 28, source: item.id };
  return storeRadialBasis({ ...dimensionFields(id, style), dimension }, basis);
}

const seriesSide = (axis) => axis === 'horizontal' ? 'top' : 'right';

export function dimensionSeriesAxis(item, nodes, axis) {
  if (item.dimension.kind === ordinateKind) return { ...item, dimension: { ...item.dimension, axis } };
  const side = seriesSide(axis);
  const next = mapDimensionEnds(item, (end) => {
    const shape = nodes.get(end.port?.id);
    return shape ? throughPort(shape, side) : end;
  });
  return { ...next, dimension: { ...next.dimension, axis } };
}

export function reverseDimensionSeries(item, nodes) {
  const ends = dimensionEnds(item);
  const coordinate = item.dimension.axis === 'horizontal' ? 0 : 1;
  const start = resolveEnd(ends[0], nodes)[coordinate];
  let farthest = 1, distance = -1;
  for (let index = 1; index < ends.length; index++) {
    const gap = Math.abs(resolveEnd(ends[index], nodes)[coordinate] - start);
    if (gap > distance) { farthest = index; distance = gap; }
  }
  const next = ends.slice();
  [next[0], next[farthest]] = [next[farthest], next[0]];
  return mapDimensionEnds(item, (_, index) => next[index]);
}

function initialDimensionSeries(id, items, style, kind = 'chain') {
  const ordinate = kind === ordinateKind;
  if (items.length < (ordinate ? 2 : 3) || items.length >= maxObjects) return null;
  const centers = items.map((item) => ({ item, x: item.x + item.width / 2, y: item.y + item.height / 2 }));
  const spread = (key) => Math.max(...centers.map((item) => item[key])) - Math.min(...centers.map((item) => item[key]));
  const axis = spread('x') >= spread('y') ? 'horizontal' : 'vertical';
  const key = axis === 'horizontal' ? 'x' : 'y';
  const ordered = centers.sort((a, b) => a[key] - b[key]).map(({ item, x, y }) => {
    const end = throughPort(item, seriesSide(axis));
    return ordinate ? { ...end, point: [x, y] } : end;
  });
  return { ...dimensionFields(id, style), from: ordered[0], to: ordered.at(-1),
    dimension: { mode: seriesMode, kind, axis: ordinate ? 'both' : axis, offset: 30, spacing: 40,
      between: ordered.slice(1, -1), ...(ordinate && { datum: 0 }) } };
}

export function coordinateDimensionFor(id, items, style) {
  return items.every((item) => isNode(item) && !item.groupFrame) ? initialDimensionSeries(id, items, style, ordinateKind) : null;
}

export function dimensionBetween(id, items, style, nodes) {
  const [first, last] = items;
  if (!first) return null;
  if (items.length > 2) return initialDimensionSeries(id, items.filter((item) => isNode(item) && !item.groupFrame), style);
  if (items.length === 1 && first.dimension) return first;
  const fields = dimensionFields(id, style);
  if (last && nodes && items.every(straightRay)) {
    const junction = junctionFor(items, nodes);
    if (!junction || !pointValid(junction.vertex)) return null;
    const rays = items.map(({ id }, index) => ({ id, end: junction.positions[index] <= .5 ? 'to' : 'from' }));
    const basis = angularBasis(junction, rays.map(({ end }) => end));
    if (!basis) return null;
    const radius = clamp(Math.round(Math.min(...basis.lengths) * .55), 24, 76);
    return storeAngleBasis({ ...fields, dimension: { mode: angularMode, radius, reflex: false, precision: 1, rays } }, basis);
  }
  if (!last && first.kind === 'edge') {
    return { ...fields, from: first.from, to: first.to, dimension: { mode: 'aligned', offset: 30 } };
  }
  if (!items.every((item) => isNode(item) && !item.groupFrame)) return null;
  if (!last) return { ...fields, ...dimensionBoxEnds(first, 'horizontal'),
    dimension: { mode: 'horizontal', offset: 30 + first.height / 2 } };
  const dx = last.x + last.width / 2 - first.x - first.width / 2;
  const dy = last.y + last.height / 2 - first.y - first.height / 2;
  const [start, end] = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? ['right', 'left'] : ['left', 'right']) :
    (dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom']);
  return { ...fields, from: throughPort(first, start), to: throughPort(last, end), dimension: { mode: 'aligned', offset: 30 } };
}

export function attachOpenEnds(objects, shape, magnet, eligible = () => true) {
  if (!magnet || !isNode(shape)) return objects;
  return objects.map((item) => {
    if (item.kind !== 'edge' || frameDimension(item) || item.dimension?.mode === seriesMode || !eligible(item)) return item;
    const attach = (end, other) => end.port || other.port?.id === shape.id ? end : nearestPort([shape], end.point, magnet) || end;
    const from = attach(item.from, item.to);
    const to = attach(item.to, from);
    return from === item.from && to === item.to ? item : { ...item, from, to };
  });
}

export function shapeMap(objects) {
  return new Map(objects.filter(isNode).map((item) => [item.id, item]));
}

export function angularSourceMap(objects) {
  return new Map(objects.filter((item) => item.kind === 'edge' && !item.dimension).map((item) => [item.id, item]));
}

function straightRay(item) {
  return item?.kind === 'edge' && !item.dimension && !item.elbow && !item.avoidShapes && !item.waypoints?.length;
}

function junctionFor(items, nodes) {
  return items.every(straightRay) ? angularJunction(items.map(({ from, to }) => [resolveEnd(from, nodes), resolveEnd(to, nodes)])) : null;
}

export function angularDimensionBasis(item, nodes, sources) {
  const { vertex, rays } = item.dimension;
  const fallback = { vertex, ends: [item.from.point, item.to.point], alternate: -1 };
  if (!rays || !sources || rays.some(({ id }) => !sources.has(id))) return fallback;
  const junction = junctionFor(rays.map(({ id }) => sources.get(id)), nodes);
  const basis = junction && pointValid(junction.vertex) && angularBasis(junction, rays.map(({ end }) => end));
  return basis || { ...fallback, unavailable: true };
}

function storeAngleBasis(item, { vertex, ends }) {
  const [from, to] = ends;
  if (samePoint(vertex, item.dimension.vertex) && samePoint(item.from?.point, from) && samePoint(item.to?.point, to)) return item;
  return { ...item, dimension: { ...item.dimension, vertex }, from: { point: from }, to: { point: to } };
}

const samePoint = (first, second) => first && second && first[0] === second[0] && first[1] === second[1];
const frameDimension = (item) => item.dimension?.mode === angularMode || item.dimension?.mode === radialMode;
const boundFrameDimension = (item) => item.dimension?.rays || item.dimension?.source;

export function radialDimensionBasis(item, nodes) {
  const { source, kind, radius, start, sweep, unavailable } = item.dimension;
  const fallback = { center: item.from.point, radius, start, sweep };
  const shape = nodes.get(source);
  if (!shape) return unavailable ? { ...fallback, unavailable } : fallback;
  const measured = measurableCircle(shape);
  return measured && (kind !== arcLengthKind || isCircularArc(measured)) ? measured : { ...fallback, unavailable: true };
}

function storeRadialBasis(item, { center, radius, start, sweep, unavailable }) {
  const { unavailable: previous, ...dimension } = item.dimension;
  if (unavailable) return previous ? item : { ...item, dimension: { ...dimension, unavailable: true } };
  const first = radialStart({ center, radius, start });
  if (!previous && radius === dimension.radius && start === dimension.start && sweep === dimension.sweep &&
      samePoint(item.from?.point, center) && samePoint(item.to?.point, first)) return item;
  return { ...item, from: { point: center }, to: { point: first }, dimension: { ...dimension, radius, start, sweep } };
}

export function detachedRadialDimension(item) {
  const { source, unavailable, ...dimension } = item.dimension;
  return { ...item, dimension };
}

export function adjacentAngularDimension(item, nodes, sources) {
  const { alternate } = angularDimensionBasis(item, nodes, sources);
  if (alternate < 0) return item;
  const rays = item.dimension.rays.map((ray, index) =>
    index === alternate ? { ...ray, end: ray.end === 'from' ? 'to' : 'from' } : ray);
  const next = { ...item, dimension: { ...item.dimension, rays } };
  return storeAngleBasis(next, angularDimensionBasis(next, nodes, sources));
}

export function detachedAngularDimension(item) {
  const { rays, ...dimension } = item.dimension;
  return { ...item, dimension };
}

export function refreshDrawingDimensions(objects) {
  if (!objects.some((item) => boundFrameDimension(item) || item.dimension?.mode === seriesMode)) return objects;
  const nodes = shapeMap(objects);
  const sources = objects.some(({ dimension }) => dimension?.rays) ? angularSourceMap(objects) : undefined;
  return objects.map((item) => {
    if (item.dimension?.mode === seriesMode) return mapDimensionEnds(item, (end) => {
      const point = resolveDimensionEnd(item, end, nodes);
      return samePoint(end.point, point) || !validConnectorPoint(point) ? end : { ...end, point };
    });
    if (item.dimension?.source) return storeRadialBasis(item, radialDimensionBasis(item, nodes));
    if (!item.dimension?.rays) return item;
    const basis = angularDimensionBasis(item, nodes, sources);
    return basis.unavailable ? item : storeAngleBasis(item, basis);
  });
}

function translateDimensionFrame(item, dx, dy) {
  const move = ([x, y]) => [x + dx, y + dy];
  if (item.dimension.mode === radialMode) return { ...item, from: { point: move(item.from.point) }, to: { point: move(item.to.point) } };
  return storeAngleBasis(item, { vertex: move(item.dimension.vertex), ends: [move(item.from.point), move(item.to.point)] });
}

function placedRadialDimension(item, nodes, dx, dy) {
  if (!dx && !dy) return item;
  const basis = radialDimensionBasis(item, nodes);
  if (item.dimension.kind === arcLengthKind) {
    const dimension = movedArcLengthMark(basis, item.dimension, dx, dy);
    return dimension === item.dimension ? item : { ...item, dimension };
  }
  const { center, radius } = basis;
  const outside = item.dimension.placement === 'outside';
  const { anchor, tip } = radialLayout(basis, item.dimension, item.weight);
  const point = outside ? anchor : tip;
  const delta = [point[0] + dx - center[0], point[1] + dy - center[1]];
  const distance = Math.hypot(...delta);
  if (distance < 1e-6) return item;
  const direction = radialDirection(delta);
  const leader = outside ? clamp(distance - radius, minRadialLeader, dimensionOffsetLimit) : item.dimension.leader;
  return { ...item, dimension: { ...item.dimension, direction, leader } };
}

function placedDimension(item, nodes, dx, dy) {
  const mode = item.dimension.mode === seriesMode ? item.dimension.axis : item.dimension.mode;
  const axis = mode === 'both' ? (Math.abs(dx) > Math.abs(dy) ? 'vertical' : 'horizontal') : mode;
  const { normal } = dimensionLayout([resolveEnd(item.from, nodes), resolveEnd(item.to, nodes)], { ...item.dimension, mode: axis });
  const offset = clamp(item.dimension.offset + dx * normal[0] + dy * normal[1], -dimensionOffsetLimit, dimensionOffsetLimit);
  return offset === item.dimension.offset ? item : { ...item, dimension: { ...item.dimension, offset } };
}

export function edgePath(item, nodes) {
  const start = resolveEnd(item.from, nodes);
  const end = resolveEnd(item.to, nodes);
  const routed = item.avoidShapes && routeConnector(start, end, item.from.port, item.to.port, nodes, item.weight);
  if (routed) return routed;
  if (item.waypoints?.length) return [start, ...item.waypoints, end];
  const elbow = item.elbow ?? (item.avoidShapes ? 'horizontal' : null);
  if (!elbow) return [start, end];
  const turn = item.bendPosition ?? .5;
  if (elbow === 'horizontal') {
    const middle = start[0] + (end[0] - start[0]) * turn;
    return [start, [middle, start[1]], [middle, end[1]], end];
  }
  const middle = start[1] + (end[1] - start[1]) * turn;
  return [start, [start[0], middle], [end[0], middle], end];
}

export function translateItem(item, dx, dy, nodes, sources) {
  const move = ([x, y, ...rest]) => [clamp(x + dx, -coordinateLimit, coordinateLimit), clamp(y + dy, -coordinateLimit, coordinateLimit), ...rest];
  if (item.kind === 'ink') return { ...item, points: item.points.map(move) };
  if (item.dimension?.mode === radialMode) return item.dimension.source ? placedRadialDimension(item, nodes, dx, dy) :
    translateDimensionFrame(item, ...selectionOffset([item], dx, dy));
  if (item.dimension?.mode === angularMode) {
    if (!item.dimension.rays) return translateDimensionFrame(item, ...selectionOffset([item], dx, dy));
    const basis = angularDimensionBasis(item, nodes, sources);
    const { normal } = angleReading(basis, item.dimension.reflex);
    const radius = clamp(item.dimension.radius + dx * normal[0] + dy * normal[1], minAngleRadius, dimensionOffsetLimit);
    return radius === item.dimension.radius ? item : { ...item, dimension: { ...item.dimension, radius } };
  }
  if (item.dimension && dimensionEnds(item).some(({ port }) => port)) return placedDimension(item, nodes, dx, dy);
  if (item.kind === 'edge') return mapDimensionEnds({ ...item, ...moveWaypoints(item, dx, dy) }, (end) =>
    ({ point: move(resolveEnd(end, nodes)) }));
  const [x, y] = move([item.x, item.y]);
  return { ...item, x, y };
}

export function selectionUnits(items, picked) {
  const units = [];
  const groups = new Map();
  for (const item of items) {
    if (picked && !picked.has(item.id)) continue;
    const groupId = item.groupIds?.[0];
    if (groupId === undefined) {
      units.push({ items: [item] });
      continue;
    }
    if (!groups.has(groupId)) {
      const unit = { groupId, items: [] };
      groups.set(groupId, unit);
      units.push(unit);
    }
    groups.get(groupId).items.push(item);
  }
  return units;
}

export function expandGroups(objects, picked) {
  const groups = new Set();
  for (const item of objects) {
    if (picked.has(item.id) && item.groupIds?.length) groups.add(item.groupIds[0]);
  }
  return new Set(objects.filter((item) => picked.has(item.id) || groups.has(item.groupIds?.[0])).map(({ id }) => id));
}

function selectedWithLinks(objects, picked, eligible) {
  const selection = new Set(objects.filter((item) => picked.has(item.id) || item.kind === 'edge' && !item.groupIds?.length && eligible(item) &&
    dimensionEnds(item).every((end) => picked.has(end.port?.id))).map(({ id }) => id));
  return objects.filter((item) => selection.has(item.id) || boundFrameDimension(item) && !item.groupIds?.length && eligible(item) &&
    (item.dimension.source ? selection.has(item.dimension.source) : item.dimension.rays.every(({ id }) => selection.has(id))));
}

function reservedGroups(objects) {
  return Array.from(new Set(objects.flatMap(({ groupIds }) => groupIds ?? [])), (id) => ({ id }));
}

export function compactDiagramGroups(objects) {
  const counts = new Map();
  for (const item of objects) {
    const path = item.groupIds;
    if (!path) continue;
    for (const [index, group] of path.entries()) {
      if (!counts.has(group)) counts.set(group, new Set());
      counts.get(group).add(path[index + 1] ?? -item.id);
    }
  }
  return objects.map((item) => {
    if (!item.groupIds) return item;
    const { groupIds, ...plain } = item;
    const groups = groupIds.filter((group) => counts.get(group).size >= 2);
    return groups.length ? { ...plain, groupIds: groups } : plain;
  });
}

export function groupSelection(objects, picked) {
  const expanded = expandGroups(objects, picked);
  if (selectionUnits(objects, expanded).length < 2) return objects;
  const selected = objects.filter(({ id }) => expanded.has(id));
  const layers = new Set(selected.map(layerOf));
  const lanes = new Set(selected.filter(canBelongToLane).map(({ lane }) => laneKey(lane)));
  if (layers.size !== 1 || lanes.size > 1 || selected.some((item) => item.lanePool)) return objects;
  const members = new Set(selectedWithLinks(objects, expanded, (item) => layers.has(layerOf(item))).map(({ id }) => id));
  const group = nextDiagramId(reservedGroups(objects));
  return objects.map((item) => members.has(item.id) ? { ...item, groupIds: [group, ...(item.groupIds ?? [])] } : item);
}

export function ungroupSelection(objects, picked) {
  const groups = new Set(selectionUnits(objects, picked).map(({ groupId }) => groupId).filter((id) => id !== undefined));
  if (!groups.size) return objects;
  return objects.map((item) => {
    if (!groups.has(item.groupIds?.[0])) return item;
    const { groupIds, ...rest } = item;
    return groupIds.length > 1 ? { ...rest, groupIds: groupIds.slice(1) } : rest;
  });
}

function looseEnds(item) {
  return dimensionEnds(item).filter((end) => !end.port);
}

function moveWaypoints(item, dx, dy) {
  const limit = coordinateLimit + 2400;
  return item.waypoints?.length ? { waypoints: item.waypoints.map(([x, y]) => [clamp(x + dx, -limit, limit), clamp(y + dy, -limit, limit)]) } : {};
}

function selectionOffset(items, dx, dy) {
  let left = -Infinity, top = -Infinity, right = Infinity, bottom = Infinity;
  for (const item of items) {
    const angular = item.dimension?.mode === angularMode;
    const points = item.kind === 'ink' ? item.points : item.kind === 'edge' ?
      [...looseEnds(item).map(({ point }) => point), ...(item.waypoints ?? []), ...(angular ? [item.dimension.vertex] : [])] : [[item.x, item.y]];
    const limit = item.kind === 'edge' && !angular ? coordinateLimit + 2400 : coordinateLimit;
    for (const [x, y] of points) {
      left = Math.max(left, -limit - x);
      right = Math.min(right, limit - x);
      top = Math.max(top, -limit - y);
      bottom = Math.min(bottom, limit - y);
    }
  }
  return [clamp(dx, left, right), clamp(dy, top, bottom)];
}

function translatedMembers(items, dx, dy) {
  [dx, dy] = selectionOffset(items, dx, dy);
  if (!dx && !dy) return [];
  const moveEnd = (end) => end.port ? end : { point: [end.point[0] + dx, end.point[1] + dy] };
  return items.filter((item) => !boundFrameDimension(item) && (item.kind !== 'edge' || looseEnds(item).length || item.waypoints?.length)).map((item) => {
    if (frameDimension(item)) return translateDimensionFrame(item, dx, dy);
    return item.kind === 'edge' ? mapDimensionEnds({ ...item, ...moveWaypoints(item, dx, dy) }, moveEnd) : translateItem(item, dx, dy);
  });
}

function applyMoves(objects, shifted) {
  if (!shifted.length) return objects;
  const moves = new Map(shifted.map((item) => [item.id, item]));
  return objects.map((item) => moves.get(item.id) ?? item);
}

export function withLaneMembers(objects, picked) {
  if (!objects.some((item) => item.lanePool && picked.has(item.id))) return picked;
  return expandGroups(objects, new Set([...picked, ...objects.filter((item) => item.lane && picked.has(item.lane.pool)).map(({ id }) => id)]));
}

export function translateSelection(objects, picked, dx, dy) {
  const moving = withLaneMembers(objects, picked);
  const items = objects.filter((item) => moving.has(item.id) || item.kind === 'edge' && item.waypoints?.length &&
    moving.has(item.from.port?.id) && moving.has(item.to.port?.id));
  if (items.length === 1 && items[0].dimension) return applyMoves(objects, [
    translateItem(items[0], dx, dy, shapeMap(objects), items[0].dimension.rays && angularSourceMap(objects)),
  ]);
  return applyMoves(objects, translatedMembers(items, dx, dy));
}

export function swimlaneTarget(objects, members) {
  if (!members.length) return null;
  const point = laneCenter(laneMemberBounds(members));
  const layer = layerOf(members[0]);
  for (let index = objects.length - 1; index >= 0; index--) {
    const pool = objects[index];
    if (!pool.lanePool || layerOf(pool) !== layer) continue;
    const lane = swimlaneLayout(pool).lanes.find(({ content }) => laneContains(content, point));
    if (lane) return { pool: pool.id, id: lane.id, content: lane.content };
  }
  return null;
}

function assignMembership(items, lane) {
  return items.map((item) => {
    if (!canBelongToLane(item) || laneKey(item.lane) === laneKey(lane)) return item;
    return lane ? { ...item, lane: { pool: lane.pool, id: lane.id } } : withoutLane(item);
  });
}

export function refreshSwimlaneMembership(objects, picked) {
  if (!objects.some((item) => item.lanePool)) return objects;
  const changes = [];
  for (const { items } of selectionUnits(objects, expandGroups(objects, picked))) {
    const members = items.filter(canBelongToLane);
    if (!members.length || members.every((item) => picked.has(item.lane?.pool))) continue;
    const target = swimlaneTarget(objects, members);
    const assigned = assignMembership(items, target);
    changes.push(...assigned.filter((item, index) => item !== items[index]));
  }
  return applyMoves(objects, changes);
}

function laneLocation(bounds, content, dx = 0, dy = 0) {
  const offset = (at, length, start, space, shift) => {
    const padding = Math.min(9, Math.max(0, (space - length) / 2));
    const minimum = start + padding;
    const maximum = start + space - length - padding;
    return clamp(at + shift, minimum, Math.max(minimum, maximum)) - at;
  };
  return [offset(bounds.x, bounds.width, content.x, content.width, dx),
    offset(bounds.y, bounds.height, content.y, content.height, dy)];
}

export function placeSelectionInLane(objects, picked, lane) {
  const expand = expandGroups(objects, picked);
  const items = objects.filter(({ id }) => expand.has(id));
  const members = items.filter(canBelongToLane);
  if (!members.length) return objects;
  if (!lane) return applyMoves(objects, assignMembership(items, null).filter((item, index) => item !== items[index]));
  const pool = objects.find((item) => item.id === lane.pool && item.lanePool);
  if (!pool || members.some((item) => layerOf(item) !== layerOf(pool))) return objects;
  const slot = swimlaneLayout(pool).lanes.find(({ id }) => id === lane.id);
  if (!slot) return objects;
  const [dx, dy] = laneLocation(laneMemberBounds(members), slot.content);
  const moved = applyMoves(items, translatedMembers(items, dx, dy));
  return applyMoves(objects, assignMembership(moved, lane).filter((item, index) => item !== items[index]));
}

function swimlaneMemberClusters(objects, pool, layout) {
  const clusters = new Map();
  const picked = withLaneMembers(objects, new Set([pool.id]));
  for (const { items } of selectionUnits(objects, picked)) {
    const members = items.filter(canBelongToLane);
    const lane = members[0]?.lane?.id;
    if (!lane) continue;
    const center = laneCenter(laneMemberBounds(members));
    const phase = layout.phases.find(({ content }) => laneContains(content, center))?.id;
    const key = lane + ':' + (phase ?? '');
    if (!clusters.has(key)) clusters.set(key, { lane, phase, items: [] });
    clusters.get(key).items.push(...items);
  }
  return [...clusters.values()].map((cluster) =>
    ({ ...cluster, box: laneMemberBounds(cluster.items.filter(canBelongToLane)) }));
}

export function swimlaneBandMinimum(objects, pool, kind, id) {
  const dimension = swimlaneBandAxis(pool.lanePool.direction, kind) === 'x' ? 'width' : 'height';
  const key = kind === 'lanes' ? 'lane' : 'phase';
  const matching = swimlaneMemberClusters(objects, pool, swimlaneLayout(pool)).filter((cluster) => cluster[key] === id);
  return Math.max(0, ...matching.map(({ box }) => box[dimension] + 18));
}

export function reshapeSwimlanePool(objects, previous, proposal) {
  const oldLayout = swimlaneLayout(previous);
  const present = new Map(oldLayout.lanes.map((slot) => [slot.id, slot]));
  const oldPhases = new Map(oldLayout.phases.map((phase) => [phase.id, phase]));
  const assigned = swimlaneMemberClusters(objects, previous, oldLayout);
  const nextLanes = proposal.lanePool;
  const newPhaseIds = new Set(nextLanes.phases?.map(({ id }) => id) ?? []);
  const phasesRetained = [...oldPhases.keys()].every((id) => newPhaseIds.has(id));
  const structureChanged = nextLanes.direction !== previous.lanePool.direction ||
    nextLanes.lanes.length > previous.lanePool.lanes.length || newPhaseIds.size > oldPhases.size;
  const resized = sizeSwimlanePool(proposal);
  const next = structureChanged ? fitSwimlaneMembers(resized, assigned.map((group) =>
    newPhaseIds.has(group.phase) ? group : { ...group, phase: undefined })) : resized;
  const newLayout = swimlaneLayout(next);
  const places = new Map(newLayout.lanes.map((slot) => [slot.id, slot]));
  const phases = new Map(newLayout.phases.map((phase) => [phase.id, phase]));
  const changed = [next];
  for (const { lane, phase, box: bounds, items } of assigned) {
    const slot = places.get(lane);
    if (!slot) {
      changed.push(...items.filter(canBelongToLane).map(withoutLane));
      continue;
    }
    const stage = phasesRetained ? phases.get(phase) : undefined;
    const before = swimlaneCell(present.get(lane), stage && oldPhases.get(phase));
    const box = swimlaneCell(slot, stage);
    if (box.x === before.x && box.y === before.y && box.width === before.width && box.height === before.height) continue;
    const [dx, dy] = laneLocation(bounds, box, box.x - before.x, box.y - before.y);
    changed.push(...translatedMembers(items, dx, dy));
  }
  return applyMoves(objects, changed);
}

export function itemIdAllocator(occupied) {
  const ids = new Set(occupied.map(({ id }) => id));
  const next = (id) => id === maxItemId ? 1 : id + 1;
  let available = nextDiagramId(occupied);
  return () => {
    while (ids.has(available)) available = next(available);
    const id = available;
    ids.add(id);
    available = next(id);
    return id;
  };
}

export function cloneDiagramItems(items, occupied, dx, dy, nodes = shapeMap(items), { keepExternalPorts = false, keepExternalLanes = false, keepWorksheetOrigin = false } = {}) {
  const takeId = itemIdAllocator(occupied);
  const ids = new Map(items.map(({ id }) => [id, takeId()]));
  function copyEnd(item, end) {
    const [x, y] = resolveDimensionEnd(item, end, nodes);
    const point = boundPoint([x + dx, y + dy]);
    const target = ids.get(end.port?.id) ?? (keepExternalPorts ? end.port?.id : undefined);
    return target ? { point, port: { ...end.port, id: target } } : { point };
  }
  const takeGroupId = itemIdAllocator(reservedGroups(occupied));
  const groupIds = new Map(reservedGroups(items).map(({ id }) => [id, takeGroupId()]));
  const copies = items.map((item) => {
    let copy = item.kind === 'edge' ?
      mapDimensionEnds({ ...item, ...moveWaypoints(item, dx, dy) }, (end) => copyEnd(item, end)) : translateItem(item, dx, dy);
    if (item.dimension?.mode === angularMode) {
      copy = translateDimensionFrame(item, ...selectionOffset([item], dx, dy));
      const remapped = item.dimension.rays?.map((ray) => ({ ...ray, id: ids.get(ray.id) ?? (keepExternalPorts ? ray.id : undefined) }));
      copy = remapped?.every(({ id }) => id) ? { ...copy, dimension: { ...copy.dimension, rays: remapped } } : detachedAngularDimension(copy);
    }
    if (item.dimension?.mode === radialMode) {
      copy = translateDimensionFrame(item, ...selectionOffset([item], dx, dy));
      const source = ids.get(item.dimension.source) ?? (keepExternalPorts ? item.dimension.source : undefined);
      copy = source ? { ...copy, dimension: { ...copy.dimension, source } } : detachedRadialDimension(copy);
    }
    const path = item.groupIds?.map((id) => groupIds.get(id));
    const parent = item.lane && (ids.get(item.lane.pool) ?? (keepExternalLanes ? item.lane.pool : undefined));
    const independent = copy.topicBranch && (!ids.has(item.from.port?.id) || !ids.has(item.to.port?.id)) ? withoutTopicBranch(copy) : copy;
    const placed = keepWorksheetOrigin ? independent : withoutWorksheetOrigin(independent);
    const { databaseColumn, databaseRelation, ...unbound } = withoutLane(placed);
    const database = mapDatabaseBinding(placed, (source) => ids.get(source) ?? (keepExternalPorts ? source : undefined));
    return { ...unbound, ...database, id: ids.get(item.id), ...(path ? { groupIds: path } : {}),
      ...(parent && { lane: { ...item.lane, pool: parent } }) };
  });
  return { ids, copies };
}

export function duplicateSelection(objects, picked, offset, eligible = () => true) {
  const items = selectedWithLinks(objects, withLaneMembers(objects, expandGroups(objects, picked)), eligible);
  if (objects.length + items.length > maxDiagramObjects) return null;
  const [dx, dy] = selectionOffset(items, offset, offset);
  return cloneDiagramItems(items, objects, dx, dy, shapeMap(objects), { keepExternalLanes: true }).copies;
}

export function captureDiagramBlock(objects, picked, eligible = () => true) {
  const selection = withLaneMembers(objects, expandGroups(objects, picked));
  const items = selectedWithLinks(objects, selection, eligible).filter(eligible);
  const { copies } = cloneDiagramItems(items, [], 0, 0, shapeMap(objects));
  const portable = compactDiagramGroups(withoutDrawingPageLinks(copies.map((item) => putOnLayer(item, 0))));
  return groupSelection(portable, new Set(portable.map(({ id }) => id)));
}

export function connectDiagramBlocks(objects, picked, style = diagramDefaults) {
  const units = selectionUnits(objects, picked).map(({ items }) => {
    const nodes = items.filter(isNode);
    return { items, nodes: nodes.some((item) => !item.groupFrame) ? nodes.filter((item) => !item.groupFrame) : nodes };
  }).filter(({ nodes }) => nodes.length);
  if (units.length !== 2 || objects.length >= maxDiagramObjects) return null;

  function center({ nodes }) {
    const { x, y, width, height } = unitBox({ items: nodes });
    return [x + width / 2, y + height / 2];
  }
  const [a, b] = units.map(center);
  const across = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const axis = across ? 0 : 1;
  const [source, target] = a[axis] <= b[axis] ? units : units.slice().reverse();
  const starts = new Set(source.items.map(({ id }) => id));
  const ends = new Set(target.items.map(({ id }) => id));
  if (objects.some((item) => item.kind === 'edge' && !item.dimension &&
      (starts.has(item.from.port?.id) && ends.has(item.to.port?.id) || ends.has(item.from.port?.id) && starts.has(item.to.port?.id)))) return null;

  function terminals({ items, nodes }, end) {
    const ids = new Set(nodes.map(({ id }) => id));
    const internal = new Set(items.filter((item) => item.kind === 'edge' && !item.dimension &&
      ids.has(item.from.port?.id) && ids.has(item.to.port?.id)).map((item) => item[end].port.id));
    const open = nodes.filter(({ id }) => !internal.has(id));
    return open.length ? open : nodes;
  }
  const exits = terminals(source, 'from').map((node) => throughPort(node, across ? 'right' : 'bottom'));
  const entries = terminals(target, 'to').map((node) => throughPort(node, across ? 'left' : 'top'));
  let from, to, best = Infinity;
  for (const exit of exits) {
    for (const entry of entries) {
      const distance = Math.hypot(exit.point[0] - entry.point[0], exit.point[1] - entry.point[1]);
      if (distance < best) {
        best = distance;
        from = exit;
        to = entry;
      }
    }
  }
  if (best < 1) return null;
  const link = edgeItem(nextDiagramId(objects), [from.point, to.point], style, [], 0, true, across ? 'horizontal' : 'vertical');
  return { ...link, from, to, avoidShapes: true, startMarker: 'none', endMarker: 'triangle' };
}

export const canAlign = (item) => isNode(item) || item.kind === 'text' || Boolean(item.lanePool);
export const canArrangeUnit = (unit) => unit.items.some((item) => canAlign(item) ||
  unit.groupId !== undefined && (item.kind === 'ink' || item.kind === 'edge' && looseEnds(item).length > 0));

function unitBox({ items }) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const item of items) {
    const points = item.kind === 'ink' ? item.points : item.kind === 'edge' ? looseEnds(item).map(({ point }) => point) :
      [[item.x, item.y], [item.x + item.width, item.y + item.height]];
    for (const [x, y] of points) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const selectionAlignment = {
  left: ['x', 'width', 0], center: ['x', 'width', .5], right: ['x', 'width', 1],
  top: ['y', 'height', 0], middle: ['y', 'height', .5], bottom: ['y', 'height', 1],
  horizontal: ['x', 'width'], vertical: ['y', 'height'],
};

function selectionLine(items) {
  const centers = (key, size) => items.map((item) => item[key] + item[size] / 2).sort((a, b) => a - b);
  const xs = centers('x', 'width');
  const ys = centers('y', 'height');
  const across = xs.at(-1) - xs[0] >= ys.at(-1) - ys[0];
  const along = across ? 'x' : 'y';
  const acrossSize = across ? 'width' : 'height';
  const normal = across ? 'y' : 'x';
  const normalSize = across ? 'height' : 'width';
  const overlaps = (a, b, key, size) => Math.min(a[key] + a[size], b[key] + b[size]) - Math.max(a[key], b[key]);
  // Keep separate rows or columns separate when lining up the selection would create overlaps.
  if (items.some((item, i) => items.slice(i + 1).some((other) =>
    overlaps(item, other, along, acrossSize) > 3 && overlaps(item, other, normal, normalSize) <= 0))) return null;
  const aligned = across ? ys : xs;
  const middle = Math.floor(items.length / 2);
  return { direction: across ? 'middle' : 'center', target: (aligned[middle] + aligned[aligned.length - 1 - middle]) / 2 };
}

export function arrangeSelection(objects, picked, direction) {
  const items = selectionUnits(objects, expandGroups(objects, picked)).filter(canArrangeUnit)
    .filter(({ items }) => !items.some((item) => picked.has(item.lane?.pool)))
    .map((unit) => {
      const related = withLaneMembers(objects, new Set(unit.items.map(({ id }) => id)));
      return { ...unitBox(unit), members: objects.filter(({ id }) => related.has(id)) };
    });
  if (items.length < 2) return objects;
  const automatic = direction === 'auto' ? selectionLine(items) : null;
  if (direction === 'auto' && !automatic) return objects;
  const [key, size, ratio] = selectionAlignment[automatic?.direction ?? direction];
  if (items.length < (ratio === undefined ? 3 : 2)) return objects;
  const starts = items.map((item) => item[key]);
  const ends = items.map((item) => item[key] + item[size]);
  const first = Math.min(...starts);
  const last = Math.max(...ends);
  const positions = new Map();
  if (ratio === undefined) {
    const gap = Math.max(0, (last - first - items.reduce((sum, item) => sum + item[size], 0)) / (items.length - 1));
    let at = first;
    for (const item of items.sort((a, b) => a[key] - b[key])) {
      positions.set(item, at);
      at += item[size] + gap;
    }
  } else {
    const target = automatic?.target ?? first + (last - first) * ratio;
    for (const item of items) positions.set(item, target - item[size] * ratio);
  }
  const moved = applyMoves(objects, items.flatMap((item) => {
    const delta = positions.get(item) - item[key];
    return translatedMembers(item.members, key === 'x' ? delta : 0, key === 'y' ? delta : 0);
  }));
  return refreshSwimlaneMembership(moved, picked);
}

export function removeItems(objects, picked) {
  const nodes = shapeMap(objects);
  function detach(item, end) {
    return end.port && picked.has(end.port.id) ? { point: resolveDimensionEnd(item, end, nodes) } : end;
  }
  const remaining = refreshDrawingDimensions(objects).filter((item) => !picked.has(item.id)).map((item) => {
    if (item.kind !== 'edge') return item.lane && picked.has(item.lane.pool) ? withoutLane(item) : item;
    if (item.dimension?.rays?.some(({ id }) => picked.has(id))) return detachedAngularDimension(item);
    if (picked.has(item.dimension?.source)) return detachedRadialDimension(item);
    const detached = mapDimensionEnds(item, (end) => detach(item, end));
    return detached !== item && item.topicBranch ? withoutTopicBranch(detached) : detached;
  });
  return pruneDatabaseBindings(remaining);
}

export function changeImageCrop(item, value) {
  const imageCrop = readImageCrop(value);
  const frame = imageCropFrame(item, imageCrop ?? fullImageCrop);
  const [x, y] = boundPoint([frame.x, frame.y]);
  const limit = imageBoxLimit(item.imageRotation);
  const next = { ...item, x, y, width: clamp(frame.width, 16, limit.width), height: clamp(frame.height, 16, limit.height) };
  if (imageCrop) next.imageCrop = imageCrop;
  else delete next.imageCrop;
  return next;
}

export function imageOrientationPlan(objects, item, rotation, flip, editable) {
  if (!objects.includes(item) || !editable.has(item.id)) return { issue: 'unavailable' };
  const angle = wrapImageRotation(rotation - (item.imageRotation ?? 0));
  const frame = rotateImageFrame(item, angle);
  if (!pointValid([frame.x, frame.y])) return { issue: 'bounds' };
  const next = { ...item, ...frame, imageRotation: readImageRotation(rotation), imageFlip: readImageFlip(flip) };
  if (!angle) return { objects: objects.map((object) => object === item ? next : object) };

  const attached = (end) => end.port?.id === item.id;
  const connections = objects.filter((object) => object.kind === 'edge' && dimensionEnds(object).some(attached));
  if (connections.some((edge) => !editable.has(edge.id))) return { issue: 'protectedConnection' };
  const turn = (end) => {
    if (!attached(end)) return end;
    const { side, ratio } = rotateImagePort(end.port, angle);
    if (end.port.fixed) {
      const [u, v] = end.port.fixed;
      const fixed = angle === 90 ? [1 - v, u] : angle === 180 ? [1 - u, 1 - v] : [v, 1 - u];
      return throughPort(next, side, ratio, fixed);
    }
    return throughPort(next, side, ratio);
  };
  const updates = new Map(connections.map((edge) => [edge.id, mapDimensionEnds(edge, turn)]));
  return { objects: objects.map((object) => object === item ? next : updates.get(object.id) ?? object) };
}

export function replaceImageAsset(item, asset, crop) {
  return { ...item, asset, imageCrop: readImageCrop(crop) };
}

export function resizeItem(item, point, keepCircular = false) {
  if (item.lanePool) return sizeSwimlanePool(item, point[0] - item.x, point[1] - item.y);
  const limit = imageBoxLimit(item.imageRotation);
  const width = point[0] - item.x, height = point[1] - item.y;
  if (keepCircular && circularGeometry(item)) {
    const minimum = Math.max(24 / item.width, 24 / item.height);
    const maximum = Math.min(limit.width / item.width, limit.height / item.height);
    if (minimum <= maximum) {
      const ratio = (width * item.width + height * item.height) / (item.width ** 2 + item.height ** 2);
      const scale = clamp(ratio, minimum, maximum);
      return { ...item, width: item.width * scale, height: item.height * scale };
    }
  }
  return { ...item, width: clamp(width, 24, limit.width), height: clamp(height, 24, limit.height) };
}

export function alignItem(item, objects, limit) {
  const profiles = (box, horizontal) => {
    const start = horizontal ? box.x : box.y;
    const length = horizontal ? box.width : box.height;
    return [start, start + length / 2, start + length];
  };
  function find(horizontal) {
    const own = profiles(item, horizontal);
    let best;
    for (const other of objects) {
      if (other.id === item.id || !isNode(other)) continue;
      for (const target of profiles(other, horizontal)) {
        for (const from of own) {
          const delta = target - from;
          if (Math.abs(delta) <= limit && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, target };
        }
      }
    }
    return best;
  }
  const x = find(true);
  const y = find(false);
  return { item: { ...item, x: item.x + (x?.delta ?? 0), y: item.y + (y?.delta ?? 0) },
    guides: [x && { x: x.target }, y && { y: y.target }].filter(Boolean) };
}

export function throughPort(node, side, ratio = .5, fixed) {
  const port = { id: node.id, side, ratio };
  if (fixed !== undefined) port.fixed = readFixedPort(fixed);
  return { point: portPoint(node, side, ratio, fixed), port };
}

export function buildFlow(labels, branching = false) {
  const objects = labels.map((label, index) => boxItem(index + 1, 'shape', 'rectangle',
    { x: 100 + index * 235, y: 170, width: 164, height: 72 }, diagramDefaults, label));
  const arrows = objects.slice(1).map((end, index) => ({
    id: objects.length + index + 1, kind: 'edge',
    from: throughPort(objects[branching ? 0 : index], 'right'), to: throughPort(end, 'left'),
    arrow: true, elbow: branching ? 'horizontal' : null, color: diagramDefaults.color, weight: diagramDefaults.weight, label: '', fontSize: 18,
  }));
  return arrangeFlow([...objects, ...arrows], branching ? 'vertical' : 'horizontal');
}

function arrangeGroupedFlow(items, axis) {
  const units = selectionUnits(items).filter((unit) => unit.items.some(isNode));
  if (units.length < 2) return items;
  const owner = new Map();
  const proxies = units.map((unit) => {
    const id = unit.items.find(isNode).id;
    for (const item of unit.items) if (isNode(item)) owner.set(item.id, id);
    return { id, kind: 'shape', shape: 'rectangle', ...unitBox(unit) };
  });
  const edges = items.flatMap((item) => {
    if (item.kind !== 'edge' || item.dimension) return [];
    const from = owner.get(item.from.port?.id);
    const to = owner.get(item.to.port?.id);
    if (from === undefined || to === undefined || from === to) return [];
    return [{ id: item.id, kind: 'edge', from: { port: { id: from } }, to: { port: { id: to } } }];
  });
  const layout = arrangeFlow([...proxies, ...edges], axis);
  if (!layout) return null;
  const moved = applyMoves(items, units.flatMap((unit, index) => {
    const from = proxies[index];
    const to = layout[index];
    return translatedMembers(unit.items, to.x - from.x, to.y - from.y);
  }));
  const nodes = shapeMap(moved);
  const horizontal = axis === 'horizontal';
  return moved.map((item) => {
    if (item.kind !== 'edge' || item.dimension || !item.from.port || !item.to.port || item.groupIds?.length) return item;
    const from = nodes.get(item.from.port.id);
    const to = nodes.get(item.to.port.id);
    if (from.groupIds?.length || to.groupIds?.length) return item;
    return { ...item, from: throughPort(from, horizontal ? 'right' : 'bottom'),
      to: throughPort(to, horizontal ? 'left' : 'top'), elbow: axis };
  });
}

function arrangeSwimlaneFlow(items, axis) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const { root, members } = partitionSwimlaneFigures(items, byId);
  function localFlow(scope) {
    const ids = new Set(scope.map(({ id }) => id));
    return arrangeFlow(scope.filter((item) => !item.lanePool && (item.kind !== 'edge' ||
      [item.from, item.to].every((end) => !end.port || ids.has(end.port.id)))), axis);
  }
  const changes = localFlow(root);
  if (!changes) return null;
  for (const pool of root.filter((item) => item.lanePool)) {
    const layout = swimlaneLayout(pool);
    const clusters = layout.phases.length ? swimlaneMemberClusters(items, pool, layout) : [];
    for (const slot of layout.lanes) {
      const laneItems = members.get(laneKey({ pool: pool.id, id: slot.id })) ?? [];
      const cells = layout.phases.length ? clusters.filter(({ lane }) => lane === slot.id) :
        [{ phase: undefined, items: laneItems }];
      for (const cell of cells) {
        const ids = new Set(cell.items.map(({ id }) => id));
        const inside = layout.phases.length ? laneItems.filter((item) => ids.has(item.id) || item.kind === 'edge' &&
          ids.has(item.from.port?.id) && ids.has(item.to.port?.id)) : laneItems;
        if (selectionUnits(inside).filter(canArrangeUnit).length < 2) continue;
        const arranged = localFlow(inside);
        if (!arranged) return null;
        const bounds = laneMemberBounds(arranged.filter(canBelongToLane));
        const box = swimlaneCell(slot, layout.phases.find(({ id }) => id === cell.phase));
        if (bounds.width > box.width || bounds.height > box.height) return null;
        const [dx, dy] = laneLocation(bounds, box, box.x - bounds.x, box.y - bounds.y);
        changes.push(...applyMoves(arranged, translatedMembers(arranged, dx, dy)));
      }
    }
  }
  return applyMoves(items, changes.filter((item) => byId.get(item.id) !== item));
}

export function arrangeFlow(items, axis, { crossGap = 34, rankGap = 96 } = {}) {
  if (items.some((item) => item.lanePool)) return arrangeSwimlaneFlow(items, axis);
  if (items.some((item) => item.groupIds?.length)) return arrangeGroupedFlow(items, axis);
  const order = items.filter(isNode).sort((a, b) => a.y - b.y || a.x - b.x);
  if (order.length < 2) return items;
  const nodes = shapeMap(order);
  const outgoing = new Map(order.map(({ id }) => [id, []]));
  const referents = new Map(order.map(({ id }) => [id, 0]));
  const levels = new Map(order.map(({ id }) => [id, 0]));
  for (const edge of items) {
    if (edge.kind !== 'edge' || edge.dimension || !edge.from.port || !edge.to.port) continue;
    const a = edge.from.port.id;
    const b = edge.to.port.id;
    if (!nodes.has(a) || !nodes.has(b)) continue;
    outgoing.get(a).push(b);
    referents.set(b, referents.get(b) + 1);
  }
  const queue = order.filter(({ id }) => referents.get(id) === 0).map(({ id }) => id);
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i];
    for (const b of outgoing.get(a)) {
      levels.set(b, Math.max(levels.get(b), levels.get(a) + 1));
      referents.set(b, referents.get(b) - 1);
      if (!referents.get(b)) queue.push(b);
    }
  }
  if (queue.length !== nodes.size) return null;
  const bands = new Map();
  const independent = [...outgoing.values()].every((edges) => !edges.length);
  order.forEach((node, index) => {
    const level = independent ? index : levels.get(node.id);
    if (!bands.has(level)) bands.set(level, []);
    bands.get(level).push(node);
  });
  const horizontal = axis === 'horizontal';
  const primary = horizontal ? 'width' : 'height';
  const secondary = horizontal ? 'height' : 'width';
  const crossSize = (band) => band.reduce((sum, node) => sum + node[secondary], 0) + crossGap * (band.length - 1);
  const largest = Math.max(...[...bands.values()].map(crossSize));
  if (largest > coordinateLimit - 105) return null;
  let ahead = 100;
  for (const [, band] of [...bands.entries()].sort(([a], [b]) => a - b)) {
    const depth = Math.max(...band.map((node) => node[primary]));
    if (ahead + depth > coordinateLimit) return null;
    let across = 105 + (largest - crossSize(band)) / 2;
    for (const node of band) {
      const at = ahead + (depth - node[primary]) / 2;
      nodes.set(node.id, { ...node, x: horizontal ? at : across, y: horizontal ? across : at });
      across += node[secondary] + crossGap;
    }
    ahead += depth + rankGap;
  }
  return items.map((item) => {
    if (isNode(item)) return nodes.get(item.id);
    if (item.kind !== 'edge' || item.dimension || !item.from.port || !item.to.port) return item;
    const { waypoints, ...edge } = item;
    return { ...edge, from: throughPort(nodes.get(item.from.port.id), horizontal ? 'right' : 'bottom'),
      to: throughPort(nodes.get(item.to.port.id), horizontal ? 'left' : 'top'), elbow: axis };
  });
}
