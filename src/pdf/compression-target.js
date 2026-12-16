import { normalizeDecimal } from '../shared/locale-number.js';

export const batchCompressionLimits = {
  maxFiles: 20,
  maxFileBytes: 128 * 1024 * 1024,
  maxBatchBytes: 256 * 1024 * 1024,
};

export const compressionSizeUnits = { B: 1, KB: 1_000, MB: 1_000_000 };
const decimalSize = /^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/u;
const wholeBytes = /^\d+$/u;

export function compressionTarget(input, unit = 'B', locale = 'en-US') {
  const text = normalizeDecimal(input, locale);
  if (!text) return undefined;
  const syntax = unit === 'B' ? wholeBytes : decimalSize;
  if (!Object.hasOwn(compressionSizeUnits, unit) || !syntax.test(text)) return NaN;
  const [whole, fraction = ''] = text.split('.');
  const factor = compressionSizeUnits[unit];
  const bytes = Number(whole) * factor + Number(fraction) * (factor / 10 ** fraction.length);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : NaN;
}

// A fragment contains only the decimal limit and its unit. The user's search stays
// in the directory, and opening another file after this dialog starts with no limit.
export function compressionLimitFromLocation(location, locale) {
  if (!location || !/\/compress-pdf(?:-[a-z]{2,3}(?:-[a-z]{2,4})?)?\.html$/u.test(location.pathname)) return;
  const match = /^#max=(\d+(?:\.\d+)?)(KB|MB|B)$/u.exec(location.hash);
  if (!match || match[1].length > 16) return;
  const [, value, unit] = match;
  const bytes = compressionTarget(value, unit);
  if (!bytes) return;
  const input = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 3 }).format(Number(value));
  if (compressionTarget(input, unit, locale) === bytes) return { input, unit, bytes };
}
