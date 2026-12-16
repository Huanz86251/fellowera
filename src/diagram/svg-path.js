import { arcPathCommands, maxContourCommands, pathCommand, quadraticPathCommand } from './paths.js';
import { sourceIssue } from './source-xml.js';

export const svgNumber = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?)(?:[eE][-+]?\\d+)?';
const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function svgArc(from, to, [width, height, rotation, large, sweep]) {
  if (from[0] === to[0] && from[1] === to[1]) return [];
  let rx = Math.abs(width), ry = Math.abs(height);
  if (rx < 1e-9 || ry < 1e-9) return [pathCommand('L', ...to)];
  const angle = (rotation % 360) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
  const x = cos * dx + sin * dy, y = -sin * dx + cos * dy;
  const radius = Math.max(1, Math.hypot(x / rx, y / ry));
  rx *= radius;
  ry *= radius;
  const nx = x / rx, ny = y / ry;
  const square = nx * nx + ny * ny;
  const sign = large === sweep ? -1 : 1;
  const offset = square ? sign * Math.sqrt(Math.max(0, (1 - square) / square)) : 0;
  const cx = ny * rx * offset, cy = -nx * ry * offset;
  const center = [(from[0] + to[0]) / 2 + cos * cx - sin * cy, (from[1] + to[1]) / 2 + sin * cx + cos * cy];
  const start = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let arc = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - start;
  if (sweep && arc < 0) arc += Math.PI * 2;
  if (!sweep && arc > 0) arc -= Math.PI * 2;
  const curves = arcPathCommands(center, [cos * rx, sin * rx], [-sin * ry, cos * ry], start, arc);
  curves.at(-1).values.splice(4, 2, ...to);
  return curves;
}

export function readSvgPath(source) {
  const number = new RegExp(svgNumber, 'y');
  const separator = /[\t\r\n ,]*/y;
  let index = 0, symbol, previous, position = [0, 0], start = position, control;
  const commands = [];
  const invalid = () => { throw sourceIssue('svgPath'); };
  function space() {
    separator.lastIndex = index;
    index += separator.exec(source)[0].length;
  }
  function value(flag) {
    space();
    if (flag) {
      const character = source[index++];
      if (character !== '0' && character !== '1') invalid();
      return Number(character);
    }
    number.lastIndex = index;
    const token = number.exec(source);
    const result = Number(token?.[0]);
    if (!token || !Number.isFinite(result) || Math.abs(result) > 1e9) invalid();
    index = number.lastIndex;
    return result;
  }
  for (;;) {
    space();
    if (index >= source.length) break;
    if (/[a-z]/i.test(source[index])) symbol = source[index++];
    const type = symbol?.toUpperCase();
    if (!Object.hasOwn(arity, type) || !commands.length && type !== 'M') invalid();
    const args = Array.from({ length: arity[type] }, (_, i) => value(type === 'A' && (i === 3 || i === 4)));
    const relative = symbol !== type;
    const at = (x, y) => relative ? [position[0] + x, position[1] + y] : [x, y];
    const reflect = (types) => types.includes(previous) ? position.map((coordinate, i) => 2 * coordinate - control[i]) : position;
    let to = args.length > 1 ? at(...args.slice(-2)) : position;
    if (type === 'Z') {
      commands.push(pathCommand('Z'));
      to = start;
      symbol = undefined;
    } else if (type === 'M') {
      start = to;
      commands.push(pathCommand('M', ...to));
      symbol = relative ? 'l' : 'L';
    } else if ('LHV'.includes(type)) {
      if (type === 'H') to = [args[0] + (relative ? position[0] : 0), position[1]];
      if (type === 'V') to = [position[0], args[0] + (relative ? position[1] : 0)];
      commands.push(pathCommand('L', ...to));
    } else if (type === 'C' || type === 'S') {
      const first = type === 'S' ? reflect('CS') : at(args[0], args[1]);
      control = at(...args.slice(-4, -2));
      commands.push(pathCommand('C', ...first, ...control, ...to));
    } else if (type === 'Q' || type === 'T') {
      control = type === 'T' ? reflect('QT') : at(args[0], args[1]);
      commands.push(quadraticPathCommand(position, control, to));
    } else commands.push(...svgArc(position, to, args));
    position = to;
    previous = type;
    if (commands.length > maxContourCommands) throw sourceIssue('svgPathSize');
  }
  if (commands.some(({ values }) => values.some((coordinate) => !Number.isFinite(coordinate)))) invalid();
  return commands;
}
