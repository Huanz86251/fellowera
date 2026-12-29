import { previewPointPrefix, previewPrefix } from '../shared/text-segments.js';
import { affinePoint, composeAffine } from '../pdf/affine.js';
import { dimensionLayout, dimensionOffsetLimit } from './dimensions.js';
import { dxfIndexedColor, dxfUnits, maxDxfBytes, unpackDxfUnicode } from './dxf-conventions.js';
import { dxfExtrusion, dxfGeometry, dxfPoint, dxfRadians } from './dxf-geometry.js';
import { dxfNumber, dxfString, dxfValue, readDxfSource } from './dxf-source.js';
import { fitImportedContour, importedBox } from './imported-geometry.js';
import { maxDiagramLayers, maxLayerName } from './layers.js';
import { boxItem, clamp, compactDiagramGroups, diagramDefaults, diagramObjectCapacity, edgeItem, maxDiagramLabel, maxDiagramNote, maxDiagramObjects } from './model.js';
import { cleanPageName, makePage } from './pages.js';
import { contourBounds, projectPathCommands } from './paths.js';
import { importedMembership, importedProject } from './project-import.js';
import { measureFigureText } from './scene.js';
import { sourceIssue } from './source-xml.js';

const identity = [1, 0, 0, 1, 0, 0];
const oppositeOCS = [-1, 0, 0, 1, 0, 0];
const entityAxes = new Set(['CIRCLE', 'ARC', 'POLYLINE', 'LWPOLYLINE', 'SOLID', 'TRACE', 'TEXT', 'ATTRIB', 'INSERT']);
const relative = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(Math.abs(a), Math.abs(b), 1);
const nearAxis = (value, span) => Math.abs(value) <= Math.max(span * 1e-7, 1e-8);

function definedColor(record) {
  const trueColor = dxfNumber(record, 420);
  if (Number.isInteger(trueColor) && trueColor >= 0 && trueColor <= 0xffffff) return '#' + trueColor.toString(16).padStart(6, '0');
  return dxfIndexedColor(Math.abs(dxfNumber(record, 62, 256)));
}

function referenceTables(records) {
  const layers = new Map(), lines = new Map(), dimensions = new Map();
  layers.set('0', { name: '0' });
  for (const record of records ?? []) {
    if (!['LAYER', 'LTYPE', 'DIMSTYLE'].includes(record.name)) continue;
    const name = unpackDxfUnicode(dxfString(record, 2));
    if (!name) continue;
    const key = name.toUpperCase();
    const flags = dxfNumber(record, 70, 0);
    if (record.name === 'LAYER') layers.set(key, { name, record,
      hidden: dxfNumber(record, 62, 7) < 0 || Boolean(flags & 1), locked: Boolean(flags & 4) });
    else if (record.name === 'LTYPE') lines.set(key, record.groups.filter(([code]) => code === 49).map(([, value]) => Number(value)));
    else dimensions.set(key, record);
  }
  return { layers, lines, dimensions };
}

function readBlocks(records) {
  const blocks = new Map();
  let current;
  for (const record of records ?? []) {
    if (record.name === 'BLOCK') current = { name: dxfString(record, 2).toUpperCase(), origin: dxfPoint(record, 10, 0),
      external: Boolean(dxfNumber(record, 70, 0) & 12), children: [] };
    else if (record.name === 'ENDBLK') {
      if (current?.name) blocks.set(current.name, current);
      current = undefined;
    } else current?.children.push(record);
  }
  return blocks;
}

function styleFor(record, layer, blockStyle, lines) {
  const color = definedColor(record) ?? (dxfNumber(record, 62) === 0 ? blockStyle?.color : undefined) ??
    definedColor(layer.record) ?? '#25323a';
  let line = dxfString(record, 6, 'BYLAYER').toUpperCase();
  if (line === 'BYBLOCK') line = blockStyle?.line ?? 'CONTINUOUS';
  if (line === 'BYLAYER') line = dxfString(layer.record, 6, 'CONTINUOUS').toUpperCase();
  const pattern = lines.get(line) ?? [];
  const strokeStyle = /CENTER|PHANTOM|DASHDOT/u.test(line) || pattern.length > 2 ? 'dash-dot' :
    /DOT/u.test(line) || pattern.length > 0 && pattern.every((item) => item <= 0) ? 'dot' :
      pattern.some((item) => item < 0) || /DASH|HIDDEN/u.test(line) ? 'dash' : 'solid';
  let lineweight = dxfNumber(record, 370, -1);
  if (lineweight === -2) lineweight = blockStyle?.lineweight ?? -1;
  if (lineweight === -1) lineweight = dxfNumber(layer.record, 370, -3);
  const weight = lineweight > 0 ? clamp(lineweight * 96 / 2540, 1, 16) : 1.5;
  return { ...diagramDefaults, color, line, strokeStyle, weight, lineweight, fill: 'none' };
}

