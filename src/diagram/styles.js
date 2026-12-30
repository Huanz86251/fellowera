import { linePath, ovalPath } from '../shared/ink.js';

export const strokeStyles = [
  ['solid', '实线', 'Solid'], ['dash', '虚线', 'Dashed'], ['dot', '点线', 'Dotted'],
  ['dash-dot', '点划线', 'Dash-dot'], ['double', '双线', 'Double'],
];

// The last entry in each row is the diagrams.net marker name and fill flag.
export const standardMarkers = [
  ['none', '无', 'None', 'none', 0], ['triangle', '实心三角', 'Filled triangle', 'block', 1],
  ['open', '开口箭头', 'Open chevron', 'open', 0], ['hollow', '空心三角', 'Hollow triangle', 'block', 0],
  ['classic', '凹尾箭头', 'Classic arrow', 'classic', 1], ['diamond', '实心菱形', 'Filled diamond', 'diamond', 1],
  ['hollow-diamond', '空心菱形', 'Hollow diamond', 'diamond', 0], ['circle', '圆头', 'Circle', 'oval', 0],
  ['dot', '实心圆点', 'Dot', 'oval', 1], ['bar', '止线', 'Bar', 'baseDash', 0],
  ['double-open', '双箭镞', 'Double chevron', 'doubleBlock', 0], ['crow', '乌鸦脚', 'Crow’s foot', 'ERmany', 0],
  ['cross', '叉号', 'Cross', 'cross', 0],
];

export const relationshipMarkers = [
  ['er-exact-one', '恰好一个', 'Exactly one', 'ERmandOne', 0],
  ['er-zero-one', '零或一', 'Zero or one', 'ERzeroToOne', 0],
  ['er-one-many', '一个或多个', 'One or more', 'ERoneToMany', 0],
  ['er-zero-many', '零个或多个', 'Zero or more', 'ERzeroToMany', 0],
];

export const markers = [...standardMarkers, ...relationshipMarkers];
export const isRelationshipMarker = (marker) => relationshipMarkers.some(([id]) => id === marker);

export const validStrokeEnds = (ends) => Boolean(ends && ['round', 'butt', 'square'].includes(ends.cap) &&
  ['round', 'miter', 'bevel'].includes(ends.join) && Number.isFinite(ends.limit) && ends.limit >= 1 && ends.limit <= 100);
export const validStrokeStyle = (value) => strokeStyles.some(([id]) => id === value);
export const validMarker = (value) => markers.some(([id]) => id === value);
export const edgeMarkers = (item) => [item.startMarker ?? 'none', item.endMarker ?? (item.arrow ? 'triangle' : 'none')];
// A connector must remain selectable when its last visible decoration is removed.
export const hiddenShaft = item => item.hideShaft === true && Boolean(item.label?.trim() ||
  edgeMarkers(item).some(marker => marker !== 'none'));
// These exchange formats normally paint arrows and the line in the same
// color. Keep the marker visible in third-party editors and remember the
// hidden path while its stroke color is unchanged on reimport.
export function exchangeStroke(item, transparent) {
  if (!hiddenShaft(item)) return { stroke: item.color };
  if (edgeMarkers(item).every(marker => marker === 'none')) return { stroke: transparent };
  return { stroke: item.color, markerOnly: item.color };
}
const dashes = { dash: [3.5, 2.6], dot: [.1, 2.5], 'dash-dot': [3.7, 2.4, .1, 2.4] };
export const dashPattern = (style, weight = 1) => dashes[style]?.map((value) => value * weight);

function unitVector(a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  return length ? [dx / length, dy / length] : [0, 0];
}

export function dropRepeats(points) {
  return points.filter(([x, y], i) => !i || Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) > .001);
}

export function trimStart(points, distance) {
  if (!distance) return points;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (distance < length) {
      const [dx, dy] = unitVector(a, b);
      return [[a[0] + dx * distance, a[1] + dy * distance], ...points.slice(i)];
    }
    distance -= length;
  }
  return points.slice(-1);
}

export function parallelLines(points, offset) {
  const clean = dropRepeats(points);
  const normals = clean.slice(1).map((point, i) => {
    const [dx, dy] = unitVector(clean[i], point);
    return [-dy, dx];
  });
  return [-offset, offset].map((side) => clean.map(([x, y], i) => {
    const previous = normals[Math.max(0, i - 1)] ?? [0, 1];
    const next = normals[Math.min(i, normals.length - 1)] ?? previous;
    const alignment = Math.max(.5, 1 + previous[0] * next[0] + previous[1] * next[1]);
    return [x + (previous[0] + next[0]) * side / alignment, y + (previous[1] + next[1]) * side / alignment];
  }));
}

