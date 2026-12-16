import { fieldKey, fieldLabel } from './edit/form-values.js';
import { exportableFormData } from './form-data-plan.js';

export const responseLimits = { files: 120, fields: 4_096, characters: 8_000_000 };

const storedValue = (value) => Array.isArray(value) ? JSON.stringify(value) : value;

function responseValue(value, maxText) {
  if (value === undefined) return { state: 'unavailable' };
  if (value === null || value === '' || Array.isArray(value) && !value.length) return { state: 'blank' };
  const text = storedValue(value);
  if (typeof text === 'string' && text.length > maxText) return { state: 'oversized' };
  return { state: 'filled', content: value };
}

export function responseData(entries, maxText, withheld = new Set()) {
  if (!entries.length) return { issue: 'no-values' };
  if (entries.length + withheld.size > responseLimits.fields || entries.some(([name]) => name.length > maxText)) {
    return { issue: 'file-limit' };
  }
  const values = new Map();
  let cost = 0, answered = 0, unavailable = 0;
  for (const [name, value, label = name] of entries) {
    const item = responseValue(value, maxText);
    if (item.state === 'filled') answered++;
    if (item.state === 'unavailable' || item.state === 'oversized') unavailable++;
    cost += name.length + label.length + String(storedValue(item.content) ?? '').length;
    values.set(name, { ...item, label });
  }
  cost += [...withheld].reduce((sum, name) => sum + name.length, 0);
  return { values, withheld, cost, answered, unavailable };
}

export function nativeResponseData(fields, { maxText, drafts = new Map(), calculation }) {
  if (!fields.length) return { issue: 'no-form' };
  const failed = new Set(calculation?.review.filter(({ issue }) => issue).map(({ key }) => key));
  const { offered, withheld } = exportableFormData(fields, drafts, calculation?.entries);
  const entries = offered.map(({ name, json, field }) => [name, failed.has(fieldKey(field)) ? undefined : json, fieldLabel(field)]);
  return responseData(entries, maxText, withheld);
}

export function responseColumns(rows) {
  const columns = new Map();
  for (const { result } of rows) for (const [name, { label }] of result.values) {
    if (!columns.has(name)) columns.set(name, { name, label });
  }
  return [...columns.values()];
}

export function responseCell(result, name) {
  return result.values.get(name) ?? { state: result.withheld.has(name) ? 'unavailable' : 'missing' };
}

export function responseSourceHeading(base, columns) {
  const names = new Set(columns.map(({ name }) => name.toLowerCase()));
  let heading = base;
  for (let suffix = 2; names.has(heading.toLowerCase()); suffix++) heading = `${base} (${suffix})`;
  return heading;
}

export function responseWorkbookSheets(rows, columns, { names, includeStatus, stringCell, signal }) {
  const headers = [responseSourceHeading(names.source, columns), ...columns.map(({ name }) => name)];
  const layout = { header: true, columnWidths: headers.map((name, index) => Math.max(index ? 23 : 31, Math.min(46, name.length + 5))) };
  function sheet(sheetName, cellFor) {
    return { sheetName, width: headers.length, layout, rows: (function* () {
      yield headers.map(stringCell);
      for (const row of rows) {
        signal?.throwIfAborted();
        yield [stringCell(row.name), ...columns.map(({ name }) => cellFor(responseCell(row.result, name)))];
      }
    })() };
  }
  const sheets = [sheet(names.responses, ({ content }) => typeof content === 'boolean' ?
    { type: 'b', raw: content ? '1' : '0' } : stringCell(storedValue(content) ?? ''))];
  if (includeStatus) sheets.push(sheet(names.status, ({ state }) => stringCell(names.states[state])));
  return sheets;
}
