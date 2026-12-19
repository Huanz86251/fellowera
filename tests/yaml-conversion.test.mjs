import assert from 'node:assert/strict';
import test from 'node:test';
import { parse as readYaml } from 'yaml';
import { openDocument } from '../src/data/document.js';
import { convertYamlJson } from '../src/data/yaml-conversion.js';

const yaml = (json) => convertYamlJson(json, 'json');
const json = (yaml) => convertYamlJson(yaml, 'yaml');

test('YAML 1.2 core data keeps dates, quoted IDs and multiline values while expanding references', () => {
  const text = '\uFEFF# station\nsite: &pier\n  id: "0042"\n  date: 2026-12-19\n  open: yes\n  staffed: true\n' +
    '  note: |\n    West gate\n    Open at 07:00\ncopy: *pier\nlocations: [東京, "القاهرة", null, false]\n';
  const site = { id: '0042', date: '2026-12-19', open: 'yes', staffed: true, note: 'West gate\nOpen at 07:00\n' };
  assert.deepEqual(JSON.parse(json(text)), { site, copy: site, locations: ['東京', 'القاهرة', null, false] });
  assert.deepEqual(readYaml(yaml(json(text))), JSON.parse(json(text)));
});

test('numbers never pass through a rounded JS value, even in scientific notation', () => {
  const exact = ['9007199254740993123', '0.12345678901234567890120', '-0', '-1.000e-300', '1E+700'];
  const output = yaml('[' + exact.join(',') + ']');
  assert.deepEqual(output.trimEnd().split('\n'), exact.map(n => '- ' + n));
  assert.deepEqual(json(output).trim().slice(1, -1).split(',').map(n => n.trim()), exact);
  assert.equal(json('[-.7, +.3, 7., 01, 00.020, 0xFFFFFFFFFFFFFFFF, 0o71]').replace(/\s/gu, ''),
    '[-0.7,0.3,7.0,1,0.020,18446744073709551615,57]');
});

test('YAML output keeps tricky keys and values as text without invoking special JS properties', () => {
  const obj = { ['__proto__']: { id: 1 }, isLosslessNumber: true, value: '2', constructor: 'test',
    yes: 'off', '12': '000', false: 'true', '<<': 'merge', null: 'null', '\n': 'empty', '': '', nested: [{}],
    'odd:#': '\u0000\t\r\n\u007f\u0085\u009f\u2028\u2029\ufffe\uffff', ['x'.repeat(1040)]: '🦉' };
  const generated = yaml(JSON.stringify(obj));
  assert.doesNotMatch(generated, /[\u007f-\u009f\ufffe\uffff]/u);
  assert.deepEqual(readYaml(generated), obj);
  assert.deepEqual(JSON.parse(json(generated)), obj);
  for (const value of [false, null, true, '4e0', 'null', [], {}]) {
    assert.deepEqual(JSON.parse(json(yaml(JSON.stringify(value)))), value);
  }
});

test('syntax and conflicting or non-string keys are reported at a useful source position', () => {
  for (const [convert, source, issue, line] of [
    [json, 'x: a\nx: a', 'yaml-key', 2],
    [json, 'x: ok\n- true', 'yaml-syntax', 2],
    [json, 'x: ok\n1: number', 'yaml-key', 2],
    [json, 'true: boolean', 'yaml-key', 1],
    [json, '? [1, 2]\n: value', 'yaml-key', 1],
    [yaml, '{"foo": 1,\n "foo": 2}', 'yaml-key', 2],
    [yaml, '{"foo": 1,\n}', 'json-syntax', 2],
  ]) {
    assert.throws(() => convert(source), error => error.issue === issue &&
      error.details.line === line && error.details.column > 0 && error.details.offset >= 0, source);
  }
});

test('unsupported data cannot be silently reinterpreted', () => {
  for (const source of ['a: !custom x', '!!timestamp 2020-01-01', 'x: 1\n---\nx: 2',
    '%YAML 1.1\n---\nfeature: off', 'base: &a {x: 1}\nx: {<<: *a}']) {
    assert.throws(() => json(source), { issue: 'yaml-unsupported' });
  }
  for (const source of ['-.Inf', '.NaN', '+.inf']) assert.throws(() => json(source), { issue: 'yaml-number' });
  for (const source of ['a: *missing', 'a: &self [*self]']) assert.throws(() => json(source), { issue: 'yaml-alias' });
  assert.throws(() => yaml('"\\uD800"'), { issue: 'export-unpaired-surrogate' });
});

test('size, expansion and depth limits stop conversion rather than truncate content', () => {
  const aliases = ['v0: &v0 [0, 1]'];
  for (let i = 1; i < 22; i++) aliases.push('v' + i + ': &v' + i + ' [*v' + (i - 1) + ', *v' + (i - 1) + ']');
  assert.throws(() => json(aliases.join('\n')), { issue: 'export-size' });
  assert.throws(() => json('x: ' + '私'.repeat(700_000)), { issue: 'export-size' });
  assert.throws(() => json('[' + '1,'.repeat(100_002) + ']'), { issue: 'export-size' });
  assert.throws(() => json('x: &x ' + 'a'.repeat(100_000) + '\nlist: [' + '*x, '.repeat(100) + ']'), { issue: 'export-size' });
  assert.equal(JSON.parse(json('x: "' + '1,'.repeat(100_002) + '"')).x.length, 200_004);
  for (const convert of [json, yaml]) {
    assert.throws(() => convert('['.repeat(102) + ']'.repeat(102)), { issue: 'export-size' });
  }
});

test('reader exports the current object or selection and can save an individual JSONL record as YAML', async () => {
  const doc = await openDocument(new File(['{"order":{"id":9007199254740993},"cost":3.500}'], 'orders.json'), 'json');
  const file = await doc.convert({ format: 'yaml', scope: 'file' });
  assert.equal(file.blob.type, 'application/yaml');
  assert.equal(await file.blob.text(), 'order:\n  id: 9007199254740993\ncost: 3.500\n');
  const selection = await doc.convert({ format: 'yaml', scope: 'selection', ref: { path: ['order'] } });
  assert.equal(await selection.blob.text(), 'id: 9007199254740993\n');
  const lines = await openDocument(new File(['{"n":3}\n{"n":4}\n'], 'orders.jsonl'), 'lines');
  const row = await lines.convert({ format: 'yaml', scope: 'selection', ref: { row: 1, path: [] } });
  assert.deepEqual(readYaml(await row.blob.text()), { n: 4 });
  await assert.rejects(() => lines.convert({ format: 'yaml', scope: 'file' }), { issue: 'export-selection' });
});
