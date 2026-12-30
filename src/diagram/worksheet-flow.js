import { previewPrefix } from '../shared/text-segments.js';
import { flowConnectors } from './flow-graph.js';
import { projectionRowLimit, projectionTextLimit, worksheetPreviewTextLimit } from '../spreadsheet/cells.js';
import { shapesById } from './catalog.js';
import { arrangeFlow, boxItem, diagramDefaults, maxDiagramObjects } from './model.js';
import { laneCapacity, maxLaneName, phaseCapacity, sizeSwimlanePool, swimlaneCell, swimlaneLayout } from './swimlanes.js';
import { worksheetFlowFields } from './worksheet-origin.js';

const heading = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const aliases = {
  id: ['ID', 'Step ID', 'Process Step ID', 'Activity ID', '编号', '步骤编号', '流程步骤 ID', '节点ID', '工序编号', '工序 ID'],
  label: ['Title', 'Name', 'Label', 'Description', 'Step', 'Process Step Description', 'Task', '步骤', '步骤名称', '步骤说明', '流程步骤说明', '任务', '节点名称'],
  next: ['Next', 'Next ID', 'Next Step ID', 'Successor', '下一步', '后续步骤', '后续步骤 ID', '下一步编号', '下一步骤 ID'],
  role: ['Role', 'Owner', 'Department', 'Function', 'Lane', 'Swimlane', '部门', '角色', '负责人', '职能', '岗位', '泳道'],
  phase: ['Phase', 'Stage', 'Milestone', 'Timeline', '阶段', '流程阶段', '里程碑'],
  edgeLabel: ['Connector Label', 'Edge Label', 'Condition', 'Branch Label', '连线文字', '连线标签', '分支标签', '条件'],
  shape: ['Shape', 'Shape Type', '图形', '形状', '形状类型', '图形类型'],
};

export function suggestWorkflowColumns(headers, firstColumn = 0, saved) {
  const tokens = headers.map(heading);
  const mapped = Object.fromEntries(Object.entries(aliases).map(([field, names]) => {
    const valid = new Set(names.map(heading));
    const at = tokens.findIndex((token) => valid.has(token));
    return [field, at < 0 ? null : firstColumn + at];
  }));
  for (const key of worksheetFlowFields) {
    const entry = saved?.[key];
    if (entry === null || entry === 'order') mapped[key] = entry;
    else if (entry) {
      // Older drawings stored only the first 160 code units. Use that limit
      // only when reading an old binding, never to distinguish new columns.
      const legacy = entry.continuation === undefined && entry.heading.length === 160;
      const prior = entry.heading + (entry.continuation ?? '');
      const labels = legacy ? headers.map(value => value.slice(0, 160)) : headers;
      const exact = labels.flatMap((label, i) => label === prior ? [firstColumn + i] : []);
      const token = heading(prior);
      const matches = exact.length ? exact : labels.flatMap((label, i) => heading(label) === token ? [firstColumn + i] : []);
      if (prior && matches.length === 1) mapped[key] = matches[0];
      else if (matches.includes(entry.at)) mapped[key] = entry.at;
    }
  }
  if (mapped.label === null) {
    const reserved = new Set(Object.values(mapped));
    const available = headers.findIndex((value, index) => value.trim() && !reserved.has(firstColumn + index));
    mapped.label = available < 0 ? firstColumn : firstColumn + available;
  }
  return { ...mapped, next: saved?.next === null ? null : mapped.next ?? 'order' };
}

export function worksheetSource(page, sheet, range, headers, mapping) {
  const columns = Object.fromEntries(worksheetFlowFields.map((key) => {
    const at = mapping[key];
    if (!Number.isInteger(at)) return [key, at];
    const label = previewPrefix(headers[at - range.left], worksheetPreviewTextLimit);
    const prefix = previewPrefix(label, 160);
    // Keep the original field readable by older versions of the drawing editor.
    return [key, { at, heading: prefix, ...(label.length >= 160 && { continuation: label.slice(prefix.length) }) }];
  }));
  return { sheet: previewPrefix(sheet.name, 160), range, tail: range.bottom >= page.totalRows - 1, columns };
}

