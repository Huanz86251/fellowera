import { literalSource, safeTextContext, sourceLines, sourcePoint, sourceScope } from './authoring.js';
import { sameTypesettingOptions } from './project.js';

// A newline inside running text isn't a paragraph boundary. Include the whole
// source paragraph, even when the PDF selection covers only a few characters.
function boundary(row) {
  return !row.raw.trim() || /^\s*\\(?:begin|end|part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|item|title|maketitle|par|clearpage|newpage)\b/.test(row.code);
}

function passage(source, from, to) {
  const rows = sourceLines(source);
  const { line, column } = sourcePoint(source, from);
  let first = line - 1, last = first;
  if (!rows[first] || !safeTextContext(rows, line)) return null;
  while (last + 1 < rows.length && rows[last + 1].start < to) last++;
  if (!boundary(rows[first])) {
    while (first && !boundary(rows[first - 1])) first--;
    while (last + 1 < rows.length && !boundary(rows[last + 1])) last++;
  }
  const start = rows[first].start;
  const raw = source.slice(start, rows[last].start + rows[last].raw.length);
  const scope = sourceScope(literalSource(source.slice(0, start)), start);
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups) return null;
  return { raw, start, line, column, environments: scope.environments.join('\n') };
}

// Resolve only literal PDF edits. Evidence, navigation, and multi-file changes
// still require the full original build. Never search by rendered text alone.
export function currentPrintedText(compiled, current, target) {
  if (!target || !sameTypesettingOptions(compiled, current)) return null;
  const { path, from, to, kind } = target;
  const before = compiled.files[path], after = current.files[path];
  if (typeof before !== 'string' || typeof after !== 'string' || !Number.isInteger(from) ||
      !Number.isInteger(to) || from < 0 || to <= from || to > before.length) return null;
  if (before === after) return target;
  if (kind !== 'paragraph' && kind !== 'heading') return null;
  const prior = passage(before, from, to);
  if (!prior || !prior.raw.trim()) return null;
  const offset = after.indexOf(prior.raw);
  if (offset < 0 || offset !== after.lastIndexOf(prior.raw) ||
      before.indexOf(prior.raw) !== before.lastIndexOf(prior.raw)) return null;
  const delta = offset - prior.start;
  const next = passage(after, from + delta, to + delta);
  if (!next || offset !== next.start || next.raw !== prior.raw || next.environments !== prior.environments) return null;
  return { ...target, from: from + delta, to: to + delta, line: next.line, column: next.column };
}
