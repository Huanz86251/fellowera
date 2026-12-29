// Consume only pinned fixtures. Do not run scripts from either upstream checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openDocument } from '../../src/data/document.js';
import { convertYamlJson } from '../../src/data/yaml-conversion.js';

async function checkJson(directory) {
  const totals = { valid: 0, invalid: 0 };
  for (const file of await readdir(directory)) {
    // i_* inputs are explicitly implementation-defined.
    if (!/^[yn]_.*\.json$/u.test(file)) continue;
    const bytes = await readFile(join(directory, file));
    const open = () => openDocument(new File([bytes], file), 'json');
    if (file.startsWith('n_')) {
      await assert.rejects(open(), error => ['json-intake-syntax', 'json-intake-encoding', 'json-depth'].includes(error.issue), file);
      totals.invalid++;
    } else {
      const doc = await open();
      const output = await (await doc.export()).text();
      assert.deepEqual(JSON.parse(output), JSON.parse(bytes.toString('utf8')), file);
      totals.valid++;
    }
  }
  console.log('JSONTestSuite file intake and export', totals);
  assert.deepEqual(totals, { valid: 95, invalid: 188 });
}

// The JSON fixtures omit custom tags. FellowEra keeps them as inert wrappers.
function untag(value) {
  if (Array.isArray(value)) return value.map(untag);
  if (value === null || typeof value !== 'object') return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && /^(?:!|tag:)/u.test(keys[0])) return untag(value[keys[0]]);
  return Object.fromEntries(keys.map(key => [key, untag(value[key])]));
}

function checkYaml(directory) {
  const examples = JSON.parse(execFileSync('python3', ['-I', '.github/data-checks/yaml_examples.py', directory], { encoding: 'utf8' }));
  const totals = { compared: 0, invalid: 0, empty: 0, unsupported: 0, nonJsonKeys: 0, extra: 0 };
  const unsupported = new Set(['2LFX', '2XXW', '565N', '6LVF', 'BEC7', 'J7PZ', 'MUS6/05', 'MUS6/06']);
  const extra = new Map([['4ABK', { unquoted: 'separate', 'http://foo.com': null, 'omitted value': null }], ['UKK6/02', '']]);
  for (const [id, { yaml, error, expected }] of Object.entries(examples)) {
    const notices = new Set();
    const convert = () => JSON.parse(convertYamlJson(yaml, 'yaml', notices));
    if (error) {
      assert.throws(convert, err => ['yaml-syntax', 'yaml-unsupported'].includes(err.issue), id);
      totals.invalid++;
    } else if (unsupported.has(id)) {
      // Unsupported directives, binary values and collection tags.
      assert.throws(convert, { issue: 'yaml-unsupported' }, id);
      totals.unsupported++;
    } else if (extra.has(id)) {
      assert.deepEqual(convert(), extra.get(id), id);
      totals.extra++;
    } else if (!expected) {
      assert.throws(convert, { issue: 'yaml-key' }, id);
      totals.nonJsonKeys++;
    } else if (!expected.length) {
      assert.throws(convert, { issue: 'yaml-syntax' }, id);
      totals.empty++;
    } else {
      const result = convert();
      assert.deepEqual(notices.has('tags') ? untag(result) : result, expected.length === 1 ? expected[0] : expected, id);
      totals.compared++;
    }
  }
  console.log('YAML Test Suite document conversion', totals);
  assert.deepEqual(totals, { compared: 266, invalid: 94, empty: 5, unsupported: 8, nonJsonKeys: 27, extra: 2 });
}

await checkJson(process.argv[2]);
checkYaml(process.argv[3]);
