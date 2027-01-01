import { readSourceXml } from './source-xml.js';
import { shapesById } from './catalog.js';
import { plainLabelText } from './label-text.js';
import { graphmlMarker, graphmlNamespace, graphmlPattern, graphmlShapes, maxGraphmlBytes,
  yEdMarkers, yEdNamespace, yEdPatterns, yEdShapes } from './graphml-format.js';
import { diagramLabelLength, diagramObjectCapacity, importedCaption, maxDiagramLabel, maxDiagramObjects,
  maxEdgeWaypoints, maxLabelAnchors, validLabelOffset } from './model.js';
import { validMarker, validStrokeStyle } from './styles.js';

const graphTag = (entry, name) => entry?.name === name && (!entry.namespace || entry.namespace === graphmlNamespace);
const yTag = (entry) => /^https?:\/\/www\.yworks\.com\/xml\//i.test(entry.namespace);
const children = (owner, name) => (owner?.children ?? []).filter((entry) => graphTag(entry, name));
const keyName = (value) => value?.toLowerCase().replace(/[^a-z0-9]/g, '');
const readNumber = (value) => value !== undefined && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;
const attr = (owner, key) => owner?.attrs[key.toLowerCase()];
const drawingKeys = new Set(['x', 'y', 'width', 'height', 'shape', 'label', 'name', 'color', 'fill', 'weight',
  'stratashape', 'stratastroke', 'stratakind', 'stratastartmarker', 'strataendmarker', 'strataendlabels', 'stratamarkeronly',
  'stratafixedsource', 'stratafixedtarget']);

function fail(code, line, capacity) {
  throw Object.assign(new Error(code), { graphmlIssue: { code, line, ...(capacity && { capacity }) } });
}

function xmlTree(source) {
  try { return readSourceXml(source, { limit: maxGraphmlBytes }); }
  catch (error) {
    if (!error.sourceIssue) throw error;
    fail(error.sourceIssue.code, error.sourceIssue.line);
  }
}

function descendants(parts) {
  return parts.flatMap((part) => [part, ...descendants(part.children)]);
}

function property(owner, name) {
  return owner?.children.find((child) => child.name.split('.').at(-1).toLowerCase() === name.toLowerCase())?.children[0];
}

function currentRealizer(member) {
  if (member.name !== 'ProxyAutoBoundsNode') return member;
  const variants = member.children.find((child) => child.name === 'Realizers');
  return variants?.children[readNumber(attr(variants, 'active')) ?? 0] ?? member;
}

const names = new Map([['black', '#000000'], ['white', '#ffffff'], ['gray', '#808080'], ['red', '#ff0000'],
  ['blue', '#0000ff'], ['green', '#008000'], ['yellow', '#ffff00'], ['orange', '#ffa500'], ['purple', '#800080']]);
const reference = (value) => value?.match(/^\{[\w.-]+:GraphMLReference\s+([^{}\s]+)\}$/)?.[1];

