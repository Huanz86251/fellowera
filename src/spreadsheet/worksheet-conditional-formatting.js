import { containsCell, keyOf, maxCells, maxColumns, maxRows, numeric, readRange } from './cells.js';
import { compareWorksheetCondition, conditionalReference, evaluateWorksheetCondition, parseWorksheetCondition,
  unavailableWorksheetValue, worksheetError, worksheetTruth } from './worksheet-condition-formula.js';
import { projectWorksheetDataBar, readWorksheetDataBar, worksheetRangeScale } from './worksheet-data-bars.js';
import { projectWorksheetIconSet, readWorksheetIconSet } from './worksheet-icon-sets.js';
import { captureWorksheetPopulation, readWorksheetPopulationCondition } from './worksheet-population-conditions.js';

export function collectWorksheetConditions() {
  const groups = [];
  let group, rule, rightToLeft;
  return {
    groups,
    get rightToLeft() { return rightToLeft; },
    open({ kind, tag: { attributes } }, stack) {
      const depth = stack.length;
      if (rightToLeft === undefined && depth === 2 && kind === 'sheetView' && stack[1].kind === 'sheetViews') {
        rightToLeft = attributes.rightToLeft === '1' || attributes.rightToLeft === 'true';
      }
      if (!group && kind === 'conditionalFormatting' && (depth === 1 || stack[1]?.kind === 'extLst')) {
        group = { depth, addresses: attributes.sqref ?? '', rules: [], extended: depth !== 1 };
      }
      if (!group) return;
      if (kind === 'cfRule' && depth === group.depth + 1) rule = { ...attributes, extended: group.extended, formulas: [], points: [], colors: [] };
      if (!rule) return;
      const relative = depth - group.depth;
      if (kind === 'formula' && relative === 2) rule.formulas.push('');
      if (kind === 'dataBar' && relative === 2) rule.dataBar = { ...attributes };
      if (kind === 'iconSet' && relative === 2) rule.iconSet = { ...attributes, icons: [] };
      const parent = stack.at(-1).kind;
      if (relative === 3 && ['colorScale', 'dataBar', 'iconSet'].includes(parent)) {
        if (kind === 'cfvo') rule.points.push({ ...attributes });
        if (parent === 'colorScale' && kind === 'color') rule.colors.push(attributes);
        if (parent === 'iconSet' && kind === 'cfIcon') rule.iconSet.icons.push(attributes);
        if (parent === 'dataBar' && ['color', 'fillColor', 'borderColor', 'negativeFillColor', 'negativeBorderColor', 'axisColor'].includes(kind)) {
          rule.dataBar[kind] = attributes;
        }
      }
    },
    text(value, stack) {
      if (!group) return;
      const kind = stack.at(-1).kind;
      const relative = stack.length - group.depth - 1;
      if (group.extended && kind === 'sqref' && relative === 1) group.addresses += value;
      if (!rule) return;
      if (kind === 'formula' && relative === 2 && rule.formulas.at(-1)?.length <= 8192) {
        rule.formulas[rule.formulas.length - 1] += value;
      }
      if (kind === 'f' && relative === 4 && stack.at(-2).kind === 'cfvo' && rule.points.length) {
        const point = rule.points.at(-1);
        if ((point.val?.length ?? 0) <= 8192) point.val = (point.val ?? '') + value;
      }
      if (kind === 'id' && relative === 4 && stack.at(-2).kind === 'ext' && stack.at(-3).kind === 'extLst' && (rule.link?.length ?? 0) < 48) {
        rule.link = (rule.link ?? '') + value;
      }
    },
    close({ kind }, stack) {
      if (rule && kind === 'cfRule' && stack.length === group.depth + 1) {
        group.rules.push(rule);
        rule = undefined;
      }
      if (group && kind === 'conditionalFormatting' && stack.length === group.depth) {
        groups.push(group);
        group = undefined;
      }
    },
  };
}

