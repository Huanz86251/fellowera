import { coordinates, maxColumns, maxRows, maxText, numeric, worksheetNumberValue } from './cells.js';
import { worksheetPercentFraction } from '../shared/tabular.js';

export const worksheetError = Symbol('worksheet error');
export const unavailableWorksheetValue = Symbol('uncached worksheet value');

const operators = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
const functionArity = { AND: [1, Infinity], OR: [1, Infinity], NOT: [1, 1], IF: [2, 3], IFERROR: [2, 2],
  ISBLANK: [1, 1], ISNUMBER: [1, 1], ISTEXT: [1, 1], ISLOGICAL: [1, 1], ISERROR: [1, 1],
  LEN: [1, 1], TRIM: [1, 1], EXACT: [2, 2], ABS: [1, 1], MOD: [2, 2], ROW: [0, 1], COLUMN: [0, 1] };

export function parseWorksheetCondition(source) {
  if (typeof source !== 'string' || source.length > 8192) return null;
  source = source.trim().replace(/^=/u, '');
  const token = /\s*("(?:[^"]|"")*"|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|\$?[a-z_][a-z_0-9.]*\$?\d*|<=|>=|<>|[<>=+\-*/^&%(),])/iyu;
  const tokens = [];
  while (token.lastIndex < source.length) {
    const next = token.exec(source);
    if (!next || tokens.length >= 512) return null;
    tokens.push(next[1]);
  }
  let index = 0;
  const references = [];
  function requireToken(expected) { if (tokens[index++] !== expected) throw new Error('Unsupported worksheet condition.'); }
  function atom(depth) {
    if (depth > 48) throw new Error('Worksheet condition is too deeply nested.');
    const value = tokens[index++];
    if (value === '(') {
      const node = expression(1, depth + 1);
      requireToken(')');
      return node;
    }
    if (value === '+' || value === '-') return { kind: 'sign', operator: value, value: atom(depth + 1) };
    if (value?.startsWith('"')) return { kind: 'literal', value: value.slice(1, -1).replaceAll('""', '"') };
    if (value && numeric.test(value)) {
      const number = numericValue(value);
      return number === worksheetError ? { kind: 'number-error' } : { kind: 'literal', value: number };
    }
    const name = value?.toUpperCase();
    if (name === 'TRUE' || name === 'FALSE') {
      if (tokens[index] === '(') { index++; requireToken(')'); }
      return { kind: 'literal', value: name === 'TRUE' };
    }
    if (name && Object.hasOwn(functionArity, name) && tokens[index] === '(') {
      index++;
      const args = [];
      if (tokens[index] !== ')') {
        do { args.push(expression(1, depth + 1)); } while (tokens[index] === ',' && ++index);
      }
      requireToken(')');
      const [min, max] = functionArity[name];
      if (args.length < min || args.length > max || ((name === 'ROW' || name === 'COLUMN') && args.length && args[0].kind !== 'reference')) {
        throw new Error('Unsupported arguments in worksheet condition.');
      }
      return { kind: 'function', name, args };
    }
    const ref = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})$/u.exec(name ?? '');
    const point = ref && coordinates(ref[2] + ref[4]);
    if (point) {
      const reference = { kind: 'reference', ...point, fixedColumn: Boolean(ref[1]), fixedRow: Boolean(ref[3]) };
      references.push(reference);
      return reference;
    }
    throw new Error('Unsupported worksheet condition.');
  }
  function expression(minimum, depth) {
    let left = atom(depth);
    while (tokens[index] === '%') { index++; left = { kind: 'percent', value: left }; }
    while (Object.hasOwn(operators, tokens[index]) && operators[tokens[index]] >= minimum) {
      const operator = tokens[index++];
      left = { kind: 'binary', operator, left, right: expression(operators[operator] + 1, depth + 1) };
    }
    return left;
  }
  try {
    const root = expression(1, 0);
    return index === tokens.length ? { root, references } : null;
  } catch { return null; }
}

export function conditionalReference(reference, anchor, row, col) {
  return {
    row: reference.row + (reference.fixedRow ? 0 : row - anchor.top),
    col: reference.col + (reference.fixedColumn ? 0 : col - anchor.left),
  };
}

function isValid(point) {
  return point.row >= 0 && point.row < maxRows && point.col >= 0 && point.col < maxColumns;
}

function numericValue(value) {
  if (value === null || typeof value === 'boolean') return Number(value);
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? worksheetNumberValue(value.trim()) ?? worksheetError : worksheetError;
}

const textValue = (value) => value === null ? '' : typeof value === 'boolean' ? String(value).toUpperCase() : String(value);

export function worksheetTruth(value) {
  return value === true || typeof value === 'number' && value !== 0;
}

function logicalValue(value) {
  if (typeof value !== 'string') return worksheetTruth(value);
  if (/^true$/iu.test(value)) return true;
  if (/^false$/iu.test(value)) return false;
  return worksheetError;
}

