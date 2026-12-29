import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { decodePdfTextString, pdfStringBytes } from './pdf-object-graph.js';
import { tableScopes } from './preflight-table-grid.js';
import { tagEntries, tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const refName = (raw) => raw instanceof PDFRef ? raw.toString() : undefined;
const byteLimit = 512;
const headerLimit = 160;

export function tableStringBytes(value) {
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return null;
  const bytes = pdfStringBytes(value);
  return bytes.length <= byteLimit ? Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('') : null;
}

export function tableIdentifier(value) {
  const key = tableStringBytes(value);
  if (!key) return null;
  return { key,
    label: decodePdfTextString(value).replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 120).trim() };
}

function attributes(tokens, context) {
  const result = {};
  for (const operand of tokens) {
    const attribute = context.lookup(operand);
    if (tagValue(attribute, 'O') !== name('Table')) continue;
    for (const field of ['RowSpan', 'ColSpan', 'Scope', 'Headers']) {
      if (attribute.has(name(field))) result[field] = tagValue(attribute, field);
    }
  }
  return result;
}

function span(value) {
  if (value === undefined) return 1;
  const count = value instanceof PDFNumber ? value.asNumber() : 0;
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function readHeaders(value) {
  if (value === undefined) return { headers: null, supported: true };
  if (!(value instanceof PDFArray) || value.size() > headerLimit) return { headers: [], supported: false };
  const headers = value.asArray().map((entry, index) => tableIdentifier(value.context.lookup(entry)) ??
    { key: 'invalid-' + index, label: '' });
  return { headers, supported: true };
}

export function preflightTableAttributes(tag, classMap) {
  const { context } = tag;
  const classes = tagEntries(tag, 'C').flatMap((raw) => {
    const key = context.lookup(raw);
    return key instanceof PDFName && classMap instanceof PDFDict ? tagEntries(classMap, key.decodeText()) : [];
  });
  const fromClass = attributes(classes, context);
  const directEntries = tagEntries(tag, 'A');
  const validShape = directEntries.every((raw, index) => {
    const item = context.lookup(raw);
    return item instanceof PDFDict || item instanceof PDFNumber && Number.isSafeInteger(item.asNumber()) && item.asNumber() >= 0 &&
      index > 0 && context.lookup(directEntries[index - 1]) instanceof PDFDict;
  });
  const effective = { ...fromClass, ...attributes(directEntries, context) };
  const scopeValue = effective.Scope instanceof PDFName ? effective.Scope.decodeText() : null;
  const scope = tableScopes.includes(scopeValue) ? scopeValue : null;
  const { headers, supported } = readHeaders(effective.Headers);
  const object = tag.get(name('A'));
  const array = tagValue(tag, 'A') instanceof PDFArray;
  const direct = directEntries.map((raw) => {
    const attr = context.lookup(raw);
    const table = tagValue(attr, 'O') === name('Table');
    const headers = table ? attr.get(name('Headers')) : undefined;
    return { ref: refName(raw), table, headers: headers instanceof PDFArray ? headers.asArray().map(tableStringBytes) : null };
  });
  const revision = tagValue(tag, 'R');
  const revisionNumber = revision instanceof PDFNumber ? revision.asNumber() : 0;
  return { rowSpan: span(effective.RowSpan), colSpan: span(effective.ColSpan), scope, headers,
    invalidScope: effective.Scope !== undefined && !scope, supported: supported && validShape,
    classScope: fromClass.Scope !== undefined, classHeaders: fromClass.Headers !== undefined,
    attributePlan: { array, object: refName(object), direct, revision: revisionNumber } };
}

export function tableAttributeEdit(previous, read, plan, fields) {
  const value = previous['/A'];
  const operands = plan.array ? plan.object ? read(plan.object) : value : value === undefined ? [] : [value];
  if (!Array.isArray(operands) || operands.length !== plan.direct.length) throw new Error('Table attributes changed.');
  const entries = operands.slice();
  let last = -1;
  for (const [index, part] of plan.direct.entries()) {
    if (!part.table) continue;
    const data = part.ref ? read(part.ref) : operands[index];
    if (data?.['/O'] !== '/Table') throw new Error('Table attribute owner changed.');
    entries[index] = { ...data };
    if (part.headers && !('/Headers' in fields)) {
      if (data['/Headers']?.length !== part.headers.length) throw new Error('Table header references changed.');
      entries[index]['/Headers'] = data['/Headers'].map((item, index) =>
        part.headers[index] === null ? item : 'b:' + part.headers[index]);
    }
    for (const field of Object.keys(fields)) delete entries[index][field];
    last = index;
  }
  if (last === -1 && Object.values(fields).some((item) => item !== undefined)) {
    last = entries.length;
    entries.push({ '/O': '/Table' });
    if (Number.isSafeInteger(plan.revision) && plan.revision > 0) entries.push(plan.revision);
  }
  if (last !== -1) {
    for (const [field, item] of Object.entries(fields)) {
      if (item !== undefined) entries[last][field] = item;
    }
  }
  return entries.length ? entries.length === 1 && !plan.array ? entries[0] : entries : undefined;
}