function insertion(record, origin, col, row) {
  const sx = dxfNumber(record, 41, 1), sy = dxfNumber(record, 42, 1);
  const rotation = dxfRadians(dxfNumber(record, 50, 0));
  const xStep = col * dxfNumber(record, 44, 0), yStep = row * dxfNumber(record, 45, 0);
  const [x, y] = dxfPoint(record);
  const cosine = Math.cos(rotation), sine = Math.sin(rotation);
  const base = [sx * cosine, sx * sine, -sy * sine, sy * cosine, x + xStep * cosine - yStep * sine, y + xStep * sine + yStep * cosine];
  return composeAffine(base, [1, 0, 0, 1, -origin[0], -origin[1]]);
}

function pointExtent(points) {
  const xs = points.map(([x]) => x), ys = points.map((point) => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function dimensionOverrides(record) {
  const result = new Map();
  const { groups } = record;
  const application = groups.findIndex(([code, value]) => code === 1001 && String(value).trim() === 'ACAD');
  if (application < 0) return result;
  for (let i = application + 1; i < groups.length && groups[i][0] !== 1001; i++) {
    if (groups[i][0] !== 1000 || String(groups[i][1]).trim() !== 'DSTYLE' ||
        groups[i + 1]?.[0] !== 1002 || String(groups[i + 1][1]).trim() !== '{') continue;
    for (let j = i + 2; groups[j]?.[0] === 1070 && groups[j + 1] && groups[j + 1][0] !== 1002; j += 2) {
      result.set(Number(groups[j][1]), groups[j + 1][1]);
    }
    break;
  }
  return result;
}

function linearDimensionStyle(record, styles, header, unit) {
  const name = dxfString(record, 3, 'STANDARD').toUpperCase();
  const defined = styles.get(name);
  const overrides = dimensionOverrides(record);
  const property = (code, name, fallback) => overrides.get(code) ?? dxfValue(defined, code) ??
    (!defined ? header.get('$' + name) : undefined) ?? fallback;
  const label = String(dxfValue(record, 1) ?? '');
  // Keep authored display geometry when conversion would change the measurement.
  const suffix = String(property(3, 'DIMPOST', '')).trim();
  const format = Number(property(277, 'DIMLUNIT', dxfNumber(defined, 270, 2)));
  const compatible = ['', '<>', '<> ' + unit].includes(label) && ['', '<>', '<> ' + unit].includes(suffix) &&
    Number(property(144, 'DIMLFAC', 1)) === 1 && Number(property(45, 'DIMRND', 0)) === 0 && format === 2 &&
    [71, 72, 170].every((code) => Number(overrides.get(code) ?? dxfValue(defined, code) ?? 0) === 0);
  if (!compatible) return null;
  const authoredHeight = Number(property(140, 'DIMTXT', 0));
  const styleScale = Number(property(40, 'DIMSCALE', 1));
  const height = authoredHeight * (styleScale > 0 ? styleScale : 1);
  return { height: Number.isFinite(height) && height > 0 ? height : 0 };
}

function placedDimension(data, matrix, unit) {
  if (!unit || ![0, 1].includes(data.type)) return null;
  const points = [data.first, data.second, data.position].map((point) => affinePoint(matrix, point));
  if (points.flat().some((value) => !Number.isFinite(value))) return null;
  const [first, second] = points;
  const dx = second[0] - first[0], dy = second[1] - first[1], span = Math.hypot(dx, dy);
  if (!span) return null;
  if (data.type === 1) return { mode: 'aligned', points };
  const angle = data.angle;
  const axis = [matrix[0] * Math.cos(angle) + matrix[2] * Math.sin(angle), matrix[1] * Math.cos(angle) + matrix[3] * Math.sin(angle)];
  const length = Math.hypot(...axis);
  if (!length) return null;
  if (nearAxis(axis[1], length) && !nearAxis(dx, span)) return { mode: 'horizontal', points };
  if (nearAxis(axis[0], length) && !nearAxis(dy, span)) return { mode: 'vertical', points };
  return nearAxis(axis[0] * dy - axis[1] * dx, length * span) ? { mode: 'aligned', points } : null;
}

function dxfLabelSize(height, scale) {
  return clamp(height * scale * 1.45, 10, 72);
}

function dimensionItem(id, { mode, points, height }, transform, style) {
  const [first, last, line] = points.map((point) => affinePoint(transform, point));
  const normal = dimensionLayout([first, last], { mode, offset: 0 }).normal;
  const project = ([x, y]) => x * normal[0] + y * normal[1];
  const onLine = project(line);
  const projections = [project(first), project(last)];
  const edge = onLine < Math.min(...projections) ? Math.min(...projections) : Math.max(...projections);
  const offset = clamp(onLine - edge, -dimensionOffsetLimit, dimensionOffsetLimit);
  return { ...edgeItem(id, [first, last], style, [], 0), dimension: { mode, offset },
    ...(height > 0 && { fontSize: dxfLabelSize(height, transform[0]) }) };
}

function axisAligned(matrix) {
  const span = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]));
  return nearAxis(matrix[1], span) && nearAxis(matrix[2], span) || nearAxis(matrix[0], span) && nearAxis(matrix[3], span);
}

