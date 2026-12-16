import { diagramObjectCapacity } from './model.js';
import { fail, mermaidSourceLines, plainLabel, readMermaidSource, until } from './mermaid-source.js';

const header = /^(class|state)Diagram(?:-v2)?\s*;?$/i;
const nameToken = /^(?:\x60[^\x60]+\x60|[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*(?:-[\p{L}\p{N}\p{M}_]+)*)/u;
const quotedToken = /^"(?:[^"\\]|\\["\\])*"/;
const classLink = /^(<\||<|\*|o)?(--|\.\.)(\|>|>|[*o](?=\s|"))?/;
const markers = new Map([['<|', 'hollow'], ['|>', 'hollow'], ['<', 'open'], ['>', 'open'], ['*', 'diamond'], ['o', 'hollow-diamond']]);
const stateBoundary = Symbol();

function interactiveCommand(value) {
  const prefix = /^(?:click|callback|link)\s+/i.exec(value);
  if (!prefix) return false;
  const rest = value.slice(prefix[0].length);
  const name = nameToken.exec(rest)?.[0];
  return name !== undefined && /^\s+\S/.test(rest.slice(name.length));
}

function operand(value, line, state = false) {
  if (state && value.startsWith('[*]')) return { key: stateBoundary, rest: value.slice(3).trimStart() };
  const token = nameToken.exec(value)?.[0];
  if (!token) fail('umlSyntax', line);
  return { key: plainLabel(token, line), rest: value.slice(token.length).trimStart() };
}

function quoted(value, line) {
  const token = quotedToken.exec(value)?.[0];
  if (!token) fail('label', line);
  return { label: plainLabel(token, line), rest: value.slice(token.length).trimStart() };
}

function connectorLabel(rest, line) {
  if (rest && !rest.startsWith(':')) fail('umlSyntax', line);
  return rest ? plainLabel(rest.slice(1), line) : '';
}

function classConnector(from, rest, line) {
  let sourceCount;
  if (rest.startsWith('"')) ({ label: sourceCount, rest } = quoted(rest, line));
  const match = classLink.exec(rest);
  if (!match) fail('umlSyntax', line);
  const [link, start, stamp, end] = match;
  rest = rest.slice(link.length).trimStart();
  let targetCount;
  if (rest.startsWith('"')) ({ label: targetCount, rest } = quoted(rest, line));
  const target = operand(rest, line);
  const label = [connectorLabel(target.rest, line), sourceCount && from + ': ' + sourceCount,
    targetCount && target.key + ': ' + targetCount].filter(Boolean).join(' · ');
  if (label.length > 160) fail('longLabel', line);
  return { from, to: target.key, label, startMarker: markers.get(start) ?? 'none', endMarker: markers.get(end) ?? 'none',
    weight: 2, strokeStyle: stamp === '..' ? 'dash' : 'solid' };
}

export function parseMermaidUml(source, capacity) {
  try {
    const { part, notes, note, title } = readMermaidSource(source);
    const lines = mermaidSourceLines(part, note);
    const first = lines.next().value;
    const match = header.exec(first?.value ?? '');
    if (!match) fail('umlSyntax', first?.line ?? part.base);
    const kind = match[1].toLowerCase();
    const nodes = new Map();
    const groups = new Map();
    const parents = [];
    const endpoints = new Map();
    const edges = [];
    let fields = 0;
    let direction = 'TB';
    let classBody;

    function ensure(key, line) {
      const known = nodes.get(key) ?? groups.get(key);
      if (known) return known;
      const item = { key, line, label: key, parent: parents.at(-1)?.key, shape: 'rounded', fields: [] };
      nodes.set(key, item);
      return item;
    }

    function collectMember(item, value, line) {
      if (!value) return;
      item.fields.push({ name: plainLabel(value, line, { sourceQuotes: false }), keys: [] });
      fields++;
    }

    function collectClassBody(value, line) {
      const end = until(value, 0, '}', '"\x60');
      collectMember(classBody.item, value.slice(0, end < 0 ? undefined : end).trim(), line);
      if (end < 0) return;
      if (value.slice(end + 1).trim()) fail('umlSyntax', line);
      classBody = undefined;
    }

    function readClass(value, line) {
      const declaration = /^class\s+/i.exec(value);
      const tail = declaration ? value.slice(declaration[0].length) : '';
      if (declaration && !classLink.test(tail) && !/^[":]/.test(tail)) {
        const { key, rest: suffix } = operand(tail, line);
        let rest = suffix;
        const item = ensure(key, line);
        if (rest.startsWith('[')) {
          const end = until(rest, 1, ']');
          if (end < 0) fail('unclosed', line);
          item.label = plainLabel(rest.slice(1, end), line);
          rest = rest.slice(end + 1).trimStart();
        }
        if (!rest) return;
        if (!rest.startsWith('{')) fail('umlSyntax', line);
        classBody = { item, line };
        collectClassBody(rest.slice(1), line);
        return;
      }
      const { key, rest } = operand(value, line);
      if (rest.startsWith(':')) {
        const member = rest.slice(1).trim();
        if (!member) fail('umlSyntax', line);
        collectMember(ensure(key, line), member, line);
      } else {
        const edge = classConnector(key, rest, line);
        ensure(key, line);
        ensure(edge.to, line);
        edges.push(edge);
      }
    }

    function declareState(value, line) {
      let caption;
      if (value.startsWith('"')) {
        const alias = quoted(value, line);
        if (!/^as\s+/i.test(alias.rest)) fail('umlSyntax', line);
        caption = alias.label;
        value = alias.rest.replace(/^as\s+/i, '');
      }
      const { key, rest } = operand(value, line);
      const item = ensure(key, line);
      const parent = parents.at(-1)?.key;
      if (item.declared && item.parent !== parent) fail('groupName', line);
      item.declared = true;
      item.parent = parent;
      if (caption !== undefined) item.label = caption;
      if (!rest) return;
      if (/^<<choice>>$/i.test(rest) && !groups.has(key)) {
        item.pseudo = 'choice';
      } else if (rest === '{' && !groups.has(key) && !item.pseudo && parents.length < 12) {
        item.blockLine = line;
        nodes.delete(key);
        groups.set(key, item);
        parents.push(item);
      } else fail('umlSyntax', line);
    }

    function stateEndpoint(key, role, line) {
      if (key !== stateBoundary) return ensure(key, line).key;
      const parent = parents.at(-1)?.key;
      if (!endpoints.has(parent)) endpoints.set(parent, { start: Symbol(), finish: Symbol() });
      const id = endpoints.get(parent)[role];
      if (!nodes.has(id)) nodes.set(id, { key: id, line, label: '', parent, pseudo: role });
      return id;
    }

    function readState(value, line) {
      if (value === '}') {
        if (!parents.length) fail('umlSyntax', line);
        parents.pop();
        return;
      }
      const declaration = /^state\s+/i.exec(value);
      const tail = declaration ? value.slice(declaration[0].length) : '';
      if (declaration && !tail.startsWith('-->') && !tail.startsWith(':')) {
        declareState(tail, line);
        return;
      }
      const { key, rest } = operand(value, line, true);
      if (rest.startsWith(':') && key !== stateBoundary) {
        ensure(key, line).label = plainLabel(rest.slice(1), line);
      } else if (rest.startsWith('-->')) {
        const target = operand(rest.slice(3).trimStart(), line, true);
        if (key === stateBoundary && target.key === stateBoundary) fail('umlSyntax', line);
        edges.push({ from: stateEndpoint(key, 'start', line), to: stateEndpoint(target.key, 'finish', line),
          label: connectorLabel(target.rest, line), weight: 2, strokeStyle: 'solid', startMarker: 'none', endMarker: 'open' });
      } else fail('umlSyntax', line);
    }

    for (const { value: raw, line } of lines) {
      const value = /#(?:quot|amp|lt|gt|apos|\d{1,7});$/.test(raw) ? raw : raw.replace(/;$/, '').trimEnd();
      if (!value) continue;
      const local = /^direction\s+(TB|TD|BT|LR|RL)$/i.exec(value)?.[1]?.toUpperCase();
      if (classBody) collectClassBody(value, line);
      else if (interactiveCommand(value)) note('action', line);
      else if (local) {
        if (parents.length) parents.at(-1).direction = local;
        else direction = local;
      } else if (kind === 'class') readClass(value, line);
      else readState(value, line);
      const count = nodes.size + 2 * groups.size + edges.length + fields + Number(Boolean(title));
      if (count > capacity) fail('capacity', line, diagramObjectCapacity(capacity, count));
    }
    const open = classBody?.line ?? parents.at(-1)?.blockLine;
    if (open) fail('umlBlock', open);
    const populated = new Set([...nodes.values(), ...groups.values()].map(({ parent }) => parent));
    for (const item of groups.values()) if (!populated.has(item.key)) fail('groupEmpty', item.blockLine);
    if (!nodes.size) fail('empty', first.line);
    return { kind, nodes: [...nodes.values()], groups: [...groups.values()], edges, direction, title, notes };
  } catch (error) {
    const { code, line, detail } = error;
    if (!code) throw error;
    return { issue: { code, line, detail } };
  }
}
