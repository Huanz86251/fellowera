import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDocument } from '../src/data/document.js';
import { kindOf } from '../src/data/json.js';
import { compileSchema, inferSchema, schemaReport, validateSchema } from '../src/data/schema.js';
import { readSchemaSource } from '../src/data/schema-source.js';

async function input(document, ref, scope, check) {
  const { port1, port2 } = new MessageChannel();
  const source = document.schemaSource({ ref, scope, port: port1 });
  const consume = async () => {
    for await (const { rows } of readSchemaSource(port2)) for (const row of rows) check(row);
  };
  await Promise.all([source, consume()]);
}

test('checks all JSONL records and preserves exact physical locations, including an unreadable record', async () => {
  const records = Array.from({ length: 1000 }, (_, index) => JSON.stringify({ id: index, score: index < 961 ? 19 : 97 }));
  records[21] = '{bad line}';
  const document = await openDocument(new File([records.join('\r\n')], 'reading.jsonl'), 'lines');
  const compiled = compileSchema('{"type":"object","properties":{"score":{"maximum":95}}}');
  const report = schemaReport(compiled);
  await input(document, { row: 0, path: [] }, 'all', report.check);
  assert.equal(report.result.valid, false);
  assert.deepEqual([report.result.checked, report.result.failed, report.result.unreadable], [999, 39, 1]);
  assert.deepEqual(report.result.errors.map(({ row }) => row), [21, ...Array.from({ length: 39 }, (_, index) => index + 961)]);
  assert.equal(report.result.errors[0].recordIssue, 'record-syntax');
  assert.deepEqual(report.result.errors.at(-1).path, ['score']);

  const single = schemaReport(compiled);
  await input(document, { row: 0, path: [] }, 'record', single.check);
  assert.deepEqual(single.result, { valid: true, total: 0, checked: 1, failed: 0, unreadable: 0, errors: [] });
});

test('keeps a long malformed JSONL record in the schema report with bounded technical details', async () => {
  const bad = '{"reading":' + '8'.repeat(1_010_000) + 'e}';
  const original = '{"ok":true}\r\n' + bad + '\r\n';
  const document = await openDocument(new File([original], 'readings.jsonl'), 'lines');
  const record = { row: 1, path: [] };
  const report = schemaReport(compileSchema('{"type":"object"}'));
  await input(document, record, 'all', report.check);
  assert.equal(report.result.unreadable, 1);
  assert.deepEqual(report.result.errors.map(({ row, recordIssue }) => [row, recordIssue]), [[1, 'record-syntax']]);

  const view = await document.describe({ ref: record });
  assert.equal(view.raw, bad.slice(0, 64 * 1024));
  assert.equal(view.truncated, true);
  assert(view.message.length <= 1_024);
  const page = await document.page({ ref: { path: [] }, offset: 0, limit: 2 });
  assert.equal(page.rows[1].message, view.message);
  assert.equal(await document.export().text(), original);
});

test('transfers numbers without mistaking an ordinary object for the numeric representation', async () => {
  const source = '{"id":12345678901234567891,"huge":1e400,"small":1e-400,"fraction":12345678901234567891.1,' +
    '"lookalike":{"value":"1e400","isLosslessNumber":true},"quantity":2}';
  const document = await openDocument(new File([source], 'order.json'), 'json');
  const compiled = compileSchema('{"type":"object","properties":{"id":{"type":"integer"},"huge":{"type":"integer"},' +
    '"small":{"type":"number"},"fraction":{"type":"number"},"quantity":{"maximum":3},"lookalike":{"type":"object"}}}');
  const report = schemaReport(compiled);
  await input(document, { path: [] }, 'selection', (row) => {
    assert.equal(kindOf(row.value.id), 'number');
    assert.equal(row.value.huge.value, '1e400');
    assert.equal(kindOf(row.value.lookalike), 'object');
    report.check(row);
  });
  assert.equal(report.result.valid, true);
  assert.equal(validateSchema('0e-400', '{"type":"integer"}').valid, true);
  assert.equal(validateSchema('1e-400', '{"type":"integer"}').valid, false);
  assert.equal(validateSchema('12345678901234567891.1', '{"type":"integer"}').valid, false);
});

test('refuses comparisons that could round at the rule location without rejecting unrelated fields', () => {
  const data = '{"huge":12345678901234567891,"price":10,"items":[{"v":1e400},{"v":1e401}]}';
  assert.equal(validateSchema(data, '{"properties":{"price":{"minimum":5},"huge":{"type":["integer","null"]}}}').valid, true);
  for (const [keyword, value] of [['minimum', '0'], ['maximum', '1e400'], ['exclusiveMinimum', '2'], ['multipleOf', '3'],
    ['const', '12345678901234567890'], ['enum', '[12345678901234567890]']]) {
    const schema = '{"$defs":{"amount":{"' + keyword + '":' + value + '}},"properties":{"huge":{"allOf":[{"$ref":"#/$defs/amount"}]}}}';
    assert.throws(() => validateSchema(data, schema), { issue: 'schema-number', details: { path: ['huge'], keyword } });
  }
  assert.throws(() => validateSchema(data, '{"properties":{"items":{"uniqueItems":true}}}'),
    { issue: 'schema-number', details: { path: ['items', 0, 'v'], keyword: 'uniqueItems' } });
  assert.throws(() => validateSchema(data, '{"properties":{"items":{"items":{"properties":{"v":{"maximum":1}}}}}}'),
    { issue: 'schema-number', details: { path: ['items', 0, 'v'], keyword: 'maximum' } });
  assert.throws(() => validateSchema('123', '{"const":1e400}'),
    { issue: 'schema-number', details: { path: [], keyword: 'const' } });
  assert.equal(validateSchema('12345678901234567891', '{"const":"12345678901234567891"}').valid, false);
  const conditional = '{"if":{"properties":{"price":{"const":11}}},"then":{"properties":{"huge":{"maximum":20}}},' +
    '"else":{"properties":{"price":{"const":10}}}}';
  assert.equal(validateSchema(data, conditional).valid, true);
  assert.throws(() => validateSchema(data.replace('"price":10', '"price":11'), conditional),
    { issue: 'schema-number', details: { path: ['huge'], keyword: 'maximum' } });
});