function shapeItem(id, primitive, transform, warn) {
  const commands = projectPathCommands(primitive.commands, transform);
  const { style } = primitive;
  if (primitive.line) return edgeItem(id, [commands[0].values, commands[1].values], style, [], 0);
  const extent = contourBounds([{ commands }]);
  const box = importedBox(extent, warn);
  const natural = primitive.naturalEllipse && relative(box.width, extent[2] - extent[0]) && relative(box.height, extent[3] - extent[1]);
  const paint = primitive.filled ? { ...style, fill: style.color } : style;
  const item = boxItem(id, 'shape', natural ? 'ellipse' : 'rectangle', box, paint);
  if (natural) return item;
  return { ...item, contours: [fitImportedContour(commands, box, box.width, box.height, primitive.filled ? 'fill' : 'outline')] };
}

function textItem(id, text, transform, style, warn) {
  const [x, y] = affinePoint(transform, text.point);
  const size = dxfLabelSize(text.height, transform[0]);
  const label = previewPointPrefix(text.label, maxDiagramLabel);
  if (label !== text.label || text.rotated) warn('dxfText');
  const rows = label.split('\n');
  const preferred = { ...style, fontSize: size };
  const width = clamp(Math.ceil(Math.max(...rows.map((row) => measureFigureText(row, size, preferred))) + size * .25), 16, 2200);
  const height = clamp(rows.length * size * 1.25 + 3, 16, 1600);
  const box = { x: x - width * text.horizontal / 2, y: y - height * text.vertical / 2, width, height };
  const item = boxItem(id, 'text', null, box, preferred, label);
  return label !== text.label ? { ...item, note: previewPrefix(text.label, maxDiagramNote) } : item;
}

