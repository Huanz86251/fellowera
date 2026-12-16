import { graphemeBoundaryTest } from '../shared/text-segments.js';

const maximumMatches = 3000;
const replacementBudget = 8 * 1024 * 1024;
const wordCharacter = '[\\p{L}\\p{M}\\p{N}_]';

export function escapeProjectSearchQuery(query) {
  return query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
}

function searchPattern({ query, regex, caseSensitive, wholeWord }) {
  const pattern = regex ? query : escapeProjectSearchQuery(query).replace(/\r\n?|\n/g, '(?:\\r\\n?|\\n)');
  const bounded = wholeWord ? '(?<!' + wordCharacter + ')(?:' + pattern + ')(?!' + wordCharacter + ')' : pattern;
  return new RegExp(bounded, caseSensitive ? 'gmu' : 'gimu');
}

function capturedText(token, key, match) {
  if (key === '$') return '$';
  if (key === '&') return match[0];
  if (key.startsWith('<')) return match.groups ? match.groups[key.slice(1, -1)] ?? '' : token;
  const group = Number(key);
  if (group > 0 && group < match.length) return match[group] ?? '';
  const first = Number(key[0]);
  if (key.length === 2 && first > 0 && first < match.length) return (match[first] ?? '') + key[1];
  return token;
}

function replacementText(template, match, limit) {
  const parts = [];
  let from = 0;
  let size = 0;
  for (const { 0: token, 1: key, index } of template.matchAll(/\$([$&]|\d{1,2}|<[^>]+>)/g)) {
    const insert = capturedText(token, key, match);
    size += index - from + insert.length;
    if (size > limit) return null;
    parts.push(template.slice(from, index), insert);
    from = index + token.length;
  }
  return size + template.length - from <= limit ? parts.join('') + template.slice(from) : null;
}

// Match offsets address the original Y.Text. Keep CRLF and TeX backslashes intact.
function positions(source) {
  let line = 1;
  let start = 0;
  const breaks = source.matchAll(/\r\n?|\n/g);
  let newline = breaks.next().value;
  return (offset) => {
    while (newline && newline.index + newline[0].length <= offset) {
      line++;
      start = newline.index + newline[0].length;
      newline = breaks.next().value;
    }
    return { line, column: Math.min(offset, newline?.index ?? offset) - start + 1 };
  };
}

export function findProjectMatches({ files, query, regex, caseSensitive, wholeWord, replacement = null }) {
  const matches = [];
  if (!query) return { matches, capped: false };
  const pattern = searchPattern({ query, regex, caseSensitive, wholeWord });
  let inserted = 0;
  for (const [path, source] of Object.entries(files)) {
    if (typeof source !== 'string') continue;
    const position = positions(source);
    const lineBreak = source.match(/\r\n?|\n/)?.[0] ?? '\n';
    const template = replacement?.replace(/\r\n?|\n/g, lineBreak) ?? null;
    const boundary = graphemeBoundaryTest();
    const validOffset = regex
      ? offset => source[offset - 1] !== '\r' || source[offset] !== '\n'
      : offset => boundary(source, offset);
    for (const match of source.matchAll(pattern)) {
      const from = match.index;
      const to = from + match[0].length;
      if (!validOffset(from) || !validOffset(to)) continue;
      if (matches.length === maximumMatches) return { matches, capped: true };
      const start = position(from);
      const end = position(to);
      const insert = template === null ? null : regex ? replacementText(template, match, replacementBudget) : template;
      if (template !== null && insert === null) return { matches, capped: true };
      const changes = insert !== null && match[0] !== insert;
      if (changes) {
        inserted += insert.length;
        if (inserted > replacementBudget) return { matches, capped: true };
      }
      matches.push({ id: matches.length, path, ...start, endLine: end.line, endColumn: end.column, from, to,
        insert: changes ? insert : null, changes });
    }
  }
  return { matches, capped: false };
}

export function selectedProjectReplacements(matches, picked) {
  const changes = Object.create(null);
  let first = null;
  let count = 0;
  for (const match of matches) {
    if (!match.changes || !picked.has(match.id)) continue;
    first ??= match;
    const { path, from, to, insert } = match;
    (changes[path] ??= []).push({ from, to, insert });
    count++;
  }
  return { changes, first, count };
}
