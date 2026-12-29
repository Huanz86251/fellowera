import { boundedText, formatJson, limits } from './json.js';

const whiteSpace = (character) => character === ' ' || character === '\t' || character === '\r' || character === '\n';
const horizontalSpace = (character) => character === ' ' || character === '\t';
const structural = (character) => character !== undefined && '{}[],:'.includes(character);
export const formatCopyCharacters = 96 * 1024 * 1024;

function skipWhiteSpace(text, index) {
  while (whiteSpace(text[index])) index++;
  return index;
}

function tokenEnd(text, index) {
  const character = text[index];
  if (structural(character)) return index + 1;
  if (character === '"') {
    for (let end = index + 1; end < text.length; end++) {
      if (text[end] === '\\') end++;
      else if (text[end] === '"') return end + 1;
    }
    return text.length;
  }
  let end = index + 1;
  while (end < text.length && !whiteSpace(text[end]) && !structural(text[end])) end++;
  return end;
}

function alignOriginalTokens(source, updated) {
  const changes = [];
  let next = 0;
  let sourcePart = 0;
  let old = source.startsWith('\uFEFF') ? 1 : 0;
  while (next < updated.length) {
    old = skipWhiteSpace(source, old);
    if (old === source.length) return null;
    if (structural(source[old]) || structural(updated[next])) {
      if (source[old++] !== updated[next++]) return null;
      continue;
    }
    const oldEnd = tokenEnd(source, old);
    const nextEnd = tokenEnd(updated, next);
    const oldValue = source.slice(old, oldEnd);
    const value = updated.slice(next, nextEnd);
    if (oldValue !== value && !(source[old] === '"' && updated[next] === '"' && JSON.parse(oldValue) === JSON.parse(value))) {
      changes.push(source.slice(sourcePart, old), value);
      sourcePart = oldEnd;
    }
    next = nextEnd;
    old = oldEnd;
  }
  if (skipWhiteSpace(source, old) !== source.length) return null;
  if (!changes.length) return source;
  return changes.join('') + source.slice(sourcePart);
}

function* separators(text) {
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character === '\\') index++;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === ':' || character === ',') yield index;
  }
}

function separatorLayout(text) {
  const placement = {};
  for (const index of separators(text)) {
    const character = text[index];
    if (placement[character] !== undefined) continue;
    let start = index;
    let end = index + 1;
    while (horizontalSpace(text[start - 1])) start--;
    while (horizontalSpace(text[end])) end++;
    // A prefix ending inside the separator's trailing spaces does not establish its style.
    if (end === text.length) break;
    placement[character] = text.slice(start, end);
    if (placement[':'] !== undefined && placement[','] !== undefined) break;
  }
  return placement;
}

function formatSingleLine(text, colon, comma) {
  if (colon === ':' && comma === ',') return text;
  let output = '';
  let from = 0;
  for (const index of separators(text)) {
    output += text.slice(from, index) + (text[index] === ':' ? colon : comma);
    from = index + 1;
  }
  return output + text.slice(from);
}

export function detectJsonEditLayout(text, bom = false) {
  const hasBom = text.startsWith('\uFEFF');
  const first = hasBom ? 1 : 0;
  let start = first;
  let end = text.length;
  while (start < end && whiteSpace(text[start])) start++;
  while (end > start && whiteSpace(text[end - 1])) end--;
  const prefix = (bom || hasBom ? '\uFEFF' : '') + text.slice(first, start);
  const suffix = text.slice(end);
  const source = bom && !hasBom ? '\uFEFF' + text : text;
  const sample = text.slice(start, Math.min(end, start + limits.linePreviewBytes));
  const ending = /\r\n|\n|\r/u.exec(sample)?.[0] ??
    (sample.length < end - start ? /\r\n|\n|\r/u.exec(text.slice(start + sample.length, end))?.[0] : undefined);
  if (!ending) {
    const placement = separatorLayout(sample);
    return { source, prefix, suffix, colon: placement[':'] ?? ':', comma: placement[','] ?? ',' };
  }
  let indent;
  for (const match of sample.matchAll(/(?:\r\n|\n|\r)([\t ]+)(?=[^\t \r\n}\]])/gu)) {
    const spacing = match[1].startsWith('\t') ? '\t' : match[1];
    if (indent === undefined || spacing.length < indent.length) indent = spacing;
  }
  return { source, prefix, suffix, ending, indent: indent ?? '' };
}

export function formatEditedJson(value, layout) {
  const compact = formatJson(value);
  if (!layout) return compact + '\n';
  const { source, prefix, suffix, ending, indent, colon, comma } = layout;
  // Keep inline arrays and objects, whitespace and existing literal spelling when the token shape survives.
  const aligned = alignOriginalTokens(source, compact);
  if (aligned !== null) return aligned;
  if (!ending) return prefix + formatSingleLine(compact, colon, comma) + suffix;
  const styled = boundedText(value, formatCopyCharacters, indent || ' ');
  if (styled === null) return prefix + compact + suffix;
  // Only LF starts a formatter line. U+2028 and U+2029 can occur inside JSON strings.
  const content = indent ? styled : styled.replace(/\n +/gu, '\n');
  return prefix + (ending === '\n' ? content : content.replaceAll('\n', ending)) + suffix;
}

export function formatJsonLine(value, spaced) {
  const compact = formatJson(value);
  return spaced ? formatSingleLine(compact, ': ', ', ') : compact;
}
