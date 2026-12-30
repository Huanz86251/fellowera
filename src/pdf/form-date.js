import { normalizeDigits } from '../shared/locale-number.js';
import { formActionScript } from './form-actions.js';

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const indexedDate = ['m/d', 'm/d/yy', 'mm/dd/yy', 'mm/yy', 'd-mmm', 'd-mmm-yy', 'dd-mmm-yy', 'yy-mm-dd',
  'mmm-yy', 'mmmm-yy', 'mmm d, yyyy', 'mmmm d, yyyy', 'm/d/yy h:MM tt', 'm/d/yy HH:MM'];
const indexedTime = ['HH:MM', 'h:MM tt', 'HH:MM:ss', 'h:MM:ss tt'];
const temporalCall = /^\s*AF(Date|Time)_(Format|Keystroke)(Ex)?\(\s*(?:(["'])([^"'\r\n]+)\4|(\d{1,2}))\s*\)\s*;?\s*$/u;
const tokens = /yyyy|yy|mmmm|mmm|mm|m|dd|d|HH|H|hh|h|MM|M|ss|s|tt|t|[- ./,:]+/gu;

export const formDatePatterns = {
  date: ['yyyy-mm-dd', 'dd/mm/yyyy', 'mm/dd/yyyy', 'dd.mm.yyyy', 'd.m.yyyy', 'dd-mmm-yyyy',
    'mmm d, yyyy', 'mmmm d, yyyy', 'dd/mm/yy', 'mm/dd/yy', 'dd.mm.yy'],
  time: indexedTime,
  'date-time': ['yyyy-mm-dd HH:MM', 'yyyy-mm-dd HH:MM:ss', 'dd/mm/yyyy HH:MM', 'dd.mm.yyyy HH:MM',
    'mm/dd/yyyy h:MM tt', 'm/d/yy h:MM tt', 'm/d/yy HH:MM'],
};

const dateParts = { y: 'year', m: 'month', d: 'day' };
const partNames = { ...dateParts, H: 'hour', h: 'hour', M: 'minute', s: 'second', t: 'period' };
const numericPart = (count) => '\\d{' + count + '}';
const width = (token) => token === 'mmmm' ? 9 : token.length === 1 && partNames[token[0]] !== 'period' ? 2 : token.length;
const escaped = (text) => text.replace(/[.*+?^$(){}\[\]\\|]/gu, '\\$&');
const dateFieldRules = new WeakMap();

function tokenInput(token) {
  if (token === 'mmmm' || token === 'mmm') {
    return months.map((name) => token.length === 3 ? name.slice(0, 3) : name).join('|');
  }
  if (token[0] === 't') return token.length === 1 ? 'a|p' : 'am|pm';
  if (token.length === 1 || token === 'HH' || token === 'hh') return '\\d{1,2}';
  return numericPart(token.length);
}

export function formDatePattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length > 48) return null;
  const pieces = pattern.match(tokens);
  if (!pieces?.length || pieces.join('') !== pattern || !partNames[pieces[0][0]] ||
      !partNames[pieces.at(-1)[0]]) return null;
  const input = [];
  const parts = new Map();
  for (const token of pieces) {
    const key = partNames[token[0]];
    if (!key) { input.push(escaped(token)); continue; }
    if (parts.has(key)) return null;
    parts.set(key, token);
    input.push('(' + tokenInput(token) + ')');
  }
  const date = [...Object.values(dateParts)].some((key) => parts.has(key));
  const time = parts.has('hour');
  const clock12 = parts.get('hour')?.startsWith('h') ?? false;
  if ((!date && !time) || date && (!parts.has('month') || !parts.has('year') && !parts.has('day')) ||
      time !== parts.has('minute') || !time && parts.has('second') || clock12 !== parts.has('period')) return null;
  return { pattern, kind: date && time ? 'date-time' : date ? 'date' : 'time', pieces, parts, clock12,
    maximumLength: pieces.reduce((size, token) => size + width(token), 0),
    input: new RegExp('^' + input.join('') + '$', 'iu') };
}

function patternFromAction(source, event) {
  const match = temporalCall.exec(source);
  if (!match || match[2] !== event) return null;
  const [, type, , extended, , text, index] = match;
  if (extended && index !== undefined || !extended && index === undefined) return null;
  const pattern = extended ? text : (type === 'Date' ? indexedDate : indexedTime)[Number(index)];
  const rule = formDatePattern(pattern);
  return rule && (type === 'Date' ? rule.kind !== 'time' : rule.kind === 'time') ? rule : null;
}

function pairedDateRule(formatSources, inputSources) {
  const formats = formatSources.map((source) => patternFromAction(source, 'Format'));
  const inputs = inputSources.map((source) => patternFromAction(source, 'Keystroke'));
  const rules = [...formats, ...inputs];
  const first = rules[0];
  return first && rules.every((rule) => rule?.pattern === first.pattern) ? first : null;
}

export function nativeDateRules(fieldsByName) {
  const rules = new Map();
  for (const [name, entries] of fieldsByName ?? []) {
    if (!entries.some(({ type }) => type === 'text')) continue;
    const format = entries.flatMap(({ actions }) => actions?.get('Format') ?? []);
    const input = entries.flatMap(({ actions }) => actions?.get('Keystroke') ?? []);
    const rule = pairedDateRule(format, input);
    if (rule) rules.set(name, { ...rule, ids: new Set(entries.map(({ id }) => id)) });
  }
  return rules;
}

function referenceId({ objectNumber, generation = 0 }) {
  return objectNumber + 'R' + (generation || '');
}

export function dateRuleForField(field, rules) {
  const rule = rules?.get(field.name);
  if (field.kind !== 'text' || field.multiline || field.password || !rule) return undefined;
  return rule.ids.has(referenceId(field.ref)) ? rule : undefined;
}

export function formDateRule(field) {
  if (field?.kind !== 'text' || field.multiline || field.password || field.comb) return null;
  if (dateFieldRules.has(field)) return dateFieldRules.get(field);
  const { format, keystroke } = field.actions ?? {};
  const rule = format || keystroke ?
    pairedDateRule(format ? [formActionScript(format)] : [], keystroke ? [formActionScript(keystroke)] : []) :
    field.dateRule ?? null;
  dateFieldRules.set(field, rule);
  return rule;
}

export function parseFormDate(value, rule) {
  // Arabic date formatters can place a right-to-left mark before a slash.
  // Only accept it between numeric components, never inside a number.
  const input = normalizeDigits(value.trim()).replace(/(\d)\u200F(?=\/\d)/gu, '$1');
  const matched = rule.input.exec(input);
  if (!matched) return null;
  const fields = {};
  let at = 1;
  for (const [key, token] of rule.parts) {
    const part = matched[at++];
    if (key === 'period') { fields.period = part[0].toLowerCase(); continue; }
    fields[key] = token.startsWith('mmm') ? months.findIndex((name) => name.toLowerCase().startsWith(part.toLowerCase())) + 1 : Number(part);
    if (token === 'yy') fields.year += fields.year < 50 ? 2000 : 1900;
  }
  const { year, month, day, hour, minute, second = 0, period } = fields;
  if (year !== undefined && year < 1 || month !== undefined && (month < 1 || month > 12)) return null;
  const leap = year === undefined || year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day !== undefined && (day < 1 || day > monthDays[month - 1] + Number(month === 2 && leap))) return null;
  if (hour !== undefined) {
    if (minute > 59 || second > 59 || (rule.clock12 ? hour < 1 || hour > 12 : hour > 23)) return null;
    if (rule.clock12) fields.hour = hour % 12 + (period === 'p' ? 12 : 0);
  }
  delete fields.period;
  return fields;
}

export function formatFormDate(fields, rule) {
  if (!fields || [...rule.parts.keys()].some((key) => key !== 'period' && key !== 'second' && fields[key] === undefined)) return null;
  return rule.pieces.map((token) => {
    const key = partNames[token[0]];
    if (!key) return token;
    if (key === 'period') return (fields.hour < 12 ? 'AM' : 'PM').slice(0, token.length);
    let value = fields[key] ?? 0;
    if (token.startsWith('mmm')) return months[value - 1].slice(0, token === 'mmm' ? 3 : undefined);
    if (token === 'yy') value %= 100;
    if (key === 'hour' && rule.clock12) value = value % 12 || 12;
    return String(value).padStart(token.length, '0');
  }).join('');
}

export function formDateValue(value, rule) {
  if (!rule || !value) return value;
  if (!value.trim()) return '';
  return formatFormDate(parseFormDate(value, rule), rule);
}

export const validFormDate = (value, rule) => formDateValue(value, rule) !== null;

const isoDate = formDatePattern('yyyy-mm-dd');
const isoTime = formDatePattern('HH:MM:ss');
const isoMinutes = formDatePattern('HH:MM');
const isoDateTime = formDatePattern('yyyy-mm-dd HH:MM:ss');
const isoDateMinutes = formDatePattern('yyyy-mm-dd HH:MM');

// Capture the calendar day when the user inserts it, even across local midnight.
export function localCalendarDate(now = new Date(), locale) {
  // Keep the date printable with the standard PDF font, including in RTL interfaces.
  if (locale) return new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', calendar: 'gregory', numberingSystem: 'latn',
  }).format(now).replace(/\p{Bidi_Control}/gu, '');
  return formatFormDate({ year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }, isoDate);
}

