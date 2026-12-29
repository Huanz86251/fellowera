const decimalDigits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹०१२३४५६७८९০১২৩৪৫৬৭৮৯௦௧௨௩௪௫௬௭௮௯๐๑๒๓๔๕๖๗๘๙';

export function normalizeDigits(value) {
  return value.normalize('NFKC').replace(/[٠-٩۰-۹०-९০-৯௦-௯๐-๙]/gu, (digit) => String(decimalDigits.indexOf(digit) % 10));
}

export function normalizeDecimal(value, locale) {
  const parts = new Intl.NumberFormat(locale).formatToParts(-1.1);
  const decimal = parts.find(({ type }) => type === 'decimal').value;
  // A copied negative may start with a direction mark. Only accept the exact
  // sign emitted by this locale, never remove controls inside a number.
  const input = value.trim();
  const marked = /^\p{Bidi_Control}[-−]\p{Decimal_Number}/u.test(input) && input.startsWith(parts[0].value + parts[1].value);
  return normalizeDecimalText(marked ? input.slice(1) : input, decimal);
}

export function normalizeDecimalText(value, decimal) {
  // Arabic keyboards can enter this separator even when the display uses a period.
  return normalizeDigits(value).trim().replaceAll(decimal, '.').replaceAll('\u066B', '.').replaceAll('−', '-');
}
