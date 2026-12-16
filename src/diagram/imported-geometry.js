import { affineBounds, affinePoint } from '../pdf/affine.js';
import { shapesById } from './catalog.js';
import { clamp } from './model.js';

export function importedBox([left, top, right, bottom], warn, limit = [2400, 1800]) {
  const w = right - left, h = bottom - top;
  if (w > limit[0] || h > limit[1]) warn?.('sizes');
  const width = clamp(w, 16, limit[0]), height = clamp(h, 16, limit[1]);
  return { x: left - Math.max(0, width - w) / 2, y: top - Math.max(0, height - h) / 2, width, height };
}

export const boxCorners = ({ x, y, width, height }) => [x, y, x + width, y + height];

export function fitImportedContour(commands, box, sourceWidth, sourceHeight, role = 'outline') {
  return { role, commands: commands.map(({ type, values }) => ({ type, values: values.map((value, index) =>
    index % 2 ? (value - box.y) * 100 / sourceHeight : (value - box.x) * 100 / sourceWidth) })) };
}

export function importedOutline(shape, original, matrix, warn) {
  const bounds = affineBounds(matrix, boxCorners(original));
  const box = importedBox(bounds, warn);
  const contours = shapesById.get(shape).parts.map(({ role, commands }) => {
    const transformed = commands.map(({ type, values }) => {
      const points = [];
      for (let index = 0; index < values.length; index += 2) {
        points.push(...affinePoint(matrix, [original.x + values[index] * original.width / 100,
          original.y + values[index + 1] * original.height / 100]));
      }
      return { type, values: points };
    });
    return fitImportedContour(transformed, box, Math.max(16, bounds[2] - bounds[0]),
      Math.max(16, bounds[3] - bounds[1]), role);
  });
  return { ...box, contours };
}

export const drawingSampleIndex = (index, count, limit) => Math.round(index * (count - 1) / (limit - 1));

export function sampleDrawingPath(points, limit, warn) {
  if (points.length <= limit) return points.map((point, index) => ({ point, index }));
  warn('paths');
  return Array.from({ length: limit }, (_, at) => {
    const index = drawingSampleIndex(at, points.length, limit);
    return { point: points[index], index };
  });
}

