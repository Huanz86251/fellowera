import assert from 'node:assert/strict';
import { isIPv4, isIPv6 } from 'node:net';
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

test('checks ASCII hostname labels against the draft of each resource', () => {
  const four = 'http://json-schema.org/draft-04/schema#';
  const seven = 'http://json-schema.org/draft-07/schema#';
  const modern = 'https://json-schema.org/draft/2020-12/schema';
  const check = (name, $schema, inner) => {
    const rule = { format: 'hostname' };
    const child = { [inner === four ? 'id' : '$id']: 'urn:example:host', $schema: inner, ...rule };
    const schema = inner ? { $schema, allOf: [child] } : { $schema, ...rule };
    return validateSchema(JSON.stringify(name), JSON.stringify(schema));
  };
  for (const [draft, inner] of [[four], [seven], [modern], [modern, four], [four, modern]]) {
    const legacy = (inner ?? draft) === four;
    assert.equal(check('mail.Xn--Bcher-kva.example', draft, inner).valid, true);
    assert.equal(check('mail.xn--X.example', draft, inner).valid, legacy);
    assert.equal(check('xn--vek.example', draft, inner).valid, legacy);
    assert.equal(check('bücher.example', draft, inner).valid, false);
    const bad = check('bad..example', draft, inner).errors[0];
    assert.equal(bad.detail, 'hostname');
    assert.equal(bad.error, 'String does not match format "hostname".');
  }
  assert.equal(validateSchema('"xn--X"', '{"not":{"format":"hostname"}}').valid, true);
  assert.equal(validateSchema('"bad..example"', '{"format":"hostname (Draft 4)"}').valid, true);
});

test('rejects padded IPv4 octets in direct and referenced schema rules', () => {
  const addresses = ['0.0.0.0', '192.0.2.7', '255.255.255.255', '192.0.2.007', '192.0.2.256', '192.0.2'];
  for (let position = 0; position < 4; position++) {
    for (const octet of ['00', '07', '099', '10', '100', '249', '255']) {
      addresses.push(['192', '0', '2', '7'].with(position, octet).join('.'));
    }
  }
  for (const address of addresses) {
    assert.equal(validateSchema(JSON.stringify(address), '{"format":"ipv4"}').valid, isIPv4(address), address);
    const mapped = '::ffff:' + address;
    assert.equal(validateSchema(JSON.stringify(mapped), '{"format":"ipv6"}').valid, isIPv6(mapped), mapped);
  }
  const schema = { items: { $ref: '#/$defs/host' }, $defs: { host: { format: 'ipv4' } } };
  const report = validateSchema('["192.0.2.7","192.0.2.007","0.0.0.0"]', JSON.stringify(schema));
  assert.deepEqual(report.errors.map(({ path, detail }) => [path, detail]), [[[1], 'ipv4']]);
});

test('keeps unusual RFC mailboxes valid without inferring a nonportable email assertion', () => {
  const standard = 'reader+notes@example.org';
  const explicit = '{"format":"email"}';
  for (const email of [standard, 'reader@localhost', '"a@b"@example.org', 'a@[192.0.2.1]', 'a@[IPv6:::1]']) {
    assert.equal(validateSchema(JSON.stringify(email), explicit).valid, true, email);
    const source = JSON.stringify([standard, email]);
    const schema = inferSchema(source);
    const { items } = JSON.parse(schema);
    assert.equal(items.type, 'string');
    assert.equal(items.format, email === standard ? 'email' : undefined, email);
    assert.equal(validateSchema(source, schema).valid, true);
  }
  assert.equal(validateSchema('"a..b@example.org"', explicit).valid, false);
});

test('uses the same RFC 3339 separator in explicit and inferred date-time formats', () => {
  const timestamp = (separator) => '2024-02-29' + separator + '23:59:59Z';
  const explicit = JSON.stringify({ items: { $ref: '#/$defs/stamp' }, $defs: { stamp: { format: 'date-time' } } });
  for (const separator of ['T', 't', ' ', '\t', '\r', '\n', '\f', '\v', '\u00a0', '\u2028', '\u2029', '_']) {
    const source = JSON.stringify([timestamp('T'), timestamp(separator)]);
    const schema = inferSchema(source);
    const { items } = JSON.parse(schema);
    assert.equal(items.type, 'string');
    const valid = /^[Tt]$/.test(separator);
    assert.equal(items.format, valid ? 'date-time' : undefined, JSON.stringify(separator));
    assert.equal(validateSchema(source, schema).valid, true);
    const report = validateSchema(source, explicit);
    assert.equal(report.valid, valid, JSON.stringify(separator));
    if (!valid) assert.deepEqual(report.errors.map(({ path, detail }) => [path, detail]), [[[1], 'date-time']]);
  }
  const leap = ['2016-12-31T23:59:60Z', '2016-12-31t18:59:60-05:00', '2016-12-31T23:59:60-05:00'];
  assert.deepEqual(validateSchema(JSON.stringify(leap), explicit).errors.map(error => error.path), [[2]]);
});

