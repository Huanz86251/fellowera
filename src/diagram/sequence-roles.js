import { ovalPath } from '../shared/ink.js';
import { boxItem } from './model.js';
import { pathCommands } from './paths.js';

const contours = {
  actor: ovalPath(50, 20, 14, 18) + ' M 50 39 L 50 71 M 14 55 L 86 55 M 21 97 L 50 71 L 79 97',
  boundary: ovalPath(62, 50, 29, 33) + ' M 9 19 L 9 81 M 9 50 L 33 50',
  control: 'M 78 30 C 90 56 78 87 50 89 C 23 91 11 73 11 52 C 11 30 25 12 50 12 L 84 12 M 71 3 L 84 12 L 71 21',
  entity: ovalPath(50, 47, 33, 36) + ' M 14 83 L 86 83',
  collections: 'M 26 30 L 26 12 L 90 12 L 90 68 L 75 68 M 12 30 L 75 30 L 75 88 L 12 88 Z M 25 48 L 62 48 M 25 63 L 54 63',
  queue: 'M 19 20 L 80 20 C 100 20 100 80 80 80 L 19 80 C 0 80 0 20 19 20 Z M 80 20 C 61 20 61 80 80 80',
};
const marks = Object.fromEntries(Object.entries(contours).map(([role, contour]) =>
  [role, [{ role: 'outline', commands: pathCommands(contour) }]]));

export const sequenceRoles = ['participant', 'actor', 'boundary', 'control', 'entity', 'database', 'collections', 'queue'];

export function sequenceRoleItem(id, role, x, y, style) {
  const width = role === 'actor' ? 38 : 44;
  const shape = role === 'database' ? 'database' : 'rectangle';
  const item = boxItem(id, 'shape', shape, { x: x - width / 2, y: y - 47, width, height: 40 },
    { ...style, fill: role === 'database' ? style.fill : 'none', weight: 2 });
  return shape === 'database' ? item : { ...item, contours: marks[role] };
}