function color(value, member, resources) {
  const resource = resources.get(reference(value));
  const raw = (resource ? attr(resource, 'value') ?? attr(resource, 'color') :
    value ?? attr(member, 'value') ?? attr(member, 'color'))?.trim().toLowerCase();
  if (raw === 'none' || raw === 'transparent' || /^#00[0-9a-f]{6}$/.test(raw ?? '')) return 'none';
  if (/^#[0-9a-f]{6}$/.test(raw ?? '')) return raw;
  if (/^#[0-9a-f]{8}$/.test(raw ?? '')) return '#' + raw.slice(3);
  if (/^#[0-9a-f]{3}$/.test(raw ?? '')) return '#' + [...raw.slice(1)].map((character) => character.repeat(2)).join('');
  return names.get(raw);
}

function labelText(labels, fallback, line, notice) {
  let simplified = labels.length > 1;
  const values = labels.length ? labels.map((part) => attr(part, 'Text') ?? part.body) : [fallback ?? ''];
  const text = values.map((value) => {
    const raw = value.replace(/\r\n?/g, '\n').trim();
    if (!/^<html[\s>]/i.test(raw)) return raw;
    simplified = true;
    return plainLabelText(raw, true);
  }).filter(Boolean).join('\n');
  if (simplified || text.length > 160) notice('labels', line);
  return importedCaption(text);
}

// The literal label doubles as a check against reordered, deleted or edited yEd rows.
// Free yEd boxes are relative to the start of the edge. Undo labelBox's baseline inset.
function edgeLabelOffsets(labels, { label, strataendlabels: ends }) {
  if (!ends || !labels.length || labels.length > maxLabelAnchors || ends.length > 'center,'.length * labels.length ||
      !label || label.length > 2 * maxDiagramLabel || diagramLabelLength(label) > maxDiagramLabel) return;
  const pins = ends.split(',');
  const rows = label.split('\n');
  if (pins.length !== labels.length || rows.length !== labels.length) return;
  const offsets = [];
  for (const [index, part] of labels.entries()) {
    const end = pins[index];
    if (!['from', 'to', 'center'].includes(end) || part.name !== 'EdgeLabel' || part.namespace !== yEdNamespace ||
        attr(part, 'modelName') !== 'free' || attr(part, 'Text') !== undefined || !rows[index].trim() || rows[index] !== part.body) return;
    const [x, y, width, height, size] = ['x', 'y', 'width', 'height', 'fontSize'].map((name) => readNumber(attr(part, name)));
    if (!(size >= 10 && size <= 72 && width > 0 && width <= 2 * maxDiagramLabel * size + 4 && height > 0 && height <= 2 * size + 4)) return;
    const vector = [x + width / 2, y + size * .92 + 2];
    if (!validLabelOffset(vector)) return;
    offsets.push({ end, vector });
  }
  return offsets;
}

// Preserve full native captions only when the graphics confirm the literal
// field. Ordinary, unpaired imports keep the shared 160-unit caption limit.
function literalLabel(labels, fields) {
  const text = fields.label;
  if (text === undefined || 'strataendlabels' in fields || text.length > 2 * maxDiagramLabel ||
      diagramLabelLength(text) > maxDiagramLabel) return;
  if (!labels.length && text.length <= 160 || labels.length === 1 && (attr(labels[0], 'Text') ?? labels[0].body) === text) return text;
}

function labelFrom(visual, kind, value, line, notice, resources, fields) {
  const labels = visual.filter((item) => item.name === 'Label' || item.name === (kind === 'node' ? 'NodeLabel' : 'EdgeLabel'));
  const label = labels[0];
  const labelOffsets = kind === 'edge' && edgeLabelOffsets(labels, fields);
  const style = property(label, 'Style');
  const font = resources.get(reference(attr(style, 'font'))) ?? property(style, 'font');
  const size = readNumber(attr(label, 'fontSize') ?? attr(font, 'fontSize') ?? attr(style, 'fontSize'));
  const emphasis = (attr(label, 'fontStyle') ?? attr(font, 'fontStyle') ?? '').toLowerCase();
  const bold = attr(font, 'fontWeight')?.toLowerCase() === 'bold' || emphasis.includes('bold');
  const italic = emphasis.includes('italic');
  const underline = attr(label, 'underlined') === 'true' || attr(style, 'underlined') === 'true';
  const ink = color(attr(label, 'textColor') ?? attr(style, 'textFill') ?? attr(style, 'textColor'), property(style, 'textFill'), resources);
  const fill = color(attr(label, 'backgroundColor') ?? attr(style, 'backgroundFill'), property(style, 'backgroundFill'), resources);
  return {
    label: labelOffsets ? fields.label : literalLabel(labels, fields) ?? labelText(labels, value, line, notice),
    ...(labelOffsets && { labelOffsets }),
    ...((size || bold || italic || underline || ink && ink !== 'none') && {
      style: { ...(size && { fontSize: size }), ...(bold && { bold }), ...(italic && { italic }), ...(underline && { underline }),
        ...(ink && ink !== 'none' && { textColor: ink }) },
    }),
    ...(fill && fill !== 'none' && { fill }),
  };
}

function diagramData(owner, definitions) {
  const ownData = children(owner, 'data');
  const values = new Map();
  const fields = {};
  for (const [id, definition] of definitions) {
    if (!definition.name || !['all', owner.name].includes(definition.scope)) continue;
    const matches = (entry) => attr(entry, 'key') === id;
    const data = ownData.find(matches);
    if (data) values.set(definition.name, data.body.trim());
    else if (definition.defaultValue !== undefined && !values.has(definition.name)) values.set(definition.name, definition.defaultValue);
    // Only unambiguous, explicit fields can confirm literal captions and attachment points.
    if (data && ['label', 'strataendlabels', 'stratafixedsource', 'stratafixedtarget'].includes(definition.name)) {
      const unique = !(definition.name in fields) && data === ownData.findLast(matches);
      fields[definition.name] = unique && !data.children.length ? data.body : undefined;
    }
  }
  const parts = ownData.flatMap((entry) => entry.children.filter(yTag).map(currentRealizer));
  return { values, parts, visual: descendants(parts).filter(yTag), fields };
}

function styleStroke(visual, owner, values, resources) {
  const border = visual.find((item) => item.name === 'BorderStyle' || item.name === 'LineStyle');
  const stroke = property(owner, 'stroke');
  const ink = color(attr(border, 'color') ?? attr(stroke, 'fill') ?? values.get('color'), property(stroke, 'fill'), resources);
  const weight = readNumber(attr(border, 'width') ?? attr(stroke, 'thickness') ?? values.get('weight'));
  const dashes = attr(property(stroke, 'dashStyle'), 'dashes')?.split(/[,\s]+/).map(Number);
  const declared = values.get('stratastroke');
  const external = graphmlPattern(attr(border, 'type')) ??
    (dashes?.length >= 4 ? 'dash-dot' : dashes?.length >= 2 ? dashes[0] <= 1.25 ? 'dot' : 'dash' : undefined);
  const pattern = validStrokeStyle(declared) && (!external || yEdPatterns[declared] === yEdPatterns[external]) ? declared : external;
  return { ...(ink && ink !== 'none' && { color: ink }), ...(weight !== undefined && { weight }),
    ...(pattern && { strokeStyle: pattern }) };
}

const genericShapes = new Map([
  ['process', 'rectangle'], ['decision', 'diamond'], ['terminator', 'terminator'], ['start', 'terminator'],
  ['document', 'document'], ['data', 'parallelogram'], ['directdata', 'direct-data'], ['database', 'database'],
  ['predefinedprocess', 'predefined'], ['manualoperation', 'manual-operation'], ['manualinput', 'manual-input'],
  ['preparation', 'preparation'], ['delay', 'delay'], ['display', 'display'], ['offpagereference', 'off-page'],
]);

function nodeData(entry, definitions, resources, notice, grouped) {
  const { values, parts, visual, fields } = diagramData(entry, definitions);
  const style = parts.find((item) => item.name.endsWith('NodeStyle'));
  const shapeElement = visual.find((item) => item.name === 'Shape');
  const generic = keyName(attr(parts.find((item) => item.name === 'GenericNode'), 'configuration')?.split('.').at(-1));
  const given = values.get('shape');
  const exact = values.get('stratashape');
  const symbol = attr(shapeElement, 'type') ?? attr(style, 'shape') ?? given;
  const external = graphmlShapes.get(keyName(symbol)) ?? genericShapes.get(generic);
  const fallback = graphmlShapes.get(keyName(yEdShapes.get(exact) ?? 'rectangle'));
  const local = shapesById.has(exact) && (!external || external === fallback) ? exact : undefined;
  const shape = grouped ? 'rectangle' : local ?? external ?? (shapesById.has(given) ? given : 'rectangle');
  if (!grouped && (symbol && shape === 'rectangle' && keyName(symbol) !== 'rectangle' ||
      generic && !genericShapes.has(generic) || parts.some((item) => /SVGNode|ImageNode|TableNode|BPMN/i.test(item.name)))) notice('shapes', entry.line);
  const geometry = visual.find((item) => item.name === 'Geometry' || item.name === 'RectD');
  const dimensions = Object.fromEntries(['x', 'y', 'width', 'height'].map((field) => [field, readNumber(attr(geometry, field) ?? values.get(field))]));
  const caption = labelFrom(visual, 'node', values.get('label') ?? values.get('name') ??
    (parts.length ? '' : attr(entry, 'id')), entry.line, notice, resources, fields);
  const fill = visual.find((item) => item.name === 'Fill');
  const paint = attr(fill, 'transparent') === 'true' ? 'none' :
    color(attr(fill, 'color') ?? attr(style, 'fill') ?? values.get('fill'), property(style, 'fill'), resources);
  if (grouped && paint && paint !== 'none') notice('groupFill', entry.line);
  return { ...dimensions, shape, label: caption.label, kind: values.get('stratakind') === 'text' ? 'text' : 'shape',
    style: { ...styleStroke(visual, style, values, resources), ...caption.style,
      ...((grouped || paint) && { fill: grouped ? 'none' : paint }) } };
}

function point(value, node) {
  if (value) {
    const xy = value.trim().split(/[,\s]+/).map(Number);
    if (xy.length === 2 && xy.every(Number.isFinite)) return xy;
  }
  const x = readNumber(attr(node, 'x'));
  const y = readNumber(attr(node, 'y'));
  return x !== undefined && y !== undefined ? [x, y] : undefined;
}

function portLocation(port, definitions) {
  const { visual } = diagramData(port, definitions);
  const parameter = visual.find((item) => /PortLocationModelParameter/.test(item.name));
  const ratio = point(attr(parameter, 'Ratio'), property(parameter, 'Ratio'));
  const offset = point(attr(parameter, 'Offset'), property(parameter, 'Offset'));
  return ratio || offset ? { ratio: ratio ?? [.5, .5], offset: offset ?? [0, 0],
    free: parameter.name === 'FreeNodePortLocationModelParameter' } : undefined;
}

// Zero yEd path offsets normally mean automatic routing. Only fix a port for
// a named free site or when the saved ratios still agree with the rounded path.
function fixedSite(node, name, ratio, offset = [0, 0]) {
  const size = [node.width, node.height];
  if (!size.every(value => value > 0)) return;
  if (name !== undefined) {
    const port = node.ports.get(name);
    if (!port?.free) return;
    ratio = port.ratio.map((value, i) => value + port.offset[i] / size[i]);
  } else if (!ratio || !ratio.every((value, i) => Math.abs((value - .5) * size[i] - offset[i]) <= .001)) return;
  if (ratio.every(value => value >= 0 && value <= 1)) return ratio;
}

function edgeData(entry, definitions, resources, notice, directed) {
  const { values, parts, visual, fields } = diagramData(entry, definitions);
  const style = parts.find((item) => item.name.endsWith('EdgeStyle'));
  const path = visual.find((item) => item.name === 'Path');
  const arrows = visual.find((item) => item.name === 'Arrows');
  if (visual.some(({ name }) => /^(?:Arc|Bezier|Spline|Curved|QuadCurve)(?:Edge|EdgeStyle)$/i.test(name))) notice('routes', entry.line);
  const on = attr(entry, 'directed');
  const arrow = on === undefined ? directed : on === 'true' || on === '1';
  function marker(end, key, fallback) {
    const preferred = values.get(key);
    const modern = property(style, end + 'Arrow');
    const type = attr(arrows, end) ?? attr(modern, 'type') ?? (modern ? 'standard' : undefined);
    const matched = graphmlMarker(type);
    if (validMarker(preferred) && (!matched || graphmlMarker(yEdMarkers[preferred]) === matched)) return preferred;
    if (type && !matched) notice('markers', entry.line);
    return matched ?? fallback;
  }
  const bends = visual.flatMap((part) => {
    if (part.name === 'Point' && path?.children.includes(part)) return [point(undefined, part)];
    if (part.name === 'Bend') return [point(attr(part, 'Location'), property(part, 'Location'))];
    return [];
  }).filter(Boolean);
  if (bends.length > maxEdgeWaypoints) fail('bends', entry.line);
  function pathOffset(x, y) {
    const dx = readNumber(attr(path, x)) ?? 0;
    const dy = readNumber(attr(path, y)) ?? 0;
    return dx || dy ? [dx, dy] : undefined;
  }
  function fixedRatio(value, x, y) {
    if (!value || value.length > 64 || path?.namespace !== yEdNamespace ||
        readNumber(attr(path, x)) === undefined || readNumber(attr(path, y)) === undefined) return;
    const ratio = value.split(',').map(readNumber);
    if (ratio.length === 2 && ratio.every(Number.isFinite)) return ratio;
  }
  const caption = labelFrom(visual, 'edge', values.get('label') ?? values.get('name'), entry.line, notice, resources, fields);
  const stroke = styleStroke(visual, style, values, resources);
  const startMarker = marker('source', 'stratastartmarker', 'none');
  const endMarker = marker('target', 'strataendmarker', arrow ? 'triangle' : 'none');
  const noMarker = startMarker === 'none' && endMarker === 'none';
  const border = visual.find(item => item.name === 'LineStyle');
  const hideShaft = noMarker ? attr(border, 'color') === '#00000000' :
    Boolean(stroke.color && values.get('stratamarkeronly') === stroke.color);
  return {
    ...(hideShaft && { hideShaft }),
    ...(caption.labelOffsets && { labelOffsets: caption.labelOffsets }),
    label: caption.label, labelBackground: caption.fill, fontSize: caption.style?.fontSize,
    style: { ...stroke, ...caption.style, startMarker, endMarker },
    bends,
    fromOffset: pathOffset('sx', 'sy'), toOffset: pathOffset('tx', 'ty'),
    fromFixed: fixedRatio(fields.stratafixedsource, 'sx', 'sy'), toFixed: fixedRatio(fields.stratafixedtarget, 'tx', 'ty'),
  };
}

export function parseGraphmlSource(source, available = maxDiagramObjects) {
  try {
    const root = xmlTree(source);
    if (!graphTag(root, 'graphml')) fail('type', root?.line);
    const top = children(root, 'graph');
    if (top.length !== 1) fail('graphs', root.line);
    // NetworkX named keys can reuse "label" for nodes and edges. Keep both
    // definitions until diagramData selects the scope of the current element.
    const definitions = children(root, 'key').map((entry) => [
      attr(entry, 'id'), { name: keyName(attr(entry, 'attr.name')), scope: attr(entry, 'for') ?? 'all',
        defaultValue: children(entry, 'default')[0]?.body.trim() },
    ]).filter(([, key]) => drawingKeys.has(key.name));
    const resources = new Map(descendants(children(root, 'data').flatMap((entry) => entry.children))
      .filter((entry) => yTag(entry) && ['Color', 'SolidColorFill', 'Font'].includes(entry.name) && attr(entry, 'Key'))
      .map((entry) => [attr(entry, 'Key'), entry]));
    const nodes = [];
    const byKey = new Map();
    const links = [];
    const notes = new Map();
    function checkCapacity(line) {
      const count = nodes.length + links.length + 1;
      if (count > available) fail('capacity', line, diagramObjectCapacity(available, count));
    }
    function notice(code, line) {
      const prev = notes.get(code);
      notes.set(code, prev ? { ...prev, count: prev.count + 1 } : { code, line, count: 1 });
    }
    function scan(graph, parents) {
      const directed = attr(graph, 'edgedefault') === 'directed';
      for (const entry of graph.children) {
        if (graphTag(entry, 'hyperedge') || graphTag(entry, 'locator')) fail('graphs', entry.line);
        if (graphTag(entry, 'node')) {
          checkCapacity(entry.line);
          const key = attr(entry, 'id');
          if (!key || byKey.has(key)) fail('nodeId', entry.line);
          const sub = children(entry, 'graph');
          if (sub.length > 1 || children(entry, 'locator').length) fail('graphs', entry.line);
          const grouped = children(sub[0], 'node').length > 0;
          const data = nodeData(entry, definitions, resources, notice, grouped);
          const ports = new Map(children(entry, 'port').map((port) => [attr(port, 'name'), portLocation(port, definitions)]));
          const node = { id: nodes.length + 1, key, grouped, parents, ports, line: entry.line, ...data };
          nodes.push(node);
          byKey.set(key, node);
          if (sub.length) scan(sub[0], [...parents, node.id]);
        } else if (graphTag(entry, 'edge')) {
          checkCapacity(entry.line);
          if (children(entry, 'locator').length) fail('graphs', entry.line);
          links.push({ from: attr(entry, 'source'), to: attr(entry, 'target'), sourcePort: attr(entry, 'sourceport'),
            targetPort: attr(entry, 'targetport'), ...edgeData(entry, definitions, resources, notice, directed), line: entry.line });
        }
      }
    }
    scan(top[0], []);
    if (!nodes.length) fail('empty', top[0].line);
    for (const edge of links) {
      if (!byKey.has(edge.from) || !byKey.has(edge.to)) fail('endpoint', edge.line);
      edge.fromFixed = fixedSite(byKey.get(edge.from), edge.sourcePort, edge.fromFixed, edge.fromOffset);
      edge.toFixed = fixedSite(byKey.get(edge.to), edge.targetPort, edge.toFixed, edge.toOffset);
    }
    return { nodes, byKey, links, notes: [...notes.values()] };
  } catch (error) {
    if (error.graphmlIssue) return { issue: error.graphmlIssue };
    throw error;
  }
}