test('checks URI syntax with empty paths, relative references and nested format errors', () => {
  const links = { properties: { contact: { format: 'uri' }, notes: { items: { format: 'uri-reference' } } } };
  const source = { contact: 'mailto:?subject=Team%20meeting', notes: ['', './12:30', '?q=12:30', '#topic', '//[::1]:8080/'] };
  const check = record => validateSchema(JSON.stringify(record), JSON.stringify(links));
  assert.equal(check(source).valid, true);
  const report = check({ contact: 'https://example.invalid:abc/', notes: [...source.notes, '12:30'] });
  assert.deepEqual(report.errors.map(({ keyword, detail, path }) => [keyword, detail, path]), [
    ['format', 'uri', ['contact']], ['format', 'uri-reference', ['notes', 5]],
  ]);
  const values = ['https://example.invalid/a', 'https://example.invalid:abc/'];
  assert.equal(JSON.parse(inferSchema(JSON.stringify(values))).items.format, undefined);
  assert.equal(JSON.parse(inferSchema(JSON.stringify([values[0]]))).items.format, 'uri');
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

test('resolves local anchors in their own schema resource regardless of declaration order', () => {
  const outer = { $anchor: 'limit', maximum: 10 };
  const inner = { $id: 'other.json', $defs: { rule: { $anchor: 'limit', maximum: 2 } }, $ref: '#limit' };
  for (const $defs of [{ outer, inner }, { inner, outer }]) {
    const schema = { $id: 'https://example.org/root', $defs, $ref: '#limit' };
    assert.equal(validateSchema('5', JSON.stringify(schema)).valid, true);
    assert.equal(validateSchema('11', JSON.stringify(schema)).valid, false);
    assert.equal(validateSchema('5', JSON.stringify({ ...schema, $ref: '#/$defs/inner' })).valid, false);
    assert.equal(validateSchema('2', JSON.stringify({ ...schema, $ref: '#/$defs/inner' })).valid, true);
  }
  assert.throws(() => validateSchema('2', JSON.stringify({ $defs: { inner }, $ref: '#limit' })), { issue: 'schema-rule' });
});

test('allows a static reference to a local 2020-12 dynamic anchor without enabling dynamic lookup', () => {
  const schema = { type: 'array', items: { $ref: '#entry' }, $defs: { rule: { $dynamicAnchor: 'entry', type: 'string' } } };
  assert.equal(validateSchema('["one"]', JSON.stringify(schema)).valid, true);
  const invalid = validateSchema('["one", 2]', JSON.stringify(schema));
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.errors[0].path, [1]);
  const legacy = { ...schema, $schema: 'http://json-schema.org/draft-07/schema#' };
  assert.throws(() => validateSchema('[2]', JSON.stringify(legacy)), { issue: 'schema-rule' });
  assert.throws(() => validateSchema('[]', JSON.stringify({ ...schema, items: { $dynamicRef: '#entry' } })),
    { issue: 'schema-dynamic-ref' });
});

test('rejects ambiguous anchors within a resource and preserves pointer locations', () => {
  const duplicate = { $defs: { a: { $anchor: 'price' }, b: { $anchor: 'price' } }, $ref: '#price' };
  assert.throws(() => compileSchema(JSON.stringify(duplicate)), { issue: 'schema-rule', message: /Duplicate schema anchor/ });
  const schema = { $ref: '#/$defs/price', $defs: {
    price: { minimum: 2 }, sample: { $dynamicAnchor: '/$defs/price', maximum: 0 },
  } };
  assert.equal(validateSchema('5', JSON.stringify(schema)).valid, true);
  assert.equal(validateSchema('0', JSON.stringify(schema)).valid, false);
});

test('keeps schema assertions local to their declared draft, including in child resources', () => {
  const draft4 = 'http://json-schema.org/draft-04/schema#';
  const draft7 = 'http://json-schema.org/draft-07/schema#';
  const modern = 'https://json-schema.org/draft/2020-12/schema';
  const arrayRule = { prefixItems: [{ type: 'string' }] };
  const check = (data, rule) => validateSchema(data, JSON.stringify(rule)).valid;
  for (const [$schema, child, expected] of [[draft7, modern, false], [modern, draft7, true]]) {
    const embedded = { $id: 'urn:example:part', $schema: child, ...arrayRule };
    assert.equal(check('[1]', { $schema, allOf: [embedded] }), expected);
    assert.equal(check('[1]', { $schema, definitions: { part: embedded }, $ref: '#/definitions/part' }), expected);
  }
  assert.equal(check('[1]', { $schema: draft7, allOf: [arrayRule] }), true);
  assert.equal(check('[1]', { $schema: modern, allOf: [arrayRule] }), false);
  assert.equal(check('{"name":"Sam"}', { $schema: draft7, dependencies: { name: ['id'] } }), false);
  assert.equal(check('{"name":"Sam"}', { $schema: modern, dependencies: { name: ['id'] } }), true);
  assert.equal(check('{"const":5}', { $schema: draft4, properties: { const: { type: 'string' } } }), false);
  assert.equal(check('1', { $schema: draft7, ...arrayRule, $ref: '#/prefixItems/0' }), false);
  assert.equal(check('1', { $schema: draft4, const: 2 }), true);
  assert.equal(check('1', { $schema: draft7, const: 2 }), false);
});

test('preserves literal dependency names when a reference also uses the map as a schema', () => {
  const recent = ['dependentRequired', 'dependentSchemas', 'minContains', 'maxContains', 'unevaluatedProperties',
    'unevaluatedItems', 'prefixItems', '$recursiveRef', '$recursiveAnchor'];
  const older = [...recent, 'const', 'if', 'then', 'else', 'contains', 'propertyNames'];
  const use = { $ref: '#/dependencies' };
  for (const [version, fields] of [['04', older], ['07', recent]]) {
    const $schema = 'http://json-schema.org/draft-' + version + '/schema#';
    for (const field of fields) for (const ref of [{ allOf: [use] }, { definitions: { unused: use } }]) {
      const schema = JSON.stringify({ $schema, ...ref, dependencies: { [field]: ['id'] } });
      assert.equal(validateSchema(JSON.stringify({ [field]: 1 }), schema).valid, false, field);
      assert.equal(validateSchema(JSON.stringify({ [field]: 1, id: 3 }), schema).valid, true, field);
    }
  }
});

test('uses the resource draft for reference siblings and exclusive bounds under a different parent', () => {
  const four = 'http://json-schema.org/draft-04/schema#';
  const seven = 'http://json-schema.org/draft-07/schema#';
  const modern = 'https://json-schema.org/draft/2020-12/schema';
  const check = (value, parent, inner, rule) => {
    const id = inner === four ? 'id' : '$id';
    const child = { [id]: 'urn:example:child', $schema: inner, ...rule };
    return validateSchema(value, JSON.stringify({ $schema: parent, allOf: [child] })).valid;
  };
  const ref = { definitions: { id: { type: 'integer' } }, allOf: [{ $ref: '#/definitions/id', minimum: 2 }] };
  for (const older of [four, seven]) {
    assert.equal(check('1', modern, older, ref), true);
    assert.equal(check('1', older, modern, ref), false);
    assert.equal(check('"1"', modern, older, ref), false);
    assert.equal(check('9007199254740993', modern, older, ref), true);
    assert.throws(() => check('9007199254740993', older, modern, ref), { issue: 'schema-number' });
  }
  for (const [key, value, inside] of [['Minimum', 4, 5], ['Maximum', 6, 5]]) {
    const bound = key.toLowerCase();
    const exclusive = 'exclusive' + key;
    const legacy = { [bound]: value, [exclusive]: true };
    assert.equal(check(String(value), modern, four, legacy), false);
    assert.equal(check(String(inside), modern, four, legacy), true);
    assert.equal(check(String(value), four, modern, { [exclusive]: value }), false);
    assert.equal(check(String(value), modern, four, { ...legacy, [exclusive]: false }), true);
    assert.throws(() => check('9007199254740993', modern, four, legacy), { issue: 'schema-number' });
  }
});

test('skips exact numeric comparisons for inactive schema assertions only', () => {
  const draft4 = 'http://json-schema.org/draft-04/schema#';
  const draft7 = 'http://json-schema.org/draft-07/schema#';
  const exact = '9007199254740993';
  const literal = (draft) => `{"$schema":"${draft}","const":${exact}}`;
  assert.equal(validateSchema(exact, literal(draft4)).valid, true);
  assert.throws(() => validateSchema(exact, literal(draft7)), { issue: 'schema-number' });
  const list = `{"$schema":"${draft7}","contains":{"type":"number"},"minContains":${exact},"prefixItems":[{"maximum":1}]}`;
  assert.equal(validateSchema('[' + exact + ']', list).valid, true);
});

test('distinguishes a failing data path from the false schema that rejected it', () => {
  const doc = { entries: [{ 'unit/price~': 23 }] };
  const path = '#/entries/0/unit~1price~0';
  const fieldRule = '#/properties/entries/items/properties/unit~1price~0';
  for (const [rule, suffix] of [
    [false, ''], [{ allOf: [true, false] }, '/allOf/1'], [{ $ref: '#/$defs/ban' }, '/$ref'],
    [{ if: { type: 'number' }, then: false }, '/then'], [{ if: false, else: false }, '/else'],
    [{ not: true }, '/not'],
  ]) {
    const schema = { $defs: { ban: false }, properties: { entries: { items: { properties: { 'unit/price~': rule } } } } };
    const result = validateSchema(JSON.stringify(doc), JSON.stringify(schema));
    assert.equal(result.valid, false);
    const issue = result.errors.at(-1);
    assert.equal(issue.keywordLocation, fieldRule + suffix);
    assert.equal(issue.instanceLocation, path);
    assert.equal(issue.keyword, suffix === '/not' ? 'not' : 'false');
  }
  const check = (input, rule) => validateSchema(JSON.stringify(input), JSON.stringify(rule));
  const cases = [
    [[1, 2], { prefixItems: [true, false] }, '#/1', '#/prefixItems/1'],
    [[1, 2], { prefixItems: [true], items: false }, '#/1', '#/items'],
    [{ p: 1 }, { patternProperties: { '^p': false } }, '#/p', '#/patternProperties/%5Ep'],
    [{ p: 1 }, { dependentRequired: { p: ['q'] } }, '#', '#/dependentRequired'],
    [{ p: 1 }, { additionalProperties: false }, '#/p', '#/additionalProperties'],
    [{ p: 1 }, { unevaluatedProperties: false }, '#/p', '#/unevaluatedProperties'],
    [{ p: 1 }, { properties: { p: false } }, '#/p', '#/properties/p'],
    [{ p: 1 }, false, '#', '#'],
  ];
  for (const [input, schema, instance, keyword] of cases) {
    const result = check(input, schema);
    assert.deepEqual(result.errors.map(error => [error.instanceLocation, error.keywordLocation]), [[instance, keyword]]);
  }
  for (const anchored of [true, false]) {
    const result = check({ record: { price: 1, code: 'ABC' } }, {
      $schema: 'https://json-schema.org/draft/2019-09/schema', $recursiveAnchor: anchored,
      properties: { record: { $recursiveRef: '#' }, price: false, code: { maxLength: 1 } },
    });
    assert.deepEqual(result.errors.map(e => [e.keyword, e.detail]), [['false', undefined], ['maxLength', '1']]);
    assert.ok(result.errors[0].keywordLocation.endsWith('/properties/price'));
  }
  const literal = { not: false, items: false, properties: { p: false } };
  for (const rule of [{ const: literal }, { enum: [literal] }, { not: false }]) {
    assert.equal(check(literal, rule).valid, true);
  }
});

test('a portable inferred timestamp accepts its own samples across leap-second offsets', () => {
  const schema = '{"items":{"format":"date-time"}}';
  for (const [stamp, portable] of [
    ['2016-12-31T23:59:60Z', true], ['2016-12-31T23:59:60.50-00:00', true],
    ['2016-12-31t18:59:60-05:00', false], ['2017-01-01T05:29:60.01+05:30', false],
    ['2017-01-01T05:29:59+05:30', true],
  ]) {
    const source = JSON.stringify(['2016-12-31T23:59:59Z', stamp]);
    assert.equal(validateSchema(source, schema).valid, true, stamp);
    const { items } = JSON.parse(inferSchema(source));
    assert.equal(items.type, 'string');
    assert.equal(items.format, portable ? 'date-time' : undefined, stamp);
  }
});