export function workflowColumns(mapping) {
  const keys = Object.entries(mapping).filter(([key, value]) =>
    Number.isInteger(value) && (key !== 'edgeLabel' || mapping.next !== null));
  return [...new Set(keys.map(([, value]) => value))];
}

const separators = /[,，;；\r\n]+/u;
const labelSeparators = /[,，;；\r\n]/u;
const shapeAliases = new Map([
  ['process', 'rounded'], ['step', 'rounded'], ['流程', 'rounded'], ['处理', 'rounded'],
  ['decision', 'diamond'], ['判断', 'diamond'], ['决策', 'diamond'], ['开始', 'terminator'], ['结束', 'terminator'],
  ['start', 'terminator'], ['end', 'terminator'], ['startend', 'terminator'], ['文档', 'document'],
]);

function workflowShape(value) {
  if (shapesById.has(value.toLowerCase()) && value.toLowerCase() !== 'swimlane') return value.toLowerCase();
  return shapeAliases.get(heading(value));
}

// A page can hold more objects than the worker may read in one projection.
// The worker reports overflow so a large range never becomes a partial workflow.
export function workflowRowLimit(available) {
  return Math.min(projectionRowLimit, Math.max(1, available + 1));
}

export function planWorksheetFlow(projection, columns, mapping, { available = maxDiagramObjects, title = 'Workflow', defaultRole = 'Process', defaultPhase = 'Unspecified', identity } = {}) {
  const issues = [];
  const budget = Math.min(available, maxDiagramObjects);
  if (projection.overflow || projection.rows.length > budget) return { issues: [{ code: 'capacity' }] };
  const positions = new Map(columns.map((column, index) => [column, index]));
  const steps = [];
  const byKey = new Map();
  const usedRoles = Number.isInteger(mapping.role);
  const usedPhases = Number.isInteger(mapping.phase);
  for (const { row, values } of projection.rows) {
    if (values.every((value) => !value.trim())) continue;
    const cell = (field) => values[positions.get(mapping[field])]?.trim() ?? '';
    const key = mapping.id === null ? String(row + 1) : cell('id');
    const label = cell('label');
    const role = cell('role') || defaultRole;
    const phase = cell('phase') || defaultPhase;
    const next = cell('next');
    const edgeLabel = mapping.next === null ? '' : cell('edgeLabel');
    const shapeValue = cell('shape');
    const shape = shapeValue && workflowShape(shapeValue);
    const issue = (code, field, value) => issues.push({ code, row, column: mapping[field], value });
    if (!key) issue('missingId', 'id');
    else if (byKey.has(key)) issue('duplicateId', 'id', key);
    else if (key.length > 160) issue('longId', 'id');
    if (!label) issue('missingLabel', 'label');
    else if (label.length > 160) issue('longLabel', 'label');
    if (usedRoles && role.length > maxLaneName) issue('longBand', 'role');
    if (usedPhases && phase.length > maxLaneName) issue('longBand', 'phase');
    if (next.length > projectionTextLimit || edgeLabel.length > projectionTextLimit) issue('longCell', next.length > projectionTextLimit ? 'next' : 'edgeLabel');
    if (shapeValue && !shape) issue('unknownShape', 'shape', shapeValue);
    const step = { id: steps.length + 2, row, key, label, role: usedRoles ? role : defaultRole, phase: usedPhases ? phase : '',
      shape, next, edgeLabel, edges: [] };
    byKey.set(key, step);
    steps.push(step);
  }
  if (!steps.length) return { issues: [{ code: 'empty' }] };
  if (issues.length) return { issues };

  let edgeCount = 0;
  for (const [index, step] of steps.entries()) {
    const targets = mapping.next === 'order' ? (steps[index + 1] ? [steps[index + 1].key] : []) :
      step.next ? (byKey.has(step.next) ? [step.next] : step.next.split(separators).map((key) => key.trim()).filter(Boolean)) : [];
    if (steps.length + edgeCount + targets.length + Number(usedRoles || usedPhases) > budget) return { issues: [{ code: 'capacity' }] };
    const labels = !step.edgeLabel ? [] : targets.length <= 1 ? [step.edgeLabel] : step.edgeLabel.split(labelSeparators).map((value) => value.trim());
    if (labels.length > targets.length) issues.push({ code: 'labelCount', row: step.row, column: mapping.edgeLabel });
    if (new Set(targets).size !== targets.length) issues.push({ code: 'duplicateTarget', row: step.row, column: mapping.next });
    for (const [at, target] of targets.entries()) {
      const destination = byKey.get(target);
      if (!destination) issues.push({ code: 'missingTarget', row: step.row, column: mapping.next, value: target });
      else if ((labels[at]?.length ?? 0) > 160) issues.push({ code: 'longLabel', row: step.row, column: mapping.edgeLabel });
      else step.edges.push({ id: destination.id, label: labels[at] ?? '' });
    }
    edgeCount += targets.length;
  }
  if (steps.length + edgeCount + Number(usedRoles || usedPhases) > budget) return { issues: [{ code: 'capacity' }] };
  if (issues.length) return { issues };
  const roles = [...new Set(steps.map(({ role }) => role))];
  const phases = usedPhases ? [...new Set(steps.map(({ phase }) => phase))] : [];
  if (roles.length > laneCapacity('rows', Boolean(phases.length)) || phases.length > phaseCapacity('rows')) {
    return { issues: [{ code: 'bands' }] };
  }
  const counts = { steps: steps.length, edges: edgeCount, roles: usedRoles ? roles.length : 0, phases: phases.length };
  const items = usedRoles || usedPhases ? buildSwimlaneWorkflow(steps, roles, phases, title) : basicWorkflow(steps);
  if (!items) return { issues: [{ code: 'layout' }] };
  return { items: identity && Number.isInteger(mapping.id) ? trackWorksheetFlow(items, steps, identity, usedRoles) : items, counts };
}

