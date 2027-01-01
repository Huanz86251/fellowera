import { affinePoint } from '../pdf/affine.js';
import { maxDiagramLayers } from './layers.js';
import { localId } from './media.js';
import { boxItem, compactDiagramGroups, isNode, maxDiagramObjects, maxEdgeWaypoints, nearestPort } from './model.js';
import { canUsePageBackground, cleanPageName } from './pages.js';
import { displayName, storageBudget } from './project-file.js';
import { importedMembership, importedProject } from './project-import.js';
import { sourceIssue } from './source-xml.js';
import { booleanCell, cellValue, editableBox, numberCell, placement, routeKnots, sourceGeometry, visioPageMatrix } from './visio-geometry.js';
import { part, parts, shapeText, sheetCells, sheetSections, sheets, visioArrow, visioLayers, visioPaint, visioStyles } from './visio-sheets.js';

function indexedMaster(data) {
  const byId = new Map();
  function index(items) {
    for (const item of items) {
      if (item.attrs.id) byId.set(item.attrs.id, item);
      index(sheets(item));
    }
  }
  const roots = sheets(data.contents);
  index(roots);
  return { ...data, byId, roots };
}

function masterChildren(local, master) {
  const current = sheets(local);
  if (!master) return current.map((entry) => ({ entry }));
  const other = sheets(master);
  const available = new Map(current.filter(({ attrs }) => attrs.mastershape).map((item) => [item.attrs.mastershape, item]));
  const inherited = other.map((template) => ({ entry: available.get(template.attrs.id), template }));
  const known = new Set(inherited.map(({ entry }) => entry));
  return [...inherited, ...current.filter((entry) => !known.has(entry)).map((entry) => ({ entry }))];
}

function bindings(contents, warn) {
  const connected = new Map();
  for (const { attrs } of parts(part(contents, 'Connects'), 'Connect')) {
    const side = /^(begin)[xy]$/i.test(attrs.fromcell ?? '') || attrs.frompart === '9' ? 'from' :
      /^(end)[xy]$/i.test(attrs.fromcell ?? '') || attrs.frompart === '12' ? 'to' : null;
    if (!side || !attrs.fromsheet || !attrs.tosheet) { warn('attachments'); continue; }
    if (!connected.has(attrs.fromsheet)) connected.set(attrs.fromsheet, {});
    // Connection point indices start at ToPart 100. Whole-shape glue (PinX)
    // follows the perimeter even when the cached shape pin is inside it.
    const fixed = attrs.tocell ? /^Connections\./i.test(attrs.tocell) : Number(attrs.topart) >= 100;
    connected.get(attrs.fromsheet)[side] = { sheet: attrs.tosheet, fixed };
  }
  return connected;
}

function pageShapes(source, context, connected) {
  const records = [];
  const ids = new Set();
  const { masters, styles, warn } = context;
  function walk(items, outer, inheritedMaster, groupPath, parentScale) {
    for (const { entry, template } of items) {
      const { attrs } = entry ?? template;
      if (attrs.del === '1' || attrs.type === 'Guide') continue;
      if (groupPath.length >= 48 || records.length >= maxDiagramObjects * 4) throw sourceIssue('capacity');
      const original = entry?.attrs.id;
      if (original) {
        if (ids.has(original)) throw sourceIssue('cells', entry.line);
        ids.add(original);
      }
      const master = attrs.master ? masters.get(attrs.master) : inheritedMaster;
      const base = template ?? (attrs.mastershape ? master?.byId.get(attrs.mastershape) : attrs.master ? master?.roots[0] : null);
      if ((attrs.master || attrs.mastershape) && !base) warn('masters');
      const info = styles.resolve(base, entry);
      const own = sheetCells(entry);
      const local = placement(info, sheetCells(base), outer, parentScale, [own.has('pinx'), own.has('piny')]);
      const rows = sheetSections(base, entry, 'geometry');
      const text = shapeText(base, entry, info, styles, warn);
      const paint = visioPaint(info, text.cells, styles, warn);
      const nested = masterChildren(entry, base);
      const id = records.length + 1;
      const group = nested.length > 0 || attrs.type === 'Group';
      const edge = connected.has(original) || ['beginx', 'beginy', 'endx', 'endy'].every((key) => info.has(key));
      // Keep the straight-line fallback for missing geometry. An explicitly
      // hidden route must not reappear as an ordinary straight connector.
      const paths = edge ? rows.filter(({ cells }) => !booleanCell(cells, 'noshow') && !booleanCell(cells, 'noline')) : rows;
      if (edge && rows.length && !paths.length) paint.visibleLine = false;
      const dataSource = part(entry, 'ForeignData') ? source.path : master?.path ?? source.path;
      records.push({ id, original, entry, base, info, local, outer, groupPath, group, edge, label: text.label, paint,
        geometry: sourceGeometry(paths, local, warn), foreign: part(entry, 'ForeignData') ?? part(base, 'ForeignData'), dataSource,
        name: attrs.nameu ?? base?.attrs.nameu ?? master?.entry.attrs.nameu });
      if (nested.length) walk(nested, local.composed, master, [...groupPath, id], [local.scalewidth, local.scaleheight]);
    }
  }
  walk(sheets(source.contents).map((entry) => ({ entry })), visioPageMatrix, null, [], [1, 1]);
  return records;
}

