import { affinePoint } from '../pdf/affine.js';

// The catalog, pen outlines and connector scene emit absolute M/L/C/Z commands.
export function pathCommands(path) {
  return (path.match(/[MLCZ][^MLCZ]*/g) ?? []).map((segment) => ({
    type: segment[0],
    values: segment.slice(1).trim().split(/\s+/).filter(Boolean).map(Number),
  }));
}

export const maxContourParts = 24;
export const maxContourCommands = 600;
export const contourCoordinateLimit = 4000;
export const isLinkedAnchorMode = (mode) => mode === 'aligned' || mode === 'mirrored';

export const pathCommand = (type, ...values) => ({ type, values });

export const interpolatePoint = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function splitCubic([origin, first, second, end], t) {
  const a = interpolatePoint(origin, first, t);
  const b = interpolatePoint(first, second, t);
  const c = interpolatePoint(second, end, t);
  const left = interpolatePoint(a, b, t);
  const right = interpolatePoint(b, c, t);
  const middle = interpolatePoint(left, right, t);
  return [[origin, a, left, middle], [middle, right, c, end]];
}

export function segmentPoint(vertices, t) {
  if (vertices.length === 2) return interpolatePoint(...vertices, t);
  return [0, 1].map((axis) => cubicValue(vertices.map((point) => point[axis]), t));
}


export function quadraticPathCommand(from, control, to) {
  const point = (coordinate, i) => coordinate + (control[i] - coordinate) * 2 / 3;
  return pathCommand('C', ...from.map(point), ...to.map(point), ...to);
}

export function projectPathCommands(commands, matrix) {
  return commands.map(({ type, values }) => {
    const points = [];
    for (let i = 0; i < values.length; i += 2) points.push(...affinePoint(matrix, [values[i], values[i + 1]]));
    return pathCommand(type, ...points);
  });
}

export function arcPathCommands(center, u, v, start, sweep) {
  const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const step = sweep / steps;
  const position = (angle) => [center[0] + u[0] * Math.cos(angle) + v[0] * Math.sin(angle),
    center[1] + u[1] * Math.cos(angle) + v[1] * Math.sin(angle)];
  const tangent = (angle) => [-u[0] * Math.sin(angle) + v[0] * Math.cos(angle), -u[1] * Math.sin(angle) + v[1] * Math.cos(angle)];
  const k = 4 / 3 * Math.tan(step / 4);
  const result = [];
  for (let segment = 0; segment < steps; segment++) {
    const first = start + step * segment;
    const last = first + step;
    const p = position(first);
    const d = tangent(first);
    const end = position(last);
    const e = tangent(last);
    result.push(pathCommand('C', p[0] + k * d[0], p[1] + k * d[1], end[0] - k * e[0], end[1] - k * e[1], ...end));
  }
  return result;
}

export function contourAnchors(commands) {
  const anchors = [];
  let start, previous;
  for (const [index, { type, values }] of commands.entries()) {
    if (type === 'Z') { previous = start; continue; }
    const offset = values.length - 2;
    const origin = start && commands[start.refs[0][0]].values;
    const closed = type !== 'M' && commands[index + 1]?.type === 'Z' && origin &&
      Math.abs(origin[0] - values[offset]) < 1e-8 && Math.abs(origin[1] - values[offset + 1]) < 1e-8;
    const anchor = closed ? start : { refs: [], controls: [] };
    anchor.refs.push([index, offset]);
    if (!closed) anchors.push(anchor);
    if (type === 'C') {
      previous.controls.push([index, 0]);
      anchor.controls.push([index, 2]);
    }
    if (type === 'M') start = anchor;
    previous = anchor;
  }
  return anchors;
}

export function contourSectionAt(commands, command) {
  const root = commands.findLastIndex(({ type }, index) => index <= command && type === 'M');
  const nextMove = commands.findIndex(({ type }, index) => index > root && type === 'M');
  const last = nextMove < 0 ? commands.length : nextMove;
  const previousClose = commands.findLastIndex(({ type }, index) => index >= root && index < command && type === 'Z');
  const nextClose = commands.findIndex(({ type }, index) => index >= command && index < last && type === 'Z');
  const start = Math.max(root, previousClose + 1);
  const end = nextClose < 0 ? last : nextClose + 1;
  const continuation = start !== root;
  const offset = start - Number(continuation);
  const local = [...(continuation ? [commands[root]] : []), ...commands.slice(start, end)];
  return { root, last, start, end, continuation, offset, local, closed: local.at(-1).type === 'Z' };
}

export function readAnchorModes(value, commands) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const modes = {};
  for (const { refs: [[index]], controls } of contourAnchors(commands)) {
    if (controls.length === 2 && Object.hasOwn(value, index) && isLinkedAnchorMode(value[index])) modes[index] = value[index];
  }
  return Object.keys(modes).length ? modes : undefined;
}

