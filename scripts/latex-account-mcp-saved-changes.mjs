import { diffArrays } from 'diff';
import { textByteLimit } from '../src/latex/project.js';
import { projectPath } from '../src/latex/projectPaths.js';

const maxSourceLines = 4096;
const maxEditLength = 1600;
const maxGroups = 160;
const maxProjectionBytes = 16 * 1024;
const diffTimeoutMs = 120;
export const maxSavedDiffPageBytes = 24 * 1024;
export const maxSavedDiffPageLines = 400;
export const savedComparisonApprovalMs = 30 * 60_000;

function boundedSource(source) {
  return typeof source === 'string' && source.length <= textByteLimit && Buffer.byteLength(source) <= textByteLimit;
}

function lineTokens(source) {
  const lines = [];
  let start = 0;
  // Match the reader's line breaks and keep each terminator on its source line.
  for (const ending of source.matchAll(/\r\n?|\n/gu)) {
    if (lines.length === maxSourceLines) return null;
    const end = ending.index + ending[0].length;
    lines.push(source.slice(start, end));
    start = end;
  }
  if (start < source.length) {
    if (lines.length === maxSourceLines) return null;
    lines.push(source.slice(start));
  }
  return lines;
}

// The caller verifies approval and saved file identity before supplying the two texts.
export function projectSavedLineChanges(before, after, { workerDeadline = false } = {}) {
  if (!boundedSource(before) || !boundedSource(after)) return null;
  const beforeLines = lineTokens(before);
  if (beforeLines === null) return null;
  if (before === after) return { changed: false, changes: [] };
  const afterLines = lineTokens(after);
  if (afterLines === null || Math.abs(beforeLines.length - afterLines.length) > maxEditLength) return null;

  let parts;
  try {
    // The parent terminates overdue approval workers. Reserve the shorter deadline
    // for synchronous relay calls so a scheduling pause cannot invalidate a report.
    const limits = workerDeadline ? { maxEditLength } : { maxEditLength, timeout: diffTimeoutMs };
    parts = diffArrays(beforeLines, afterLines, limits);
  } catch {
    return null;
  }
  if (!parts) return null;

  const changes = [];
  let beforeLine = 1;
  let afterLine = 1;
  let group;
  for (const { added, removed, count } of parts) {
    if (added || removed) {
      if (!group) {
        if (changes.length === maxGroups) return null;
        group = { before: null, after: null };
        changes.push(group);
      }
      const side = added ? 'after' : 'before';
      const fromLine = added ? afterLine : beforeLine;
      group[side] = { fromLine: group[side]?.fromLine ?? fromLine, toLine: fromLine + count - 1 };
    } else group = undefined;
    if (!added) beforeLine += count;
    if (!removed) afterLine += count;
  }

  const result = { changed: changes.length > 0, changes };
  return Buffer.byteLength(JSON.stringify(result)) <= maxProjectionBytes ? result : null;
}

function rangeLength(range) {
  if (range === null) return 0;
  if (!Number.isSafeInteger(range?.fromLine) || !Number.isSafeInteger(range.toLine) ||
      range.fromLine < 1 || range.toLine < range.fromLine) return -1;
  return range.toLine - range.fromLine + 1;
}

function matchingLines(before, after, beforeAt, afterAt, count) {
  for (let line = 0; line < count; line++) {
    if (before[beforeAt + line] !== after[afterAt + line]) return false;
  }
  return true;
}

function positionChanges(before, after, changes) {
  if (!Array.isArray(changes) || changes.length > maxGroups) return null;
  const groups = [];
  let beforeEnd = 0;
  let afterEnd = 0;
  let total = 0;
  for (const change of changes) {
    const beforeCount = rangeLength(change?.before);
    const afterCount = rangeLength(change?.after);
    if (beforeCount < 0 || afterCount < 0 || beforeCount + afterCount === 0) return null;
    const gap = beforeCount ? change.before.fromLine - 1 - beforeEnd : change.after.fromLine - 1 - afterEnd;
    const beforeAt = beforeEnd + gap;
    const afterAt = afterEnd + gap;
    if (gap < 0 || (afterCount && change.after.fromLine - 1 !== afterAt) ||
        beforeAt + beforeCount > before.length || afterAt + afterCount > after.length ||
        !matchingLines(before, after, beforeEnd, afterEnd, gap)) return null;
    total += beforeCount + afterCount;
    if (total > maxEditLength) return null;
    groups.push({ beforeAt, afterAt, beforeCount, afterCount });
    beforeEnd = beforeAt + beforeCount;
    afterEnd = afterAt + afterCount;
  }
  const tail = before.length - beforeEnd;
  return tail === after.length - afterEnd && matchingLines(before, after, beforeEnd, afterEnd, tail) ? { groups, total } : null;
}

