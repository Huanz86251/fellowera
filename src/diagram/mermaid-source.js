import { diagramObjectCapacity, maxDiagramObjects } from './model.js';

export const maxMermaidText = 96 * 1024;
export { mermaidFile } from './mermaid-format.js';
const directions = new Set(['TB', 'TD', 'BT', 'LR', 'RL']);
const otherDiagram = /^(?:sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|journey|timeline|gitGraph|quadrantChart|sankey-beta|xychart(?:-beta)?|block(?:-beta)?|architecture-beta|packet(?:-beta)?|requirementDiagram|C4(?:Context|Container|Component|Dynamic|Deployment)|kanban|zenuml|radar-beta|treemap-beta)\b/i;
const idPattern = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*(?:[-:.][\p{L}\p{N}\p{M}_]+)*/u;
const shapes = new Map([
  ['rect', 'rectangle'], ['rectangle', 'rectangle'], ['proc', 'rectangle'], ['process', 'rectangle'],
  ['rounded', 'rounded'], ['round', 'rounded'], ['pill', 'terminator'], ['stadium', 'terminator'], ['terminal', 'terminator'],
  ['diamond', 'diamond'], ['diam', 'diamond'], ['decision', 'diamond'], ['question', 'diamond'],
  ['circle', 'ellipse'], ['circ', 'ellipse'], ['ellipse', 'ellipse'], ['dbl-circ', 'double-circle'], ['double-circle', 'double-circle'],
  ['hexagon', 'hexagon'], ['hex', 'hexagon'], ['cyl', 'database'], ['cylinder', 'database'], ['database', 'database'],
  ['db', 'database'], ['subroutine', 'predefined'], ['subproc', 'predefined'], ['fr-rect', 'predefined'],
  ['lean-r', 'parallelogram'], ['lean-l', 'parallelogram-left'], ['in-out', 'parallelogram'],
  ['trap-t', 'trapezoid'], ['trap-b', 'trapezoid-inverted'], ['trapezoid', 'trapezoid'],
  ['odd', 'asymmetric'], ['asymmetric', 'asymmetric'], ['doc', 'document'], ['document', 'document'],
  ['docs', 'multi-document'], ['documents', 'multi-document'], ['tri', 'triangle'], ['triangle', 'triangle'],
  ['delay', 'delay'], ['notch-rect', 'card'], ['manual-input', 'manual-input'],
]);
const shapeDelimiters = [
  ['[[', ']]', 'predefined'], ['([', '])', 'terminator'], ['[(', ')]', 'database'],
  ['[/', '/]', 'parallelogram'], ['[\\', '\\]', 'parallelogram-left'],
  ['[/', '\\]', 'trapezoid'], ['[\\', '/]', 'trapezoid-inverted'],
  ['(((', ')))', 'double-circle'], ['((', '))', 'ellipse'], ['{{', '}}', 'hexagon'],
  ['(-', '-)', 'ellipse'], ['[', ']', 'rectangle'], ['(', ')', 'rounded'], ['{', '}', 'diamond'], ['>', ']', 'asymmetric'],
];

const namedColors = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
  yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080',
  cyan: '#00ffff', aqua: '#00ffff', teal: '#008080', navy: '#000080', silver: '#c0c0c0',
  lime: '#00ff00', maroon: '#800000', olive: '#808000', fuchsia: '#ff00ff', magenta: '#ff00ff',
  pink: '#ffc0cb', brown: '#a52a2a', indigo: '#4b0082', gold: '#ffd700',
};

export function fail(code, line, detail) {
  throw Object.assign(new Error(code), { code, line, detail });
}

function lineParts(source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const fence = lines.findIndex((line) => /^\s*(?:\x60{3,}|~{3,})[ \t]*mermaid[ \t]*$/i.test(line));
  if (fence < 0) return { lines, base: 1, fenced: false, unclosed: false };
  const marker = lines[fence].trim().match(/^(?:\x60+|~+)/)[0];
  const end = lines.findIndex((line, index) => index > fence && line.trim().startsWith(marker) && [...line.trim()].every((char) => char === marker[0]));
  return { lines: lines.slice(fence + 1, end < 0 ? undefined : end), base: fence + 2, fenced: true, unclosed: end < 0 };
}

