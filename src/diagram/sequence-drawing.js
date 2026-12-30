import { boundPoint, boxItem, diagramDefaults, edgeItem, imageBoxLimit, maxDiagramObjects, throughPort } from './model.js';
import { fail } from './mermaid-source.js';
import { pathCommand } from './paths.js';
import { penPathItem } from './path-pen.js';
import { orderSequenceParticipants, sharedBoxDepth } from './sequence-boxes.js';
import { sequenceSections } from './sequence-geometry.js';
import { sequenceRoleItem } from './sequence-roles.js';
import { measureFigureText, wrapFigureText } from './scene.js';

const ink = { ...diagramDefaults, color: '#2e4359', textColor: '#182c40', fill: '#eff4fa', fontSize: 16, weight: 1.6 };
const headerStyle = { ...ink, bold: true, fontSize: 18 };
const noteStyle = { ...ink, fill: '#fff6de', color: '#987949' };
const ruleStyle = { ...ink, color: '#899ab0', strokeStyle: 'dash', weight: 1.35 };
const frameStyle = { ...ink, color: '#60748e', fill: 'none', weight: 1.45 };
const terminationStyle = { ...ink, color: '#783d3f', fill: 'none', weight: 2.5 };
const terminationMark = [pathCommand('M', 0, 0), pathCommand('L', 100, 100),
  pathCommand('M', 100, 0), pathCommand('L', 0, 100)];
const loopRun = 96;
const boxInset = 16;
const boxTitleStyle = { ...headerStyle, fontSize: 16 };

function labelWidth(label, style) {
  return Math.max(...label.split('\n').map((row) => measureFigureText(row, style.fontSize, style)));
}

function labelHeight(label, width, style, minimum) {
  const rows = wrapFigureText(label, width, style.fontSize, (value, size) => measureFigureText(value, size, style));
  return Math.max(minimum, Math.ceil(rows.length * style.fontSize * 1.25) + 18);
}

function sequenceColumns(participants, events) {
  const columns = orderSequenceParticipants(participants).map((entry, index) => ({ ...entry, index,
    width: Math.max(124, Math.min(270, Math.ceil(labelWidth(entry.label, headerStyle) / .88) + 10)), spans: [] }));
  const byKey = new Map(columns.map((column) => [column.key, column]));
  const gaps = columns.slice(1).map((right, index) => {
    const left = columns[index];
    const boundary = (left.boxes?.length ?? 0) + (right.boxes?.length ?? 0) - 2 * sharedBoxDepth(left.boxes, right.boxes);
    return (right.width + left.width) / 2 + 56 + boundary * boxInset;
  });

  function makeGap(index, width) {
    if (index < gaps.length && index >= 0) gaps[index] = Math.max(gaps[index], width);
  }

  for (const row of events) {
    if (row.kind === 'message') {
      const source = byKey.get(row.from).index;
      const target = byKey.get(row.to).index;
      const text = Math.min(14 * ink.fontSize, labelWidth(row.label, ink));
      if (source === target) makeGap(source, loopRun + text + 51);
      if (Math.abs(source - target) === 1) makeGap(Math.min(source, target), text + 64);
    }
    if (row.kind === 'note') {
      row.width = Math.max(130, Math.min(262, Math.ceil(labelWidth(row.label, noteStyle) / .88) + 17));
      const index = byKey.get(row.first).index;
      if (row.side === 'left') makeGap(index - 1, row.width + 48);
      if (row.side === 'right') makeGap(index, row.width + 48);
    }
  }
  let x = 48 + columns[0].width / 2 + (columns[0].boxes?.length ?? 0) * boxInset;
  for (const column of columns) {
    column.x = x;
    column.height = labelHeight(column.label, column.width * .88, headerStyle, 46);
    x += gaps[column.index] ?? 0;
  }
  return { columns, byKey };
}

function sequenceBoxBounds(columns, top) {
  const groups = new Map();
  for (const column of columns) {
    const path = column.boxes ?? [];
    for (const [depth, box] of path.entries()) {
      const group = groups.get(box) ?? { ...box, parent: groups.get(path[depth - 1]), depth, left: Infinity, right: -Infinity };
      const padding = (path.length - depth) * boxInset + column.width / 2;
      group.left = Math.min(group.left, column.x - padding);
      group.right = Math.max(group.right, column.x + padding);
      groups.set(box, group);
    }
  }
  for (const group of groups.values()) {
    group.y = group.parent?.contentTop ?? top - boxInset;
    group.width = group.right - group.left;
    group.titleWidth = Math.min(group.width - 2 * boxInset, imageBoxLimit().width);
    group.titleHeight = group.label ? labelHeight(group.label, group.titleWidth * .89, boxTitleStyle, 32) : 0;
    group.contentTop = group.y + group.titleHeight + boxInset;
  }
  return groups;
}