function trackWorksheetFlow(items, steps, { id, source }, usedRoles) {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const anchor = items[0].id;
  const bandKeys = (bands) => bands.map(({ name: key, id }) => ({ key, id }));
  return items.map((item) => {
    let details;
    if (item.lanePool) {
      details = { lanes: bandKeys(item.lanePool.lanes), phases: bandKeys(item.lanePool.phases ?? []) };
    } else if (item.kind === 'edge') {
      details = { from: byId.get(item.from.port.id).key, to: byId.get(item.to.port.id).key, label: item.label };
    } else {
      const step = byId.get(item.id);
      details = { key: step.key, role: usedRoles ? step.role : '', phase: step.phase, shape: item.shape, label: item.label };
    }
    return { ...item, worksheet: { id, ...details, ...(item.id === anchor && { source }) } };
  });
}

const nodeWidth = 168;
const nodeHeight = 68;
const horizontalGap = 84;
const verticalGap = 46;
const padding = 20;
const phaseInset = 42;

function workflowNode(step, position) {
  const shape = step.shape || (step.edges.length > 1 ? 'diamond' : 'rounded');
  const style = shape === 'diamond' ? { ...diagramDefaults, color: '#796022', fill: '#fbf0d6', weight: 2, fontSize: 17 } :
    { ...diagramDefaults, weight: 2, fontSize: 17 };
  return boxItem(step.id, 'shape', shape, position, style, step.label);
}

export function workflowEdges(steps, items) {
  const edges = steps.flatMap((step) => step.edges.map(({ id, label }) => ({ source: step.id, target: id, label })));
  return flowConnectors(items, edges);
}

function basicWorkflow(steps) {
  const nodes = steps.map((step, index) => workflowNode(step, { x: 72 + index % 7 * (nodeWidth + horizontalGap),
    y: 72 + Math.floor(index / 7) * (nodeHeight + verticalGap), width: nodeWidth, height: nodeHeight }));
  const initial = workflowEdges(steps, nodes);
  const arranged = arrangeFlow([...nodes, ...initial], 'horizontal')?.filter(({ kind }) => kind === 'shape') ?? nodes;
  return [...arranged, ...workflowEdges(steps, arranged)];
}