export function formDatePicker(field) {
  const rule = formDateRule(field);
  if (!rule || field.readOnly || rule.kind !== 'time' && !['year', 'month', 'day'].every((part) => rule.parts.has(part))) return null;
  const shortYear = rule.parts.get('year') === 'yy';
  return { rule, hasDate: rule.kind !== 'time', hasTime: rule.kind !== 'date', seconds: rule.parts.has('second'),
    min: shortYear ? '1950-01-01' : '0001-01-01', max: shortYear ? '2049-12-31' : '9999-12-31' };
}

export function formDatePickerDraft({ rule, seconds }, value) {
  const fields = parseFormDate(value, rule);
  return { date: formatFormDate(fields, isoDate) ?? '', time: formatFormDate(fields, seconds ? isoTime : isoMinutes) ?? '' };
}

export function formDatePickerValue({ rule, hasDate, hasTime, seconds }, { date, time }) {
  const calendar = hasDate ? parseFormDate(date, isoDate) : {};
  const clock = hasTime ? parseFormDate(time, seconds ? isoTime : isoMinutes) ?? parseFormDate(time, isoMinutes) : {};
  return calendar && clock ? exactFormDate({ ...calendar, ...clock }, rule) : null;
}

function exactFormDate(fields, rule) {
  const text = formatFormDate(fields, rule);
  if (text === null) return null;
  const readback = parseFormDate(text, rule);
  return readback && Object.keys(fields).every((key) => fields[key] === (readback[key] ?? (key === 'second' ? 0 : undefined))) ? text : null;
}

export function convertFormDate(value, before, after) {
  if (!after || !value.trim()) return value;
  const iso = value.replace('T', ' ');
  const fields = before ? parseFormDate(value, before) :
    parseFormDate(value, after) ?? parseFormDate(iso, isoDate) ?? parseFormDate(iso, isoTime) ??
    parseFormDate(iso, isoMinutes) ?? parseFormDate(iso, isoDateTime) ?? parseFormDate(iso, isoDateMinutes);
  return exactFormDate(fields, after);
}

export function exampleFormDate(rule) {
  return formatFormDate({ year: 2028, month: 2, day: 29, hour: 14, minute: 5, second: 9 }, rule);
}

export const formDateLabel = (rule) => rule.kind === 'date' ? rule.pattern.toUpperCase() :
  rule.pattern.replace(/[ymd]/gu, (token) => token.toUpperCase());

export const formDateIssues = {
  date: ['日期无效', 'Invalid calendar date'],
  time: ['时间无效', 'Invalid time'],
  'date-time': ['日期或时间无效', 'Invalid date or time'],
};
