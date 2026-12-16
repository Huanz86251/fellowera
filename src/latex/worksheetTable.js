import { address, readRange } from '../spreadsheet/cells.js';
import { nativeTablePlan, nativeTableRow } from './nativeTables.js';
import { applySourcePatches, validateFiles } from './project.js';
import { sha256 } from './reviewExchange.js';
import { validWorksheetColumns, worksheetColumnAlignment, worksheetColumnPositions } from './worksheetColumns.js';
import { validWorksheetDecimalPlaces } from './tableLimits.js';
import { canonicalWorksheetLink, newWorksheetBinding, worksheetBindingMarker, worksheetBindingReference, formatWorksheetRange as formatRange } from './worksheetBindings.js';

export { newWorksheetBinding, worksheetBindingMarker };

const prefix = '% Strata worksheet ';
const precisionPrefix = '% FellowEra worksheet ';
const normalize = (value) => value.replace(/\r\n?/g, '\n').replaceAll('\t', '  ');

export function worksheetDigest(rows) {
  return sha256(new TextEncoder().encode(JSON.stringify(rows.map((row) => row.map(normalize)))));
}

export async function createWorksheetLink(path, worksheet, repeat, headerRows = repeat, matching) {
  const { range, rows, sheets, index, fullRange } = worksheet;
  const area = readRange(range);
  const canonicalRange = formatRange(area);
  const columns = matching?.columns;
  const decimalPlaces = matching?.decimalPlaces;
  if (decimalPlaces !== undefined && !validWorksheetDecimalPlaces(decimalPlaces)) throw new RangeError('Invalid worksheet display precision.');
  const projected = columns && (columns.length !== area.right - area.left + 1 || columns.some((column, index) => column !== index));
  return {
    version: decimalPlaces !== undefined ? 3 : projected ? 2 : 1, path, sheet: sheets[index].name, range: canonicalRange,
    whole: Boolean(fullRange && canonicalRange === fullRange),
    repeat, headerRows, digest: await worksheetDigest(rows),
    ...(matching?.column != null && { keyColumn: matching.column, rowOrder: matching.order }),
    ...(projected && { columns }),
    ...(decimalPlaces !== undefined && { decimalPlaces }),
  };
}

export function worksheetLinkLine(link) {
  return (link.version === 3 ? precisionPrefix : prefix) + JSON.stringify(link);
}

export function readWorksheetLink(source, table, bindings) {
  if (typeof source !== 'string') return null;
  const start = source.lastIndexOf('\n', table.from - 1) + 1;
  if (start < 1 || source.slice(start, table.from).trim()) return null;
  const from = source.lastIndexOf('\n', start - 2) + 1;
  const to = start - 1 - Number(source[start - 2] === '\r');
  const line = source.slice(from, to).trimStart();
  const id = worksheetBindingReference(line);
  if (id) {
    const link = bindings && Object.hasOwn(bindings, id) && canonicalWorksheetLink(bindings[id], table);
    return link ? { from, to, id, link } : null;
  }
  const marker = [prefix, precisionPrefix].find(value => line.startsWith(value));
  if (!marker || line.length > 1800) return null;
  try {
    const link = canonicalWorksheetLink(JSON.parse(line.slice(marker.length)), table);
    return link ? { from, to, link } : null;
  } catch { return null; }
}

function reviewError(code, message) {
  return Object.assign(new Error(message), { code });
}

function linkedRows(table, rows, repeat, height, keyed) {
  if (!keyed && (rows.length !== table.rows.length || rows.some(({ id }, index) => id !== table.rows[index].id)))
    throw reviewError('structure', 'The table row structure changed. Review the current table before refreshing its worksheet.');
  const data = [];
  let first = 0, heading = 0, body = repeat;
  for (const [index, row] of rows.entries()) {
    if (row.part === 'foot' || row.part === 'last-foot') continue;
    const position = row.part === 'first-head' ? first++ : row.part === 'head' ? heading++ : body++;
    if (row.cells.length !== table.kinds.length ||
        row.cells.some(({ span, rowSpan, covered }) => span !== 1 || rowSpan !== 1 || covered))
      throw reviewError('merged', 'The linked worksheet range requires unmerged cells. Review merged cells in the table editor.');
    data.push({ row, index, position });
  }
  if (first !== repeat || heading !== repeat || !keyed && body !== height)
    throw reviewError('structure', 'The table row structure changed. Review the current table before refreshing its worksheet.');
  return data;
}

function protectedCell(cell) {
  return cell.mode !== 'text' || cell.preservesComment;
}

