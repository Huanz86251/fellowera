import { unpackDxfUnicode } from './dxf-conventions.js';
import { dxfNumber, dxfString, dxfValue } from './dxf-source.js';
import { arcPathCommands, maxContourCommands, pathCommand } from './paths.js';
import { sourceIssue } from './source-xml.js';

export const dxfTurn = 2 * Math.PI;
export const dxfRadians = (degrees) => degrees * Math.PI / 180;
const atAngle = (point, u, v, angle) => [
  point[0] + u[0] * Math.cos(angle) + v[0] * Math.sin(angle),
  point[1] + u[1] * Math.cos(angle) + v[1] * Math.sin(angle),
];
const nearly = (a, b) => Math.abs(a - b) < 1e-8;
const maxStraightHatchVertices = 96; // Bound the pairwise edge checks.

export function dxfPoint(record, code = 10, fallback) {
  return [dxfNumber(record, code, fallback), dxfNumber(record, code + 10, fallback)];
}

export function dxfExtrusion(record) {
  return [dxfNumber(record, 210, 0), dxfNumber(record, 220, 0), dxfNumber(record, 230, 1)];
}

function pointsRead(record, code = 10) {
  const result = [];
  let point;
  for (const [group, raw] of record.groups) {
    if (group === code) {
      point = [Number(raw), NaN, 0];
      result.push(point);
    } else if (point && group === code + 10) point[1] = Number(raw);
    else if (point && group === 42) point[2] = Number(raw);
  }
  return result;
}

function bulgePath(first, last) {
  const [x, y, bulge] = first, [endX, endY] = last;
  const dx = endX - x, dy = endY - y;
  if (!dx && !dy || Math.abs(bulge) < 1e-9) return [pathCommand('L', endX, endY)];
  const shift = (1 - bulge * bulge) / (4 * bulge);
  const center = [x + dx / 2 - dy * shift, y + dy / 2 + dx * shift];
  const radius = Math.hypot(x - center[0], y - center[1]);
  const start = Math.atan2(y - center[1], x - center[0]);
  const commands = arcPathCommands(center, [radius, 0], [0, radius], start, 4 * Math.atan(bulge));
  commands.at(-1).values.splice(-2, 2, endX, endY);
  return commands;
}

function polyline(points, closed, line) {
  if (points.length < 2 || points.some((point) => !point.every(Number.isFinite))) return null;
  const commands = [pathCommand('M', ...points[0].slice(0, 2))];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    commands.push(...bulgePath(points[i], points[(i + 1) % points.length]));
    if (commands.length >= maxContourCommands) throw sourceIssue('dxfComplex', line);
  }
  if (closed) commands.push(pathCommand('Z'));
  return { commands };
}

const turn = ([ax, ay], [bx, by], [cx, cy]) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const rangesOverlap = (a, b, c, d) => Math.min(a, b) <= Math.max(c, d) && Math.min(c, d) <= Math.max(a, b);

function simpleHatchLoop(points) {
  const length = points.length;
  if (length < 3 || new Set(points.map(([x, y]) => x + ',' + y)).size !== length) return false;
  let area = 0;
  for (let i = 0; i < length; i++) {
    const a = points[i], b = points[(i + 1) % length], before = points[(i + length - 1) % length];
    area += turn(points[0], a, b);
    if (turn(before, a, b) === 0 && (before[0] - a[0]) * (b[0] - a[0]) + (before[1] - a[1]) * (b[1] - a[1]) > 0) return false;
    for (let j = i + 2; j < length - Number(i === 0); j++) {
      const c = points[j], d = points[(j + 1) % length];
      if (rangesOverlap(a[0], b[0], c[0], d[0]) && rangesOverlap(a[1], b[1], c[1], d[1]) &&
          turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0) return false;
    }
  }
  return area !== 0;
}

