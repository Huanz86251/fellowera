import { formatJson, readPath } from './json.js';
import { legacyHostname } from './schema-formats.js';

const summaryRules = new Set(['properties', 'patternProperties', 'items', 'prefixItems',
  'additionalItems', 'additionalProperties', 'unevaluatedItems', 'unevaluatedProperties', '$ref', '$recursiveRef', 'allOf', 'if']);
const parameterRules = new Set(['format', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']);

function pointerParts(fragment) {
  return fragment.startsWith('#/') ? readPath(decodeURIComponent(fragment.slice(1))) : [];
}

// The validator reports the instance pointer for a literal false rule.
// Its equivalent object form retains the schema path. Identity keeps a real
// user-authored { not: true } distinguishable from this internal rule.
export const falseSubschema = Object.freeze({ not: true });

function ruleAt(pieces, { schema, lookup }) {
  let target = schema;
  let recursiveAnchor;
  for (const piece of pieces) {
    if (!target || typeof target !== 'object') return undefined;
    if (target.$recursiveAnchor === true) recursiveAnchor ??= target;
    if (piece === '$ref' && typeof target.$ref === 'string') {
      target = lookup[target.__absolute_ref__ || target.$ref];
    } else if (piece === '$recursiveRef' && target.$recursiveRef === '#') {
      // Without an outer anchor the reader enters the referring schema once
      // with the resource root as its anchor before following the reference.
      if (recursiveAnchor) target = recursiveAnchor;
      else recursiveAnchor = lookup[target.__absolute_recursive_ref__];
    } else target = target[piece];
  }
  return target;
}

function keywordValue(fragment, compiled) {
  const pieces = pointerParts(fragment);
  const keyword = pieces.pop();
  return compiled.origins.get(ruleAt(pieces, compiled))?.[keyword];
}

function restoreKeyword(error, compiled) {
  if (error.keyword === 'dependentRequired') {
    error.keywordLocation = error.keywordLocation.replace(/\/dependantRequired$/u, '/dependentRequired');
  } else if (error.keyword === 'not' && error.keywordLocation.endsWith('/not')) {
    const location = error.keywordLocation.slice(0, -4);
    if (ruleAt(pointerParts(location), compiled) === falseSubschema) {
      error.keyword = 'false';
      error.keywordLocation = location;
      error.error = 'False boolean schema.';
    }
  }
}

export function schemaIssuePath(value, fragment) {
  return pointerParts(fragment).map((key) => {
    const segment = Array.isArray(value) && /^(0|[1-9]\d*)$/u.test(key) ? Number(key) : key;
    value = value?.[segment];
    return segment;
  });
}

export function schemaIssues(errors, input, compiled) {
  for (const error of errors) restoreKeyword(error, compiled);
  const items = [];
  for (let index = 0; index < errors.length; index++) {
    const error = errors[index];
    const next = errors[index + 1];
    const wraps = next && summaryRules.has(error.keyword) &&
      (next.keywordLocation.startsWith(error.keywordLocation + '/') ||
        next.keyword === 'false' && (next.instanceLocation === error.instanceLocation ||
          next.instanceLocation.startsWith(error.instanceLocation + '/')));
    if (wraps) {
      if ((error.keyword === 'additionalProperties' || error.keyword === 'unevaluatedProperties') && next.keyword === 'false') {
        const path = schemaIssuePath(input, next.instanceLocation);
        items.push({ ...error, instanceLocation: next.instanceLocation, path, detail: JSON.stringify(path.at(-1)),
          error: error.error + '\n' + next.error });
        index++;
      }
      continue;
    }
    const path = schemaIssuePath(input, error.instanceLocation);
    let detail;
    if (error.keyword === 'format') error.error = error.error.replace(legacyHostname, 'hostname');
    if (error.keyword === 'required') {
      const name = /^Instance does not have required property "(.*)"\.$/su.exec(error.error)?.[1];
      if (name !== undefined) detail = JSON.stringify(name);
    } else if (error.keyword === 'uniqueItems') {
      const indexes = /^Duplicate items at indexes (\d+) and (\d+)\.$/u.exec(error.error);
      if (indexes) detail = '[' + indexes[1] + '], [' + indexes[2] + ']';
    } else if (parameterRules.has(error.keyword)) {
      const value = keywordValue(error.keywordLocation, compiled);
      if (value !== undefined) detail = error.keyword === 'format' && typeof value === 'string' ? value : formatJson(value);
    }
    items.push({ ...error, path, detail });
  }
  return items;
}