function compareWorksheetCells(edits, { row, index, position }, before, after, { area, titles, headerRows, columns }, rowName) {
  for (const cell of row.cells) {
    const { column, value } = cell;
    const incoming = after[column];
    if (incoming === undefined || before?.[column] === incoming || !protectedCell(cell) && value === incoming) continue;
    edits.push({
      id: index + ':' + column, index, column, part: row.part, rowName, columnTitle: position >= headerRows ? titles[column] : '',
      address: address(area.top + position, area.left + columns[column]),
      before: before?.[column] ?? '', current: value, incoming,
      protected: protectedCell(cell), conflict: Boolean(protectedCell(cell) || value !== before?.[column]),
    });
  }
}

function indexWorksheetKeys(entries, where) {
  const keys = new Map();
  for (const entry of entries) {
    const { location, key } = entry;
    const prior = keys.get(key);
    const reason = typeof key !== 'string' ? 'expression' : !key.trim() ? 'blank' : prior ? 'duplicate' : '';
    if (reason) {
      const locations = prior ? [prior.location, location] : [location];
      throw Object.assign(reviewError('worksheet-key', 'Choose a column with a different literal identifier in every data row.'),
        { keyIssue: { where, reason, key, locations } });
    }
    keys.set(key, entry);
  }
  return keys;
}

function keyedWorksheetChanges(rows, linked, previous, incoming, previousArea, context, matching) {
  const { column, order = 'worksheet' } = matching;
  const { area, headerRows, previousColumns, columns } = context;
  if (!Number.isInteger(column) || previousColumns[column] == null || columns[column] == null)
    throw reviewError('column-map-key', 'Match the identifier column in both workbooks or choose a different identifier.');
  if (previous.length <= headerRows || incoming.length <= headerRows)
    throw reviewError('rows', 'Keep the linked header rows and at least one data row.');
  const sheetRows = (data, range, physicalColumn) => data.slice(headerRows).map((values, index) => {
    const position = headerRows + index;
    return { key: values[column], values, position, location: address(range.top + position, range.left + physicalColumn) };
  });
  const prior = indexWorksheetKeys(sheetRows(previous, previousArea, previousColumns[column]), 'previous');
  const replacement = indexWorksheetKeys(sheetRows(incoming, area, columns[column]), 'revised');
  const data = linked.filter(({ position }) => position >= headerRows);
  const manuscript = indexWorksheetKeys(data.map((item, index) => ({
    ...item, location: String(index + 1), key: item.row.cells[column].mode === 'text' ? normalize(item.row.cells[column].value) : null,
  })), 'manuscript');

  const start = data[0]?.index;
  if (start === undefined) throw reviewError('rows', 'Keep at least one data row in the manuscript.');
  const edits = [], removals = [], appended = [], moves = [];
  for (const entry of linked) {
    if (entry.position >= headerRows) continue;
    compareWorksheetCells(edits, entry, previous[entry.position], incoming[entry.position], context, '');
  }
  for (const [key, item] of replacement) {
    const old = prior.get(key);
    const present = manuscript.get(key);
    if (!present) {
      appended.push({ ...item, id: 'add-' + item.position, conflict: Boolean(old) });
      continue;
    }
    const sample = present.row.cells[0];
    const rowName = sample.mode === 'text' && sample.value && sample.value !== key ? key + ' · ' + sample.value : key;
    compareWorksheetCells(edits, { ...present, position: item.position }, old?.values, item.values, context, rowName);
  }
  for (const [key, item] of manuscript) {
    const old = prior.get(key);
    if (!old || replacement.has(key)) continue;
    removals.push({ index: item.index, id: 'remove-' + item.index, key,
      worksheetRow: previousArea.top + old.position + 1, before: item.row.cells.map(({ value }) => value),
      edited: item.row.cells.some((cell, col) => protectedCell(cell) || cell.value !== old.values[col]) });
  }
  if (order === 'worksheet') {
    const matchingRows = [...manuscript.keys()].filter((key) => replacement.has(key));
    const sameKeys = [...replacement.keys()].filter((key) => manuscript.has(key));
    for (const [index, key] of sameKeys.entries()) {
      if (key === matchingRows[index]) continue;
      moves.push({ key, manuscriptRow: manuscript.get(key).location, worksheetRow: area.top + replacement.get(key).position + 1 });
    }
  }
  return { edits, removals, appended, moves, rows, area, columns, keyed: { start, column, order, worksheetKeys: [...replacement.keys()] } };
}

function arrangeWorksheetRows(rows, { start, column, order, worksheetKeys }) {
  if (order === 'manuscript') return rows;
  const panel = rows.slice(0, start);
  const data = rows.slice(start);
  const byKey = new Map(data.map((row) => [normalize(row.cells[column].value), row]));
  const ordered = worksheetKeys.flatMap((key) => {
    const row = byKey.get(key);
    if (!row) return [];
    byKey.delete(key);
    return [row];
  });
  return [...panel, ...ordered, ...byKey.values()];
}

