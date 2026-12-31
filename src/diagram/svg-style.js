import { composeAffine } from '../pdf/affine.js';
import { clamp } from './model.js';
import { sourceIssue } from './source-xml.js';
import { svgNumber } from './svg-path.js';

export const identitySvg = [1, 0, 0, 1, 0, 0];
const lengthPart = new RegExp('^(' + svgNumber + ')([a-z%]*)$', 'i');
const physical = { '': 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 4 / 3, pc: 16 };
const bounded = (n) => Number.isFinite(n) && Math.abs(n) < 1e9;

export function svgLength(value, reference, font = 16) {
  const parts = lengthPart.exec(value?.trim() ?? '');
  if (!parts) return undefined;
  const [, amount, unit] = parts;
  const size = Number(amount) * ({ ...physical, '%': reference / 100, em: font, ex: font / 2 }[unit.toLowerCase()] ?? NaN);
  return bounded(size) ? size : undefined;
}

export function svgNumbers(source, limit = 16) {
  const numeric = new RegExp(svgNumber, 'g');
  let position = 0;
  const list = [];
  for (const match of (source ?? '').matchAll(numeric)) {
    if (!/^[\s,]*$/.test(source.slice(position, match.index)) || list.length >= limit || !bounded(Number(match[0]))) {
      throw sourceIssue('svgGeometry');
    }
    list.push(Number(match[0]));
    position = match.index + match[0].length;
  }
  if (!/^[\s,]*$/.test((source ?? '').slice(position))) throw sourceIssue('svgGeometry');
  return list;
}

export function readSvgTransform(value) {
  if (!value || value.trim() === 'none') return identitySvg;
  let position = 0, transform = identitySvg;
  for (const match of value.matchAll(/([a-zA-Z]+)[ \t\r\n]*\(([^()]*)\)/g)) {
    if (!/^[\s,]*$/.test(value.slice(position, match.index))) throw sourceIssue('svgGeometry');
    position = match.index + match[0].length;
    const [, name, args] = match;
    const numbers = svgNumbers(args, 6);
    const [a, b, c] = numbers;
    const length = numbers.length;
    const angle = a * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let next;
    if (name === 'matrix' && length === 6) next = numbers;
    else if (name === 'translate' && (length === 1 || length === 2)) next = [1, 0, 0, 1, a, b ?? 0];
    else if (name === 'scale' && (length === 1 || length === 2)) next = [a, 0, 0, b ?? a, 0, 0];
    else if (name === 'rotate' && (length === 1 || length === 3)) {
      const x = b ?? 0, y = c ?? 0;
      next = [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y];
    } else if (name === 'skewX' && length === 1) next = [1, 0, Math.tan(angle), 1, 0, 0];
    else if (name === 'skewY' && length === 1) next = [1, Math.tan(angle), 0, 1, 0, 0];
    else throw sourceIssue('svgGeometry');
    transform = composeAffine(transform, next);
  }
  if (!position || !/^[\s,]*$/.test(value.slice(position)) || !transform.every(bounded)) throw sourceIssue('svgGeometry');
  return transform;
}

export function svgViewport(attrs, parent, font) {
  const view = svgNumbers(attrs.viewbox, 4);
  if (view.length && (view.length !== 4 || view[2] <= 0 || view[3] <= 0)) throw sourceIssue('svgGeometry');
  const [vx = 0, vy = 0, vw, vh] = view;
  const width = svgLength(attrs.width, parent?.width, font) ?? parent?.width ?? vw ?? 300;
  const height = svgLength(attrs.height, parent?.height, font) ?? parent?.height ?? vh ?? 150;
  if (width <= 0 || height <= 0) throw sourceIssue('svgGeometry');
  const x = parent ? svgLength(attrs.x, parent.width, font) ?? 0 : 0;
  const y = parent ? svgLength(attrs.y, parent.height, font) ?? 0 : 0;
  const preserve = (attrs.preserveaspectratio ?? 'xMidYMid').trim().replace(/^defer\s+/, '').split(/\s+/);
  let sx = width / (vw ?? width), sy = height / (vh ?? height), left = 0, top = 0;
  if (view.length && preserve[0] !== 'none') {
    const factor = preserve[1] === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = factor;
    const alignment = (part) => preserve[0].includes(part + 'Min') ? 0 : preserve[0].includes(part + 'Max') ? 1 : .5;
    left = (width - vw * sx) * alignment('x');
    top = (height - vh * sy) * alignment('Y');
  }
  return { width: vw ?? width, height: vh ?? height, displayWidth: width, displayHeight: height,
    slice: preserve[1] === 'slice' && preserve[0] !== 'none', pixels: [x, y, x + width, y + height],
    matrix: [sx, 0, 0, sy, x + left - vx * sx, y + top - vy * sy] };
}

