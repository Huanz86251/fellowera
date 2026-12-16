import { arcPathCommands, contourBounds, contourSpans, pathCommand, segmentPoint } from './paths.js';

export const dimensionModes = ['aligned', 'horizontal', 'vertical'];
export const dimensionUnits = ['px', 'mm', 'cm', 'm', 'in', 'ft'];
export const dimensionOffsetLimit = 2400;
export const minAngleRadius = 12;
export const angularMode = 'angular';
export const radialMode = 'radial';
export const seriesMode = 'series';
const seriesAxes = ['horizontal', 'vertical'];
export const ordinateKind = 'ordinate';
const seriesKinds = ['chain', 'baseline', ordinateKind];
export const minSeriesSpacing = 20;
export const maxSeriesSpacing = 240;
export const arcLengthKind = 'arc-length';
const radialKinds = ['diameter', 'radius', arcLengthKind];
const radialPlacements = ['outside', 'inside'];
export const minRadialLeader = 12;
const radialSigns = { diameter: '⌀', radius: 'R', [arcLengthKind]: '⌒' };
export const figureSymbols = radialSigns.diameter + radialSigns[arcLengthKind];
export const figureSymbolRanges = 'U+2300,U+2312';
export const hasFigureSymbols = (value) => [...figureSymbols].some((symbol) => value.includes(symbol));
export const defaultArcRange = Object.freeze([0, 1]);
const turn = 2 * Math.PI;
export const defaultDimensionScale = Object.freeze({ unit: 'px', factor: 1, precision: 1 });
const lengthFormats = Array.from({ length: 5 }, (_, maximumFractionDigits) =>
  new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits }));

export function readDimensionScale(scale) {
  if (scale === undefined) return undefined;
  if (!scale || !dimensionUnits.includes(scale.unit) || !Number.isFinite(scale.factor) || scale.factor < 1e-9 ||
      scale.factor > 1e9 || scale.unit === 'px' && scale.factor !== 1 || !Number.isInteger(scale.precision) ||
      scale.precision < 0 || scale.precision > 4) throw new Error('Invalid drawing scale.');
  const { cadSource } = scale;
  if (cadSource !== undefined && (!cadSource || !Array.isArray(cadSource.origin) || cadSource.origin.length !== 2 ||
      cadSource.origin.some((value) => !Number.isFinite(value) || Math.abs(value) > 2e12) ||
      !Number.isFinite(cadSource.factor) || cadSource.factor < 1e-9 || cadSource.factor > 1e9 ||
      (scale.unit !== 'px' && scale.factor !== cadSource.factor))) {
    throw new Error('Invalid CAD coordinate frame.');
  }
  return { unit: scale.unit, factor: scale.factor, precision: scale.precision,
    ...(cadSource && { cadSource: { origin: cadSource.origin.slice(), factor: cadSource.factor } }) };
}

