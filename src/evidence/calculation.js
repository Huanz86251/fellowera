import { address, columnName, coordinates, readRange } from '../spreadsheet/cells.js';
import { add, compare, divide, exactDecimal, fraction, multiply, parseDecimal, parseExactDecimal, roundedDecimal, subtract } from './decimal.js';
import { inspectWorksheetScope, worksheetLocation, worksheetMeasures } from './worksheet-scope.js';

const operators = new Map([
  ['add', [2, 2]], ['subtract', [2, 2]], ['multiply', [2, 2]], ['divide', [2, 2]],
  ['sum', [1, 16]], ['mean', [1, 16]], ['min', [1, 16]], ['max', [1, 16]],
]);
export const calculationOperations = Object.freeze([...operators.keys()]);

function list(value, minimum, maximum, label) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    throw new Error('Choose ' + minimum + ' to ' + maximum + ' ' + label + '.');
  }
  return value;
}

function uniqueId(value, used) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/i.test(value) || used.has(value)) {
    throw new Error('Each source, input or step needs a unique identifier in its list.');
  }
  used.add(value);
  return value;
}

function column(value) {
  const parsed = typeof value === 'string' && coordinates(value.trim() + '1');
  if (!parsed || !/^[a-z]{1,3}$/i.test(value.trim())) throw new Error('Use a worksheet column such as A or AA.');
  return columnName(parsed.col);
}

function cellOffset(letter, left) {
  return coordinates(letter + '1').col - left;
}

export function validateCalculationPlan(plan) {
  if (plan?.version !== 1) throw new Error('Use version 1 of the calculation plan.');
  const sourceIds = new Set();
  const sources = list(plan.sources, 1, 8, 'sources').map((source) => ({
    id: uniqueId(source.id, sourceIds),
    keys: list(source.keys, 0, 4, 'key columns').map(column),
    acceptCached: source.acceptCached === true,
    filters: list(source.filters ?? [], 0, 12, 'filters').map((filter) => {
      if (typeof filter.equals !== 'string' || filter.equals.length > 1000) throw new Error('Use a literal text filter.');
      return { column: column(filter.column), equals: filter.equals };
    }),
  }));
  const keyed = sources.filter(({ keys }) => keys.length);
  const keyCount = keyed[0]?.keys.length;
  if (!keyCount || keyed.some(({ keys }) => keys.length !== keyCount || new Set(keys).size !== keys.length)) {
    throw new Error('Choose the same number of distinct key columns in each matched source, with at least one matched source.');
  }
  const matched = new Set(keyed.map(({ id }) => id));
  if (sources.some(({ keys, filters }) => !keys.length && filters.length)) throw new Error('A count-only source measures its entire granted range.');
  const names = new Set();
  const inputs = list(plan.inputs, 1, 32, 'inputs').map((input) => {
    if (!sourceIds.has(input.source)) throw new Error('Choose an authorized source for every input.');
    const measure = input.measure;
    const measuring = measure !== undefined;
    const measuredUnit = measure === 'columns' || measure === 'populatedDataColumns' ? 'columns' : 'rows';
    const unit = input.unit ?? (measuring ? measuredUnit : '');
    if (typeof unit !== 'string' || unit.length > 40 || /[\u0000-\u001f·/]/u.test(unit)) {
      throw new Error('Enter one unit name, such as kg or items.');
    }
    const id = uniqueId(input.id, names);
    if (measuring) {
      if (!worksheetMeasures.includes(measure) || input.column !== undefined || input.unitColumn || input.acceptCached || input.allowTextNumbers) {
        throw new Error('Choose one worksheet measure without column, cache or cell-type settings.');
      }
      return { id, source: input.source, measure, unit: unit.trim() };
    }
    if (!matched.has(input.source)) throw new Error('Cell values require a matched source. Choose a measure for a count-only range.');
    return {
      id, source: input.source, column: column(input.column), unit: unit.trim(),
      unitColumn: input.unitColumn ? column(input.unitColumn) : null,
      acceptCached: input.acceptCached === true, allowTextNumbers: input.allowTextNumbers === true,
    };
  });
  const steps = list(plan.steps, 0, 24, 'steps').map((step) => {
    const bounds = operators.get(step.op);
    if (!bounds) throw new Error('Choose a supported arithmetic operation.');
    const args = list(step.args, ...bounds, 'operands').slice();
    if (args.some((name) => !names.has(name))) throw new Error('An operand must refer to an input or earlier step.');
    return { id: uniqueId(step.id, names), op: step.op, args };
  });
  if (!names.has(plan.output)) throw new Error('Choose an input or step as the result.');
  const { kind = 'number', places = 2 } = plan.display ?? {};
  if (!['number', 'percent'].includes(kind) || !Number.isInteger(places) || places < 0 || places > 12) {
    throw new Error('Choose number or percent with up to 12 decimal places.');
  }
  return { version: 1, sources, inputs, steps, output: plan.output, display: { kind, places } };
}

