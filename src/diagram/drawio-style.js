import { decodeHTMLStrict } from 'entities/decode';
import { shapesById } from './catalog.js';
import { clamp } from './model.js';
import { nativeImageRotation, readImageFlip, swapImageFlipAxes, wrapImageRotation } from './image-orientation.js';
import { markers } from './styles.js';

export const drawioImageDirections = ['east', 'south', 'west', 'north'];

const byNative = new Map();
for (const shape of shapesById.values()) if (shape.native && !shape.native.includes(';')) byNative.set(shape.native.toLowerCase(), shape.id);

const shapeAliases = new Map([
  ['actor', 'actor'], ['cylinder', 'database'], ['cylinder3', 'database'], ['note', 'note'], ['folder', 'folder'],
  ['swimlane', 'swimlane'], ['mxgraph.flowchart.document', 'document'], ['mxgraph.flowchart.decision', 'diamond'],
  ['mxgraph.flowchart.terminator', 'terminator'], ['mxgraph.flowchart.manual_input', 'manual-input'],
  ['mxgraph.flowchart.data', 'parallelogram'], ['mxgraph.flowchart.database', 'database'], ['mxgraph.basic.star', 'star'],
]);

export function drawioStyle(value) {
  const attributes = Object.create(null);
  if (!value) return attributes;
  const source = value.replace(/(data:image\/[\w.+-]+);base64,/gi, '$1,');
  for (const part of source.split(';')) {
    const equal = part.indexOf('=');
    if (equal > 0) attributes[part.slice(0, equal).trim().toLowerCase()] = part.slice(equal + 1).trim();
    else if (part && !attributes.shape) attributes.shape = part.trim();
  }
  return attributes;
}

export function sourceNumber(value, fallback = 0) {
  return value?.trim() && Number.isFinite(Number(value)) ? Number(value) : fallback;
}

export function drawioImageOrientation(style) {
  const direction = Math.max(0, drawioImageDirections.indexOf(style.direction ?? 'east')) * 90;
  const angle = nativeImageRotation(sourceNumber(style.rotation)) ?? 0;
  const flip = readImageFlip({ horizontal: style.fliph === '1', vertical: style.flipv === '1' });
  return { angle, rotation: wrapImageRotation(direction + angle), flip: swapImageFlipAxes(flip, direction) };
}

export function drawioShape(style) {
  const type = (style.shape ?? 'rectangle').toLowerCase();
  if (type === 'rectangle' && style.rounded === '1') return sourceNumber(style.arcsize) >= 50 ? 'pill' : 'rounded';
  if (type === 'triangle') return style.direction === 'south' ? 'triangle-down' : 'triangle';
  if (type === 'group' || type === 'label' || type === 'text' || type === 'image') return 'rectangle';
  const shape = shapeAliases.get(type) ?? byNative.get(type);
  return shapesById.has(shape) ? shape : null;
}

const namedColors = { black: '#000000', white: '#ffffff', gray: '#808080', red: '#ff0000', blue: '#0000ff',
  green: '#008000', cyan: '#00ffff', purple: '#800080', yellow: '#ffff00', orange: '#ffa500' };