function openingLine(lines) {
  let directive = false;
  for (const [index, line] of lines.entries()) {
    const value = line.trim();
    if (directive || value.startsWith('%%{')) {
      directive = !value.includes('}%%');
      continue;
    }
    if (value && !value.startsWith('%%')) return index;
  }
  return -1;
}

function mermaidOpening(lines) {
  let first = openingLine(lines);
  if (lines[first]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > first && line.trim() === '---');
    if (end >= 0) {
      const next = openingLine(lines.slice(end + 1));
      first = next < 0 ? -1 : end + 1 + next;
    }
  }
  return first;
}

function mermaidKind({ lines, base, fenced }) {
  const index = mermaidOpening(lines);
  const opening = lines[index]?.trim() ?? '';
  const name = otherDiagram.exec(opening)?.[0];
  const line = base + index;
  if (name) {
    const kind = /^classDiagram/i.test(name) ? 'class' : /^stateDiagram/i.test(name) ? 'state' :
      /^erDiagram/i.test(name) ? 'er' : /^sequenceDiagram/i.test(name) ? 'sequence' :
      /^(?:mindmap|timeline|gantt)$/i.test(name) ? name.toLowerCase() : 'unsupported';
    return { kind, name, line };
  }
  if (fenced || /^flowchart\b/i.test(opening) || /^graph(?:$|[ \t]+(?:TB|TD|BT|LR|RL)\b|[ \t]*;)/i.test(opening)) {
    return { kind: 'flow' };
  }
  return null;
}

export function mermaidSourceKind(text) {
  return mermaidKind(lineParts(text));
}

export const isMermaidErText = (text) => mermaidSourceKind(text)?.kind === 'er';
export const isMermaidSequenceText = (text) => mermaidSourceKind(text)?.kind === 'sequence';

export function isMermaidText(text) {
  return Boolean(mermaidSourceKind(text));
}

const entityCode = /#(?:quot|amp|lt|gt|apos|\d{1,7})/;
const labelEntities = new RegExp(entityCode.source + ';', 'g');
const entityTail = new RegExp(entityCode.source + '$');

function labelSemicolon(statement, at = statement.length) {
  // A numeric color such as fill:#123 ends at a statement separator.
  return entityTail.test(statement.slice(Math.max(0, at - 8), at)) &&
    !/^\s*(?:style|linkStyle|classDef)\s/i.test(statement);
}

export function plainLabel(value, line, { sourceQuotes = true } = {}) {
  let text = sourceQuotes ? value.trim() : value;
  if (sourceQuotes && text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2) fail('label', line);
    text = text.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (sourceQuotes && text.startsWith('\x60') && text.endsWith('\x60')) text = text.slice(1, -1);
  text = text.replace(/<br\s*\/?>/gi, '\n').replace(labelEntities, (entity) => {
    const key = entity.slice(1, -1);
    const named = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };
    if (named[key]) return named[key];
    const code = Number(key);
    return code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
  });
  if (text.length > 160) fail('longLabel', line);
  return text;
}