function rangesFor(addresses) {
  const ranges = [];
  for (const ref of addresses.trim().split(/\s+/u)) {
    try { ranges.push(readRange(ref)); } catch { /* The rule has no usable target at this address. */ }
  }
  return ranges;
}

function intersection(a, b) {
  const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
  const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
  return top <= bottom && left <= right ? { top, bottom, left, right } : undefined;
}

const cellTests = {
  equal: (order) => order === 0,
  notEqual: (order) => order !== 0,
  lessThan: (order) => order < 0,
  lessThanOrEqual: (order) => order <= 0,
  greaterThan: (order) => order > 0,
  greaterThanOrEqual: (order) => order >= 0,
  between: (first, last) => first >= 0 && last <= 0,
  notBetween: (first, last) => first < 0 || last > 0,
};

const textTests = {
  containsText: (value, target) => value.includes(target), notContainsText: (value, target) => !value.includes(target),
  beginsWith: (value, target) => value.startsWith(target), endsWith: (value, target) => value.endsWith(target),
};
const blank = (value) => value === null || typeof value === 'string' && /^ *$/u.test(value);
const scalarTests = {
  containsBlanks: blank, notContainsBlanks: (value) => !blank(value), containsErrors: (value) => value === worksheetError,
  notContainsErrors: (value) => value !== worksheetError,
};

function compiledCondition(rule) {
  if (rule.type === 'expression' || rule.type === 'cellIs') {
    if (rule.type === 'cellIs' && !Object.hasOwn(cellTests, rule.operator)) return null;
    const count = rule.operator === 'between' || rule.operator === 'notBetween' ? 2 : 1;
    const formulas = rule.formulas.map(parseWorksheetCondition);
    if (formulas.length !== count || formulas.some((formula) => !formula)) return null;
    return { formulas, test(value, evaluate) {
      const results = formulas.map(evaluate);
      if (results.includes(unavailableWorksheetValue)) return unavailableWorksheetValue;
      if (results.includes(worksheetError)) return false;
      if (rule.type === 'expression') return worksheetTruth(results[0]);
      if (value === unavailableWorksheetValue) return value;
      if (value === worksheetError) return false;
      return cellTests[rule.operator](...results.map((arg) => compareWorksheetCondition(value, arg)));
    } };
  }
  if (Object.hasOwn(textTests, rule.type) && typeof rule.text === 'string') {
    if ((rule.type === 'containsText' || rule.type === 'notContainsText') && /[*?~]/u.test(rule.text)) return null;
    const target = rule.text.toLowerCase();
    return { test(value) {
      if (typeof value === 'symbol') return value === unavailableWorksheetValue ? value : false;
      const text = value === null ? '' : String(value).toLowerCase();
      return textTests[rule.type](text, target);
    } };
  }
  return Object.hasOwn(scalarTests, rule.type) ? { test: (value) => value === unavailableWorksheetValue ? value : scalarTests[rule.type](value) } : null;
}

function compileThresholds(source, automatic) {
  const points = [];
  for (const { type, val } of source) {
    if (type === 'min' || type === 'max' || automatic && (type === 'autoMin' || type === 'autoMax')) points.push({ type });
    else if (type === 'formula') {
      const formula = parseWorksheetCondition(val);
      if (!formula) return null;
      points.push({ type, formula });
    } else {
      const value = Number(val);
      if (!['num', 'percent', 'percentile'].includes(type) || !numeric.test(val?.trim() ?? '') || !Number.isFinite(value) ||
        (type !== 'num' && (value < 0 || value > 100))) return null;
      points.push({ type, value });
    }
  }
  const population = points.some(({ type }) => type === 'percentile') ? 'ordered' :
    points.some(({ type }) => ['min', 'max', 'autoMin', 'autoMax', 'percent'].includes(type)) ? 'bounds' : undefined;
  return { points, formulas: points.flatMap(({ formula }) => formula ? [formula] : []), population };
}

