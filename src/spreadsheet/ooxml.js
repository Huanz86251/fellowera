import { worksheetIssue } from './diagnostics.js';
import { splitWorksheetSections, worksheetCalendarSelector, worksheetCalendarStyle, worksheetClockCarry, worksheetDate, worksheetDisplayCode, worksheetNumberSection, worksheetNumberSections } from './calendar.js';
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, configure } from '@zip.js/zip.js';
import { SaxesParser } from 'saxes';
import SSF from 'ssf';
import { packageTarget } from '../shared/package-path.js';
import { address, cellText, columnName, containsCell, coordinates, createSheetProjection, excelText, isoDateCell, keyOf, maxCells, maxColumns, maxExportRangeCells, maxRows, maxText, readRange, spot, worksheetCellType, worksheetNumberValue, worksheetWindowText, xmlText } from './cells.js';
import { printGridIndex, printGridPosition, printGridSize, sameWorksheetPrintTitles, worksheetPrintLayout, worksheetPrintName, xmlWorksheetBreak } from './print-layout.js';
import { collectWorksheetMerges, worksheetMergeRange } from './merge-ranges.js';
import { worksheetFormatGrid } from './worksheet-formatting.js';
import { readXlsxWorksheetFormatting } from './xlsx-worksheet-formatting.js';
import { collectWorksheetConditions, composeWorksheetStyle, prepareWorksheetConditions } from './worksheet-conditional-formatting.js';
import { unavailableWorksheetValue, worksheetError } from './worksheet-condition-formula.js';
import { collectWorksheetGrid, worksheetComments, worksheetDrawingCounts } from './worksheet-grid-metadata.js';

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const documentNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const contentNS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const xmlLimit = 112 * 1024 * 1024;
const originalNumberStyle = Symbol('original number style');
const inheritedCellStyle = Symbol('inherited cell style');
const visualCellStyle = Symbol('visual cell style');
export const emptyFormulaCache = Symbol('empty formula cache');
export const emptyLiteralString = Symbol('empty literal string');
// Only the anchor has formula text, but every stale result needs a blank cell in a data copy.
export const missingFormulaCache = (cell) => cell.staleResult === true || cell.formula !== undefined && cell.raw === '' && !cell[emptyFormulaCache];
const projectedRowsName = '_FellowEraProjectedRows';
const projectedRowsKey = projectedRowsName.toLowerCase();
const projectedColumnLimit = 32;
// The longest reference has an escaped 31-character sheet name and the range $A$1:$XFD$1048576.
const projectedReferenceLength = 82;
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const leaf = (name) => name.split(':').at(-1);
const prefixOf = (name) => name.slice(0, name.lastIndexOf(':') + 1);
const protectionEnabled = (value) => /^(?:1|true|on)$/u.test(value?.trim());
// Saving a workbook pipes each unchanged ZIP entry from a reader to a writer.
// With only one codec slot the writer waits for a reader that cannot drain.
// Both run inline, so a second slot does not create a second worker thread.
configure({ useWebWorkers: false, ...(globalThis.navigator?.hardwareConcurrency === 1 && { maxWorkers: 2 }) });

function xmlScanner({ open, close, text }, xml = null) {
  const positions = xml !== null;
  const parser = new SaxesParser({ position: positions });
  const stack = [];
  let start = 0;
  parser.on('doctype', () => { throw new Error('Workbook XML cannot contain a document type.'); });
  if (positions) parser.on('opentagstart', () => { start = xml.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', (tag) => {
    if (stack.length >= 128) throw new Error('A workbook XML part is nested too deeply.');
    const entry = { tag, kind: leaf(tag.name), start, openEnd: positions ? parser.position : 0 };
    open?.(entry, stack);
    stack.push(entry);
  });
  const append = (value) => text?.(value, stack);
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const entry = stack.pop();
    if (close) close(entry, stack, positions ? parser.position : 0);
  });
  return parser;
}

function scan(xml, handlers, positions = false, progress) {
  const parser = xmlScanner(handlers, positions ? xml : null);
  if (!progress) { parser.write(xml).close(); return; }
  progress(0, xml.length);
  for (let offset = 0; offset < xml.length;) {
    const end = Math.min(xml.length, offset + 262_144);
    parser.write(xml.slice(offset, end));
    progress(end, xml.length);
    offset = end;
  }
  parser.close();
}

function relationshipMap(xml, path, includeHyperlinks = false) {
  const links = new Map();
  scan(xml, { open({ kind, tag: { attributes: a } }, stack) {
    if (stack.length !== 1 || kind !== 'Relationship') return;
    const type = a.Type?.split('/').at(-1);
    if (a.TargetMode !== 'External') links.set(a.Id, { kind: type, path: packageTarget(path, a.Target) });
    else if (includeHyperlinks && type === 'hyperlink') links.set(a.Id, { kind: type, href: a.Target });
  } });
  return links;
}

function checkXmlEntry(entry) {
  if (!entry || entry.directory) throw new Error('A required Excel workbook part is missing.');
  if (entry.encrypted) throw new Error('Open this workbook in Excel to remove its password before using FellowEra.');
}

function xmlDecoder(prefix) {
  const encoding = prefix[0] === 255 && prefix[1] === 254 ? 'utf-16le' : prefix[0] === 254 && prefix[1] === 255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true });
}

async function readXml(entry, progress) {
  checkXmlEntry(entry);
  if (entry.uncompressedSize > xmlLimit) throw new Error('An expanded worksheet or Excel data part exceeds 112 MiB.');
  let length = 0;
  const chunks = [];
  const phase = 'workbook-part:' + entry.filename;
  progress?.({ phase, read: 0, total: entry.uncompressedSize });
  await entry.getData(new WritableStream({ write(chunk) {
    length += chunk.length;
    if (length > xmlLimit || length > entry.uncompressedSize) throw new Error('The Excel data part exceeds its declared size.');
    chunks.push(chunk);
    progress?.({ phase, read: length, total: entry.uncompressedSize });
  } }), { checkCrc32: true });
  const bytes = await new Blob(chunks).arrayBuffer();
  const bom = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
  return xmlDecoder(bom).decode(bytes);
}

async function scanXmlEntry(entry, handlers) {
  checkXmlEntry(entry);
  const parser = xmlScanner(handlers);
  let decoder;
  let head = new Uint8Array();
  let length = 0;
  await entry.getData(new WritableStream({ write(chunk) {
    length += chunk.length;
    if (length > entry.uncompressedSize) throw new Error('The Excel data part exceeds its declared size.');
    if (!decoder) {
      const bytes = new Uint8Array(head.length + chunk.length);
      bytes.set(head);
      bytes.set(chunk, head.length);
      if (bytes.length < 2) { head = bytes; return; }
      decoder = xmlDecoder(bytes);
      chunk = bytes;
    }
    parser.write(decoder.decode(chunk, { stream: true }));
  } }), { checkCrc32: true });
  if (decoder) parser.write(decoder.decode());
  parser.close();
}

function collectStringText(value, stack) {
  const element = stack.at(-1);
  // Excel escapes belong to one text element, even within rich text runs.
  if (element?.kind === 't' && stack.at(-2)?.kind !== 'rPh') element.stringText = (element.stringText ?? '') + value;
}

function stringHandlers(put, choose = () => true) {
  let index = 0;
  let current = '';
  return {
    open({ kind }, stack) { if (stack.length === 1 && kind === 'si') current = choose(index) ? '' : null; },
    text(value, stack) {
      if (current !== null && stack[1]?.kind === 'si') collectStringText(value, stack);
    },
    close({ kind, stringText }, stack) {
      if (stringText !== undefined) current += excelText(stringText);
      if (stack.length === 1 && kind === 'si') {
        if (current !== null) put(index, current);
        index++;
      }
    },
  };
}

function readStrings(xml) {
  const results = [];
  scan(xml, stringHandlers((index, value) => {
    if (index >= maxCells) throw new Error('The workbook contains too many distinct shared strings.');
    results.push(value);
  }));
  return results;
}

function readStyles(xml) {
  const formats = new Map();
  const styles = [];
  scan(xml, { open({ kind, tag: { attributes: a } }, stack) {
    if (stack.length !== 2) return;
    if (kind === 'numFmt' && stack[1].kind === 'numFmts') formats.set(a.numFmtId, a.formatCode);
    if (kind === 'xf' && stack[1].kind === 'cellXfs') styles.push(a.numFmtId);
  } });
  return styles.map((id) => formats.get(id) ?? Number(id));
}

const hasWorksheetValue = ({ raw, inline, typed, hasInlineText }) => Boolean(raw || inline || typed || hasInlineText);

