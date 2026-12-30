import { ovalPath } from '../shared/ink.js';
import { shapesById } from './catalog.js';
import { dropRepeats, edgeMarkers, hiddenShaft, trimStart } from './styles.js';

export const surfaces = [
  ['flat', '纯色', 'Flat color'],
  ['metal', '金属', 'Metallic'],
  ['jelly', '半透明胶质', 'Translucent jelly'],
];

const materials = new Map([
  ['metal', { fill: '#aebdce', opacity: 1, stops: [
    [0, '#f7fbff', .15], [.21, '#9aa9ba', .44], [.43, '#f1f6fb', .19],
    [.48, '#ffffff', .13], [.55, '#8d9bae', .42], [.79, '#d2dbe6', .25], [1, '#a1aebe', .35],
  ] }],
  ['jelly', { fill: '#60d2c5', opacity: .72, stops: [
    [0, '#f1fffd', .18], [.19, '#efffff', .1], [.36, '#b1f5ed', .29],
    [.72, '#48d8c5', .42], [1, '#36a99e', .38],
  ] }],
]);

function rgb(color) {
  return color.slice(1).match(/../g).map((value) => parseInt(value, 16));
}

function tint(color, base, amount) {
  const tone = rgb(base);
  return '#' + rgb(color).map((value, i) => Math.round(value * (1 - amount) + tone[i] * amount).toString(16).padStart(2, '0')).join('');
}

export function canUseSurface(item) {
  return item?.kind === 'shape' && !item.lanePool &&
    (item.contours ?? shapesById.get(item.shape)?.parts ?? []).some(({ role }) => role !== 'detail');
}

export function surfaceFields(item) {
  if (item.surface === undefined || item.surface === 'flat') return {};
  if (!materials.has(item.surface) || !canUseSurface(item)) throw new Error('Invalid diagram surface.');
  return { surface: item.surface };
}

export function changeSurface(item, surface, defaultFill) {
  if (surface === 'flat') return { surface: undefined };
  const previous = materials.get(item.surface)?.fill ?? defaultFill;
  const fill = item.fill === previous || item.fill === 'none' ? materials.get(surface).fill : item.fill;
  return { surface, fill };
}

export function surfaceGradient(surface, fill, top = 0, bottom = 1) {
  const material = materials.get(surface);
  if (!material || fill === 'none') return null;
  return { top, bottom, opacity: material.opacity, stops: material.stops.map(([offset, color, blend]) =>
    [offset, tint(color, fill ?? material.fill, blend)]) };
}

const directedMarkers = new Set(['triangle', 'open', 'hollow', 'classic', 'double-open']);
export function canUseFlowLight(item) {
  return item?.kind === 'edge' && !item.dimension && !hiddenShaft(item) && directedMarkers.has(edgeMarkers(item)[1]);
}

export function arrowLight(item, shaft) {
  if (!item.flowLight || !canUseFlowLight(item)) return null;
  const length = shaft.slice(1).reduce((sum, point, i) =>
    sum + Math.hypot(point[0] - shaft[i][0], point[1] - shaft[i][1]), 0);
  if (length <= item.weight * 3) return null;
  const inset = Math.min(item.weight * 1.6, length * .075);
  const points = dropRepeats(trimStart(trimStart(shaft, inset).slice().reverse(), inset).slice().reverse());
  const midpoint = trimStart(points, (length - 2 * inset) / 2)[0];
  return { points, midpoint, radius: Math.max(2.5, item.weight * .83),
    color: tint('#83eeff', item.color, .23), core: '#f2ffff',
    duration: Math.round(Math.min(4200, Math.max(2100, length * 7))) };
}

export function staticArrowLight({ midpoint: [x, y], radius, color, core }) {
  return [
    { d: ovalPath(x, y, radius * 1.35, radius * 1.35), fill: color, stroke: 'none', width: 0 },
    { d: ovalPath(x, y, radius * .63, radius * .63), fill: core, stroke: 'none', width: 0 },
  ];
}
