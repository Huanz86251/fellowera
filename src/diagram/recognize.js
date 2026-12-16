import { pointBounds } from '../shared/ink.js';
import { segmentPoint } from './paths.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

function toSegment(point, start, end) {
  const leg = subtract(end, start);
  const offset = subtract(point, start);
  const ratio = clamp(dot(leg, offset) / (dot(leg, leg) || 1), 0, 1);
  return Math.hypot(offset[0] - leg[0] * ratio, offset[1] - leg[1] * ratio);
}

function cumulativeLengths(points) {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + distance(points[i - 1], points[i]));
  return cumulative;
}

function samples(points, count = 64) {
  const cumulative = cumulativeLengths(points);
  const length = cumulative.at(-1);
  if (!length) return { length, points: [points[0].slice(0, 2)] };
  const sampled = [];
  let end = 1;
  for (let i = 0; i < count; i++) {
    const at = i * length / (count - 1);
    while (end < points.length - 1 && cumulative[end] < at) end++;
    const [x, y] = points[end - 1];
    const [nextX, nextY] = points[end];
    const ratio = (at - cumulative[end - 1]) / ((cumulative[end] - cumulative[end - 1]) || 1);
    sampled.push([x + (nextX - x) * ratio, y + (nextY - y) * ratio]);
  }
  return { length, points: sampled };
}

const templates = {
  rectangle: [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]],
  ellipse: Array.from({ length: 37 }, (_, i) => [.5 + .5 * Math.cos(i * Math.PI / 18), .5 + .5 * Math.sin(i * Math.PI / 18)]),
  diamond: [[.5, 0], [1, .5], [.5, 1], [0, .5], [.5, 0]],
  triangle: [[.5, 0], [1, 1], [0, 1], [.5, 0]],
};
const outlineTemplates = Object.entries(templates).map(([shape, points]) => ({ shape, points: samples(points).points }));

function matchOutline(points, candidates) {
  // Compare distance in both directions so a partial outline cannot match a whole shape.
  function error(from, to) {
    return from.reduce((sum, point) => {
      let nearest = Infinity;
      for (let i = 1; i < to.length; i++) nearest = Math.min(nearest, toSegment(point, to[i - 1], to[i]));
      return sum + nearest ** 2;
    }, 0) / from.length;
  }
  return candidates.map(({ shape, points: ideal }) => ({ shape, error: Math.sqrt((error(points, ideal) + error(ideal, points)) / 2) }))
    .sort((a, b) => a.error - b.error)[0];
}

function outlineFrame(points, angle = 0) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const rotated = points.map(([x, y]) => [x * cosine - y * sine, x * sine + y * cosine]);
  const { left, top, right, bottom } = pointBounds(rotated);
  const width = right - left;
  const height = bottom - top;
  const outline = rotated.map(([x, y]) => [(x - left) / width, (y - top) / height]);
  const closed = [...outline, outline[0]];
  const area = Math.abs(outline.reduce((sum, point, i) => sum + cross(point, closed[i + 1]), 0)) / 2;
  // A box has sustained runs along its sides. An ellipse only becomes tangent briefly.
  const runs = [0, 0, 0, 0];
  for (let i = 0; i < outline.length - 3; i++) {
    const [x, y] = outline[i];
    const [nextX, nextY] = outline[i + 3];
    const dx = Math.abs(nextX - x);
    const dy = Math.abs(nextY - y);
    if (dy < dx * .37) {
      if (Math.max(y, nextY) < .19) runs[0] += dx / 3;
      if (Math.min(y, nextY) > .81) runs[2] += dx / 3;
    }
    if (dx < dy * .37) {
      if (Math.max(x, nextX) < .19) runs[3] += dy / 3;
      if (Math.min(x, nextX) > .81) runs[1] += dy / 3;
    }
  }
  const center = [(left + right) / 2, (top + bottom) / 2];
  return { closed, area, runs, width, height, x: center[0] * cosine + center[1] * sine - width / 2,
    y: -center[0] * sine + center[1] * cosine - height / 2 };
}

