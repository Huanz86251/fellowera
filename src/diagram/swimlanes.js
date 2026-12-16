import { pointBounds } from '../shared/ink.js';
import { layerOf } from './layers.js';

const titleHeight = 32;
const rowHeading = 112;
const columnHeading = 32;
const minRow = 84;
const minColumn = 152;
const maxWidth = 2400;
const maxHeight = 1800;
const directions = ['rows', 'columns'];
export const maxLaneName = 80;

export function swimlaneBandAxis(direction, kind) {
  return (direction === 'columns') === (kind === 'lanes') ? 'x' : 'y';
}

function bandMinimum(axis) {
  return axis === 'x' ? minColumn : minRow;
}

export function laneCapacity(direction, hasPhases = false) {
  return direction === 'columns' ? Math.floor((maxWidth - (hasPhases ? rowHeading : 0)) / minColumn) :
    Math.floor((maxHeight - titleHeight - (hasPhases ? columnHeading : 0)) / minRow);
}

export function phaseCapacity(direction) {
  return direction === 'columns' ? Math.floor((maxHeight - titleHeight - columnHeading) / minRow) :
    Math.floor((maxWidth - rowHeading) / minColumn);
}

export function sizeSwimlanePool(item, width = item.width, height = item.height) {
  const { direction, lanes, phases = [] } = item.lanePool;
  const columns = direction === 'columns';
  const minWidth = columns ? (phases.length ? rowHeading : 0) + minColumn * lanes.length :
    rowHeading + Math.max(220, minColumn * phases.length);
  const minHeight = titleHeight + (columns ? columnHeading + minRow * Math.max(1, phases.length) :
    (phases.length ? columnHeading : 0) + minRow * lanes.length);
  return { ...item, width: Math.min(maxWidth, Math.max(width, minWidth)), height: Math.min(maxHeight, Math.max(height, minHeight)) };
}

export function makeSwimlanePool(item, names, direction = 'rows') {
  const lanes = names.map((name, index) => ({ id: index + 1, name }));
  return sizeSwimlanePool({ ...item, lanePool: { direction, lanes } });
}

function readBands(bands, validId, kind) {
  const ids = new Set();
  return bands.map((band) => {
    const { id, name, weight } = band ?? {};
    if (!validId(id) || ids.has(id) || typeof name !== 'string' || !name.trim() || name.length > maxLaneName ||
        weight !== undefined && (!Number.isFinite(weight) || weight < 0 || weight > maxWidth)) {
      throw new Error(kind === 'lane' ? 'Invalid swimlane name or identity.' : 'Invalid swimlane phase name or identity.');
    }
    ids.add(id);
    return { id, name, ...(weight === undefined ? {} : { weight }) };
  });
}

export function readSwimlanePool(item, validId) {
  const { lanePool } = item;
  if (lanePool === undefined) return {};
  const { direction, lanes, phases = [] } = lanePool ?? {};
  if (item.kind !== 'shape' || item.shape !== 'swimlane' || item.groupIds?.length ||
      !directions.includes(direction) || !Array.isArray(lanes) || !Array.isArray(phases) ||
      !lanes.length || lanes.length > laneCapacity(direction, Boolean(phases.length)) || phases.length > phaseCapacity(direction)) {
    throw new Error('Invalid swimlane pool.');
  }
  const normalized = { direction, lanes: readBands(lanes, validId, 'lane'),
    ...(phases.length ? { phases: readBands(phases, validId, 'phase') } : {}) };
  const sized = sizeSwimlanePool({ ...item, lanePool: normalized });
  if (sized.width !== item.width || sized.height !== item.height) throw new Error('The swimlane pool is too small.');
  return { lanePool: normalized };
}

export const canBelongToLane = (item) => item && item.kind !== 'edge' && !item.lanePool;
export const laneKey = (lane) => lane ? lane.pool + ':' + lane.id : '';

export function withoutLane(item) {
  if (!item.lane) return item;
  const { lane, ...bare } = item;
  return bare;
}

function bandBoxes(bands, region, axis) {
  const dimension = axis === 'x' ? 'width' : 'height';
  const minimum = bandMinimum(axis);
  const remainder = Math.max(0, region[dimension] - minimum * bands.length);
  const weights = bands.map(({ weight }) => weight ?? 1);
  const sum = weights.reduce((total, weight) => total + weight, 0);
  let start = region[axis];
  return bands.map((band, index) => {
    const span = minimum + remainder * (sum ? weights[index] / sum : 1 / bands.length);
    const box = { ...region, [axis]: start, [dimension]: span };
    start += span;
    return { ...band, span, box };
  });
}

