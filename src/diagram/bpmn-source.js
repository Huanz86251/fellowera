import { previewPrefix } from '../shared/text-segments.js';
import { maxDiagramLabel, maxDiagramObjects, maxEdgeWaypoints } from './model.js';
import { readSourceXml, sourceIssue } from './source-xml.js';

export const maxBpmnSource = 4 * 1024 * 1024;

const modelNs = 'http://www.omg.org/spec/BPMN/20100524/MODEL';
const diagramNs = 'http://www.omg.org/spec/BPMN/20100524/DI';
const boundsNs = 'http://www.omg.org/spec/DD/20100524/DC';
const waypointNs = 'http://www.omg.org/spec/DD/20100524/DI';

const subprocesses = new Set(['subProcess', 'transaction', 'adHocSubProcess']);
const tasks = new Set(['task', 'userTask', 'serviceTask', 'scriptTask', 'businessRuleTask', 'manualTask', 'sendTask', 'receiveTask', 'callActivity']);
const events = new Map([['startEvent', 'ellipse'], ['endEvent', 'ellipse'], ['boundaryEvent', 'double-circle'],
  ['intermediateCatchEvent', 'double-circle'], ['intermediateThrowEvent', 'double-circle']]);
const gateways = new Set(['exclusiveGateway', 'parallelGateway', 'inclusiveGateway', 'complexGateway', 'eventBasedGateway']);
const dataShapes = new Map([['dataObjectReference', 'document'], ['dataObject', 'document'], ['dataInput', 'document'],
  ['dataOutput', 'document'], ['dataStore', 'database'], ['dataStoreReference', 'database']]);

function children(node, namespace, name) {
  return node.children.filter((child) => child.namespace === namespace && (!name || child.name === name));
}

function elementIndex(root) {
  const elements = new Map();
  function visit(node, parent) {
    let owner = parent;
    if (node.attrs.id) {
      const key = node.attrs.id;
      if (elements.has(key)) throw sourceIssue('bpmnIdentity', node.line);
      owner = { key, node, parent };
      elements.set(key, owner);
    }
    if (node.name !== 'extensionElements') for (const part of children(node, modelNs)) visit(part, owner);
  }
  for (const node of children(root, modelNs)) visit(node, null);
  return elements;
}

function memberLanes(elements) {
  const membership = new Map();
  for (const element of elements.values()) {
    if (element.node.name !== 'lane') continue;
    for (const { body } of children(element.node, modelNs, 'flowNodeRef')) {
      const key = lookup(elements, body)?.key;
      if (key) membership.set(key, element.key);
    }
  }
  return membership;
}

function lookup(elements, reference = '') {
  const value = reference.trim();
  return elements.get(value) ?? elements.get(value.split(':').at(-1));
}

function coordinate(value) {
  return value === undefined || !value.trim() ? NaN : Number(value);
}

function boxOf(node) {
  const box = children(node, boundsNs, 'Bounds')[0];
  if (!box) return null;
  const { x, y, width, height } = box.attrs;
  const values = [x, y, width, height].map(coordinate);
  if (!values.every(Number.isFinite) || values[2] <= 0 || values[3] <= 0) return null;
  return { x: values[0], y: values[1], width: values[2], height: values[3] };
}

function visibleShapes(plane, elements) {
  const shapes = new Map();
  for (const node of children(plane, diagramNs, 'BPMNShape')) {
    const item = lookup(elements, node.attrs.bpmnelement);
    const box = boxOf(node);
    if (!item || !box) throw sourceIssue('bpmnBounds', node.line);
    if (shapes.has(item.key)) throw sourceIssue('bpmnIdentity', node.line);
    const label = children(node, diagramNs, 'BPMNLabel')[0];
    shapes.set(item.key, { item, box, labelBox: label && boxOf(label), style: node.attrs, line: node.line });
  }
  return shapes;
}

function parentShape({ item }, shapes, lanes, pools) {
  const member = lanes.get(item.key);
  if (shapes.has(member) && !['participant', 'lane', 'process'].includes(item.node.name)) return member;
  for (let parent = item.parent; parent; parent = parent.parent) {
    if (shapes.has(parent.key) && (subprocesses.has(parent.node.name) || parent.node.name === 'lane')) return parent.key;
    if (parent.node.name === 'process') return pools.get(parent.key);
  }
  return undefined;
}