function recognizedBox(frame) {
  const { x, y, width, height } = frame;
  if (Math.abs(width - height) > Math.max(width, height) * .13) return { kind: 'shape', shape: 'rectangle', x, y, width, height };
  const side = (width + height) / 2;
  return { kind: 'shape', shape: 'rectangle', x: x + (width - side) / 2, y: y + (height - side) / 2, width: side, height: side };
}

function recognizeOutline(points, gap, scale) {
  const base = outlineFrame(points);
  const rectangular = outlineTemplates.filter(({ shape }) => shape === 'rectangle');
  const frames = [base, ...[-.3, -.19, -.1, .1, .19, .3].map((angle) => outlineFrame(points, angle))];
  let closestBox;
  for (const frame of frames) {
    const activeSides = frame.runs.filter((length) => length > .29).length;
    if (frame.area < .83 || activeSides < 3 || Math.min(...frame.runs) < .15) continue;
    const { error } = matchOutline(frame.closed, rectangular);
    if (error < .099 && (!closestBox || error < closestBox.error)) closestBox = { frame, error };
  }
  if (closestBox) return recognizedBox(closestBox.frame);
  if (gap > .24 || base.area < .36 || base.area > 1.07) return null;
  const { shape, error } = matchOutline(base.closed, outlineTemplates);
  if (shape === 'rectangle' && error < .076 && base.area > .78) return recognizedBox(base);
  if (shape === 'ellipse' && (error >= .046 || base.area < .64 || base.area > .84)) return null;
  if (shape === 'rectangle' || error >= .078 || Math.min(base.width, base.height) * scale < 15) return null;
  return { kind: 'shape', shape, x: base.x, y: base.y, width: base.width, height: base.height };
}

function recognizeRound(traces, scale) {
  const points = traces.flat();
  const { left, top, right, bottom } = pointBounds(points);
  const span = Math.hypot(right - left, bottom - top);
  if (Math.min(right - left, bottom - top) * scale < 16 || !span) return null;
  const center = points.reduce(([x, y], [u, v]) => [x + u / points.length, y + v / points.length], [0, 0]);
  const normalized = traces.map((trace) => trace.map(([x, y]) => [(x - center[0]) / span, (y - center[1]) / span]));
  // Fit a circle before testing angular coverage. Missing ink should not shrink its box.
  let xx = 0, xy = 0, yy = 0, xLength = 0, yLength = 0;
  for (const [x, y] of normalized.flat()) {
    const radiusSquared = x * x + y * y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xLength += x * radiusSquared;
    yLength += y * radiusSquared;
  }
  const determinant = xx * yy - xy * xy;
  if (determinant <= xx * yy * .06) return null;
  const rx = (yy * xLength - xy * yLength) / (2 * determinant);
  const ry = (xx * yLength - xy * xLength) / (2 * determinant);
  const radii = normalized.flatMap((trace) => trace.map(([x, y]) => Math.hypot(x - rx, y - ry)));
  const radius = radii.reduce((sum, length) => sum + length, 0) / radii.length;
  if (radius < .24 || radius > .59) return null;
  const errors = radii.map((value) => Math.abs(value / radius - 1));
  if (Math.max(...errors) > .14 || Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length) > .05) return null;

  const turn = Math.PI * 2;
  const bins = 48;
  const covered = new Set();
  for (const trace of normalized) {
    const angles = trace.map(([x, y]) => Math.atan2(y - ry, x - rx));
    let net = 0, travel = 0;
    for (let index = 1; index < angles.length; index++) {
      const start = angles[index - 1];
      const step = (angles[index] - start + 3 * Math.PI) % turn - Math.PI;
      if (Math.abs(step) > .48) return null;
      const sections = Math.max(1, Math.ceil(Math.abs(step) * bins / turn));
      for (let part = 0; part <= sections; part++) {
        covered.add(Math.floor(((start + part / sections * step + turn) % turn) * bins / turn));
      }
      net += step;
      travel += Math.abs(step);
    }
    if (Math.abs(net) < Math.max(.32, travel * .87) || travel > turn * 1.16) return null;
  }
  if (covered.size < (traces.length === 1 ? 38 : 40)) return null;
  const side = 2 * radius * span;
  return { kind: 'shape', shape: 'ellipse', x: center[0] + rx * span - side / 2,
    y: center[1] + ry * span - side / 2, width: side, height: side };
}

