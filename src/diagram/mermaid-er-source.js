import { fail, mermaidSourceLines, plainLabel, readMermaidSource, readStyles, until } from './mermaid-source.js';

const nameToken = /^(?:"(?:[^"\\]|\\["\\])*"|[\p{L}\p{N}\p{M}_$]+(?:[.-][\p{L}\p{N}\p{M}_$]+)*)/u;
const word = /^(?:\x60[^\x60]+\x60|[\p{L}_*][\p{L}\p{M}\p{N}_[\].*-]*(?:\([^\s()]*\)|~[^\s~]+~)?[\p{L}\p{M}\p{N}_[\].*-]*)/u;
const keys = new Set(['PK', 'FK', 'UK']);
const aliases = new Map([
  ['||', 'er-exact-one'], ['only one', 'er-exact-one'], ['1', 'er-exact-one'],
  ['|o', 'er-zero-one'], ['o|', 'er-zero-one'], ['one or zero', 'er-zero-one'], ['zero or one', 'er-zero-one'],
  ['}|', 'er-one-many'], ['|{', 'er-one-many'], ['one or more', 'er-one-many'],
  ['one or many', 'er-one-many'], ['many(1)', 'er-one-many'], ['1+', 'er-one-many'],
  ['}o', 'er-zero-many'], ['o{', 'er-zero-many'], ['zero or more', 'er-zero-many'],
  ['zero or many', 'er-zero-many'], ['many(0)', 'er-zero-many'], ['0+', 'er-zero-many'],
]);
const namedCardinality = '(?:(?:only\\s+one|(?:zero|one)\\s+or\\s+(?:zero|one|more|many))\\b|many\\([01]\\)|[01]\\+|1\\b)';
const relationToken = new RegExp('^(\\|\\||\\|o|o\\||\\}[o|]|' + namedCardinality +
  ')\\s*(--|\\.\\.|optionally\\s+to\\b|to\\b)\\s*(\\|\\||\\|o|o\\||[o|]\\{|' + namedCardinality + ')', 'i');
const cardinality = (value) => aliases.get(value.toLowerCase().replace(/\s+/g, ' '));

function erLines(part, note) {
  const result = [];
  for (let { value, line } of mermaidSourceLines(part, note)) {
    while (value) {
      const stop = until(value, 0, ';', '"\x60');
      const statement = value.slice(0, stop < 0 ? undefined : stop).trim();
      if (statement) result.push({ value: statement, line });
      if (stop < 0) break;
      value = value.slice(stop + 1).trimStart();
    }
  }
  return result;
}

function operand(value, line) {
  const token = nameToken.exec(value)?.[0];
  if (!token) fail('erEntity', line);
  const key = plainLabel(token, line);
  let rest = value.slice(token.length).trimStart();
  let alias;
  if (rest.startsWith('[')) {
    const close = until(rest, 1, ']');
    if (close < 0) fail('unclosed', line);
    alias = plainLabel(rest.slice(1, close), line);
    rest = rest.slice(close + 1).trimStart();
  }
  const classes = /^:::\s*([\w-]+(?:\s*,\s*[\w-]+)*)/.exec(rest);
  return { key, alias, classes: classes ? classes[1].split(/\s*,\s*/) : [],
    rest: classes ? rest.slice(classes[0].length).trimStart() : rest };
}

function fieldTokens(value, line) {
  const result = [];
  while (value.trimStart()) {
    value = value.trimStart();
    const quoted = value.startsWith('"');
    const end = quoted ? until(value, 1, '"') : -1;
    if (quoted && end < 0) fail('label', line);
    const token = quoted ? value.slice(0, end + 1) : value[0] === ',' ? ',' : word.exec(value)?.[0];
    if (!token) fail('erField', line);
    const kind = quoted ? 'comment' : token === ',' ? 'comma' : keys.has(token.toUpperCase()) ? 'key' : 'word';
    result.push({ kind, value: plainLabel(token, line), line });
    value = value.slice(token.length);
  }
  return result;
}

function fieldsFrom(tokens) {
  const fields = [];
  for (let index = 0; index < tokens.length;) {
    const type = tokens[index++];
    const name = tokens[index++];
    if (type.kind !== 'word' || name?.kind !== 'word') fail('erField', type.line);
    const constraints = new Set();
    if (name.value.startsWith('*')) constraints.add('PK');
    while (tokens[index]?.kind === 'key') {
      constraints.add(tokens[index++].value.toUpperCase());
      if (tokens[index]?.kind !== 'comma') break;
      const comma = tokens[index++];
      if (tokens[index]?.kind !== 'key') fail('erField', comma.line);
    }
    const comment = tokens[index]?.kind === 'comment' ? tokens[index++].value : '';
    fields.push({ type: type.value, name: name.value.replace(/^\*/, ''), keys: [...constraints], comment, line: type.line });
  }
  return fields;
}