function cellAt(table, row, index) {
  return { location: worksheetLocation(table, address(row.row, table.left + index)), cell: row.cells[index] ?? null };
}

function cellIssue(cell, acceptCached) {
  if (cell?.type === 'e') return 'cell-error';
  if (cell?.formula != null && (cell.raw == null || cell.raw === '' && (cell.type !== 's' || cell.issue !== false))) {
    return 'formula-cache-missing';
  }
  if (cell?.issue) return 'cell-error';
  if (cell?.formula != null && !acceptCached) return 'formula-cache-review';
  return null;
}

function indexSource(source, table, inputs) {
  const range = readRange(table.range);
  const width = range.right - range.left + 1;
  const header = table.header ?? true;
  if (table.left !== range.left || table.rows.length !== range.bottom - range.top + 1 ||
      table.rows.length < (source.keys.length && header ? 2 : 1) || table.rows.length > 121 || width > 128 ||
      table.rows.some((row, i) => row.row !== range.top + i || !Array.isArray(row.cells) || row.cells.length !== width)) {
    throw new Error('Read a complete header and bounded physical data range from ' + table.name + '.');
  }
  const mappedColumns = [
    ...source.keys, ...source.filters.map((filter) => filter.column),
    ...inputs.filter(({ column }) => column).flatMap(({ column, unitColumn }) => unitColumn ? [column, unitColumn] : [column]),
  ];
  for (const letter of mappedColumns) {
    const offset = cellOffset(letter, table.left);
    if (offset < 0 || offset >= width) throw new Error('Column ' + letter + ' is outside ' + table.name + ' ' + table.range + '.');
  }
  const keys = source.keys.map((letter) => cellOffset(letter, table.left));
  const filters = source.filters.map(({ column, equals }) => ({ index: cellOffset(column, table.left), equals }));
  const matches = new Map();
  const issues = [];
  const measured = inputs.some(({ measure }) => measure) ? inspectWorksheetScope({ ...table, header }) : null;
  if (!keys.length) return { table, matches, issues, measured, keyed: false };
  for (const row of table.rows.slice(header ? 1 : 0)) {
    if (!row.cells.some((cell) => cell?.text || cell?.formula != null)) continue;
    const filtered = filters.map(({ index, equals }) => ({ ...cellAt(table, row, index), equals }));
    const unavailable = filtered.find(({ cell }) => cellIssue(cell, source.acceptCached));
    if (unavailable) {
      issues.push({ code: cellIssue(unavailable.cell, source.acceptCached), location: unavailable.location, role: 'filter' });
      continue;
    }
    if (filtered.some(({ cell, equals }) => (cell?.text ?? '') !== equals)) continue;
    const keyCells = keys.map((index) => cellAt(table, row, index));
    const invalid = keyCells.find(({ cell }) => !cell?.text?.trim() || cellIssue(cell, source.acceptCached));
    if (invalid) {
      issues.push({ code: cellIssue(invalid.cell, source.acceptCached) ?? 'missing-key', location: invalid.location, role: 'key' });
      continue;
    }
    const key = keyCells.map(({ cell }) => cell.text);
    const id = JSON.stringify(key);
    if (!matches.has(id)) matches.set(id, []);
    matches.get(id).push({ row, keys: keyCells, filters: filtered });
  }
  return { table, matches, issues, measured, keyed: true };
}

function unitLabel(terms) {
  const parts = (positive) => terms
    .filter(([, power]) => (power > 0) === positive)
    .map(([name, power]) => Math.abs(power) === 1 ? name : name + '^' + Math.abs(power))
    .join(' · ');
  const numerator = parts(true);
  const denominator = parts(false);
  return denominator ? (numerator || '1') + ' / ' + denominator : numerator;
}

function composeUnits(left, right, sign) {
  const terms = new Map(left);
  for (const [unit, power] of right) terms.set(unit, (terms.get(unit) ?? 0) + power * sign);
  return [...terms].filter(([, power]) => power !== 0).sort(([a], [b]) => a === b ? 0 : a < b ? -1 : 1);
}

