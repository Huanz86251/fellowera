import { normalizeDigits } from '../shared/locale-number.js';
import { prepareToolQuery, scoreToolNames } from '../shared/tool-search.js';
import { buildPaletteSymbols, paletteItemId, paletteSourceIdentity } from './paletteSymbols.js';
import { findLatexTools } from './toolCatalog.js';

const prefixes = { '>': 'command', '@': 'section', '#': 'label', ':': 'line' };
const projectKinds = ['file', 'section', 'label'];
const projectResultLimit = 32;
const recentLimit = 5;
const recentIdLimit = 1024;
const projectIndexes = new WeakMap();
const noStopWords = new Set();
const emptyFiles = Object.freeze({});

function projectIndex(files) {
  const entries = Object.entries(files);
  const previous = projectIndexes.get(files);
  if (previous && entries.length === previous.entries.length && entries.every(([path, source], index) =>
    path === previous.entries[index][0] && source === previous.entries[index][1])) return previous;
  const file = entries.map(([path]) => ({ id: paletteItemId('file', [path]), kind: 'file', displayLabel: path, path }));
  const index = { entries, file, symbols: undefined };
  projectIndexes.set(files, index);
  return index;
}

function rankProjectItems(items, term) {
  if (!term) return items;
  const needle = term.normalize('NFKC').toLowerCase();
  const query = prepareToolQuery(term, noStopWords);
  const ranked = [];
  for (const item of items) {
    const names = item.kind === 'file' ? [item.path, item.path.split('/').at(-1)] : [item.displayLabel];
    const normalized = names.map(name => name.normalize('NFKC').toLowerCase());
    let score;
    if (names.includes(term)) score = 0;
    else if (normalized.includes(needle)) score = 1;
    else if (normalized.some(name => name.startsWith(needle))) score = 2;
    else if (normalized.some(name => name.includes(needle))) score = 3;
    else if (query.text) {
      const fuzzy = scoreToolNames(query, [...names, item.path], '');
      if (fuzzy !== undefined) score = fuzzy + 4;
    }
    if (score !== undefined) ranked.push({ item, score });
  }
  return ranked.sort((left, right) => left.score - right.score).map(({ item }) => item);
}

function readLine(source, line) {
  let count = 1;
  let start = 0;
  for (const { 0: newline, index } of source.matchAll(/\r\n?|\n/g)) {
    if (count === line) return { text: source.slice(start, index) };
    count++;
    start = index + newline.length;
  }
  return count === line ? { text: source.slice(start) } : { count };
}

// A position is one-based, in the same UTF-16 units as the source editor.
// A file or column in the query needs an explicit destination in the picker.
function lineItem(path, line, source, copy, column) {
  const parts = [path, line, paletteSourceIdentity(source)];
  if (column !== undefined) parts.push(column);
  return {
    id: paletteItemId('line', parts), kind: 'line', path, line, column: column ?? 1,
    ...(column === undefined
      ? { displayLabel: copy('Jump to line {line}', { line }), description: path + ':' + line }
      : { displayLabel: path + ':' + line + ':' + column, position: true, description: source.trim().slice(0, 120) }),
  };
}

function validColumn(source, column) {
  return Number.isSafeInteger(column) && column > 0 && column <= source.length + 1 &&
    !(/[\uD800-\uDBFF]/u.test(source[column - 2]) && /[\uDC00-\uDFFF]/u.test(source[column - 1]));
}

function recentLine(id, files, copy) {
  if (!id.startsWith('line:')) return;
  let parts;
  try { parts = JSON.parse(id.slice(5)); }
  catch { return; }
  if (!Array.isArray(parts) || ![3, 4].includes(parts.length)) return;
  const [path, line, , column] = parts;
  if (typeof path !== 'string' || !Number.isSafeInteger(line) || line < 1 || !Object.hasOwn(files, path)) return;
  if (typeof files[path] !== 'string') return;
  const { text } = readLine(files[path], line);
  if (text === undefined || (column !== undefined && !validColumn(text, column))) return;
  const item = lineItem(path, line, text, copy, column);
  if (item.id === id) return item;
}

function positionResults(paths, files, line, column, copy) {
  const items = [];
  let notice;
  for (const path of paths) {
    const { text, count } = readLine(files[path], line);
    if (text === undefined) {
      notice ??= copy('Enter a line from 1 to {count}.', { count });
    } else if (column !== undefined && !validColumn(text, column)) {
      notice ??= copy('Enter a column from 1 to {count}.', { count: text.length + 1 });
    } else {
      items.push(lineItem(path, line, text, copy, column));
      if (items.length === projectResultLimit) break;
    }
  }
  return items.length ? { groups: [{ kind: 'file', items }] } : { groups: [], notice };
}

