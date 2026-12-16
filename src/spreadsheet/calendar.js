import SSF from 'ssf';

export const calendarDay = 86_400_000;
export const excelSerialStart = Date.UTC(1900, 0, 1);
const excelEpoch = Date.UTC(1899, 11, 31);
const excelLeapBugStart = Date.UTC(1900, 2, 1);

function utcMidnight(year, month, day) {
  const date = new Date(0);
  const instant = date.setUTCFullYear(year, month - 1, day);
  return year >= 1 && year <= 9999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? instant : null;
}

export function readCalendarText(value) {
  const text = String(value ?? '').trim().replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日/u, '$1-$2-$3');
  const match = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/iu.exec(text);
  if (!match) return null;
  const [, year, , month, day, hour = '0', minute = '0', second = '0', fraction = '', zone = 'Z'] = match;
  const midnight = utcMidnight(Number(year), Number(month), Number(day));
  if (midnight === null || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const offsetHour = zone.length > 1 ? Number(zone.slice(1, 3)) : 0;
  const offsetMinute = zone.length > 1 ? Number(zone.slice(-2)) : 0;
  if (offsetHour > 23 || offsetMinute > 59) return null;
  const offset = (offsetHour * 60 + offsetMinute) * (zone[0] === '-' ? -1 : 1);
  const elapsed = ((Number(hour) * 60 + Number(minute) - offset) * 60 + Number(second)) * 1000 + Number(fraction.padEnd(3, '0'));
  const valueMs = midnight + elapsed;
  return valueMs >= firstCalendarDay && valueMs < afterLastCalendarDay ? valueMs : null;
}

export const firstCalendarDay = utcMidnight(1, 1, 1);
export const afterLastCalendarDay = utcMidnight(9999, 12, 31) + calendarDay;

export function worksheetDateSerial(stamp) {
  if (!Number.isFinite(stamp) || stamp < excelSerialStart || stamp >= afterLastCalendarDay) return null;
  // Excel reserves serial 60 for the fictitious date February 29, 1900.
  return String((stamp - excelEpoch) / calendarDay + Number(stamp >= excelLeapBugStart));
}

const builtInFormats = SSF.get_table();
// These regional IDs consistently describe calendar dates in Office's number format tables.
const regionalCalendarFormats = new Set([27, 28, 29, 30, 31, 36, 50, 51, 54, 57, 58, 71, 72, 73, 74, 77, 81]);

function dateFormatTraits(format) {
  if (regionalCalendarFormats.has(format)) return { date: true, clock: false, duration: false };
  const code = typeof format === 'number' ? builtInFormats[format] : format;
  if (typeof code !== 'string') return null;
  try { if (!SSF.is_date(code)) return null; }
  catch { return null; }
  const tokens = code.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/gu, '');
  const clock = /[hs:]|am\/pm|a\/p/iu.test(tokens);
  const duration = /\[[hms]+\]/iu.test(code);
  return { clock, duration, date: /[yd]/iu.test(tokens) || !clock && !duration && /m/iu.test(tokens) };
}

export function worksheetCalendarStyle(format) {
  const traits = dateFormatTraits(format);
  if (!traits || traits.duration) return undefined;
  return traits.date && traits.clock ? 'date-time' : traits.date ? 'date' : traits.clock ? 'time' : undefined;
}

function serialCalendar(raw, date1904) {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || raw === '') return null;
  const whole = Math.floor(serial);
  const parts = SSF.parse_date_code(whole, { date1904 });
  if (!parts) return null;
  return { midnight: utcMidnight(parts.y, parts.m, parts.d), elapsed: (serial - whole) * calendarDay,
    tolerance: Math.max(.0001, Number.EPSILON * serial * calendarDay) };
}

export function worksheetDate(cell, format, date1904 = false) {
  if (cell?.type === 's') return readCalendarText(cell.raw);
  if (cell?.type !== 'n' || !dateFormatTraits(format)?.date) return null;
  const calendar = serialCalendar(cell.raw, date1904);
  if (calendar?.midnight == null) return null;
  const stamp = calendar.midnight + Math.round(calendar.elapsed);
  return stamp < afterLastCalendarDay ? stamp : null;
}

export function worksheetCalendar(cell, date1904 = false, milliseconds = false) {
  const kind = cell?.calendarStyle;
  if (!kind) return undefined;
  const calendar = serialCalendar(cell.raw, date1904);
  if (!calendar || kind !== 'time' && calendar.midnight === null) return null;
  const { midnight, elapsed, tolerance } = calendar;
  if (kind === 'date') return new Date(midnight).toISOString().slice(0, 10);
  const step = milliseconds ? 1 : 1000;
  const rounded = Math.round(elapsed / step) * step;
  if (Math.abs(elapsed - rounded) > tolerance) return null;
  const end = rounded % 1000 ? 23 : 19;
  if (kind === 'time') return new Date(rounded % calendarDay).toISOString().slice(11, end);
  const timestamp = midnight + rounded;
  return timestamp < afterLastCalendarDay ? new Date(timestamp).toISOString().slice(0, end).replace('T', ' ') : null;
}

export function formatCalendarStamp(stamp) {
  const iso = new Date(stamp).toISOString();
  const length = stamp % calendarDay === 0 ? 10 : stamp % 60_000 === 0 ? 16 : stamp % 1000 === 0 ? 19 : 23;
  return iso.slice(0, length).replace('T', ' ');
}