function shapeName(hint) {
  const name = hint?.toLowerCase() ?? '';
  if (/\b(?:decision|rhombus|diamond)\b/.test(name)) return 'diamond';
  if (/\b(?:terminator|start\/end)\b/.test(name)) return 'terminator';
  if (/\b(?:database|cylinder)\b/.test(name)) return 'database';
  if (/\b(?:ellipse|circle)\b/.test(name)) return 'ellipse';
  if (/\b(?:document|paper)\b/.test(name)) return 'document';
  return 'rectangle';
}

function fullRectangle(contours) {
  const [outline] = contours ?? [];
  if (contours?.length !== 1 || outline.role !== 'outline' || outline.commands.length !== 5) return false;
  const corners = outline.commands.map(({ type, values }, index) => {
    const [x, y] = values;
    const exact = (value) => Math.abs(value) < .001 || Math.abs(value - 100) < .001;
    if (type !== (index ? 'L' : 'M') || !exact(x) || !exact(y)) return null;
    // A crossed outline visits the same four corners but uses diagonals.
    if (index && values.every((value, axis) => Math.round(value) !== Math.round(outline.commands[index - 1].values[axis]))) return null;
    return [Math.round(x), Math.round(y)].join(':');
  });
  return !corners.includes(null) && corners[4] === corners[0] && new Set(corners.slice(0, 4)).size === 4;
}

function assignMembership(object, record, layer, groups) {
  return importedMembership(object, record.group ? [...record.groupPath, record.id] : record.groupPath, layer, groups);
}

function pageLocator(page, record, context) {
  const list = sheetSections(record.base, record.entry, 'hyperlink').flatMap(({ rows }) => [...rows.values()]);
  for (const { cells } of list) {
    const address = cellValue(cells, 'address');
    const sub = cellValue(cells, 'subaddress');
    if (address) { context.warn('externalLinks'); continue; }
    if (!sub) continue;
    const name = sub.replace(/^"(.*)"$/, '$1');
    const target = context.names.get(name);
    if (target && target !== page.id) return target;
    context.warn('pageLinks');
  }
  return undefined;
}