export function swimlaneLayout(pool) {
  const { x, y, width, height } = pool;
  const { direction, lanes, phases = [] } = pool.lanePool;
  const columns = direction === 'columns';
  const top = y + titleHeight;
  const stageGutter = phases.length ? (columns ? rowHeading : columnHeading) : 0;
  const laneRegion = columns ? { x: x + stageGutter, y: top, width: width - stageGutter, height: height - titleHeight } :
    { x, y: top + stageGutter, width, height: height - titleHeight - stageGutter };
  const phaseRegion = columns ? { x, y: top + columnHeading, width, height: height - titleHeight - columnHeading } :
    { x: x + rowHeading, y: top, width: width - rowHeading, height: height - titleHeight };
  return {
    title: { x, y, width, height: titleHeight },
    corner: phases.length ? { x, y: top, width: rowHeading, height: columnHeading } : null,
    lanes: bandBoxes(lanes, laneRegion, swimlaneBandAxis(direction, 'lanes')).map(({ box, ...band }) => ({
      ...band, box,
      header: { ...box, ...(columns ? { height: columnHeading } : { width: rowHeading }) },
      content: columns ? { ...box, y: box.y + columnHeading, height: box.height - columnHeading } :
        { ...box, x: box.x + rowHeading, width: box.width - rowHeading },
    })),
    phases: bandBoxes(phases, phaseRegion, swimlaneBandAxis(direction, 'phases')).map(({ box, ...band }) => ({
      ...band, box,
      header: { ...box, ...(columns ? { width: rowHeading } : { height: columnHeading }) },
      content: columns ? { ...box, x: box.x + rowHeading, width: box.width - rowHeading } :
        { ...box, y: box.y + columnHeading, height: box.height - columnHeading },
    })),
  };
}

export function swimlaneCell(lane, phase) {
  if (!phase) return lane.content;
  const x = Math.max(lane.content.x, phase.content.x);
  const y = Math.max(lane.content.y, phase.content.y);
  return { x, y, width: Math.min(lane.content.x + lane.content.width, phase.content.x + phase.content.width) - x,
    height: Math.min(lane.content.y + lane.content.height, phase.content.y + phase.content.height) - y };
}

export function resizeSwimlaneBand(pool, kind, id, requested, memberMinimum = 0) {
  const axis = swimlaneBandAxis(pool.lanePool.direction, kind);
  const dimension = axis === 'x' ? 'width' : 'height';
  const limit = axis === 'x' ? maxWidth : maxHeight;
  const minimum = bandMinimum(axis);
  const slots = swimlaneLayout(pool)[kind];
  const active = slots.find((slot) => slot.id === id);
  if (!active || !Number.isFinite(requested)) return pool;
  const poolMinimum = sizeSwimlanePool(pool, 0, 0)[dimension];
  const span = Math.min(active.span + limit - pool[dimension],
    Math.max(minimum, active.span + poolMinimum - pool[dimension], Math.min(active.span, memberMinimum), requested));
  if (Math.abs(span - active.span) < 0.01) return pool;
  const weights = new Map(slots.map((slot) => [slot.id, Math.max(0, (slot.id === id ? span : slot.span) - minimum)]));
  const bands = pool.lanePool[kind].map((band) => ({ ...band, weight: weights.get(band.id) }));
  return { ...pool, [dimension]: pool[dimension] + span - active.span, lanePool: { ...pool.lanePool, [kind]: bands } };
}

export function appendSwimlaneBands(pool, additions) {
  const { direction, lanes, phases = [] } = pool.lanePool;
  const newLanes = additions.lanes;
  const newPhases = additions.phases;
  if (!newLanes.length && !newPhases.length) return pool;
  if (lanes.length + newLanes.length > laneCapacity(direction, Boolean(phases.length + newPhases.length)) ||
      phases.length + newPhases.length > phaseCapacity(direction)) return null;
  const slots = swimlaneLayout(pool);
  const draft = { ...pool, lanePool: { direction } };
  for (const kind of ['lanes', 'phases']) {
    const axis = swimlaneBandAxis(direction, kind);
    const dimension = axis === 'x' ? 'width' : 'height';
    const minimum = bandMinimum(axis);
    const added = additions[kind];
    const span = ({ span }) => Math.max(span, minimum);
    const gutter = !phases.length && newPhases.length && kind === 'lanes' ? (axis === 'x' ? rowHeading : columnHeading) : 0;
    const extra = added.reduce((total, band) => total + span(band), 0);
    draft[axis] -= gutter;
    if (kind === 'phases' && !phases.length) {
      const heading = axis === 'x' ? rowHeading : titleHeight + columnHeading;
      draft[dimension] = Math.max(draft[dimension], heading + extra);
    } else {
      draft[dimension] += gutter + extra;
    }
    const current = kind === 'lanes' ? lanes : phases;
    const bands = [...current.map((band, at) => ({ ...band, weight: Math.max(0, slots[kind][at].span - minimum) })),
      ...added.map(({ id, name, span: amount }) => ({ id, name, weight: Math.max(0, amount - minimum) }))];
    if (bands.length) draft.lanePool[kind] = bands;
  }
  const fitted = sizeSwimlanePool(draft);
  return fitted.width === draft.width && fitted.height === draft.height ? draft : null;
}

