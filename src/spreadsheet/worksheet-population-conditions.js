import { unavailableWorksheetValue } from './worksheet-condition-formula.js';

const enabled = (flag) => flag === '1' || flag === 'true';
const disabled = (flag) => flag === '0' || flag === 'false';
const integer = (value) => /^[+-]?\d+$/u.test(value?.trim() ?? '') ? Number(value) : NaN;

export function captureWorksheetPopulation(sample, value) {
  if (value === unavailableWorksheetValue) {
    sample.missing = true;
    return;
  }
  if (!Number.isFinite(value)) return;
  sample.count++;
  sample.min = Math.min(sample.min, value);
  sample.max = Math.max(sample.max, value);
  sample.values?.push(value);
  if (sample.moments) {
    // Keep the running mean and sum of squared differences in the same units.
    // Leave room to square a difference and sum it over a full worksheet.
    const magnitude = Math.abs(value);
    if (magnitude && (!sample.scale || magnitude > sample.scale * 1e140)) {
      const scale = magnitude < 1e-140 || magnitude > 1e140 ? magnitude : 1;
      if (sample.scale) {
        const ratio = sample.scale / scale;
        sample.mean *= ratio;
        sample.deviations *= ratio * ratio;
      }
      sample.scale = scale;
    }
    const scaled = value / (sample.scale ?? 1);
    const difference = scaled - sample.mean;
    sample.mean += difference / sample.count;
    sample.deviations += difference * (scaled - sample.mean);
  }
}

function comparePopulation(population, threshold, matches) {
  let limit;
  return {
    population,
    prepare(sample) {
      limit = sample.missing ? unavailableWorksheetValue : sample.count ? threshold(sample) : undefined;
      return !sample.missing;
    },
    test(value) {
      if (value === unavailableWorksheetValue) return value;
      if (!Number.isFinite(value)) return false;
      if (limit === unavailableWorksheetValue) return limit;
      return Number.isFinite(limit) && matches(value, limit);
    },
  };
}

function rankCondition(rule) {
  const percent = enabled(rule.percent);
  const bottom = enabled(rule.bottom);
  const rank = integer(rule.rank);
  if (!Number.isInteger(rank) || rank < (percent ? 0 : 1) || rank > (percent ? 100 : 1000)) return null;
  return comparePopulation('ordered', ({ count, values }) => {
    // Excel ranks at least one numeric item, and includes all ties at the cut.
    const position = percent ? Math.max(1, Math.floor(count * rank / 100)) : Math.min(count, rank);
    return values[bottom ? position - 1 : count - position];
  }, (value, limit) => bottom ? value <= limit : value >= limit);
}

const averagePrecision = (number) => Number(number.toPrecision(15));

function averageCondition(rule) {
  const above = !disabled(rule.aboveAverage);
  const inclusive = enabled(rule.equalAverage);
  const direction = above ? 1 : -1;
  const deviations = inclusive || rule.stdDev === undefined ? 0 : integer(rule.stdDev);
  if (!Number.isInteger(deviations) || deviations < 0 || deviations > 2_147_483_647) return null;
  return comparePopulation('moments', ({ count, mean, deviations: total, scale = 1 }) => {
    const distance = deviations ? deviations * Math.sqrt(Math.max(0, total) / count) : 0;
    return averagePrecision((mean + direction * distance) * scale);
  }, (value, limit) => {
    // Native Excel compares at decimal precision here and includes exact deviation boundaries.
    const order = direction * (averagePrecision(value) - limit);
    return order > 0 || (inclusive || deviations > 0) && order === 0;
  });
}

export function readWorksheetPopulationCondition(rule) {
  if (rule.type === 'top10') return rankCondition(rule);
  return rule.type === 'aboveAverage' ? averageCondition(rule) : null;
}
