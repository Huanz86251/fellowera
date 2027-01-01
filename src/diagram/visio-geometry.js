import { affinePoint, composeAffine } from '../pdf/affine.js';
import { arcPathCommands, maxContourCommands, maxContourParts, pathCommand as command, projectPathCommands,
  quadraticPathCommand, readContours } from './paths.js';
import { clamp } from './model.js';

export const visioPixels = 96;
export const visioPageMatrix = [visioPixels, 0, 0, -visioPixels, 0, 0];
export const cellValue = (cells, key) => cells.get(key)?.attrs.v;
export function visioNumber(value, fallback = 0) {
  return value?.trim() && Number.isFinite(Number(value)) ? Number(value) : fallback;
}
export const numberCell = (cells, key, fallback) => visioNumber(cellValue(cells, key), fallback);

export function booleanCell(cells, key, fallback = false) {
  const value = cellValue(cells, key)?.trim().toLowerCase();
  if (value === 'true' || value === 'false') return value === 'true';
  return Boolean(visioNumber(value, fallback));
}

export function visioTransform(cells) {
  const width = numberCell(cells, 'width', 1);
  const height = numberCell(cells, 'height', 0.7);
  const pinX = numberCell(cells, 'pinx', width / 2);
  const pinY = numberCell(cells, 'piny', height / 2);
  const localX = numberCell(cells, 'locpinx', width / 2);
  const localY = numberCell(cells, 'locpiny', height / 2);
  const angle = numberCell(cells, 'angle');
  const flipX = booleanCell(cells, 'flipx') ? -1 : 1;
  const flipY = booleanCell(cells, 'flipy') ? -1 : 1;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [a, b, c, d] = [cos * flipX, sin * flipX, -sin * flipY, cos * flipY];
  return { width, height, angle, matrix: [a, b, c, d, pinX - a * localX - c * localY, pinY - b * localX - d * localY] };
}

const turn = Math.PI * 2;
const positiveAngle = (value) => (value % turn + turn) % turn;
const closeTo = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7;
const commandEnd = ({ values }) => values.slice(-2);

function throughArc(from, via, end, angle, ratio) {
  if (!(ratio > 0.0001 && ratio < 10_000)) return [];
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const project = ([x, y]) => [cos * x + sin * y, (-sin * x + cos * y) * ratio];
  const unproject = ([x, y]) => [cos * x - sin * y / ratio, sin * x + cos * y / ratio];
  const start = project(from);
  const mid = project(via).map((value, i) => value - start[i]);
  const finish = project(end).map((value, i) => value - start[i]);
  const [bx, by] = mid;
  const [cx, cy] = finish;
  const divisor = 2 * (bx * cy - by * cx);
  if (Math.abs(divisor) < 1e-10) return [];
  const b = bx * bx + by * by;
  const c = cx * cx + cy * cy;
  const [dx, dy] = [(b * cy - c * by) / divisor, (bx * c - cx * b) / divisor];
  const radius = Math.hypot(dx, dy);
  const first = Math.atan2(-dy, -dx);
  const middle = positiveAngle(Math.atan2(by - dy, bx - dx) - first);
  const last = positiveAngle(Math.atan2(cy - dy, cx - dx) - first);
  const sweep = middle <= last ? last : last - turn;
  const center = unproject([start[0] + dx, start[1] + dy]);
  return arcPathCommands(center, unproject([radius, 0]), unproject([0, radius]), first, sweep);
}

function ellipticalGeometry(center, a, b) {
  const u = a.map((value, i) => value - center[i]);
  const v = b.map((value, i) => value - center[i]);
  return [command('M', ...a), ...arcPathCommands(center, u, v, 0, turn), command('Z')];
}

function rowPoint(row, first, second, relative, info) {
  const scale = (name, axis) => relative ? info[axis] : row.own.has(name) ? 1 : info['scale' + axis];
  return [numberCell(row.cells, first) * scale(first, 'width'), numberCell(row.cells, second) * scale(second, 'height')];
}

function polyline(row, shape) {
  const formula = row.cells.get('a')?.attrs.f ?? '';
  const encoded = /^POLYLINE\(([^()]*)\)$/i.exec(formula.trim())?.[1];
  if (!encoded || encoded.length > maxContourCommands * 50) return [];
  const fields = encoded.split(',').map((value) => value.trim());
  if (fields.length > maxContourCommands * 2 + 2 || fields.some((value) => !value || !Number.isFinite(Number(value)))) return [];
  const [xType, yType, ...points] = fields.map(Number);
  if (![xType, yType].every((value) => value === 0 || value === 1) || points.length % 2) return [];
  const route = [];
  for (let i = 0; i < points.length; i += 2) {
    route.push(command('L', points[i] * (xType === 0 ? shape.width : 1), points[i + 1] * (yType === 0 ? shape.height : 1)));
  }
  return route;
}