function relationshipPath(tip, before, span, marker, color, weight) {
  const [dx, dy] = unitVector(before, tip);
  const length = Math.min(Math.max(19, weight * 7), span * .48);
  const at = (along, across = 0) => [tip[0] - length * (dx * along + dy * across),
    tip[1] + length * (-dy * along + dx * across)];
  const many = marker.endsWith('many');
  const optional = marker.startsWith('er-zero');
  const maximum = many ? [at(.09, .42), at(.46), at(.09, -.42)] : [at(.11, .45), at(.11, -.45)];
  let outline = maximum;
  let d = linePath(maximum);
  let trim = 0;
  if (optional) {
    const radius = .20 * length;
    const [x, y] = at(.78);
    outline = [...outline, [x - radius, y - radius], [x + radius, y + radius]];
    // Leave the inside of the optionality circle clear on any background.
    d += ' ' + ovalPath(x, y, radius, radius) + ' ' + linePath([tip, at(.58)]);
    trim = .98 * length;
  } else {
    const minimum = [at(.82, .45), at(.82, -.45)];
    outline = [...outline, ...minimum];
    d += ' ' + linePath(minimum);
  }
  const part = { d, fill: 'none', stroke: color, width: Math.min(weight, length * .23) };
  const join = at(.98);
  const attachment = { point: join, part: optional ? part : { ...part, d: d + ' ' + linePath([tip, join]) } };
  return { part, outline, trim, attachment };
}

export function markerPath(points, marker, color, weight) {
  if (marker === 'none' || points.length < 2) return null;
  const tip = points.at(-1);
  const before = points.findLast((point) => Math.hypot(point[0] - tip[0], point[1] - tip[1]) > .01);
  if (!before) return null;
  const span = Math.hypot(tip[0] - before[0], tip[1] - before[1]);
  if (isRelationshipMarker(marker)) return relationshipPath(tip, before, span, marker, color, weight);
  const length = Math.min(Math.max(10, weight * 4.2), span * .49);
  const [dx, dy] = unitVector(before, tip);
  const width = Math.min(weight, length * .26);
  const at = (along, across) => [tip[0] - length * (dx * along + dy * across), tip[1] + length * (-dy * along + dx * across)];
  const solid = ['triangle', 'classic', 'diamond', 'dot'].includes(marker);
  const closed = ['triangle', 'classic', 'diamond', 'hollow-diamond', 'hollow', 'circle', 'dot'].includes(marker);
  let outline;
  let trim = closed ? length * .94 : 0;
  if (marker === 'circle' || marker === 'dot') {
    const radius = length * .40;
    const [x, y] = at(.43, 0);
    outline = [[x - radius, y - radius], [x + radius, y + radius]];
    return { part: { d: ovalPath(x, y, radius, radius), fill: solid ? color : 'none', stroke: solid ? 'none' : color, width },
      outline, trim: length * .80 };
  }
  if (marker === 'diamond' || marker === 'hollow-diamond') outline = [tip, at(.54, .39), at(1, 0), at(.54, -.39)];
  else if (marker === 'classic') outline = [tip, at(1, .46), at(.76, 0), at(1, -.46)];
  else if (marker === 'bar') outline = [at(.07, .57), at(.07, -.57)];
  else if (marker === 'crow') outline = [at(0, .54), at(.88, 0), at(0, -.54)];
  else outline = [at(1, .47), tip, at(1, -.47)];
  if (marker === 'classic') trim = length * .75;
  let d = linePath(outline) + (closed ? ' Z' : '');
  if (marker === 'cross') {
    outline = [at(.08, .48), at(.92, -.48), at(.08, -.48), at(.92, .48)];
    d = linePath(outline.slice(0, 2)) + ' ' + linePath(outline.slice(2));
  }
  if (marker === 'double-open') {
    const rear = [at(1.46, .47), at(.46, 0), at(1.46, -.47)];
    d += ' ' + linePath(rear);
    outline.push(...rear);
  }
  return { part: { d, fill: solid ? color : 'none', stroke: solid ? 'none' : color, width }, outline, trim };
}