function simplify(points, tolerance) {
  const kept = new Set([0, points.length - 1]);
  const remaining = [[0, points.length - 1]];
  while (remaining.length) {
    const [start, end] = remaining.pop();
    let farthest = tolerance;
    let picked;
    for (let i = start + 1; i < end; i++) {
      const error = toSegment(points[i], points[start], points[end]);
      if (error > farthest) { farthest = error; picked = i; }
    }
    if (picked !== undefined) {
      kept.add(picked);
      remaining.push([start, picked], [picked, end]);
    }
  }
  return points.filter((_, i) => kept.has(i));
}

export function straighten(start, end) {
  const span = distance(start, end);
  if (Math.abs(end[0] - start[0]) < span * .18) {
    const x = (start[0] + end[0]) / 2;
    return [[x, start[1]], [x, end[1]]];
  }
  if (Math.abs(end[1] - start[1]) < span * .18) {
    const y = (start[1] + end[1]) / 2;
    return [[start[0], y], [end[0], y]];
  }
  return [start, end];
}

function arrowGesture(vertices) {
  if (vertices.length !== 5) return null;
  const [start, tip, firstWing, repeatTip, secondWing] = vertices;
  const shaft = subtract(tip, start);
  const length = distance(start, tip);
  if (distance(tip, repeatTip) > length * .1) return null;
  const wings = [firstWing, secondWing].map((point) => subtract(tip, point));
  if (wings.some((wing) => {
    const size = Math.hypot(...wing);
    const cosine = dot(shaft, wing) / (size * length);
    return size < length * .075 || size > length * .45 || cosine < .38 || cosine > .96;
  })) return null;
  return cross(shaft, wings[0]) * cross(shaft, wings[1]) < 0 ? { kind: 'edge', ends: straighten(start, tip), arrow: true } : null;
}

function distributedTurn(points) {
  // Compare wide chords so small pointer jitter does not look like a change of curvature.
  const legs = Array.from({ length: 10 }, (_, i) => subtract(points[Math.round((i + 1) * (points.length - 1) / 10)],
    points[Math.round(i * (points.length - 1) / 10)]));
  const turns = legs.slice(1).map((leg, index) => Math.atan2(cross(legs[index], leg), dot(legs[index], leg)));
  const total = turns.reduce((sum, angle) => sum + angle, 0);
  const amount = Math.abs(total);
  const signed = turns.map((angle) => Math.sign(total) * angle);
  const backwards = signed.reduce((sum, angle) => sum + Math.max(0, -angle), 0);
  return amount >= .55 && amount <= 3.2 && backwards <= .16 + .13 * amount &&
    signed.every((angle, index) => Math.max(0, angle) + Math.max(0, signed[index + 1] ?? 0) < .22 + .59 * amount);
}

function fittedArcControls(points, parameters) {
  // With normalized endpoints [0,0] and [1,0], solve only the two inner Bernstein coefficients.
  let aa = 0, ab = 0, bb = 0;
  let ax = 0, ay = 0, bx = 0, by = 0;
  for (let index = 1; index < points.length - 1; index++) {
    const t = parameters[index], s = 1 - t;
    const a = 3 * s * s * t, b = 3 * s * t * t;
    const [x, y] = points[index];
    const along = x - t ** 3;
    aa += a * a; ab += a * b; bb += b * b;
    ax += a * along; ay += a * y;
    bx += b * along; by += b * y;
  }
  const determinant = aa * bb - ab * ab;
  if (!(determinant > 1e-10)) return null;
  return [[(bb * ax - ab * bx) / determinant, (bb * ay - ab * by) / determinant],
    [(aa * bx - ab * ax) / determinant, (aa * by - ab * ay) / determinant]];
}

