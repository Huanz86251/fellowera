import { schemaArrayKeyword, schemaKeyword, schemaMapKeyword, Validator } from '@cfworker/json-schema';
import { limits, parseJson, walk } from './json.js';
import { StructuredIssue } from './diagnostics.js';
import { inferSchemaSamples } from './schema-inference.js';
import { schemaIssues } from './schema-issues.js';
import { checkSchemaNumbers, projectSchemaNumbers } from './schema-numbers.js';

const reportLimit = 1000;
const reportTextLimit = 1_000_000;

const schemaDrafts = { 'draft-04': '4', 'draft-07': '7', 'draft/2019-09': '2019-09', 'draft/2020-12': '2020-12' };

function schemaDraft(schema, inherited = '2020-12') {
  return Object.entries(schemaDrafts).find(([suffix]) => schema.$schema?.includes(suffix))?.[1] ?? inherited;
}

function compiledUri(schema, key) {
  const field = Object.getOwnPropertyDescriptor(schema, key);
  return field?.enumerable === false && typeof field.value === 'string' ? field.value : undefined;
}

function usesDynamicReference(validator, draft) {
  const { schema, lookup } = validator;
  const dialects = new WeakMap();
  const depthDrafts = [];
  // Resources keep their declared dialect when a different resource refers to them.
  for (const { value, path: { length } } of walk(schema, false)) {
    if (!value || typeof value !== 'object') continue;
    const inherited = depthDrafts[length - 1] ?? draft;
    const uri = typeof value.$schema === 'string' ? compiledUri(value, '__absolute_uri__') : undefined;
    const resource = uri?.split('#', 1)[0];
    const current = resource && lookup[resource] === value ? schemaDraft(value, inherited) : inherited;
    depthDrafts[length] = current;
    dialects.set(value, current);
  }

  const pending = [schema];
  const visited = new WeakSet();
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node) || visited.has(node)) continue;
    visited.add(node);
    if (dialects.get(node) === '2020-12' && Object.hasOwn(node, '$dynamicRef')) return true;
    // Reuse the compiler's local reference resolution, including names and encoded pointers.
    const target = typeof node.$ref === 'string' && node.$ref.startsWith('#') ? compiledUri(node, '__absolute_ref__') : undefined;
    if (target && Object.hasOwn(lookup, target)) pending.push(lookup[target]);
    for (const [keyword, value] of Object.entries(node)) {
      if (!value || typeof value !== 'object') continue;
      if (Array.isArray(value)) {
        if (Object.hasOwn(schemaArrayKeyword, keyword)) for (const child of value) pending.push(child);
      } else if (Object.hasOwn(schemaMapKeyword, keyword) || keyword === 'dependencies') {
        for (const child of Object.values(value)) pending.push(child);
      } else if (Object.hasOwn(schemaKeyword, keyword)) pending.push(value);
    }
  }
  return false;
}

function parseForSchema(text, syntaxIssue) {
  try { return parseJson(text); }
  catch (error) {
    if (error.issue === 'json-depth') throw error;
    throw new StructuredIssue(syntaxIssue, error.message);
  }
}

export function compileSchema(schemaText) {
  if (schemaText.length > limits.editChars) throw new StructuredIssue('schema-size', 'Choose JSON content up to one million characters.');
  const exact = parseForSchema(schemaText, 'schema-syntax');
  const origins = new WeakMap();
  const projected = projectSchemaNumbers(exact, origins);
  const schema = projected.value;
  if (typeof schema !== 'boolean' && (schema === null || typeof schema !== 'object' || Array.isArray(schema))) {
    throw new StructuredIssue('schema-type', 'A JSON Schema must be an object or a boolean.');
  }
  let hasDynamicKey = false;
  for (const { key, value } of walk(schema, false)) {
    if (key === '$dynamicRef') hasDynamicKey = true;
    if ((key === '$ref' || key === '$recursiveRef') && typeof value === 'string' && !value.startsWith('#')) {
      throw new StructuredIssue('schema-reference', 'This reader uses schemas in the current file. Include referenced definitions under $defs.');
    }
  }
  try {
    const draft = schemaDraft(schema);
    const validator = new Validator(schema, draft, false);
    if (hasDynamicKey && usesDynamicReference(validator, draft)) {
      throw new StructuredIssue('schema-dynamic-ref', 'Draft 2020-12 $dynamicRef requires a validator with dynamic reference support.');
    }
    return { draft, validator, schema, lookup: validator.lookup, origins, schemaApproximate: projected.approximate, approximateRules: projected.changed };
  } catch (error) {
    if (error instanceof StructuredIssue) throw error;
    throw new StructuredIssue('schema-rule', error.message);
  }
}

function checkValue(value, compiled) {
  try {
    const projected = projectSchemaNumbers(value);
    if (projected.changed || compiled.approximateRules) {
      checkSchemaNumbers(value, compiled.schema, { ...compiled, native: projected.value, approximate: projected.approximate });
    }
    const { valid, errors } = compiled.validator.validate(projected.value);
    return { valid, errors: schemaIssues(errors, value, compiled) };
  } catch (error) {
    if (error instanceof StructuredIssue) throw error;
    throw new StructuredIssue('schema-rule', error.message);
  }
}

export function schemaReport(compiled) {
  const result = { valid: true, total: 0, checked: 0, failed: 0, unreadable: 0, errors: [] };
  let reportSize = 0;
  function add(issue) {
    result.total++;
    const size = issue.error.length + issue.instanceLocation.length + issue.keywordLocation.length + (issue.detail?.length ?? 0);
    if (result.errors.length >= reportLimit || reportSize + size > reportTextLimit) return;
    result.errors.push(issue);
    reportSize += size;
  }
  return { result, check(row) {
    if (row.state !== 'valid') {
      result.valid = false;
      result.unreadable++;
      add({ row: row.row, instanceLocation: '#', keywordLocation: '', keyword: 'unreadable', path: [],
        recordIssue: row.issue, error: row.message ?? '' });
      return;
    }
    try {
      const { valid, errors } = checkValue(row.value, compiled);
      result.checked++;
      if (!valid) { result.failed++; result.valid = false; }
      for (const issue of errors) add(row.row === undefined ? issue : { ...issue, row: row.row });
    } catch (error) {
      if (error.issue === 'schema-number' && row.row !== undefined) error.details = { ...error.details, row: row.row };
      throw error;
    }
  } };
}

export function validateSchema(text, schemaText) {
  const report = schemaReport(compileSchema(schemaText));
  report.check({ state: 'valid', value: parseForSchema(text, 'selection-syntax') });
  return report.result;
}

export function inferSchema(text) {
  return inferSchemaSamples([parseForSchema(text, 'selection-syntax')]);
}
