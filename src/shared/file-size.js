// Use decimal file sizes throughout the UI. Keep sub-KB files distinguishable
// down to one byte. Hard limits must not round up to an unusable allowance.
export function sizeLabel(bytes, locale = 'en-US', { exact = false } = {}) {
  let scale = bytes >= 1e12 ? 4 : bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : bytes >= 1000 ? 1 : 0;
  if (!exact && scale < 4 && bytes >= 999.95 * 1000 ** scale) scale++;
  // The exact flag denotes a hard byte limit. Count whole tenths before
  // formatting so a 128 MiB limit reads 134.2 MB and never rounds up.
  const unit = 1000 ** scale;
  const amount = exact && scale ? Math.floor(bytes / (unit / 10)) / 10 : bytes / unit;
  const value = new Intl.NumberFormat(locale, { maximumFractionDigits: scale ? 1 : 0 }).format(amount);
  return value + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][scale];
}