export function drawioColor(value, fallback) {
  const raw = value?.toLowerCase();
  if (raw === 'none' || raw === 'transparent') return 'none';
  if (/^#[0-9a-f]{6}$/.test(raw ?? '')) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw ?? '')) return '#' + [...raw.slice(1)].map((part) => part.repeat(2)).join('');
  return Object.hasOwn(namedColors, raw) ? namedColors[raw] : fallback;
}

export function drawioAppearance(style, warn, { picture = false, shapeFill = false } = {}) {
  const font = sourceNumber(style.fontsize, 12);
  const weight = sourceNumber(style.strokewidth, 1);
  if (font < 10 || font > 72 || weight < 1 || weight > 16) warn('sizes');
  const angle = sourceNumber(style.rotation);
  const fill = drawioColor(style.fillcolor, '#ffffff');
  const ink = drawioColor(style.strokecolor, '#000000');
  const fillOpacity = shapeFill ? sourceNumber(style.fillopacity, 100) : 100;
  const fillSimplified = fill !== 'none' && fillOpacity !== 100 && (fillOpacity !== 0 || ink === 'none');
  if (angle && (!picture || nativeImageRotation(angle) === null) ||
      picture && style.direction && !drawioImageDirections.includes(style.direction) ||
      style.gradientcolor && style.gradientcolor !== 'none' || fillSimplified ||
      style.opacity && style.opacity !== '100' || style.curved === '1' || style.sketch === '1' ||
      !picture && (style.flipv === '1' || style.fliph === '1')) warn('appearance');
  const text = drawioColor(style.fontcolor, '#000000');
  const flags = sourceNumber(style.fontstyle);
  const pattern = style.dashpattern?.split(/\s+/).map(Number) ?? [];
  const strokeStyle = style.shape === 'link' ? 'double' : style.dashed !== '1' ? 'solid' :
    pattern.length > 2 ? 'dash-dot' : pattern[0] <= 1 ? 'dot' : 'dash';
  return { color: ink === 'none' ? fill !== 'none' ? fill : '#ffffff' : ink,
    fill: fillOpacity === 0 ? 'none' : fill, weight: clamp(weight, 1, 16), fontSize: clamp(font, 10, 72),
    textColor: text === 'none' ? '#000000' : text,
    bold: Boolean(flags & 1), italic: Boolean(flags & 2), underline: Boolean(flags & 4), strokeStyle };
}

export function drawioMarker(style, end, warn) {
  const raw = style[end + 'arrow'] ?? (end === 'end' ? 'classic' : 'none');
  const name = raw.replace(/Thin$/, '');
  const fill = style[end + 'fill'] === '0' ? 0 : 1;
  if (name === 'classic' && !fill) return 'hollow';
  const matched = markers.find(([, , , marker, solid]) => marker === name && solid === fill) ??
    markers.find(([, , , marker]) => marker === name);
  if (!matched) warn('markers');
  return matched?.[0] ?? 'open';
}

function labelEntity(full, token) {
  if (token[0] !== '#') return token === 'nbsp' ? ' ' : decodeHTMLStrict(full);
  const hex = token[1]?.toLowerCase() === 'x';
  const point = Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10);
  return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : full;
}

export function drawioPlainText(value, html, onMarkup, { preserveWhitespace = false } = {}) {
  let text = preserveWhitespace ? value ?? '' : value?.trim() ?? '';
  if (html && /[<&]/.test(text)) {
    const markup = /<(?!\/?(?:div|p|br)\b)[a-z/]/i.test(text);
    if (markup) onMarkup?.();
    text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/(<(div|p)\b[^<>]*>)<br\b[^<>]*>(<\/\2>)/gi, '$1$3')
      .replace(/<br\b[^>]*>|<\/(?:div|p|li|tr)>/gi, '\n')
      // A comparison such as "p < 0.05 and n > 30" is text, even next to an HTML tag.
      .replace(/<(?=\/?[a-z]|[!?])(?!div\b|p\b)[^>]*>/gi, '')
      .replace(/(^[ \t]*|[\r\n][ \t]*)?(?:<(?:div|p)\b[^<>]*>)+/gi, (_, boundary, offset) => boundary ?? (offset === 0 ? '' : '\n'))
      .replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z0-9]*);/gi, labelEntity);
    if (!preserveWhitespace) text = text.trim();
  }
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
}

function boldHtmlLabel(value) {
  const source = value?.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '') ?? '';
  let depth = 0;
  let words = false;
  for (const [fragment] of source.matchAll(/<(?=\/?[a-z]|[!?])[^>]*>|[^<]+|</gi)) {
    const tag = /^<(\/?)(?:b|strong)\s*>$/i.exec(fragment);
    if (tag) {
      depth += tag[1] ? -1 : 1;
      if (depth < 0) return false;
    } else if (fragment === '<' || (!fragment.startsWith('<') && drawioPlainText(fragment, true))) {
      if (depth === 0) return false;
      words = true;
    }
  }
  return words && depth === 0;
}

export function drawioLabel(value, style, warn) {
  const bold = style.html === '1' && boldHtmlLabel(value);
  const source = bold ? value.replace(/<\/?(?:b|strong)\s*>/gi, '') : value;
  const text = drawioPlainText(source, style.html === '1', () => warn('labels'));
  return { label: boundedLabel(text, warn), ...(bold && { bold }) };
}

function boundedLabel(text, warn) {
  if (text.length <= 160) return text;
  warn('labels');
  return text.slice(0, 159).replace(/[\ud800-\udbff]$/, '') + '…';
}