test('validates and infers a merged record shape from plain JSON larger than one million characters', async () => {
  const records = Array.from({ length: 5000 }, (_, index) => ({
    id: index + 1, price: index % 2 ? 2.5 : null, qty: index % 3 ? 8 : 'unknown',
    text: 'Dispatch inventory status and source identification. '.repeat(5),
    ...(index % 4 ? {} : { optional: 'review' }),
  }));
  const source = JSON.stringify(records, null, 2);
  assert.ok(source.length > 1_000_000);
  const document = await openDocument(new File([source], 'inventory.json'), 'json');
  let shape;
  await input(document, { path: [] }, 'selection', ({ value }) => {
    assert.equal(value.length, 5000);
    shape = inferSchema(source);
  });
  const { items } = JSON.parse(shape);
  assert.equal(items.type, 'object');
  assert.deepEqual(items.properties.price.type, ['number', 'null']);
  assert.deepEqual(items.properties.qty.type, ['integer', 'string']);
  assert.deepEqual(items.required, ['id', 'price', 'qty', 'text']);
  assert.equal(items.properties.id.type, 'integer');
  assert.equal(validateSchema(source, shape).valid, true);
});

test('keeps rare types and optional fields in a complete JSON array draft', () => {
  const items = Array.from({ length: 1001 }, (_, index) =>
    index === 999 ? 'pending' : index);
  const scalar = JSON.stringify(items);
  const scalarSchema = inferSchema(scalar);
  assert.deepEqual(JSON.parse(scalarSchema).items.type, ['integer', 'string']);
  assert.equal(validateSchema(scalar, scalarSchema).valid, true);

  const source = JSON.stringify({ records: items.map((value, index) =>
    index === 999 ? { reading: value } : { reading: value, reviewed: true }) });
  const schema = inferSchema(source);
  const item = JSON.parse(schema).properties.records.items;
  assert.deepEqual(item.required, ['reading']);
  assert.deepEqual(item.properties.reading.type, ['integer', 'string']);
  assert.equal(validateSchema(source, schema).valid, true);
  assert.equal(validateSchema('{"records":[{"reading":false}]}', schema).valid, false);
});

test('leaves an over-budget array unconstrained while retaining sibling rules', () => {
  const source = JSON.stringify({ records: Array.from({ length: 100000 }, (_, index) =>
    index === 99999 ? 'pending' : index), reviewed: true });
  const schema = inferSchema(source);
  assert.deepEqual(JSON.parse(schema).properties, {
    records: { type: 'array' },
    reviewed: { type: 'boolean' },
  });
  assert.equal(validateSchema(source, schema).valid, true);
  assert.equal(validateSchema('{"records":[],"reviewed":1}', schema).valid, false);
});

test('shows leaf problems with exact parameters and an escaped field path', () => {
  const schema = '{"$defs":{"street":{"properties":{"a/b~":{"minLength":2}}}},"required":["missing"],' +
    '"properties":{"shipping":{"$ref":"#/$defs/street"},"role":{"enum":["admin","reader"]},"mail":{"format":"email"},' +
    '"tags":{"uniqueItems":true}},"additionalProperties":false}';
  const source = '{"shipping":{"a/b~":"x"},"role":"wrong","mail":"none","tags":["a","a"],"extra":1}';
  const result = validateSchema(source, schema);
  assert.equal(result.total, 6);
  assert.deepEqual(result.errors.map(({ keyword, path, detail }) => [keyword, path, detail]), [
    ['required', [], '"missing"'],
    ['minLength', ['shipping', 'a/b~'], '2'],
    ['enum', ['role'], '["admin","reader"]'],
    ['format', ['mail'], 'email'],
    ['uniqueItems', ['tags'], '[0], [1]'],
    ['additionalProperties', ['extra'], '"extra"'],
  ]);
  assert.equal(result.errors[1].instanceLocation, '#/shipping/a~1b~0');
  assert.equal(result.errors[1].keywordLocation, '#/properties/shipping/$ref/properties/a~1b~0/minLength');
  assert.equal(result.errors[1].error, 'String is too short (1 < 2).');
});

test('stops an idle schema source when the document cancels the operation', async () => {
  const document = await openDocument(new File(['{"id":1}\n'.repeat(500)], 'queue.jsonl'), 'lines');
  const { port1, port2 } = new MessageChannel();
  const source = document.schemaSource({ scope: 'all', ref: { row: 0, path: [] }, port: port1 });
  const rejected = assert.rejects(source, { name: 'AbortError' });
  const stream = readSchemaSource(port2);
  assert.equal((await stream.next()).value.rows.length, 128);
  document.cancelOperation();
  await rejected;
  await stream.return();
  assert.equal(document.info.total, 500);
});