function geometryPath(section, info, warn) {
  if (booleanCell(section.cells, 'noshow')) return null;
  const noFill = booleanCell(section.cells, 'nofill');
  const noLine = booleanCell(section.cells, 'noline');
  if (noFill && noLine) return null;
  const role = noFill ? 'detail' : noLine ? 'fill' : 'outline';
  const commands = [];
  let last = [0, 0];
  for (const row of section.rows.values()) {
    if (commands.length > maxContourCommands) { warn('paths'); return null; }
    const raw = row.kind?.toLowerCase() ?? '';
    const absolute = !raw.startsWith('rel');
    const kind = absolute ? raw : raw.slice(3);
    const at = (x, y) => rowPoint(row, x, y, !absolute, info);
    const target = at('x', 'y');
    if (kind === 'moveto') { commands.push(command('M', ...target)); last = target; continue; }
    if (kind === 'ellipse') {
      commands.push(...ellipticalGeometry(target, at('a', 'b'), at('c', 'd')));
      last = target;
      continue;
    }
    if (!commands.length) commands.push(command('M', ...last));
    if (kind === 'lineto') commands.push(command('L', ...target));
    else if (kind === 'cubbezto') commands.push(command('C', ...at('a', 'b'), ...at('c', 'd'), ...target));
    else if (kind === 'quadbezto') commands.push(quadraticPathCommand(last, at('a', 'b'), target));
    else if (kind === 'ellipticalarcto' || kind === 'arcto') {
      let through = at('a', 'b');
      if (kind === 'arcto') {
        const [dx, dy] = [target[0] - last[0], target[1] - last[1]];
        const distance = Math.hypot(dx, dy) || 1;
        const height = numberCell(row.cells, 'a');
        through = [(last[0] + target[0]) / 2 - dy * height / distance, (last[1] + target[1]) / 2 + dx * height / distance];
      }
      const curve = throughArc(last, through, target, numberCell(row.cells, 'c'), numberCell(row.cells, 'd', 1));
      commands.push(...(curve.length ? curve : [command('L', ...target)]));
    } else if (kind === 'polylineto') {
      const points = polyline(row, info);
      if (!points.length) warn('paths');
      commands.push(...points, command('L', ...target));
    } else if (kind === 'close') commands.push(command('Z'));
    else if (kind && kind !== 'infiniteline') {
      warn('paths');
      if (row.cells.has('x') && row.cells.has('y')) commands.push(command('L', ...target));
    }
    last = target;
  }
  if (commands.length > maxContourCommands) { warn('paths'); return null; }
  return commands.length > 1 ? { role, commands } : null;
}

export function sourceGeometry(sections, info, warn) {
  const parts = [];
  const matrix = info.composed;
  let available = maxContourCommands;
  for (const section of sections) {
    if (parts.length >= maxContourParts) { warn('paths'); break; }
    const part = geometryPath(section, info, warn);
    if (!part) continue;
    if (part.commands.length > available) { warn('paths'); continue; }
    available -= part.commands.length;
    parts.push({ ...part, commands: projectPathCommands(part.commands, matrix) });
  }
  return parts;
}

export function editableBox(info, paths, warn) {
  const box = [[0, 0], [0, info.height], [info.width, info.height], [info.width, 0]].map((p) => affinePoint(info.composed, p));
  for (const { commands } of paths) for (const entry of commands) {
    const end = commandEnd(entry);
    if (end.length) box.push(end);
  }
  const xs = box.map(([x]) => x), ys = box.map(([, y]) => y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const w = Math.max(...xs) - left, h = Math.max(...ys) - top;
  const padX = Math.max(0, 16 - w) / 2, padY = Math.max(0, 16 - h) / 2;
  if (w > 2400 || h > 1800) warn('sizes');
  const width = clamp(w, 16, 2400), height = clamp(h, 16, 1800);
  const x = left - padX, y = top - padY;
  let contours;
  if (paths.length) {
    const calculate = (value, i) => {
      const ratio = i % 2 ? (value - y) / (h + 2 * padY || 1) : (value - x) / (w + 2 * padX || 1);
      return Math.round(ratio * 100_000) / 1000;
    };
    try {
      contours = readContours(paths.map(({ role, commands }) => ({ role, commands: commands.map(({ type, values }) =>
        ({ type, values: values.map(calculate) })) })));
    } catch { warn('paths'); }
  }
  return { x, y, width, height, contours };
}

export function placement(cells, baseCells, outer, parentScale = [1, 1], hasLocalPosition = [true, true]) {
  const info = visioTransform(cells);
  const inherited = visioTransform(baseCells);
  const [sx, sy] = parentScale.map((scale, axis) => hasLocalPosition[axis] ? 1 : scale);
  const matrix = composeAffine(outer, composeAffine([sx, 0, 0, sy, 0, 0], info.matrix));
  return { ...info, composed: matrix, scalewidth: inherited.width ? info.width / inherited.width : 1,
    scaleheight: inherited.height ? info.height / inherited.height : 1 };
}

export function routeKnots(paths, from, to, limit, warn) {
  const first = paths[0]?.commands;
  if (!first) return [];
  const points = [];
  let last = from;
  for (const step of first) {
    const target = commandEnd(step);
    if (target.length === 0) continue;
    if (step.type === 'C') {
      const [ax, ay, bx, by] = step.values;
      for (let i = 1; i < 7; i++) {
        const t = i / 7, s = 1 - t;
        points.push([s ** 3 * last[0] + 3 * s ** 2 * t * ax + 3 * s * t ** 2 * bx + t ** 3 * target[0],
          s ** 3 * last[1] + 3 * s ** 2 * t * ay + 3 * s * t ** 2 * by + t ** 3 * target[1]]);
      }
    }
    if (step.type === 'M' && points.length) break;
    points.push(target);
    last = target;
  }
  const length = points.length;
  if (length > 1 && Math.hypot(points[0][0] - to[0], points[0][1] - to[1]) <
      Math.hypot(points[length - 1][0] - to[0], points[length - 1][1] - to[1])) points.reverse();
  if (points.length && closeTo(points[0], from)) points.shift();
  if (points.length && closeTo(points.at(-1), to)) points.pop();
  if (points.length <= limit) return points;
  warn('paths');
  return Array.from({ length: limit }, (_, i) => points[Math.round(i * (points.length - 1) / (limit - 1))]);
}
