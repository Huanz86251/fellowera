import { d2LifelinePieces, d2SequenceBoxPieces, d2SequenceLayout, d2SequencePort } from './d2-sequence.js';
import { entityRowBoxes } from './entity-rows.js';
import { maxDiagramObjects, maxEdgeWaypoints } from './model.js';
import { assembleGraphDrawing, cubicPoint } from './positioned-graph.js';

const shapeIds = {
  rectangle: 'rectangle', square: 'rectangle', circle: 'ellipse', oval: 'ellipse', diamond: 'diamond',
  hexagon: 'hexagon', cylinder: 'database', cloud: 'cloud', parallelogram: 'parallelogram',
  package: 'folder', person: 'person', document: 'document', page: 'document',
  step: 'chevron', stored_data: 'storage', text: 'rectangle', sql_table: 'rectangle', sequence_diagram: 'rectangle',
};
const markers = {
  none: 'none', arrow: 'open', triangle: 'triangle', 'unfilled-triangle': 'hollow', line: 'bar', diamond: 'hollow-diamond',
  'filled-diamond': 'diamond', circle: 'circle', 'filled-circle': 'dot',
  'cf-one': 'bar', 'cf-many': 'crow',
};
const keyLabels = { primary_key: 'PK', foreign_key: 'FK', unique: 'UNQ' };

function d2Color(value, palette, fallback) {
  const raw = palette[value?.toLowerCase()] ?? value;
  if (raw === 'transparent' || raw === 'none') return fallback;
  if (/^#[0-9a-f]{3}$/i.test(raw ?? '')) return '#' + [...raw.slice(1).toLowerCase()].map((part) => part.repeat(2)).join('');
  return /^#[0-9a-f]{6}$/i.test(raw ?? '') ? raw.toLowerCase() : fallback;
}

function tableTitleColor(fill) {
  const [red, green, blue] = [1, 3, 5].map((start) => Number.parseInt(fill.slice(start, start + 2), 16));
  return .299 * red + .587 * green + .114 * blue > 145 ? '#172235' : '#ffffff';
}

function caption(value, warn) {
  const text = (value ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.length <= 160) return text;
  warn('d2Label');
  return text.slice(0, 159).replace(/[\ud800-\udbff]$/, '') + '…';
}

function paint(raw, palette, warn) {
  if (raw.icon || raw.link || raw.tooltip) warn('d2Resources');
  if (raw.opacity !== 1 && raw.opacity !== undefined || raw.shadow || raw.animated || raw['3d'] || raw.multiple ||
      raw['double-border'] || raw.fillPattern) warn('d2Style');
  if (raw.language) warn('d2Label');
  return {
    color: d2Color(raw.stroke, palette, '#273852'),
    fill: d2Color(raw.fill, palette, raw.fill === undefined ? '#edf0fd' : 'none'),
    textColor: d2Color(raw.color, palette, '#172235'),
    weight: raw.strokeWidth || 1,
    fontSize: raw.fontSize || 16,
    bold: Boolean(raw.bold), italic: Boolean(raw.italic), underline: Boolean(raw.underline),
    ...(raw.strokeDash > 0 && { strokeStyle: raw.strokeDash < 3 ? 'dot' : 'dash' }),
  };
}

function tableRowLabel({ name, type, constraint }, warn) {
  const keys = (constraint ?? []).map((value) => Object.hasOwn(keyLabels, value) ? keyLabels[value] : value);
  return caption([name?.label, type?.label, keys.length ? '[' + keys.join(', ') + ']' : ''].filter(Boolean).join('  ·  '), warn);
}

function marker(name, warn) {
  if (name === undefined) return 'none';
  if (Object.hasOwn(markers, name)) return markers[name];
  warn('d2Style');
  return name.startsWith('cf-') ? name.includes('many') ? 'crow' : 'bar' : 'triangle';
}

function point(value) {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y) ? [value.x, value.y] : undefined;
}