function shapeStyle(type, style) {
  const color = /^#[0-9a-f]{6}$/i.test(style.stroke ?? '') ? style.stroke : '#27323a';
  const fill = /^#[0-9a-f]{6}$/i.test(style.fill ?? '') ? style.fill : '#ffffff';
  return { color, fill, fontSize: 14, weight: type === 'endEvent' ? 4 : 2 };
}

function shapeKind(type, style, grouped, warn, line) {
  if (grouped || ['participant', 'lane', 'group'].includes(type)) return 'rectangle';
  if (events.has(type)) return events.get(type);
  if (type === 'exclusiveGateway') return ['true', '1'].includes(style.ismarkervisible) ? 'bpmn-exclusive' : 'diamond';
  if (type === 'parallelGateway') return 'bpmn-parallel';
  if (type === 'inclusiveGateway') return 'bpmn-inclusive';
  if (gateways.has(type)) {
    warn('bpmnSymbols', line);
    return 'diamond';
  }
  if (tasks.has(type) || subprocesses.has(type)) return 'rounded';
  if (dataShapes.has(type)) return dataShapes.get(type);
  if (type === 'textAnnotation') return 'rectangle';
  warn('bpmnSymbols', line);
  return 'rectangle';
}

function namedItem(element, warn) {
  const { node } = element;
  const name = (node.name === 'textAnnotation' ? children(node, modelNs, 'text')[0]?.body : node.attrs.name)?.trim() ?? '';
  if (name.length > maxDiagramLabel) warn('bpmnLabels', node.line);
  return previewPrefix(name, maxDiagramLabel);
}

function captionBox(box, label, type, original, container) {
  const inkWidth = [...label].reduce((width, character) => width + (character.codePointAt(0) > 0x2ff ? 14 : 9), 0);
  const width = Math.max(52, Math.min(230, 12 + inkWidth));
  if (type === 'participant') return { x: box.x + 4, y: box.y - 24, width: Math.min(width, box.width), height: 22 };
  if (type === 'lane') return { x: box.x + 4, y: box.y + 3, width: Math.min(width, box.width), height: 22 };
  if (original) return { ...original, width: Math.max(16, original.width), height: Math.max(16, original.height) };
  const y = box.y + box.height + 4;
  if (container && y + 24 > container.y + container.height) {
    const right = box.x + box.width + 5;
    if (right + width <= container.x + container.width) return { x: right, y: box.y + box.height / 2 - 12, width, height: 24 };
    return { x: box.x + (box.width - width) / 2, y: Math.max(container.y, box.y - 28), width, height: 24 };
  }
  return { x: box.x + (box.width - width) / 2, y, width, height: 24 };
}

function shapeRecords(shapes, elements, lanes, warn) {
  const pools = new Map();
  for (const { item } of shapes.values()) {
    if (item.node.name !== 'participant') continue;
    const process = lookup(elements, item.node.attrs.processref);
    if (process) pools.set(process.key, item.key);
  }
  const parents = new Map([...shapes].map(([key, shape]) => [key, parentShape(shape, shapes, lanes, pools)]));
  const containers = new Set(parents.values());
  const ids = new Map([...shapes.keys()].map((key, index) => [key, index + 1]));
  const nodes = [], byKey = new Map(), automaticCaptions = new Set();
  let next = ids.size + 1;
  for (const [key, shape] of shapes) {
    const { item, box, labelBox, style, line } = shape;
    const { name: type } = item.node;
    const path = [];
    for (let parent = parents.get(key); parent; parent = parents.get(parent)) {
      const id = ids.get(parent);
      if (!id || path.includes(id) || parent === key) throw sourceIssue('bpmnIdentity', line);
      path.unshift(id);
    }
    const id = ids.get(key);
    const label = namedItem(item, warn);
    const frame = containers.has(key) || ['participant', 'lane', 'group'].includes(type);
    const header = type === 'participant' || type === 'lane';
    const outside = Boolean(label && (header || !frame && (labelBox || events.has(type) || gateways.has(type)) && type !== 'textAnnotation'));
    const appearance = shapeStyle(type, style);
    if (type === 'textAnnotation') appearance.fill = 'none';
    if (type === 'group') appearance.strokeStyle = 'dash';
    if (tasks.has(type) && type !== 'task' || events.has(type) && item.node.children.some((child) =>
      child.namespace === modelNs && child.name.endsWith('EventDefinition'))) warn('bpmnSymbols', line);
    const model = { id, key, parents: path, ...box, line, grouped: frame || outside, groupHeader: outside && !frame,
      ...(frame && { frameFill: 'none' }), shape: shapeKind(type, style, frame, warn, line), kind: type === 'textAnnotation' ? 'text' : 'shape',
      label: outside ? '' : label, style: appearance, ports: new Map() };
    nodes.push(model);
    byKey.set(key, model);
    if (outside) {
      const caption = captionBox(box, label, type, labelBox, shapes.get(parents.get(key))?.box);
      if (!labelBox && !header) automaticCaptions.add(next);
      nodes.push({ id: next++, parents: [...path, id], ...caption, line, shape: null, kind: 'text', label,
        style: { ...model.style, fill: 'none', ...(header && { bold: true }) }, ports: new Map() });
    }
  }
  return { nodes, byKey, automaticCaptions };
}