function gridFor(count, width) {
  const inset = Math.min(phaseInset, Math.max(padding, (width - 100) / 2));
  const node = Math.min(nodeWidth, width - inset * 2);
  const columns = Math.max(1, Math.min(count, Math.floor((width - inset * 2 + horizontalGap) / (node + horizontalGap))));
  return { columns, rows: Math.ceil(count / columns), node };
}

function sizeBands(bands, sizes, slots) {
  const weights = sizes.map((size, index) => Math.max(0, size - slots[index].span));
  const highest = Math.max(1, ...weights);
  return bands.map((item, index) => ({ ...item, weight: weights[index] / highest * 1024 }));
}

function buildSwimlaneWorkflow(steps, roles, phases, title) {
  const bands = (values) => values.map((name, index) => ({ id: index + 1, name }));
  const lanePool = { direction: 'rows', lanes: bands(roles), ...(phases.length ? { phases: bands(phases) } : {}) };
  const style = { ...diagramDefaults, weight: 1.8, fontSize: 17 };
  const base = sizeSwimlanePool({ ...boxItem(1, 'shape', 'swimlane', { x: 28, y: 26, width: 0, height: 0 }, style, title), lanePool });
  const minimum = swimlaneLayout(base);
  const columns = phases.length ? phases : [''];
  const buckets = roles.map((role) => columns.map((phase) => steps.filter((step) => step.role === role && step.phase === phase)));
  const widths = columns.map((_, c) => {
    const count = Math.max(1, ...buckets.map((lane) => lane[c].length));
    const across = count <= 6 ? count : Math.ceil(Math.sqrt(count * 2.6));
    return Math.max(minimum.phases[c]?.span ?? 0, across * (nodeWidth + horizontalGap) - horizontalGap + 2 * phaseInset);
  });
  const left = minimum.lanes[0].content.x - base.x;
  const top = minimum.lanes[0].content.y - base.y;
  const width = widths.reduce((sum, value) => sum + value, left);
  const framed = sizeSwimlanePool({ ...base, lanePool: {
    ...lanePool, ...(phases.length ? { phases: sizeBands(lanePool.phases, widths, minimum.phases) } : {}),
  } }, width, base.height);
  const horizontal = swimlaneLayout(framed);
  const grids = buckets.map((lane, row) => lane.map((cell, column) =>
    gridFor(cell.length, swimlaneCell(horizontal.lanes[row], horizontal.phases[column]).width)));
  const heights = grids.map((grid, index) => Math.max(minimum.lanes[index].span,
    2 * padding + Math.max(...grid.map(({ rows }) => rows)) * (nodeHeight + verticalGap) - verticalGap));
  const pool = sizeSwimlanePool({ ...framed, lanePool: {
    ...framed.lanePool, lanes: sizeBands(lanePool.lanes, heights, minimum.lanes),
  } }, framed.width, heights.reduce((sum, value) => sum + value, top));
  const layout = swimlaneLayout(pool);
  const items = [];
  for (const [row, lane] of buckets.entries()) {
    for (const [column, steps] of lane.entries()) {
      if (!steps.length) continue;
      const area = swimlaneCell(layout.lanes[row], layout.phases[column]);
      const { columns, rows, node } = grids[row][column];
      const spacing = Math.min(verticalGap, Math.max(14, (area.height - padding * 2 - rows * nodeHeight) / Math.max(1, rows - 1)));
      const height = Math.min(nodeHeight, (area.height - padding * 2 - (rows - 1) * spacing) / rows);
      if (height < 38 || node < 74) return null;
      const left = area.x + (area.width - columns * node - (columns - 1) * horizontalGap) / 2;
      const start = area.y + (area.height - rows * height - (rows - 1) * spacing) / 2;
      for (const [index, step] of steps.entries()) {
        const position = { x: left + index % columns * (node + horizontalGap),
          y: start + Math.floor(index / columns) * (height + spacing), width: node, height };
        items.push({ ...workflowNode(step, position), lane: { pool: pool.id, id: row + 1 } });
      }
    }
  }
  return [pool, ...items, ...workflowEdges(steps, items)];
}
