import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { atPath, canonicalPath, jsonPointer, pathLabel, readPath } from '../../src/data/json.js';
import { convertYamlJson } from '../../src/data/yaml-conversion.js';

const field = fc.array(fc.oneof(
  fc.string({ unit: 'binary', maxLength: 6 }),
  fc.constantFrom('/', '~1', '~0', '.', '[0]', '"', '\\', ' ', '001', '\r\n', 'false', 'نص', '文', '🧪'),
), { maxLength: 6 }).map(parts => parts.join(''));

test('JSON to YAML and back preserves escaped keys, literal strings and exact number tokens', () => {
  // Escaping a control character can push a quoted key past YAML's 1024-character limit.
  const longKey = fc.tuple(fc.integer({ min: 1010, max: 1025 }), fc.constantFrom('\u2028', '\u0085', '\u007f', '\uffff'))
    .map(([size, control]) => 'a'.repeat(size) + control);
  const number = fc.tuple(fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n }),
    fc.constantFrom('', '.0010', '.123456789012345678900'), fc.constantFrom('', 'E+700', 'e-315'));
  fc.assert(fc.property(fc.oneof(field, longKey), field, number, (key, text, parts) => {
    const token = parts.join('');
    const source = `{${JSON.stringify(key)}:[${JSON.stringify(text)},${token}]}`;
    const yaml = convertYamlJson(source, 'json');
    const json = convertYamlJson(yaml, 'yaml');
    const actual = JSON.parse(json, (_, value, context) => typeof value === 'number' ? { token: context.source } : value);
    assert.deepEqual(actual, { [key]: [text, { token }] });
  }));
});

test('copied JSON paths and pointers resolve to the same nested field or array element', () => {
  const segment = fc.oneof(field, fc.integer({ min: 0, max: 8 }));
  fc.assert(fc.property(fc.array(segment, { minLength: 1, maxLength: 10 }), path => {
    const target = { reading: '0042' };
    const data = path.reduceRight((child, key) =>
      typeof key === 'string' ? { [key]: child } : [...Array(key).fill(null), child], target);
    for (const copied of [pathLabel(path), jsonPointer(path)]) {
      const resolved = canonicalPath(data, readPath(copied));
      assert.deepEqual(resolved, path);
      assert.equal(atPath(data, resolved), target);
    }
  }));
});