function arcParameters(curve, count) {
  const steps = 2 * (count - 1);
  const lengths = cumulativeLengths(Array.from({ length: steps + 1 }, (_, index) => segmentPoint(curve, index / steps)));
  let end = 1;
  return Array.from({ length: count }, (_, index) => {
    const at = lengths.at(-1) * (index / (count - 1));
    while (end < steps && lengths[end] < at) end++;
    const fraction = (at - lengths[end - 1]) / (lengths[end] - lengths[end - 1] || 1);
    return (end - 1 + fraction) / steps;
  });
}

function oneBend(curve, side) {
  const [first, middle, last] = curve.slice(1).map((point, index) => subtract(point, curve[index]));
  // The tangent's cross product with its derivative is quadratic, so its only possible internal minimum is known.
  const start = -side * cross(first, middle), end = -side * cross(middle, last);
  if (start < 0 || end < 0) return false;
  const mixed = -side * cross(first, last);
  const linear = mixed - 2 * start, quadratic = start - mixed + end;
  if (quadratic <= 0) return true;
  const turning = -linear / (2 * quadratic);
  return !(turning > 0 && turning < 1) || start + turning * (linear + turning * quadratic) >= 0;
}

function recognizeArc(raw, points, length, scale) {
  if (raw.length < 7) return null;
  const start = raw[0].slice(0, 2), end = raw.at(-1).slice(0, 2);
  const chord = distance(start, end);
  const pixels = chord * scale;
  if (pixels < 20 || chord < .45 * length) return null;
  const axis = subtract(end, start).map((coordinate) => coordinate / chord);
  const local = points.map((point) => {
    const offset = subtract(point, start);
    return [dot(axis, offset) / chord, cross(axis, offset) / chord];
  });
  const farthest = local.reduce((value, [, y]) => Math.abs(y) > Math.abs(value) ? y : value, 0);
  const side = Math.sign(farthest);
  if (Math.abs(farthest) < Math.max(.07, 4.5 / pixels) ||
      local.some(([, y]) => side * y < -Math.max(.032, 2.5 / pixels)) || !distributedTurn(local)) return null;

  let parameters = local.map((_, index) => index / (local.length - 1));
  let curve;
  // Refine a single cubic's parameter spacing with a fixed amount of work.
  for (let fit = 0; fit < 4; fit++) {
    const controls = fittedArcControls(local, parameters);
    if (!controls?.flat().every(Number.isFinite)) return null;
    curve = [[0, 0], ...controls, [1, 0]];
    parameters = arcParameters(curve, local.length);
  }
  if (curve[1][1] * side <= 0 || curve[2][1] * side <= 0 || !oneBend(curve, side)) return null;
  const errors = local.map((point, index) => distance(point, segmentPoint(curve, parameters[index])));
  if (Math.max(...errors) > Math.max(.052, 5.5 / pixels) ||
      Math.sqrt(errors.reduce((sum, error) => sum + error ** 2, 0) / errors.length) > Math.max(.024, 2.5 / pixels)) return null;
  const [x, y] = axis;
  return { kind: 'arc', vertices: [start, ...curve.slice(1, -1).map(([along, across]) => [
    start[0] + chord * (x * along - y * across), start[1] + chord * (y * along + x * across),
  ]), end] };
}