async function materializeBox(page, record, context, attached) {
  const { warn, signal } = context;
  const { geometry, id, foreign, local, label, name, paint, group } = record;
  const { style, visibleLine } = paint;
  const targetPageId = pageLocator(page, record, context);
  let picture;
  if (foreign) {
    try {
      const rel = part(foreign, 'Rel')?.attrs.id;
      picture = rel ? await context.picture(record.dataSource, rel) : null;
    } catch (error) {
      signal.throwIfAborted();
      if (error.sourceIssue?.code === 'size') throw error;
    }
    if (!picture) warn('images');
    else if (!context.assets.has(picture.id)) {
      context.pictureBytes += picture.blob.size;
      if (context.pictureBytes > storageBudget) throw sourceIssue('size');
      context.assets.set(picture.id, picture);
    }
  }
  const paths = visibleLine ? geometry : geometry.filter(({ role }) => role !== 'detail').map((entry) => ({ ...entry, role: 'fill' }));
  const rendered = paths.some(({ role }) => role === 'outline' || role === 'detail' || style.fill !== 'none');
  if (!picture && !label && !rendered && !attached && !targetPageId && (group || !foreign)) return null;
  const { contours, ...box } = editableBox(local, paths, warn);
  const [a, b, c, d] = local.composed;
  const turned = Math.abs(b) > .0001 || Math.abs(c) > .0001 || a < 0 || d > 0;
  if (label && turned) warn('rotatedText');
  if (picture) {
    if (turned) warn('appearance');
    return { ...boxItem(id, 'image', undefined, box, style, label), asset: picture.id, ...(targetPageId && { targetPageId }) };
  }
  const anchor = attached && !rendered;
  const text = !anchor && !rendered && !foreign;
  const shape = shapeName(name);
  const item = boxItem(id, text ? 'text' : 'shape', shape, box, style, label);
  if (anchor) {
    item.fill = 'none';
    item.contours = [{ role: 'fill', commands: [
      { type: 'M', values: [0, 0] }, { type: 'L', values: [100, 0] }, { type: 'L', values: [100, 100] },
      { type: 'L', values: [0, 100] }, { type: 'Z', values: [] },
    ] }];
  } else if (contours && !text && !(shape === 'rectangle' && fullRectangle(contours))) item.contours = contours;
  if (group && !text) item.groupFrame = true;
  if (targetPageId) item.targetPageId = targetPageId;
  return item;
}

function thinRoute(points) {
  return points.filter((point, index) => !index || Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]) > .02);
}

function standardElbow(from, to, route) {
  if (route.length !== 2) return null;
  const [a, b] = route;
  const near = (u, v) => Math.abs(u - v) < .03;
  for (const axis of [0, 1]) {
    const reverse = 1 - axis;
    const span = to[axis] - from[axis];
    if (Math.abs(span) < 1e-6) continue;
    const turn = (a[axis] - from[axis]) / span;
    if (turn >= .08 && turn <= .92 && near(a[axis], b[axis]) && near(a[reverse], from[reverse]) && near(b[reverse], to[reverse])) {
      return { elbow: axis === 0 ? 'horizontal' : 'vertical', ...(Math.abs(turn - .5) >= .001 && { bendPosition: turn }) };
    }
  }
  return null;
}

function materializeEdge(record, connected, nodes, warn) {
  const { info, outer, original, geometry, paint: { style, visibleLine } } = record;
  if (!visibleLine && !record.label) return null;
  const point = (x, y) => affinePoint(outer, [numberCell(info, x, NaN), numberCell(info, y, NaN)]);
  const from = point('beginx', 'beginy'), to = point('endx', 'endy');
  if (![...from, ...to].every(Number.isFinite)) { warn('attachments'); return null; }
  const references = connected.get(original);
  function endpoint(side, position) {
    const reference = references?.[side];
    if (!reference) return { point: position };
    const target = nodes.get(reference.sheet);
    if (!target) { warn('attachments'); return { point: position }; }
    const rim = nearestPort([target], position, Infinity, undefined, { outlineRatios: true });
    if (reference.fixed && rim) {
      const u = (position[0] - target.x) / target.width;
      const v = (position[1] - target.y) / target.height;
      if (u > 0 && u < 1 && v > 0 && v < 1) return { point: position, port: { ...rim.port, fixed: [u, v] } };
    }
    return rim ?? { point: position };
  }
  const left = endpoint('from', from), right = endpoint('to', to);
  const route = thinRoute(routeKnots(geometry, from, to, maxEdgeWaypoints, warn));
  const elbow = standardElbow(left.point, right.point, route) ?? { elbow: null, ...(route.length && { waypoints: route }) };
  const startMarker = visibleLine ? visioArrow(info, 'beginarrow', warn) : 'none';
  const endMarker = visibleLine ? visioArrow(info, 'endarrow', warn) : 'none';
  const { fill, ...edgeStyle } = style;
  return { id: record.id, kind: 'edge', from: left, to: right, ...elbow, ...edgeStyle,
    startMarker, endMarker, arrow: endMarker !== 'none', ...(!visibleLine && { hideShaft: true }), label: record.label };
}

