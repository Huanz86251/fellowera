import { dereference, schemaArrayKeyword, schemaKeyword, schemaMapKeyword, validate } from '@cfworker/json-schema';
import { limits, parseJson, walk } from './json.js';
import { StructuredIssue } from './diagnostics.js';
import { legacyHostname } from './schema-formats.js';
import { inferSchemaSamples } from './schema-inference.js';
import { falseSubschema, schemaIssues } from './schema-issues.js';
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

function indexLocalAnchors(validator, draft) {
  const { schema, lookup } = validator;
  const dialects = new WeakMap();
  const depthDrafts = [];
  // The compiler also visits nested resources through their parent JSON Pointer.
  // Only a resource's own anchors may be used by its fragment-only references.
  for (const [uri, node] of Object.entries(lookup)) {
    if (typeof node.$anchor !== 'string' || !uri.endsWith('#' + node.$anchor)) continue;
    const ownUri = compiledUri(node, '__absolute_uri__');
    if (ownUri && uri.split('#', 1)[0] !== ownUri.split('#', 1)[0]) delete lookup[uri];
  }
  // Resources keep their declared dialect when a different resource refers to them.
  for (const { value, path: { length } } of walk(schema, false)) {
    if (!value || typeof value !== 'object') continue;
    const inherited = depthDrafts[length - 1] ?? draft;
    const uri = compiledUri(value, '__absolute_uri__');
    const resource = uri?.split('#', 1)[0];
    const declaresDraft = typeof value.$schema === 'string' && resource && lookup[resource] === value;
    const current = declaresDraft ? schemaDraft(value, inherited) : inherited;
    depthDrafts[length] = current;
    dialects.set(value, current);
    if (!resource) continue;
    // A plain $ref can target a 2020-12 dynamic anchor without using dynamic scope.
    const names = current === '2020-12' ? [value.$anchor, value.$dynamicAnchor] : [value.$anchor];
    for (const name of names) {
      if (typeof name !== 'string' || !/^[A-Za-z_][-A-Za-z0-9._:]*$/u.test(name)) continue;
      const key = resource + '#' + name;
      if (Object.hasOwn(lookup, key) && lookup[key] !== value) {
        throw new StructuredIssue('schema-rule', 'Duplicate schema anchor #' + name);
      }
      lookup[key] = value;
    }
  }
  return dialects;
}

// The validator reads some assertions from every dialect. Limit them to the
// vocabulary of the containing schema resource, after it has indexed local pointers.
const recentAssertions = ['dependentRequired', 'dependentSchemas', 'minContains', 'maxContains',
  'unevaluatedProperties', 'unevaluatedItems', 'prefixItems', '$recursiveRef', '$recursiveAnchor'];
const inactiveKeywords = {
  '4': [...recentAssertions, 'const', 'if', 'then', 'else', 'contains', 'propertyNames'],
  '7': recentAssertions,
  '2019-09': ['prefixItems', 'dependencies'],
  '2020-12': ['additionalItems', 'dependencies', '$recursiveRef', '$recursiveAnchor'],
};

// The underlying reader accepts one draft for the whole document. In a mixed
// document express the two legacy rules in terms of modern validation. Pointers
// have already been indexed, so a sibling can still be referenced separately.
function adaptLegacyRules(node, dialect, origins) {
  if (dialect !== '4' && dialect !== '7') return;
  if (typeof node.$ref === 'string') {
    for (const key of Object.keys(node)) if (key !== '$ref') delete node[key];
    return;
  }
  if (dialect !== '4') return;
  for (const [bound, exclusive] of [['minimum', 'exclusiveMinimum'], ['maximum', 'exclusiveMaximum']]) {
    if (node[exclusive] === true && typeof node[bound] === 'number') {
      node[exclusive] = node[bound];
      delete node[bound];
      const exact = origins.get(node);
      origins.set(node, { ...exact, [exclusive]: exact[bound] });
    } else delete node[exclusive];
  }
}

function prepareSchemaRules({ schema, lookup }, draft, dialects, origins) {
  let mixed = false;
  let dynamic = false;
  const pending = [schema];
  const visited = new Set();
  function visitChild(parent, key) {
    // Only rewrite schema positions. Leave literal data such as const and examples intact.
    if (parent[key] === false) parent[key] = falseSubschema;
    else if (parent[key] && typeof parent[key] === 'object') pending.push(parent[key]);
  }
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node) || visited.has(node)) continue;
    visited.add(node);
    const dialect = dialects?.get(node) ?? draft;
    if (dialect !== draft) mixed = true;
    if (dialect === '2020-12' && Object.hasOwn(node, '$dynamicRef')) dynamic = true;
    // Only a schema can introduce a reference. A const, enum or example
    // may contain the same keys as ordinary data.
    for (const key of ['$ref', '$recursiveRef']) {
      if (typeof node[key] !== 'string') continue;
      if (!node[key].startsWith('#')) {
        throw new StructuredIssue('schema-reference', 'This reader uses schemas in the current file. Include referenced definitions under $defs.');
      }
      // Follow local pointers and anchors even when they target extension keywords.
      const target = compiledUri(node, key === '$ref' ? '__absolute_ref__' : '__absolute_recursive_ref__');
      if (target && Object.hasOwn(lookup, target)) visitChild(lookup, target);
    }
    // A pointer can use the dependencies map itself as a schema. Keep a
    // separate map for literal names before filtering any targeted schemas.
    if ((dialect === '4' || dialect === '7') && node.dependencies && typeof node.dependencies === 'object') {
      node.dependencies = { ...node.dependencies };
    }
    for (const [keyword, value] of Object.entries(node)) {
      if (inactiveKeywords[dialect].includes(keyword)) continue;
      if (Array.isArray(value)) {
        if (Object.hasOwn(schemaArrayKeyword, keyword)) for (let i = 0; i < value.length; i++) visitChild(value, i);
      } else if (Object.hasOwn(schemaMapKeyword, keyword) || keyword === 'dependencies') {
        if (value && typeof value === 'object') for (const key of Object.keys(value)) visitChild(value, key);
      } else if (Object.hasOwn(schemaKeyword, keyword)) visitChild(node, keyword);
    }
  }
  if (dynamic) {
    throw new StructuredIssue('schema-dynamic-ref', 'Draft 2020-12 $dynamicRef requires a validator with dynamic reference support.');
  }
  for (const node of visited) {
    const dialect = dialects?.get(node) ?? draft;
    for (const key of inactiveKeywords[dialect]) delete node[key];
    // Dispatch per resource, including when a modern schema refers to a
    // Draft 4 child. An input using our private alias is still an unknown format.
    if (node.format === legacyHostname) delete node.format;
    else if (dialect === '4' && node.format === 'hostname') node.format = legacyHostname;
    if (mixed) adaptLegacyRules(node, dialect, origins);
  }
  return mixed ? '2020-12' : draft;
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
  let indexResources = false;
  for (const { key, path } of walk(schema, false)) {
    if (key === '$anchor' || key === '$dynamicAnchor' || key === '$dynamicRef' || (key === '$schema' && path.length > 1)) {
      indexResources = true;
      break;
    }
  }
  try {
    const declared = schemaDraft(schema);
    const indexed = { schema, lookup: dereference(schema) };
    const dialects = indexResources ? indexLocalAnchors(indexed, declared) : undefined;
    const draft = prepareSchemaRules(indexed, declared, dialects, origins);
    return { draft, ...indexed, origins, schemaApproximate: projected.approximate, approximateRules: projected.changed };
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
    const { valid, errors } = validate(projected.value, compiled.schema, compiled.draft, compiled.lookup, false);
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