function statements(source) {
  const result = [];
  let row = source.base;
  let start = row;
  let value = '';
  let quoted = false;
  let pipes = false;
  let depth = 0;
  let started = false;
  function emit() {
    if (started) result.push({ value: value.trim(), line: start });
    value = '';
    started = false;
  }
  const input = source.lines.join('\n');
  for (let at = 0; at < input.length; at++) {
    const character = input[at];
    if (!started && !quoted && !depth && !pipes) start = row;
    if (!quoted && !depth && !pipes && input.startsWith('%%', at)) {
      if (input.startsWith('%%{', at)) {
        const end = input.indexOf('}%%', at + 3);
        if (end < 0) fail('unclosed', row);
        emit();
        result.push({ value: '%%{', line: row });
        row += input.slice(at, end).split('\n').length - 1;
        at = end + 2;
        continue;
      }
      const end = input.indexOf('\n', at + 2);
      emit();
      if (end < 0) break;
      at = end;
      row++;
      continue;
    }
    if (quoted && character === '\\' && ['"', '\\'].includes(input[at + 1])) {
      value += character + input[++at];
      continue;
    }
    if (character === '"') quoted = !quoted;
    if (!quoted) {
      if (!depth && character === '|') pipes = !pipes;
      if (!pipes && ('[{('.includes(character) || !depth && character === '>' && /[\p{L}\p{N}\p{M}_]/u.test(input[at - 1] ?? ''))) depth++;
      if (!pipes && ']})'.includes(character) && depth) depth--;
      if (!depth && !pipes && (character === '\n' || (character === ';' && !labelSemicolon(value)))) {
        emit();
        if (character === '\n') row++;
        continue;
      }
    }
    if (character === '\n') row++;
    value += character;
    if (!started && !/\s/.test(character)) started = true;
  }
  if (quoted || depth || pipes) fail('unclosed', start);
  emit();
  return result;
}

export function until(value, start, closing, quotes = '"') {
  let quoted = '';
  for (let i = start; i < value.length; i++) {
    if (quoted && value[i] === '\\' && [quoted, '\\'].includes(value[i + 1])) { i++; continue; }
    if (!quoted && value.startsWith(closing, i) && !(closing === ';' && labelSemicolon(value, i))) return i;
    if (value[i] === quoted) quoted = '';
    else if (!quoted && quotes.includes(value[i])) quoted = value[i];
  }
  return -1;
}

function readList(value, separator = ',') {
  const fields = [];
  let start = 0;
  for (;;) {
    const end = until(value, start, separator);
    fields.push(value.slice(start, end < 0 ? undefined : end).trim());
    if (end < 0) return fields;
    start = end + separator.length;
  }
}

export function mermaidColor(value) {
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[\da-f]{3}$/i.test(value)) return '#' + [...value.slice(1).toLowerCase()].map((digit) => digit.repeat(2)).join('');
  return Object.hasOwn(namedColors, value.toLowerCase()) ? namedColors[value.toLowerCase()] : undefined;
}

export function readStyles(text, line, note) {
  const style = {};
  for (const part of readList(text)) {
    if (!part) continue;
    const [, key, value] = /^([a-z-]+)\s*:\s*(.+)$/i.exec(part) ?? [];
    const ink = value && mermaidColor(value);
    const width = value && /^(\d+(?:\.\d+)?)\s*(?:px)?$/i.exec(value);
    const weight = width && Number(width[1]);
    if (key === 'fill' && (ink || value === 'none' || value === 'transparent')) style.fill = ink ?? 'none';
    else if (key === 'stroke' && ink) style.color = ink;
    else if (key === 'color' && ink) style.textColor = ink;
    else if (key === 'stroke-width' && weight >= 1 && weight <= 16) style.weight = weight;
    else if (key === 'stroke-dasharray' && /^\d/.test(value)) style.strokeStyle = Number.parseFloat(value) < 2 ? 'dot' : 'dash';
    else if (key === 'font-weight' && /^(?:normal|bold|[1-9]00)$/.test(value)) style.bold = value === 'bold' || Number(value) >= 600;
    else if (key === 'font-style' && /^(?:normal|italic)$/.test(value)) style.italic = value === 'italic';
    else if (key === 'text-decoration' && /^(?:none|underline)$/.test(value)) style.underline = value === 'underline';
    else note('style', line);
  }
  return style;
}