function rawWorksheetCell({ raw, inline, typed, attrs: { t: type } }, strings) {
  if (type === 's') {
    const index = raw.trim();
    const shared = index ? strings[Number(index)] : undefined;
    const cell = { type: 's', raw: shared ?? '' };
    if (shared === '' && /^\d+$/u.test(index)) cell[typed ? emptyFormulaCache : emptyLiteralString] = true;
    return cell;
  }
  if (type === 'inlineStr') return { type: 's', raw: inline };
  if (type === 'd') return { type: 's', raw: excelText(raw), [isoDateCell]: true };
  if (type === 'str') return { type: 's', raw: excelText(raw) };
  if (type === 'b' || type === 'n' || type === undefined) raw = raw.trim() || raw;
  if (type === 'b' || type === 'e') return { type, raw };
  return { type: raw === '' ? 's' : 'n', raw };
}

function worksheetConditionValue(state, strings) {
  if (state.typed && (!state.cached || state.raw === '' && state.attrs.t !== 'str')) return unavailableWorksheetValue;
  if (!hasWorksheetValue(state)) return null;
  if (state.attrs.t === 's' && strings[Number(state.raw)] === undefined) return unavailableWorksheetValue;
  const { type, raw } = rawWorksheetCell(state, strings);
  if (type === 'e') return worksheetError;
  if (type === 'b') return raw === '1';
  if (type === 'n') return worksheetNumberValue(raw.trim()) ?? worksheetError;
  return raw;
}

const frenchDateTag = /^\[\$-0{0,5}40c\]/iu;
const fullDateName = /^(?:dddd|mmmm)$/iu;
const frenchWeekday = new Intl.DateTimeFormat('fr-FR', { calendar: 'gregory', timeZone: 'UTC', weekday: 'long' });
const frenchMonth = new Intl.DateTimeFormat('fr-FR', { calendar: 'gregory', timeZone: 'UTC', month: 'long' });

function frenchWorksheetDate(format, serial, options) {
  const tag = typeof format === 'string' && frenchDateTag.exec(format);
  if (!tag || /[\uE000\uE001]/u.test(format)) return;
  const body = format.slice(tag[0].length);
  const tokens = body.match(/"[^"]*"|\\.|am\/pm|a\/p|y+|d+|m+|h+|s+|\.0{1,3}|[ :.,\/-]+/giu);
  if (!tokens || tokens.join('') !== body || !tokens.some((token) => fullDateName.test(token)) ||
      tokens.some((token) => /^(?:ddd|mmm|m{5,})$/iu.test(token))) return;
  const date = SSF.parse_date_code(serial, options);
  if (!date) return;
  // January 7, 2024 was a Sunday. Use SSF's weekday slot, including its early Excel dates.
  const names = {
    dddd: frenchWeekday.format(Date.UTC(2024, 0, 7 + date.q)),
    mmmm: frenchMonth.format(Date.UTC(2000, date.m - 1, 15)),
  };
  // Preserve the date tokens so SSF keeps adjacent month and minute context.
  const marked = tokens.map((token) => {
    if (fullDateName.test(token)) return '"\uE000' + token.toLowerCase() + '"' + token + '"\uE000"';
    return token.startsWith('"') ? token.replaceAll(';', '\uE001') : token;
  }).join('');
  // SSF splits at semicolons even inside quoted text.
  try {
    return SSF.format(tag[0] + marked, serial, options)
      .replace(/\uE000(dddd|mmmm)[^\uE000]*\uE000/gu, (_, token) => names[token]).replaceAll('\uE001', ';');
  } catch { return undefined; }
}

