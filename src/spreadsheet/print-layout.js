import { coordinates, maxCells, maxColumns, maxRows, readRange } from './cells.js';

export function worksheetPrintName(name) {
  if (name?.toLowerCase() === '_xlnm.print_area') return 'areas';
  if (name?.toLowerCase() === '_xlnm.print_titles') return 'titles';
  return '';
}

function printReferences(text, sheet) {
  if (!text) return null;
  const input = text.trim().replace(/^=/u, '');
  const term = /\s*(?:(?:'((?:[^']|'')*)'|([^!',]+))!)?([\$A-Z0-9:]+)\s*(,|$)/giy;
  const references = [];
  let match;
  while ((match = term.exec(input))) {
    const [, quoted, literal, reference, separator] = match;
    const target = quoted?.replaceAll("''", "'") ?? literal?.trim();
    if (target !== undefined && target.toLowerCase() !== sheet.toLowerCase()) return null;
    references.push(reference);
    if (!separator) return references;
  }
  return null;
}

// LibreOffice can save the same title rows and columns twice in reverse order.
// Resolve the sheet qualifier first, since quoted sheet names can contain commas.
export function sameWorksheetPrintTitles(sheet, previous, next) {
  if (!sheet || !previous || !next) return false;
  const a = printReferences(previous, sheet);
  const b = printReferences(next, sheet);
  if (!a || !b || a.length !== b.length || a.length > 2) return false;
  return a.sort().join(',') === b.sort().join(',');
}

function axisReference(reference, rowLimit, columnLimit) {
  const [from, to = from] = reference.split(':');
  if (/^\$?\d+(?::\$?\d+)?$/u.test(reference)) {
    const first = coordinates('A' + from)?.row, last = coordinates('A' + to)?.row;
    if (first !== undefined && last !== undefined && first <= last && last < rowLimit) return { axis: 'rows', first, last };
  }
  if (/^\$?[A-Z]{1,3}(?::\$?[A-Z]{1,3})?$/iu.test(reference)) {
    const first = coordinates(from + '1')?.col, last = coordinates(to + '1')?.col;
    if (first !== undefined && last !== undefined && first <= last && last < columnLimit) return { axis: 'columns', first, last };
  }
  return null;
}

function literalArea(reference, rowLimit, columnLimit) {
  const whole = axisReference(reference, rowLimit, columnLimit);
  if (whole?.axis === 'rows') return { top: whole.first, bottom: whole.last, left: 0, right: null };
  if (whole?.axis === 'columns') return { top: 0, bottom: null, left: whole.first, right: whole.last };
  try {
    const area = readRange(reference);
    if (area.bottom < rowLimit && area.right < columnLimit) return area;
  } catch { /* The name can hold a formula instead of a rectangle. */ }
  return null;
}

export function worksheetPrintLayout(sheet, definitions, breaks, rowLimit = maxRows, columnLimit = maxColumns) {
  const issues = [];
  let areas;
  if (Object.hasOwn(definitions, 'areas')) {
    const refs = printReferences(definitions.areas, sheet) ?? [];
    areas = refs.map((ref) => literalArea(ref, rowLimit, columnLimit)).filter(Boolean);
    // Writers expand B:D to B1:D65536 in BIFF8 or B1:D1048576 in OOXML.
    // Resolve full axes here, where the file's limits are still known. Keep
    // partially bounded rectangles and explicit print titles unchanged.
    for (const area of areas) {
      if (area.top === 0 && area.bottom === rowLimit - 1) area.bottom = null;
      if (area.left === 0 && area.right === columnLimit - 1) area.right = null;
    }
    if (!areas.length || areas.length !== refs.length) issues.push('areas');
  }
  const titles = {};
  if (Object.hasOwn(definitions, 'titles')) {
    const refs = printReferences(definitions.titles, sheet) ?? [];
    let valid = refs.length > 0;
    for (const ref of refs) {
      let span = axisReference(ref, rowLimit, columnLimit);
      if (!span) {
        const area = literalArea(ref, rowLimit, columnLimit);
        if (area?.top === 0 && area.bottom === rowLimit - 1) span = { axis: 'columns', first: area.left, last: area.right };
        else if (area?.left === 0 && area.right === columnLimit - 1) span = { axis: 'rows', first: area.top, last: area.bottom };
      }
      if (span && !titles[span.axis]) titles[span.axis] = { first: span.first, last: span.last };
      else valid = false;
    }
    if (!valid) issues.push('titles');
  }
  if (areas || Object.keys(titles).length || breaks.rows.length || breaks.columns.length || issues.length) {
    return { areas, titles, breaks, issues };
  }
  return undefined;
}

export function xmlWorksheetBreak(axis, attributes) {
  if (!/^(?:1|true)$/u.test(attributes.man)) return null;
  const { id, min = '0', max = '0' } = attributes;
  if (![id, min, max].every((part) => /^\d+$/u.test(part))) return null;
  const limit = axis === 'rows' ? maxRows : maxColumns;
  const across = axis === 'rows' ? maxColumns : maxRows;
  const [position, first, last] = [id, min, max].map(Number);
  return position > 0 && position < limit && first <= last && last < across ? { position, first, last } : null;
}

export function printGridSize(runs) {
  return runs.reduce((sum, { first, last }) => sum + last - first + 1, 0);
}

export function printGridIndex(runs, value) {
  let offset = 0;
  for (const { first, last } of runs) {
    if (value >= first && value <= last) return offset + value - first;
    offset += last - first + 1;
  }
  return -1;
}

export function printGridPosition(runs, offset) {
  for (const { first, last } of runs) {
    if (offset <= last - first) return first + offset;
    offset -= last - first + 1;
  }
  return -1;
}

// Local indices follow the selected grid, including detached print titles.
export function hiddenPrintTracks({ rows, columns }, rowHidden, columnHidden) {
  function collect(runs, hidden) {
    const indices = [];
    let offset = 0;
    for (const { first, last } of runs) {
      for (let index = first; index <= last; index++, offset++) {
        if (hidden(index)) indices.push(offset);
      }
    }
    return indices;
  }
  const hiddenRows = collect(rows, rowHidden);
  const hiddenColumns = collect(columns, columnHidden);
  return { ...(hiddenRows.length && { hiddenRows }), ...(hiddenColumns.length && { hiddenColumns }) };
}

export function validatePrintGrids(grids) {
  if (!Array.isArray(grids) || !grids.length) throw new Error('Choose an existing print area.');
  function valid(runs, limit) {
    return Array.isArray(runs) && runs.length > 0 && runs.length <= 3 && runs.every(({ first, last }, index) =>
      Number.isInteger(first) && Number.isInteger(last) && first >= 0 && first <= last && last < limit &&
      runs.slice(0, index).every((prior) => prior.last < first || prior.first > last));
  }
  let cells = 0;
  for (const { rows, columns } of grids) {
    if (!valid(rows, maxRows) || !valid(columns, maxColumns)) throw new Error('The saved print area is invalid.');
    cells += printGridSize(rows) * printGridSize(columns);
    if (cells > maxCells) throw new Error('The selected print areas exceed 1.5 million cells.');
  }
}