function sequenceBoxPieces(group, bottom) {
  const bounds = { x: group.left, y: group.y, width: group.width, height: bottom - group.y };
  const limit = imageBoxLimit();
  if (bounds.width <= limit.width && bounds.height <= limit.height) return [bounds];
  const across = sequenceSections(bounds.x, bounds.width, limit.width);
  const down = sequenceSections(bounds.y, bounds.height, limit.height);
  const segment = (x, y, toX, toY) => [pathCommand('M', x, y), pathCommand('L', toX, toY)];
  return down.flatMap(({ start: y, length: height }, row) => across.flatMap(({ start: x, length: width }, column) => {
    const border = [
      ...(row === 0 ? segment(0, 0, 100, 0) : []),
      ...(column === across.length - 1 ? segment(100, 0, 100, 100) : []),
      ...(row === down.length - 1 ? segment(100, 100, 0, 100) : []),
      ...(column === 0 ? segment(0, 100, 0, 0) : []),
    ];
    const contours = [];
    if (group.fill !== 'none') contours.push({ role: 'fill',
      commands: [...segment(0, 0, 100, 0), pathCommand('L', 100, 100), pathCommand('L', 0, 100), pathCommand('Z')] });
    if (border.length) contours.push({ role: 'detail', commands: border });
    return contours.length ? [{ x, y, width, height, contours }] : [];
  }));
}

function spanPieces(start, end, minimum = 16) {
  return sequenceSections(start, Math.max(minimum, end - start), imageBoxLimit().height)
    .map(({ start: y, length: height }) => ({ y, height }));
}