const worksheetColor = /^\[(?:black|blue|cyan|green|magenta|red|white|yellow|color\d+)\]/iu;
const elapsedTimeWithSeconds = /^(?:"([^"]*)")?(?:\[(h{1,2})\]:mm:ss|\[(m{1,2})\]:ss|\[(s{1,2})\])(?:\.(0{1,3}))?(?:"([^"]*)")?$/iu;
const elapsedTimeWithoutSeconds = /^(?:\[h{1,2}\](?::mm)?|\[m{1,2}\])$/iu;
const japaneseEraDateCode = /^\[\$-0{0,5}411\]ggge"年"m"月"d"日"$/iu;
const japaneseEras = [
  [20190501, '令和'], [19890108, '平成'], [19261225, '昭和'], [19120730, '大正'], [18680125, '明治'],
];

function japaneseWorksheetEraDate(format, serial, options) {
  if (typeof format !== 'string' || !japaneseEraDateCode.test(format)) return;
  const day = Math.floor(serial);
  if (!options.date1904 && day === 60) return; // Excel's fictional leap day has no Gregorian date.
  const date = SSF.parse_date_code(day, options);
  if (!date?.d || date.y > 9999) return;
  const gregorianDate = date.y * 10000 + date.m * 100 + date.d;
  const era = japaneseEras.find(([start]) => gregorianDate >= start);
  if (!era) return;
  const [start, name] = era;
  const year = date.y - Math.floor(start / 10000) + 1;
  return name + year + '年' + date.m + '月' + date.d + '日';
}

const lastExcelDay = 2_958_465; // 9999-12-31 in Excel's 1900 date system.
const excel1904Offset = 1462;

function worksheetElapsedTime(format, serial, options) {
  if ((serial < 0 && !options.date1904) || Math.abs(serial) > lastExcelDay) return;
  const code = typeof format === 'number' ? SSF.get_table()[format] : format;
  if (!/\[[hms]{1,2}\]/iu.test(code ?? '')) return;
  const section = worksheetNumberSection(code, serial);
  if (!section) return;
  const body = section.replace(worksheetColor, '');
  // Excel supplies the sign only when the negative value shares the positive section.
  const separate = serial < 0 && code.includes(';') && worksheetNumberSections(code).length > 1;
  const minus = separate && body.startsWith('-');
  const token = minus ? body.slice(1) : body;
  const match = elapsedTimeWithSeconds.exec(token);
  if (!match) {
    if (serial < 0 && elapsedTimeWithoutSeconds.test(token)) {
      return (minus || !separate ? '-' : '') + SSF.format(token, -serial, options);
    }
    return;
  }
  // SSF rounds total seconds and their fraction separately and can lose the carry into minutes.
  const [, prefix = '', hours, minutes, seconds, fraction = '', suffix = ''] = match;
  const scale = 10 ** fraction.length;
  const ticks = Math.round(Math.abs(serial) * (86400 * scale));
  const totalSeconds = Math.floor(ticks / scale);
  const totalMinutes = Math.floor(totalSeconds / 60);
  const total = hours ? Math.floor(totalMinutes / 60) : minutes ? totalMinutes : totalSeconds;
  let display = String(total).padStart((hours || minutes || seconds).length, '0');
  if (hours) display += ':' + String(totalMinutes % 60).padStart(2, '0');
  if (!seconds) display += ':' + String(totalSeconds % 60).padStart(2, '0');
  if (fraction) display += '.' + String(ticks % scale).padStart(fraction.length, '0');
  return (minus || !separate && serial < 0 && ticks > 0 ? '-' : '') + prefix + display + suffix;
}

function positiveCalendarFormat(format) {
  // Leave conditional formats to SSF. A blank positive section may deliberately hide the value.
  if (typeof format === 'string' && /\[[<>=]/u.test(format)) return false;
  const section = typeof format === 'string' ? SSF._split(format)[0] : format;
  const kind = worksheetCalendarStyle(section);
  return kind === 'date' || kind === 'date-time';
}

// SSF can drop a cent at decimal ties and append a decimal point to an
// exponent. Use decimal rounding for simple fixed-point masks only. Keep
// sections, identifiers, dates, fractions and scientific notation with SSF.
const fixedNumbers = new Map();
const decimalMask = /^(#,##)?0(?:\.(0{1,15})(#{0,14}))?(%)?$/u;

function fixedNumberDisplay(format, value) {
  const symbol = csvCurrencyByFormat.get(format);
  const mask = symbol ? '#,##0.00' : format;
  if (typeof mask !== 'string' || mask.length > 22) return;
  let formatter = fixedNumbers.get(mask);
  if (!formatter) {
    const parts = decimalMask.exec(mask);
    if (!parts) return;
    const [, group, digits = '', extra = '', percent] = parts;
    if (digits.length + extra.length > 15) return;
    formatter = new Intl.NumberFormat('en-US', {
      style: percent ? 'percent' : 'decimal', useGrouping: Boolean(group),
      minimumFractionDigits: digits.length, maximumFractionDigits: digits.length + extra.length,
    });
    // At most 484 distinct masks match the bounded grammar above.
    fixedNumbers.set(mask, formatter);
  }
  if (symbol) return (value < 0 ? '-' : '') + symbol + formatter.format(Math.abs(value));
  return formatter.format(value || 0);
}

// The legacy reader also chooses AM/PM and the date epoch before the carry.
export function legacyCellDisplay(cell, date1904) {
  if (cell?.t === 's') return worksheetTextDisplay(cell.v, cell.z);
  if (cell?.t !== 'n' || !Number.isFinite(cell.v)) return;
  const format = worksheetDisplayCode(cell.z);
  const carry = worksheetClockCarry(format, cell.v);
  if (!carry && format === cell.z) return fixedNumberDisplay(format, cell.v) ?? worksheetElapsedTime(format, cell.v, { date1904 });
  const rounded = { type: 'n', raw: String(cell.v) };
  formatWorksheetNumber(rounded, format, date1904, carry);
  return rounded.display ?? String(cell.v);
}

function formatWorksheetNumber(cell, format, date1904, clock) {
  if (cell.type !== 'n' || cell.raw.length > 64) return;
  let value = Number(cell.raw);
  if (!Number.isFinite(value)) return;
  const options = { date1904 };
  try {
    format = worksheetDisplayCode(format);
    const carry = clock ?? worksheetClockCarry(format, value);
    if (carry) {
      value = carry.serial;
      format = carry.format;
    }
    const lastDay = date1904 ? lastExcelDay - excel1904Offset : lastExcelDay;
    if (value > lastDay && positiveCalendarFormat(format)) {
      // Out-of-range dates otherwise disappear or wrap to year 0000. Keep their raw serial.
      if (value >= lastDay + 1) return;
      // SSF checks the entire serial before applying its epoch offset, including the time of day.
      if (!date1904) {
        value -= excel1904Offset;
        options.date1904 = true;
      }
    }
    cell.display = fixedNumberDisplay(format, value) ?? japaneseWorksheetEraDate(format, value, options) ?? frenchWorksheetDate(format, value, options) ??
      worksheetElapsedTime(format, value, options) ?? SSF.format(format, value, options);
    if (cell.display !== undefined) return;
  } catch { /* Try the dotted date fallback. */ }
  if (typeof format !== 'string') return;
  // Quote the two date separators while preserving any decimal places in seconds.
  const dottedDate = format.replace(/^(d{1,2})\.(m{1,2})\.(y{4}|y{2})(?=$| h{1,2}:m{1,2})/iu, '$1"."$2"."$3');
  if (dottedDate === format) return;
  try { cell.display = SSF.format(dottedDate, value, options); } catch { /* Display the underlying value. */ }
}

function worksheetTextDisplay(raw, format) {
  if (!raw || typeof format !== 'string' || !format.includes('@') && !format.includes(';')) return;
  try {
    const parts = splitWorksheetSections(format);
    if (!parts.length || parts.length > 4) return;
    const section = parts.at(-1).replace(worksheetColor, '');
    // A fourth section can hide or replace text. Shorter codes require an
    // unquoted placeholder. Do not expand repeated placeholders on large cells.
    const tokens = section.replace(/"[^"]*"|\\./gu, '');
    if (parts.length < 4 && !tokens.includes('@')) return raw;
    if (!/^ *@? *$/u.test(tokens)) return;
    return SSF.format('0;0;0;' + section, raw);
  } catch { return undefined; }
}

function formatWorksheetCell(cell, format, date1904) {
  if (cell.type !== 's') return formatWorksheetNumber(cell, format, date1904);
  if (cell[isoDateCell]) return;
  const display = worksheetTextDisplay(cell.raw, format);
  if (display !== undefined && display !== cell.raw) cell.display = display;
}

function decodeCell(state, strings, styles, date1904, numberFormat) {
  const { formula, typed, attrs, malformed } = state;
  const cell = rawWorksheetCell(state, strings);
  if (typed) {
    cell.formula = formula;
    if (attrs.t === 'str' && state.cached && state.raw === '') cell[emptyFormulaCache] = true;
  } else if (state.hasInlineText && cell.raw === '') cell[emptyLiteralString] = true;
  if (attrs.cm || attrs.vm || attrs.ph || malformed) cell.locked = true;
  const format = numberFormat ?? styles[Number(attrs.s ?? 0)];
  if (numberFormat !== undefined || format) formatWorksheetCell(cell, format, date1904);
  return cell;
}

function cellHandlers(handlers) {
  let row = null;
  let cell = null;
  let previousRow = -1;
  let previousCol = -1;
  return {
    open(entry, stack) {
      const { kind, tag: { attributes: a } } = entry;
      handlers.grid?.open(entry, stack);
      handlers.conditions?.open(entry, stack);
      if (stack.length === 1) handlers.rootChild?.(entry);
      if (stack.length === 2 && stack[1].kind === 'cols' && kind === 'col') handlers.column?.(a);
      if (stack.length === 2 && stack[1].kind === 'sheetData' && kind === 'row') {
        previousRow = a.r === undefined ? previousRow + 1 : Number(a.r) - 1;
        if (!Number.isInteger(previousRow) || previousRow < 0 || previousRow >= maxRows) throw new Error('Invalid worksheet row number.');
        row = { ...entry, row: previousRow };
        previousCol = -1;
        handlers.rowOpen?.(row);
      }
      if (stack.length === 3 && row && kind === 'extLst') row.extensionStart = entry.start;
      if (stack.length === 3 && row && kind === 'c') {
        const at = a.r === undefined ? { row: row.row, col: previousCol + 1 } : coordinates(a.r);
        if (!at || at.row !== row.row || at.col >= 16_384) throw new Error('Invalid worksheet cell address.');
        previousCol = at.col;
        cell = { ...entry, ...at, raw: '', inline: '', formula: '', attrs: a };
      }
      if (stack.length === 4 && cell) {
        if (kind === 'f') {
          cell.typed = true;
          cell.formulaRange = a.ref;
          cell.calculated = a.t === 'array' || a.t === 'dataTable';
        } else if (kind === 'v') cell.cached = true;
        else if (kind !== 'is') cell.malformed = true;
      }
      if (kind === 't' && cell?.attrs.t === 'inlineStr' && stack[4]?.kind === 'is' &&
          (stack.length === 5 || stack.length === 6 && stack[5].kind === 'r')) cell.hasInlineText = true;
      if (stack[1]?.kind === 'mergeCells' && kind === 'mergeCell') handlers.merge?.(a.ref);
      if (stack.length === 2 && kind === 'brk') handlers.pageBreak?.(stack[1].kind, a);
    },
    text(value, stack) {
      handlers.conditions?.text(value, stack);
      if (!cell) return;
      if (stack[4]?.kind === 'v') cell.raw += value;
      if (stack[4]?.kind === 'f') cell.formula += value;
      if (stack[4]?.kind === 'is') collectStringText(value, stack);
    },
    close(entry, stack, end) {
      handlers.conditions?.close(entry, stack);
      if (cell && entry.stringText !== undefined) cell.inline += excelText(entry.stringText);
      if (stack.length === 3 && cell && entry.kind === 'c') { handlers.cell?.(cell, end); cell = null; }
      if (stack.length === 2 && row && entry.kind === 'row') { handlers.rowClose?.(row, end); row = null; }
      if (stack.length === 1) handlers.rootClose?.(entry, end);
    },
  };
}

function cellsIn(xml, handlers, positions = false, progress) {
  scan(xml, cellHandlers(handlers), positions, progress);
}

const projectedExtentFits = (height, width) => width <= projectedColumnLimit || height * width <= maxExportRangeCells;

function projectedWorksheetExtent(text, sheetName) {
  if (!text) return null;
  const match = /^(?:'((?:[^']|'')+)'|([a-z_][a-z0-9_.]*))!\$A\$1:(\$[a-z]{1,3}\$[1-9]\d{0,6})$/iu.exec(text);
  if (!match) return null;
  const target = match[1]?.replaceAll("''", "'") ?? match[2];
  if (target !== sheetName || target.includes('[') || target.includes(']')) return null;
  const last = coordinates(match[3]);
  if (!last) return null;
  const height = last.row + 1;
  const width = last.col + 1;
  return projectedExtentFits(height, width) ? { height, width } : null;
}

export class ExcelBook {
  static async open(file, { windowed = false, progress } = {}) {
    const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (signature[0] === 0xd0 && signature[1] === 0xcf) throw new Error('Use Excel to save legacy or password-protected workbooks as an unlocked .xlsx file.');
    const reader = new ZipReader(new BlobReader(file));
    const entries = new Map();
    for await (const entry of reader.getEntriesGenerator()) {
      if (entries.size >= 4096 || entries.has(entry.filename)) throw new Error('This Excel archive has too many parts or duplicate names.');
      entries.set(entry.filename, entry);
    }
    const root = entries.has('_rels/.rels') ? relationshipMap(await readXml(entries.get('_rels/.rels'), progress), '') : new Map();
    const path = [...root.values()].find((entry) => entry.kind === 'officeDocument')?.path ?? 'xl/workbook.xml';
    const workbook = await readXml(entries.get(path), progress);
    const parts = path.split('/');
    const relations = [...parts.slice(0, -1), '_rels', parts.at(-1) + '.rels'].join('/');
    const links = relationshipMap(await readXml(entries.get(relations), progress), path);
    const signed = [...entries.keys()].some((name) => /(?:^|\/)_(?:xmlsignatures)\//i.test(name))
      || [...root.values()].some(({ kind }) => kind === 'origin');
    const macros = /\.xlsm$/iu.test(file.name) || [...links.values()].some(({ kind }) => kind === 'vbaProject');
    const book = new ExcelBook(file, reader, entries, path, workbook, signed || macros);
    const definitions = new Map();
    let scopedName;
    let activeTab;
    let slot = 0;
    scan(workbook, { open({ kind, tag: { attributes: a } }, stack) {
      if (stack.length === 1 && kind === 'workbookPr') book.date1904 = /^(?:true|1)$/.test(a.date1904);
      if (stack.length === 1 && kind === 'workbookProtection' && [a.lockStructure, a.lockWindows, a.lockRevision].some(protectionEnabled)) {
        book.restricted = true;
      }
      if (activeTab === undefined && stack.length === 2 && stack[1].kind === 'bookViews' && kind === 'workbookView') {
        const index = a.activeTab?.trim() ?? '0';
        activeTab = /^\+?\d+$/u.test(index) ? Number(index) : -1;
      }
      if (stack.length === 2 && stack[1].kind === 'definedNames' && kind === 'definedName') {
        const isProjection = a.name?.length === projectedRowsName.length && a.name.toLowerCase() === projectedRowsKey;
        const key = isProjection ? 'projectedRows' : windowed ? worksheetPrintName(a.name) : '';
        const localSlot = key && /^\d+$/u.test(a.localSheetId) ? Number(a.localSheetId) : -1;
        if (localSlot >= 0 && (!isProjection || localSlot < slot)) {
          const text = isProjection && !/^(?:1|true)$/u.test(a.hidden) ? null : '';
          scopedName = { key, slot: localSlot, text };
        }
      }
      if (stack.length !== 2 || stack[1].kind !== 'sheets' || kind !== 'sheet') return;
      const rel = links.get(Object.entries(a).find(([key]) => key !== 'sheetId' && leaf(key) === 'id')?.[1]);
      if (rel?.kind === 'worksheet' && rel.path) {
        book.sheets.push({ name: a.name, path: rel.path, hidden: a.state === 'hidden' || a.state === 'veryHidden' });
        book.printSlots.push(slot);
      } else book.skipped++;
      slot++;
    }, text(value, stack) {
      if (!scopedName || scopedName.text === null || stack.length !== 3 || stack[2].kind !== 'definedName') return;
      if (scopedName.key === 'projectedRows' && scopedName.text.length + value.length > projectedReferenceLength) {
        scopedName.text = null;
      } else scopedName.text += value;
    }, close({ kind }, stack) {
      if (!scopedName || stack.length !== 2 || kind !== 'definedName') return;
      const { slot, key, text } = scopedName;
      if (!definitions.has(slot)) definitions.set(slot, {});
      const names = definitions.get(slot);
      if (!Object.hasOwn(names, key)) names[key] = text;
      else if (key !== 'titles' || !sameWorksheetPrintTitles(book.sheets[book.printSlots.indexOf(slot)]?.name, names[key], text)) {
        names[key] = null;
      }
      scopedName = null;
    } });
    book.printDefinitions = definitions;
    book.projectedExtents = book.sheets.map((sheet, index) =>
      projectedWorksheetExtent(definitions.get(book.printSlots[index])?.projectedRows, sheet.name));
    if (!book.sheets.length) throw new Error('This Excel file has no readable worksheets.');
    const activeIndex = book.printSlots.indexOf(activeTab);
    const activeSheet = book.sheets[activeIndex];
    const activePart = entries.get(activeSheet?.path);
    if (activePart && !activePart.directory && !activePart.encrypted && !activeSheet.hidden) book.activeWorksheet = activeIndex;
    const target = (kind) => entries.get([...links.values()].find((entry) => entry.kind === kind)?.path);
    const styles = target('styles');
    const strings = target('sharedStrings');
    if (styles) book.styles = readStyles(await readXml(styles, progress));
    book.stylesEntry = styles;
    book.themeEntry = target('theme');
    if (strings && windowed) book.stringsEntry = strings;
    else if (strings) book.strings = readStrings(await readXml(strings, progress));
    return book;
  }

  constructor(file, reader, entries, path, workbook, restricted) {
    Object.assign(this, { file, reader, entries, path, workbook, restricted, sheets: [], styles: [], strings: [], skipped: 0, date1904: false, printSlots: [] });
  }

  async load(index, progress) {
    const sheet = this.sheets[index];
    if (!sheet) throw worksheetIssue('sheet-missing', 'Choose an existing worksheet.');
    progress?.({ phase: 'worksheet-open' });
    const calendarStyles = this.calendarStyles ??= this.styles.map(worksheetCalendarSelector);
    const xml = await readXml(this.entries.get(sheet.path), progress);
    const rows = new Map();
    const blankNumberStyles = new Map();
    const blankVisualStyles = new Map();
    const layout = collectWorksheetGrid();
    const appearance = await this.worksheetFormatting().catch(() => null);
    const conditions = appearance && collectWorksheetConditions();
    const defaultFormat = this.styles[0];
    const rowStyles = new Map();
    let columnStyles;
    const defaultStyleAt = (row, col) => rowStyles.get(row) ?? columnStyles?.[col] ?? 0;
    const styleIndex = (value) => {
      const index = value?.trim() ? Number(value) : NaN;
      return Number.isInteger(index) && index >= 0 && index < this.styles.length ? index : undefined;
    };
    const regions = [];
    let { height, width } = this.projectedExtents[index] ?? { height: 0, width: 0 };
    let count = 0;
    let protectedSheet = this.restricted;
    let missingFormulaCell;
    cellsIn(xml, {
      grid: layout,
      conditions,
      rootChild({ kind, tag: { attributes: a } }) {
        if (kind === 'sheetProtection' && [a.sheet, a.objects, a.scenarios].some(protectionEnabled)) protectedSheet = true;
      },
      column: (definition) => {
        layout.column(definition);
        const { min, max, style } = definition;
        const index = styleIndex(style);
        const first = Number(min) - 1, end = Number(max);
        if (index === undefined || !Number.isInteger(first) || !Number.isInteger(end) || first < 0 || end <= first || end > maxColumns) return;
        columnStyles ??= new Uint32Array(maxColumns);
        columnStyles.fill(index, first, end);
      },
      rowOpen: ({ row, tag: { attributes } }) => {
        layout.row(row, attributes);
        const { s, customFormat } = attributes;
        if (!/^(?:1|true)$/u.test(customFormat?.trim())) return;
        const index = styleIndex(s);
        if (index !== undefined) rowStyles.set(row, index);
      },
      cell: (entry) => {
        if (++count > maxCells) throw new Error('This worksheet exceeds 1.5 million stored cells.');
        if (entry.formulaRange) {
          const area = readRange(entry.formulaRange);
          regions.push({ ...area, entire: true, calculated: entry.calculated });
          // Only the anchor carries the formula. Saving an edit clears the other cells' caches.
          if (entry.calculated) {
            height = Math.max(height, area.bottom + 1);
            width = Math.max(width, area.right + 1);
          }
        }
        const style = Number(entry.attrs.s ?? 0);
        const visualStyle = appearance && styleIndex(entry.attrs.s);
        const hasNumberStyle = style !== 0 && this.styles[style] !== defaultFormat;
        const decoded = decodeCell(entry, this.strings, this.styles, this.date1904);
        if (!missingFormulaCell && missingFormulaCache(decoded)) missingFormulaCell = address(entry.row, entry.col);
        const calendarStyle = decoded.type === 'n' && calendarStyles[style]?.(decoded.raw);
        if (calendarStyle) decoded.calendarStyle = calendarStyle;
        if (!decoded.raw && decoded.formula === undefined && !decoded.locked && !decoded[emptyLiteralString]) {
          if (hasNumberStyle || defaultStyleAt(entry.row, entry.col)) blankNumberStyles.set(keyOf(entry.row, entry.col), style);
          if (visualStyle != null && (appearance.styles[visualStyle] || defaultStyleAt(entry.row, entry.col))) {
            blankVisualStyles.set(keyOf(entry.row, entry.col), visualStyle);
          }
          return;
        }
        if (hasNumberStyle) decoded[originalNumberStyle] = style;
        if (visualStyle != null && (visualStyle || defaultStyleAt(entry.row, entry.col))) decoded[visualCellStyle] = visualStyle;
        if (!rows.has(entry.row)) rows.set(entry.row, []);
        rows.get(entry.row)[entry.col] = decoded;
        height = Math.max(height, entry.row + 1);
        width = Math.max(width, entry.col + 1);
      },
      merge(ref) {
        if (!ref) return;
        const range = readRange(ref);
        regions.push(range);
        layout.merge(range);
        if (range.top === range.bottom && range.left === range.right) return;
        height = Math.max(height, range.bottom + 1);
        width = Math.max(width, range.right + 1);
      },
    }, false, progress && ((read, total) => progress({ phase: 'worksheet-parse', read, total })));
    const { relations, comments, drawingCounts } = await this.worksheetAnnotations(sheet.path, layout.drawings);
    const { grid, hyperlink } = layout.snapshot(height, width, relations, drawingCounts);
    let conditionView;
    function cellConditionValue(cell) {
      if (!cell) return null;
      if (missingFormulaCache(cell)) return unavailableWorksheetValue;
      if (cell.type === 'e') return worksheetError;
      if (cell.type === 'b') return cell.raw === '1';
      if (cell.type === 'n') return worksheetNumberValue(cell.raw.trim()) ?? worksheetError;
      return cell.raw;
    }
    function conditionStyles(context) {
      if (!conditions?.groups.length || !height || !width) return null;
      const key = context?.key ?? 'original';
      if (conditionView?.key === key) return conditionView;
      const plan = prepareWorksheetConditions(conditions, appearance, [{ rows: [{ first: 0, last: height - 1 }],
        columns: [{ first: 0, last: width - 1 }] }]);
      if (plan?.needsSources) {
        const capture = (row, col, cell) => {
          if (plan.needsSource(row, col)) plan.capture(row, col, cellConditionValue(context ? context.get(row, col) : cell));
        };
        for (const [row, cells] of rows) {
          for (const column of Object.keys(cells)) capture(row, Number(column), cells[column]);
        }
        for (const [address, cell] of context?.edits ?? []) {
          const { row, col } = spot(address);
          if (!rows.get(row)?.[col]) capture(row, col, cell);
        }
      }
      plan?.prepare();
      conditionView = { key, plan, styles: [], cache: new Map() };
      return conditionView;
    }
    function gridCell(row, col, cell, context) {
      const key = keyOf(row, col);
      const index = rows.get(row)?.[col]?.[visualCellStyle] ?? blankVisualStyles.get(key) ?? defaultStyleAt(row, col);
      let format = appearance?.styles[index];
      const view = conditionStyles(context);
      const patch = view?.plan?.resolve(row, col, cellConditionValue(context ? cell : cell ?? rows.get(row)?.[col]));
      if (patch) {
        const { numberFormat, ...visual } = patch;
        if (Object.keys(visual).length) {
          if (view.cache.size >= 1024) { view.cache.clear(); view.styles.length = 0; }
          format = view.styles[composeWorksheetStyle(view.styles, appearance.base, view.cache, index, visual)];
        }
      }
      const href = hyperlink(row, col);
      const comment = comments.get(key);
      return format || href || comment !== undefined ? { appearance: format, href, comment } : null;
    }
    return { rows, height, width, regions, protectedSheet, missingFormulaCell, blankNumberStyles, defaultStyleAt, grid, gridCell };
  }

  async worksheetAnnotations(path, drawings) {
    const parts = path.split('/');
    const file = parts.pop();
    const entry = this.entries.get([...parts, '_rels', file + '.rels'].join('/'));
    const relations = entry ? await readXml(entry).then((xml) => relationshipMap(xml, path, true)).catch(() => new Map()) : new Map();
    const commentsEntry = this.entries.get([...relations.values()].find(({ kind }) => kind === 'comments')?.path);
    const comments = commentsEntry ? await readXml(commentsEntry).then((xml) => worksheetComments(xml, scan)).catch(() => new Map()) : new Map();
    const drawingCounts = { charts: 0, images: 0 };
    for (const id of drawings) {
      const relation = relations.get(id);
      const drawing = relation?.kind === 'drawing' && this.entries.get(relation.path);
      if (!drawing) continue;
      const counts = { charts: 0, images: 0 };
      await readXml(drawing).then((xml) => {
        worksheetDrawingCounts(xml, scan, counts);
        drawingCounts.charts += counts.charts;
        drawingCounts.images += counts.images;
      }).catch(() => {});
    }
    return { relations, comments, drawingCounts };
  }

  formatEditedCell(cell, sheet, row, col) {
    const original = sheet.rows.get(row)?.[col];
    const blankStyle = original ? undefined : sheet.blankNumberStyles.get(keyOf(row, col));
    const inherited = original || blankStyle !== undefined ? undefined : sheet.defaultStyleAt(row, col);
    const style = original?.[originalNumberStyle] ?? blankStyle ?? inherited ?? 0;
    if (inherited) cell[inheritedCellStyle] = inherited;
    const format = this.styles[style];
    if (format) formatWorksheetCell(cell, format, this.date1904);
    const calendarStyle = cell.type === 'n' && this.calendarStyles[style]?.(cell.raw);
    if (calendarStyle) cell.calendarStyle = calendarStyle;
  }

  async worksheetFormatting() {
    this.visibleStyles ??= readXlsxWorksheetFormatting(this.stylesEntry ? await readXml(this.stylesEntry) : '<styleSheet/>',
      this.themeEntry ? await readXml(this.themeEntry) : '', scan);
    return this.visibleStyles;
  }

  async scanPreviewCells(index, select, dateColumn, { printBreaks, merges, formatting, conditions, visibility } = {}) {
    const sheet = this.sheets[index];
    if (!sheet) throw worksheetIssue('sheet-missing', 'Choose an existing worksheet.');
    const wanted = new Set();
    const extent = this.projectedExtents[index];
    let totalRows = extent?.height ?? 0;
    let totalColumns = extent?.width ?? 0;
    const rowOpen = visibility && (({ row, tag }) => visibility.row(row, tag.attributes));
    await scanXmlEntry(this.entries.get(sheet.path), cellHandlers({ conditions, column: visibility?.column, rowOpen, merge(ref) {
      const range = worksheetMergeRange(ref);
      if (!range) return;
      totalRows = Math.max(totalRows, range.bottom + 1);
      totalColumns = Math.max(totalColumns, range.right + 1);
      merges?.add(range);
    }, pageBreak(kind, attributes) {
      const axis = kind === 'rowBreaks' ? 'rows' : kind === 'colBreaks' ? 'columns' : '';
      if (!printBreaks || !axis) return;
      const boundary = xmlWorksheetBreak(axis, attributes);
      if (boundary) printBreaks[axis].push(boundary);
    }, cell(entry) {
      if (entry.calculated && entry.formulaRange) {
        try {
          const area = readRange(entry.formulaRange);
          totalRows = Math.max(totalRows, area.bottom + 1);
          totalColumns = Math.max(totalColumns, area.right + 1);
        } catch { /* Ignore invalid output ranges in a read-only preview. */ }
      }
      const hasValue = hasWorksheetValue(entry);
      const styled = Number(entry.attrs.s) > 0;
      if (!hasValue && !((printBreaks || formatting) && styled)) return;
      totalRows = Math.max(totalRows, entry.row + 1);
      totalColumns = Math.max(totalColumns, entry.col + 1);
      if ((hasValue || formatting?.[Number(entry.attrs.s)]) && select(entry) && entry.attrs.t === 's' && entry.raw) wanted.add(Number(entry.raw));
    } }));
    let strings = this.strings;
    if (wanted.size && this.stringsEntry) {
      strings = Object.create(null);
      await scanXmlEntry(this.stringsEntry, stringHandlers((index, value) => { strings[index] = value; }, (index) => wanted.has(index)));
    }
    const decode = (cell, numberFormat) => {
      const value = decodeCell(cell, strings, this.styles, this.date1904, numberFormat);
      if (cell.col !== dateColumn) return value;
      return { ...value, date: worksheetDate(value, this.styles[Number(cell.attrs.s ?? 0)], this.date1904) };
    };
    return { totalRows, totalColumns, strings, value: (cell, numberFormat) => hasWorksheetValue(cell) ? cellText(decode(cell, numberFormat)) : '', decode };
  }

  async previewWindow(index, { row, column, rows, columns, fullText, includePrintLayout, includeMerges, includeFormatting, visibilityEnd }) {
    const breaks = includePrintLayout ? { rows: [], columns: [] } : undefined;
    const grids = [{
      rows: [{ first: row, last: row + rows - 1 }],
      columns: [{ first: column, last: column + columns - 1 }],
    }];
    const { snapshots, totalRows, totalColumns } = await this.worksheetGridSnapshots(index, grids,
      { includeFormatting, includeMerges, fullText, printBreaks: breaks, clipWindow: true, visibilityEnd });
    const printLayout = breaks && worksheetPrintLayout(this.sheets[index].name, this.printDefinitions.get(this.printSlots[index]) ?? {}, breaks);
    return { ...snapshots[0], row, column, totalRows, totalColumns, ...(printLayout && { printLayout }) };
  }

  async previewPrintRanges(index, grids, { includeFormatting } = {}) {
    const { snapshots } = await this.worksheetGridSnapshots(index, grids,
      { includeFormatting, includeMerges: true, fullText: true });
    return snapshots;
  }

  async readConditionalSources(index, planned) {
    const pending = [];
    let count = 0;
    const { strings } = await this.scanPreviewCells(index, (entry) => {
      if (count > maxCells || !planned.needsSource(entry.row, entry.col)) return false;
      if (++count > maxCells) { planned.disable(); return false; }
      if (entry.attrs.t === 's') { pending.push([entry.row, entry.col, Number(entry.raw)]); return true; }
      planned.capture(entry.row, entry.col, worksheetConditionValue(entry, this.strings));
      return false;
    });
    if (count > maxCells) return;
    for (const [row, col, key] of pending) planned.capture(row, col, strings[key] ?? unavailableWorksheetValue);
  }

  async worksheetGridSnapshots(index, grids, { includeFormatting, includeMerges, fullText, printBreaks, clipWindow, visibilityEnd } = {}) {
    const selected = [];
    const appearance = includeFormatting ? await this.worksheetFormatting() : undefined;
    const conditions = appearance && collectWorksheetConditions();
    const merges = includeMerges ? collectWorksheetMerges(grids, { includePerimeter: includeFormatting }) : null;
    const visibility = includeMerges ? collectWorksheetGrid() : null;
    const { value, strings, totalRows, totalColumns } = await this.scanPreviewCells(index, (entry) => grids.some(({ rows, columns }) =>
      printGridIndex(rows, entry.row) >= 0 && printGridIndex(columns, entry.col) >= 0) && selected.push(entry), undefined,
    { printBreaks, merges, formatting: appearance?.styles, conditions, visibility });
    if (clipWindow) {
      const fit = ([{ first, last }], extent) => [{ first, last: Math.max(first, Math.min(last, extent - 1)) }];
      grids = [{ rows: fit(grids[0].rows, totalRows), columns: fit(grids[0].columns, totalColumns) }];
    }
    const planned = conditions?.groups.length ? prepareWorksheetConditions(conditions, appearance, grids) : null;
    if (planned?.needsSources) await this.readConditionalSources(index, planned);
    planned?.prepare();
    const formatting = planned?.active ? [...appearance.styles] : appearance?.styles;
    const matrices = grids.map(({ rows, columns }) => Array.from({ length: printGridSize(rows) }, () => Array(printGridSize(columns)).fill('')));
    const clipped = matrices.map(() => []);
    const styles = formatting && matrices.map((cells) => worksheetFormatGrid(formatting, cells.length, cells[0].length));
    if (planned?.active) {
      const byAddress = new Map(selected.map((entry) => [keyOf(entry.row, entry.col), entry]));
      const styleCache = new Map();
      matrices.forEach((cells, position) => {
        const { rows, columns } = grids[position];
        for (const [r, row] of cells.entries()) {
          const physicalRow = printGridPosition(rows, r);
          for (let c = 0; c < row.length; c++) {
            const physicalColumn = printGridPosition(columns, c);
            const entry = byAddress.get(keyOf(physicalRow, physicalColumn));
            const index = Number(entry?.attrs.s ?? 0);
            const patch = planned.resolve(physicalRow, physicalColumn, entry ? worksheetConditionValue(entry, strings) : null);
            const { numberFormat, ...visual } = patch ?? {};
            if (entry) row[c] = worksheetWindowText(value(entry, numberFormat), fullText, clipped[position], r, c);
            styles[position].add(r, c, Object.keys(visual).length ? composeWorksheetStyle(formatting, appearance.base, styleCache, index, visual) : index);
          }
        }
      });
    } else {
      for (const entry of selected) {
        const text = value(entry);
        grids.forEach(({ rows, columns }, index) => {
          const r = printGridIndex(rows, entry.row), c = printGridIndex(columns, entry.col);
          if (r >= 0 && c >= 0) {
            matrices[index][r][c] = worksheetWindowText(text, fullText, clipped[index], r, c);
            styles?.[index].add(r, c, Number(entry.attrs.s ?? 0));
          }
        });
      }
    }
    const snapshots = matrices.map((cells, position) => {
      const formats = styles?.[position].snapshot();
      return { ...(merges ? merges.snapshot(cells, position) : { cells }), ...(formats && { formats }),
        ...(clipped[position].length && { clipped: clipped[position] }), ...visibility?.hiddenTracks(grids[position]),
        ...(visibilityEnd !== undefined && visibility?.hasHiddenRows(grids[position].rows[0].first, visibilityEnd) && { hasHiddenRows: true }),
        ...(planned?.incomplete && { conditionalIncomplete: true }) };
    });
    return { snapshots, totalRows, totalColumns };
  }

  async projectRows(index, range) {
    const projection = createSheetProjection(range);
    const visibility = range.includeHidden ? null : collectWorksheetGrid();
    const { value, decode } = await this.scanPreviewCells(index, entry =>
      !visibility?.hiddenCell(entry.row, entry.col) && projection.add(entry.row, entry.col, entry),
    range.dateColumn, { visibility, merges: { add: projection.cover } });
    return projection.finish((cell) => range.includeNumbers ? decode(cell) : value(cell));
  }

  async save(changes, progress = () => {}, { invalidateFormulaCaches = false } = {}) {
    if (![...changes.values()].some((cells) => cells.size)) return this.file;
    if (this.restricted) throw worksheetIssue('workbook-protected', 'This workbook is protected.');
    const updates = new Map([...changes].filter(([, cells]) => cells.size).map(([index, cells]) => [this.sheets[index].path, cells]));
    const invalidate = invalidateFormulaCaches ? new Set(this.sheets.map(({ path }) => path)) : new Set();
    const writer = new ZipWriter(new BlobWriter(mime), { level: 6 });
    let count = 0;
    for (const [name, entry] of this.entries) {
      let xml;
      if (name === this.path) xml = recalculate(this.workbook);
      else if (!entry.directory && (updates.has(name) || invalidate.has(name))) {
        const original = await readXml(entry);
        const edited = updates.has(name) ? replaceCells(original, updates.get(name)) : original;
        const next = invalidate.has(name) ? withoutFormulaCaches(edited) : edited;
        if (next !== original) xml = next;
      }
      if (entry.directory) await writer.add(name, undefined, { entry });
      else if (xml !== undefined) {
        const utf8 = xml.replace(/^<\?xml[ \t\r\n][^?]*\?>/u, (declaration) =>
          declaration.replace(/\bencoding\s*=\s*(["'])utf-16(?:le|be)?\1/iu, 'encoding="UTF-8"'));
        await writer.add(name, new TextReader(utf8), { entry });
      } else {
        const source = new TransformStream();
        await Promise.all([
          entry.getData(source.writable, { passThrough: true }),
          writer.add(name, source.readable, { entry, passThrough: true, size: entry.compressedSize }),
        ]);
      }
      progress({ scanned: ++count, total: this.entries.size });
    }
    return writer.close();
  }
}

function withoutFormulaCaches(xml) {
  if (!xml.includes('<f') && !xml.includes(':f')) return xml;
  const ranges = [];
  cellsIn(xml, { cell(entry) {
    if (entry.calculated && entry.formulaRange) ranges.push(readRange(entry.formulaRange));
  } });
  const patches = [];
  let values = [];
  const handlers = cellHandlers({ cell({ row, col, typed }) {
    if (values.length && (typed || ranges.some((range) => containsCell(range, row, col)))) patches.push(...values);
    values = [];
  } });
  scan(xml, { open: handlers.open, close(entry, stack, end) {
    // A follower in a calculated range can store its result as an inline string.
    if ((entry.kind === 'v' || entry.kind === 'is') && stack.length === 4 && stack[1]?.kind === 'sheetData' && stack[3]?.kind === 'c') {
      values.push({ start: entry.start, end, value: '' });
    }
    handlers.close(entry, stack, end);
  } }, true);
  return patches.length ? applySplices(xml, patches) : xml;
}

function applySplices(source, patches) {
  const parts = [];
  let at = 0;
  for (const { start, end, value } of patches.sort((a, b) => a.start - b.start)) {
    if (start < at) throw new Error('Excel XML has overlapping edit regions.');
    parts.push(source.slice(at, start), value);
    at = end;
  }
  parts.push(source.slice(at));
  return parts.join('');
}

function recalculate(xml) {
  let calc;
  let insertion;
  let prefix = '';
  const after = new Set(['oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst']);
  scan(xml, { open(entry, stack) {
    if (!stack.length) prefix = prefixOf(entry.tag.name);
    if (stack.length !== 1) return;
    if (entry.kind === 'calcPr') calc = entry;
    if (insertion === undefined && after.has(entry.kind)) insertion = entry.start;
  }, close(entry, stack, end) {
    if (!stack.length && insertion === undefined) insertion = xml.lastIndexOf('</', end - 1);
  } }, true);
  if (calc) {
    const open = xml.slice(calc.start, calc.openEnd).replace(/\s+fullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
      .replace(/\/?>$/, (end) => ' fullCalcOnLoad="1"' + end);
    return applySplices(xml, [{ start: calc.start, end: calc.openEnd, value: open }]);
  }
  return applySplices(xml, [{ start: insertion, end: insertion, value: '<' + prefix + 'calcPr fullCalcOnLoad="1"/>' }]);
}

function cellXml(prefix, row, col, value, sourceTag = '', style = value?.[inheritedCellStyle] ?? 0) {
  const name = prefix + 'c';
  const old = sourceTag.replace(/^<[^\s/>]+|\/?>$/g, '').replace(/\s+t\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
  if (!value && !sourceTag) return '';
  const tag = '<' + name + (old || ' r="' + address(row, col) + '"' + (style ? ' s="' + style + '"' : ''));
  if (!value) return tag + '/>';
  const type = worksheetCellType(value);
  if (type === 's') return tag + ' t="inlineStr"><' + prefix + 'is><' + prefix + 't xml:space="preserve">' +
    xmlText(value.raw) + '</' + prefix + 't></' + prefix + 'is></' + name + '>';
  return tag + ' t="' + type + '"><' + prefix + 'v>' + xmlText(value.raw) + '</' + prefix + 'v></' + name + '>';
}

function expandedWorksheetDimension(reference, touched) {
  let area;
  try { area = readRange(reference ?? ''); }
  catch { return null; }
  let changed = false;
  for (const [row, cells] of touched) {
    for (const { col, value } of cells) {
      if (!value || containsCell(area, row, col)) continue;
      area.top = Math.min(area.top, row);
      area.left = Math.min(area.left, col);
      area.bottom = Math.max(area.bottom, row);
      area.right = Math.max(area.right, col);
      changed = true;
    }
  }
  return changed ? address(area.top, area.left) + ':' + address(area.bottom, area.right) : null;
}

export function replaceCells(xml, changes) {
  const touched = new Map();
  for (const [key, value] of changes) {
    const { row, col } = spot(key);
    if (!touched.has(row)) touched.set(row, []);
    touched.get(row).push({ col, value });
  }
  const sorted = [...touched.keys()].sort((a, b) => a - b);
  for (const cells of touched.values()) cells.sort((a, b) => a.col - b.col);
  const patches = [];
  let next = 0;
  let pending = [];
  let editingRow = -1;
  let prefix = '';
  let rowPrefix = '';
  function insert(start, value, end = start) { if (value || end > start) patches.push({ start, end, value }); }
  function upTo(row) {
    let output = '';
    while (next < sorted.length && sorted[next] < row) {
      const current = sorted[next++];
      const values = touched.get(current).map(({ col, value }) => cellXml(prefix, current, col, value)).join('');
      if (values) output += '<' + prefix + 'row r="' + (current + 1) + '">' + values + '</' + prefix + 'row>';
    }
    return output;
  }
  cellsIn(xml, {
    rootChild(entry) {
      if (entry.kind === 'sheetData') prefix = prefixOf(entry.tag.name);
      if (entry.kind !== 'dimension') return;
      const reference = expandedWorksheetDimension(entry.tag.attributes.ref, touched);
      if (!reference) return;
      const open = xml.slice(entry.start, entry.openEnd).replace(/(\sref\s*=\s*)(["'])(.*?)\2/su,
        (_, attribute, quote) => attribute + quote + reference + quote);
      insert(entry.start, open, entry.openEnd);
    },
    rowOpen(entry) {
      insert(entry.start, upTo(entry.row));
      if (entry.row !== sorted[next]) return;
      next++;
      editingRow = entry.row;
      // A row may rebind the default namespace or the sheetData prefix.
      rowPrefix = prefixOf(entry.tag.name);
      pending = touched.get(entry.row).slice().reverse();
      if (entry.tag.isSelfClosing) {
        const values = pending.reverse().map(({ col, value }) => cellXml(rowPrefix, entry.row, col, value)).join('');
        if (values) insert(entry.openEnd - 2, '>' + values + '</' + entry.tag.name + '>', entry.openEnd);
        pending = [];
      }
    },
    cell(entry, end) {
      if (entry.row !== editingRow) return;
      let adding = '';
      while (pending.length && pending.at(-1).col < entry.col) {
        const { col, value } = pending.pop();
        adding += cellXml(rowPrefix, entry.row, col, value);
      }
      if (pending.length && pending.at(-1).col === entry.col) {
        const { value } = pending.pop();
        if (entry.typed || entry.attrs.cm || entry.attrs.vm || entry.malformed) throw new Error('This Excel cell has a formula or workbook metadata.');
        insert(entry.start, adding + cellXml(prefixOf(entry.tag.name), entry.row, entry.col, value, xml.slice(entry.start, entry.openEnd)), end);
      } else insert(entry.start, adding);
    },
    rowClose(entry, end) {
      if (entry.row !== editingRow || entry.tag.isSelfClosing) return;
      // SpreadsheetML requires extLst to remain the last child of a row.
      insert(entry.extensionStart ?? xml.lastIndexOf('</', end - 1),
        pending.reverse().map(({ col, value }) => cellXml(rowPrefix, entry.row, col, value)).join(''));
      editingRow = -1;
    },
    rootClose(entry, end) {
      if (entry.kind !== 'sheetData') return;
      const values = upTo(maxRows);
      if (!values) return;
      if (entry.tag.isSelfClosing) insert(entry.openEnd - 2, '>' + values + '</' + entry.tag.name + '>', end);
      else insert(xml.lastIndexOf('</', end - 1), values);
    },
  }, true);
  if (!patches.length) return xml;
  return applySplices(xml, patches);
}

function worksheetSource({ rows, width, layout, wrapMultiline, dateColumns = [], calendarStyles, columnStyles }, record, preserveTail, copyExtent) {
  const encoder = new TextEncoder();
  const iterator = rows[Symbol.asyncIterator]?.() ?? rows[Symbol.iterator]();
  let index = 0;
  let started = false;
  let trailingBlank = false;
  let lastColumnUsed = false;
  let openRow = false;
  return new ReadableStream({ async pull(controller) {
    if (!started) {
      const freeze = layout?.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' : '';
      const columnWidths = layout?.columnWidths?.slice() ?? [];
      for (const column of dateColumns) columnWidths[column] ??= 16;
      const widths = columnWidths.map((size, col) => '<col min="' + (col + 1) + '" max="' + (col + 1) + '" width="' + size + '" customWidth="1"/>').join('');
      controller.enqueue(encoder.encode(declaration + '<worksheet xmlns="' + sheetNS + '">' + freeze +
        (widths ? '<cols>' + widths + '</cols>' : '') + '<sheetData>'));
      started = true;
    }
    let chunk = '';
    while (chunk.length < 65_536) {
      const { value: row, done } = await iterator.next();
      if (done) {
        if (index && (trailingBlank || !lastColumnUsed) && preserveTail?.(index, openRow && lastColumnUsed)) {
          const corner = '<c r="' + address(index - 1, width - 1) + '"/>';
          chunk += openRow ? corner : '<row r="' + index + '">' + corner + '</row>';
        }
        if (openRow) chunk += '</row>';
        controller.enqueue(encoder.encode(chunk + '</sheetData></worksheet>'));
        controller.close();
        return;
      }
      if (openRow) chunk += '</row>';
      if (index >= maxRows) throw new Error('The result exceeds Excel’s row limit.');
      let values = '';
      let used = 0;
      let lines = 1;
      const header = index === 0 && layout?.header;
      for (let i = 0; i < width; i++) {
        const cell = row[i];
        if (!cell) continue;
        if (cell.raw.length > maxText) {
          throw worksheetIssue('sheet-xlsx-cell-text-limit', `An Excel cell can contain up to ${maxText.toLocaleString('en-US')} characters.`);
        }
        const multiline = wrapMultiline && cell.type === 's' && /[\r\n]/u.test(cell.raw);
        const dateSerial = wrapMultiline && cell.type === 'd' ? cell.dateSerial : undefined;
        const numberStyle = wrapMultiline && (dateSerial !== undefined ? csvDateStyle : cell.numberKind === 'percent' ?
          csvPercentStyle : csvCurrencyStyles.get(cell.currency));
        const calendarStyle = cell.calendarStyle && calendarStyles?.get(cell.calendarStyle);
        const columnStyle = cell.type === 'n' && columnStyles?.[i];
        const style = columnStyle || calendarStyle || numberStyle || (layout ? (cell.type === 's' ? 3 : 1) + Number(Boolean(header)) : multiline ? 3 : 0);
        // Excel and LibreOffice map serials before March 1900 to different calendar dates.
        const value = dateSerial !== undefined && cell.raw >= '1900-03-01' ? { type: 'n', raw: dateSerial } : cell;
        if (copyExtent && missingFormulaCache(cell)) {
          values += '<c r="' + address(index, i) + '"/>';
          copyExtent.hasMissing = true;
        } else values += cellXml('', index, i, value, '', style);
        if (copyExtent) copyExtent.width = Math.max(copyExtent.width, i + 1);
        used++;
        if (layout) lines = Math.max(lines, cell.raw.split('\n').reduce((total, line) =>
          total + Math.max(1, Math.ceil(line.length / (layout.columnWidths?.[i] ?? 25))), 0));
      }
      // Only the final record can establish that the whole right edge was empty.
      // Defer the closing tag so a single blank cell can preserve the width
      // without buffering the row, writing duplicate rows or filling every gap.
      openRow = Boolean(values || layout);
      if (openRow) {
        const height = layout ? ' ht="' + Math.min(408, 5 + lines * 15) + '" customHeight="1"' : '';
        chunk += '<row r="' + (index + 1) + '"' + height + '>' + values;
      }
      if (copyExtent && used) copyExtent.height = index + 1;
      if (preserveTail) {
        trailingBlank = !row.some((cell) => cell?.raw);
        lastColumnUsed ||= Boolean(row[width - 1]);
      }
      index++;
      record(used);
    }
    controller.enqueue(encoder.encode(chunk));
  }, cancel: () => iterator.return?.() });
}

function wrappedCellStyle(text, header) {
  return '<xf numFmtId="' + (text ? '49' : '0') + '" fontId="' + (header ? '1' : '0') + '" fillId="' + (header ? '2' : '0') +
    '" borderId="0" xfId="0"' + (text ? ' applyNumberFormat="1"' : '') + (header ? ' applyFont="1" applyFill="1"' : '') +
    ' applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>';
}

const wrappedStyleCount = 5;
const csvDateStyle = wrappedStyleCount;
const csvPercentStyle = csvDateStyle + 1;
const csvCurrencies = ['$', '€', '£', '¥', '₹'];
const csvCurrencyStyles = new Map(csvCurrencies.map((currency, index) => [currency, csvPercentStyle + 1 + index]));
const csvPercentFormat = '0.00###########%';
const csvCurrencyByFormat = new Map(csvCurrencies.map(currency => ['"' + currency + '"#,##0.00', currency]));
const csvNumberFormats = ['yyyy-mm-dd', csvPercentFormat, ...csvCurrencyByFormat.keys()];
const calendarNumberFormats = new Map([
  ['date', 'yyyy-mm-dd'],
  ['date-time', 'yyyy-mm-dd hh:mm:ss.000'],
  ['time', 'hh:mm:ss.000'],
]);

function wrappedStyles(numberFormats) {
  const formats = numberFormats.map((code, index) =>
    '<numFmt numFmtId="' + (164 + index) + '" formatCode="' + xmlText(code) + '"/>').join('');
  const numberStyles = numberFormats.map((_, index) =>
    '<xf numFmtId="' + (164 + index) + '" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>').join('');
  return '<styleSheet xmlns="' + sheetNS + '">' +
    (formats ? '<numFmts count="' + numberFormats.length + '">' + formats + '</numFmts>' : '') +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE4F3ED"/><bgColor indexed="64"/>' +
    '</patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="' + (wrappedStyleCount + numberFormats.length) + '">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    wrappedCellStyle(false, false) + wrappedCellStyle(false, true) + wrappedCellStyle(true, false) + wrappedCellStyle(true, true) + numberStyles +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

export async function makeExcel({ name, sheetName = 'Sheet1', rows, width, wrapMultiline = false, dateColumns,
  sheets = [{ sheetName, rows, width, wrapMultiline, dateColumns }], progress,
  preserveProjectedRows = false, preserveFormulaCacheBlanks = false, date1904 }) {
  const writer = new ZipWriter(new BlobWriter(mime), { level: 6 });
  const styled = date1904 !== undefined || sheets.some((sheet) => sheet.layout || sheet.wrapMultiline || sheet.columnFormats?.length);
  const numberFormats = sheets.some((sheet) => sheet.wrapMultiline) ? [...csvNumberFormats] : [];
  const calendarStyles = new Map();
  if (date1904 !== undefined) {
    // These cells keep their original numeric serials and the source workbook's calendar.
    for (const [kind, format] of calendarNumberFormats) {
      calendarStyles.set(kind, wrappedStyleCount + numberFormats.length);
      numberFormats.push(format);
    }
  }
  const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const sheetParts = sheets.map((sheet, index) => ({ ...sheet, id: index + 1, target: 'worksheets/sheet' + (index + 1) + '.xml' }));
  for (const sheet of sheetParts) {
    if (!sheet.columnFormats) continue;
    sheet.columnStyles = sheet.columnFormats.map((code) => {
      if (!code) return 0;
      const index = numberFormats.indexOf(code);
      return wrappedStyleCount + (index === -1 ? numberFormats.push(code) - 1 : index);
    });
  }
  const overrides = sheetParts.map(({ target }) => '<Override PartName="/xl/' + target + '" ContentType="' + content + 'worksheet+xml"/>').join('');
  const names = sheetParts.map((sheet) => '<sheet name="' + xmlText(sheet.sheetName) + '" sheetId="' + sheet.id + '" r:id="rId' + sheet.id + '"/>').join('');
  const relations = sheetParts.map((sheet) => '<Relationship Id="rId' + sheet.id + '" Type="' + documentNS + '/worksheet" Target="' + sheet.target + '"/>').join('');
  const styleLink = styled ? '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + documentNS + '/styles" Target="styles.xml"/>' : '';
  const [firstSheet] = sheetParts;
  const plainSheet = sheetParts.length === 1 && !firstSheet.layout && firstSheet.width > 0;
  const copyExtent = preserveFormulaCacheBlanks && plainSheet ? { height: 0, width: 0, hasMissing: false } : null;
  const preserveProjection = preserveProjectedRows && plainSheet;
  const deferWorkbook = copyExtent || preserveProjection;
  const workbookPath = 'xl/workbook.xml';
  const workbookStart = '<workbook xmlns="' + sheetNS + '" xmlns:r="' + documentNS + '">' +
    (date1904 ? '<workbookPr date1904="1"/>' : '') +
    (styled ? '<bookViews><workbookView/></bookViews>' : '') + '<sheets>' + names + '</sheets>';
  const parts = {
    '[Content_Types].xml': '<Types xmlns="' + contentNS + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + content + 'sheet.main+xml"/>' +
      overrides + (styled ? '<Override PartName="/xl/styles.xml" ContentType="' + content + 'styles+xml"/>' : '') + '</Types>',
    '_rels/.rels': '<Relationships xmlns="' + packageNS + '"><Relationship Id="rId1" Type="' + documentNS + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    [workbookPath]: workbookStart + '</workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + packageNS + '">' + relations + styleLink + '</Relationships>',
    ...(styled && { 'xl/styles.xml': wrappedStyles(numberFormats) }),
  };
  for (const [path, value] of Object.entries(parts)) {
    if (!deferWorkbook || path !== workbookPath) await writer.add(path, new TextReader(declaration + value));
  }
  let written = 0;
  let cells = 0;
  let projectedRows = 0;
  function preserveTail(rowCount, hasCells) {
    if (!projectedExtentFits(rowCount, firstSheet.width)) return false;
    projectedRows = rowCount;
    if (hasCells || cells >= maxCells) return false;
    cells++;
    return true;
  }
  function record(count) {
    cells += count;
    if (cells > maxCells) throw new Error('The result exceeds the Excel cell limit.');
    if (++written % 2048 === 0) progress?.({ scanned: written });
  }
  for (const sheet of sheetParts) {
    await writer.add('xl/' + sheet.target, worksheetSource({ ...sheet, calendarStyles }, record,
      preserveProjection ? preserveTail : undefined, copyExtent), { zip64: false });
  }
  if (deferWorkbook) {
    let definedNames = '';
    const extent = projectedRows ? { height: projectedRows, width: firstSheet.width } : copyExtent?.hasMissing ? copyExtent : null;
    if (extent) {
      const sheet = "'" + firstSheet.sheetName.replaceAll("'", "''") + "'";
      const reference = sheet + '!$A$1:$' + columnName(extent.width - 1) + '$' + extent.height;
      definedNames = '<definedNames><definedName name="' + projectedRowsName + '" localSheetId="0" hidden="1">' +
        xmlText(reference) + '</definedName></definedNames>';
    }
    await writer.add(workbookPath, new TextReader(declaration + workbookStart + definedNames + '</workbook>'));
  }
  return { name, blob: await writer.close(), written };
}

export function lockedRegion(regions, row, col) {
  return regions.some((area) => containsCell(area, row, col) && (area.entire || area.top !== row || area.left !== col));
}
