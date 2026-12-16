import { getStroke } from 'perfect-freehand';

export function pointBounds(points, padding = 0) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { left: left - padding, top: top - padding, right: right + padding, bottom: bottom + padding };
}

export function linePath(points) {
  return 'M ' + points.map(([x, y]) => Math.round(x * 100) / 100 + ' ' + Math.round(y * 100) / 100).join(' L ');
}

export function ovalPath(x, y, rx, ry) {
  const k = .5522847498;
  const p = (x, y) => x.toFixed(2) + ' ' + y.toFixed(2);
  return 'M ' + p(x + rx, y) +
    ' C ' + p(x + rx, y + k * ry) + ' ' + p(x + k * rx, y + ry) + ' ' + p(x, y + ry) +
    ' C ' + p(x - k * rx, y + ry) + ' ' + p(x - rx, y + k * ry) + ' ' + p(x - rx, y) +
    ' C ' + p(x - rx, y - k * ry) + ' ' + p(x - k * rx, y - ry) + ' ' + p(x, y - ry) +
    ' C ' + p(x + k * rx, y - ry) + ' ' + p(x + rx, y - k * ry) + ' ' + p(x + rx, y) + ' Z';
}

function smoothOutline(outline) {
  const pair = ([x, y]) => x.toFixed(2) + ' ' + y.toFixed(2);
  const blend = (a, b, amount) => [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount];
  const start = blend(outline[outline.length - 1], outline[0], .5);
  const curves = outline.map((point, index) => {
    const previous = outline[(index + outline.length - 1) % outline.length];
    const next = outline[(index + 1) % outline.length];
    const from = blend(previous, point, .5);
    const to = blend(point, next, .5);
    // Cubic control points preserve the midpoint curve in Canvas, SVG and PDF.
    return 'C ' + pair(blend(from, point, 2 / 3)) + ' ' + pair(blend(to, point, 2 / 3)) + ' ' + pair(to);
  });
  return 'M ' + pair(start) + ' ' + curves.join(' ') + ' Z';
}

function sampleStroke(points, spacing) {
  const samples = [points[0]];
  const distances = points.slice(1).map(([x, y], index) => Math.hypot(x - points[index][0], y - points[index][1]));
  const length = distances.reduce((sum, value) => sum + value, 0);
  const stepSize = Math.max(spacing, length / 3000);
  for (let i = 1; i < points.length; i += 1) {
    const [x, y, pressure] = points[i - 1];
    const [nextX, nextY, nextPressure] = points[i];
    // Intermediate samples keep sparse strokes visible between tapered ends.
    const steps = Math.ceil(distances[i - 1] / stepSize);
    for (let step = 1; step < steps; step += 1) {
      const fraction = step / steps;
      samples.push([x + (nextX - x) * fraction, y + (nextY - y) * fraction, pressure + (nextPressure - pressure) * fraction]);
    }
    samples.push(points[i]);
  }
  return { samples, length };
}

export function inkStroke(points, { width, polished, pen = false, complete = true }) {
  if (polished) {
    const { samples, length } = sampleStroke(points, width * .6);
    const taper = length > width * 2 ? Math.min(width * 2.4, length * .28) : 0;
    const outline = getStroke(samples, {
      size: width, thinning: .58, smoothing: .56, streamline: .38, simulatePressure: !pen, last: complete,
      start: { taper: taper * .35 }, end: { taper: complete ? taper : 0 },
    });
    return { path: smoothOutline(outline), filled: true, bounds: pointBounds(outline) };
  }
  const radius = width / 2;
  const bounds = pointBounds(points, radius);
  if (points.length === 1) {
    const [[x, y]] = points;
    return { path: ovalPath(x, y, radius, radius), filled: true, bounds };
  }
  return { path: linePath(points), filled: false, bounds };
}
