import { literalSource, nearbySource, plainText, sourceLines } from './authoring.js';

const environments = new Set(['equation', 'align', 'alignat', 'flalign', 'gather', 'multline', 'eqnarray', 'displaymath', 'math']);
const delimiters = new Map([['\\[', '\\]'], ['\\(', '\\)'], ['$$', '$$'], ['$', '$']]);
const tokens = /\\(begin|end)\s*\{([^{}\n]+)\}|\\[a-zA-Z@]+|\\[^\n]|\$\$?/g;

function lineAt(rows, offset) {
  let low = 0, high = rows.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (rows[middle].start > offset) high = middle - 1;
    else low = middle;
  }
  return low + 1;
}

function boundary(code) {
  const text = code.trim();
  return text ? plainText(text) === null ? 'command' : 'text' : null;
}

export function mathBlocks(source, { includeUnclosed = false, onMask } = {}) {
  const rows = sourceLines(source);
  const code = literalSource(source, onMask);
  const ranges = [];
  let open;
  for (const match of code.matchAll(tokens)) {
    const [token, tag, name] = match;
    if (!open) {
      const from = match.index, bodyFrom = from + token.length;
      if (tag === 'begin' && environments.has(name.replace(/\*$/, ''))) open = { from, bodyFrom, environment: name };
      else if (delimiters.has(token)) open = { from, bodyFrom, close: delimiters.get(token), display: token === '\\[' || token === '$$' };
      continue;
    }
    if (open.environment ? tag !== 'end' || name !== open.environment : token !== open.close) continue;
    const to = match.index + token.length;
    const line = lineAt(rows, open.from);
    const last = lineAt(rows, to - 1);
    const before = rows[line - 1].code.slice(0, open.from - rows[line - 1].start);
    const after = rows[last - 1].code.slice(to - rows[last - 1].start);
    const isolated = !before.trim() && !after.trim();
    const display = Boolean(open.display || open.environment && open.environment !== 'math');
    const beforeDisplay = display && boundary(before.replace(/^\s*(?:\\(?:documentclass(?:\[[^\]]*\])?\{[^{}]+\}|begin\s*\{document\})\s*)+/, ''));
    const afterDisplay = display && boundary(after.replace(/(?:\\(?:par\b|end\s*\{document\})\s*)+$/, ''));
    ranges.push({ from: open.from, to, line, last, column: open.from - rows[line - 1].start + 1,
      endingColumn: to - rows[last - 1].start, display, beforeDisplay, afterDisplay, isolated: isolated || display,
      bodyFrom: open.bodyFrom, bodyTo: match.index, environment: open.environment,
      kind: 'formula', text: source.slice(open.from, to) });
    open = null;
  }
  if (open && includeUnclosed) {
    ranges.push({ from: open.from, to: source.length, bodyFrom: open.bodyFrom, bodyTo: source.length });
  }
  return ranges;
}

export function canOpenInlineMath(before, after) {
  if (/^[\p{L}\p{M}\p{N}_$]/u.test(after)) return false;
  const slashes = /\\+$/.exec(before)?.[0].length ?? 0;
  if (slashes % 2) return false;
  let atLiteralText = false;
  const ranges = mathBlocks(before, {
    includeUnclosed: true,
    onMask(from, to) {
      if (from <= before.length && before.length < to) atLiteralText = true;
    },
  });
  return !atLiteralText && ranges.at(-1)?.bodyTo !== before.length;
}

function formulaRecordLine(range, line) {
  // A display opener can end the previous paragraph at its own input line.
  return line <= range.last && (range.line === range.last ? line === range.line : line > range.line);
}

function insideFormulaColumns(range, line, column) {
  return column > 0 && (line !== range.line || column >= range.column) && (line !== range.last || column <= range.endingColumn);
}

function formulaRecord(range, point, includePrintedOccurrences = false) {
  if (point.kind === 'g' || !formulaRecordLine(range, point.line)) return false;
  if (insideFormulaColumns(range, point.line, point.column)) return true;
  if (!range.isolated) return false;
  if (!range.display) return true;
  // Prose can share the closing tag when it continues on that source row.
  const shared = range.line === range.last || point.line === range.last && range.afterDisplay;
  if (!shared) return true;
  const opaque = range.line === range.last && range.beforeDisplay === 'command' || range.afterDisplay === 'command';
  return !opaque && (point.offsetLine || includePrintedOccurrences && Boolean(point.displayFrame));
}

export function formulaBoxesAt(source, line, column, mapped, { includePrintedOccurrences = false } = {}) {
  const ranges = mathBlocks(source).filter((range) => range.display && line >= range.line && line <= range.last &&
    (range.line < range.last || insideFormulaColumns(range, line, column)));
  if (!ranges.length) return null;
  if (ranges.length > 1) return [];
  const [range] = ranges;
  const ordered = [...(mapped ?? [])].filter(([row]) => formulaRecordLine(range, row))
    .sort(([a], [b]) => Math.abs(a - line) - Math.abs(b - line));
  for (const [, boxes] of ordered) {
    const eligible = boxes.filter((box) => formulaRecord(range, box, includePrintedOccurrences));
    if (eligible.length) return eligible;
  }
  return [];
}

export function formulaTarget(files, candidates) {
  const matches = new Map();
  const parsed = new Map();
  for (const point of nearbySource(candidates)) {
    if (point.vertical > 2 || point.horizontal > 6) continue;
    const source = files[point.path];
    if (typeof source !== 'string') continue;
    if (!parsed.has(point.path)) parsed.set(point.path, mathBlocks(source));
    for (const range of parsed.get(point.path)) {
      if (!formulaRecord(range, point)) continue;
      matches.set(point.path + ':' + range.from, { ...range, path: point.path });
    }
  }
  return matches.size === 1 ? matches.values().next().value : null;
}