function interpolate(a, b, amount) {
  return '#' + [1, 3, 5].map((offset) => {
    const first = parseInt(a.slice(offset, offset + 2), 16);
    const last = parseInt(b.slice(offset, offset + 2), 16);
    // Excel truncates the signed change in each channel before adding it to the starting color.
    return (first + Math.trunc((last - first) * amount)).toString(16).padStart(2, '0');
  }).join('');
}

// Percent cuts are computed once per rule. Use the finite numbers' decimal
// representations so an inclusive 50% cut from 0.1 to 0.5 lands on 0.3.
// Keep comparisons exact for cells immediately above or below the cut.
function decimalParts(value) {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  return { digits: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function percentThreshold(min, max, percent, ordered) {
  if (percent === 0 || min === max) return min;
  if (percent === 100) return max;
  const weight = decimalParts(percent);
  const divisor = 10n ** BigInt(weight.scale + 2);
  let share = weight.digits;
  if (ordered) {
    // A percentile interpolates between the two surrounding ranks. Select
    // exact ranks directly, including 64.4% of 250 intervals (rank 161).
    const rank = BigInt(ordered.length - 1) * share;
    const index = Number(rank / divisor);
    share = rank % divisor;
    if (share === 0n) return ordered[index];
    min = ordered[index];
    max = ordered[index + 1];
  }
  const low = decimalParts(min), high = decimalParts(max);
  const scale = Math.max(low.scale, high.scale);
  const start = low.digits * 10n ** BigInt(scale - low.scale);
  const end = high.digits * 10n ** BigInt(scale - high.scale);
  const total = start * (divisor - share) + end * share;
  return Number(`${total}e${-scale - weight.scale - 2}`);
}

function resolveThresholds(scale, sample, evaluate) {
  if (sample?.missing) return null;
  if (sample?.count === 0) return undefined;
  const { min, max, values: numbers } = sample ?? {};
  const thresholds = scale.points.map(({ type, value, formula }) => {
    if (type === 'min') return min;
    if (type === 'max') return max;
    if (type === 'autoMin') return Math.min(min, 0);
    if (type === 'autoMax') return Math.max(max, 0);
    if (type === 'num') return value;
    if (type === 'formula') return evaluate(formula);
    if (type === 'percent') return percentThreshold(min, max, value);
    return numbers?.length ? percentThreshold(min, max, value, numbers) : undefined;
  });
  return thresholds.every(Number.isFinite) && thresholds.every((value, index) => !index || value >= thresholds[index - 1]) ? thresholds : null;
}

function projectedScale(colors, thresholds) {
  return (value) => {
    if (typeof value !== 'number') return undefined;
    if (value < thresholds[0]) return colors[0];
    for (let step = 1; step < thresholds.length; step++) {
      if (value < thresholds[step]) {
        const low = thresholds[step - 1], high = thresholds[step];
        const scale = worksheetRangeScale(low, high);
        const fraction = (value * scale - low * scale) / (high * scale - low * scale);
        return interpolate(colors[step - 1], colors[step], fraction);
      }
    }
    return colors.at(-1);
  };
}

function compileAppearance(rule, linked, color, rightToLeft) {
  if (rule.type === 'dataBar') {
    const points = (linked ?? rule).points;
    const thresholdPlan = points.length === 2 && compileThresholds(points, true);
    const options = readWorksheetDataBar(rule, linked, color, rightToLeft);
    return thresholdPlan && options ? {
      ...thresholdPlan, field: 'dataBar', project: (thresholds) => projectWorksheetDataBar(options, thresholds),
    } : null;
  }
  if (rule.type === 'iconSet') {
    const options = readWorksheetIconSet(rule, rightToLeft);
    // The first cfvo occupies a slot in the file but does not define a cut.
    const thresholdPlan = options && compileThresholds(rule.points.slice(1), false);
    return thresholdPlan ? { ...thresholdPlan, field: 'iconSet', project: (thresholds) => projectWorksheetIconSet(options, thresholds) } : null;
  }
  if (rule.extended || rule.type !== 'colorScale' || ![2, 3].includes(rule.points.length) || rule.colors.length !== rule.points.length) return null;
  const styles = rule.colors.map(color);
  const thresholdPlan = compileThresholds(rule.points, false);
  return styles.every(Boolean) && thresholdPlan ? { ...thresholdPlan, field: 'fill', project: (thresholds) => projectedScale(styles, thresholds) } : null;
}

function rangeKey(ranges) {
  return ranges.map(({ top, left, bottom, right }) => [top, left, bottom, right].join(',')).sort().join(';');
}

function barId(value) {
  const id = value?.trim().toLowerCase();
  return /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/u.test(id ?? '') ? id : undefined;
}

function sourceArea(reference, anchor, area) {
  const first = conditionalReference(reference, anchor, area.top, area.left);
  const last = conditionalReference(reference, anchor, area.bottom, area.right);
  return intersection({ top: first.row, left: first.col, bottom: last.row, right: last.col },
    { top: 0, left: 0, bottom: maxRows - 1, right: maxColumns - 1 });
}

function combinePatch(target, patch) {
  for (const [field, value] of Object.entries(patch)) {
    if (field === 'borders' && value) target.borders = { ...value, ...target.borders };
    else if (value !== undefined && !Object.hasOwn(target, field)) target[field] = value;
  }
}

export function prepareWorksheetConditions({ groups, rightToLeft }, formatting, grids) {
  const views = grids.flatMap(({ rows, columns }) => rows.flatMap(({ first, last }) => columns.map((column) =>
    ({ top: first, bottom: last, left: column.first, right: column.last }))));
  const rules = [];
  const dependencies = [];
  const populations = new Map();
  const preparations = [];
  const referenced = new Map();
  const lookup = (row, col) => referenced.get(keyOf(row, col)) ?? null;
  let incomplete = false;
  const sources = groups.map((group) => ({ ...group, ranges: rangesFor(group.addresses) }));
  const extensions = new Map();
  for (const { rules, extended, ranges } of sources) {
    if (!extended) continue;
    for (const rule of rules) {
      const id = barId(rule.id);
      if (id && rule.type === 'dataBar' && rule.priority === undefined) {
        extensions.set(id, extensions.has(id) ? null : { rule, key: rangeKey(ranges) });
      }
    }
  }
  const linkedRules = new Map();
  const handledExtensions = new Set();
  for (const { rules, extended, ranges } of sources) {
    if (extended) continue;
    for (const rule of rules) {
      if (rule.type !== 'dataBar' || rule.link === undefined) continue;
      const match = extensions.get(barId(rule.link));
      if (match && rangeKey(ranges) === match.key) {
        linkedRules.set(rule, match.rule);
        handledExtensions.add(match.rule);
      }
    }
  }
  function sampleFor(ranges, request) {
    if (!request) return undefined;
    const key = rangeKey(ranges);
    if (!populations.has(key)) {
      populations.set(key, { ranges, count: 0, min: Infinity, max: -Infinity, mean: 0, deviations: 0 });
    }
    const sample = populations.get(key);
    if (request === 'ordered') sample.values ??= [];
    if (request === 'moments') sample.moments = true;
    return sample;
  }

  for (const group of sources) {
    const { ranges } = group;
    const areas = ranges.flatMap((range) => views.flatMap((view) => intersection(range, view) ?? []));
    if (!areas.length) continue;
    if (group.extended && !group.rules.length) incomplete = true;
    for (const raw of group.rules) {
      if (handledExtensions.has(raw)) continue;
      const priority = Number(raw.priority);
      const anchor = ranges[0];
      const stop = raw.stopIfTrue === 'true' || raw.stopIfTrue === '1';
      const patch = formatting.differentials[Number(raw.dxfId)];
      const canReadAppearance = raw.extended ? priority > 0 : raw.link === undefined || linkedRules.has(raw);
      const scale = canReadAppearance ? compileAppearance(raw, linkedRules.get(raw), formatting.color, rightToLeft) : undefined;
      const condition = raw.extended || scale ? undefined : compiledCondition(raw) ?? readWorksheetPopulationCondition(raw);
      if (!condition && !scale) incomplete = true;
      const rule = { areas, anchor, stop, priority: priority > 0 ? priority : Infinity, condition, patch, scale };
      rules.push(rule);
      const sample = sampleFor(ranges, scale?.population ?? condition?.population);
      if (scale) preparations.push(() => {
        const thresholds = resolveThresholds(scale, sample, (formula) => evaluateWorksheetCondition(formula, anchor, anchor.top, anchor.left, lookup));
        scale.match = thresholds ? scale.project(thresholds) : undefined;
        return thresholds !== null;
      });
      if (condition?.population) preparations.push(() => condition.prepare(sample));
      const formulas = condition?.formulas ?? scale?.formulas ?? [];
      const targets = scale ? [{ ...anchor, bottom: anchor.top, right: anchor.left }] : areas;
      for (const formula of formulas) for (const reference of formula.references) {
        for (const area of targets) {
          const source = sourceArea(reference, anchor, area);
          if (source) dependencies.push(source);
        }
      }
    }
  }
  if (!incomplete && !rules.length) return null;
  const ordered = rules.sort((a, b) => a.priority - b.priority);
  const samples = [...populations.values()];
  const canResolve = ordered.some(({ condition, scale }) => condition || scale);
  let disabled = false;
  const releaseValues = () => { for (const sample of samples) sample.values = undefined; };
  return {
    get incomplete() { return incomplete; },
    get active() { return !disabled && canResolve; },
    needsSources: dependencies.length > 0 || samples.length > 0,
    disable() { incomplete = disabled = true; referenced.clear(); releaseValues(); },
    needsSource(row, col) {
      return dependencies.some((area) => containsCell(area, row, col)) || samples.some(({ ranges }) => ranges.some((area) => containsCell(area, row, col)));
    },
    capture(row, col, value) {
      if (dependencies.some((area) => containsCell(area, row, col))) referenced.set(keyOf(row, col), value);
      for (const sample of samples) {
        if (sample.ranges.some((area) => containsCell(area, row, col))) captureWorksheetPopulation(sample, value);
      }
    },
    prepare() {
      if (disabled) return;
      for (const sample of samples) sample.values?.sort((a, b) => a - b);
      for (const ready of preparations) if (!ready()) incomplete = true;
      releaseValues();
    },
    resolve(row, col, value) {
      let result;
      for (const { areas, anchor, stop, condition, patch, scale } of ordered) {
        if (!areas.some((area) => containsCell(area, row, col))) continue;
        if (!condition && !scale) { if (stop) break; continue; }
        if (scale) {
          const appearance = scale.match?.(value);
          if (appearance && !Object.hasOwn(result ?? {}, scale.field)) (result ??= {})[scale.field] = appearance;
          if (value === unavailableWorksheetValue) incomplete = true;
          if (stop && (appearance || !scale.match || value === unavailableWorksheetValue)) break;
          continue;
        }
        const match = condition.test(value, (formula) => evaluateWorksheetCondition(formula, anchor, row, col, lookup));
        if (match === unavailableWorksheetValue) { incomplete = true; if (stop) break; continue; }
        if (!match) continue;
        if (patch && Object.keys(patch).length) combinePatch(result ??= {}, patch);
        if (stop) break;
      }
      return result;
    },
  };
}

export function composeWorksheetStyle(styles, base, cache, index, patch) {
  const key = `${index}:${JSON.stringify(patch)}`;
  if (cache.has(key)) return cache.get(key);
  const own = base[index] ?? base[0];
  const merged = { ...own, ...patch };
  if (patch.borders) merged.borders = { ...own?.borders, ...patch.borders };
  if (styles.length >= maxCells) throw new Error('The selected worksheet has too many distinct cell appearances.');
  const position = styles.length;
  styles.push(merged);
  cache.set(key, position);
  return position;
}