async function convertPage(page, source, context) {
  const { signal, warn } = context;
  const mapped = visioLayers(part(source.entry, 'PageSheet') ?? part(source.contents, 'PageSheet'), warn);
  if (mapped.layers.length > maxDiagramLayers) throw sourceIssue('capacity');
  const connected = bindings(source.contents, warn);
  const records = pageShapes(source, context, connected);
  const attachments = new Set([...connected.values()].flatMap((item) => [item.from?.sheet, item.to?.sheet]).filter(Boolean));
  const objects = new Map();
  const nodes = new Map();
  const groups = new Map();
  const add = (object, record) => {
    if (!object) return;
    if (objects.size >= maxDiagramObjects) throw sourceIssue('capacity');
    const item = assignMembership(object, record, mapped.layer(record.info), groups);
    objects.set(record.id, item);
    if (record.original && isNode(item)) nodes.set(record.original, item);
  };
  for (const record of records) {
    signal.throwIfAborted();
    if (!record.edge) add(await materializeBox(page, record, context, attachments.has(record.original)), record);
  }
  for (const record of records) if (record.edge) add(materializeEdge(record, connected, nodes, warn), record);
  const ordered = records.flatMap(({ id }) => objects.has(id) ? [objects.get(id)] : []);
  const layers = mapped.layers.length > 1 && ordered.every(({ layerId }) => layerId > 0) ? mapped.layers.slice(1) : mapped.layers;
  return { layers, objects: compactDiagramGroups(ordered), settings: { tool: 'select', hintDismissed: true } };
}

export async function assembleVisioDrawing(filename, data, signal, labels = {}) {
  const notes = new Map();
  const assets = new Map();
  const masters = new Map([...data.masters].map(([id, master]) => [id, indexedMaster(master)]));
  const names = new Map();
  const ids = new Map();
  const pages = data.pages.map(({ id, entry }, i) => {
    const own = localId();
    ids.set(id, own);
    for (const name of [entry.attrs.name, entry.attrs.nameu]) if (name && !names.has(name)) names.set(name, own);
    return { id: own, name: cleanPageName(entry.attrs.name ?? entry.attrs.nameu ?? '') || (labels.page?.(i + 1) ?? 'Page ' + (i + 1)) };
  });
  const pagesById = new Map(pages.map((page) => [page.id, page]));
  const warn = (code) => notes.set(code, (notes.get(code) ?? 0) + 1);
  const context = { signal, assets, names, picture: data.picture, pictureBytes: 0, masters, styles: visioStyles(data.document, data.theme), warn };
  for (const [index, page] of pages.entries()) {
    const source = data.pages[index];
    const sourceBackground = source.entry.attrs.backpage;
    const background = ids.get(sourceBackground);
    try {
      Object.assign(page, await convertPage(page, source, context));
      if (background && canUsePageBackground(pagesById, page.id, background)) page.backgroundPageId = background;
      else if (sourceBackground !== undefined && sourceBackground !== '4294967295' && sourceBackground !== '-1') warn('backgrounds');
    } catch (error) {
      if (error.sourceIssue) error.sourceIssue.page = page.name;
      throw error;
    }
  }
  const name = displayName(filename.replace(/\.vsdx$/i, ''), labels.drawing);
  const project = importedProject(name, pages, assets);
  const foreground = data.pages.findIndex(({ entry }) => entry.attrs.background !== '1');
  if (foreground >= 0) project.activePageId = pages[foreground].id;
  return { project, notes: [...notes].map(([code, count]) => ({ code, count })) };
}