function solidHatch(record) {
  if (dxfNumber(record, 60, 0) !== 0 || dxfNumber(record, 70) !== 1 || dxfString(record, 2).toUpperCase() !== 'SOLID' ||
      dxfNumber(record, 71, 0) !== 0 || dxfNumber(record, 450, 0) !== 0 || dxfNumber(record, 440, 0x020000ff) !== 0x020000ff ||
      dxfNumber(record, 91) !== 1) return null;
  const { groups } = record;
  let at = groups.findIndex(([code]) => code === 91) + 1;
  function next(code) {
    const tag = groups[at];
    if (tag?.[0] !== code) return NaN;
    at++;
    return dxfNumber({ groups: [tag] }, code);
  }
  // Polyline, optionally marked external or outermost, with straight closed edges.
  if (![2, 3, 18, 19].includes(next(92)) || next(72) !== 0 || next(73) !== 1) return null;
  const count = next(93);
  if (!Number.isInteger(count) || count < 3 || count > maxStraightHatchVertices) return null;
  const points = [];
  for (let i = 0; i < count; i++) {
    const x = next(10), y = next(20);
    if (!(Math.abs(x) <= 1e12 && Math.abs(y) <= 1e12) || groups[at]?.[0] === 42 && next(42) !== 0) return null;
    points.push([x, y, 0]);
  }
  if (next(97) !== 0 || groups.slice(at).some(([code]) => code === 92)) return null;
  if (points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
  return simpleHatchLoop(points) ? { ...polyline(points, true, record.line), filled: true } : null;
}

function ellipticalPath(record) {
  const center = dxfPoint(record);
  const ellipse = record.name === 'ELLIPSE';
  const radius = dxfNumber(record, 40);
  const u = ellipse ? dxfPoint(record, 11) : [radius, 0];
  const minorRatio = radius * (dxfNumber(record, 230, 1) < 0 ? -1 : 1);
  const v = ellipse ? [-u[1] * minorRatio, u[0] * minorRatio] : [0, radius];
  if (ellipse && !nearly(dxfNumber(record, 31, 0), 0)) return null;
  const arc = record.name === 'ARC';
  const first = ellipse ? dxfNumber(record, 41, 0) : arc ? dxfRadians(dxfNumber(record, 50)) : 0;
  const end = ellipse ? dxfNumber(record, 42, dxfTurn) : arc ? dxfRadians(dxfNumber(record, 51)) : dxfTurn;
  if (!center.concat(u, v, first, end).every(Number.isFinite) || radius <= 0 || !Math.hypot(...u)) return null;
  const angle = end - first;
  if (arc && nearly(angle, 0)) return null;
  const sweep = Math.abs(angle) >= dxfTurn - 1e-8 ? dxfTurn : (angle % dxfTurn + dxfTurn) % dxfTurn;
  if (!sweep) return null;
  const closed = nearly(sweep, dxfTurn);
  const commands = [pathCommand('M', ...atAngle(center, u, v, first)), ...arcPathCommands(center, u, v, first, sweep)];
  if (closed) commands.push(pathCommand('Z'));
  return { commands, naturalEllipse: closed && nearly(u[1], 0) && nearly(v[0], 0) };
}

function splinePoint(knots, index, degree, parameter, points) {
  const work = Array.from({ length: degree + 1 }, (_, i) => points[index - degree + i].slice());
  for (let r = 1; r <= degree; r++) {
    for (let i = degree; i >= r; i--) {
      const n = index - degree + i;
      const width = knots[n + degree + 1 - r] - knots[n];
      const fraction = width ? (parameter - knots[n]) / width : 0;
      work[i] = work[i].map((coordinate, axis) => (1 - fraction) * work[i - 1][axis] + fraction * coordinate);
    }
  }
  const [x, y, weight] = work[degree];
  return [x / weight, y / weight];
}

function joinedCubics(knots, points, closed, line) {
  const spans = (points.length - 1) / 3;
  if (!Number.isInteger(spans) || spans < 1 ||
      !knots.slice(0, 4).every((value) => value === knots[0]) ||
      !knots.slice(-4).every((value) => value === knots.at(-1))) return null;
  for (let knot = 4; knot < knots.length - 4; knot += 3) {
    const value = knots[knot];
    if (value <= knots[knot - 1] || value >= knots.at(-1) ||
        value !== knots[knot + 1] || value !== knots[knot + 2]) return null;
  }
  if (knots[0] >= knots.at(-1)) return null;
  if (spans + 1 + Number(closed) > maxContourCommands) throw sourceIssue('dxfComplex', line);
  const commands = [pathCommand('M', ...points[0])];
  for (let start = 1; start < points.length; start += 3) {
    commands.push(pathCommand('C', ...points.slice(start, start + 3).flat()));
  }
  if (closed) commands.push(pathCommand('Z'));
  return { commands };
}

function spline(record) {
  const degree = dxfNumber(record, 71, 3);
  const points = pointsRead(record);
  const parameters = (code) => record.groups.filter(([group]) => group === code).map(([, value]) => Number(value));
  const knots = parameters(40), weights = parameters(41);
  const elevations = parameters(30);
  if (elevations.some((value) => !nearly(value, elevations[0]))) return null;
  if (!Number.isInteger(degree) || degree < 1 || degree > 12 || points.length <= degree ||
      knots.length !== points.length + degree + 1 || !knots.every(Number.isFinite) ||
      knots.some((value, index) => index > 0 && value < knots[index - 1]) ||
      weights.length && (weights.length !== points.length || weights.some((value) => !Number.isFinite(value) || value <= 0)) ||
      points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
  const closed = Boolean(dxfNumber(record, 70, 0) & 1);
  const xyz = points.map(([x, y]) => [x, y]);
  const exact = degree === 3 && !weights.length && joinedCubics(knots, xyz, closed, record.line);
  if (exact) return exact;
  const runs = [];
  for (let index = degree; index < points.length; index++) {
    if (knots[index + 1] > knots[index]) runs.push(index);
  }
  if (!runs.length || runs.length > maxContourCommands - 2) throw sourceIssue('dxfComplex', record.line);
  const homogeneous = points.map(([x, y], index) => {
    const weight = weights[index] ?? 1;
    return [x * weight, y * weight, weight];
  });
  const perSpan = Math.min(12, Math.floor((maxContourCommands - 2) / runs.length));
  const commands = [pathCommand('M', ...splinePoint(knots, runs[0], degree, knots[runs[0]], homogeneous))];
  for (const run of runs) {
    for (let index = 1; index <= perSpan; index++) {
      const parameter = knots[run] + index / perSpan * (knots[run + 1] - knots[run]);
      commands.push(pathCommand('L', ...splinePoint(knots, run, degree, parameter, homogeneous)));
    }
  }
  if (closed) commands.push(pathCommand('Z'));
  return { commands, simplified: true };
}

const mtextEscapes = { '\\\\': '\\', '\\{': '{', '\\}': '}', '\\P': '\n', '\\~': ' ' };

function plainDxfText(text, paragraph) {
  const glyphs = { d: '°', p: '±', c: '⌀', '%': '%' };
  let label = unpackDxfUnicode(text).replace(/%%([dpc%])/giu, (_, key) => glyphs[key.toLowerCase()]);
  // Consume escaped literals before recognizing commands at the next position.
  if (paragraph) label = label.replace(/\\\\|\\[{}P~]|\\S([^;]*);|\\[ACcFfHQTW][^;]*;|[{}]/gu, (token, fraction) => {
    if (fraction !== undefined) return fraction.replace(/[\^#]/g, '/').replace(/\\\\|\\[{}P~]|[{}]/gu, (part) => mtextEscapes[part] ?? '');
    return mtextEscapes[token] ?? '';
  });
  return label.replace(/\^ /gu, '^').trim();
}

function textGeometry(record) {
  const paragraph = record.name === 'MTEXT';
  const label = plainDxfText(paragraph ? record.groups.filter(([code]) => code === 3 || code === 1).map(([, value]) => value).join('') :
    String(dxfValue(record, 1) ?? ''), paragraph);
  const align = dxfNumber(record, 72, 0);
  const justify = dxfNumber(record, 73, 0);
  const point = !paragraph && (align || justify) && dxfValue(record, 11) !== undefined ? dxfPoint(record, 11) : dxfPoint(record);
  const height = dxfNumber(record, 40);
  const attachment = dxfNumber(record, 71, 1);
  const horizontal = paragraph ? (attachment - 1) % 3 : align > 2 ? 0 : align;
  const vertical = paragraph ? Math.floor((attachment - 1) / 3) : justify === 3 ? 0 : justify === 2 ? 1 : 2;
  const direction = paragraph && dxfValue(record, 11) !== undefined ? Math.atan2(dxfNumber(record, 21, 0), dxfNumber(record, 11, 1)) :
    dxfRadians(dxfNumber(record, 50, 0));
  return label && height > 0 ? { text: { label, point, height, horizontal, vertical, direction } } : null;
}

export function dxfGeometry(record, vertices) {
  switch (record.name) {
    case 'LINE': {
      const points = [dxfPoint(record), dxfPoint(record, 11)];
      return { commands: [pathCommand('M', ...points[0]), pathCommand('L', ...points[1])], line: true };
    }
    case 'POLYLINE':
      if (dxfNumber(record, 70, 0) & 120) return null;
      return polyline(vertices.map((vertex) => [...dxfPoint(vertex), dxfNumber(vertex, 42, 0)]), Boolean(dxfNumber(record, 70, 0) & 1), record.line);
    case 'LWPOLYLINE':
      return polyline(pointsRead(record), Boolean(dxfNumber(record, 70, 0) & 1), record.line);
    case 'HATCH':
      return solidHatch(record);
    case 'ARC':
    case 'CIRCLE':
    case 'ELLIPSE':
      return ellipticalPath(record);
    case 'SPLINE':
      return spline(record);
    case 'SOLID':
    case 'TRACE': {
      const points = [10, 11, 13, 12].map((code) => dxfPoint(record, code));
      if (!points.every((point) => point.every(Number.isFinite))) return null;
      const commands = points.map((point, i) => pathCommand(i ? 'L' : 'M', ...point));
      return { commands: [...commands, pathCommand('Z')], filled: true };
    }
    case 'TEXT':
    case 'MTEXT':
    case 'ATTRIB':
      return textGeometry(record);
    case 'DIMENSION': {
      const first = dxfPoint(record, 13), second = dxfPoint(record, 14), position = dxfPoint(record);
      return { dimension: { first, second, position, type: dxfNumber(record, 70, 0) & 15,
        angle: dxfRadians(dxfNumber(record, 50, 0)), block: dxfString(record, 2) } };
    }
    default:
      return null;
  }
}