export function compareWorksheetCondition(a, b) {
  if (typeof a === 'symbol' || typeof b === 'symbol') return undefined;
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  if (typeof a !== typeof b) {
    const precedence = { number: 0, string: 1, boolean: 2 };
    return Math.sign(precedence[typeof a] - precedence[typeof b]);
  }
  if (typeof a === 'string') { a = a.toLowerCase(); b = b.toLowerCase(); }
  return a === b ? 0 : a < b ? -1 : 1;
}

function binary(operator, a, b) {
  if (a === unavailableWorksheetValue || b === unavailableWorksheetValue) return unavailableWorksheetValue;
  if (a === worksheetError || b === worksheetError) return worksheetError;
  if (operators[operator] === 1) {
    const order = compareWorksheetCondition(a, b);
    return ({ '=': order === 0, '<>': order !== 0, '<': order < 0, '>': order > 0, '<=': order <= 0, '>=': order >= 0 })[operator];
  }
  if (operator === '&') {
    const text = textValue(a) + textValue(b);
    return text.length <= maxText ? text : worksheetError;
  }
  a = numericValue(a); b = numericValue(b);
  if (a === worksheetError || b === worksheetError) return worksheetError;
  const output = operator === '+' ? a + b : operator === '-' ? a - b : operator === '*' ? a * b : operator === '/' ? a / b : a ** b;
  if (output === 0 && a !== 0 && b !== 0 && ['*', '/', '^'].includes(operator)) return worksheetError;
  return Number.isFinite(output) ? output : worksheetError;
}

export function evaluateWorksheetCondition(formula, anchor, row, col, lookup) {
  function visit(node) {
    if (node.kind === 'number-error') return worksheetError;
    if (node.kind === 'literal') return node.value;
    if (node.kind === 'reference') {
      const point = conditionalReference(node, anchor, row, col);
      return isValid(point) ? lookup(point.row, point.col) : worksheetError;
    }
    if (node.kind === 'binary') return binary(node.operator, visit(node.left), visit(node.right));
    if (node.kind === 'sign' || node.kind === 'percent') {
      const value = visit(node.value);
      if (typeof value === 'symbol') return value;
      if (node.kind === 'sign') return binary('*', value, node.operator === '-' ? -1 : 1);
      const number = numericValue(value);
      return number === worksheetError ? worksheetError : worksheetPercentFraction(String(number)) ?? worksheetError;
    }
    const { name, args } = node;
    if (name === 'ROW' || name === 'COLUMN') {
      const point = args.length ? conditionalReference(args[0], anchor, row, col) : { row, col };
      return isValid(point) ? point[name === 'ROW' ? 'row' : 'col'] + 1 : worksheetError;
    }
    const first = visit(args[0]);
    if (first === unavailableWorksheetValue) return first;
    if (name === 'IFERROR') return first === worksheetError ? visit(args[1]) : first;
    if (name === 'ISERROR') return first === worksheetError;
    if (name === 'ISBLANK') return first === null;
    if (name === 'ISNUMBER') return typeof first === 'number';
    if (name === 'ISTEXT') return typeof first === 'string';
    if (name === 'ISLOGICAL') return typeof first === 'boolean';
    if (first === worksheetError) return first;
    if (name === 'IF' || name === 'NOT') {
      const condition = logicalValue(first);
      if (condition === worksheetError) return condition;
      if (name === 'NOT') return !condition;
      return condition ? visit(args[1]) : args[2] ? visit(args[2]) : false;
    }
    if (name === 'LEN') return textValue(first).length;
    if (name === 'TRIM') return textValue(first).replace(/^ +| +$/gu, '').replace(/ {2,}/gu, ' ');
    if (name === 'AND' || name === 'OR') {
      let found = false;
      let result = name === 'AND';
      for (const [index, arg] of args.entries()) {
        const value = index === 0 ? first : visit(arg);
        if (typeof value === 'symbol') return value;
        // Excel skips referenced blanks and text, including text that spells TRUE or FALSE.
        if (arg.kind === 'reference' && (value === null || typeof value === 'string')) continue;
        const operand = logicalValue(value);
        if (operand === worksheetError) return operand;
        found = true;
        // Later operands may still contain a worksheet error or an uncached formula.
        result = name === 'AND' ? result && operand : result || operand;
      }
      return found ? result : worksheetError;
    }
    if (name === 'EXACT') {
      const second = visit(args[1]);
      return typeof second === 'symbol' ? second : textValue(first) === textValue(second);
    }
    const number = numericValue(first);
    if (number === worksheetError) return number;
    if (name === 'ABS') return Math.abs(number);
    const divisor = visit(args[1]);
    if (typeof divisor === 'symbol') return divisor;
    const denominator = numericValue(divisor);
    if (!denominator || denominator === worksheetError) return worksheetError;
    // Preserve spreadsheet rounding for ordinary decimal divisors (1 MOD 0.1).
    // When the integer quotient overflows, the remainder may still fit.
    const quotient = Math.floor(number / denominator);
    if (Number.isSafeInteger(quotient) && Number.isFinite(quotient * denominator)) {
      return number - quotient * denominator;
    }
    const remainder = number % denominator;
    if (remainder === 0) return 0;
    return Math.sign(remainder) === Math.sign(denominator) ? remainder : remainder + denominator;
  }
  return visit(formula.root);
}