export function worksheetReviewHold(t, moves, line) {
  if (!moves || moves.lines.get(line) !== null) return '';
  const location = moves.path + ':' + line;
  const key = moves.removedKeys?.get(moves.rows.get(line));
  return key
    ? t('编号 ' + key + ' 有审阅注释（' + location + '）。请返回并保留这一行。',
      'Identifier ' + key + ' has a source review at ' + location + '. Go back and keep this row.')
    : t('表格分隔处有审阅注释（' + location + '）。请返回并保留相关行。',
      'A source review is attached to a table separator at ' + location + '. Go back and keep its row.');
}

export function reviewWorksheetChanges(table, rows, link, baseline, worksheet, matching = { column: link.keyColumn, order: link.rowOrder }) {
  const { repeat, headerRows } = link;
  const width = table.kinds.length;
  const area = readRange(worksheet.range);
  const previousArea = readRange(link.range);
  const rangeWidth = area.right - area.left + 1;
  const previousWidth = previousArea.right - previousArea.left + 1;
  const previousColumns = link.columns ?? worksheetColumnPositions(previousWidth);
  const alignment = worksheetColumnAlignment(link, baseline, worksheet.rows, table);
  const columns = matching.columns ?? alignment?.columns;
  if (!alignment || !validWorksheetColumns(previousColumns, previousWidth, width) ||
      baseline.some((row) => row.length !== previousWidth) || worksheet.rows.some((row) => row.length !== rangeWidth))
    throw reviewError('width', 'Reopen the saved worksheet range and match its columns to this table.');
  if (!validWorksheetColumns(columns, rangeWidth, width))
    throw reviewError('column-map', 'Match the remaining table columns or choose to keep their manuscript values.');
  const projectRows = (data, positions) => data.map((row) => positions.map((column) => column === null ? undefined : normalize(row[column])));
  const previous = projectRows(baseline, previousColumns);
  const incoming = projectRows(worksheet.rows, columns);
  if (incoming.length <= repeat)
    throw reviewError('rows', 'Keep the linked header rows and at least one data row.');
  const keyed = matching.column != null;
  if (!keyed && rows.length - previous.length + incoming.length > table.rowLimit)
    throw reviewError('limit', 'This range would exceed the table row limit, including repeated headers and footers.');
  const linked = linkedRows(table, rows, repeat, previous.length, keyed);
  const titles = alignment.destinations.map((heading) => heading?.title);
  const edits = [];
  const removals = [];
  const context = { area, titles, headerRows, previousColumns, columns };
  if (keyed) return keyedWorksheetChanges(rows, linked, previous, incoming, previousArea, context, matching);
  for (const entry of linked) {
    const { row, index, position } = entry;
    const before = previous[position], after = incoming[position];
    const dataRow = position >= headerRows;
    const rowName = dataRow && row.cells[0].mode === 'text' ? row.cells[0].value : '';
    if (!after) {
      if (row.cells.some(protectedCell))
        throw reviewError('protected-row', 'A row to remove contains LaTeX or a comment. Review its source before shortening the range.');
      removals.push({ index, worksheetRow: previousArea.top + position + 1, before: row.cells.map(({ value }) => value), edited: row.cells.some(({ value }, column) => value !== before[column]) });
      continue;
    }
    if (after.every((value, column) => value === undefined || value === before[column])) continue;
    const current = row.cells.map(({ value }) => value);
    const opaque = row.cells.some(protectedCell);
    if (!opaque && after.every((value, column) => value === undefined || current[column] === value)) continue;
    const firstChanged = after[0] !== undefined && (before[0] !== after[0] || current[0] !== before[0] || protectedCell(row.cells[0]));
    if (firstChanged && (opaque || current.some((value, column) => value !== before[column]))) {
      const sheetRow = area.top + position;
      const addresses = columns.length === rangeWidth && columns.every((column, index) => column === index)
        ? address(sheetRow, area.left) + ':' + address(sheetRow, area.right)
        : columns.filter((column) => column !== null).map((column) => address(sheetRow, area.left + column)).join(', ');
      edits.push({
        id: 'row-' + index, index, column: 0, part: row.part, rowName,
        address: addresses,
        before: before.join(' · '), current: current.join(' · '), incoming: after.join(' · '),
        values: after, protected: opaque, conflict: true,
      });
      continue;
    }
    compareWorksheetCells(edits, entry, before, after, context, rowName);
  }
  const appended = incoming.slice(previous.length).map((values, index) => ({ values, position: previous.length + index }));
  return { edits, removals, appended, rows, area, columns };
}

