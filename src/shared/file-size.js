// Use decimal file sizes throughout the UI. Keep sub-KB files distinguishable
// down to one byte. Hard limits must not round up to an unusable allowance.
export function sizeLabel(bytes, locale = 'en-US', { exact = false } = {}) {
  const scale = bytes >= 1e12 ? 4 : bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : 1;
  const value = new Intl.NumberFormat(locale, { maximumFractionDigits: exact ? 3 * scale : 3 })
    .format(bytes / 1000 ** scale);
  return value + ' ' + ['', 'KB', 'MB', 'GB', 'TB'][scale];
}
