import { topicDisplayLabel } from './mind-map.js';
import { sharedFlowPath } from './flow-graph.js';
import { graphmlNamespace, graphmlSelection, yEdMarkers, yEdNamespace, yEdPatterns, yEdShapes } from './graphml-format.js';
import { anchoredLabelRows, edgePath, shapeMap } from './model.js';
import { figureHierarchy, figureScene } from './scene.js';
import { edgeMarkers, exchangeStroke } from './styles.js';
import { xmlText } from './xml.js';

const round = (number) => Math.round(number * 1000) / 1000;
const data = (key, value) => '<data key="' + key + '">' + xmlText(value) + '</data>';
// Readers outside yFiles need the same caption as a normal GraphML field.
// Keep an empty label explicit so an extension-free import stays blank.
const nodeLabel = (item) => data('nodeLabel', topicDisplayLabel(item) ?? '');
const groupKey = (id) => 'g' + id;
const groupPath = (item) => item.groupFrame ? (item.groupIds ?? []).slice(0, -1) : item.groupIds ?? [];
const geometry = ({ x, y, width, height }) => '<y:Geometry x="' + round(x) + '" y="' + round(y) + '" width="' +
  round(width) + '" height="' + round(height) + '"/>';
const fill = (value) => '<y:Fill color="' + (value && value !== 'none' ? value : '#ffffff') +
  '" transparent="' + (!value || value === 'none') + '"/>';
const border = (item, clear = false) => '<y:BorderStyle color="' + item.color + '" type="' + (yEdPatterns[item.strokeStyle] ?? 'line') +
  '" width="' + round(item.weight) + '"' + (clear ? ' hasColor="false"' : '') + '/>';

function label(item, kind, lines, origin, caption = topicDisplayLabel(item)) {
  if (!caption?.trim()) return '';
  const style = item.bold ? (item.italic ? 'bolditalic' : 'bold') : item.italic ? 'italic' : 'plain';
  const color = item.textColor ?? item.color;
  const underline = item.underline ? ' underlined="true"' : '';
  const backdrop = item.labelBackground ? ' hasBackgroundColor="true" backgroundColor="' + item.labelBackground + '"' : '';
  const tag = 'y:' + kind + 'Label';
  const size = lines?.[0]?.fontSize ?? item.fontSize ?? 16;
  const positioning = lines?.length ? labelBox(lines, origin) : '';
  return '<' + tag + ' alignment="center" fontFamily="Dialog" fontSize="' + round(size) + '" fontStyle="' + style +
    '" textColor="' + color + '"' + underline + backdrop + positioning + '>' + xmlText(caption) + '</' + tag + '>';
}

function labelBox(lines, [originX, originY]) {
  const width = Math.max(...lines.map((line) => line.width)) + 4;
  const { x, y, fontSize } = lines[0];
  const height = lines.at(-1).y - y + fontSize * 1.24 + 4;
  const left = x - width / 2 - originX;
  const top = y - fontSize * .92 - 2 - originY;
  return ' modelName="free" x="' + round(left) + '" y="' + round(top) +
    '" width="' + round(width) + '" height="' + round(height) + '"';
}

function shapeXml(item, id, labels) {
  const text = item.kind === 'text';
  const shape = yEdShapes.get(item.shape) ?? 'rectangle';
  return '<node id="' + id + '">' + (text ? data('kind', 'text') : data('shape', item.shape)) +
    (item.strokeStyle === 'double' ? data('nodeStroke', item.strokeStyle) : '') +
    '<data key="nodeGraphics"><y:ShapeNode>' + geometry(item) + fill(item.fill) + border(item, text) +
    label(item, 'Node', labels, [item.x, item.y]) + '<y:Shape type="' + shape + '"/>' +
    '</y:ShapeNode></data>' + nodeLabel(item) + '</node>';
}

function groupVisual(item, labels) {
  return '<data key="nodeGraphics"><y:ProxyAutoBoundsNode><y:Realizers active="0"><y:GroupNode>' +
    geometry(item) + fill(item.fill) + border(item) + label(item, 'Node', labels, [item.x, item.y]) +
    '<y:Shape type="rectangle"/><y:State closed="false" innerGraphDisplayEnabled="true"/>' +
    '<y:Insets bottom="15" left="15" right="15" top="25"/><y:BorderInsets bottom="0" left="0" right="0" top="0"/>' +
    '</y:GroupNode></y:Realizers></y:ProxyAutoBoundsNode></data>' + nodeLabel(item);
}

