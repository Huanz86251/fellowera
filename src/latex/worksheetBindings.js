import { address, readRange } from '../spreadsheet/cells.js';
import { bookFormat } from '../spreadsheet/format.js';
import { newId, projectPath, texFile } from './project.js';
import { longtableRowLimit, tableColumnLimit, validWorksheetColumns, validWorksheetDecimalPlaces, worksheetSourceColumnLimit } from './tableLimits.js';

const bindingPrefix = '% FellowEra worksheet-id ';
const bindingId = /^[a-f0-9]{32}$/u;
const bindingLine = /^[ \t]*% FellowEra worksheet-id ([a-f0-9]{32})[ \t]*\r?$/gmu;
export const formatWorksheetRange = ({ top, left, bottom, right }) => address(top, left) + ':' + address(bottom, right);

const tableStart = /^\n[ \t]*\\begin[ \t]*\{[ \t]*(?:tabular\*?|tabularx|longtable)[ \t]*\}/u;

export function newWorksheetBinding(link) {
  return { id: newId().slice(0, 32), link };
}

export function worksheetBindingMarker(id) {
  if (typeof id !== 'string' || !bindingId.test(id)) throw new TypeError('A valid worksheet binding ID is required.');
  return bindingPrefix + id;
}

function worksheetBindingMarkers(source) {
  return source.matchAll(bindingLine);
}

export function canonicalWorksheetLink(value, table) {
  try {
    const { version, path, sheet, range, whole, repeat, headerRows = repeat, digest,
      keyColumn, rowOrder = 'worksheet', columns, decimalPlaces } = value;
    const area = readRange(range);
    const width = area.right - area.left + 1;
    if (![1, 2, 3].includes(version) || version === 1 && columns !== undefined || version === 2 && columns === undefined ||
        (version === 3 ? !validWorksheetDecimalPlaces(decimalPlaces) : decimalPlaces !== undefined) ||
        projectPath(path) !== path || !['xlsx', 'csv', 'tsv'].includes(bookFormat(path)) ||
        typeof sheet !== 'string' || !sheet.length || sheet.length > 240 || formatWorksheetRange(area) !== range ||
        typeof whole !== 'boolean' || !Number.isInteger(repeat) || repeat < 0 || repeat > area.bottom - area.top ||
        area.bottom - area.top >= longtableRowLimit || width > worksheetSourceColumnLimit ||
        (columns === undefined ? width > tableColumnLimit : !validWorksheetColumns(columns, width, table?.kinds.length ?? columns?.length)) ||
        !Number.isInteger(headerRows) || headerRows < repeat || headerRows > area.bottom - area.top + 1 ||
        typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) ||
        (table?.name === 'longtable' ? headerRows !== repeat : table && (repeat > 0 || headerRows > 1)) ||
        keyColumn !== undefined && (!Number.isInteger(keyColumn) || keyColumn < 0 || keyColumn >= (columns?.length ?? width) ||
          columns && columns[keyColumn] === null ||
          !['worksheet', 'manuscript'].includes(rowOrder))) return null;
    return { version, path, sheet, range, whole, repeat, headerRows, digest,
      ...(keyColumn !== undefined && { keyColumn, rowOrder }), ...(columns && { columns: [...columns] }),
      ...(decimalPlaces !== undefined && { decimalPlaces }) };
  } catch { return null; }
}

export function worksheetBindingReference(line) {
  if (!line.startsWith(bindingPrefix)) return null;
  const id = line.slice(bindingPrefix.length).trimEnd();
  return bindingId.test(id) ? id : null;
}

export const worksheetBindings = (doc) => doc.getMap('worksheetLinks');

// Saved workbench state contains recipes. The source contains an
// opaque marker so existing archive and MCP source readers can stay literal.
export function projectWorksheetBindings(bindings, files) {
  if (!bindings || Object.keys(bindings).length === 0) return {};
  const markers = new Map();
  for (const [path, source] of Object.entries(files)) {
    if (!texFile(path) || typeof source !== 'string') continue;
    for (const match of worksheetBindingMarkers(source)) {
      const id = match[1];
      if (!Object.hasOwn(bindings, id)) continue;
      const end = match.index + match[0].length;
      const uniqueTable = !markers.has(id) && tableStart.test(source.slice(end));
      markers.set(id, uniqueTable);
    }
  }
  const selected = [];
  for (const [id, uniqueTable] of markers) {
    if (!uniqueTable) continue;
    const link = canonicalWorksheetLink(bindings[id]);
    if (link) selected.push([id, link]);
  }
  return Object.fromEntries(selected);
}

export function captureWorksheetBindings(doc, files) {
  return projectWorksheetBindings(Object.fromEntries(worksheetBindings(doc)), files);
}

export function writeWorksheetBindings(doc, bindings, files) {
  const map = worksheetBindings(doc);
  const records = Object.entries(projectWorksheetBindings(bindings, files));
  if (records.some(([id, link]) => map.has(id) &&
    JSON.stringify(canonicalWorksheetLink(map.get(id))) !== JSON.stringify(link))) return false;
  doc.transact(() => {
    for (const [id, link] of records) if (!map.has(id)) map.set(id, link);
  });
  return true;
}

export function prepareWorksheetBindingEdit(doc, binding, before, after) {
  const map = worksheetBindings(doc);
  const { id, previous } = binding;
  const link = projectWorksheetBindings({ [id]: binding.link }, after)[id];
  if (!link || map.has(id) || !(after[link.path] instanceof Uint8Array)) return null;
  if (previous) {
    const saved = { [previous.id]: map.get(previous.id) };
    const original = projectWorksheetBindings(saved, before)[previous.id];
    if (!original || JSON.stringify(original) !== JSON.stringify(previous.link) ||
        Object.hasOwn(projectWorksheetBindings(saved, after), previous.id)) return null;
  }
  return { map, apply() {
    map.set(id, link);
    if (previous) map.delete(previous.id);
  } };
}
