import { validate } from '@cfworker/json-schema';
import { isLosslessNumber } from 'lossless-json';
import { StructuredIssue } from './diagnostics.js';
import { atPath, jsonPointer, kindOf, pathLabel, trimTrailingZeros, walk } from './json.js';

const numericRules = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];
const sizeRules = {
  string: ['minLength', 'maxLength'],
  array: ['minItems', 'maxItems', 'minContains', 'maxContains'],
  object: ['minProperties', 'maxProperties'],
};

function decimal(text) {
  const [mantissa, exponent = '0'] = text.split(/[eE]/u);
  const negative = mantissa.startsWith('-');
  const [whole, fraction = ''] = (negative ? mantissa.slice(1) : mantissa).split('.');
  const coefficient = (whole + fraction).replace(/^0+/u, '');
  const digits = trimTrailingZeros(coefficient);
  return digits ? { digits, negative, scale: Number(exponent) - fraction.length + coefficient.length - digits.length } :
    { digits: '', negative: false, scale: 0 };
}

export function numericSchemaType(value) {
  return decimal(typeof value === 'number' ? String(value) : value.value).scale >= 0 ? 'integer' : 'number';
}

function sameDecimal(left, right) {
  return left.digits === right.digits && left.negative === right.negative && left.scale === right.scale;
}

export function projectSchemaNumbers(input, origins) {
  const approximate = new WeakSet();
  let changed = false;
  function visit(value) {
    if (isLosslessNumber(value)) {
      const exact = decimal(value.value);
      const number = Number(value.value);
      if (Number.isFinite(number) && sameDecimal(exact, decimal(String(number)))) return number;
      approximate.add(value);
      changed = true;
      // Only its JSON type is safe to use. The matching rule walk rejects
      // relevant value comparisons before the native validator runs.
      if (Number.isFinite(number) && Number.isInteger(number) === (exact.scale >= 0)) return number;
      const magnitude = exact.scale >= 0 ? Number.MAX_VALUE : 0.5;
      return exact.negative ? -magnitude : magnitude;
    }
    if (!value || typeof value !== 'object') return value;
    const out = Array.isArray(value) ? value.map(visit) : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]));
    origins?.set(out, value);
    return out;
  }
  const value = visit(input);
  return { value, approximate, changed };
}

function equalityRisk(value, expected, approximate, schemaApproximate, path) {
  const kind = kindOf(value);
  if (kind !== kindOf(expected)) return null;
  if (kind === 'number') return approximate.has(value) || schemaApproximate.has(expected) ? path : null;
  if (kind !== 'object' && kind !== 'array') return null;
  const keys = Object.keys(value);
  if (keys.length !== Object.keys(expected).length || keys.some((key) => !Object.hasOwn(expected, key))) return null;
  for (const key of keys) {
    const risk = equalityRisk(value[key], expected[key], approximate, schemaApproximate, [...path, kind === 'array' ? Number(key) : key]);
    if (risk) return risk;
  }
  return null;
}

export function checkSchemaNumbers(input, schema, { native, lookup, draft, origins, approximate, schemaApproximate }) {
  const visited = new WeakMap();
  const reject = (path, keyword) => {
    throw new StructuredIssue('schema-number', 'The ' + keyword + ' rule needs an exact numeric comparison at ' + pathLabel(path) + '.',
      { path, keyword });
  };
  function check(value, node, path, anchor = null) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    let locations = visited.get(node);
    if (!locations) visited.set(node, locations = new Map());
    const location = jsonPointer(path);
    let seen = locations.get(location);
    if (!seen) locations.set(location, seen = new Set());
    if (seen.has(anchor)) return;
    seen.add(anchor);

    if (node.$recursiveAnchor === true && anchor === null) anchor = node;
    if (node.$recursiveRef === '#') check(value, anchor ?? lookup[node.__absolute_recursive_ref__], path, anchor);
    if (typeof node.$ref === 'string') {
      check(value, lookup[node.__absolute_ref__ || node.$ref], path, anchor);
      if (draft === '4' || draft === '7') return;
    }

    const exact = origins.get(node);
    const kind = kindOf(value);
    if (kind === 'number') for (const rule of numericRules) {
      if (Object.hasOwn(node, rule) && isLosslessNumber(exact?.[rule]) && (approximate.has(value) || schemaApproximate.has(exact[rule]))) reject(path, rule);
    }
    for (const rule of sizeRules[kind] ?? []) {
      if (Object.hasOwn(node, rule) && schemaApproximate.has(exact?.[rule])) reject(path, rule);
    }
    const constant = Object.hasOwn(node, 'const') ? exact?.const : undefined;
    const enumeration = Object.hasOwn(node, 'enum') ? exact?.enum : undefined;
    if (constant !== undefined) {
      const risk = equalityRisk(value, constant, approximate, schemaApproximate, path);
      if (risk) reject(risk, 'const');
    }
    if (Array.isArray(enumeration)) for (const candidate of enumeration) {
      const risk = equalityRisk(value, candidate, approximate, schemaApproximate, path);
      if (risk) reject(risk, 'enum');
    }
    for (const part of [...node.allOf ?? [], ...node.anyOf ?? [], ...node.oneOf ?? []]) check(value, part, path, anchor);
    check(value, node.not, path, anchor);
    if (node.if !== undefined) {
      check(value, node.if, path, anchor);
      const condition = validate(atPath(native, path), node.if, draft, lookup, false, anchor);
      check(value, condition.valid ? node.then : node.else, path, anchor);
    }
    if (kind === 'array') {
      if (node.uniqueItems && value.length > 1) {
        for (const item of walk(value)) if (approximate.has(item.value)) reject([...path, ...item.path], 'uniqueItems');
      }
      const prefix = node.prefixItems?.length ?? 0;
      value.forEach((item, index) => {
        const next = [...path, index];
        if (index < prefix) check(item, node.prefixItems[index], next, anchor);
        else {
          const rule = Array.isArray(node.items) ? node.items[index] ?? node.additionalItems : node.items;
          check(item, rule ?? node.unevaluatedItems, next, anchor);
        }
        check(item, node.contains, next, anchor);
      });
    } else if (kind === 'object') {
      const patterns = Object.entries(node.patternProperties ?? {}).map(([pattern, rule]) => [new RegExp(pattern, 'u'), rule]);
      for (const [key, item] of Object.entries(value)) {
        const next = [...path, key];
        let covered = Object.hasOwn(node.properties ?? {}, key);
        if (covered) check(item, node.properties[key], next, anchor);
        for (const [pattern, rule] of patterns) if (pattern.test(key)) {
          covered = true;
          check(item, rule, next, anchor);
        }
        if (!covered) check(item, node.additionalProperties, next, anchor);
        if (node.additionalProperties === undefined) check(item, node.unevaluatedProperties, next, anchor);
      }
      for (const dependencies of [node.dependencies, node.dependentSchemas]) {
        for (const [key, rule] of Object.entries(dependencies ?? {})) if (Object.hasOwn(value, key)) check(value, rule, path, anchor);
      }
    }
  }
  check(input, schema, []);
}
