import { editableDiagramIds, layerOf, putOnLayer } from './layers.js';
import { itemIdAllocator, maxDiagramObjects, nextDiagramId, removeItems, reshapeSwimlanePool, shapeMap } from './model.js';
import { routeFlowConnector } from './flow-graph.js';
import { appendSwimlaneBands, laneContains, laneKey, resizeSwimlaneBand, swimlaneBandAxis, swimlaneCell, swimlaneLayout } from './swimlanes.js';
import { workflowEdges } from './worksheet-flow.js';
import { withoutWorksheetOrigin } from './worksheet-origin.js';

const bands = ['lanes', 'phases'];
const edgeKey = ({ from, to }) => JSON.stringify([from, to]);
const stepMap = (items) => new Map(items.filter(({ worksheet }) => worksheet.key).map((item) => [item.worksheet.key, item]));
const linkMap = (items) => new Map(items.filter(({ kind }) => kind === 'edge').map((item) => [edgeKey(item.worksheet), item]));
const center = ({ x, y, width, height }) => [x + width / 2, y + height / 2];
const issue = (code, value) => ({ issues: [{ code, value }] });
const padding = 12;
const gap = 32;

export function worksheetScope(objects, id) {
  const items = objects.filter(({ worksheet }) => worksheet?.id === id);
  return { items, source: items.find(({ worksheet }) => worksheet.source)?.worksheet.source };
}

function matchesLink(edge, steps) {
  const { from, to } = edge.worksheet;
  return Boolean(steps.get(from) && steps.get(to) && edge.from.port?.id === steps.get(from).id && edge.to.port?.id === steps.get(to).id);
}

function stepChange(action, item, previous, fields = []) {
  return { kind: 'step', action, key: item.worksheet.key, label: item.label, previous: previous?.label, fields };
}

function linkChange(action, item, previous) {
  const { from, to } = item.worksheet;
  return { kind: 'link', action, key: from + ' → ' + to, label: item.label, previous: previous?.label };
}

function prepPool(before, proposed, takeId, firstStep, freshFirst) {
  if (!proposed) return before;
  if (!before) {
    return putOnLayer({ ...proposed, id: takeId(), x: proposed.x + firstStep.x - freshFirst.x,
      y: proposed.y + firstStep.y - freshFirst.y }, layerOf(firstStep));
  }
  const additions = {};
  const keys = {};
  const newLayout = swimlaneLayout(proposed);
  for (const kind of bands) {
    const present = before.lanePool[kind] ?? [];
    const reserved = present.slice();
    keys[kind] = before.worksheet[kind].filter(({ id }) => present.some((band) => band.id === id));
    const source = proposed.worksheet[kind];
    additions[kind] = [];
    for (const { key, id } of source) {
      if (keys[kind].some((band) => band.key === key)) continue;
      const already = present.find((band) => band.name === key && !keys[kind].some(({ id }) => id === band.id));
      if (already) { keys[kind].push({ key, id: already.id }); continue; }
      const next = { id: nextDiagramId(reserved), name: key };
      reserved.push(next);
      keys[kind].push({ key, id: next.id });
      additions[kind].push({ ...next, span: newLayout[kind].find((band) => band.id === id).span });
    }
  }
  const draft = appendSwimlaneBands(before, additions);
  return draft && { ...draft, worksheet: { ...before.worksheet, ...keys } };
}

function targetBands(pool, step) {
  const { role, phase } = step.worksheet;
  const lane = pool.worksheet.lanes.find(({ key }) => key === role)?.id ?? pool.lanePool.lanes[0].id;
  const stage = pool.worksheet.phases.find(({ key }) => phase && key === phase)?.id;
  return { lane, stage };
}

function boxInCell(pool, placement) {
  const { lanes, phases } = swimlaneLayout(pool);
  return swimlaneCell(lanes.find(({ id }) => id === placement.lane), phases.find(({ id }) => id === placement.stage));
}

function overlaps(a, b, inset = 0) {
  return a.x < b.x + b.width + inset && a.x + a.width + inset > b.x &&
    a.y < b.y + b.height + inset && a.y + a.height + inset > b.y;
}

