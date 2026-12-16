const decimalDigits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹०१२३४५६७८९০১২৩৪৫৬৭৮৯௦௧௨௩௪௫௬௭௮௯๐๑๒๓๔๕๖๗๘๙';

export function normalizeDigits(value) {
  return value.normalize('NFKC').replace(/[٠-٩۰-۹०-९০-৯௦-௯๐-๙]/gu, (digit) => String(decimalDigits.indexOf(digit) % 10));
}

export function normalizeDecimal(value, locale) {
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(({ type }) => type === 'decimal')?.value ?? '.';
  return normalizeDecimalText(value, decimal);
}

export function normalizeDecimalText(value, decimal) {
  // Arabic keyboards can enter this separator even when the display uses a period.
  return normalizeDigits(value).trim().replaceAll(decimal, '.').replaceAll('\u066B', '.').replaceAll('−', '-');
}
