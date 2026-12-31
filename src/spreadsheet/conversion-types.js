import { workflowHeading, workflowHeadings, workflowTargets } from '../shared/workflow-fields.js';
import { normalizeDigits } from '../shared/locale-number.js';
import { previewPrefix } from '../shared/text-segments.js';
import { spreadsheetNumber } from '../shared/tabular.js';
import { excelSerialStart, readCalendarText, worksheetDateSerial } from './calendar.js';
import { projectionRowLimit, projectionTextLimit } from './cells.js';

const yearFirstDate = /^(?:\d{4}([-\/])\d{1,2}\1\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日)$/u;
const shortSlashDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u;
const decimalCharacters = /^[+−＋－.,．，٫\p{Decimal_Number}-]+$/u;
const decimalDot = /^[+−-]?(?:0|[1-9]\d*)(?:[.٫]\d+)?$/u;
const decimalComma = /^[+−-]?(?:0|[1-9]\d*)(?:[,٫]\d+)?$/u;
const formattedCharacters = /^[+−＋－.,．，٫٬\p{Decimal_Number} \u00a0\u202f%％٪$€£¥￥₹-]+$/u;
const currencyPrefix = /^([+−-]?)([$€£¥₹]) *(.*)$/u;
const currencySuffix = /^(.*?) *([$€£¥₹])$/u;
const percentSuffix = /^(.*?) *[%٪]$/u;
const identifierWords = /(?:^| )(?:id|identifier|uuid|sku|code|(?:phone|mobile|telephone|tel|cellphone)(?: number| no)?|contact number|postcode|postal code|zip(?: code)?|telefono|telefon|handy|postleitzahl|plz|celular|telefone|telemovel|codigo postal|code postal|cep)$/u;
const identifierLabels = /(?:手機|手机|電話|电话|身份[证證]|工[号號]|員工編號|员工编号|郵編|郵遞區號|郵政編碼|邮编|邮政编码|証明書番号|携帯番号|郵便番号|전화번호|우편번호)/u;

function calendarDate(value) {
  const stamp = readCalendarText(value);
  return stamp !== null && stamp >= excelSerialStart ? stamp : null;
}

function slashDateStamp(match, order) {
  const [, first, second, year] = match;
  const [month, day] = order === 'dmy' ? [second, first] : [first, second];
  return calendarDate(year + '-' + month + '-' + day);
}

function formattedCsvNumber(raw, decimal) {
  if (!formattedCharacters.test(raw)) return null;
  const digits = normalizeDigits(raw);
  const percent = percentSuffix.exec(digits);
  if (percent) {
    const value = spreadsheetNumber(percent[1], decimal);
    if (value === null) return null;
    const [coefficient, exponent = '0'] = value.split('e');
    const fraction = Number(coefficient + 'e' + (Number(exponent) - 2));
    if (value !== '0' && Math.abs(fraction) < 1e-307) return null;
    return { type: 'n', raw: String(fraction), numberKind: 'percent' };
  }
  const prefix = currencyPrefix.exec(digits);
  const suffix = prefix ? null : currencySuffix.exec(digits);
  if (!prefix && !suffix) return null;
  const value = spreadsheetNumber(prefix ? prefix[1] + prefix[3] : suffix[1], decimal);
  return value === null ? null : { type: 'n', raw: value, numberKind: 'currency', currency: (prefix ?? suffix)[2] };
}

export function csvExcelCell(cell, decimal, slashOrder) {
  const raw = cell?.raw;
  if (cell?.type !== 's' || cell.formula !== undefined || !raw || raw !== raw.trim()) return null;
  const slash = shortSlashDate.exec(raw);
  const stamp = slash && (slashOrder || Number(slash[1]) === Number(slash[2])) ? slashDateStamp(slash, slashOrder) :
    yearFirstDate.test(raw) ? calendarDate(raw) : null;
  if (stamp !== null) return { type: 'd', raw: new Date(stamp).toISOString().slice(0, 10), dateSerial: worksheetDateSerial(stamp) };
  // Compatibility normalization would otherwise interpret circled digits and footnote markers as numbers.
  if (!decimalCharacters.test(raw)) return formattedCsvNumber(raw, decimal);
  const digits = normalizeDigits(raw);
  const valid = decimal === ',' ? decimalComma : decimalDot;
  if (!valid.test(digits)) return null;
  const number = spreadsheetNumber(digits, decimal);
  return number === null ? null : { type: 'n', raw: number };
}

function columnSlashOrder(count, start, valueAt) {
  let dmy = true;
  let mdy = true;
  for (let position = start; position < count && (dmy || mdy); position++) {
    const match = shortSlashDate.exec(valueAt(position)?.raw ?? '');
    if (!match) continue;
    dmy &&= slashDateStamp(match, 'dmy') !== null;
    mdy &&= slashDateStamp(match, 'mdy') !== null;
  }
  // Infer an order only when the values agree on exactly one calendar interpretation.
  return dmy === mdy ? null : dmy ? 'dmy' : 'mdy';
}

// Contact exports often arrive in a different language from the interface.
// Match whole field names so a price or call count can still be a number.
const phoneHeadings = new Set([
  'phonenumber', 'mobilephone', 'mobilenumber', 'telephonenumber', 'fax', 'fax number', 'e 164',
  'telefonnummer', 'mobilnummer', 'telefoonnummer', 'numer telefonu', 'telefon numarası',
  'số điện thoại', 'điện thoại', 'numero ng telepono', 'telepono', 'nomor telepon', 'telepon',
  'номер телефона', 'номер телефону', 'телефон', 'เบอร์โทรศัพท์', 'โทรศัพท์',
  'رقم الهاتف', 'الهاتف', 'هاتف', 'رقم الجوال', 'شماره تلفن', 'تلفن', 'فون نمبر', 'מספר טלפון', 'טלפון',
  'फ़ोन नंबर', 'फोन नंबर', 'मोबाइल नंबर', 'ফোন নম্বর', 'মোবাইল নম্বর', 'தொலைபேசி எண்', 'nambari ya simu',
]);