function tryPlace(item, box, obstacles) {
  const x0 = box.x + padding;
  const x1 = box.x + box.width - item.width - padding;
  const y0 = box.y + padding;
  const y1 = box.y + box.height - item.height - padding;
  if (x0 > x1 + .001 || y0 > y1 + .001) return null;
  const order = (start, end, preferred, alternatives) => [...new Set([start, end, preferred, ...alternatives]
    .map((value) => Math.max(start, Math.min(value, end))))].sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
  const relevant = obstacles.filter((obstacle) => overlaps(obstacle, box, gap));
  const xs = order(x0, x1, item.x, relevant.map((other) => other.x + other.width + gap));
  const ys = order(y0, y1, item.y, relevant.map((other) => other.y + other.height + gap));
  for (const y of ys) {
    for (const x of xs) {
      const candidate = { ...item, x, y };
      if (!relevant.some((other) => overlaps(candidate, other, gap - .001))) return candidate;
    }
  }
  return null;
}

function placeInPool(item, objects, pool, placement) {
  const occupied = (items) => items.filter((other) => other.kind !== 'edge' && other.kind !== 'ink' && !other.lanePool && other.id !== item.id);
  const lane = { pool: pool.id, id: placement.lane };
  const current = tryPlace(item, boxInCell(pool, placement), occupied(objects));
  if (current) return { item: { ...current, lane }, objects, pool };

  const layout = swimlaneLayout(pool);
  const candidates = [['lanes', placement.lane], ['phases', placement.stage]].flatMap(([kind, id]) => {
    const active = layout[kind].find((slot) => slot.id === id);
    if (!active) return [];
    const dimension = swimlaneBandAxis(pool.lanePool.direction, kind) === 'x' ? 'width' : 'height';
    return [{ kind, active, trailing: layout[kind].at(-1) === active, growth: item[dimension] + 2 * padding + gap }];
  }).sort((a, b) => Number(b.trailing) - Number(a.trailing) || a.growth - b.growth);
  for (const { kind, active, growth } of candidates) {
    const draft = resizeSwimlaneBand(pool, kind, active.id, active.span + growth);
    if (draft === pool) continue;
    const resized = reshapeSwimlanePool(objects, pool, draft);
    const next = resized.find(({ id }) => id === pool.id);
    const placed = tryPlace(item, boxInCell(next, placement), occupied(resized));
    if (placed) return { item: { ...placed, lane }, objects: resized, pool: next };
  }
  return null;
}

function placeOutsidePool(item, objects) {
  const obstacles = objects.filter((other) => Number.isFinite(other.x) && other.id !== item.id);
  const low = -12_000;
  const high = 12_000;
  // Look near the existing graph first so added steps stay in view.
  const x = Math.max(low, item.x - 200);
  const y = Math.max(low, item.y - 100);
  for (const size of [650, 1400, 3600]) {
    const box = { x, y, width: Math.min(size, high - x), height: Math.min(size, high - y) };
    const placed = tryPlace(item, box, obstacles);
    if (placed) return placed;
  }
  return tryPlace(item, { x: low, y: low, width: high - low, height: high - low }, obstacles);
}

function importedGeometry(prior, incoming) {
  return prior.worksheet.role !== incoming.worksheet.role && Boolean(incoming.worksheet.role) ||
    prior.worksheet.phase !== incoming.worksheet.phase && Boolean(incoming.worksheet.phase);
}

function matchesOldPlacement(prior, pool) {
  if (!pool) return !prior.lane;
  if (layerOf(pool) !== layerOf(prior)) return false;
  const wanted = targetBands(pool, prior);
  if (laneKey(prior.lane) !== laneKey({ pool: pool.id, id: wanted.lane })) return false;
  return !wanted.stage || laneContains(boxInCell(pool, wanted), center(prior));
}

function reconcileStep(prior, incoming) {
  if (!prior) return { item: incoming, fields: [] };
  const fields = ['label', 'shape'].filter((field) => prior.worksheet[field] !== incoming.worksheet[field]);
  const kept = fields.filter((field) => prior[field] !== prior.worksheet[field] && prior[field] !== incoming[field]);
  const item = { ...prior, worksheet: incoming.worksheet };
  for (const field of fields) if (!kept.includes(field)) item[field] = incoming[field];
  return { item, fields: fields.filter((field) => !kept.includes(field) && item[field] !== prior[field]), kept };
}