export function readDimension(dimension) {
  if (dimension === undefined) return undefined;
  if (dimension?.mode === angularMode) {
    const { vertex, radius, reflex, precision, rays } = dimension;
    if (!Array.isArray(vertex) || vertex.length !== 2 || !vertex.every(Number.isFinite) ||
        !Number.isFinite(radius) || radius < minAngleRadius || radius > dimensionOffsetLimit ||
        typeof reflex !== 'boolean' || !Number.isInteger(precision) || precision < 0 || precision > 4 ||
        rays !== undefined && (!Array.isArray(rays) || rays.length !== 2 || !rays.every((ray) =>
          Number.isSafeInteger(ray?.id) && ray.id >= 1 && ['from', 'to'].includes(ray.end)) ||
          rays[0].id === rays[1].id)) throw new Error('Invalid angular dimension.');
    return { mode: angularMode, vertex: vertex.slice(), radius, reflex, precision,
      ...(rays && { rays: rays.map(({ id, end }) => ({ id, end })) }) };
  }
  if (dimension?.mode === radialMode) {
    const { kind, placement, direction, leader, radius, start, sweep, range, source, unavailable } = dimension;
    if (!radialKinds.includes(kind) || !radialPlacements.includes(placement) || !Number.isFinite(direction) ||
        direction < 0 || direction >= 360 || !Number.isFinite(leader) || leader < minRadialLeader ||
        leader > dimensionOffsetLimit || !Number.isFinite(radius) || radius < .01 || radius > 28800 ||
        !Number.isFinite(start) || Math.abs(start) > Math.PI || !Number.isFinite(sweep) ||
        Math.abs(sweep) < 1e-6 || Math.abs(sweep) > turn || kind === arcLengthKind && !isCircularArc(dimension) ||
        range !== undefined && (kind !== arcLengthKind || !validArcRange(range)) ||
        source !== undefined && (!Number.isSafeInteger(source) || source < 1) ||
        unavailable !== undefined && (typeof unavailable !== 'boolean' || source === undefined))
      throw new Error('Invalid radial dimension.');
    return { mode: radialMode, kind, placement, direction, leader, radius, start, sweep, ...(range && { range: range.slice() }),
      ...(source !== undefined && { source }), ...(unavailable && { unavailable }) };
  }
  if (dimension?.mode === seriesMode) {
    const { kind, axis, offset, spacing, between, datum } = dimension;
    const ordinate = kind === ordinateKind;
    if (!seriesKinds.includes(kind) || (!seriesAxes.includes(axis) && !(ordinate && axis === 'both')) ||
        !Number.isFinite(offset) || Math.abs(offset) > dimensionOffsetLimit ||
        !Number.isFinite(spacing) || spacing < minSeriesSpacing || spacing > maxSeriesSpacing ||
        !Array.isArray(between) || (!ordinate && !between.length) ||
        (ordinate && (!Number.isSafeInteger(datum) || datum < 0 || datum >= between.length + 2))) {
      throw new Error('Invalid dimension series.');
    }
    return { mode: seriesMode, kind, axis, offset, spacing, between, ...(ordinate && { datum }) };
  }
  if (!dimension || !dimensionModes.includes(dimension.mode) || !Number.isFinite(dimension.offset) ||
      Math.abs(dimension.offset) > dimensionOffsetLimit) throw new Error('Invalid dimension line.');
  return { mode: dimension.mode, offset: dimension.offset };
}

function shifted([x, y], [dx, dy], length) {
  return [x + dx * length, y + dy * length];
}

function dimensionDelta(first, last, mode) {
  return [mode === 'vertical' ? 0 : last[0] - first[0], mode === 'horizontal' ? 0 : last[1] - first[1]];
}

export function dimensionSpan(first, last, mode) {
  return Math.hypot(...dimensionDelta(first, last, mode));
}

