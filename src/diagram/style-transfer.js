import { diagramDefaults, textStyle } from './model.js';
import { canUseSurface } from './appearance.js';
import { edgeMarkers, isRelationshipMarker } from './styles.js';

const lettering = new Set(['shape', 'text', 'edge', 'table']);
const outlining = new Set(['shape', 'edge', 'ink', 'table']);

function connectorAppearance(item) {
  if (item.kind !== 'edge') return null;
  const markers = edgeMarkers(item);
  return item.databaseRelation || item.topicBranch || markers.some(isRelationshipMarker) ? null : markers;
}

export function captureDrawingStyle(item, scope = 'full') {
  if (!item) return null;
  const text = lettering.has(item.kind) ? {
    fontSize: item.fontSize ?? (item.kind === 'edge' ? 18 : diagramDefaults.fontSize),
    textColor: item.textColor ?? item.color, bold: false, italic: false, underline: false,
    ...textStyle(item),
  } : null;
  if (scope === 'text') return text ? { text } : null;
  const markers = connectorAppearance(item);
  const pattern = (item.kind === 'shape' && !item.lanePool || item.kind === 'ink' || markers) ? item.strokeStyle ?? 'solid' : undefined;
  const stroke = outlining.has(item.kind) ? { color: item.color, weight: item.weight, pattern } : null;
  return text || stroke ? { text, stroke, markers, fill: item.kind === 'shape' ? item.fill : undefined,
    ...(canUseSurface(item) && { surface: item.surface ?? 'flat' }), ...(markers && { flowLight: Boolean(item.flowLight) }) } : null;
}

function transfer(item, style, scope) {
  const current = captureDrawingStyle(item);
  if (!current) return item;
  const changes = {};
  if (scope === 'full') {
    if (style.stroke && current.stroke) {
      const { color, weight, pattern } = style.stroke;
      if (color !== current.stroke.color) changes.color = color;
      if (weight !== current.stroke.weight) changes.weight = weight;
      if (pattern !== undefined && current.stroke.pattern !== undefined && pattern !== current.stroke.pattern) changes.strokeStyle = pattern;
    }
    if (style.fill !== undefined && current.fill !== undefined && style.fill !== current.fill) changes.fill = style.fill;
    if (style.surface !== undefined && current.surface !== undefined && style.surface !== current.surface)
      changes.surface = style.surface === 'flat' ? undefined : style.surface;
    if (style.markers && current.markers) {
      if (style.flowLight !== current.flowLight) changes.flowLight = style.flowLight;
      if (style.markers[0] !== current.markers[0]) changes.startMarker = style.markers[0];
      if (style.markers[1] !== current.markers[1]) changes.endMarker = style.markers[1];
    }
  }
  if (current.text) {
    const next = style.text ?? current.text;
    const inherited = item.textColor ?? changes.color ?? item.color;
    if (next.textColor !== inherited) changes.textColor = next.textColor;
    for (const key of ['fontSize', 'bold', 'italic', 'underline']) {
      if (next[key] !== current.text[key]) changes[key] = next[key];
    }
  }
  return Object.keys(changes).length ? { ...item, ...changes } : item;
}

export function applyDrawingStyle(objects, picked, style, scope = 'full') {
  if (!picked.size || !style) return { objects, changed: 0 };
  let changed = 0;
  const next = objects.map((item) => {
    if (!picked.has(item.id)) return item;
    const proposal = transfer(item, style, scope);
    if (proposal !== item) changed++;
    return proposal;
  });
  return { objects: changed ? next : objects, changed };
}