export function readContours(value) {
  if (value === undefined) return undefined;
  const invalid = () => { throw new Error('Invalid drawing contour.'); };
  if (!Array.isArray(value) || !value.length || value.length > maxContourParts) invalid();
  const sizes = { M: 2, L: 2, C: 6, Z: 0 };
  let count = 0;
  return value.map((entry) => {
    const { role, commands } = entry ?? {};
    if (!['outline', 'detail', 'fill'].includes(role) || !Array.isArray(commands) || commands.length < 2 ||
        commands[0]?.type !== 'M' || (count += commands.length) > maxContourCommands) invalid();
    const normalized = commands.map((command) => {
      const { type, values } = command ?? {};
      if (!Object.hasOwn(sizes, type) || !Array.isArray(values) || values.length !== sizes[type] ||
          values.some((number) => !Number.isFinite(number) || Math.abs(number) > contourCoordinateLimit)) invalid();
      return { type, values: values.slice() };
    });
    const anchorModes = readAnchorModes(entry.anchorModes, normalized);
    return { role, commands: normalized, ...(anchorModes && { anchorModes }) };
  });
}

function cubicValue([start, a, b, end], t) {
  const s = 1 - t;
  return s ** 3 * start + 3 * s ** 2 * t * a + 3 * s * t ** 2 * b + t ** 3 * end;
}

function cubicTurningPoints([start, a, b, end]) {
  const quadratic = end - start + 3 * (a - b);
  const linear = 2 * (start - 2 * a + b);
  const constant = a - start;
  const discriminant = linear ** 2 - 4 * quadratic * constant;
  const roots = Math.abs(quadratic) < 1e-8 ? [-constant / linear] : discriminant < 0 ? [] :
    [(-linear - Math.sqrt(discriminant)) / (2 * quadratic), (-linear + Math.sqrt(discriminant)) / (2 * quadratic)];
  return roots.filter((t) => t > 0 && t < 1).sort((a, b) => a - b);
}

export function* contourSpans(parts) {
  for (const [part, { commands }] of parts.entries()) {
    let start, from;
    for (const [index, { type, values }] of commands.entries()) {
      const to = type === 'Z' ? start : { index, point: values.slice(-2) };
      if (type === 'M') start = to;
      else {
        const vertices = type === 'C' ? [from.point, values.slice(0, 2), values.slice(2, 4), to.point] : [from.point, to.point];
        yield { part, index, commands, from, to, vertices };
      }
      from = to;
    }
  }
}

function axisContains(a, b, value) {
  return value >= Math.min(a, b) - 1e-10 && value <= Math.max(a, b) + 1e-10;
}

function crossingTime(axis, target, first, last, a, b) {
  if (Math.abs(target - a) < 1e-10) return first;
  if (Math.abs(target - b) < 1e-10) return last;
  const rising = a < b;
  for (let step = 0; step < 40; step++) {
    const middle = (first + last) / 2;
    if ((cubicValue(axis, middle) < target) === rising) first = middle;
    else last = middle;
  }
  return (first + last) / 2;
}

export function contourIntersections(spans, axis, target) {
  const hits = [];
  for (const { vertices } of spans) {
    const along = vertices.map((point) => point[axis]);
    if (!axisContains(Math.min(...along), Math.max(...along), target)) continue;
    const across = vertices.map((point) => point[1 - axis]);
    if (vertices.length === 2) {
      const [start, end] = along;
      if (start !== end) {
        const fraction = Math.min(1, Math.max(0, (target - start) / (end - start)));
        hits.push(across[0] + (across[1] - across[0]) * fraction);
      }
      continue;
    }
    // Between turning points the curve crosses the axis value at most once.
    const ranges = [0, ...cubicTurningPoints(along), 1];
    for (let index = 1; index < ranges.length; index++) {
      const first = ranges[index - 1], last = ranges[index];
      const a = cubicValue(along, first), b = cubicValue(along, last);
      if (a !== b && axisContains(a, b, target)) hits.push(cubicValue(across, crossingTime(along, target, first, last, a, b)));
    }
  }
  return hits;
}

export function contourBounds(parts, includeUnitBox = false) {
  const xs = includeUnitBox ? [0, 100] : [];
  const ys = includeUnitBox ? [0, 100] : [];
  for (const { commands } of parts) {
    let at = [0, 0];
    let first = at;
    for (const { type, values } of commands) {
      if (type === 'Z') { at = first; continue; }
      if (type === 'M') first = values;
      if (type === 'C') {
        const cx = [at[0], values[0], values[2], values[4]];
        const cy = [at[1], values[1], values[3], values[5]];
        xs.push(...cubicTurningPoints(cx).map((t) => cubicValue(cx, t)));
        ys.push(...cubicTurningPoints(cy).map((t) => cubicValue(cy, t)));
      }
      at = values.slice(-2);
      xs.push(at[0]);
      ys.push(at[1]);
    }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function catalogBounds(parts) {
  const [left, top, right, bottom] = contourBounds(parts, true);
  return { left: left / 100, top: top / 100, right: right / 100, bottom: bottom / 100 };
}
