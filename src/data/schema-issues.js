import { formatJson, readPath } from './json.js';
import { legacyHostname } from './schema-formats.js';

const summaryRules = new Set(['properties', 'patternProperties', 'items', 'prefixItems',
  'additionalItems', 'additionalProperties', 'unevaluatedItems', 'unevaluatedProperties', '$ref', '$recursiveRef', 'allOf', 'if']);
const parameterRules = new Set(['format', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']);

function pointerParts(fragment) {
  return fragment.startsWith('#/') ? readPath(decodeURIComponent(fragment.slice(1))) : [];
}

function keywordValue(fragment, { schema, lookup, origins }) {
  const pieces = pointerParts(fragment);
  const keyword = pieces.pop();
  let target = schema;
  for (const piece of pieces) {
    if (!target || typeof target !== 'object') return undefined;
    target = piece === '$ref' && typeof target.$ref === 'string' ? lookup[target.__absolute_ref__ || target.$ref] : target[piece];
  }
  return origins.get(target)?.[keyword];
}

export function schemaIssuePath(value, fragment) {
  return pointerParts(fragment).map((key) => {
    const segment = Array.isArray(value) && /^(0|[1-9]\d*)$/u.test(key) ? Number(key) : key;
    value = value?.[segment];
    return segment;
  });
}

export function schemaIssues(errors, input, compiled) {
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
