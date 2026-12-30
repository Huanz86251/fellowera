import { shapesById } from './catalog.js';
import { graphvizRecordFields, recordShape } from './graphviz-records.js';
import { importedCaption, maxDiagramObjects, maxEdgeWaypoints, maxLabelAnchors } from './model.js';
import { maxContourCommands, maxContourParts, pathCommand, readContours } from './paths.js';
import { assembleGraphDrawing, cubicPoint } from './positioned-graph.js';

const pointScale = 4 / 3;
const shapes = {
  ellipse: 'ellipse', oval: 'ellipse', circle: 'ellipse', doublecircle: 'double-circle',
  Mdiamond: 'diamond', Msquare: 'rectangle', Mcircle: 'ellipse',
  box: 'rectangle', rect: 'rectangle', rectangle: 'rectangle', square: 'rectangle', diamond: 'diamond',
  triangle: 'triangle', invtriangle: 'triangle-down', parallelogram: 'parallelogram', trapezium: 'trapezoid',
  invtrapezium: 'trapezoid-inverted', pentagon: 'pentagon', hexagon: 'hexagon', septagon: 'heptagon',
  octagon: 'octagon', star: 'star', cylinder: 'database', note: 'note', egg: 'ellipse', plaintext: 'rectangle',
  plain: 'rectangle', none: 'rectangle', record: 'rectangle', Mrecord: 'rounded', point: 'ellipse',
};
const markers = { none: 'none', normal: 'triangle', onormal: 'hollow', vee: 'open', inv: 'classic',
  diamond: 'diamond', odiamond: 'hollow-diamond', dot: 'dot', odot: 'circle', tee: 'bar', crow: 'crow' };
const compass = /:(?:n|ne|e|se|s|sw|w|nw|c|_)$/;
const stylesOf = ({ style }) => (style ?? '').toLowerCase().split(/[\s,]+/);
const invisible = (item) => stylesOf(item).includes('invis');
const asList = (field) => field?.split(',').map(Number) ?? [];

function bounds(value) {
  const [left, bottom, right, top] = asList(value);
  return [left, bottom, right, top].every(Number.isFinite) && right > left && top > bottom
    ? { left, bottom, right, top } : null;
}

