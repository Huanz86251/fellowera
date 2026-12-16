const decimalParts = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/u;
export const formDecimalLimit = 10_000;

export function formDecimal(source, shift = 0) {
  if (source.length > formDecimalLimit) return null;
  const parts = decimalParts.exec(source);
  if (!parts) return null;
  const [, sign, whole, fraction = '', exponent = '0'] = parts;
  const digits = whole + fraction;
  if (!digits) return null;
  const point = whole.length + Number(exponent) + shift;
  if (!Number.isSafeInteger(point) || Math.max(point, digits.length - point, digits.length) > formDecimalLimit) return null;
  const integer = (point > 0 ? digits.slice(0, point).padEnd(point, '0') : '0').replace(/^0+(?=\d)/u, '');
  const tail = ('0'.repeat(Math.max(0, -point)) + digits.slice(Math.max(0, point))).replace(/0+$/u, '');
  return (sign === '-' && (integer !== '0' || tail) ? '-' : '') + integer + (tail ? '.' + tail : '');
}

export function compareFormDecimals(left, right) {
  if (left === right) return 0;
  const negative = left.startsWith('-');
  if (negative !== right.startsWith('-')) return negative ? -1 : 1;
  const [a, ap = ''] = (negative ? left.slice(1) : left).split('.');
  const [b, bp = ''] = (negative ? right.slice(1) : right).split('.');
  const order = a.length - b.length || ((a === b ? ap < bp : a < b) ? -1 : 1);
  return negative ? -order : order;
}

const power10 = (exponent) => 10n ** BigInt(exponent);

function scaledParts(value) {
  const [integer, fraction = ''] = value.split('.');
  return { digits: BigInt(integer + fraction), scale: fraction.length };
}

function calculatedValue(digits, scale, divisor = 1n) {
  // Built-in PDF calculations round to six places before another field uses their result.
  const precision = 6;
  if (scale <= precision && divisor === 1n) return formDecimal(String(digits), -scale);
  const denominator = divisor * power10(Math.max(0, scale - precision));
  const numerator = digits * power10(Math.max(0, precision - scale));
  let rounded = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) rounded++;
  if (remainder * -2n > denominator) rounded--;
  return formDecimal(String(rounded), -precision);
}

export function calculateFormDecimal(operation, values) {
  if (!values.length) return '0';
  if (operation === 'MIN' || operation === 'MAX') {
    const direction = operation === 'MIN' ? -1 : 1;
    const extremes = values.reduce((selected, value) => compareFormDecimals(value, selected) * direction > 0 ? value : selected);
    const { digits, scale } = scaledParts(extremes);
    return calculatedValue(digits, scale);
  }
  if (operation === 'PRD') {
    if (values.includes('0')) return '0';
    // Limit intermediate coefficients and exponents before building larger BigInts.
    let product = '1';
    for (const value of values) {
      const a = scaledParts(product), b = scaledParts(value);
      product = formDecimal(String(a.digits * b.digits), -a.scale - b.scale);
      if (product === null) return null;
    }
    const { digits, scale } = scaledParts(product);
    return calculatedValue(digits, scale);
  }
  const parts = values.map(scaledParts);
  const scale = parts.reduce((largest, value) => Math.max(largest, value.scale), 0);
  const total = parts.reduce((sum, value) => sum + value.digits * power10(scale - value.scale), 0n);
  return calculatedValue(total, scale, operation === 'AVG' ? BigInt(values.length) : 1n);
}
