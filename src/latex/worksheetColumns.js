import { validWorksheetColumns, worksheetSourceColumnLimit } from './tableLimits.js';

export { validWorksheetColumns, worksheetSourceColumnLimit };

export function worksheetColumnPositions(width) {
  return Array.from({ length: width }, (_, column) => column);
}

function sheetHeadings(rows, count) {
  return worksheetColumnPositions(rows[0]?.length ?? 0).map((column) => {
    const names = rows.slice(0, count).map((row) => (row[column] ?? '').normalize('NFC').trim());
    return {
      title: names.filter(Boolean).join(' · '),
      signature: names.some(Boolean) ? JSON.stringify(names) : null,
    };
  });
}

export function worksheetColumnAlignment(link, baseline, revised, table, choices = new Map()) {
  const previous = sheetHeadings(baseline, link.headerRows);
  const incoming = sheetHeadings(revised, link.headerRows);
  const sources = link.columns ?? worksheetColumnPositions(previous.length);
  if (!validWorksheetColumns(sources, previous.length, table.kinds.length)) return null;

  const nativeHeadings = table.rows.slice(0, link.headerRows).map(({ cells }) => cells.map((cell) => cell.mode === 'text' ? cell.value : ''));
  const native = sheetHeadings(nativeHeadings, link.headerRows);
  const destinations = sources.map((column, index) => column === null ? native[index] : previous[column]);
  const used = new Set([...choices.values()].filter((column) => column !== null));
  const unheaded = !link.headerRows && previous.length === incoming.length;
  const columns = sources.map((column, index) => {
    if (choices.has(index)) return choices.get(index);
    if (column === null) return null;
    if (unheaded) return used.has(column) ? undefined : column;
    const signature = destinations[index]?.signature;
    if (!signature || previous.filter((item) => item.signature === signature).length !== 1)
      return undefined;
    const found = incoming.findIndex((item) => item.signature === signature);
    return found !== -1 && found === incoming.findLastIndex((item) => item.signature === signature) && !used.has(found) ? found : undefined;
  });
  const selected = new Set(columns);
  const byPosition = unheaded ? columns.filter((column, index) => Number.isInteger(column) && !choices.has(index)).length : 0;
  return {
    sources, destinations, incoming, columns, byPosition,
    unresolved: columns.filter((column) => column === undefined).length,
    unused: worksheetColumnPositions(incoming.length).filter((column) => !selected.has(column)),
  };
}