// Keep the length suffix when matching normalized catalog fields. Treat
// “GTIN-14” and “GTIN14” alike without catching “GTIN count” or “GTIN-15”.
const publicationHeading = /^(?:isbn(?: ?(?:10|13))?|(?:[ep] ?)?issn)$/u;
const productHeading = /^(?:gtin(?: ?(?:8|12|13|14))?|ean(?: ?(?:8|13))?|upc(?: ?[ae])?|barcode)$/u;

function identifierHeading(label) {
  if (!label) return false;
  const folded = label.normalize('NFKC').toLowerCase();
  const words = folded.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z]+/gu, ' ').trim();
  if (identifierWords.test(words) || identifierLabels.test(label)) return true;
  const field = folded.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  if (publicationHeading.test(field) || productHeading.test(field)) return true;
  // Repeated columns in contact lists use names such as “Phone 1 - Value”.
  return phoneHeadings.has(field) || /^phone [0-9]+ value$/u.test(field);
}

function literalColumns(area, headerRow, start, count, rowAt, get) {
  const literal = new Set();
  const links = [];
  let primary, fallback;
  let hasLabel = false;
  for (let col = area.left; col <= area.right; col++) {
    const label = get(headerRow, col)?.raw;
    if (!label) continue;
    const field = workflowHeading(label);
    if (workflowHeadings.label.has(field)) hasLabel = true;
    const key = workflowHeadings.id.has(field);
    if (key) primary ??= col;
    const reference = workflowHeadings.next.has(field);
    if (key || identifierHeading(label) || reference && field.endsWith('id')) {
      literal.add(col);
      if (!reference) fallback ??= col;
    } else if (reference) links.push(col);
  }

  // "Next" may also be a metric. Only protect a reference when its nonempty
  // targets point to actual keys in a labelled workflow. Prefer its explicit
  // ID field over a catalog code the user can map as the ID.
  const id = primary ?? fallback;
  // Never build an ID index larger than the workflow importer can read.
  if (!hasLabel || id === undefined || !links.length || count - start > projectionRowLimit) return literal;
  const value = (position, col) => get(rowAt(position), col)?.raw?.trim() ?? '';
  const keys = new Set();
  for (let i = start; i < count; i++) {
    const key = value(i, id);
    if (key) keys.add(key);
  }
  for (const col of links) {
    let linked = false;
    for (let i = start; i < count; i++) {
      const next = value(i, col);
      if (!next) continue;
      const targets = next.length > projectionTextLimit ? [] : workflowTargets(next, keys);
      linked = targets.length > 0 && targets.every(key => keys.has(key));
      if (!linked) break;
    }
    if (linked) literal.add(col);
  }
  return literal;
}

// Suggest only a consistent alternative. A three-digit suffix could be a thousands group.
function alternativeDecimal(count, start, valueAt, decimal) {
  const separator = decimal === ',' ? '.' : ',';
  let example;
  for (let position = start; position < count; position++) {
    const cell = valueAt(position);
    if (!cell?.raw && cell?.formula === undefined) continue;
    const candidate = csvExcelCell(cell, separator);
    if (candidate?.type !== 'n' || candidate.numberKind) return;
    const digits = normalizeDigits(cell.raw);
    if (digits.includes(separator)) {
      if (!/[.,]\d{1,2}$/u.test(digits)) return;
      example ??= previewPrefix(cell.raw, 80);
    } else if (!/^[+−-]?\d+$/u.test(digits)) return;
  }
  if (example) return { separator, example };
}

export function inferredCsvColumns({ area, count, hasHeader, sourceHasHeader = hasHeader, headerRow = 0, decimal, suggestDecimal, rowAt, get }) {
  let suggestion;
  const columns = [];
  const start = hasHeader ? 1 : 0;
  const literal = sourceHasHeader && literalColumns(area, headerRow, start, count, rowAt, get);
  for (let col = area.left; col <= area.right; col++) {
    const label = sourceHasHeader ? get(headerRow, col)?.raw : undefined;
    if (literal && literal.has(col)) continue;
    const heading = hasHeader ? { label: label == null ? undefined : previewPrefix(label, 80) } : {};
    let inferred;
    let example;
    let slashOrder;
    const valueAt = (position) => get(rowAt(position), col);
    for (let position = start; position < count; position++) {
      const cell = valueAt(position);
      if (!cell?.raw && cell?.formula === undefined) continue;
      if (slashOrder === undefined && shortSlashDate.test(cell.raw)) slashOrder = columnSlashOrder(count, start, valueAt);
      const typed = csvExcelCell(cell, decimal, slashOrder);
      if (!typed || inferred && (typed.type !== inferred.type || typed.numberKind !== inferred.numberKind || typed.currency !== inferred.currency)) {
        if (suggestDecimal && !suggestion && !typed && /[.,，．]/u.test(cell.raw)) {
          const alternative = alternativeDecimal(count, start, valueAt, decimal);
          if (alternative) suggestion = { ...alternative, col, ...heading };
        }
        inferred = undefined;
        break;
      }
      inferred = typed;
      example ??= previewPrefix(cell.raw, 80);
    }
    if (inferred) {
      const { type, numberKind } = inferred;
      columns.push({ col, type, example, ...heading,
        ...(slashOrder && { slashOrder }), ...(numberKind && { numberKind }) });
    }
  }
  return suggestDecimal ? { columns, suggestion } : columns;
}
