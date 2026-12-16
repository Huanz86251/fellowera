import { contourPoints, contourPointPosition } from './contour-points.js';
import { contourSpans, pathCommand, readContours } from './paths.js';
import { importedBox } from './imported-geometry.js';
import { compactDiagramGroups } from './model.js';
import { contourEndpointTolerance, editableContourTopology, projectContourParts, rebindContourConnections } from './contour-topology.js';
import { layerOf } from './layers.js';
import { laneKey } from './swimlanes.js';

const separation = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

export function openContourEnds(item) {
  if (!editableContourTopology(item)) return [];
  return item.contours.flatMap(({ commands, role }, part) => {
    const starts = commands.flatMap(({ type }, index) => type === 'M' ? [index] : []);
    return starts.flatMap((start, subpath) => {
      const end = starts[subpath + 1] ?? commands.length;
      const first = commands[start].values;
      if (end - start < 2 || commands.slice(start + 1, end).some(({ type }) => type === 'Z') ||
        commands.slice(start + 1, end).every(({ values }) => values.every((value, axis) => value === first[axis % 2]))) return [];
      return [start, end - 1].map((index) => {
        const offset = commands[index].values.length - 2;
        const point = { id: [part, index, offset].join('-'), part, refs: [[index, offset]] };
        return { item, part, start, end, subpath, role, atStart: index === start, point,
          position: contourPointPosition(item, point), key: item.id + ':' + point.id };
      });
    });
  });
}

function sameGroup(first, second) {
  const a = first.groupIds ?? [], b = second.groupIds ?? [];
  return a.length === b.length && a.every((group, index) => group === b[index]);
}

function sameRun(a, b) {
  return a.item === b.item && a.part === b.part && a.start === b.start;
}

export function* contourJoinTargets(source, objects, editable) {
  if (!source) return;
  for (const item of objects) {
    if (!editable.has(item.id) || layerOf(item) !== layerOf(source.item) ||
      laneKey(item.lane) !== laneKey(source.item.lane) || !sameGroup(source.item, item)) continue;
    if (item !== source.item && (item.label?.trim() || item.note || item.targetPageId)) continue;
    yield* openContourEnds(item).filter((candidate) => candidate.key !== source.key && candidate.role === source.role &&
      (!sameRun(source, candidate) || source.end - source.start > 2 ||
        source.item.contours[source.part].commands[source.start + 1].type === 'C'));
  }
}

function modeSlice(part, start, end, reversed) {
  const modes = {};
  for (const [key, mode] of Object.entries(part.anchorModes ?? {})) {
    const index = Number(key);
    if (index >= start && index < end) modes[reversed ? end - 1 - index : index - start] = mode;
  }
  return modes;
}

function contourPart(role, commands, anchorModes) {
  return Object.keys(anchorModes).length ? { role, commands, anchorModes } : { role, commands };
}

function orientedRun(part, { start, end }, reverse) {
  const native = part.commands.slice(start, end);
  const commands = reverse ? [
    pathCommand('M', ...native.at(-1).values.slice(-2)),
    ...Array.from(contourSpans([{ commands: native }])).reverse().map(({ vertices }) => {
      const points = vertices.slice(0, -1).reverse();
      return pathCommand(vertices.length === 4 ? 'C' : 'L', ...points.flat());
    }),
  ] : native;
  return contourPart(part.role, commands, modeSlice(part, start, end, reverse));
}

function concatenate(role, parts) {
  const commands = [], modes = {};
  for (const part of parts) {
    for (const [index, mode] of Object.entries(part.anchorModes ?? {})) modes[commands.length + Number(index)] = mode;
    commands.push(...part.commands);
  }
  return contourPart(role, commands, modes);
}

function applyRuns(parts, changes, junction) {
  const result = [];
  for (const [partIndex, part] of parts.entries()) {
    const edits = changes.filter(({ position }) => position.part === partIndex).sort((a, b) => a.position.start - b.position.start);
    if (!edits.length) { result.push(part); continue; }
    const chunks = [];
    let cursor = 0;
    const copy = (until) => chunks.push(orientedRun(part, { start: cursor, end: until }, false));
    for (const { position, insertion, anchorIndex } of edits) {
      copy(position.start);
      if (insertion) {
        junction.part = result.length;
        junction.command = chunks.reduce((sum, { commands }) => sum + commands.length, 0) + anchorIndex;
        chunks.push(insertion);
      }
      cursor = position.end;
    }
    copy(part.commands.length);
    const combined = concatenate(part.role, chunks);
    if (combined.commands.length >= 2) result.push(combined);
  }
  return result;
}

function joinedFrame(a, b) {
  return importedBox([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x + a.width, b.x + b.width),
    Math.max(a.y + a.height, b.y + b.height)]);
}

export function planContourJoin(objects, source, target, editable) {
  const first = source.item, second = target.item;
  if (!objects.includes(first) || !objects.includes(second) || !editable.has(first.id) ||
    !Array.from(contourJoinTargets(source, [second], editable)).some(({ key }) => key === target.key)) return { issue: 'unavailable' };
  const closes = sameRun(source, target);
  const separate = first !== second;
  const frame = separate ? joinedFrame(first, second) : first;
  const a = separate ? projectContourParts(first, frame) : first.contours;
  const b = separate ? projectContourParts(second, frame) : a;
  const gap = separation(source.position, target.position);
  const start = orientedRun(a[source.part], source, !closes && source.atStart);
  let insertion, anchorIndex;
  if (closes) {
    insertion = concatenate(source.role, [start, { commands: [pathCommand('Z')] }]);
    anchorIndex = source.atStart ? 0 : start.commands.length - 1;
  } else {
    const { commands, anchorModes } = orientedRun(b[target.part], target, !target.atStart);
    const join = gap > contourEndpointTolerance ? [pathCommand('L', ...commands[0].values)] : [];
    insertion = concatenate(source.role, [start, { commands: join.concat(commands.slice(1)),
      anchorModes: Object.fromEntries(Object.entries(anchorModes ?? {}).map(([index, mode]) => [Number(index) - 1 + join.length, mode])) }]);
    anchorIndex = start.commands.length - 1;
  }
  const junction = {};
  const change = { position: source, insertion, anchorIndex };
  const remove = { position: target };
  const updated = applyRuns(a, closes || separate ? [change] : [change, remove], junction);
  if (separate) updated.push(...applyRuns(b, [remove]));
  let contours;
  try { contours = readContours(updated); }
  catch { return { issue: 'limit' }; }
  const item = { ...first, x: frame.x, y: frame.y, width: frame.width, height: frame.height, contours };
  const connected = rebindContourConnections(objects, new Set([first.id, second.id]), [item], editable);
  if (connected.issue) return connected;
  const joined = objects.flatMap((current) => current === first ? [item] :
    separate && current === second ? [] : [connected.edges.get(current.id) ?? current]);
  const point = contourPoints(item).find(({ part, refs, anchor }) => part === junction.part &&
    !anchor && refs.some(([index]) => index === junction.command));
  const changesPaint = separate && (first.color !== second.color || first.fill !== second.fill ||
    first.weight !== second.weight || (first.strokeStyle ?? 'solid') !== (second.strokeStyle ?? 'solid'));
  const continuousDashes = ['dash', 'dot', 'dash-dot'].includes(first.strokeStyle);
  return { objects: separate && second.groupIds?.length ? compactDiagramGroups(joined) : joined,
    detached: connected.detached, point, closes, gap, changesPaint, continuousDashes, item };
}
