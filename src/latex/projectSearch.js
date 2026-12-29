import { graphemeBoundaryTest, graphemeClipper } from '../shared/text-segments.js';

const maximumMatches = 3000;
const replacementBudget = 8 * 1024 * 1024;
const wordCharacter = '[\\p{L}\\p{M}\\p{N}_]';

export function escapeProjectSearchQuery(query) {
  return query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
}

function searchPattern({ query, regex, caseSensitive, wholeWord }) {
  // A CRLF is one logical break. Backtracking must not turn it into a blank line.
  const pattern = regex ? query : escapeProjectSearchQuery(query).replace(/\r\n?|\n/g, '(?:\\r\\n|\\r(?!\\n)|\\n)');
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

// A rejected substring can overlap the next intact match. Resume one
// code point later in that case, and consume accepted matches as usual.
function* literalMatches(source, pattern) {
  // Starts and ends advance independently when matches overlap.
  const startBoundary = graphemeBoundaryTest();
  const endBoundary = graphemeBoundaryTest();
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(source))) {
    const start = match.index;
    if (startBoundary(source, start) && endBoundary(source, pattern.lastIndex)) yield match;
    else pattern.lastIndex = start + (source.codePointAt(start) > 0xffff ? 2 : 1);
  }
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
    const insideBreak = offset => source[offset - 1] === '\r' && source[offset] === '\n';
    const occurrences = regex ? source.matchAll(pattern) : literalMatches(source, pattern);
    for (const match of occurrences) {
      const from = match.index;
      const to = from + match[0].length;
      if (regex && (insideBreak(from) || insideBreak(to))) continue;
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

// Clip each side once for the visible rows. Replacement previews share
// the same context, and adjacent hits can reuse the two segment iterators.
export function projectMatchContexts(files, hits) {
  const clipBefore = graphemeClipper();
  const clipAfter = graphemeClipper();
  const contexts = new Map();
  for (const { id, path, from, to } of hits) {
    const source = files[path];
    const before = source.slice(Math.max(0, from - 49), from).split(/\r\n?|\n/).at(-1);
    const after = source.slice(to, to + 73).split(/\r\n?|\n/, 1)[0];
    contexts.set(id, {
      before: before.length > 48 ? '…' + source.slice(clipBefore(source, from - 48, 'right'), from) : before,
      after: after.length > 72 ? source.slice(to, clipAfter(source, to + 72, 'left')) + '…' : after,
    });
  }
  return contexts;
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