const defaults = {
  fill: '#000000', stroke: 'none', color: '#000000', 'stroke-width': '1', 'stroke-dasharray': 'none',
  'stroke-dashoffset': '0', 'fill-opacity': '1', 'stroke-opacity': '1', 'fill-rule': 'nonzero',
  'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-miterlimit': '4',
  'font-weight': 'normal', 'font-style': 'normal', 'font-size': 16, 'font-family': '',
  'text-anchor': 'start', direction: 'ltr', 'text-decoration': 'none', visibility: 'visible', 'letter-spacing': 'normal',
  'word-spacing': 'normal', 'marker-start': 'none', 'marker-mid': 'none', 'marker-end': 'none',
};
const localProperties = {
  display: 'inline', opacity: '1', 'clip-path': 'none', mask: 'none', filter: 'none', 'mix-blend-mode': 'normal',
  'vector-effect': 'none', 'dominant-baseline': 'auto', 'alignment-baseline': 'auto', 'paint-order': 'normal',
};
const properties = { ...defaults, ...localProperties };

const withoutComments = (source, separator = ' ') => source.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, separator);

function declarations(source) {
  return source.split(';').flatMap((field) => {
    const index = field.indexOf(':');
    const name = field.slice(0, index).trim().toLowerCase();
    if (index < 1 || !Object.hasOwn(properties, name)) return [];
    const raw = field.slice(index + 1).trim();
    const priority = /!\s*important$/i.exec(raw);
    const important = Boolean(priority);
    const value = priority ? raw.slice(0, priority.index).trimEnd() : raw;
    return value ? [[name, value, important]] : [];
  });
}

