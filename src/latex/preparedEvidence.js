import { maxScopedBibtexEntryBytes, requireScopedBibtexEntry } from './scopedBibliography.js';
import { sourceLineRange, splitsSurrogatePair } from './sourceSyntax.js';

export const maxPreparedSourceUnits = 3_072;
export const taskSourceContextUnits = 512;

export function taskSourceExcerpt(source, from, to) {
  let start = Math.max(0, from - taskSourceContextUnits);
  let end = Math.min(source.length, to + taskSourceContextUnits);
  if (splitsSurrogatePair(source, start)) start++;
  if (splitsSurrogatePair(source, end)) end--;
  return { from: start, to: end, text: source.slice(start, end) };
}

export function exactPreparedEvidenceText(source, read, { from, to }) {
  const limit = read.key === undefined ? maxPreparedSourceUnits : maxScopedBibtexEntryBytes;
  if (typeof source !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to <= from || to > source.length || to - from > limit ||
      splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) return null;

  const { fromLine, toLine } = sourceLineRange(source, from, to);
  if (fromLine !== read.fromLine || toLine !== read.toLine) return null;
  const text = source.slice(from, to);
  if (read.key !== undefined) {
    try { requireScopedBibtexEntry(text, read.key); }
    catch { return null; }
  }
  return text;
}