function routeBends(points, curve, warn) {
  const bends = [];
  if (curve && points.length >= 4 && (points.length - 1) % 3 === 0) {
    for (let index = 0; index + 3 < points.length; index += 3) {
      const [a, b, c, d] = points.slice(index, index + 4);
      for (const t of [.25, .5, .75, 1]) {
        if (t === 1 && index + 3 === points.length - 1) break;
        bends.push(cubicPoint(a, b, c, d, t));
      }
    }
  } else bends.push(...points.slice(1, -1));
  if (bends.length <= maxEdgeWaypoints) return bends;
  warn('d2Routes');
  return Array.from({ length: maxEdgeWaypoints }, (_, index) =>
    bends[Math.round(index * (bends.length - 1) / (maxEdgeWaypoints - 1))]);
}

function connectionOffset(position, node) {
  return position ? [position[0] - node.x - node.width / 2, position[1] - node.y - node.height / 2] : undefined;
}

export function planD2Drawing(diagram, graph, available = maxDiagramObjects) {
  const issue = (code) => ({ issue: { code } });
  const figures = diagram?.shapes ?? [];
  const connections = diagram?.connections ?? [];
  if (!figures.length) return issue('d2Empty');
  const fieldCount = figures.reduce((count, { columns }) => count + (columns?.length ?? 0), 0);
  if (figures.length + fieldCount + connections.length > available) return issue('d2Capacity');
  const keys = new Set(figures.map(({ id }) => id));
  if (keys.size !== figures.length || figures.some(({ level }) => level > 32)) return issue('d2Bounds');

  const notes = new Map();
  const warn = (code) => {
    if (!notes.has(code)) notes.set(code, { code, count: 0 });
    notes.get(code).count++;
  };
  const ancestry = new Map(figures.map(({ id }) => [id, [...keys].filter((candidate) => id.startsWith(candidate + '.'))
    .sort((a, b) => a.length - b.length)]));
  const containers = new Set([...ancestry.values()].flat());
  const sequence = d2SequenceLayout(figures, connections, ancestry);
  // Keep each table movable within its visually nested schema frame.
  const schemaFrames = new Set(figures.filter(({ type }) => type === 'sql_table').flatMap(({ id }) => ancestry.get(id)));
  const colors = graph?.theme?.colors;
  const palette = { ...colors?.neutrals, ...colors };
  const nodes = [];
  const byKey = new Map();
  const fields = new Map();
  const sequenceParts = new Map();
  const lifeParts = new Map();

  function add(key, parents, model) {
    const item = { id: nodes.length + 1, key, parents, ports: new Map(), ...model };
    nodes.push(item);
    byKey.set(key, item);
    return item;
  }
  for (const figure of [...figures].sort((a, b) => a.level - b.level)) {
    const { id, pos, width, height, type, columns } = figure;
    const corner = point(pos);
    if (!corner || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return issue('d2Bounds');
    const [x, y] = corner;
    const spine = sequence.lifelines.get(id);
    const span = sequence.spans.get(id);
    const axis = span && Math.abs(x + width / 2 - span.x) <= 1 ? span.x - width / 2 : x;
    const box = { x: axis, y, width, height };
    const scope = ancestry.get(id);
    const fragment = figure.blend && figure.labelPosition === 'INSIDE_TOP_LEFT' &&
      byKey.get(scope.at(-1))?.sequenceFrame && !spine;
    const frame = type === 'sequence_diagram' || Boolean(fragment);
    const parents = scope.filter((ancestor) => !schemaFrames.has(ancestor)).map((ancestor) => byKey.get(ancestor).id);
    const group = Boolean(columns?.length || spine) || containers.has(id) && !schemaFrames.has(id);
    const style = paint(figure, palette, warn);
    if (!Object.hasOwn(shapeIds, type)) warn('d2Shape');
    let shape = Object.hasOwn(shapeIds, type) ? shapeIds[type] : 'rectangle';
    if (shape === 'rectangle' && figure.borderRadius > 0) shape = 'rounded';
    const table = type === 'sql_table';
    const frameFill = table ? d2Color(figure.fill, palette, '#273852') : style.fill;
    const headerStyle = table ? { ...style, fill: frameFill, textColor: tableTitleColor(frameFill), bold: true } : style;
    const label = caption(figure.label, warn);
    const nodeId = nodes.length + 1;
    const split = (span || frame) && width > 0 && height > 0;
    const tiles = split ? d2SequenceBoxPieces(box, figure.strokeWidth !== 0 || fragment, available - nodes.length) : [box];
    if (!tiles) return issue('d2Capacity');
    const members = tiles.map((tile, index) => add(index ? Symbol() : id, index ? [...parents, nodeId] : parents, {
      ...tile, style: headerStyle, shape, label: index ? '' : label,
      grouped: !index && (group || tiles.length > 1), groupHeader: Boolean(spine || span),
      frame: table || schemaFrames.has(id) || frame, frameFill,
      ...(type === 'sequence_diagram' && { sequenceFrame: true }),
      ...(type === 'text' && { kind: 'text' }),
    }));
    const node = members[0];
    if (split) sequenceParts.set(id, members);
    if (spine) {
      const pieces = d2LifelinePieces(spine, available - nodes.length);
      if (!pieces) return issue('d2Capacity');
      const lineStyle = { ...paint(spine.connection, palette, warn), fill: 'none' };
      lifeParts.set(id, pieces.map((piece) => add(Symbol(), [...parents, node.id],
        { ...piece, shape: 'rectangle', style: lineStyle, label: '' })));
    }
    if (!columns?.length) continue;
    const rowHeight = height / (columns.length + 1);
    const rows = [];
    const rowStyle = { ...style, fill: d2Color('N7', palette, '#ffffff'), color: d2Color('N4', palette, '#cfd2dd'),
      textColor: d2Color('N1', palette, '#172235'), weight: 1, fontSize: Math.max(12, style.fontSize * .8), bold: false };
    const labels = columns.map((field) => ({ label: tableRowLabel(field, warn) }));
    for (const row of entityRowBoxes(box, rowHeight, rowHeight, labels)) {
      const key = Symbol();
      add(key, [...parents, node.id], { ...row, shape: 'rectangle', style: rowStyle });
      rows.push(key);
    }
    fields.set(id, rows);
  }

  function keyFor(id, index) {
    if (index === undefined || index === null) return id;
    const key = fields.get(id)?.[index];
    if (key === undefined) warn('d2Ports');
    return key ?? id;
  }
  function sequenceKeyFor(id, point) {
    return d2SequencePort(lifeParts.get(id), point) ?? d2SequencePort(sequenceParts.get(id), point) ?? id;
  }
  const links = [];
  for (const [index, connection] of connections.entries()) {
    if (sequence.generated.has(connection)) continue;
    const route = (connection.route ?? []).map(point).filter(Boolean);
    const { srcTableColumnIndex, dstTableColumnIndex, isCurve } = graph?.edges?.[index] ?? {};
    const from = sequenceKeyFor(keyFor(connection.src, srcTableColumnIndex), route[0]);
    const to = sequenceKeyFor(keyFor(connection.dst, dstTableColumnIndex), route.at(-1));
    if (!byKey.has(from) || !byKey.has(to)) {
      warn('d2Ports');
      continue;
    }
    const { fontSize, ...style } = paint(connection, palette, warn);
    links.push({ from, to, label: caption(connection.label, warn), fontSize,
      style: { ...style, startMarker: marker(connection.srcArrow, warn), endMarker: marker(connection.dstArrow, warn) },
      bends: routeBends(route, isCurve, warn),
      fromOffset: connectionOffset(route[0], byKey.get(from)), toOffset: connectionOffset(route.at(-1), byKey.get(to)) });
  }
  if (nodes.length + links.length > available) return issue('d2Capacity');
  const result = assembleGraphDrawing({ nodes, links, byKey, notes: [...notes.values()] });
  return result.issue ? result : { ...result, nodeCount: figures.length, fieldCount,
    tableCount: figures.filter(({ type }) => type === 'sql_table').length };
}