function simpleSelector(selector) {
  // CSS names admit non-ASCII code points, including non-breaking spaces.
  // Match identifiers literally without folding case or normalising accents.
  const match = /^([a-zA-Z][\w-]*|\*)?((?:[.#][\w\P{ASCII}-]+)*)$/u.exec(selector);
  if (!match || !selector) return null;
  const parts = [...match[2].matchAll(/([.#])([^.#]+)/gu)];
  const id = parts.filter((part) => part[1] === '#').map((part) => part[2]);
  const classes = parts.filter((part) => part[1] === '.').map((part) => part[2]);
  const tag = match[1] && match[1] !== '*' ? match[1] : null;
  return { specificity: id.length * 1_000_000 + classes.length * 1000 + (tag ? 1 : 0), matches: (node) => {
    if (tag && node.name !== tag || id.some((value) => node.attrs.id !== value)) return false;
    const membership = node.attrs.class?.split(/[ \t\r\n\f]+/) ?? [];
    return classes.every((value) => membership.includes(value));
  } };
}

// Decode only characters in the supported identifier alphabet. An escaped
// dot or combinator is part of a name, never CSS syntax for a new selector.
function identifierEscape(token, hex, literal) {
  const point = hex ? Number.parseInt(hex, 16) : literal.codePointAt(0);
  if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return token;
  const value = String.fromCodePoint(point);
  return /^[\w\P{ASCII}-]$/u.test(value) ? value : token;
}

function selectorRule(selector) {
  const decoded = selector.replace(/\\(?:([a-f0-9]{1,6})(?:\r\n|[ \t\r\n\f])?|([g-z_\P{ASCII}-]))/giu, identifierEscape);
  // Comments separate tokens without creating a descendant combinator.
  // Reject split identifiers rather than reading them as a different selector.
  if (/[\w#*\P{ASCII}-]\0+[\w*\P{ASCII}-]/u.test(decoded)) return null;
  const normalized = decoded.replaceAll('\0', '').replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '').replace(/ ?> ?/g, '>');
  // A child chain must match as a unit. The nearest .series in
  // ".chart > .series rect" may itself be nested inside the matching one.
  const chains = normalized.split(' ').map(chain => chain.split('>').map(simpleSelector));
  const parts = chains.flat();
  if (parts.length > 16 || parts.some(part => !part)) return null;
  const subject = chains.at(-1).pop();
  return { specificity: parts.reduce((n, part) => n + part.specificity, 0),
    matches(node, ancestors) {
      if (!subject.matches(node)) return false;
      let end = ancestors.length;
      for (let i = chains.length - 1; i >= 0; i--) {
        const chain = chains[i];
        // The last chain is anchored to the subject. Earlier chains can
        // slide upward. The closest complete match leaves the most room.
        let start = end - chain.length;
        while (start >= 0 && !chain.every((part, offset) => part.matches(ancestors[start + offset]))) {
          if (i === chains.length - 1) return false;
          start--;
        }
        if (start < 0) return false;
        end = start;
      }
      return true;
    } };
}

export function svgRules(styles, warn) {
  const rules = [];
  for (const style of styles) {
    // NUL is unavailable in XML. Preserve comment locations until we know
    // whether the text belongs to a selector or a declaration.
    const source = withoutComments(style.body, '\0');
    if (/@/.test(source)) { warn('svgCss', style); continue; }
    // Retry only after a brace. Otherwise the engine scans every suffix
    // of a long blank or unfinished tail looking for another opening brace.
    for (const [, selectors, body] of source.matchAll(/(?:^|(?<=[{}]))([^{}]+)\{([^{}]*)\}/g)) {
      const fields = declarations(body.replaceAll('\0', ' '));
      if (!fields.length) continue;
      for (const selector of selectors.split(',')) {
        const rule = selectorRule(selector);
        if (!rule) { warn('svgCss', style); continue; }
        if (rules.length >= 256) throw sourceIssue('svgCssSize', style.line);
        rules.push({ ...rule, fields, sequence: rules.length });
      }
    }
  }
  return rules.sort((a, b) => a.specificity - b.specificity || a.sequence - b.sequence);
}

export function svgPaint(node, parent, ancestors, rules) {
  const paint = { ...localProperties };
  for (const key of Object.keys(defaults)) paint[key] = parent[key] ?? defaults[key];
  const values = new Map();
  function assign(name, value, important = false) {
    if (!values.get(name)?.important || important) values.set(name, { value, important });
  }
  for (const key of Object.keys(properties)) if (node.attrs[key] !== undefined) assign(key, node.attrs[key]);
  for (const rule of rules) {
    if (rule.matches(node, ancestors)) for (const field of rule.fields) assign(...field);
  }
  for (const field of declarations(withoutComments(node.attrs.style ?? ''))) assign(...field);
  for (const [key, { value }] of values) {
    // CSS keywords ignore case. Preserve case-sensitive fragment names in url(#Marker).
    const raw = value.trim();
    const keyword = /^[a-z-]+$/i.test(raw) ? raw.toLowerCase() : raw;
    const inherited = keyword === 'inherit' || keyword === 'unset' && Object.hasOwn(defaults, key) ||
      key === 'color' && keyword === 'currentcolor';
    paint[key] = inherited ? parent[key] ?? properties[key] :
      keyword === 'initial' || keyword === 'unset' ? properties[key] : keyword;
  }
  const font = parent['font-size'] ?? defaults['font-size'];
  if (typeof paint['font-size'] !== 'number') paint['font-size'] = svgLength(paint['font-size'], font, font) ?? font;
  // Compute font-relative lengths where they are declared. Descendants
  // inherit these lengths, but resolve percentages in their own viewport.
  for (const key of ['stroke-width', 'stroke-dasharray']) {
    if (!/e[mx]/i.test(paint[key])) continue;
    paint[key] = paint[key].replace(/[^\s,]+/g, token => {
      if (!/e[mx]$/i.test(token)) return token;
      return String(svgLength(token, undefined, paint['font-size']) ?? token);
    });
  }
  return paint;
}

export function svgFraction(value) {
  const fraction = colorChannel(value.trim(), 1);
  return fraction === undefined ? undefined : clamp(fraction, 0, 1);
}

// Decode only the ID of an already-local reference. A literal percent can
// occur in an ID, and a decoded % must never start a second decoding pass.
function fragmentId(raw) {
  if (!raw?.includes('%')) return raw;
  try { return decodeURIComponent(raw.replace(/%(?![0-9a-f]{2})/gi, '%25')); }
  catch { return undefined; }
}

export const svgReference = (value) => fragmentId(/^[ \t\r\n\f]*#([^ \t\r\n\f#]+)[ \t\r\n\f]*$/.exec(value ?? '')?.[1]);
export const svgPaintReference = (value) => fragmentId(/^url\(\s*['"]?#([^ \t\r\n\f'"#)]+)['"]?\s*\)$/i.exec(value?.trim() ?? '')?.[1]);

const hex = (numbers) => '#' + numbers.map((n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');
const namedColors = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', gray: '#808080',
  yellow: '#ffff00', orange: '#ffa500', purple: '#800080', navy: '#000080', teal: '#008080', cyan: '#00ffff' };
function colorChannel(value, scale) {
  const parts = lengthPart.exec(value);
  if (!parts || (parts[2] && parts[2] !== '%')) return undefined;
  // Multiplying first keeps exact half-channel values such as 50% at 127.5.
  const number = Number(parts[1]);
  const result = parts[2] === '%' ? number * scale / 100 : number;
  return bounded(result) ? result : undefined;
}

let colorCanvas;
export function svgColor(value, current) {
  const raw = value.trim().toLowerCase();
  if (raw === 'currentcolor') return current === value ? '#000000' : svgColor(current, '#000000');
  if (raw === 'none' || raw === 'transparent') return 'none';
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) return '#' + [...raw.slice(1)].map((channel) => channel.repeat(2)).join('');
  if (/^#[0-9a-f]{4}$|^#[0-9a-f]{8}$/.test(raw)) {
    if (raw.endsWith(raw.length === 5 ? '0' : '00')) return 'none';
    if (raw.endsWith(raw.length === 5 ? 'f' : 'ff')) return svgColor(raw.slice(0, raw.length === 5 ? -1 : -2), current);
    return undefined;
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(raw)?.[1]?.split(/[\s,/]+/).filter(Boolean);
  if (rgb && (rgb.length === 3 || rgb.length === 4)) {
    const channels = rgb.slice(0, 3).map((amount) => colorChannel(amount, 255));
    const alpha = rgb[3] === undefined ? 1 : svgFraction(rgb[3]);
    return alpha === 0 ? 'none' : alpha === 1 && channels.every(Number.isFinite) ? hex(channels) : undefined;
  }
  if (Object.hasOwn(namedColors, raw)) return namedColors[raw];
  if (typeof document !== 'undefined' && (/^[a-z]+$/.test(raw) || /^hsla?\((?:[\d.%, /+-]|deg|grad|rad|turn)+\)$/.test(raw))) {
    colorCanvas ??= document.createElement('canvas').getContext('2d');
    if (!colorCanvas) return undefined;
    // Invalid CSS leaves fillStyle unchanged. A valid colour can match one marker.
    for (const marker of ['#010201', '#fefdfc']) {
      colorCanvas.fillStyle = marker;
      colorCanvas.fillStyle = raw;
      const parsed = colorCanvas.fillStyle;
      if (parsed !== marker) return parsed === raw ? undefined : svgColor(parsed, current);
    }
  }
  return undefined;
}
