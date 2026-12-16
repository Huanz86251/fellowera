const minimumSampleMs = 350;
const minimumStallMs = 4000;

export function waitFraction(value, max) {
  if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value / max));
}

export function sampleWait(previous, value, max, now) {
  const fraction = waitFraction(value, max);
  const sameScale = previous?.max === max && fraction !== null && previous.fraction !== null;
  if (!sameScale || fraction < previous.fraction) {
    return { max, fraction, first: fraction, started: now, moved: now, rate: 0, interval: 0 };
  }
  if (fraction === previous.fraction) return previous;
  const span = now - previous.started;
  const interval = now - previous.moved;
  const average = span >= minimumSampleMs ? (fraction - previous.first) / span : 0;
  const rate = previous.rate && interval >= minimumSampleMs
    ? .65 * previous.rate + .35 * (fraction - previous.fraction) / interval
    : average;
  return { ...previous, fraction, moved: now, rate, interval: Math.max(interval, previous.interval * .7) };
}

export function remainingWait(sample, now, estimatedMs) {
  if (sample.fraction === 1) return 0;
  if (!sample.rate) {
    const remaining = estimatedMs - Math.max(0, now - sample.started);
    return Number.isFinite(remaining) && remaining > 0 ? Math.max(1000, remaining) : null;
  }
  const idle = Math.max(0, now - sample.moved);
  if (idle > Math.max(minimumStallMs, sample.interval * 2.5)) return null;
  return Math.max(1000, (1 - sample.fraction) / sample.rate - idle);
}

export function formatWaitDuration(milliseconds, locale, approximate = false) {
  const seconds = Math.max(0, milliseconds / 1000);
  const step = seconds < 10 ? 1 : seconds < 60 ? 5 : seconds < 300 ? 15 : 60;
  const rounded = approximate ? Math.ceil(seconds / step) * step : Math.floor(seconds);
  const duration = { hours: Math.floor(rounded / 3600), minutes: Math.floor(rounded % 3600 / 60), seconds: rounded % 60 };
  if (typeof Intl.DurationFormat === 'function') return new Intl.DurationFormat(locale, { style: 'short' }).format(duration);
  const units = Object.entries(duration).filter(([, amount]) => amount);
  const parts = (units.length ? units : [['seconds', 0]]).map(([unit, amount]) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: unit.slice(0, -1), unitDisplay: 'short' }).format(amount));
  return new Intl.ListFormat(locale, { style: 'short', type: 'unit' }).format(parts);
}