function layoutColor(value, fallback) {
  if (/^#[\da-f]{6}$/i.test(value ?? '')) return value.toLowerCase();
  if (/^#[\da-f]{8}$/i.test(value ?? '')) return value.endsWith('00') ? fallback : value.slice(0, 7).toLowerCase();
  return fallback;
}

function checkResources(item, warn) {
  if (Object.keys(item).some((key) => /^(?:[a-z]*(?:url|href)|image|shapefile)$/i.test(key) && item[key]) ||
      /<IMG\b/i.test(item.label ?? '')) warn('dotResources');
}

const transparentPaint = (part) => /^#[\da-f]{6}00$/i.test(part?.color ?? '');

// Graphviz paints the path, arrowheads and labels separately. A zero-width
// stroke can still have a solid arrow fill. Keep unknown drawing commands.
function firstPaint(parts) {
  let zeroWidth = false;
  let stroke;
  let fill;
  for (const part of parts ?? []) {
    if (part.op === 'S') {
      if (part.style?.startsWith('setlinewidth(')) zeroWidth = part.style === 'setlinewidth(0)';
    } else if (part.op === 'c') stroke = part;
    else if (part.op === 'C') fill = part;
    else if (part.op === 'T') {
      if (part.text.trim() && !transparentPaint(stroke)) return stroke ?? {};
    } else if (part.op !== 'F' && part.op !== 't') {
      if (!zeroWidth && !transparentPaint(stroke)) return stroke ?? {};
      if (['B', 'P', 'E'].includes(part.op)) {
        if (!transparentPaint(fill)) return fill ?? {};
      } else if (!['b', 'L', 'p', 'e'].includes(part.op)) return {};
    }
  }
}

function transparentEdge(edge) {
  return edge._draw_?.length && ![edge._draw_, edge._hdraw_, edge._tdraw_,
    edge._ldraw_, edge._hldraw_, edge._tldraw_].some(firstPaint);
}

function appearance(item, warn, { shape = false } = {}) {
  const paint = item._draw_ ?? [];
  const captions = item._ldraw_ ?? [];
  const flags = stylesOf(item);
  const stroke = paint.find(({ op }) => op === 'c');
  const brushed = paint.find(({ op }) => op === 'C');
  const ink = captions.find(({ op }) => op === 'c');
  const borderless = shape && (transparentPaint(stroke) || paint.some((part) => part.op === 'S' && part.style === 'setlinewidth(0)'));
  const fill = transparentPaint(brushed) ? 'none' : layoutColor(brushed?.color, brushed ? '#ffffff' : 'none');
  const visible = [!borderless && stroke, fill !== 'none' && brushed, ink];
  if (visible.some((part) => part && (part.grad !== 'none' || /^#[\da-f]{8}$/i.test(part.color ?? '')))) warn('dotAppearance');
  checkResources(item, warn);
  const font = captions.find(({ op }) => op === 'F');
  const face = font?.face ?? '';
  return {
    color: layoutColor(stroke?.color, '#000000'), fill, textColor: layoutColor(ink?.color, '#000000'),
    ...(borderless && { borderless }),
    weight: (Number(item.penwidth) || (flags.includes('bold') ? 2 : 1)) * pointScale,
    fontSize: (font?.size || Number(item.fontsize) || 14) * pointScale,
    ...(flags.includes('dashed') ? { strokeStyle: 'dash' } : flags.includes('dotted') ? { strokeStyle: 'dot' } : {}),
    ...(/bold/i.test(face) && { bold: true }), ...(/italic|oblique/i.test(face) && { italic: true }),
  };
}

// Keep a rounded frame visible behind editable fields. Each shared divider
// belongs to just one field. The transparent cell still supplies all ports.
function roundedCell(box, frame, style) {
  const parts = [{ ...shapesById.get('rectangle').parts[0], role: 'fill' }];
  if (box.left > frame.left) parts.push({ role: 'detail', commands: [pathCommand('M', 0, 0), pathCommand('L', 0, 100)] });
  if (box.top < frame.top) parts.push({ role: 'detail', commands: [pathCommand('M', 0, 0), pathCommand('L', 100, 0)] });
  return { style: { ...style, fill: 'none' }, contours: readContours(parts) };
}

function polygonContours(raw, point, box) {
  const paths = (raw._draw_ ?? []).filter(({ op }) => op === 'p' || op === 'P' || op === 'L');
  if (!paths.some(({ op }) => op !== 'L') || paths.some(({ points }) => points.length < 2) || paths.length > maxContourParts ||
      paths.reduce((sum, { points }) => sum + points.length + 1, 0) > maxContourCommands) return;
  return paths.map(({ op, points }) => {
    const closed = op !== 'L';
    const commands = points.map((position, index) => {
      const [x, y] = point(position);
      return { type: index ? 'L' : 'M',
        values: [100 * (x - box.x) / Math.max(16, box.width), 100 * (y - box.y) / Math.max(16, box.height)] };
    });
    if (closed) commands.push({ type: 'Z', values: [] });
    return { role: closed ? 'outline' : 'detail', commands };
  });
}

function caption(commands, warn) {
  const label = commands.map(({ text }) => text).join('\n').trim();
  if (commands.some(({ align }) => align !== 'c')) warn('dotLabels');
  if (label.length > 160) warn('dotLabels');
  return importedCaption(label);
}

function textCommands(item) {
  return (item._ldraw_ ?? []).filter(({ op }) => op === 'T');
}

function captionRows(commands, end) {
  const rows = [];
  let ink;
  let font;
  for (const part of commands ?? []) {
    if (part.op === 'c') ink = part;
    if (part.op === 'F') font = part;
    if (part.op === 'T' && !transparentPaint(ink) && part.text.trim()) rows.push({ ...part, end, ink, font });
  }
  return rows;
}

function edgeCaption(edge, point, warn, hideShaft) {
  // Graphviz stores tail and head captions separately from the main label.
  // Keep the editable text in source-to-target order, even on reversed axes.
  const tail = captionRows(edge._tldraw_, 'from');
  const head = captionRows(edge._hldraw_, 'to');
  const middle = captionRows(edge._ldraw_, 'center');
  const primary = middle[0] ?? tail[0] ?? head[0];
  const paint = primary ? [primary.ink, primary.font].filter(Boolean) : edge._ldraw_;
  const { fontSize, ...style } = appearance({ ...edge, _ldraw_: paint }, warn);
  const base = { fontSize, style };
  // Adjacent records can lack both the route and the generated text commands.
  if (!edge._draw_?.length && !edge.pos) {
    for (const [rows, literal, stream] of [[tail, edge.taillabel, edge._tldraw_],
      [middle, edge.label, edge._ldraw_], [head, edge.headlabel, edge._hldraw_]]) {
      if (!stream?.length && typeof literal === 'string' && literal.trim()) {
        warn('dotLabels');
        rows.push({ align: 'c', text: literal.trim() });
      }
    }
  }
  // A caption on its own has no visible path to guide placement.
  const positionMiddle = hideShaft && middle.length;
  if (!tail.length && !head.length && !positionMiddle) {
    const plain = edge._ldraw_?.length && !edge._ldraw_.some(part => part.op === 'c' && transparentPaint(part));
    return { ...base, label: caption(plain ? textCommands(edge) : middle, warn) };
  }
  const rows = [...tail, ...middle, ...head];
  // The editor uses one text style per connector.
  if (rows.some(row => row.font?.size !== primary?.font?.size || row.font?.face !== primary?.font?.face ||
      row.ink?.color !== primary?.ink?.color)) warn('dotLabels');
  const combined = rows.map(row => row.text).join('\n');
  // Extra captions must not truncate a previously retained main label.
  if (combined !== importedCaption(combined)) {
    warn('dotLabels');
    return { ...base, label: caption(middle.length ? middle : rows, warn) };
  }
  if (rows.length > maxLabelAnchors || rows.some(row => row.align !== 'c' || /[\r\n]/.test(row.text) ||
      !Array.isArray(row.pt) || row.pt.length !== 2 || !row.pt.every(Number.isFinite))) {
    warn('dotLabels');
    return { ...base, label: caption(rows, warn) };
  }
  return { ...base, label: combined, labelPositions: rows.map(row => ({ end: row.end, at: point(row.pt) })) };
}

function marker(name, warn) {
  if (Object.hasOwn(markers, name)) return markers[name];
  warn('dotAppearance');
  return 'triangle';
}

function connectorRoute(edge, point, warn) {
  const drawing = (edge._draw_ ?? []).filter(({ op }) => op === 'b' || op === 'B' || op === 'L');
  if (drawing.length > 1) warn('dotRoutes');
  const first = drawing[0];
  const route = first?.points ?? [];
  const parts = (edge.pos ?? '').split(';')[0].trim().split(/\s+/);
  const endpoint = (mark, backup) => {
    const raw = parts.find((part) => part.startsWith(mark + ','));
    return raw ? point(asList(raw.slice(2))) : backup && point(backup);
  };
  const from = endpoint('s', route[0]);
  const to = endpoint('e', route.at(-1));
  const bends = route.length && first.op === 'L' ? route.slice(1, -1) : [];
  if (route.length && first.op !== 'L') {
    for (let index = 0; index + 3 < route.length; index += 3) {
      const [a, b, c, d] = route.slice(index, index + 4);
      // Use fewer editable waypoints for straight cubic segments.
      const dx = d[0] - a[0];
      const dy = d[1] - a[1];
      const span = Math.hypot(dx, dy);
      const offAxis = ([x, y]) => Math.abs((x - a[0]) * dy - (y - a[1]) * dx);
      const along = ([x, y]) => (x - a[0]) * dx + (y - a[1]) * dy;
      const flat = span > .01 && [b, c].every((control) => offAxis(control) < span * .3 &&
        along(control) >= 0 && along(control) <= span ** 2);
      if (!flat) for (const t of [.25, .5, .75]) bends.push(cubicPoint(a, b, c, d, t));
      if (index + 4 < route.length || !flat) bends.push(d);
    }
  }
  if (bends.length > maxEdgeWaypoints) {
    warn('dotRoutes');
    return { from, to, bends: Array.from({ length: maxEdgeWaypoints },
      (_, index) => point(bends[Math.round(index * (bends.length - 1) / (maxEdgeWaypoints - 1))])) };
  }
  return { from, to, bends: bends.map(point) };
}

function offset(position, node) {
  return position?.every(Number.isFinite) ? [position[0] - node.x - node.width / 2, position[1] - node.y - node.height / 2] : undefined;
}

export function planGraphvizDrawing(layout, available = maxDiagramObjects) {
  const issue = (code) => ({ issue: { code } });
  const notes = new Map();
  function warn(code) {
    if (!notes.has(code)) notes.set(code, { code, count: 0 });
    notes.get(code).count++;
  }
  const subgraphCount = layout._subgraph_cnt || 0;
  const objects = layout.objects ?? [];
  const edges = (layout.edges ?? []).filter((edge) => !invisible(edge) && !transparentEdge(edge));
  const boundNodes = new Set(edges.flatMap(({ tail, head }) => [tail, head]));
  const sourceNodes = objects.slice(subgraphCount).filter((node) => !invisible(node) || boundNodes.has(node._gvid));
  if (!sourceNodes.length) return issue('dotEmpty');
  if (sourceNodes.length + edges.length > available) return issue('dotCapacity');
  const area = bounds(layout.bb);
  if (!area) return issue('bounds');
  const point = ([x, y]) => [(x - area.left) * pointScale + 40, (area.top - y) * pointScale + 40];
  function toBox({ left, bottom, right, top }) {
    const [x, y] = point([left, top]);
    return { x, y, width: (right - left) * pointScale, height: (top - bottom) * pointScale };
  }
  const visibleIds = new Set(sourceNodes.map(({ _gvid }) => _gvid));
  const groups = objects.slice(0, subgraphCount).filter((item) => bounds(item.bb) && item.nodes?.some((id) => visibleIds.has(id)));
  if (sourceNodes.length + edges.length + groups.length > available) return issue('dotCapacity');

  const parentOf = new Map();
  for (const group of groups) for (const child of group.subgraphs ?? []) parentOf.set(child, group._gvid);
  const groupsByKey = new Map(groups.map((group) => [group._gvid, group]));
  const parentsByNode = new Map();
  const nodes = [];
  const byKey = new Map();
  function add(key, parents, record) {
    const node = { id: nodes.length + 1, key, parents, ports: new Map(), ...record };
    // The native stroke width is always positive. A fill-only contour keeps the
    // label and attachment sites editable without adding a visible outline.
    if (node.style.borderless) {
      const parts = node.contours ?? shapesById.get(node.shape).parts;
      node.contours = readContours(parts.filter(({ role }) => role !== 'detail').map((part) => ({ ...part, role: 'fill' })));
    }
    nodes.push(node);
    byKey.set(key, node);
    return node;
  }
  function addGroup(group) {
    if (byKey.has(group._gvid)) return byKey.get(group._gvid);
    const parent = groupsByKey.get(parentOf.get(group._gvid));
    const outer = parent ? addGroup(parent) : null;
    const parents = outer ? [...outer.parents, outer.id] : [];
    const style = appearance(group, warn, { shape: true });
    const node = add(group._gvid, parents, { ...toBox(bounds(group.bb)), grouped: true,
      shape: stylesOf(group).includes('rounded') ? 'rounded' : 'rectangle',
      style, frameFill: style.fill, label: caption(textCommands(group), warn) });
    for (const id of group.nodes) {
      if ((parentsByNode.get(id)?.length ?? 0) <= parents.length) parentsByNode.set(id, [...parents, node.id]);
    }
    return node;
  }
  for (const group of groups) {
    // Bounds include the full nested cluster, regardless of the member declaration order.
    let parent = parentOf.get(group._gvid);
    let level = 1;
    while (parent !== undefined && level <= 32) { level++; parent = parentOf.get(parent); }
    if (level > 32) return issue('dotDepth');
    addGroup(group);
  }
  checkResources(layout, warn);
  if (layout.bgcolor && layout.bgcolor !== 'transparent') warn('dotAppearance');
  if (textCommands(layout).length) warn('dotLabels');
  const ports = new Map();
  for (const raw of sourceNodes) {
    const key = raw._gvid;
    const parents = parentsByNode.get(key) ?? [];
    const [px, py] = asList(raw.pos);
    const width = Number(raw.width) * 72;
    const height = Number(raw.height) * 72;
    if (![px, py, width, height].every(Number.isFinite) || width < 0 || height < 0) return issue('bounds');
    const box = toBox({ left: px - width / 2, right: px + width / 2, top: py + height / 2, bottom: py - height / 2 });
    const style = appearance(raw, warn, { shape: true });
    const room = available - nodes.length - edges.length - 1;
    const fieldList = recordShape(raw) ? graphvizRecordFields(raw, bounds, room) : [];
    if (!fieldList || room < 0) return issue('dotCapacity');
    const rounded = fieldList.length && (raw.shape === 'Mrecord' || stylesOf(raw).includes('rounded'));
    const transparent = ['none', 'plain', 'plaintext'].includes(raw.shape);
    if (invisible(raw) || transparent && boundNodes.has(key) || raw.shape === 'point') warn('dotAppearance');
    if (typeof raw.label === 'string' && /^\s*</.test(raw.label) && !recordShape(raw)) warn('dotLabels');
    const shapeKnown = !raw.shape || Object.hasOwn(shapes, raw.shape);
    const useContours = !shapeKnown || ['Mdiamond', 'Msquare', 'polygon', 'doubleoctagon', 'tripleoctagon'].includes(raw.shape);
    const contours = useContours && polygonContours(raw, point, box);
    if (!contours && !shapeKnown) warn('dotShape');
    const shape = shapeKnown ? shapes[raw.shape ?? 'ellipse'] : 'rectangle';
    const node = add(key, parents, { ...box, ...(contours && { contours }),
      shape: shape === 'rectangle' && stylesOf(raw).includes('rounded') ? 'rounded' : shape,
      style, label: fieldList.length ? '' : caption(textCommands(raw), warn), grouped: Boolean(fieldList.length),
      ...(rounded && { frameFill: style.fill }), ...(transparent && { kind: 'text' }) });
    if (!fieldList.length) continue;
    const fields = new Map();
    ports.set(key, fields);
    for (const [index, field] of fieldList.entries()) {
      const cell = add(key + ':' + index, [...parents, node.id], { ...toBox(field.box), shape: 'rectangle',
        ...(rounded ? roundedCell(field.box, fieldList[0].box, style) : { style }), label: caption(field.text, warn) });
      if (field.port && !fields.has(field.port)) fields.set(field.port, cell.key);
    }
  }

  function end(key, port) {
    if (!port) return key;
    const fields = ports.get(key);
    const cell = fields?.get(port) ?? fields?.get(port.replace(compass, ''));
    if (cell !== undefined) return cell;
    if (!/^(?:n|ne|e|se|s|sw|w|nw|c|_)$/.test(port)) warn('dotPorts');
    return key;
  }
  const links = [];
  for (const edge of edges) {
    const from = end(edge.tail, edge.tailport);
    const to = end(edge.head, edge.headport);
    if (!byKey.has(from) || !byKey.has(to)) return issue('dotSyntax');
    const { dir = layout.directed ? 'forward' : 'none', arrowhead = 'normal', arrowtail = 'normal' } = edge;
    const shaft = firstPaint(edge._draw_);
    const hideShaft = Boolean(edge._draw_?.length && !shaft);
    const tail = firstPaint(edge._tdraw_);
    const head = firstPaint(edge._hdraw_);
    const startMarker = (tail || !edge._draw_?.length) && (dir === 'both' || dir === 'back') ? marker(arrowtail, warn) : 'none';
    const endMarker = (head || !edge._draw_?.length) && (dir === 'both' || dir === 'forward') ? marker(arrowhead, warn) : 'none';
    if (edge.xlabel) warn('dotLabels');
    const route = connectorRoute(edge, point, warn);
    const { style, ...text } = edgeCaption(edge, point, warn, hideShaft);
    const color = layoutColor((shaft ?? head ?? tail)?.color, style.color);
    links.push({ from, to, ...text, hideShaft,
      style: { ...style, color, startMarker, endMarker }, bends: route.bends,
      fromOffset: offset(route.from, byKey.get(from)), toOffset: offset(route.to, byKey.get(to)) });
  }

  const plan = assembleGraphDrawing({ nodes, byKey, links, notes: [...notes.values()] });
  return plan.issue ? plan : { ...plan, nodeCount: sourceNodes.length, groupCount: groups.length + ports.size };
}
