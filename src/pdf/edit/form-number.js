import { formActionScript, formActionText } from '../form-actions.js';
import { compareFormDecimals, formDecimal, formDecimalLimit } from './form-decimal.js';
import { formDateRule } from '../form-date.js';

const decimalSource = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const boolSource = '(true|false|[01])';
const numberFormat = /^\s*AFNumber_Format\(\s*(\d{1,3})\s*,\s*([0-4])\s*,\s*([0-3])\s*,\s*\d{1,3}\s*,\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)')\s*,\s*(true|false|[01])\s*\)\s*;?\s*$/u;
const percentFormat = /^\s*AFPercent_Format\(\s*(\d{1,3})\s*,\s*([0-4])(?:\s*,\s*(true|false|[01]))?\s*\)\s*;?\s*$/u;
const rangeAction = new RegExp(`^\\s*AFRange_Validate\\(\\s*${boolSource}\\s*,\\s*(${decimalSource})\\s*,\\s*${boolSource}\\s*,\\s*(${decimalSource})\\s*\\)\\s*;?\\s*$`, 'u');
export const formNumberSeparators = [[',', '.'], ['', '.'], ['.', ','], ['', ','], ["'", '.']];
const numericRules = new WeakMap();

const enabled = (argument) => argument === 'true' || argument === '1';

function readFormat(source) {
  const percent = percentFormat.exec(source);
  if (percent && Number(percent[1]) <= 100) return { places: Number(percent[1]), separators: formNumberSeparators[percent[2]],
    negative: 0, unit: '%', prepend: enabled(percent[3]), percent: true };
  const number = numberFormat.exec(source);
  if (!number || Number(number[1]) > 100) return null;
  const unit = formActionText(number[4] ?? number[5], 32);
  return unit === null ? null : { places: Number(number[1]), separators: formNumberSeparators[number[2]],
    negative: Number(number[3]), unit, prepend: enabled(number[6]), percent: false };
}