function shapeFromTokens(input, line, note) {
  if (input.startsWith('@{')) {
    const close = until(input, 2, '}');
    if (close < 0) fail('unclosed', line);
    let shape = 'rectangle';
    let label;
    for (const field of readList(input.slice(2, close))) {
      const [, key, value] = /^([-\w]+)\s*:\s*(.+)$/s.exec(field) ?? [];
      if (key === 'shape') {
        const name = plainLabel(value, line);
        if (!shapes.has(name)) note('shape', line);
        shape = shapes.get(name) ?? 'rectangle';
      } else if (key === 'label' || key === 'text') label = plainLabel(value, line);
      else if (field) note('config', line);
    }
    return { shape, label, rest: input.slice(close + 1).trimStart() };
  }
  for (const [open, close, shape] of shapeDelimiters) {
    if (!input.startsWith(open)) continue;
    const end = until(input, open.length, close);
    if (end >= 0) return { shape, label: plainLabel(input.slice(open.length, end), line), rest: input.slice(end + close.length).trimStart() };
  }
  if (/^[\[({>]/.test(input)) fail('unclosed', line);
  return { rest: input };
}

function readNode(input, line, note) {
  const key = idPattern.exec(input)?.[0];
  if (!key) fail('node', line);
  if (key.length > 160) fail('longLabel', line);
  const node = shapeFromTokens(input.slice(key.length).trimStart(), line, note);
  const assigned = /^:::\s*([\w-]+(?:\s*,\s*[\w-]+)*)/.exec(node.rest);
  return { key, shape: node.shape, label: node.label, classes: assigned?.[1].split(/\s*,\s*/) ?? [],
    rest: assigned ? node.rest.slice(assigned[0].length).trimStart() : node.rest };
}

const completeEdge = /^(?:[<ox])?(?:-{2,}[>ox]|-{3,}|-\.+-[>ox]?|={2,}>|={3,}|~{3,})/;
const inlineEdge = /^(?:[<ox])?(--|-\.\s*|==)\s+/;
const marker = (char) => char === '<' || char === '>' ? 'triangle' : char === 'o' ? 'circle' : char === 'x' ? 'cross' : 'none';

function readEdge(input, line) {
  const named = /^([\w-]+)@(?=[<ox=.~-])/.exec(input);
  if (named) input = input.slice(named[0].length);
  let token = completeEdge.exec(input)?.[0];
  let rest = token === undefined ? input : input.slice(token.length).trimStart();
  let label = '';
  if (token === undefined) {
    const prefix = inlineEdge.exec(input);
    if (!prefix) fail('connector', line);
    const end = prefix[1][0] === '=' ? '==' : prefix[1].startsWith('-.') ? '.-' : '--';
    const position = until(input, prefix[0].length, end);
    if (position < 0) fail('connector', line);
    const suffix = (end === '.-' ? /^\.+-[>ox]?/ : /^(?:-{2,}|={2,})[>ox]?/).exec(input.slice(position))?.[0];
    if (!suffix) fail('connector', line);
    label = plainLabel(input.slice(prefix[0].length, position), line);
    token = prefix[0].trim() + suffix;
    rest = input.slice(position + suffix.length).trimStart();
  }
  if (rest.startsWith('|')) {
    const end = until(rest, 1, '|');
    if (end < 0) fail('unclosed', line);
    label = plainLabel(rest.slice(1, end), line);
    rest = rest.slice(end + 1).trimStart();
  }
  return { key: named?.[1], startMarker: marker(token[0]), endMarker: marker(token.at(-1)),
    strokeStyle: token.includes('.') ? 'dash' : 'solid', weight: token.includes('=') ? 4 : 2, invisible: token.includes('~'), label, rest };
}

export function* mermaidSourceLines({ lines, base }, note) {
  for (let index = 0; index < lines.length; index++) {
    const line = base + index;
    let value = lines[index].trim();
    if (value.startsWith('%%{')) {
      note('config', line);
      while (!value.includes('}%%')) {
        if (++index >= lines.length) fail('unclosed', line);
        value = lines[index];
      }
      continue;
    }
    const comment = until(value, 0, '%%', '"\x60');
    if (comment >= 0) value = value.slice(0, comment).trimEnd();
    if (value) yield { value, line };
  }
}

export function readMermaidSource(source) {
  if (source.length > maxMermaidText) fail('sourceSize');
  const part = lineParts(source);
  if (part.unclosed) fail('fence', part.base - 1);
  const notes = [];
  const warned = new Set();
  function note(code, line) {
    const key = code + ':' + line;
    if (warned.has(key)) return;
    warned.add(key);
    notes.push({ code, line });
  }
  let title = '';
  const opening = openingLine(part.lines);
  if (opening >= 0 && part.lines[opening].trim() === '---') {
    const end = part.lines.findIndex((line, i) => i > opening && line.trim() === '---');
    if (end < 0) fail('unclosed', part.base + opening);
    part.lines.slice(opening + 1, end).forEach((line, i) => {
      const value = /^\s*title\s*:\s*(.*)$/i.exec(line)?.[1];
      if (value !== undefined) title = plainLabel(value, part.base + opening + i + 1);
      else if (line.trim()) note('config', part.base + opening + i + 1);
    });
    part.lines = part.lines.slice(end + 1);
    part.base += end + 1;
  }
  return { part, notes, note, title };
}

export function parseMermaidFlow(source, capacity) {
  try {
    let { part, notes, note, title } = readMermaidSource(source);
    const opening = mermaidKind(part);
    if (opening?.kind === 'unsupported') fail('unsupported', opening.line, opening.name);
    if (opening && opening.kind !== 'flow') fail('type', opening.line);
    const lines = statements(part).filter(({ value, line }) => {
      if (value !== '%%{') return true;
      note('config', line);
      return false;
    });
    const first = lines.shift();
    const initial = /^(?:flowchart|graph)(?:\s+(\w+))?$/i.exec(first?.value ?? '');
    if (!initial || (initial[1] && !directions.has(initial[1].toUpperCase()))) fail('header', first?.line ?? part.base);
    const direction = initial[1]?.toUpperCase() ?? 'TB';
    const nodes = new Map();
    const edges = [];
    const groups = new Map();
    const parents = [];
    const classes = new Map();
    const assignments = new Map();
    const nodeStyles = new Map();
    const linkStyles = new Map();
    const linkKeys = new Set();
    let visible = 0;
    function budget(line) {
      const count = nodes.size + 2 * groups.size + visible + Number(Boolean(title));
      if (count > capacity) fail('capacity', line, diagramObjectCapacity(capacity, count));
      if (edges.length > 2 * maxDiagramObjects) fail('linkCapacity', line);
    }
    function nodeOperand(input, line) {
      const node = readNode(input, line, note);
      const parent = parents.at(-1);
      if (groups.has(node.key) && (node.shape || node.label !== undefined)) fail('groupName', line);
      if (!groups.has(node.key)) {
        const previous = nodes.get(node.key);
        const item = previous ?? { key: node.key, parent, line, label: node.key, shape: 'rectangle', declared: false };
        if (node.shape) {
          item.shape = node.shape;
          item.label = node.label ?? item.label;
          if (!item.declared && parent !== undefined) item.parent = parent;
          item.declared = true;
        }
        nodes.set(node.key, item);
      }
      if (node.classes.length) assignments.set(node.key, [...assignments.get(node.key) ?? [], ...node.classes]);
      budget(line);
      return node;
    }
    function operands(text, line) {
      const keys = [];
      let rest = text;
      for (;;) {
        const node = nodeOperand(rest, line);
        keys.push(node.key);
        rest = node.rest;
        if (!rest.startsWith('&')) return { keys, rest };
        rest = rest.slice(1).trimStart();
      }
    }
    for (const { value, line } of lines) {
      if (/^subgraph(?:\s|$)/i.test(value)) {
        const source = value.replace(/^subgraph\s*/i, '').trim();
        const named = /^([\p{L}\p{N}_.:-]+)\s*\[([^\n]*)\]$/u.exec(source);
        const key = named?.[1] ?? (source && idPattern.exec(source)?.[0] === source ? source : '$group:' + line);
        if (groups.has(key) || nodes.get(key)?.declared || parents.length >= 12) fail('groupName', line);
        nodes.delete(key);
        groups.set(key, { key, label: plainLabel(named?.[2] ?? source, line), parent: parents.at(-1), line });
        parents.push(key);
        budget(line);
      } else if (value === 'end') {
        if (!parents.length) fail('groupEnd', line);
        parents.pop();
      } else if (/^direction\s/i.test(value)) {
        const local = value.slice(10).trim().toUpperCase();
        if (!parents.length || !directions.has(local)) fail('direction', line);
        groups.get(parents.at(-1)).direction = local;
      } else if (/^classDef\s/i.test(value)) {
        const parts = /^classDef\s+([\w,-]+)\s+(.+)$/i.exec(value);
        if (!parts) fail('styleSyntax', line);
        const style = readStyles(parts[2], line, note);
        for (const key of parts[1].split(',')) classes.set(key, style);
      } else if (/^class\s/i.test(value)) {
        const parts = /^class\s+(\S+)\s+([\w,-]+)$/i.exec(value);
        if (!parts) fail('styleSyntax', line);
        for (const key of parts[1].split(',')) assignments.set(key, [...assignments.get(key) ?? [], ...parts[2].split(',')]);
      } else if (/^style\s/i.test(value)) {
        const parts = /^style\s+(\S+)\s+(.+)$/i.exec(value);
        if (!parts) fail('styleSyntax', line);
        nodeStyles.set(parts[1], { ...nodeStyles.get(parts[1]), ...readStyles(parts[2], line, note) });
      } else if (/^linkStyle\s/i.test(value)) {
        const parts = /^linkStyle\s+(default|\d+(?:\s*,\s*\d+)*)\s+(.+)$/i.exec(value);
        if (!parts) fail('styleSyntax', line);
        const style = readStyles(parts[2], line, note);
        for (const item of parts[1].split(/\s*,\s*/)) {
          const key = item === 'default' ? item : Number(item);
          linkStyles.set(key, { ...linkStyles.get(key), ...style });
        }
      } else if (/^click\s/i.test(value)) note('action', line);
      else if (/^(?:accTitle\s*:|accDescr\s*[:{])/i.test(value)) {
        if (/^accTitle/i.test(value) && !title) title = plainLabel(value.replace(/^accTitle\s*:\s*/i, ''), line);
        else if (/^accDescr/i.test(value)) note('config', line);
        budget(line);
      } else {
        let from = operands(value, line);
        while (from.rest) {
          const { rest, ...link } = readEdge(from.rest, line);
          const to = operands(rest, line);
          if (link.key && (from.keys.length * to.keys.length !== 1 || linkKeys.has(link.key))) fail('linkId', line);
          if (link.key) linkKeys.add(link.key);
          for (const a of from.keys) for (const b of to.keys) {
            edges.push({ ...link, from: a, to: b, line });
            visible += Number(!link.invisible);
            budget(line);
          }
          from = to;
        }
      }
    }
    if (parents.length) fail('groupClose', groups.get(parents.at(-1)).line);
    if (!nodes.size) fail('empty', first.line);
    const withChildren = new Set([...nodes.values(), ...groups.values()].map(({ parent }) => parent));
    for (const group of groups.values()) {
      if (!withChildren.has(group.key)) fail('groupEmpty', group.line);
    }
    function assigned(key) { return Object.assign({}, ...(assignments.get(key) ?? []).map((name) => classes.get(name))); }
    for (const item of [...nodes.values(), ...groups.values()]) item.style = { ...classes.get('default'), ...assigned(item.key), ...nodeStyles.get(item.key) };
    for (const group of groups.values()) {
      if (group.style.fill && group.style.fill !== 'none') note('groupFill', group.line);
    }
    edges.forEach((edge, index) => {
      edge.style = { ...linkStyles.get('default'), ...linkStyles.get(index), ...assigned(edge.key), ...nodeStyles.get(edge.key) };
      if (!nodes.has(edge.from) && !groups.has(edge.from) || !nodes.has(edge.to) && !groups.has(edge.to)) fail('node', edge.line);
    });
    return { direction, title, nodes: [...nodes.values()], edges, groups: [...groups.values()], notes };
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line, detail: error.detail } };
  }
}