// Keep the path verbatim, including localized digits in actual filenames.
// Accept both Overleaf's file:line,column and the common file:line:column.
function filePosition(input, files) {
  const suffix = /[:：]\s*(\p{Nd}+)(?:\s*[,，،:：]\s*(\p{Nd}*))?$/u.exec(input);
  if (!suffix || !suffix.index || Object.hasOwn(files, input)) return;
  const term = input.slice(0, suffix.index).trim();
  const candidates = projectIndex(files).file.filter(({ path }) => typeof files[path] === 'string');
  const exact = candidates.filter(({ path }) => path === term || path.split('/').at(-1) === term);
  const paths = rankProjectItems(exact.length ? exact : candidates, term).slice(0, projectResultLimit).map(({ path }) => path);
  if (paths.length) return {
    paths, line: Number(normalizeDigits(suffix[1])),
    column: suffix[2] === undefined ? 1 : Number(normalizeDigits(suffix[2])),
  };
}

function recentIds(recent) {
  const ids = new Set();
  if (!Array.isArray(recent)) return ids;
  for (const id of recent) {
    if (typeof id === 'string' && id && id.length <= recentIdLimit) ids.add(id);
    if (ids.size === recentLimit) break;
  }
  return ids;
}

export function rememberPaletteItem(recent, item) {
  const ids = [...recentIds(recent)];
  if (!item || item.reason || typeof item.id !== 'string' || !item.id || item.id.length > recentIdLimit) return ids;
  return [item.id, ...ids.filter(id => id !== item.id)].slice(0, recentLimit);
}

export function findPaletteGroups({ commands, files = emptyFiles, active, recent, query, t, copy, symbols }) {
  const input = query.trim();
  const kind = prefixes[input[0]?.normalize('NFKC')];
  const term = kind ? input.slice(1).trim() : input;
  if (kind === 'line') {
    if (!term || !Object.hasOwn(files, active) || typeof files[active] !== 'string') return { groups: [] };
    const match = /^(\d+)(?:\s*[,،:]\s*(\d*))?$/u.exec(normalizeDigits(term));
    const column = match?.[2] === undefined ? undefined : Number(match[2]);
    return positionResults([active], files, Number(match?.[1]), column, copy);
  }
  if (!kind) {
    const position = filePosition(input, files);
    if (position) {
      const result = positionResults(position.paths, files, position.line, position.column, copy);
      // A label such as fig:42 can also look like a file position.
      const index = projectIndex(files);
      const parsed = symbols === undefined ? (index.symbols ??= buildPaletteSymbols(files)) : symbols;
      const labels = parsed?.label?.filter(item => item.displayLabel === input).slice(0, projectResultLimit);
      if (labels?.length) return { groups: [{ kind: 'label', items: labels }, ...result.groups] };
      return result;
    }
  }

  const groups = [];
  if (!kind || kind === 'command') {
    groups.push({ kind: 'command', items: findLatexTools(commands, term, t).map(item => ({ ...item, kind: 'command' })) });
  }
  if (kind !== 'command') {
    const index = projectIndex(files);
    const parsed = symbols === undefined ? (index.symbols ??= buildPaletteSymbols(files)) : symbols;
    for (const groupKind of kind ? [kind] : projectKinds) {
      const items = groupKind === 'file' ? index.file : parsed?.[groupKind] ?? [];
      groups.push({ kind: groupKind, items: rankProjectItems(items, term) });
    }
  }

  const recentItems = [];
  if (!input) {
    const ids = recentIds(recent);
    const available = new Map(groups.flatMap(({ items }) => items
      .filter(item => ids.has(item.id) && !item.reason).map(item => [item.id, item])));
    for (const id of ids) {
      const item = available.get(id) ?? recentLine(id, files, copy);
      if (item) recentItems.push(item);
    }
  }
  const shownRecent = new Set(recentItems.map(({ id }) => id));
  const results = groups.map(({ kind, items }) => {
    const remaining = items.filter(({ id }) => !shownRecent.has(id));
    return { kind, items: kind === 'command' ? remaining : remaining.slice(0, projectResultLimit) };
  }).filter(({ items }) => items.length);
  if (recentItems.length) results.unshift({ kind: 'recent', items: recentItems });
  return { groups: results };
}
