import { pageSelection } from './delivery.js';

const digits = {
  arab: '٠١٢٣٤٥٦٧٨٩', arabext: '۰۱۲۳۴۵۶۷۸۹', deva: '०१२३४५६७८९', beng: '০১২৩৪৫৬৭৮৯',
  thai: '๐๑๒๓๔๕๖๗๘๙', mymr: '၀၁၂၃၄၅၆၇၈၉', hanidec: '〇一二三四五六七八九',
};
export const decimalLabelFormats = ['decimal', ...Object.keys(digits)];
export const runningLabelFormats = [...decimalLabelFormats, 'roman-lower', 'roman-upper', 'letter-lower', 'letter-upper'];
export function defaultRunningNumberFormat(locale) {
  const language = locale.toLowerCase().split('-')[0];
  return ({ ar: 'arab', fa: 'arabext', ur: 'arabext', hi: 'deva', bn: 'beng',
    th: 'thai', my: 'mymr', zh: 'hanidec' })[language] ?? 'decimal';
}

export const runningLabelFonts = ['sans', 'serif', 'mono'];
export const maxRunningNumber = 999_999_999_999_999;
export const runningLabelFileLimit = 128 * 1024 * 1024;
const maxPageNumber = 999_999_999;
export const defaultRunningLabels = Object.freeze({
  slots: Object.freeze(['', '', '', '', 'Page {page} of {total}', '']),
  format: 'decimal', first: 1, padding: 0, total: '', date: '',
  count: 'selected', font: 'sans', size: 11, color: '#27332a', horizontal: 12, vertical: 9, opacity: 100, fit: true,
});

function bounded(value, minimum, maximum, integers = false) {
  const valid = typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
  return valid && (!integers || Number.isInteger(value));
}

function dateLabel(date) {
  if (date === '') return true;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const value = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
}

export function runningLabelSettings(input) {
  const { slots, format, first, padding, total, date, count, font, size, color, horizontal, vertical, opacity, fit, affixes } = input ?? {};
  const sequence = affixes !== undefined;
  if (!Array.isArray(slots) || slots.length !== 6 ||
      !slots.every((text) => typeof text === 'string' && text.length <= 160 && !/[\u0000-\u001f\u007f]/u.test(text)) ||
      !slots.some((text) => text.trim()) || !runningLabelFormats.includes(format) || !['selected', 'physical'].includes(count) ||
      !bounded(first, 1, sequence ? maxRunningNumber : maxPageNumber, true) || !bounded(padding, sequence ? 3 : 0, sequence ? 15 : 12, true) ||
      (total !== '' && !bounded(total, 1, maxPageNumber, true)) ||
      !dateLabel(date) || slots.some((text) => text.includes('{date}')) && !date || !runningLabelFonts.includes(font) ||
      !bounded(size, 6, 72) || typeof color !== 'string' || !/^#[a-f\d]{6}$/iu.test(color) ||
      !bounded(horizontal, 0, 100) || !bounded(vertical, 0, 100) || !bounded(opacity, 5, 100) || typeof fit !== 'boolean') return null;
  if (sequence && (!Array.isArray(affixes) || affixes.length !== 2 ||
      !affixes.every((text) => typeof text === 'string' && text.length <= 64 && !/[\u0000-\u001f\u007f]/u.test(text)) ||
      !slots.includes('{page}') || slots.filter(Boolean).length !== 1 || format !== 'decimal' || count !== 'selected')) return null;
  return { slots: slots.map((text) => text.trim().normalize('NFC')), format, first, padding, total, date,
    count, font, size, color: color.toLowerCase(), horizontal, vertical, opacity, fit,
    ...(sequence && { affixes: affixes.map((text) => text.normalize('NFC')) }) };
}

const romanDigits = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'],
  [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];

export function runningNumber(number, format, padding = 0) {
  if (!bounded(number, 1, maxRunningNumber, true)) throw new Error('The sequence exceeds the supported numbering range.');
  if (decimalLabelFormats.includes(format)) {
    const value = String(number).padStart(padding, '0');
    return format === 'decimal' ? value : value.replace(/\d/gu, digit => digits[format][digit]);
  }
  let text = '';
  if (format.startsWith('roman')) {
    if (number > 3999) throw new Error('Roman numbers must be between 1 and 3,999.');
    for (const [weight, digit] of romanDigits) {
      const count = Math.floor(number / weight);
      text += digit.repeat(count);
      number -= count * weight;
    }
  } else {
    while (number > 0) {
      number--;
      text = String.fromCharCode(65 + number % 26) + text;
      number = Math.floor(number / 26);
    }
  }
  return format.endsWith('lower') ? text.toLowerCase() : text;
}

export function runningLabelPages(range, total, parity = 'all', limit = total) {
  const selected = pageSelection(range, total, limit);
  if (!selected) return null;
  return selected.filter((page) => parity === 'all' || page % 2 === (parity === 'odd' ? 1 : 0)).sort((a, b) => a - b);
}

export function runningLabelRange(pages) {
  const parts = [];
  for (let start = 0; start < pages.length;) {
    let end = start;
    while (pages[end + 1] === pages[end] + 1) end++;
    parts.push(start === end ? String(pages[start]) : pages[start] + '-' + pages[end]);
    start = end + 1;
  }
  return parts.join(', ');
}

export function runningLabelText(settings, selection, documentPages) {
  const first = selection[0];
  return selection.map((page, index) => {
    const advance = settings.count === 'selected' ? index : page - first;
    const values = { page: settings.first + advance, total: settings.total || documentPages, date: settings.date };
    const substitute = (_, key) => {
      if (key === 'date') return values.date;
      if (!settings.affixes && values[key] > maxPageNumber) throw new Error('The sequence exceeds the supported numbering range.');
      const value = runningNumber(values[key], settings.format, settings.padding);
      return settings.affixes ? settings.affixes[0] + value + settings.affixes[1] : value;
    };
    const slots = settings.slots.map((text) => text.replace(/\{(page|total|date)\}/gu, substitute));
    return { page, slots };
  });
}

const millimeters = 72 / 25.4;

export function placeRunningLabels({ width, height, unit, slots, widths }, settings, size, metrics) {
  const nativeSize = size / unit;
  const left = settings.horizontal * millimeters / unit;
  const edge = settings.vertical * millimeters / unit;
  const ascent = metrics.ascent * nativeSize;
  const descent = metrics.descent * nativeSize;
  const rows = [slots.slice(0, 3).some(Boolean), slots.slice(3).some(Boolean)];
  if (edge * 2 + rows.filter(Boolean).length * (ascent + descent) > height) return null;
  const result = [];
  for (const [row, exists] of rows.entries()) {
    if (!exists) continue;
    const y = row === 0 ? height - edge - ascent : edge + descent;
    let previous = -Infinity;
    for (let column = 0; column < 3; column++) {
      const index = row * 3 + column;
      if (!slots[index]) continue;
      const textWidth = widths[index] * nativeSize;
      const x = [left, (width - textWidth) / 2, width - left - textWidth][column];
      if (x < left - 1e-6 || x + textWidth > width - left + 1e-6 || x < previous + 3 / unit) return null;
      previous = x + textWidth;
      result.push({ row, text: slots[index], x, y, size: nativeSize, bounds: [x, y - descent, previous, y + ascent] });
    }
  }
  return result;
}
