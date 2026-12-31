import { format } from './schema-formats.js';
import { kindOf } from './json.js';
import { numericSchemaType } from './schema-numbers.js';

export const schemaSampleLimit = 1000;
const inferenceEntryLimit = 100_000;
const inferenceFormatUnits = 4_000_000;
const typeOrder = ['object', 'array', 'boolean', 'integer', 'number', 'string', 'null'];

function matchesFormat(candidate, text) {
  // Ajv rejects quoted names and address literals. Its full email check also
  // requires a dotted domain. Keep these RFC mailboxes as strings on export.
  if (candidate === 'email') {
    const domain = text.slice(text.lastIndexOf('@') + 1);
    if (text.startsWith('"') || domain.startsWith('[') || !domain.includes('.')) return false;
  }
  // Fast format readers only recognize a leap second at local 23:59.
  // Keep valid offset representations as strings when exporting a schema.
  if (candidate === 'date-time' && text.slice(17, 19) === '60' && text.slice(11, 16) !== '23:59') return false;
  if (candidate === 'uri' && !/^https?:\/\//iu.test(text)) return false;
  return format[candidate]?.(text);
}

export function inferSchemaSamples(samples) {
  let budget = 1500;
  let entriesRemaining = inferenceEntryLimit;
  let formatUnitsRemaining = inferenceFormatUnits;
  function examine(count) {
    if (count > entriesRemaining) return false;
    entriesRemaining -= count;
    return true;
  }
  function infer(values, depth) {
    if (!values.length || depth >= 16 || budget-- <= 0 || !examine(values.length)) return {};
    const byType = Map.groupBy(values, (value) => kindOf(value) === 'number' ? numericSchemaType(value) : kindOf(value));
    const types = typeOrder.filter((type) => byType.has(type) && (type !== 'integer' || !byType.has('number')));
    const schema = { type: types.length === 1 ? types[0] : types };
    const objects = byType.get('object');
    if (objects) {
      const properties = new Map();
      for (const object of objects) {
        const keys = Object.keys(object);
        if (!examine(keys.length)) {
          // Partial properties could make an observed value invalid.
          properties.clear();
          break;
        }
        for (const key of keys) {
          if (properties.has(key)) properties.get(key).push(object[key]);
          else if (properties.size < 80) properties.set(key, [object[key]]);
        }
      }
      if (properties.size) {
        schema.properties = Object.fromEntries([...properties].map(([key, samples]) => [key, infer(samples, depth + 1)]));
        const required = [...properties].filter(([, samples]) => samples.length === objects.length).map(([key]) => key);
        if (required.length) schema.required = required;
      }
    }
    const arrays = byType.get('array');
    if (arrays) {
      const count = arrays.reduce((total, items) => total + items.length, 0);
      if (count && count <= entriesRemaining) {
        const items = arrays.length === 1 ? arrays[0] : arrays.flat();
        schema.items = infer(items, depth + 1);
      }
    }
    const strings = byType.get('string');
    if (strings?.every((text) => text.length <= 1024)) {
      const units = strings.reduce((total, text) => total + text.length, 0);
      if (units <= formatUnitsRemaining) {
        formatUnitsRemaining -= units;
        const commonFormat = ['date-time', 'date', 'email', 'uri'].find((candidate) =>
          strings.every((text) => matchesFormat(candidate, text)));
        if (commonFormat) schema.format = commonFormat;
      }
    }
    return schema;
  }
  return JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...infer(samples, 0) }, null, 2);
}