export function splitSwimlanePhases(pool, boxes) {
  const { phases } = swimlaneLayout(pool);
  if (phases.length !== 2) return pool;
  const [first, second] = phases;
  const axis = swimlaneBandAxis(pool.lanePool.direction, 'phases');
  const dimension = axis === 'x' ? 'width' : 'height';
  const minimum = bandMinimum(axis);
  const start = first.content[axis];
  const preferred = second.content[axis];
  const end = preferred + second.span;
  let lower = start + minimum;
  const upper = end - minimum;
  let nearest;
  const gaps = boxes.map((box) => [box[axis] - 10, box[axis] + box[dimension] + 10]).sort(([a], [b]) => a - b);
  for (const [left, right] of [...gaps, [upper, upper]]) {
    if (left >= lower && lower <= upper) {
      const position = Math.min(upper, left, Math.max(lower, preferred));
      if (nearest === undefined || Math.abs(position - preferred) < Math.abs(nearest - preferred)) nearest = position;
    }
    lower = Math.max(lower, right);
  }
  if (nearest === undefined || Math.abs(nearest - preferred) < .01) return pool;
  const weights = [Math.max(0, nearest - start - minimum), Math.max(0, end - nearest - minimum)];
  return { ...pool, lanePool: { ...pool.lanePool, phases: pool.lanePool.phases.map((phase, index) => ({ ...phase, weight: weights[index] })) } };
}

export function fitSwimlaneMembers(item, footprints) {
  const { direction } = item.lanePool;
  const laneAxis = swimlaneBandAxis(direction, 'lanes');
  let next = item;
  for (const [kind, keyedBy, dimension] of [
    ['lanes', 'lane', laneAxis === 'x' ? 'width' : 'height'],
    ['phases', 'phase', laneAxis === 'x' ? 'height' : 'width'],
  ]) {
    const need = new Map();
    for (const footprint of footprints) {
      const id = footprint[keyedBy];
      if (id) need.set(id, Math.max(need.get(id) ?? 0, footprint.box[dimension] + 18));
    }
    for (const slot of swimlaneLayout(next)[kind]) {
      if ((need.get(slot.id) ?? 0) > slot.span) next = resizeSwimlaneBand(next, kind, slot.id, need.get(slot.id));
    }
  }
  const cross = laneAxis === 'x' ? 'height' : 'width';
  for (const { lane, phase, box } of footprints) {
    if (phase) continue;
    const content = swimlaneLayout(next).lanes.find(({ id }) => id === lane)?.content;
    if (!content) continue;
    const shortage = Math.max(0, box[cross] + 18 - content[cross]);
    if (shortage) next = sizeSwimlanePool(next, next.width + (cross === 'width' ? shortage : 0),
      next.height + (cross === 'height' ? shortage : 0));
  }
  return next;
}

export function laneContains(box, [x, y]) {
  return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
}

export function laneMemberBounds(items) {
  const points = items.flatMap((item) => item.kind === 'ink' ? item.points :
    [[item.x, item.y], [item.x + item.width, item.y + item.height]]);
  const { left, top, right, bottom } = pointBounds(points);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function laneCenter(box) {
  return [box.x + box.width / 2, box.y + box.height / 2];
}

export function partitionSwimlaneFigures(figures, byId) {
  const pools = new Set(figures.filter((figure) => figure.lanePool).map(({ id }) => id));
  const members = new Map();
  if (!pools.size) return { root: figures, members };

  const groups = new Map();
  for (const figure of figures) {
    const item = byId.get(figure.id);
    if (item.lane && item.groupIds?.length) groups.set(item.groupIds[0], item.lane);
  }
  function membership(item) {
    if (item.lane) return item.lane;
    if (item.groupIds?.length) return groups.get(item.groupIds[0]);
    if (item.kind !== 'edge') return undefined;
    const from = byId.get(item.from.port?.id)?.lane;
    const to = byId.get(item.to.port?.id)?.lane;
    return from && laneKey(from) === laneKey(to) && layerOf(item) === layerOf(byId.get(from.pool)) ? from : undefined;
  }
  const root = [];
  for (const figure of figures) {
    const lane = membership(byId.get(figure.id));
    if (!lane || !pools.has(lane.pool)) {
      root.push(figure);
      continue;
    }
    const key = laneKey(lane);
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(figure);
  }
  return { root, members };
}