export function dimensionLayout([first, last], { mode, offset }, weight = 1) {
  const [dx, dy] = dimensionDelta(first, last, mode);
  const span = Math.hypot(dx, dy);
  const direction = span ? [dx / span, dy / span] : mode === 'vertical' ? [0, 1] : [1, 0];
  const normal = mode === 'horizontal' ? [0, -1] : mode === 'vertical' ? [1, 0] : [direction[1], -direction[0]];
  const project = ([x, y]) => x * normal[0] + y * normal[1];
  const extreme = (offset < 0 ? Math.min : Math.max)(project(first), project(last));
  const side = offset < 0 ? -1 : 1;
  const anchors = [first, last];
  const points = anchors.map((point) => shifted(point, normal, extreme + offset - project(point)));
  const witness = anchors.map((point, index) => {
    const length = Math.abs(extreme + offset - project(point));
    return [shifted(point, normal, side * Math.min(4, length)), shifted(points[index], normal, side * 5)];
  });
  const arrow = Math.max(6, Math.min(13, weight * 3.5));
  const arrows = points.map((point, index) => {
    const inward = index ? -1 : 1;
    const base = shifted(point, direction, inward * (span < arrow * 2 ? -arrow : arrow));
    return [shifted(base, normal, -arrow * .34), point, shifted(base, normal, arrow * .34)];
  });
  const center = [(points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2];
  return { span, points, normal, side, center, lines: [...witness, points, ...arrows] };
}

export function dimensionEnds(item) {
  return item.dimension?.mode === seriesMode ? [item.from, ...item.dimension.between, item.to] : [item.from, item.to];
}

export function dimensionSeriesLayout(anchors, { kind, axis, offset, spacing }, weight) {
  const index = axis === 'horizontal' ? 0 : 1;
  const side = offset < 0 ? -1 : 1;
  const project = (point) => index === 0 ? -point[1] : point[0];
  const extreme = side < 0 ? Math.min : Math.max;
  const row = extreme(...anchors.map(project)) + offset;
  const datum = anchors[0];
  const baseline = kind === 'baseline';
  const order = baseline ? anchors.slice(1).sort((a, b) => Math.abs(a[index] - datum[index]) - Math.abs(b[index] - datum[index])) :
    anchors.slice().sort((a, b) => a[index] - b[index]).slice(1);
  const guides = new Map();
  const first = baseline ? datum : anchors.reduce((a, b) => a[index] <= b[index] ? a : b);
  const spans = order.map((last, index) => {
    const start = baseline || index === 0 ? first : order[index - 1];
    const line = row + (baseline ? index * spacing * side : 0);
    const layout = dimensionLayout([start, last], { mode: axis, offset: line - extreme(project(start), project(last)) }, weight);
    for (const [at, anchor] of [start, last].entries()) guides.set(anchor, layout.lines[at]);
    return layout;
  });
  return { guides: [...guides.values()], spans };
}

export function dimensionLabel(span, scale = defaultDimensionScale) {
  return lengthFormats[scale.precision].format(span * scale.factor) + ' ' + scale.unit;
}

function ordinateAxes(axis) {
  return axis === 'both' ? seriesAxes : [axis];
}

function ordinateOffset(point, datum, horizontal) {
  return horizontal ? point[0] - datum[0] : datum[1] - point[1];
}

export function ordinateSpan(anchors, { axis, datum }) {
  return Math.max(...ordinateAxes(axis).flatMap((direction) =>
    anchors.map((point) => Math.abs(ordinateOffset(point, anchors[datum], direction === 'horizontal')))));
}

function signedReading(symbol, value, { unit, factor, precision }) {
  const magnitude = lengthFormats[precision].format(Math.abs(value) * factor);
  const sign = Number(magnitude) ? (value < 0 ? '-' : '+') : '';
  return symbol + ' ' + sign + magnitude + ' ' + unit;
}

function spacedOrdinateCenters(entries) {
  // Remove the required gaps, then merge overlapping runs around their mean.
  const runs = [];
  const shifts = [];
  const center = ({ sum, first, last }) => sum / (last - first);
  let shift = 0;
  for (const [index, { position, radius }] of entries.entries()) {
    if (index) shift += entries[index - 1].radius + radius + 8;
    shifts.push(shift);
    runs.push({ first: index, last: index + 1, sum: position - shift });
    while (runs.length > 1) {
      const previous = runs.at(-2);
      const current = runs.at(-1);
      if (center(previous) <= center(current)) break;
      previous.last = current.last;
      previous.sum += current.sum;
      runs.pop();
    }
  }
  return runs.flatMap((run) => shifts.slice(run.first, run.last).map((offset) => center(run) + offset));
}

export function ordinateLayout(anchors, { axis, datum, offset }, frame, labelMetrics, scale = defaultDimensionScale) {
  const side = offset < 0 ? -1 : 1;
  const padding = Math.max(20, Math.abs(offset));
  const bounds = { ...frame };
  const directions = ordinateAxes(axis);
  return directions.flatMap((direction) => {
    const horizontal = direction === 'horizontal';
    const component = horizontal ? 0 : 1;
    const outward = horizontal ? -side : side;
    const normal = horizontal ? [0, outward] : [outward, 0];
    const boundary = horizontal ? (side > 0 ? bounds.top : bounds.bottom) : (side > 0 ? bounds.right : bounds.left);
    const rail = boundary + outward * padding;
    const pair = (position, across) => horizontal ? [position, across] : [across, position];
    const entries = anchors.map((point, index) => {
      const origin = index === datum;
      const value = signedReading(horizontal ? 'X' : 'Y', ordinateOffset(point, anchors[datum], horizontal), scale);
      const { width, height } = labelMetrics(value, origin);
      return { point, index, origin, value, width, position: point[component], radius: (horizontal ? width : height) / 2 };
    }).sort((a, b) => a.position - b.position);
    const centers = spacedOrdinateCenters(entries);
    return entries.map((entry, index) => {
      const center = pair(centers[index], rail);
      const bends = Math.abs(centers[index] - entry.position) < .001 ? [] : [pair(entry.position, rail - 12 * outward)];
      if (horizontal && directions.length === 2) {
        bounds.left = Math.min(bounds.left, center[0] - entry.width / 2);
        bounds.right = Math.max(bounds.right, center[0] + entry.width / 2);
      }
      return { center, normal, origin: entry.origin, value: entry.value, index: entry.index, axis: direction,
        points: [entry.point, ...bends, center] };
    });
  });
}

const delta = ([x, y], [u, v]) => [x - u, y - v];
const cross = ([x, y], [u, v]) => x * v - y * u;
const dot = ([x, y], [u, v]) => x * u + y * v;
const magnitude = (vector) => Math.hypot(...vector);
const anglePoint = (center, angle, radius) => shifted(center, [Math.cos(angle), Math.sin(angle)], radius);
const wrapTurn = (angle) => ((angle % turn) + turn) % turn;
export const radialDirection = ([x, y]) => (wrapTurn(Math.atan2(-y, x)) / turn * 360) % 360;

function tangentCircle([from, first, second, to]) {
  const normal = ([x, y]) => [-y, x];
  const u = normal(delta(first, from)), v = normal(delta(to, second));
  const determinant = cross(u, v);
  if (Math.abs(determinant) < magnitude(u) * magnitude(v) * 1e-8 || !determinant) return null;
  return shifted(from, u, cross(delta(to, from), v) / determinant);
}

function circleThrough(from, middle, to) {
  const [x, y] = delta(middle, from), [u, v] = delta(to, from);
  const area = 2 * (x * v - y * u);
  if (!area) return null;
  const first = x * x + y * y, last = u * u + v * v;
  return [from[0] + (v * first - y * last) / area, from[1] + (x * last - u * first) / area];
}

const circleSamples = [.125, .25, .375, .5, .625, .75, .875, 1];

function arcOnCircle(center, curves, samples) {
  if (!center?.every(Number.isFinite)) return null;
  const first = delta(curves[0][0], center);
  const radius = magnitude(first);
  if (radius < .01 || radius > 28800) return null;
  const tolerance = Math.max(.003, radius * .00065);
  if (samples.some((point) => Math.abs(magnitude(delta(point, center)) - radius) > tolerance)) return null;
  let sweep = 0;
  for (const [from, a, b, to] of curves) {
    const p = delta(from, center), q = delta(to, center);
    const step = Math.atan2(cross(p, q), dot(p, q));
    if (Math.abs(step) < 1e-6 || Math.abs(step) > Math.PI / 2 + .006 || step * sweep < 0) return null;
    if ([[p, delta(a, from)], [q, delta(to, b)]].some(([r, t]) => Math.abs(dot(r, t)) > radius * magnitude(t) * .006))
      return null;
    sweep += step;
  }
  const absolute = Math.abs(sweep);
  const gap = magnitude(delta(curves[0][0], curves.at(-1)[3]));
  const complete = Math.abs(absolute - turn) <= 1e-7 && gap <= Math.max(1e-8, radius * 1e-7);
  if (!complete && absolute > turn) return null;
  return { center, radius, start: Math.atan2(first[1], first[0]),
    sweep: complete ? Math.sign(sweep) * turn : sweep };
}

export function circularGeometry(item) {
  if (item?.kind !== 'shape' || item.groupFrame || item.lanePool) return null;
  const { x, y, width, height, contours } = item;
  if (!contours) {
    if (item.shape !== 'ellipse' || Math.abs(width - height) > .002) return null;
    return { center: [x + width / 2, y + height / 2], radius: (width + height) / 4, start: 0, sweep: turn };
  }
  if (contours.length !== 1) return null;
  const { commands } = contours[0];
  const segments = commands.slice(1, commands.at(-1).type === 'Z' ? -1 : undefined);
  if (!segments.length || segments.length > 24 || segments.some(({ type }) => type !== 'C')) return null;
  const curves = Array.from(contourSpans(contours)).slice(0, segments.length).map(({ vertices }) =>
    vertices.map(([u, v]) => [x + width * u / 100, y + height * v / 100]));
  const first = curves[0][0];
  const samples = curves.flatMap((curve) => circleSamples.map((t) => segmentPoint(curve, t)));
  const longest = curves.reduce((a, b) => magnitude(delta(a[3], a[0])) >= magnitude(delta(b[3], b[0])) ? a : b);
  const exact = arcOnCircle(tangentCircle(longest), curves, samples);
  if (exact) return exact;
  const farthest = samples.reduce((a, b) => magnitude(delta(a, first)) >= magnitude(delta(b, first)) ? a : b);
  const chord = delta(farthest, first);
  const farSide = samples.reduce((a, b) => Math.abs(cross(chord, delta(a, first))) >= Math.abs(cross(chord, delta(b, first))) ? a : b);
  return arcOnCircle(circleThrough(first, farSide, farthest), curves, samples);
}

export function radialStart({ center, radius, start }) {
  return anglePoint(center, start, radius);
}

export function isCircularArc({ sweep }) {
  return Math.abs(sweep) < turn;
}

export function validArcRange(range) {
  return Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
    range[0] >= 0 && range[1] <= 1 && range[1] > range[0];
}

function withinArc(angle, { start, sweep }) {
  const offset = wrapTurn(Math.sign(sweep) * (angle - start));
  return offset >= turn - 1e-8 || offset <= Math.abs(sweep) + 1e-8;
}

function nearestArcAngle(angle, basis) {
  if (withinArc(angle, basis)) return angle;
  const { start, sweep } = basis;
  return Math.cos(angle - start) >= Math.cos(angle - start - sweep) ? start : start + sweep;
}

function measuredArc({ start, sweep }, { range = defaultArcRange }) {
  const [from, to] = range;
  return { start: start + sweep * from, sweep: sweep * (to - from) };
}

export function radialSpan(basis, dimension) {
  if (dimension.kind === arcLengthKind) return basis.radius * Math.abs(measuredArc(basis, dimension).sweep);
  return basis.radius * (dimension.kind === 'diameter' ? 2 : 1);
}

export function radialLabel(basis, dimension, scale) {
  return radialSigns[dimension.kind] + dimensionLabel(radialSpan(basis, dimension), scale);
}

function arcLengthPosition(basis, dimension) {
  const { start, sweep } = measuredArc(basis, dimension);
  const middle = start + sweep / 2;
  const normal = [Math.cos(middle), Math.sin(middle)];
  const radialOffset = dimension.placement === 'outside' ? dimension.leader : -Math.min(dimension.leader, basis.radius * .8);
  return { start, sweep, normal, radialOffset };
}

export function movedArcLengthMark(basis, dimension, dx, dy) {
  const { normal, radialOffset } = arcLengthPosition(basis, dimension);
  const offset = radialOffset + dot([dx, dy], normal);
  const placement = offset < 0 ? 'inside' : 'outside';
  const limit = placement === 'inside' ? Math.min(dimensionOffsetLimit, basis.radius * .8) : dimensionOffsetLimit;
  const leader = Math.max(minRadialLeader, Math.min(limit, Math.abs(offset)));
  return placement === dimension.placement && leader === dimension.leader ? dimension : { ...dimension, placement, leader };
}

function arcLengthLayout(basis, dimension, weight, double) {
  const { center, radius } = basis;
  const { start, sweep, normal, radialOffset } = arcLengthPosition(basis, dimension);
  const rulerRadius = radius + radialOffset;
  const angles = [start, start + sweep];
  const points = angles.map((angle) => anglePoint(center, angle, rulerRadius));
  const sourceEnds = angles.map((angle) => anglePoint(center, angle, radius));
  const side = Math.sign(radialOffset);
  const guides = angles.map((angle, index) => [sourceEnds[index],
    anglePoint(center, angle, rulerRadius + side * Math.min(4, rulerRadius * .3))]);
  const head = Math.min(12, weight * 3.5, rulerRadius * .32, Math.abs(sweep) * rulerRadius / 3.25);
  const arrows = head >= 1.5 ? curvedArrows(points, start, sweep, head) : [];
  const separation = Math.min(weight * .38, rulerRadius * .4);
  const radii = double ? [rulerRadius - separation, rulerRadius + separation] : [rulerRadius];
  return { anchor: shifted(center, normal, rulerRadius), labelNormal: normal.map((value) => value * side), points, sourceEnds,
    guides, arrows, arcs: radii.map((r) => dimensionArc(center, r, start, sweep)) };
}

export function radialLayout(basis, dimension, weight, double = false) {
  const { kind, placement, direction, leader } = dimension;
  if (kind === arcLengthKind) return arcLengthLayout(basis, dimension, weight, double);
  const { center, radius } = basis;
  const angle = nearestArcAngle(-direction * Math.PI / 180, basis);
  const normal = [Math.cos(angle), Math.sin(angle)], tangent = [-normal[1], normal[0]];
  const tip = shifted(center, normal, radius);
  const diameter = kind === 'diameter';
  const outside = placement === 'outside';
  const other = diameter ? shifted(center, normal, -radius) : center;
  const anchor = outside ? shifted(tip, normal, leader) : segmentPoint([tip, other], .5);
  const points = outside ? [tip, anchor] : [other, tip];
  const head = Math.max(3, Math.min(12, weight * 3.5, radius * .45));
  const arrowAt = (point, length) => {
    const base = shifted(point, normal, length);
    return [shifted(base, tangent, -head * .34), point, shifted(base, tangent, head * .34)];
  };
  const arrows = [arrowAt(tip, outside ? head : -head)];
  if (!outside && diameter && withinArc(angle + Math.PI, basis)) arrows.push(arrowAt(other, head));
  const above = tangent[1] <= 0 ? tangent : tangent.map((value) => -value);
  return { anchor, points, tip, labelNormal: outside ? normal : above, arrows };
}

export function radialOutline(basis) {
  const { center, radius, start, sweep } = basis;
  const commands = [pathCommand('M', ...radialStart(basis)), ...arcPathCommands(center, [radius, 0], [0, radius], start, sweep)];
  const [left, top, right, bottom] = contourBounds([{ commands }]);
  return { d: commands.map(({ type, values }) => type + ' ' + values.join(' ')).join(' '),
    bounds: { left, top, right, bottom } };
}

export function angularJunction(segments) {
  const [first, second] = segments;
  const directions = segments.map(([start, end]) => delta(end, start));
  const lengths = directions.map(magnitude);
  if (lengths.some((length) => length < .01)) return null;
  const tolerance = Math.min(4, Math.min(...lengths) * .15);
  let nearest;
  for (const a of [0, 1]) for (const b of [0, 1]) {
    const gap = magnitude(delta(first[a], second[b]));
    if (gap <= tolerance && (!nearest || gap < nearest.gap)) nearest = { a, b, gap };
  }
  if (nearest) {
    const { a, b } = nearest;
    return { vertex: segmentPoint([first[a], second[b]], .5), positions: [a, b], directions, attachedAtEnds: true };
  }
  const determinant = cross(...directions);
  if (Math.abs(determinant) < lengths[0] * lengths[1] * 1e-8) return null;
  const between = delta(second[0], first[0]);
  const positions = [cross(between, directions[1]) / determinant, cross(between, directions[0]) / determinant];
  if (positions.some((position) => position < -1e-8 || position > 1 + 1e-8)) return null;
  return { vertex: segmentPoint(first, positions[0]), positions, directions, attachedAtEnds: false };
}

export function angularBasis(junction, sides) {
  const { vertex, positions, directions, attachedAtEnds } = junction;
  const vectors = directions.map((vector, index) => {
    const length = magnitude(vector);
    const toward = sides[index] === 'to' ? 1 : -1;
    const distance = Math.abs((toward === 1 ? 1 : 0) - positions[index]) * length;
    return { length: distance, unit: vector.map((value) => value * toward / length) };
  });
  if (vectors.some(({ length }) => length < .01)) return null;
  const alternate = attachedAtEnds ? -1 : vectors.findIndex(({ length }, index) => magnitude(directions[index]) - length >= .01);
  return { vertex, lengths: vectors.map(({ length }) => length),
    ends: vectors.map(({ unit }) => shifted(vertex, unit, 1)), alternate };
}

export function angleReading({ vertex, ends }, reflex) {
  const [first, second] = ends.map((point) => delta(point, vertex));
  if (magnitude(first) < 1e-6 || magnitude(second) < 1e-6) return null;
  const start = Math.atan2(first[1], first[0]);
  const minor = Math.atan2(cross(first, second), dot(first, second));
  const sweep = reflex ? minor - (minor < 0 ? -1 : 1) * Math.PI * 2 : minor;
  const middle = start + sweep / 2;
  return { start, sweep, normal: [Math.cos(middle), Math.sin(middle)] };
}

function dimensionArc(vertex, radius, start, sweep) {
  const begin = anglePoint(vertex, start, radius);
  const commands = [pathCommand('M', ...begin), ...arcPathCommands(vertex, [radius, 0], [0, radius], start, sweep)];
  const sampled = [begin];
  for (const { values } of commands.slice(1)) {
    const vertices = [sampled.at(-1), values.slice(0, 2), values.slice(2, 4), values.slice(4, 6)];
    const pieces = radius > 240 ? 24 : 12;
    for (let i = 1; i <= pieces; i++) sampled.push(segmentPoint(vertices, i / pieces));
  }
  return { commands, sampled };
}

function curvedArrows(points, start, sweep, head) {
  if (Math.abs(sweep) >= turn - .01) return [];
  return [start, start + sweep].map((angle, index) => {
    const direction = Math.sign(sweep) * (index ? -1 : 1);
    const tip = points[index];
    const base = shifted(tip, [-Math.sin(angle), Math.cos(angle)], direction * head);
    const normal = [Math.cos(angle), Math.sin(angle)];
    return [shifted(base, normal, head * .32), tip, shifted(base, normal, -head * .32)];
  });
}

export function angularLayout(basis, { radius, reflex, precision }, weight, double = false) {
  const reading = angleReading(basis, reflex);
  if (!reading) return null;
  const { vertex } = basis;
  const { start, sweep, normal } = reading;
  const end = start + sweep;
  const points = [start, end].map((angle) => anglePoint(vertex, angle, radius));
  const center = shifted(vertex, normal, radius);
  const guides = [start, end].map((angle) => [vertex, anglePoint(vertex, angle, radius + 4)]);
  const head = Math.max(5, Math.min(12, weight * 3.5, radius * .32));
  const arrows = Math.abs(sweep) * radius > head * 3 ? curvedArrows(points, start, sweep, head) : [];
  const radii = double ? [radius - weight * .38, radius + weight * .38] : [radius];
  const arcs = radii.map((value) => dimensionArc(vertex, value, start, sweep));
  const degrees = Math.abs(sweep) * 180 / Math.PI;
  return { vertex, points, center, normal, guides, arrows, arcs, degrees,
    label: lengthFormats[precision].format(degrees) + '°' };
}