function drawnEndpoint(record, attribute, elements, byKey) {
  const subpart = children(record.node, modelNs, attribute)[0];
  let endpoint = lookup(elements, record.node.attrs[attribute.toLowerCase()] ?? subpart?.body);
  while (endpoint && !byKey.has(endpoint.key)) endpoint = endpoint.parent;
  return endpoint && byKey.get(endpoint.key);
}

function edgeRecords(plane, elements, byKey, warn) {
  const links = [];
  for (const edge of children(plane, diagramNs, 'BPMNEdge')) {
    const record = lookup(elements, edge.attrs.bpmnelement);
    const from = record && drawnEndpoint(record, 'sourceRef', elements, byKey);
    const to = record && drawnEndpoint(record, 'targetRef', elements, byKey);
    if (!from || !to) { warn('bpmnFlow', edge.line); continue; }
    const points = children(edge, waypointNs, 'waypoint').map(({ attrs }) => [coordinate(attrs.x), coordinate(attrs.y)]);
    if (!points.every((point) => point.every(Number.isFinite))) throw sourceIssue('bpmnBounds', edge.line);
    if (points.length > maxEdgeWaypoints + 2) throw sourceIssue('bpmnBends', edge.line);
    const type = record.node.name;
    const message = type === 'messageFlow';
    const dashed = message || type.toLowerCase().includes('association');
    const marker = message ? 'hollow' : dashed ? 'none' : 'triangle';
    const offset = (node, [x, y]) => [x - node.x - node.width / 2, y - node.y - node.height / 2];
    links.push({ from: from.key, to: to.key, label: namedItem(record, warn), bends: points.slice(1, -1),
      ...(points.length >= 2 && { fromOffset: offset(from, points[0]), toOffset: offset(to, points.at(-1)) }),
      style: { ...shapeStyle(type, edge.attrs), ...(dashed && { strokeStyle: 'dash' }), startMarker: message ? 'circle' : 'none', endMarker: marker } });
  }
  return links;
}

export function readBpmnViews(source, viewLimit) {
  const root = readSourceXml(source, { limit: maxBpmnSource });
  if (root?.namespace !== modelNs || root.name !== 'definitions') throw sourceIssue('bpmnType', root?.line);
  const diagrams = children(root, diagramNs, 'BPMNDiagram');
  if (!diagrams.length) throw sourceIssue('bpmnViews', root.line);
  if (diagrams.length > viewLimit) throw sourceIssue('bpmnCapacity', root.line);
  const elements = elementIndex(root);
  const lanes = memberLanes(elements);
  return diagrams.map((diagram) => {
    const planes = children(diagram, diagramNs, 'BPMNPlane');
    if (planes.length !== 1) throw sourceIssue('bpmnViews', diagram.line);
    const [plane] = planes;
    const shapes = visibleShapes(plane, elements);
    if (!shapes.size) throw sourceIssue('bpmnViews', diagram.line);
    const findings = new Map();
    function warn(code, line) {
      const prior = findings.get(code);
      if (prior) prior.count++;
      else findings.set(code, { code, line, count: 1 });
    }
    const { nodes, byKey, automaticCaptions } = shapeRecords(shapes, elements, lanes, warn);
    const links = edgeRecords(plane, elements, byKey, warn);
    if (nodes.length + links.length > maxDiagramObjects) throw sourceIssue('bpmnCapacity', diagram.line);
    const counts = { pools: 0, lanes: 0, nodes: 0 };
    for (const { item } of shapes.values()) {
      const type = item.node.name;
      counts[type === 'participant' ? 'pools' : type === 'lane' ? 'lanes' : 'nodes']++;
    }
    const title = diagram.attrs.name ?? lookup(elements, plane.attrs.bpmnelement)?.node.attrs.name ?? '';
    return { title, nodes, links, byKey, automaticCaptions, notes: [...findings.values()], counts };
  });
}
