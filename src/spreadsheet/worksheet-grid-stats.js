import { maxExportRangeCells, numeric } from './cells.js';

function statsNumber(cell, textSource, staleFormula) {
  if (cell.formula !== undefined && (staleFormula?.(cell) || cell.raw === '')) return NaN;
  if (cell.type === 'n') return numeric.test(cell.raw) ? Number(cell.raw) : NaN;
  if (!textSource || cell.type !== 's') return NaN;
  const text = cell.raw.trim();
  if (!numeric.test(text) || /^[+-]?0\d/u.test(text) || /^[+-]?\d{16,}$/u.test(text)) return NaN;
  return Number(text);
}

export function worksheetStats({ range, get, textSource = false, staleFormula }) {
  const { top, bottom, left, right } = range;
  if ((bottom - top + 1) * (right - left + 1) > maxExportRangeCells) return null;
  let count = 0;
  let numeric = 0;
  let sum = 0;
  let correction = 0;
  let average = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) {
      const cell = get(row, col);
      if (!cell || cell.raw === '') continue;
      count++;
      const value = statsNumber(cell, textSource, staleFormula);
      if (!Number.isFinite(value)) continue;
      numeric++;
      const increment = value - correction;
      const next = sum + increment;
      correction = next - sum - increment;
      sum = next;
      average += value / numeric - average / numeric;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return { count, numeric, sum: numeric && Number.isFinite(sum) ? sum : null, average: numeric ? average : null,
    min: numeric ? min : null, max: numeric ? max : null };
}