export function recognizeStroke(raw, scale = 1) {
  if (raw.length < 3) return raw.length === 2 && distance(raw[0], raw[1]) * scale > 12
    ? { kind: 'edge', ends: straighten(raw[0].slice(0, 2), raw[1].slice(0, 2)) } : null;
  const { points, length } = samples(raw);
  const start = points[0];
  const end = points.at(-1);
  const { left, top, right, bottom } = pointBounds(points);
  const width = right - left;
  const height = bottom - top;
  const span = Math.hypot(width, height);
  if (span * scale < 12) return null;
  const gap = distance(start, end) / span;
  if (Math.min(width, height) * scale >= 15 && length > span * 1.65) {
    const outline = gap <= .49 ? recognizeOutline(points, gap, scale) : null;
    if (outline) return outline;
    const circle = recognizeRound([points], scale);
    if (circle || gap <= .29) return circle;
  }
  const vertices = simplify(points, Math.max(2.2 / scale, span * .035));
  if (vertices.length <= 2 && distance(start, end) / length > .73) return { kind: 'edge', ends: straighten(start, end) };
  const arrow = arrowGesture(vertices);
  if (arrow) return arrow;
  if (vertices.length === 3) {
    const corner = vertices[1];
    const first = subtract(corner, start);
    const second = subtract(end, corner);
    const firstLength = Math.hypot(...first);
    const secondLength = Math.hypot(...second);
    if (Math.min(firstLength, secondLength) * scale < 8) return null;
    if (first[0] > 0 && second[0] > 0 && first[1] > .32 * firstLength && second[1] < -.35 * secondLength &&
        secondLength > firstLength * 1.22 && secondLength < firstLength * 4.3) {
      return { kind: 'check', points: vertices.map(([x, y]) => [x, y, .5]) };
    }
    const horizontal = Math.abs(first[1]) < firstLength * .29 && Math.abs(second[0]) < secondLength * .29;
    const vertical = Math.abs(first[0]) < firstLength * .29 && Math.abs(second[1]) < secondLength * .29;
    if (horizontal || vertical) return { kind: 'edge', ends: [start, end], elbow: horizontal ? 'horizontal' : 'vertical' };
  }
  return recognizeArc(raw, points, length, scale);
}

export function recognizeStrokeGroup(strokes, scale = 1) {
  if (strokes.length < 2 || strokes.length > 4 || strokes.some((stroke) => stroke.length < 2)) return null;
  const { left, top, right, bottom } = pointBounds(strokes.flat());
  const span = Math.hypot(right - left, bottom - top);
  const join = Math.min(20 / scale, span * .18);

  if (strokes.length <= 3) {
    const [shaft, ...heads] = strokes.map((stroke) => samples(stroke).points);
    const stem = simplify(shaft, Math.max(2.5 / scale, span * .04));
    if (stem.length === 2 && distance(...stem) * scale >= 22) {
      for (const [start, tip] of [stem, stem.slice().reverse()]) {
        if (heads.length === 1) {
          const wing = simplify(heads[0], Math.max(2 / scale, span * .018));
          if (wing.length === 3 && distance(wing[1], tip) <= join) {
            const arrow = arrowGesture([start, tip, wing[0], tip, wing[2]]);
            if (arrow) return arrow;
          }
        } else {
          const wings = heads.map((head) => simplify(head, Math.max(2 / scale, span * .018)))
            .map((head) => distance(head[0], tip) <= distance(head.at(-1), tip) ? head : head.slice().reverse());
          if (wings.every((wing) => wing.length === 2 && distance(wing[0], tip) <= join)) {
            const arrow = arrowGesture([start, tip, wings[0][1], tip, wings[1][1]]);
            if (arrow) return arrow;
          }
        }
      }
    }
  }

  const circle = recognizeRound(strokes.map((stroke) => samples(stroke, 40).points), scale);
  if (circle) return circle;

  const closingGap = Math.min(44 / scale, span * .49);
  function follow(chain, remaining) {
    if (!remaining.length) {
      if (distance(chain[0], chain.at(-1)) > closingGap) return null;
      const result = recognizeStroke(chain, scale);
      return result?.kind === 'shape' ? result : null;
    }
    for (const [index, stroke] of remaining.entries()) {
      for (const direction of [stroke, stroke.slice().reverse()]) {
        if (distance(chain.at(-1), direction[0]) > join) continue;
        const result = follow([...chain, ...direction], remaining.filter((_, i) => i !== index));
        if (result) return result;
      }
    }
    return null;
  }
  for (const [index, stroke] of strokes.entries()) {
    const rest = strokes.filter((_, i) => i !== index);
    const result = follow(stroke, rest) || follow(stroke.slice().reverse(), rest);
    if (result) return result;
  }
  return null;
}
