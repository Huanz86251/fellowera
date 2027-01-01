import { previewPrefix } from '../shared/text-segments.js';
import { readDrawioImageCrop } from './image-crop.js';
import { orientedImagePoint, rotateImageFrame, unrotatedImageFrame } from './image-orientation.js';
import { mapDatabaseBinding, pruneDatabaseBindings, readDatabaseBinding } from './database-links.js';
import { shapesById } from './catalog.js';
import { angularMode, dimensionOffsetLimit, radialMode, radialStart, readDimension, readDimensionScale, seriesMode } from './dimensions.js';
import { drawioAppearance, drawioColor, drawioImageOrientation, drawioLabel, drawioMarker, drawioPlainText, drawioShape, drawioStyle, sourceNumber } from './drawio-style.js';
import { drawioWorksheetPreview, drawioWorksheetTables, drawioWorksheetWorkbook } from './drawio-worksheet.js';
import { maxDiagramLayers, maxLayerName } from './layers.js';
import { localId, prepareImage } from './media.js';
import { boxItem, clamp, compactDiagramGroups, diagramObjectCapacity, imageBoxLimit, importedCaption, isNode, maxDiagramNote, maxDiagramObjects, maxEdgeWaypoints, nearestPort,
  throughPort, validConnectorPoint } from './model.js';
import { canUsePageBackground, cleanPageName } from './pages.js';
import { pathCommand, readContours } from './paths.js';
import { displayName, storageBudget } from './project-file.js';
import { importedMembership, importedProject } from './project-import.js';
import { decodeSourceBase64, inflateSource, readSourceXml, sourceIssue } from './source-xml.js';

