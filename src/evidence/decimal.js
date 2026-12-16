import { numeric } from '../spreadsheet/cells.js';

const maxExponent = 308;
const maxDigits = 640;

function gcd(left, right) {
  while (right !== 0n) [left, right] = [right, left % right];
  return left;
}

export function fraction(numerator, denominator = 1n) {
  if (denominator === 0n) throw new RangeError('zero-denominator');
  const divisor = gcd(numerator < 0n ? -numerator : numerator, denominator < 0n ? -denominator : denominator);
  const sign = denominator < 0n ? -1n : 1n;
  const n = numerator * sign / divisor;
  const d = denominator * sign / divisor;
  if (String(n).length > maxDigits || String(d).length > maxDigits) throw new RangeError('number-limit');
  return { n, d };
}

export function parseDecimal(text) {
  if (typeof text !== 'string' || text.length > 120 || !numeric.test(text)) throw new RangeError('invalid-number');
  const [mantissa, exponent = '0'] = text.toLowerCase().split('e');
  if (Math.abs(Number(exponent)) > maxExponent) throw new RangeError('number-limit');
  const [whole, places = ''] = mantissa.split('.');
  const value = BigInt(whole + places);
  const shift = Number(exponent) - places.length;
  return shift < 0 ? fraction(value, 10n ** BigInt(-shift)) : fraction(value * 10n ** BigInt(shift));
}

export function parseExactDecimal(text) {
  const parts = typeof text === 'string' && text.length <= 2 * maxDigits + 1 &&
    /^(-?\d+)(?:\.(\d{1,64})|\/(\d+))?$/u.exec(text);
  if (!parts) throw new RangeError('invalid-number');
  const [, whole, places = '', denominator = '1'] = parts;
  if (whole.length > maxDigits || denominator.length > maxDigits) throw new RangeError('number-limit');
  return fraction(BigInt(whole + places), places ? 10n ** BigInt(places.length) : BigInt(denominator));
}

export function add(left, right) {
  return fraction(left.n * right.d + right.n * left.d, left.d * right.d);
}

export function subtract(left, right) {
  return fraction(left.n * right.d - right.n * left.d, left.d * right.d);
}

export function multiply(left, right) {
  return fraction(left.n * right.n, left.d * right.d);
}

export function divide(left, right) {
  return fraction(left.n * right.d, left.d * right.n);
}

export function compare(left, right) {
  const difference = left.n * right.d - right.n * left.d;
  return difference === 0n ? 0 : difference < 0n ? -1 : 1;
}

function decimalText(integer, places, negative) {
  const digits = String(integer).padStart(places + 1, '0');
  const sign = negative && integer !== 0n ? '-' : '';
  return places ? sign + digits.slice(0, -places) + '.' + digits.slice(-places) : sign + digits;
}

export function exactDecimal({ n, d }) {
  if (d === 1n) return String(n);
  const negative = n < 0n;
  const magnitude = negative ? -n : n;
  let scaled = magnitude;
  for (let places = 1; places <= 64; places++) {
    scaled *= 10n;
    if (scaled % d === 0n) return decimalText(scaled / d, places, negative);
  }
  return String(n) + '/' + String(d);
}

export function roundedDecimal({ n, d }, places, percent) {
  const negative = n < 0n;
  const scaled = (negative ? -n : n) * (10n ** BigInt(places + (percent ? 2 : 0)));
  const roundUp = (scaled % d) * 2n >= d ? 1n : 0n;
  return decimalText(scaled / d + roundUp, places, negative) + (percent ? '%' : '');
}