export function worksheetUpdatePlan(project, table, origin, review, { choices, removeRows }, link, additions, bindings) {
  if (!review.keyed && review.removals.length && !removeRows)
    throw reviewError('unapproved-removal', 'Confirm the rows to remove first.');
  const source = project.files[table.path];
  const current = readWorksheetLink(source, table, bindings);
  if (!current || current.id !== origin.id || current.from !== origin.from || current.to !== origin.to ||
      worksheetLinkLine(current.link) !== worksheetLinkLine(origin.link) ||
      source.slice(table.from, table.to) !== table.raw)
    throw reviewError('stale', 'The linked table changed. Open it again to review the new source.');
  const incomingRange = readRange(link.range);
  const projection = link.columns ?? worksheetColumnPositions(incomingRange.right - incomingRange.left + 1);
  if (formatRange(review.area) !== link.range || projection.length !== review.columns.length ||
      projection.some((column, index) => column !== review.columns[index]))
    throw reviewError('column-map', 'The saved worksheet range and column choices must match the reviewed values.');
  const selected = review.edits.filter((item) => !item.protected && (choices.get(item.id) ?? !item.conflict));
  const removed = new Set(review.removals.filter((item) => !review.keyed || choices.get(item.id)).map(({ index }) => index));
  const changed = new Map(selected.flatMap((item) => item.values
    ? item.values.map((value, column) => [item.index + ':' + column, value]) : [[item.id, item.incoming]]));
  const data = review.rows.map((row, index) => {
    if (removed.has(index)) return null;
    const cells = row.cells.map((cell) => {
      const value = changed.get(index + ':' + cell.column);
      return value === undefined ? cell : { ...cell, value, mode: 'text' };
    });
    return { ...row, cells };
  });
  const part = table.name === 'longtable' ? 'body' : undefined;
  const added = review.appended.filter((item) => !review.keyed || (choices.get(item.id) ?? !item.conflict)).map((item, index) => {
    const row = nativeTableRow(table.kinds, 'worksheet-' + index, part);
    return { ...row, cells: row.cells.map((cell, column) => ({ ...cell, value: item.values[column] ?? '' })) };
  });
  const normal = [...data.filter(Boolean), ...added];
  const ordered = review.keyed ? arrangeWorksheetRows(normal, review.keyed) : normal;
  if (review.keyed && ordered.length <= review.keyed.start) throw reviewError('rows', 'Keep at least one data row in the manuscript.');
  if (ordered.length > table.rowLimit) throw reviewError('limit', 'Choose fewer added rows or shorten the worksheet range.');
  const observed = review.rows[table.selection?.[0]];
  const anchor = review.keyed && observed && ordered.some(({ id }) => id === observed.id) ? observed : null;
  const retainedConflict = review.keyed && review.edits.find(({ conflict, protected: readOnly }) => conflict && !readOnly);
  const leading = selected.find(({ conflict }) => conflict) ?? retainedConflict ?? selected.find(({ index }) => index === table.selection?.[0]) ??
    (anchor ? undefined : selected.find(({ part }) => part === 'body') ?? selected[0]);
  const focusId = (leading && review.rows[leading.index].id) ?? anchor?.id ?? added[0]?.id ?? observed?.id;
  const found = ordered.findIndex(({ id }) => id === focusId);
  const focusColumn = leading?.column ?? (anchor && table.selection[1]) ?? review.keyed?.column ?? table.selection?.[1] ?? 0;
  const selection = [found === -1 ? review.keyed?.start ?? 0 : found, focusColumn];
  const physicalColumn = review.columns[focusColumn];
  const position = anchor && found >= review.keyed.start
    ? review.keyed.worksheetKeys.indexOf(normalize(anchor.cells[review.keyed.column].value)) : -1;
  const focusAddress = leading?.address ?? (position !== -1 && physicalColumn != null
    ? address(review.area.top + link.headerRows + position, review.area.left + physicalColumn) : undefined);
  const plan = nativeTablePlan(project, table, ordered, selection, review.keyed);
  const indentation = /^\s*/.exec(source.slice(origin.from, origin.to))[0];
  const worksheetBinding = { ...newWorksheetBinding(link),
    ...(current.id && { previous: { id: current.id, link: current.link } }) };
  const marker = { from: origin.from, to: origin.to, insert: indentation + worksheetBindingMarker(worksheetBinding.id) };
  const changes = { [table.path]: [marker, ...(plan?.changes[table.path] ?? [])] };
  const files = applySourcePatches({ ...project.files, ...additions }, changes);
  validateFiles(files);
  return {
    ...plan, path: table.path, line: table.line, focusAddress,
    ...(plan?.sourceLineMoves && { sourceLineMoves: {
      ...plan.sourceLineMoves, removedKeys: new Map(review.removals.map(({ index, key }) => [index, key])),
    } }),
    focus: plan?.focus ?? { path: table.path, line: table.line },
    changes, additions, worksheetBinding, undoPath: table.path, current: project, draft: { ...project, files },
  };
}