function evidenceValue({ cell, location }) {
  return {
    location, text: cell?.text ?? '', raw: cell?.raw ?? null, formula: cell?.formula ?? null,
    issue: cell?.issue ?? false, type: cell?.type ?? null,
  };
}

function readInput(input, table, row) {
  const value = cellAt(table, row, cellOffset(input.column, table.left));
  const { cell } = value;
  const unitCell = input.unitColumn ? cellAt(table, row, cellOffset(input.unitColumn, table.left)) : null;
  const trace = { id: input.id, ...evidenceValue(value), unit: input.unit, unitCell: unitCell && evidenceValue(unitCell) };
  const issue = cellIssue(cell, input.acceptCached) || cellIssue(unitCell?.cell, input.acceptCached);
  if (issue) return { trace, issue };
  if (unitCell && (unitCell.cell?.text ?? '').trim() !== input.unit) return { trace, issue: 'unit-conflict' };
  if (!cell?.raw?.trim()) return { trace, issue: 'missing-value' };
  const numericText = input.allowTextNumbers && cell.type === 's';
  if (cell.type !== 'n' && !numericText) return { trace, issue: 'invalid-number' };
  try {
    const number = parseDecimal(numericText ? cell.raw.trim() : cell.raw);
    return { trace: { ...trace, exact: exactDecimal(number) }, value: { number, terms: input.unit ? [[input.unit, 1]] : [] } };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { trace, issue: error.message };
  }
}

function readMeasure(input, evidence) {
  const count = evidence.dimensions[input.measure];
  const raw = String(count);
  return {
    trace: { id: input.id, location: evidence.target, text: raw, raw, exact: raw, type: 'n', formula: null,
      unit: input.unit, measure: input.measure, dimensions: evidence.dimensions },
    value: { number: fraction(BigInt(count)), terms: input.unit ? [[input.unit, 1]] : [] },
  };
}

function execute(step, values) {
  const args = step.args.map((name) => values.get(name));
  const numbers = args.map(({ number }) => number);
  const [left, right] = args;
  if (step.op === 'multiply' || step.op === 'divide') {
    const quotient = step.op === 'divide';
    return {
      number: quotient ? divide(left.number, right.number) : multiply(left.number, right.number),
      terms: composeUnits(left.terms, right.terms, quotient ? -1 : 1),
    };
  }
  if (args.some(({ terms }) => JSON.stringify(terms) !== JSON.stringify(left.terms))) throw new RangeError('unit-conflict');
  let number;
  switch (step.op) {
    case 'subtract': number = subtract(...numbers); break;
    case 'min': number = numbers.reduce((a, b) => compare(a, b) < 0 ? a : b); break;
    case 'max': number = numbers.reduce((a, b) => compare(a, b) > 0 ? a : b); break;
    case 'mean': number = divide(numbers.reduce(add), fraction(BigInt(numbers.length))); break;
    default: number = numbers.reduce(add);
  }
  return { number, terms: left.terms };
}

export function replayCarriedCalculation({ inputs, steps, result }) {
  const unavailable = { status: 'unavailable' };
  const values = new Map();
  try {
    for (const { id, exact, unit } of inputs) {
      if (values.has(id) || unit.length > 40 || /[\u0000-\u001f·/]/u.test(unit) || unit !== unit.trim()) return unavailable;
      values.set(id, { number: parseExactDecimal(exact), terms: unit ? [[unit, 1]] : [] });
    }
    for (const step of steps) {
      const bounds = operators.get(step.op);
      if (!bounds || values.has(step.id) || step.args.length < bounds[0] ||
          step.args.length > bounds[1] || step.args.some((name) => !values.has(name))) return unavailable;
      const value = execute(step, values);
      if (step.exact !== exactDecimal(value.number) || step.unit !== unitLabel(value.terms)) {
        return { status: 'mismatch', step: step.id };
      }
      values.set(step.id, value);
    }
    // Version 1 carries only the dependencies of the output, in execution order.
    const outputId = steps.at(-1)?.id ?? (inputs.length === 1 ? inputs[0].id : null);
    const value = values.get(outputId);
    if (!value) return unavailable;
    const { number, terms } = value;
    const shape = /^-?\d+(?:\.(\d{1,12}))?(%)?$/u.exec(result.display);
    if (!shape) return { status: 'mismatch' };
    const percent = Boolean(shape[2]);
    if (percent && terms.length) return { status: 'mismatch' };
    const display = roundedDecimal(number, shape[1]?.length ?? 0, percent);
    if (result.exact !== exactDecimal(number) || result.unit !== unitLabel(terms) ||
        result.fraction[0] !== String(number.n) || result.fraction[1] !== String(number.d) || result.display !== display) {
      return { status: 'mismatch', display };
    }
    return { status: 'matched', display };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { ...unavailable, reason: error.message };
  }
}