function hunkRange(at, count) {
  // A zero-line range names the preceding line, including line zero at the start of a file.
  return `${at + (count ? 1 : 0)},${count}`;
}

function formatHunkPage(group, before, after, start, limit, byteBudget, lineBudget) {
  const { beforeAt, afterAt, beforeCount, afterCount } = group;
  const oldAt = beforeAt + Math.min(start, beforeCount);
  const newAt = afterAt + Math.max(0, start - beforeCount);
  const end = Math.min(beforeCount + afterCount, start + limit);
  let removed = 0;
  let added = 0;
  let bytes = 0;
  let rawLines = 1;
  let header = '';
  const records = [];
  for (let line = start; line < end; line++) {
    const removal = line < beforeCount;
    const text = removal ? before[beforeAt + line] : after[afterAt + line - beforeCount];
    const terminated = text.endsWith('\n');
    const record = (removal ? '-' : '+') + text + (terminated ? '' : '\n\\ No newline at end of file\n');
    const nextHeader = `@@ -${hunkRange(oldAt, removed + Number(removal))} +${hunkRange(newAt, added + Number(!removal))} @@\n`;
    const nextBytes = bytes + Buffer.byteLength(record);
    const nextRawLines = rawLines + (terminated ? 1 : 2);
    if (nextBytes + nextHeader.length > byteBudget || nextRawLines > lineBudget) break;
    records.push(record);
    if (removal) removed++; else added++;
    bytes = nextBytes;
    rawLines = nextRawLines;
    header = nextHeader;
  }
  return records.length ? { text: header + records.join(''), lineCount: records.length, bytes: bytes + header.length, rawLines } : null;
}

// Project only the changed lines previously approved for the verified save pair.
export function projectSavedUnifiedDiff({ path, before, after, changes, start, limit }) {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > maxSavedDiffPageLines ||
      !boundedSource(before) || !boundedSource(after) || !before.isWellFormed() || !after.isWellFormed()) return null;
  try { projectPath(path); } catch { return null; }
  if (!path.isWellFormed()) return null;
  if (before === after && Array.isArray(changes) && changes.length === 0 && start === 0) return { diff: '', lineCount: 0, next: null };
  // LF-delimited patch records can preserve CRLF, but cannot represent standalone CR line breaks.
  if (/\r(?!\n)/u.test(before) || /\r(?!\n)/u.test(after)) return { lineEndings: 'standalone-cr' };
  const beforeLines = lineTokens(before);
  const afterLines = lineTokens(after);
  if (!beforeLines || !afterLines) return null;
  const positioned = positionChanges(beforeLines, afterLines, changes);
  if (!positioned || start >= positioned.total) return null;

  const delimiter = path.includes(' ') ? '\t' : '';
  const headings = `--- a/${path}${delimiter}\n+++ b/${path}${delimiter}\n`;
  const parts = [headings];
  let byteBudget = maxSavedDiffPageBytes - Buffer.byteLength(headings);
  let lineBudget = maxSavedDiffPageLines - 2;
  let skipped = 0;
  let lineCount = 0;
  for (const group of positioned.groups) {
    const count = group.beforeCount + group.afterCount;
    if (start < skipped + count) {
      const offset = Math.max(0, start - skipped);
      const hunk = formatHunkPage(group, beforeLines, afterLines, offset, limit - lineCount, byteBudget, lineBudget);
      if (!hunk) break;
      parts.push(hunk.text);
      lineCount += hunk.lineCount;
      byteBudget -= hunk.bytes;
      lineBudget -= hunk.rawLines;
      if (lineCount === limit || hunk.lineCount < count - offset) break;
    }
    skipped += count;
  }
  if (!lineCount) return null;
  const next = start + lineCount;
  return { diff: parts.join(''), lineCount, next: next === positioned.total ? null : next };
}