export function formNumberKeystroke(action) {
  const script = formActionScript(action);
  if (!/^\s*AF(?:Number|Percent)_Keystroke\(/u.test(script)) return null;
  return readFormat(script.replace('_Keystroke(', '_Format('));
}

export function formNumberValidation(action) {
  const range = rangeAction.exec(formActionScript(action));
  if (!range) return null;
  const min = enabled(range[1]) ? formDecimal(range[2]) : null;
  const max = enabled(range[3]) ? formDecimal(range[4]) : null;
  if (enabled(range[1]) && min === null || enabled(range[3]) && max === null ||
      min !== null && max !== null && compareFormDecimals(min, max) > 0) return null;
  return { min, max };
}

export function formNumberRule(field) {
  if (field.kind !== 'text' || field.multiline || field.password || !field.actions || formDateRule(field)) return null;
  if (numericRules.has(field)) return numericRules.get(field);
  const format = readFormat(formActionScript(field.actions.format));
  const { min = null, max = null } = formNumberValidation(field.actions.validate) ?? {};
  const rule = format || min !== null || max !== null ? { format, min, max } : null;
  numericRules.set(field, rule);
  return rule;
}

const normalizeInput = (source) => source.trim().normalize('NFKC').replaceAll('−', '-').replaceAll('’', "'");

export function readFormNumberBound(input) {
  const source = normalizeInput(input);
  if (!source) return '';
  const scaled = source.endsWith('%');
  const decimal = scaled ? source.slice(0, -1).trimEnd() : source;
  return formDecimal(decimal.replace(',', '.'), scaled ? -2 : 0);
}

function localizedMantissa(source, [group, mark]) {
  const parts = source.split(mark);
  const [whole, tail] = parts;
  if (parts.length > 2 || tail !== undefined && !/^\d*$/u.test(tail)) return null;
  const groups = group ? whole.split(group) : [whole];
  if (!/^\d*$/u.test(groups[0]) || groups.length > 1 &&
      (!/^\d{1,3}$/u.test(groups[0]) || groups.slice(1).some((part) => !/^\d{3}$/u.test(part)))) return null;
  return groups.join('') + (tail === undefined ? '' : '.' + tail);
}

export function readFormNumber(rule, value, localized = false) {
  if (!value) return '';
  if (value.length > formDecimalLimit || /[\r\n\u2028\u2029]/u.test(value)) return null;
  let source = normalizeInput(value);
  if (!source) return '';
  const { format } = rule;
  const parens = source.startsWith('(') && source.endsWith(')');
  if (parens) source = source.slice(1, -1).trim();
  let sign = /^[+-]/u.exec(source)?.[0] ?? '';
  if (sign) source = source.slice(1).trimStart();
  const unit = normalizeInput(format?.unit ?? '');
  const tagged = Boolean(unit && (format.prepend ? source.startsWith(unit) : source.endsWith(unit)));
  if (tagged) source = (format.prepend ? source.slice(unit.length) : source.slice(0, -unit.length)).trim();
  if (!sign && tagged && format.prepend) {
    sign = /^[+-]/u.exec(source)?.[0] ?? '';
    if (sign) source = source.slice(1).trimStart();
  }
  if (parens && sign || /^[+-]/u.test(source)) return null;
  const prefix = parens ? '-' : sign;
  const shift = format?.percent && tagged ? -2 : 0;
  if (!localized && !tagged) {
    const exact = formDecimal(prefix + source);
    if (exact !== null) return exact;
  }
  const style = format?.separators ?? formNumberSeparators[0];
  const mantissa = localizedMantissa(source, style);
  if (mantissa !== null) return formDecimal(prefix + mantissa, shift);
  return style[1] !== '.' && source.includes(style[1]) ? null : formDecimal(prefix + source, shift);
}

export function formNumberIssue(rule, value) {
  if (value === null) return 'number';
  if (!value) return null;
  return (rule.min !== null && compareFormDecimals(value, rule.min) < 0 ||
    rule.max !== null && compareFormDecimals(value, rule.max) > 0) ? 'range' : null;
}

function decorate(value, format) {
  return format.prepend ? format.unit + value : value + format.unit;
}

function groupedInteger(integer, separator) {
  if (!separator || integer.length < 4) return integer;
  const head = integer.length % 3 || 3;
  return [integer.slice(0, head), ...integer.slice(head).match(/\d{3}/gu)].join(separator);
}

export function formNumberAppearance(rule, value) {
  const format = rule?.format;
  if (!format || !value) return null;
  const exact = readFormNumber(rule, value);
  if (!exact) return null;
  const scaled = formDecimal(exact, format.percent ? 2 : 0);
  if (scaled === null) return null;
  const negative = scaled.startsWith('-');
  const [whole, tail = ''] = (negative ? scaled.slice(1) : scaled).split('.');
  const { places, negative: negativeStyle } = format;
  const digits = whole + tail.slice(0, places).padEnd(places, '0');
  const rounded = tail[places] >= '5' ? (BigInt(digits) + 1n).toString().padStart(places + 1, '0') : digits;
  const [group, mark] = format.separators;
  const integer = places ? rounded.slice(0, -places) : rounded;
  const magnitude = groupedInteger(integer, group) + (places ? mark + rounded.slice(-places) : '');
  const label = decorate(magnitude, format);
  const parens = negative && negativeStyle >= 2;
  const fontColor = negativeStyle % 2 ? negative ? '#ff0000' : '#000000' : undefined;
  let fallbackText = label;
  if (parens) fallbackText = '(' + label + ')';
  else if (negative) fallbackText = format.percent ? decorate('-' + magnitude, format) : '-' + label;
  return { text: negative && negativeStyle === 1 ? label : fallbackText, fallbackText, fontColor };
}

export function editFormNumber(rule, value) {
  const exact = readFormNumber(rule, value);
  if (exact === null) return value;
  const format = rule.format;
  if (!exact || !format) return exact;
  if (!format.percent) return exact.replace('.', format.separators[1]);
  const scaled = formDecimal(exact, 2);
  return scaled === null ? value : decorate(scaled.replace('.', format.separators[1]), format);
}

export function formNumberRange(rule, t) {
  const min = rule.min === null ? null : editFormNumber(rule, rule.min);
  const max = rule.max === null ? null : editFormNumber(rule, rule.max);
  if (min !== null && max !== null) return t('范围 {min} 至 {max}', 'Range {min} to {max}', { min, max });
  if (min !== null) return t('最小值 {min}', 'Minimum {min}', { min });
  if (max !== null) return t('最大值 {max}', 'Maximum {max}', { max });
  return '';
}