const tag = (entry, name) => entry?.name === name && !entry.namespace;
const child = (entry, name, role) => entry?.children.find((item) => tag(item, name) && (role === undefined || item.attrs.as === role));
const point = (entry) => [sourceNumber(entry?.attrs.x), sourceNumber(entry?.attrs.y)];
const plus = ([x, y], [u, v]) => [x + u, y + v];
const relative = (cell) => cell.geometry?.attrs.relative === '1';
const locked = (style) => style.locked === '1' || style.locked === 'true';
const pageReference = (text) => typeof text === 'string' && text.startsWith('data:page/id,') ? text.slice(13) : undefined;
const catalogNames = new Map([...shapesById.values()].map(({ id, en }) => [en, id]));
const stencilLimit = 192 * 1024;
const stencilCommands = { move: ['M', 'x', 'y'], line: ['L', 'x', 'y'], curve: ['C', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3'], close: ['Z'] };

function readCells(model, warn) {
  const root = child(model, 'root');
  if (!root) throw sourceIssue('format', model.line);
  const cells = new Map();
  for (const entry of root.children) {
    const cell = tag(entry, 'mxCell') ? entry : child(entry, 'mxCell');
    if (!cell) continue;
    const attrs = cell.attrs;
    const { id = attrs.id, label, link, tooltip, stratadatabase: strataDatabase,
      stratadimension: strataDimension, stratadimensionscale: strataDimensionScale } = entry.attrs;
    if (!id || cells.has(id)) throw sourceIssue('cells', entry.line);
    const style = drawioStyle(attrs.style);
    const value = label ?? attrs.value;
    const hideLabel = style.nolabel === '1' && (attrs.vertex === '1' || attrs.edge === '1');
    if (hideLabel && value?.trim()) warn('labels');
    cells.set(id, { key: id, id: cells.size + 1, parent: attrs.parent, source: attrs.source, target: attrs.target,
      value: hideLabel ? '' : value, link: link ?? attrs.link, tooltip, strataDatabase, strataDimension, strataDimensionScale,
      vertex: attrs.vertex === '1', edge: attrs.edge === '1',
      visible: attrs.visible !== '0', collapsed: attrs.collapsed === '1', geometry: child(cell, 'mxGeometry'),
      style, line: cell.line });
  }
  const roots = [...cells.values()].filter(({ parent, edge, vertex }) => !parent && !edge && !vertex);
  if (roots.length !== 1) throw sourceIssue('cells', root.line);
  return { cells, root: roots[0] };
}

function restoreDatabaseBindings(cells, objects, warn) {
  const placed = [];
  for (const [key, cell] of cells) {
    const item = objects.get(key);
    if (!item) continue;
    if (!cell.strataDatabase) { placed.push(item); continue; }
    try {
      const raw = JSON.parse(cell.strataDatabase);
      const binding = readDatabaseBinding({ ...raw, kind: item.kind },
        (id) => typeof id === 'string' && objects.has(id), maxDiagramObjects, maxDiagramNote);
      placed.push({ ...item, ...mapDatabaseBinding(binding, (id) => objects.get(id)?.id) });
    } catch {
      warn('databaseBindings');
      placed.push(item);
    }
  }
  const validated = pruneDatabaseBindings(placed);
  if (validated.some((item, index) => item !== placed[index])) warn('databaseBindings');
  return validated;
}

function readLayers(cells, root) {
  const sources = [...cells.values()].filter(({ vertex, edge, parent }) => !vertex && !edge && parent === root.key);
  if (sources.length > maxDiagramLayers) throw sourceIssue('layerCapacity', undefined, { limit: maxDiagramLayers });
  const layers = sources.map((cell, id) => ({ id, name: previewPrefix(cell.value?.trim() ?? '', maxLayerName) || null,
    ...(!cell.visible && { hidden: true }), ...(locked(cell.style) && { locked: true }) }));
  return { layers: layers.length ? layers : [{ id: 0, name: null }],
    byCell: new Map(sources.map((cell, i) => [cell.key, layers[i]])) };
}

function cellLayout(cells, root, byLayer) {
  const layout = new Map();
  const visiting = new Set();
  function locate(cell) {
    const known = layout.get(cell.key);
    if (known) return known;
    if (visiting.has(cell.key) || visiting.size >= 64) throw sourceIssue('parents', cell.line);
    visiting.add(cell.key);
    const layer = byLayer.get(cell.key);
    let result = { origin: [0, 0], outer: [0, 0], width: 0, height: 0,
      layer: layer?.id ?? 0, groups: [], hidden: false, locked: false };
    if (cell !== root && !layer) {
      const parent = cells.get(cell.parent);
      if (!parent) throw sourceIssue('parents', cell.line);
      const area = locate(parent);
      let position = point(cell.geometry);
      if (relative(cell) && cell.vertex) {
        position = plus([position[0] * area.width, position[1] * area.height], point(child(cell.geometry, 'mxPoint', 'offset')));
      }
      result = { origin: plus(area.origin, position), outer: area.origin,
        width: sourceNumber(cell.geometry?.attrs.width), height: sourceNumber(cell.geometry?.attrs.height),
        layer: area.layer, groups: parent.vertex ? [...area.groups, parent.id] : area.groups,
        hidden: area.hidden || !cell.visible, locked: area.locked || locked(cell.style) };
    }
    visiting.delete(cell.key);
    layout.set(cell.key, result);
    return result;
  }
  return locate;
}

function useLayers(layers) {
  const variants = new Map();
  return (area) => {
    const source = layers[area.layer];
    const hidden = Boolean(source.hidden || area.hidden);
    const fixed = Boolean(source.locked || area.locked);
    if (hidden === Boolean(source.hidden) && fixed === Boolean(source.locked)) return source.id;
    const key = [source.id, hidden, fixed].join(':');
    if (variants.has(key)) return variants.get(key);
    if (layers.length >= maxDiagramLayers) throw sourceIssue('layerCapacity', undefined, { limit: maxDiagramLayers });
    const id = layers.length;
    layers.push({ id, name: source.name, ...(hidden && { hidden }), ...(fixed && { locked: true }) });
    variants.set(key, id);
    return id;
  };
}

function addMembership(object, area, layer, groupIds, ownGroup = false) {
  return importedMembership(object, ownGroup ? [...area.groups, object.id] : area.groups, layer, groupIds);
}

function nativePageId(raw, ids, source, warn) {
  if (!raw) return undefined;
  const reference = pageReference(raw);
  const target = ids.get(reference);
  if (target && target !== source) return target;
  if (reference !== undefined) warn('pageLinks');
  else warn('externalLinks');
  return undefined;
}

async function imageAsset(source, context) {
  const { copies, assets, signal, warn } = context;
  if (!source) return null;
  if (copies.has(source)) return copies.get(source);
  const data = source.match(/^data:(image\/(?:png|jpeg|gif|webp|bmp|svg\+xml|avif)),([\s\S]+)$/i);
  let asset = null;
  if (data) {
    try {
      const type = data[1].toLowerCase();
      const payload = data[2];
      const content = type === 'image/svg+xml' && /^[<%]/.test(payload) ?
        (payload.startsWith('%') ? decodeURIComponent(payload) : payload) : decodeSourceBase64(payload);
      const ending = type === 'image/svg+xml' ? 'svg' : type.split('/')[1];
      asset = await prepareImage(new File([content], 'diagram-image.' + ending, { type }), signal);
    } catch { signal.throwIfAborted(); }
  }
  if (!asset) warn('images');
  copies.set(source, asset);
  if (asset) {
    context.imageBytes += asset.blob.size;
    if (context.imageBytes > storageBudget) throw sourceIssue('size');
    assets.set(asset.id, asset);
  }
  return asset;
}

function stencilAnchorModes(value) {
  if (!value) return undefined;
  try { return JSON.parse(value); }
  catch { return undefined; }
}

function ownedStencilContours(root) {
  const paths = child(root, 'foreground')?.children.filter((entry) => tag(entry, 'path') && entry.attrs.stratarole);
  if (!paths?.length) return undefined;
  const extent = [sourceNumber(root.attrs.w), sourceNumber(root.attrs.h)];
  if (extent.some((size) => size <= 0)) throw sourceIssue('shapes');
  return readContours(paths.map(({ attrs, children }) => ({
    role: attrs.stratarole,
    anchorModes: stencilAnchorModes(attrs.strataanchormodes),
    commands: children.map((entry) => {
      const command = Object.hasOwn(stencilCommands, entry.name) && !entry.namespace && stencilCommands[entry.name];
      if (!command) throw sourceIssue('shapes');
      const [type, ...coordinates] = command;
      return { type, values: coordinates.map((axis, index) => sourceNumber(entry.attrs[axis], NaN) * 100 / extent[index % 2]) };
    }),
  })));
}

async function catalogGeometry(style, signal) {
  const shape = drawioShape(style);
  // Native triangles point east by default. Use editable outlines for horizontal directions.
  const direction = style.direction ?? 'east';
  if (shape === 'triangle' && (direction === 'east' || direction === 'west')) {
    const tip = direction === 'east' ? 100 : 0;
    const base = 100 - tip;
    const startY = direction === 'east' ? 0 : 100;
    return { shape, contours: [{ role: 'outline', commands: [pathCommand('M', base, startY),
      pathCommand('L', tip, 50), pathCommand('L', base, 100 - startY), pathCommand('Z')] }] };
  }
  if (shape) return { shape };
  const stencil = style.shape?.match(/^stencil\(([A-Za-z0-9+/=]+)\)$/)?.[1];
  if (!stencil || stencil.length > stencilLimit) return null;
  try {
    const blob = new Blob([decodeSourceBase64(stencil)]);
    const bytes = await inflateSource(blob, 'deflate-raw', stencilLimit, signal);
    if (!bytes) return null;
    const xml = decodeURIComponent(new TextDecoder().decode(bytes));
    const root = readSourceXml(xml, { limit: stencilLimit });
    if (!tag(root, 'shape')) return null;
    const contours = ownedStencilContours(root);
    const shape = catalogNames.get(root.attrs.name);
    return contours ? { shape: shape ?? 'rectangle', contours } : shape ? { shape } : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

function connectorPoints(cell, area) {
  const geometry = cell.geometry;
  const array = child(geometry, 'Array', 'points');
  const points = (array?.children ?? []).filter((entry) => tag(entry, 'mxPoint'));
  if (points.length > maxEdgeWaypoints) throw sourceIssue('bends', cell.line);
  return points.map((entry) => plus(area.outer, point(entry)));
}

const explicitAnchor = (style, anchor) => style[anchor + 'x'] !== undefined && style[anchor + 'y'] !== undefined;

const straightConnector = style => (!style.edgestyle || style.edgestyle === 'none') && style.orthogonal !== '1';

function perimeterPoint(node, style, [x, y]) {
  // Intersect the ray from the centre to the next bend in a unit box.
  // The triangle's two sloped sides meet halfway along the tip edge.
  const dx = 2 * (x - node.x) / node.width - 1;
  const dy = 2 * (y - node.y) / node.height - 1;
  let scale;
  switch (style.perimeter) {
    case 'rhombusPerimeter': scale = Math.abs(dx) + Math.abs(dy); break;
    case 'ellipsePerimeter': scale = Math.hypot(dx, dy); break;
    case 'trianglePerimeter': {
      const vertical = style.direction === 'north' || style.direction === 'south';
      const reverse = style.direction === 'north' || style.direction === 'west';
      const along = (vertical ? dy : dx) * (reverse ? -1 : 1);
      scale = Math.max(-along, along + 2 * Math.abs(vertical ? dx : dy));
      break;
    }
    case undefined:
    case 'rectanglePerimeter': scale = Math.max(Math.abs(dx), Math.abs(dy)); break;
    default: return null;
  }
  if (!scale) return null;
  return [node.x + node.width * (1 + dx / scale) / 2, node.y + node.height * (1 + dy / scale) / 2];
}

function sitePort(node, point) {
  const near = nearestPort([node], point, Infinity, undefined, { outlineRatios: true });
  if (Math.hypot(near.point[0] - point[0], near.point[1] - point[1]) < 1e-6) return near;
  const u = (point[0] - node.x) / node.width;
  const v = (point[1] - node.y) / node.height;
  if (u < 0 || u > 1 || v < 0 || v > 1) return near;
  // A fixed site can be inside the outline or between native ports.
  // Keep the nearest side for routing, and the exact location for resizing.
  return { point, port: { ...near.port, fixed: [u, v] } };
}

function connectorEnd(cell, spec, nodes, cells, locate, warn) {
  const { field, anchor, adjacent } = spec;
  const area = locate(cell);
  const loose = child(cell.geometry, 'mxPoint', field + 'Point');
  const target = cell[field];
  let terminal = cells.get(target);
  if (!target) {
    if (!loose) throw sourceIssue('endpoints', cell.line);
    return { point: plus(area.outer, point(loose)) };
  }
  const terminalPoint = terminal && locate(terminal);
  const fromPort = terminal && relative(terminal) && !nodes.has(terminal.key);
  if (fromPort) terminal = cells.get(terminal.parent);
  const node = nodes.get(terminal?.key);
  if (!node) {
    if (loose) { warn('endpoints'); return { point: plus(area.outer, point(loose)) }; }
    throw sourceIssue('endpoints', cell.line);
  }
  const style = cell.style;
  const explicit = explicitAnchor(style, anchor);
  const rectangle = node.kind === 'shape' && node.shape === 'rectangle' && !node.contours && node.width > 0 && node.height > 0;
  // Preserve the existing picture transform. Other shapes can request
  // an anchor in the unrotated frame, including non-square shapes.
  let targetRotation = node.imageRotation;
  if (node.kind === 'image' && terminal.style.anchorpointdirection === '0') {
    targetRotation = drawioImageOrientation(terminal.style).angle;
  } else if (explicit && node.kind === 'shape' && terminal.style.direction && terminal.style.anchorpointdirection === '1') {
    targetRotation = drawioImageOrientation({ direction: terminal.style.direction }).rotation;
  }
  const frame = unrotatedImageFrame(node.kind === 'shape' ? { ...node, imageRotation: targetRotation } : node);
  const position = explicit ?
    orientedImagePoint({ ...node, imageRotation: targetRotation },
      [frame.x + frame.width * sourceNumber(style[anchor + 'x'], .5) + sourceNumber(style[anchor + 'dx']),
        frame.y + frame.height * sourceNumber(style[anchor + 'y'], .5) + sourceNumber(style[anchor + 'dy'])]) :
    terminalPoint && fromPort ? plus(terminalPoint.origin, [terminalPoint.width / 2, terminalPoint.height / 2]) : adjacent;
  // An explicit lateral tip also lies on the top and bottom contour projections.
  if (explicit && node.shape === 'triangle' && node.contours && position[1] === frame.y + frame.height / 2) {
    const side = position[0] === frame.x ? 'left' : position[0] === frame.x + frame.width ? 'right' : null;
    if (side) {
      const endpoint = throughPort(node, side);
      if (endpoint.point[0] === position[0]) return endpoint;
    }
  }
  if (!fromPort) {
    if (explicit && style[anchor + 'perimeter'] === '0') return sitePort(node, position);
    if ((explicit || straightConnector(style)) && (rectangle || terminal.style.perimeter ||
        ['rounded', 'pill', 'ellipse', 'diamond'].includes(node.shape) && !node.contours)) {
      const site = perimeterPoint(node, terminal.style, position);
      if (site) return sitePort(node, site);
    }
  }
  return nearestPort([node], position, Infinity, undefined, { outlineRatios: true });
}

function buildConnector(cell, nodes, cells, locate, separateLabel, warn) {
  const area = locate(cell);
  const waypoints = connectorPoints(cell, area);
  const midpoint = (key, side) => {
    const target = cells.get(key);
    if (target) {
      const extent = locate(target);
      return plus(extent.origin, [extent.width / 2, extent.height / 2]);
    }
    return plus(area.outer, point(child(cell.geometry, 'mxPoint', side + 'Point')));
  };
  // Resolve a fixed anchor before projecting the other end of a straight connector.
  const endpoint = (field, anchor, adjacent) => connectorEnd(cell, { field, anchor, adjacent }, nodes, cells, locate, warn);
  const straight = !waypoints.length && straightConnector(cell.style);
  const fixedEntry = straight && explicitAnchor(cell.style, 'entry') && !explicitAnchor(cell.style, 'exit');
  const entry = fixedEntry ? endpoint('target', 'entry') : null;
  const from = endpoint('source', 'exit', waypoints[0] ?? entry?.point ?? midpoint(cell.target, 'target'));
  const to = entry ?? endpoint('target', 'entry', waypoints.at(-1) ??
    (straight && explicitAnchor(cell.style, 'exit') ? from.point : midpoint(cell.source, 'source')));
  const appearance = drawioAppearance(cell.style, warn);
  const labelSource = separateLabel && !cell.value?.trim() ? separateLabel : cell;
  const text = labelSource === cell ? appearance : drawioAppearance(labelSource.style, warn);
  const startMarker = drawioMarker(cell.style, 'start', warn);
  const endMarker = drawioMarker(cell.style, 'end', warn);
  const background = drawioColor(labelSource.style.labelbackgroundcolor);
  const edgeStyle = cell.style.edgestyle?.toLowerCase();
  const orthogonal = !waypoints.length && /(?:orthogonal|segment|entityrelation)/.test(edgeStyle ?? '');
  const elbow = !waypoints.length && (orthogonal || edgeStyle?.includes('elbow')) ?
    (cell.style.elbow === 'vertical' || cell.style.elbow !== 'horizontal' &&
      (from.port?.side === 'top' || from.port?.side === 'bottom') ? 'vertical' : 'horizontal') : null;
  const { textColor, fontSize, bold, italic, underline } = text;
  const noLine = cell.style.strokecolor === 'none' && startMarker === 'none' && endMarker === 'none';
  const markerOnly = cell.style.stratamarkeronly === appearance.color && (startMarker !== 'none' || endMarker !== 'none');
  return { id: cell.id, kind: 'edge', ...((noLine || markerOnly) && { hideShaft: true }),
    color: noLine ? '#000000' : appearance.color, weight: appearance.weight, strokeStyle: appearance.strokeStyle,
    from, to, elbow, ...(orthogonal && { avoidShapes: true }), ...(waypoints.length > 0 && { waypoints }),
    arrow: endMarker !== 'none', startMarker, endMarker, textColor, fontSize, bold, italic, underline,
    ...drawioLabel(labelSource.value, labelSource.style, warn), ...(background && background !== 'none' && { labelBackground: background }) };
}

function buildDimension(cell, area, nodes, objects, warn) {
  const { width, height, origin } = area;
  const { style } = cell;
  const appearance = drawioAppearance(style, warn);
  const caption = drawioLabel(cell.value, style, warn);
  const { label } = caption;
  const line = { id: cell.id, kind: 'edge', ...appearance, ...caption, arrow: false, elbow: null,
    ...(style.stratadouble === '1' && { strokeStyle: 'double' }) };
  if (cell.strataDimension) {
    try {
      const data = JSON.parse(cell.strataDimension);
      function absolute(point) {
        if (!Array.isArray(point) || point.length !== 2 ||
            !point.every((value) => Number.isFinite(value) && Math.abs(value) <= 2)) throw new Error('Invalid dimension point.');
        return plus(origin, [point[0] * width, point[1] * height]);
      }
      if (data.mode === angularMode) {
        const rays = Array.isArray(data.rays) && data.rays.length === 2 ? data.rays.map((ray) => {
          const source = objects.get(ray?.id);
          return { end: ray?.end, id: source?.kind === 'edge' && !source.dimension ? source.id : undefined };
        }) : undefined;
        const dimension = readDimension({ ...data, vertex: absolute(data.vertex), rays: rays?.every(({ id }) => id) ? rays : undefined });
        return { ...line, dimension, label: label === data.measured ? '' : label,
          from: { point: absolute(data.from?.point) }, to: { point: absolute(data.to?.point) } };
      }
      if (data.mode === radialMode) {
        const source = nodes.get(data.source);
        const id = source?.kind === 'shape' ? source.id : undefined;
        const dimension = readDimension({ ...data, source: id, unavailable: id ? data.unavailable : undefined });
        const relative = data.from?.point;
        if (!Array.isArray(relative) || relative.length !== 2 || !relative.every(Number.isFinite)) throw new Error('Invalid radial center.');
        const center = plus(origin, [relative[0] * width, relative[1] * height]);
        const rim = radialStart({ ...dimension, center });
        if (!validConnectorPoint(center) || !validConnectorPoint(rim)) throw new Error('Invalid radial center.');
        return { ...line, dimension, label: label === data.measured ? '' : label, from: { point: center }, to: { point: rim } };
      }
      const dimension = readDimension(data);
      function restore(end) {
        const position = absolute(end?.point);
        const target = nodes.get(end.port?.id);
        const { side, ratio } = end.port ?? {};
        if (!target || !['top', 'right', 'bottom', 'left'].includes(side) || !Number.isFinite(ratio) || ratio < 0 || ratio > 1)
          return { point: position };
        return throughPort(target, side, ratio, end.port.fixed);
      }
      if (dimension.mode === seriesMode) {
        if (dimension.between.length > maxDiagramObjects - 3) throw new Error('Invalid dimension series.');
        dimension.between = dimension.between.map(restore);
      }
      return { ...line, label: label === data.measured ? '' : label, dimension, from: restore(data.from), to: restore(data.to) };
    } catch { warn('appearance'); }
  }
  if (style.shape !== 'dimension') return null;
  const vertical = style.direction === 'north' || style.direction === 'south';
  const farSide = style.direction === 'west' || style.direction === 'south';
  const extent = vertical ? width : height;
  const across = farSide ? extent : 0;
  const ends = vertical ? [[across, 0], [across, height]] : [[0, across], [width, across]];
  const distance = clamp(extent - 5, 0, dimensionOffsetLimit);
  return { ...line, from: { point: plus(origin, ends[0]) }, to: { point: plus(origin, ends[1]) },
    dimension: { mode: vertical ? 'vertical' : 'horizontal', offset: distance * (farSide === vertical ? -1 : 1) } };
}

function pageBackground(model, ids, source, warn) {
  if (!model.attrs.backgroundimage) return undefined;
  let background;
  try { background = JSON.parse(model.attrs.backgroundimage); } catch { /* Unsupported background. */ }
  const target = ids.get(pageReference(background?.src));
  if (target && target !== source) return target;
  warn('backgrounds');
  return undefined;
}

async function buildPage(model, pageId, context) {
  const { ids, signal, warn } = context;
  const { cells, root } = readCells(model, warn);
  const { layers, byCell } = readLayers(cells, root);
  const locate = cellLayout(cells, root, byCell);
  const toLayer = useLayers(layers);
  const groupIds = new Map();
  const objects = new Map();
  function checkCapacity(line) {
    if (objects.size >= maxDiagramObjects) {
      throw sourceIssue('capacity', line, { capacity: diagramObjectCapacity(maxDiagramObjects, objects.size + 1) });
    }
  }
  const nested = new Set();
  const terminals = new Set();
  const edgeLabels = new Map();
  for (const cell of cells.values()) {
    if (!cell.vertex && !cell.edge) continue;
    locate(cell);
    if (cell.edge) { terminals.add(cell.source); terminals.add(cell.target); continue; }
    const parent = cells.get(cell.parent);
    if (parent?.edge && relative(cell)) {
      // A hidden child must never become the visible line's caption.
      if (!cell.value?.trim()) continue;
      if (!cell.visible || edgeLabels.has(parent.key) || parent.value?.trim()) warn('labels');
      else edgeLabels.set(parent.key, cell);
    } else if (parent?.vertex) nested.add(parent.key);
  }

  const worksheets = drawioWorksheetTables(cells, terminals);
  const nodes = new Map();
  for (const cell of cells.values()) {
    signal.throwIfAborted();
    const { key, id, style } = cell;
    if (!cell.vertex || worksheets.internal.has(key) || cells.get(cell.parent)?.edge && relative(cell)) continue;
    if (cell.strataDimension || style.shape === 'dimension' ||
        style.strataserieslabel === '1' && cells.get(cell.parent)?.strataDimension) continue;
    const area = locate(cell);
    const group = style.shape === 'group';
    const attached = terminals.has(key);
    const caption = drawioLabel(cell.value, style, warn);
    const { label } = caption;
    if (cell.collapsed) warn('collapsed');
    if (relative(cell) && (style.port === '1' || !area.width && !area.height) || group && !label && !attached && !cell.link) continue;
    checkCapacity(cell.line);
    const picture = style.image ? await imageAsset(style.image, context) : null;
    const orientation = picture ? drawioImageOrientation(style) : null;
    const [x, y] = area.origin;
    const frame = rotateImageFrame({ x, y, width: area.width, height: area.height }, orientation?.angle);
    const limit = imageBoxLimit(orientation?.rotation);
    if (frame.width < 16 || frame.width > limit.width || frame.height < 16 || frame.height > limit.height) warn('sizes');
    const box = { ...frame, width: clamp(frame.width, 16, limit.width), height: clamp(frame.height, 16, limit.height) };
    const worksheet = worksheets.tables.get(key);
    if (worksheet) {
      context.worksheetAsset ??= localId();
      const sheet = context.worksheets.length;
      context.worksheets.push({ label, values: worksheet.values });
      const table = { ...boxItem(id, 'table', null, box, { ...drawioAppearance(style, warn), ...caption }, label),
        asset: context.worksheetAsset, sheet, preview: drawioWorksheetPreview(worksheet) };
      const targetPageId = nativePageId(cell.link, ids, pageId, warn);
      if (targetPageId) table.targetPageId = targetPageId;
      const item = addMembership(table, area, toLayer(area), groupIds);
      objects.set(key, item);
      nodes.set(key, item);
      continue;
    }
    const text = !attached && !picture && (style.shape === 'text' || style.shape === 'label' && style.fillcolor === 'none' &&
      style.strokecolor === 'none' || group);
    const kind = picture ? 'image' : text ? 'text' : 'shape';
    const geometry = kind === 'shape' ? await catalogGeometry(style, signal) : undefined;
    if (kind === 'shape' && !geometry) warn('shapes');
    const appearance = drawioAppearance(style, warn, { picture: Boolean(picture), shapeFill: kind === 'shape' && !group && style.shape !== 'text' });
    if (group || !picture && style.shape === 'text') appearance.fill = 'none';
    if (geometry?.contours && style.stratadouble === '1') appearance.strokeStyle = 'double';
    const object = boxItem(id, kind, geometry?.shape ?? 'rectangle', box, { ...appearance, ...caption }, label);
    if (geometry?.contours) object.contours = geometry.contours;
    else if (geometry?.shape === 'rectangle' && (style.shape?.toLowerCase() ?? 'rectangle') === 'rectangle' &&
        appearance.fill !== 'none' && (drawioColor(style.strokecolor) === 'none' || sourceNumber(style.strokeopacity, 100) === 0)) {
      const [outline] = shapesById.get('rectangle').parts;
      object.contours = readContours([{ ...outline, role: 'fill' }]);
    }
    if ((kind === 'shape' || kind === 'text') && typeof cell.tooltip === 'string') {
      const note = drawioPlainText(cell.tooltip, true);
      if (note.length > maxDiagramNote) warn('labels');
      object.note = importedCaption(note, maxDiagramNote);
    }
    if (picture) {
      object.asset = picture.id;
      if (orientation.flip) object.imageFlip = orientation.flip;
      if (orientation.rotation) object.imageRotation = orientation.rotation;
      const crop = readDrawioImageCrop(style.clippath);
      if (crop) object.imageCrop = crop;
      else if (style.clippath && style.clippath !== 'none') warn('appearance');
    }
    if (kind === 'shape' && (nested.has(key) || style.stratagroupframe === '1')) object.groupFrame = true;
    const targetPageId = nativePageId(cell.link, ids, pageId, warn);
    if (targetPageId) object.targetPageId = targetPageId;
    const item = addMembership(object, area, toLayer(area), groupIds, nested.has(key));
    objects.set(key, item);
    if (isNode(item)) nodes.set(key, item);
  }

  for (const cell of cells.values()) {
    if (!cell.edge) continue;
    checkCapacity(cell.line);
    const area = locate(cell);
    const object = buildConnector(cell, nodes, cells, locate, edgeLabels.get(cell.key), warn);
    if (cell.link) warn('externalLinks');
    objects.set(cell.key, addMembership(object, area, toLayer(area), groupIds));
  }
  for (const cell of cells.values()) {
    if (!cell.vertex || !cell.strataDimension && cell.style.shape !== 'dimension') continue;
    const area = locate(cell);
    const object = buildDimension(cell, area, nodes, objects, warn);
    if (!object) continue;
    checkCapacity(cell.line);
    objects.set(cell.key, addMembership(object, area, toLayer(area), groupIds));
  }
  let dimensionScale;
  if (root.strataDimensionScale) {
    try { dimensionScale = readDimensionScale(JSON.parse(root.strataDimensionScale)); }
    catch { warn('appearance'); }
  }
  const placed = restoreDatabaseBindings(cells, objects, warn);
  return { objects: compactDiagramGroups(placed), layers, ...(dimensionScale && { dimensionScale }),
    settings: { tool: 'select', hintDismissed: true, gridOn: model.attrs.grid !== '0' } };
}

export async function buildDrawioProject(fileName, sourcePages, signal, names = {}) {
  const ids = new Map();
  const notes = new Map();
  const assets = new Map();
  const copies = new Map();
  const pages = sourcePages.map(({ id, name }, index) => {
    const local = localId();
    if (id) ids.set(id, local);
    return { id: local, name: cleanPageName(name ?? '') || (names.page?.(index + 1) ?? 'Page ' + (index + 1)) };
  });
  function warn(code) { notes.set(code, (notes.get(code) ?? 0) + 1); }
  const context = { ids, assets, copies, signal, warn, imageBytes: 0, worksheets: [] };
  const byId = new Map(pages.map((page) => [page.id, page]));
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    const { model } = sourcePages[index];
    try {
      Object.assign(page, await buildPage(model, page.id, context));
      const backgroundPageId = pageBackground(model, ids, page.id, warn);
      if (backgroundPageId && canUsePageBackground(byId, page.id, backgroundPageId)) page.backgroundPageId = backgroundPageId;
      else if (backgroundPageId) warn('backgrounds');
    } catch (error) {
      if (error.sourceIssue) error.sourceIssue.page = page.name;
      throw error;
    }
  }
  const name = displayName(fileName.replace(/\.(?:drawio|dio|mxfile)(?:\.(?:png|svg))?$|\.(?:xml|png|svg)$/i, ''), names.drawing);
  if (context.worksheets.length) {
    const { name: workbookName, blob } = await drawioWorksheetWorkbook(name + '.xlsx', context.worksheets, signal);
    signal.throwIfAborted();
    assets.set(context.worksheetAsset, { id: context.worksheetAsset, kind: 'workbook', name: workbookName, blob });
  }
  return { project: importedProject(name, pages, assets),
    notes: Array.from(notes, ([code, count]) => ({ code, count })) };
}