function sequenceLayout(plan, available) {
  const { participants, events, notes, title, messageCount } = plan;
  const { columns, byKey } = sequenceColumns(participants, events);
  const lateParticipants = new Set(events.filter(({ create }) => create).map(({ to }) => to));
  const initial = columns.filter(({ key }) => !lateParticipants.has(key));
  const baseTop = title ? labelHeight(title, 600, { ...headerStyle, fontSize: 24 }, 42) + 58 : 48;
  const boxes = sequenceBoxBounds(columns, baseTop);
  const boxBounds = [...boxes.values()];
  const partTop = Math.max(baseTop, ...boxBounds.map(({ contentTop }) => contentTop)) + (initial.some(({ role }) => role) ? 48 : 0);
  const lifeTop = partTop + Math.max(0, ...initial.map(({ height }) => height));
  const objects = [];
  let id = 1;
  let left = Math.min(columns[0].x - columns[0].width / 2, ...boxBounds.map(({ left }) => left));
  let right = Math.max(columns.at(-1).x + columns.at(-1).width / 2, ...boxBounds.map(({ right }) => right));
  for (const row of events) {
    if (row.kind === 'note') {
      const first = byKey.get(row.first).x, last = byKey.get(row.last).x;
      const width = Math.max(row.width, row.side === 'over' ? Math.abs(last - first) + 30 : 0);
      const x = row.side === 'right' ? first + 20 : row.side === 'left' ? first - width - 20 : (first + last - width) / 2;
      row.box = { x, width, height: labelHeight(row.label, width * .88, noteStyle, 38) };
      left = Math.min(left, x);
      right = Math.max(right, x + width);
    }
    if (row.kind === 'message' && row.from === row.to) {
      right = Math.max(right, byKey.get(row.from).x + loopRun + 26 + Math.min(14 * ink.fontSize, labelWidth(row.label, ink)));
    }
  }

  function place(item, line) {
    if (objects.length >= available) fail('capacity', line);
    if (item.kind !== 'edge') {
      const limit = imageBoxLimit();
      const corners = [[item.x, item.y], [item.x + item.width, item.y + item.height]];
      if (item.width > limit.width || item.height > limit.height ||
          corners.some((point) => boundPoint(point).some((value, axis) => value !== point[axis]))) fail('sequenceLayout', line);
    }
    objects.push(item);
    return item;
  }

  let y = lifeTop + 16;
  let signalY = y;
  let fragmentCount = 0;
  const frames = [];
  const signals = [];
  const callouts = new Set();

  function activate(column, at, line) {
    const span = { begin: at, depth: column.spans.length, line };
    column.spans.push(span);
    (column.activations ??= []).push(span);
    return span;
  }

  function deactivate(column, at, line) {
    const span = column.spans.pop();
    if (span) span.end = at;
    else if (column.termination?.closedSpans) column.termination.closedSpans--;
    else fail('sequenceActivation', line);
  }

  function terminate(column, at, line, mark = true) {
    column.termination = { at, line, mark, closedSpans: column.spans.length };
    for (const span of column.spans) span.end = at;
    column.spans.length = 0;
  }

  function frameHeading(frame, row) {
    const width = Math.min(frame.width - 24, Math.max(95, Math.ceil(labelWidth(row.label, headerStyle) / .87) + 18));
    const height = labelHeight(row.label, width * .88, headerStyle, 28);
    frame.headings.push({ x: frame.x + 12, y, width, height, label: row.label });
    y += height + 4;
  }

  for (const row of events) {
    if (row.kind === 'message') {
      const from = byKey.get(row.from), to = byKey.get(row.to);
      const self = from === to;
      const width = self ? 14 * ink.fontSize : Math.min(14 * ink.fontSize, Math.max(40, Math.abs(to.x - from.x) - 42));
      const labelRoom = labelHeight(row.label, width, ink, 34);
      const headerRoom = row.create ? to.height / 2 + (to.role ? 53 : 12) : 0;
      const start = y + Math.max(labelRoom, headerRoom);
      const returnHeight = row.create ? Math.min(31, to.height / 2 - 8) : 31;
      const end = start + (self ? returnHeight : 0);
      const fromSpan = from.spans.at(-1), targetSpan = to.spans.at(-1);
      if (row.activation === '-' || row.closeSource) deactivate(from, start, row.line);
      const toSpan = row.activation === '+' ? activate(to, end, row.line) : targetSpan;
      if (row.create) to.createdAt = end;
      if (row.destroy) {
        const sourceEnds = row.destroy === 'source';
        terminate(sourceEnds ? from : to, end, row.line, sourceEnds || row.endMarker !== 'cross');
      }
      signals.push({ ...row, from, to, start, end, fromSpan, toSpan });
      signalY = end;
      y = end + Math.max(row.number === undefined ? 13 : 29, row.create ? to.height / 2 + 16 : 0, row.destroy ? 18 : 0);
    } else if (row.kind === 'activity') {
      const change = row.start ? activate : deactivate;
      change(byKey.get(row.key), signalY, row.line);
    } else if (row.kind === 'destroy') {
      terminate(byKey.get(row.key), signalY, row.line);
      y = Math.max(y, signalY + 18);
    } else if (row.kind === 'note') {
      const top = y + 8;
      const note = boxItem(id++, 'shape', 'rounded', { ...row.box, y: top }, noteStyle, row.label);
      callouts.add(place(note, row.line));
      y = top + row.box.height + 13;
    } else if (row.kind === 'open') {
      const inset = Math.max(8, 24 - frames.length * 3);
      const frame = { x: left - inset, y, width: right - left + inset * 2, headings: [], divisions: [], line: row.line };
      frames.push(frame);
      frameHeading(frame, row);
    } else if (row.kind === 'branch') {
      const frame = frames.at(-1);
      frame.divisions.push(y);
      frameHeading(frame, row);
    } else {
      const frame = frames.pop();
      const outline = boxItem(id++, 'shape', 'rectangle', { ...frame, height: y + 9 - frame.y }, frameStyle);
      const groupIds = [outline.id];
      place({ ...outline, groupFrame: true, groupIds }, frame.line);
      for (const { label, ...box } of frame.headings) {
        place({ ...boxItem(id++, 'text', null, box, headerStyle, label), groupIds }, frame.line);
      }
      for (const at of frame.divisions) {
        const rule = edgeItem(id++, [[frame.x, at], [frame.x + frame.width, at]], ruleStyle, [], 0);
        place({ ...rule, groupIds }, frame.line);
      }
      fragmentCount++;
      y += 20;
    }
  }
  const bottom = y + 24;
  const deepest = Math.max(0, ...boxBounds.map(({ depth }) => depth));
  const firstBox = objects.length;
  for (const group of boxBounds) {
    const groupIds = group.groupIds = [...(group.parent?.groupIds ?? []), id];
    const outerBottom = bottom + (deepest - group.depth + 1) * boxInset;
    for (const { contours, ...bounds } of sequenceBoxPieces(group, outerBottom)) {
      const box = boxItem(id++, 'shape', 'rectangle', bounds, { ...frameStyle, fill: group.fill });
      place({ ...box, ...(contours && { contours }), groupFrame: true, groupIds }, group.line);
    }
    if (group.label) {
      const title = boxItem(id++, 'text', null, { x: (group.left + group.right - group.titleWidth) / 2, y: group.y + boxInset / 2,
        width: group.titleWidth, height: group.titleHeight }, boxTitleStyle, group.label);
      place({ ...title, groupIds }, group.line);
    }
  }
  // Put group fills behind interaction fragments and their connectors.
  objects.unshift(...objects.splice(firstBox));
  if (title) {
    const width = Math.min(imageBoxLimit().width, Math.max(right - left, 420));
    const style = { ...headerStyle, fontSize: 24 };
    place(boxItem(id++, 'text', null, { x: (left + right - width) / 2, y: 17, width,
      height: labelHeight(title, width * .88, style, 42) }, style, title), events[0].line);
  }
  for (const column of columns) {
    const headTop = column.createdAt === undefined ? lifeTop - column.height : column.createdAt - column.height / 2;
    const head = column.head = boxItem(id++, 'shape', 'rounded', { x: column.x - column.width / 2, y: headTop,
      width: column.width, height: column.height }, headerStyle, column.label);
    const parent = boxes.get(column.boxes?.at(-1));
    const groupIds = column.groupIds = [...(parent?.groupIds ?? []), head.id];
    place({ ...head, groupIds }, column.line);
    if (column.role) {
      const mark = sequenceRoleItem(id++, column.role, column.x, head.y, ink);
      place({ ...mark, groupIds }, column.line);
    }
    const start = headTop + column.height;
    const end = column.termination?.at ?? bottom;
    column.pieces = spanPieces(start, end, 0).map(({ y: top, height }) => {
      const life = penPathItem(id++, [{ point: [column.x, top] }, { point: [column.x, top + height] }], false, ruleStyle);
      return place({ ...life, groupIds }, column.line);
    });
    for (const span of column.activations ?? []) {
      const x = column.x - 8 + span.depth * 6;
      const spanEnd = span.end ?? bottom;
      const spanStart = Math.max(span.begin, start);
      const pieces = (column.termination || column.createdAt !== undefined) && spanEnd <= spanStart ?
        [] : spanPieces(spanStart, spanEnd);
      span.pieces = pieces.map((box) => place({ ...boxItem(id++, 'shape', 'rectangle', { ...box, x, width: 16 },
        { ...ink, color: '#526b87', fill: '#dce7f5' }), groupIds }, span.line));
    }
    if (column.termination?.mark) {
      const { at, line } = column.termination;
      const mark = boxItem(id++, 'shape', 'rectangle', { x: column.x - 9, y: at - 9, width: 18, height: 18 }, terminationStyle);
      place({ ...mark, contours: [{ role: 'outline', commands: terminationMark }], groupIds }, line);
    }
  }

  function endpoint(column, span, at, side) {
    const pieces = span?.pieces.length ? span.pieces : column.pieces;
    if (!pieces.length) return throughPort(column.head, side);
    const node = pieces.find(({ y, height }) => at >= y - 1e-7 && at <= y + height + 1e-7) ??
      (at < pieces[0].y ? pieces[0] : pieces.at(-1));
    return throughPort(node, side, Math.min(1, Math.max(0, (at - node.y) / node.height)));
  }

  for (const row of signals) {
    const self = row.from === row.to;
    const rightward = row.to.x >= row.from.x;
    const from = row.create && self ?
      throughPort(row.from.head, 'right', .5 - (row.end - row.start) / row.from.height) :
      endpoint(row.from, row.fromSpan, row.start, rightward ? 'right' : 'left');
    const targetSide = self || !rightward ? 'right' : 'left';
    const to = row.create ? throughPort(row.to.head, targetSide) : endpoint(row.to, row.toSpan, row.end, targetSide);
    const style = { ...ink, startMarker: row.startMarker, endMarker: row.endMarker, strokeStyle: row.dashed ? 'dash' : 'solid' };
    const edge = edgeItem(id++, [from.point, to.point], style, [], 0, row.endMarker !== 'none');
    const loop = Math.max(from.point[0], to.point[0]) + loopRun;
    const depth = sharedBoxDepth(row.from.boxes, row.to.boxes);
    place({ ...edge, from, to, label: row.label, fontSize: ink.fontSize,
      ...(depth > 0 && { groupIds: row.from.groupIds.slice(0, depth) }),
      ...(self && { waypoints: [[loop, row.start], [loop, row.end]] }) }, row.line);
    if (row.number !== undefined) {
      const label = String(row.number);
      const width = Math.max(24, Math.ceil(labelWidth(label, ink) / .88) + 4);
      const atSource = from.point[0] <= to.point[0];
      const leftEnd = atSource ? from.point : to.point;
      const groupIds = (atSource ? row.from : row.to).groupIds;
      place({ ...boxItem(id++, 'text', null, { x: leftEnd[0] + 10, y: leftEnd[1] + 3, width, height: 24 },
        { ...ink, fontSize: 13, textColor: '#455c73' }, label), groupIds }, row.line);
    }
  }
  // The lifelines and activation bars are created after the notes they cross.
  // Keep the original IDs and paint the notes in front in source order.
  const layers = callouts.size ? [...objects.filter(item => !callouts.has(item)), ...callouts] : objects;
  return { objects: layers, notes, nodeCount: columns.length, edgeCount: messageCount, fragmentCount };
}

export function drawSequencePlan(plan, available = maxDiagramObjects) {
  if (plan.issue) return plan;
  try {
    return sequenceLayout(plan, available);
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line } };
  }
}
