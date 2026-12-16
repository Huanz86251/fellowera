import { webLocale } from '../app/web-locales.js';
import copy from './source-status-copy.json' with { type: 'json' };

export function sourceStatusText(locale, key, values = {}) {
  const template = copy[webLocale(locale).id]?.[key] ?? copy.en[key];
  return template.replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
}

export function sourceCompileDuration(locale, milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return null;
  const time = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(milliseconds / 1000);
  return sourceStatusText(locale, 'compileDuration', { time });
}