function edgeXml(item, nodes, ids, labels, edgeDefault) {
  const source = nodes.get(item.from.port.id);
  const target = nodes.get(item.to.port.id);
  const points = edgePath(item, nodes).filter((point, index, all) => !index ||
    Math.hypot(point[0] - all[index - 1][0], point[1] - all[index - 1][1]) > .001);
  const start = points[0];
  const end = points.at(-1);
  const local = (node, [x, y]) => [round(x - node.x - node.width / 2), round(y - node.y - node.height / 2)];
  const [sx, sy] = local(source, start);
  const [tx, ty] = local(target, end);
  const bends = points.slice(1, -1).map(([x, y]) => '<y:Point x="' + round(x) + '" y="' + round(y) + '"/>').join('');
  const [from, to] = edgeMarkers(item);
  const { stroke, markerOnly } = exchangeStroke(item, '#00000000');
  const rows = anchoredLabelRows(item);
  const separate = rows && rows.length === labels.length && rows.every((row, index) => row === labels[index].value);
  const captions = separate ? labels.map((line) => label(item, 'Edge', [line], start, line.value)).join('') :
    label(item, 'Edge', labels, start);
  // NetworkX takes the first y:EdgeLabel as "label". Write the full value after the graphics to override it.
  const metadata = data('label', item.label ?? '') +
    (item.from.port.fixed ? data('fixedSource', item.from.port.fixed.join(',')) : '') +
    (item.to.port.fixed ? data('fixedTarget', item.to.port.fixed.join(',')) : '') +
    (separate ? data('endLabels', item.labelAnchors.map(({ end }) => end).join(',')) : '');
  const stamp = (key, marker) => yEdMarkers[marker] === 'standard' && marker !== 'triangle' ||
    ['double-open', 'cross'].includes(marker) ? data(key, marker) : '';
  return '<edge id="e' + item.id + '" source="' + ids.get(source.id) + '" target="' + ids.get(target.id) + '"' +
    (edgeDefault === 'directed' && from === 'none' && to === 'none' ? ' directed="false"' : '') + '>' +
    (markerOnly ? data('markerOnly', markerOnly) : '') +
    (item.strokeStyle === 'double' ? data('edgeStroke', item.strokeStyle) : '') + stamp('startMarker', from) + stamp('endMarker', to) +
    '<data key="edgeGraphics"><y:PolyLineEdge><y:Path sx="' + sx + '" sy="' + sy + '" tx="' + tx + '" ty="' + ty + '">' +
    bends + '</y:Path><y:LineStyle color="' + stroke + '" type="' + (yEdPatterns[item.strokeStyle] ?? 'line') + '" width="' + round(item.weight) +
    '"/><y:Arrows source="' + yEdMarkers[from] + '" target="' + yEdMarkers[to] + '"/>' + captions +
    '<y:BendStyle smoothed="false"/></y:PolyLineEdge></data>' + metadata + '</edge>';
}

const keys = [
  '<key id="nodeGraphics" for="node" yfiles.type="nodegraphics"/>', '<key id="edgeGraphics" for="edge" yfiles.type="edgegraphics"/>',
  ...[
    ['nodeLabel', 'node', 'label'], ['shape', 'node', 'strataShape'], ['kind', 'node', 'strataKind'], ['nodeStroke', 'node', 'strataStroke'],
    ['edgeStroke', 'edge', 'strataStroke'], ['startMarker', 'edge', 'strataStartMarker'], ['endMarker', 'edge', 'strataEndMarker'],
    ['fixedSource', 'edge', 'strataFixedSource'], ['fixedTarget', 'edge', 'strataFixedTarget'],
    ['markerOnly', 'edge', 'strataMarkerOnly'], ['endLabels', 'edge', 'strataEndLabels'], ['label', 'edge', 'label'], ['title', 'graph', 'name'],
  ].map(([id, scope, name]) => '<key id="' + id + '" for="' + scope + '" attr.name="' + name + '" attr.type="string"/>'),
].join('\n');

export function graphmlDocument(objects, title, signal, allowEmpty = false) {
  signal?.throwIfAborted();
  const selection = graphmlSelection(objects);
  if (!allowEmpty && !selection.nodes.length) throw new Error('GraphML needs at least one visible shape or text box.');
  // Readers without mixed-graph support reject undirected edges in a directed graph.
  const edgeDefault = selection.edges.length && selection.edges.every((edge) => edgeMarkers(edge).every((marker) => marker === 'none'))
    ? 'undirected' : 'directed';
  const nativeNodes = shapeMap(selection.nodes);
  const labels = new Map(figureScene([...selection.nodes, ...selection.edges]).map((item) => [item.id, item.labels]));
  const frames = new Map();
  const ids = new Map();
  for (const item of selection.nodes) {
    const group = item.groupFrame && item.groupIds?.at(-1);
    if (group && !frames.has(group)) {
      frames.set(group, item);
      ids.set(item.id, groupKey(group));
    } else ids.set(item.id, 'n' + item.id);
  }
  const edges = new Map();
  for (const item of selection.edges) {
    const source = nativeNodes.get(item.from.port.id);
    const target = nativeNodes.get(item.to.port.id);
    const group = sharedFlowPath(groupPath(source), groupPath(target)).at(-1);
    if (!edges.has(group)) edges.set(group, []);
    edges.get(group).push(item);
  }
  const tree = figureHierarchy(selection.nodes.map((item) => ({
    ...item, bounds: { left: item.x, top: item.y, right: item.x + item.width, bottom: item.y + item.height },
  })));
  function graph(entries, group) {
    signal?.throwIfAborted();
    const frame = frames.get(group);
    const shapes = entries.filter((item) => item.id !== frame?.id || item.children);
    const content = shapes.map((entry) => {
      if (!entry.children) return shapeXml(entry, ids.get(entry.id), labels.get(entry.id));
      const groupBox = frames.get(entry.groupId) ?? {
        x: entry.bounds.left - 18, y: entry.bounds.top - 28, width: entry.bounds.right - entry.bounds.left + 36,
        height: entry.bounds.bottom - entry.bounds.top + 46, color: '#607e70', weight: 1.5, strokeStyle: 'dash',
      };
      return '<node id="' + groupKey(entry.groupId) + '" yfiles.foldertype="group">' + groupVisual(groupBox, labels.get(groupBox.id)) +
        graph(entry.children, entry.groupId) + '</node>';
    });
    for (const edge of edges.get(group) ?? []) content.push(edgeXml(edge, nativeNodes, ids, labels.get(edge.id), edgeDefault));
    const name = group === undefined ? 'G' : 'G-' + group;
    return '<graph id="' + name + '" edgedefault="' + edgeDefault + '">\n' + (group === undefined ? data('title', title) + '\n' : '') +
      content.join('\n') + '\n</graph>\n';
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<graphml xmlns="' + graphmlNamespace + '" xmlns:y="' + yEdNamespace + '">\n' +
    keys + '\n' + graph(tree) + '</graphml>\n';
}
