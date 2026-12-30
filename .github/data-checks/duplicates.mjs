import assert from 'node:assert/strict';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { formatJson, parseDocumentJson, parseJson } from '../../src/data/json.js';
import { convertYamlJson } from '../../src/data/yaml-conversion.js';

for (const { source, conflict, last } of await json(stdin)) {
  const { duplicateKeys, value } = parseDocumentJson(source);
  assert.equal(duplicateKeys?.count ?? 0, Number(conflict), source);
  assert.equal(formatJson(value.slot), last, source);
  if (conflict) {
    assert.equal(duplicateKeys.key, 'slot', source);
    assert.throws(() => parseJson(source), /Duplicate key/u, source);
    assert.throws(() => convertYamlJson(source, 'json'), { issue: 'yaml-key' }, source);
  } else {
    assert.equal(formatJson(parseJson(source).slot), last, source);
    const roundTrip = convertYamlJson(convertYamlJson(source, 'json'), 'yaml');
    assert.deepEqual(JSON.parse(roundTrip), { slot: JSON.parse(last) }, source);
  }
}