function poolRules(pool) {
  if (!pool) return [];
  const layout = swimlaneLayout(pool);
  return bands.flatMap((kind) => {
    const axis = swimlaneBandAxis(pool.lanePool.direction, kind);
    return layout[kind].slice(1).map(({ box }) => axis === 'x' ?
      [[box.x, box.y], [box.x, box.y + box.height]] :
      [[box.x, box.y], [box.x + box.width, box.y]]);
  });
}

export function planWorksheetRefresh(objects, layers, id, incoming) {
  const { items: previous, source } = worksheetScope(objects, id);
  const priorSteps = stepMap(previous);
  const proposed = stepMap(incoming);
  const priorLinks = linkMap(previous);
  const proposedLinks = linkMap(incoming);
  const firstMatch = [...priorSteps.values()].find((item) => proposed.has(item.worksheet.key));
  if (!firstMatch) return issue('noMatchingIds');
  const oldPool = previous.find(({ lanePool }) => lanePool);
  const freshPool = incoming.find(({ lanePool }) => lanePool);
  if (priorSteps.size + priorLinks.size + Number(Boolean(oldPool)) !== previous.length) return issue('ambiguousSource');
  const editable = editableDiagramIds(objects, layers);
  if (previous.some((item) => !editable.has(item.id))) return issue('lockedSource');

  const takeId = itemIdAllocator(objects);
  const firstNew = proposed.get(firstMatch.worksheet.key);
  const sourceUpdate = incoming.find(({ worksheet }) => worksheet.source)?.worksheet.source;
  const layer = layerOf(oldPool ?? firstMatch);
  let pool = prepPool(oldPool, freshPool, takeId, firstMatch, firstNew);
  if (pool === null) return issue('bands');
  let working = objects;
  if (pool && !oldPool) working = [pool, ...working];
  else if (pool !== oldPool) working = working.map((item) => item === oldPool ? pool : item);
  const changes = [];
  // A local edit may already match this revision. Accept the new baseline
  // even when the drawing looks identical, so the next update can follow it.
  let baselineChanged = false;
  const removed = new Set();
  const detached = new Set();
  const manualLinks = objects.filter((item) => item.kind === 'edge' &&
    (item.worksheet?.id !== id || item.groupIds?.length || !matchesLink(item, priorSteps)));
  const protectedNodes = new Set(manualLinks.flatMap((item) => [item.from.port?.id, item.to.port?.id]));
  for (const [key, prior] of priorSteps) {
    if (proposed.has(key)) continue;
    const keep = prior.groupIds?.length || protectedNodes.has(prior.id) || prior.label !== prior.worksheet.label || prior.shape !== prior.worksheet.shape;
    (keep ? detached : removed).add(prior.id);
    changes.push(stepChange(keep ? 'kept' : 'removed', prior));
  }
  for (const [key, prior] of priorLinks) {
    if (proposedLinks.has(key)) continue;
    const keep = prior.groupIds?.length || !matchesLink(prior, priorSteps) || prior.label !== prior.worksheet.label;
    (keep ? detached : removed).add(prior.id);
    changes.push(linkChange(keep ? 'kept' : 'removed', prior));
  }
  // Preserve the bodies of manually edited links when a former endpoint is removed.
  for (const item of previous) {
    if (!detached.has(item.id) || item.kind !== 'edge') continue;
    for (const endpoint of [item.from, item.to]) {
      if (removed.delete(endpoint.port?.id)) {
        detached.add(endpoint.port.id);
        const prior = previous.find((member) => member.id === endpoint.port.id);
        changes.find((entry) => entry.kind === 'step' && entry.key === prior.worksheet.key).action = 'kept';
      }
    }
  }
  working = removeItems(working, removed).map((item) => detached.has(item.id) ? withoutWorksheetOrigin(item) : item);

  const upsert = (item, prior) => {
    working = prior ? working.map((other) => other.id === prior.id ? item : other) : [...working, item];
  };
  const ids = new Map();
  const placement = [];
  for (const [key, incomingStep] of proposed) {
    const prior = priorSteps.get(key);
    if (prior && ['label', 'shape', 'role', 'phase'].some(field => prior.worksheet[field] !== incomingStep.worksheet[field])) {
      baselineChanged = true;
    }
    let step = reconcileStep(prior, incomingStep);
    if (!prior) {
      const { lane, ...node } = step.item;
      step = { ...step, item: putOnLayer({ ...node, id: takeId(), x: node.x + firstMatch.x - firstNew.x,
        y: node.y + firstMatch.y - firstNew.y }, layer) };
    }
    ids.set(key, step.item.id);
    const assigning = pool && (freshPool && !oldPool || prior && importedGeometry(prior, incomingStep));
    const canPlace = prior && !prior.groupIds?.length && layerOf(prior) === layer && matchesOldPlacement(prior, oldPool);
    if (!prior || assigning && canPlace) placement.push({ key, ...step, prior });
    else {
      if (assigning) step.kept.push('placement');
      if (step.kept?.length) changes.push(stepChange('kept', step.item, prior, step.kept));
      if (step.fields.length) changes.push(stepChange('changed', step.item, prior, step.fields));
      upsert(step.item, prior);
    }
  }
  for (const { key, item, prior, fields, kept } of placement) {
    if (prior) working = working.filter((other) => other.id !== prior.id);
    const place = pool ? placeInPool(item, working, pool, targetBands(pool, item)) : null;
    const placed = pool ? place?.item : placeOutsidePool(item, working);
    if (!placed) return issue('noRoom', key);
    if (place) { working = place.objects; pool = place.pool; }
    upsert(placed, null);
    if (kept?.length) changes.push(stepChange('kept', placed, prior, kept));
    changes.push(stepChange(prior ? 'changed' : 'added', placed, prior, prior ? [...fields, 'placement'] : fields));
  }

  const newLinks = [];
  for (const [key, incomingLink] of proposedLinks) {
    const prior = priorLinks.get(key);
    if (!prior) { newLinks.push(incomingLink); continue; }
    const retained = working.find(({ id }) => id === prior.id);
    const newLabel = incomingLink.worksheet.label !== prior.worksheet.label;
    if (newLabel) baselineChanged = true;
    const changed = newLabel && incomingLink.label !== prior.label;
    const keep = changed && prior.label !== prior.worksheet.label;
    const label = changed && !keep ? incomingLink.label : prior.label;
    const item = { ...retained, label, worksheet: incomingLink.worksheet,
      ...(label && !retained.label && { labelBackground: incomingLink.labelBackground }) };
    if (changed) changes.push(linkChange(keep ? 'kept' : 'changed', item, prior));
    upsert(item, prior);
  }
  const nodeIds = new Set(ids.values());
  const nodes = working.filter(({ id }) => nodeIds.has(id));
  const labels = new Map();
  for (const item of newLinks) {
    const { from, to } = item.worksheet;
    if (!labels.has(from)) labels.set(from, []);
    labels.get(from).push({ id: ids.get(to), label: item.label });
  }
  const sources = [...labels].map(([key, edges]) => ({ id: ids.get(key), edges }));
  const keys = new Map([...ids].map(([key, id]) => [id, key]));
  const boardNodes = shapeMap(working);
  const rules = poolRules(pool);
  for (const generated of workflowEdges(sources, nodes)) {
    const edge = routeFlowConnector(generated, boardNodes, rules);
    const origin = proposedLinks.get(edgeKey({ from: keys.get(edge.from.port.id), to: keys.get(edge.to.port.id) })).worksheet;
    const item = putOnLayer({ ...edge, id: takeId(), worksheet: origin }, layer);
    changes.push(linkChange('added', item));
    upsert(item, null);
  }

  const anchor = pool?.id ?? ids.get(firstMatch.worksheet.key);
  const updated = working.map((item) => {
    if (item.worksheet?.id !== id) return item;
    const { source, ...worksheet } = item.worksheet;
    return { ...item, worksheet: item.id === anchor ? { ...worksheet, source: sourceUpdate } : worksheet };
  });
  if (updated.length > maxDiagramObjects) return issue('capacity');
  const invalid = ({ x, y, width, height }) => Number.isFinite(x) && (x < -12_000 || y < -12_000 || x + width > 12_000 || y + height > 12_000);
  if (updated.some((item) => item.worksheet?.id === id && invalid(item))) return issue('layout');

  const original = new Map(objects.map((item) => [item.id, item]));
  const moved = updated.filter((item) => {
    const prior = original.get(item.id);
    return prior && item.worksheet?.key && (Math.abs(item.x - prior.x) > .01 || Math.abs(item.y - prior.y) > .01);
  }).length;
  const sourceChanged = JSON.stringify(source) !== JSON.stringify(sourceUpdate);
  return { objects: updated, changes, moved, changed: Boolean(changes.length || sourceChanged || baselineChanged), scope: id };
}