function calculateRow(plan, sources, id) {
  const key = JSON.parse(id);
  const values = new Map();
  const inputs = [];
  const matches = [];
  const issues = [];
  for (const [source, { table, matches: indexed, measured, keyed }] of sources) {
    const hits = indexed.get(id) ?? [];
    if (keyed) {
      const locations = hits.map(({ keys, filters }) => ({
        keys: keys.map(evidenceValue),
        filters: filters.map(({ equals, ...cell }) => ({ ...evidenceValue(cell), equals })),
      }));
      matches.push({ source, locations, scope: worksheetLocation(table) });
      if (hits.length !== 1) issues.push({ code: hits.length === 0 ? 'missing-row' : 'duplicate-key', source });
    }
    for (const input of plan.inputs.filter((entry) => entry.source === source)) {
      if (!input.measure && hits.length !== 1) continue;
      const result = input.measure ? readMeasure(input, measured) : readInput(input, table, hits[0].row);
      inputs.push(result.trace);
      if (result.issue) issues.push({ code: result.issue, input: input.id, location: result.trace.location });
      else values.set(input.id, result.value);
    }
  }
  const steps = [];
  for (const step of plan.steps) {
    if (step.args.some((name) => !values.has(name))) continue;
    try {
      const value = execute(step, values);
      values.set(step.id, value);
      steps.push({ ...step, exact: exactDecimal(value.number), unit: unitLabel(value.terms) });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      issues.push({ code: error.message, step: step.id });
    }
  }
  const value = values.get(plan.output);
  if (value?.terms.length && plan.display.kind === 'percent') issues.push({ code: 'percent-requires-ratio', step: plan.output });
  const result = value && issues.length === 0 ? {
    exact: exactDecimal(value.number),
    display: roundedDecimal(value.number, plan.display.places, plan.display.kind === 'percent'),
    unit: unitLabel(value.terms), fraction: [String(value.number.n), String(value.number.d)],
  } : null;
  return { id, key, matches, inputs, steps, issues, result };
}

export function calculate(planInput, tables) {
  const plan = validateCalculationPlan(planInput);
  const operands = new Set([plan.output]);
  const steps = plan.steps.slice().reverse().filter((step) => {
    if (!operands.has(step.id)) return false;
    for (const arg of step.args) operands.add(arg);
    return true;
  }).reverse();
  const execution = { ...plan, steps, inputs: plan.inputs.filter(({ id }) => operands.has(id)) };
  const sources = new Map();
  for (const source of plan.sources) {
    const table = tables.find((item) => item.id === source.id);
    if (!table?.documentId || !table.revision || !table.sheet) throw new Error('Authorize and read the source ' + source.id + '.');
    sources.set(source.id, indexSource(source, table, plan.inputs.filter((input) => input.source === source.id)));
  }
  const keys = new Set([...sources.values()].flatMap(({ matches }) => [...matches.keys()]));
  const rows = Array.from(keys, (key) => calculateRow(execution, sources, key));
  return {
    version: 1, plan, rounding: 'half-away-from-zero',
    sources: Array.from(sources, ([id, { table }]) => ({ id, ...worksheetLocation(table), header: table.header ?? true })),
    issues: [...sources.values()].flatMap(({ issues }) => issues), rows,
  };
}

function rowBasis(row) {
  if (!row) return null;
  const inputs = row.inputs.map(({ id, raw, text, formula, location: { range, sheet }, unitCell }) =>
    [id, raw, text, formula, range, sheet.name, unitCell?.text, unitCell?.location.range]);
  const keys = row.matches.map(({ locations }) => locations.map(({ keys, filters }) =>
    [...keys, ...filters].map(({ text, raw, formula, location }) => [text, raw, formula, location.sheet.name, location.range])));
  return JSON.stringify([row.result, row.issues.map(({ code, step, input, source }) => [code, step, input, source]), keys, inputs]);
}

export function changedCalculationRows(previous, current) {
  const before = new Map(previous.rows.map((row) => [row.id, row]));
  const after = new Map(current.rows.map((row) => [row.id, row]));
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const old = before.get(id) ?? null;
    const next = after.get(id) ?? null;
    return rowBasis(old) === rowBasis(next) ? [] : [{ id, key: (next ?? old).key, before: old, after: next }];
  });
}
