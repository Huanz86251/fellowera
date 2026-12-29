import { afterLastCalendarDay, calendarDay, firstCalendarDay } from '../spreadsheet/calendar.js';

const minute = 60_000;
const hour = 60 * minute;
const smallSteps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000,
  minute, 2 * minute, 5 * minute, 10 * minute, 15 * minute, 30 * minute,
  hour, 2 * hour, 3 * hour, 6 * hour, 12 * hour, calendarDay, 2 * calendarDay,
  // Jumping straight to a week can leave a ten-day chart with just one tick.
  3 * calendarDay, 7 * calendarDay, 14 * calendarDay];

function monthNumber(value) {
  const date = new Date(value);
  return 12 * date.getUTCFullYear() + date.getUTCMonth();
}

function monthStart(value) {
  const date = new Date(0);
  return date.setUTCFullYear(Math.floor(value / 12), value % 12, 1);
}

function calendarTicks(low, high) {
  const interval = (high - low) / 5;
  const step = smallSteps.find((size) => size >= interval);
  const ticks = [];
  if (step) {
    const firstDate = new Date(low).toISOString();
    const lastDate = new Date(high).toISOString();
    const sameDay = firstDate.slice(0, 10) === lastDate.slice(0, 10);
    const sameYear = firstDate.slice(0, 4) === lastDate.slice(0, 4);
    const context = step >= calendarDay ? '' : sameDay ? firstDate.slice(0, 10) : sameYear ? firstDate.slice(0, 4) : '';
    for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) {
      const iso = new Date(tick).toISOString();
      const end = step >= minute ? 16 : step >= 1000 ? 19 : 23;
      const label = step >= calendarDay ? iso.slice(0, 10) : iso.slice(sameDay ? 11 : sameYear ? 5 : 0, end).replace('T', ' ');
      ticks.push({ stamp: tick, label });
    }
    return { ticks, context };
  }
  const start = monthNumber(low), end = monthNumber(high);
  const months = Math.max(1, Math.ceil((end - start) / 5));
  const stride = [1, 2, 3, 6, 12, 24, 36, 60, 120].find((size) => size >= months) ?? Math.ceil(months / 120) * 120;
  for (let count = Math.ceil(start / stride) * stride; count <= end; count += stride) {
    const stamp = monthStart(count);
    if (stamp < low || stamp > high) continue;
    ticks.push({ stamp, label: new Date(stamp).toISOString().slice(0, stride >= 12 ? 4 : 7) });
  }
  return { ticks, context: '' };
}

export function worksheetCalendarScale(values) {
  const min = Math.min(...values), max = Math.max(...values);
  const padding = Math.max((max - min) * .06, min === max ? hour / 2 : 1);
  const low = Math.max(firstCalendarDay, min - padding), high = Math.min(afterLastCalendarDay - 1, max + padding);
  const at = (value) => (value - low) / (high - low);
  const { ticks, context } = calendarTicks(low, high);
  return { at, context, ticks: ticks.map(({ stamp, label }) => ({ fraction: at(stamp), label })) };
}