export function parseMermaidEr(source, capacity) {
  try {
    let { part, title, notes, note } = readMermaidSource(source);
    const statements = erLines(part, note);
    const first = statements.shift();
    if (!/^erDiagram$/i.test(first?.value ?? '')) fail('erHeader', first?.line ?? part.base);
    const entities = new Map();
    const edges = [];
    const groups = new Map();
    const parents = [];
    const classes = new Map();
    const styles = new Map();
    const assignments = new Map();
    let direction = 'TB';
    let fieldCount = 0;
    let description = false;
    let table;
    function checkCapacity(line) {
      if (entities.size + fieldCount + 2 * groups.size + edges.length + Number(Boolean(title)) > capacity) fail('capacity', line);
    }
    function assign(key, names) {
      if (names.length) assignments.set(key, [...assignments.get(key) ?? [], ...names]);
    }
    function entity({ key, alias, classes }, line, declared) {
      if (groups.has(key)) {
        if (declared && (alias !== undefined || declared === 'fields')) fail('groupName', line);
        return;
      }
      const parent = parents.at(-1);
      const item = entities.get(key) ?? { key, label: key, line, parent, fields: [] };
      if (alias !== undefined) item.label = alias || key;
      if (declared && !item.declared) {
        item.declared = true;
        if (parent !== undefined) item.parent = parent;
      }
      assign(key, classes);
      entities.set(key, item);
      return item;
    }
    function collect(value, line) {
      const end = until(value, 0, '}', '"\x60');
      table.tokens.push(...fieldTokens(value.slice(0, end < 0 ? undefined : end), line));
      if (end < 0) return;
      if (value.slice(end + 1).trim()) fail('erField', line);
      const fields = fieldsFrom(table.tokens);
      table.item.fields.push(...fields);
      fieldCount += fields.length;
      table = undefined;
      checkCapacity(line);
    }

    for (const { value, line } of statements) {
      if (table) {
        collect(value, line);
      } else if (description) {
        description = !value.includes('}');
      } else if (/^subgraph(?:\s|$)/i.test(value)) {
        const subgraph = operand(value.replace(/^subgraph\s*/i, ''), line);
        const { key, alias, classes, rest } = subgraph;
        if (rest || groups.has(key) || entities.get(key)?.declared || parents.length >= 12) fail('groupName', line);
        entities.delete(key);
        groups.set(key, { key, label: alias || key, line, parent: parents.at(-1) });
        assign(key, classes);
        parents.push(key);
        checkCapacity(line);
      } else if (/^end$/i.test(value)) {
        if (!parents.length) fail('groupEnd', line);
        parents.pop();
      } else if (/^direction(?:\s|$)/i.test(value)) {
        const local = value.slice(9).trim().toUpperCase();
        if (!['TB', 'TD', 'BT', 'LR', 'RL'].includes(local)) fail('erDirection', line);
        if (parents.length) groups.get(parents.at(-1)).direction = local;
        else direction = local;
      } else if (/^classDef\s/i.test(value)) {
        const declaration = /^classDef\s+([\w,-]+)\s+(.+)$/i.exec(value);
        if (!declaration) fail('styleSyntax', line);
        const style = readStyles(declaration[2], line, note);
        for (const name of declaration[1].split(',')) classes.set(name, style);
      } else if (/^(?:style|class)\s/i.test(value)) {
        const [, action, references, settings] = /^(style|class)\s+(\S+)\s+(.+)$/i.exec(value) ?? [];
        if (!settings) fail('styleSyntax', line);
        if (action.toLowerCase() === 'class') {
          const names = settings.split(/\s*,\s*/);
          for (const key of references.split(',')) assign(key, names);
        } else {
          const style = readStyles(settings, line, note);
          for (const key of references.split(',')) styles.set(key, { ...styles.get(key), ...style });
        }
      } else if (/^accTitle\s*:/i.test(value)) {
        if (!title) title = plainLabel(value.replace(/^accTitle\s*:\s*/i, ''), line);
        checkCapacity(line);
      } else if (/^accDescr\s*[:{]/i.test(value)) {
        note('config', line);
        description = /^accDescr\s*{/i.test(value) && !value.includes('}');
      } else {
        const from = operand(value, line);
        if (!from.rest) entity(from, line, true);
        else if (from.rest.startsWith('{')) {
          table = { item: entity(from, line, 'fields'), tokens: [], line };
          collect(from.rest.slice(1), line);
        } else {
          const marker = relationToken.exec(from.rest);
          const startMarker = marker && cardinality(marker[1]);
          const endMarker = marker && cardinality(marker[3]);
          if (!startMarker || !endMarker) fail('erRelation', line);
          const to = operand(from.rest.slice(marker[0].length).trimStart(), line);
          if (!to.rest.startsWith(':') || !to.rest.slice(1).trim()) fail('erRelation', line);
          entity(from, line, false);
          entity(to, line, false);
          const label = plainLabel(to.rest.slice(1), line);
          const strokeStyle = /^(?:\.\.|optionally)/i.test(marker[2]) ? 'dash' : 'solid';
          edges.push({ from: from.key, to: to.key, label, weight: 2, strokeStyle, startMarker, endMarker });
        }
        checkCapacity(line);
      }
    }
    if (table) fail('erBlock', table.line);
    if (parents.length) fail('groupClose', groups.get(parents.at(-1)).line);
    const nodes = [...entities.values()];
    if (!nodes.length) fail('empty', first.line);
    const frames = [...groups.values()];
    const children = new Set([...nodes, ...frames].map(({ parent }) => parent));
    for (const item of [...nodes, ...frames]) {
      const assigned = (assignments.get(item.key) ?? []).map((name) => classes.get(name));
      item.style = Object.assign({}, classes.get('default'), ...assigned, styles.get(item.key));
    }
    for (const frame of frames) {
      if (!children.has(frame.key)) fail('groupEmpty', frame.line);
      if (frame.style.fill && frame.style.fill !== 'none') note('groupFill', frame.line);
    }
    return { direction, title, nodes, groups: frames, edges, notes, fieldCount };
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line, detail: error.detail } };
  }
}
