import { clamp } from './model.js';
import { sourceIssue } from './source-xml.js';

const colors = new Map([
  ['black', '#1d1d1d'], ['blue', '#4465e9'], ['green', '#099268'], ['grey', '#9fa8b2'], ['light-blue', '#4ba1f1'],
  ['light-green', '#4cb05e'], ['light-red', '#f87777'], ['light-violet', '#e085f4'], ['orange', '#e16919'],
  ['red', '#e03131'], ['violet', '#ae3ec9'], ['yellow', '#f1ac4b'], ['white', '#ffffff'],
]);
const strokeSizes = { s: 2, m: 3.5, l: 5, xl: 10 };
const textSizes = {
  text: { s: 18, m: 24, l: 36, xl: 44 },
  arrow: { s: 18, m: 20, l: 24, xl: 28 },
  geo: { s: 18, m: 22, l: 26, xl: 32 },
};
const markerNames = new Map([
  ['none', 'none'], ['arrow', 'open'], ['triangle', 'hollow'], ['diamond', 'hollow-diamond'],
  ['dot', 'circle'], ['pipe', 'bar'], ['bar', 'bar'],
]);
const seenEmphasis = ['bold', 'italic', 'underline'];
const tint = (hex, amount) => '#' + hex.slice(1).match(/../g).map((part) =>
  Math.round(255 - (255 - parseInt(part, 16)) * amount).toString(16).padStart(2, '0')).join('');

export function tldrawMarker(name, warn) {
  if (markerNames.has(name)) return markerNames.get(name);
  warn('markers');
  return 'open';
}

export function tldrawLabel(props, warn) {
  if (typeof props.richText !== 'object' || !props.richText) {
    return { label: limitedLabel(typeof props.text === 'string' ? props.text : '', warn), emphasis: {} };
  }
  const chunks = [], variants = new Map();
  function collect(node, depth) {
    if (!node || typeof node !== 'object') return;
    if (depth > 32) throw sourceIssue('complex');
    if (node.type === 'text' && typeof node.text === 'string') {
      chunks.push(node.text);
      const marks = Array.isArray(node.marks) ? node.marks.map((mark) => mark?.type) : [];
      for (const mark of marks) if (!seenEmphasis.includes(mark)) warn('labels');
      for (const style of seenEmphasis) {
        const flag = marks.includes(style) ? 1 : 2;
        variants.set(style, (variants.get(style) ?? 0) | flag);
      }
    } else if (node.type === 'hardBreak') chunks.push('\n');
    else if (Array.isArray(node.content)) {
      if (node.type && !['doc', 'paragraph'].includes(node.type)) warn('labels');
      node.content.forEach((child, index) => {
        if (index && node.type === 'doc') chunks.push('\n');
        collect(child, depth + 1);
      });
    }
  }
  collect(props.richText, 0);
  const emphasis = {};
  for (const [name, state] of variants) {
    if (state === 1) emphasis[name] = true;
    if (state === 3) warn('labels');
  }
  return { label: limitedLabel(chunks.join(''), warn), emphasis };
}

function limitedLabel(text, warn) {
  const plain = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  if (plain.length <= 160) return plain;
  warn('labels');
  return plain.slice(0, 159).replace(/[\ud800-\udbff]$/, '') + '…';
}

export function tldrawStyle(source, emphasis, warn) {
  const { type, props, opacity } = source;
  function colorName(name) {
    if (colors.has(name)) return colors.get(name);
    if (name != null) warn('appearance');
    return colors.get('black');
  }
  const scale = Number.isFinite(props.scale) ? Math.abs(props.scale) : 1;
  const rawColor = colorName(props.color);
  const alpha = Number.isFinite(opacity) ? clamp(opacity, 0, 1) : 1;
  const fill = props.fill;
  if (alpha < 1 || fill === 'pattern' || fill === 'lined' || fill === 'fill' ||
      type === 'geo' && props.dash === 'draw' || type === 'highlight') warn('appearance');
  const textColor = colorName(props.labelColor ?? (type === 'text' || type === 'arrow' ? props.color : 'black'));
  const sizes = textSizes[type] ?? textSizes.geo;
  const size = Object.hasOwn(sizes, props.size) ? props.size : 'm';
  return {
    color: tint(rawColor, type === 'highlight' ? alpha * .45 : alpha),
    fill: type === 'note' ? tint(rawColor, alpha * .27) : !fill || fill === 'none' ? 'none' :
      fill === 'semi' ? '#fcfffe' : tint(rawColor, alpha * (fill === 'solid' ? 1 : .22)),
    textColor: tint(textColor, alpha), weight: clamp((strokeSizes[size] + (type === 'draw' ? 1 : 0)) * scale, 1, 16),
    strokeStyle: props.dash === 'dashed' ? 'dash' : props.dash === 'dotted' ? 'dot' : 'solid',
    fontSize: clamp(sizes[size] * scale, 10, 72),
    ...emphasis,
  };
}