function composeDxf(source, file, signal, labels) {
  const { sections, header } = source;
  const tables = referenceTables(sections.get('TABLES'));
  const blocks = readBlocks(sections.get('BLOCKS'));
  const units = dxfUnits[Number(header.get('$INSUNITS'))];
  const notes = new Map(), primitives = [], layers = new Map(), activeBlocks = new Set();
  let group = 0, visits = 0;
  function note(code, record) {
    if (!notes.has(code)) notes.set(code, { code, count: 0, ...(record?.line && { line: record.line }) });
    notes.get(code).count++;
  }
  function layerFor(record, context) {
    const original = unpackDxfUnicode(dxfString(record, 8, '0'));
    let raw = original.toUpperCase();
    if (raw === '0' && context.layer) raw = context.layer;
    const found = tables.layers.get(raw) ?? { name: original };
    const invisible = dxfNumber(record, 60, 0) !== 0 || record.name === 'ATTRIB' && Boolean(dxfNumber(record, 70, 0) & 1);
    const forcedHidden = (context.hidden || invisible) && !found.hidden;
    const forcedLocked = context.locked && !found.locked;
    const key = JSON.stringify([raw, Boolean(forcedHidden), Boolean(forcedLocked)]);
    if (!layers.has(key)) {
      if (layers.size >= maxDiagramLayers) throw sourceIssue('layerCapacity', record.line, { limit: maxDiagramLayers });
      const suffix = forcedHidden ? ' · ' + (labels?.hidden?.() ?? 'Hidden artwork') : forcedLocked ? ' · ' + (labels?.locked?.() ?? 'Locked artwork') : '';
      const base = previewPrefix(found.name, Math.max(0, maxLayerName - suffix.length));
      const name = (base + previewPrefix(suffix, maxLayerName)).trim() || null;
      layers.set(key, { id: layers.size, name, ...(found.hidden || forcedHidden ? { hidden: true } : {}),
        ...(found.locked || forcedLocked ? { locked: true } : {}) });
    }
    return { key: raw, source: found, layer: layers.get(key) };
  }
  function visit(records, options) {
    let attributeContext;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      signal.throwIfAborted();
      if (++visits > 8_000) throw sourceIssue('dxfComplex', record.line);
      if (record.name !== 'ATTRIB') attributeContext = undefined;
      if (attributeContext?.skip) continue;
      const context = attributeContext ?? options;
      const isInsert = record.name === 'INSERT';
      // ATTRIBs follow their INSERT in the parent coordinate system. Skip them if the INSERT is excluded.
      if (isInsert && dxfNumber(record, 66, 0) === 1) attributeContext = { skip: true };
      if (!options.path.length && (dxfNumber(record, 67, 0) === 1 || dxfString(record, 410, 'Model').toUpperCase() !== 'MODEL')) {
        note('dxfPaper', record);
        continue;
      }
      if (record.name === 'SEQEND') continue;
      const [ex, ey, ez] = dxfExtrusion(record);
      const unsupportedHatchPlane = record.name === 'HATCH' && (ex !== 0 || ey !== 0 || ez !== 1 || dxfNumber(record, 30, 0) !== 0);
      if (unsupportedHatchPlane || ![ex, ey, ez].every(Number.isFinite) || !nearAxis(ex, 1) || !nearAxis(ey, 1) || Math.abs(ez) < 1e-8 ||
          record.name === 'LINE' && !relative(dxfNumber(record, 30, 0), dxfNumber(record, 31, 0))) {
        note('dxfPlane', record); continue;
      }
      const vertices = [];
      if (record.name === 'POLYLINE') {
        while (records[i + 1]?.name === 'VERTEX') vertices.push(records[++i]);
        if (records[i + 1]?.name === 'SEQEND') i++;
      }
      const sourceGeometry = !isInsert && dxfGeometry(record, vertices);
      if (!isInsert && !sourceGeometry) { note('dxfEntities', record); continue; }
      const matrix = ez < 0 && entityAxes.has(record.name) ? composeAffine(options.matrix, oppositeOCS) : options.matrix;
      const { key, source: layerSource, layer } = layerFor(record, context);
      const style = styleFor(record, layerSource, options.style, tables.lines);
      function blockReference(block, transform) {
        if (!block || block.external || activeBlocks.has(block) || options.path.length >= 5) {
          note('dxfReferences', record); return;
        }
        if (transform.some((value) => !Number.isFinite(value))) { note('dxfGeometry', record); return; }
        activeBlocks.add(block);
        try { visit(block.children, { path: [...options.path, ++group], layer: key, hidden: layer.hidden, locked: layer.locked, style, matrix: transform }); }
        finally { activeBlocks.delete(block); }
      }
      if (isInsert) {
        if (attributeContext) attributeContext = { layer: key, hidden: layer.hidden, locked: layer.locked };
        const block = blocks.get(dxfString(record, 2).toUpperCase());
        if (!block) { note('dxfReferences', record); continue; }
        const columns = Math.max(1, dxfNumber(record, 70, 1)), rows = Math.max(1, dxfNumber(record, 71, 1));
        if (!Number.isInteger(columns) || !Number.isInteger(rows) || rows * columns > maxDiagramObjects) throw sourceIssue('complex', record.line);
        for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
          blockReference(block, composeAffine(matrix, insertion(record, block.origin, col, row)));
        }
        continue;
      }
      const { dimension, text, commands } = sourceGeometry;
      let primitive, extent;
      if (dimension) {
        const measurementStyle = units && linearDimensionStyle(record, tables.dimensions, header, units);
        const placed = measurementStyle && placedDimension(dimension, matrix, units);
        if (!placed) {
          const block = blocks.get(dimension.block.toUpperCase());
          note(block ? 'dxfDimensions' : 'dxfDimensionMissing', record);
          if (block) blockReference(block, matrix);
          continue;
        }
        primitive = { dimension: { ...placed, height: measurementStyle.height * Math.hypot(matrix[2], matrix[3]) } };
        extent = pointExtent(placed.points);
      } else if (text) {
        const point = affinePoint(matrix, text.point);
        const verticalSize = text.height * Math.hypot(matrix[2], matrix[3]);
        const width = Math.max(...text.label.split('\n').map((part) => part.length)) * verticalSize;
        const transformedAngle = Math.atan2(matrix[1] * Math.cos(text.direction) + matrix[3] * Math.sin(text.direction),
          matrix[0] * Math.cos(text.direction) + matrix[2] * Math.sin(text.direction));
        primitive = { text: { ...text, point, height: verticalSize, rotated: !nearAxis(transformedAngle, 1) } };
        extent = [point[0] - width * text.horizontal / 2, point[1] - verticalSize, point[0] + width * (1 - text.horizontal / 2),
          point[1] + verticalSize];
      } else {
        const path = projectPathCommands(commands, matrix);
        primitive = { ...sourceGeometry, commands: path,
          naturalEllipse: sourceGeometry.naturalEllipse && (axisAligned(matrix) ||
            record.name === 'CIRCLE' && relative(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3])) &&
            nearAxis(matrix[0] * matrix[2] + matrix[1] * matrix[3], 1)) };
        extent = contourBounds([{ commands: path }]);
      }
      if (!extent.every((value) => Number.isFinite(value) && Math.abs(value) <= 1e12)) { note('dxfGeometry', record); continue; }
      if (sourceGeometry.simplified) note('dxfCurve', record);
      if (primitives.length >= maxDiagramObjects) {
        throw sourceIssue('capacity', record.line, { capacity: diagramObjectCapacity(maxDiagramObjects, primitives.length + 1) });
      }
      primitives.push({ ...primitive, extent, style, path: options.path, layer, record });
    }
  }
  visit(sections.get('ENTITIES'), { matrix: identity, path: [] });
  if (!primitives.length) return { issue: { code: 'dxfEmpty' }, notes: [...notes.values()] };
  const sourceBounds = (items) => pointExtent(items.flatMap(({ extent: [x, y, x2, y2] }) => [[x, y], [x2, y2]]));
  const visible = primitives.filter(({ layer }) => !layer.hidden);
  const [x, y, right, top] = sourceBounds(visible.length ? visible : primitives);
  const [allX, allY, allRight, allTop] = sourceBounds(primitives);
  const span = Math.max(right - x, top - y, .01);
  const scale = Math.min(1100 / span, 2200 / Math.max(allRight - allX, .01), 1600 / Math.max(allTop - allY, .01), 1e9);
  if (scale < 1e-9) throw sourceIssue('bounds');
  const transform = [scale, 0, 0, -scale, 32 - x * scale, 32 + top * scale];
  const groups = new Map();
  const objects = primitives.map((primitive, index) => {
    const warn = (code) => note(code, primitive.record);
    const id = index + 1;
    const item = primitive.dimension ? dimensionItem(id, primitive.dimension, transform, primitive.style) :
      primitive.text ? textItem(id, primitive.text, transform, primitive.style, warn) : shapeItem(id, primitive, transform, warn);
    return importedMembership(item, primitive.path, primitive.layer.id, groups);
  });
  const name = cleanPageName(file.name.replace(/\.dxf$/iu, '')) || labels?.drawing || 'DXF drawing';
  const precision = Number(header.get('$LUPREC') ?? 2);
  const sourceFactor = 1 / scale;
  const dimensionScale = { unit: units ?? 'px', factor: units ? sourceFactor : 1,
    precision: Number.isInteger(precision) ? clamp(precision, 0, 4) : 2,
    cadSource: { origin: [x - 32 * sourceFactor, top + 32 * sourceFactor], factor: sourceFactor } };
  const page = makePage(name, { objects: compactDiagramGroups(objects), layers: [...layers.values()],
    dimensionScale, settings: { tool: 'select', gridOn: false, hintDismissed: true } });
  return { project: importedProject(name, [page], new Map()), notes: [...notes.values()],
    summary: { objects: objects.length, layers: layers.size, units, dimensions: objects.filter((item) => item.dimension).length } };
}

export async function readDxfFile(file, signal, labels) {
  try {
    signal.throwIfAborted();
    if (file.size > maxDxfBytes) throw sourceIssue('dxfSize');
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    return composeDxf(readDxfSource(bytes, signal), file, signal, labels);
  } catch (error) {
    signal.throwIfAborted();
    return { issue: error.sourceIssue ?? { code: 'read' }, notes: [] };
  }
}
