import assert from 'node:assert/strict';
import test from 'node:test';
import { openDocument } from '../src/data/document.js';
import { readFormatterPreview } from '../src/data/formatter-preview.js';
import { limits } from '../src/data/json.js';
import { Workbook } from '../src/spreadsheet/book.js';

const file = (contents, name) => new File([contents], name);
const exactText = async (blob) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer());
const recordQuery = { term: '', scope: 'all', path: '', op: 'exists', issue: 'any', caseSensitive: false, value: '' };

test('exports the sorted JSON array matches with exact tokens and late-row fields', async () => {
  const first = '{"gate":"keep","name":"same","rank":90071992547409931284,"details ":{"a/b~ ":"0007"},"details":{"a/b~":"decoy"}}';
  const last = '{"gate":"keep","name":"same","rank":90071992547409931285,"details ":{"a/b~ ":"0008"},"details":{"a/b~":"decoy"},' +
    '"late":[-0,3.1400e-4,{"":1e+400,"__proto__":{"read":true},"constructor":"field"}]}';
  const skip = '{"gate":"skip","name":"same","rank":1e+400,"outside":true}';
  const source = '[' + [first, ...Array(175).fill(skip), last].join(',') + ']';
  const doc = await openDocument(file(source, 'late.json'), 'json');
  const recordRef = { path: [] };
  const orderToken = 'visible-rank';
  assert.equal((await doc.scan({ ...recordQuery, recordRef, rules: [{ path: 'gate', op: 'equals', value: 'keep' }] })).total, 2);
  await doc.order({ ref: recordRef, path: 'rank', desc: true, filtered: true, token: orderToken });
  const page = await doc.page({ ref: recordRef, offset: 0, limit: 10, records: true, filtered: true, orderToken });
  assert.deepEqual(page.rows.map(({ ref }) => ref.path), [[176], [0]]);
  const results = { scope: 'results', recordRef, ref: { path: [176, 'late'] }, orderToken };
  for (const [format, expected] of [['compact', '[' + last + ',' + first + ']\n'], ['jsonl', last + '\n' + first + '\n']]) {
    const out = await doc.convert({ ...results, format });
    assert.deepEqual([out.written, out.skipped, await out.blob.text()], [2, 0, expected]);
  }
  const pretty = await doc.convert({ ...results, format: 'pretty', indent: 'tab' });
  const text = await pretty.blob.text();
  assert.deepEqual([pretty.written, pretty.skipped], [2, 0]);
  assert.match(text, /^\[\n\t\{\n\t\t"gate": "keep",/u);
  assert.deepEqual(text.match(/9007199254740993128[45]|-0|3\.1400e-4|1e\+400/gu),
    ['90071992547409931285', '-0', '3.1400e-4', '1e+400', '90071992547409931284']);
  assert.equal((await (await doc.convert({ ...results, format: 'csv' })).blob.text()).split('\r\n')[0],
    'gate,name,rank,details ,details,late');
  const fields = ['rank', '/details /a~1b~0 ', '/details/a~1b~0'];
  for (const format of ['csv', 'xlsx']) {
    const out = await doc.convert({ ...results, format, fields });
    const { book, info } = await Workbook.open(file(out.blob, 'results.' + format));
    assert.deepEqual([out.written, out.skipped, info.width, info.height], [2, 0, 3, 3]);
    assert.deepEqual([0, 1, 2].map((row) => fields.map((_, col) => book.get(row, col).raw)), [
      fields, ['90071992547409931285', '0008', 'decoy'], ['90071992547409931284', '0007', 'decoy'],
    ]);
  }
  const natural = await doc.convert({ ...results, orderToken: undefined, format: 'jsonl' });
  assert.equal(await natural.blob.text(), first + '\n' + last + '\n');
  assert.equal(await exactText(doc.export()), source);
});

test('exports zero matches with headers from the chosen nested array', async () => {
  const source = '{"group.data":[{"rows ":[{"name":"first","lateA":1},{"name":"second","lateB":2}]}],' +
    '"group":{"data":[{"rows ":[{"other":"sibling"}]}]},"outside":true}';
  const doc = await openDocument(file(source, 'nested.json'), 'json');
  const recordRef = { path: ['group.data', 0, 'rows '] };
  const orderToken = 'empty-name';
  assert.equal((await doc.scan({ ...recordQuery, recordRef, rules: [{ path: 'name', op: 'equals', value: 'missing' }] })).total, 0);
  await doc.order({ ref: recordRef, path: 'name', desc: true, filtered: true, token: orderToken });
  const results = { scope: 'results', recordRef: { path: ['group.data', '0', 'rows '] }, ref: null, orderToken };
  for (const [format, expected] of [['pretty', '[]\n'], ['compact', '[]\n'], ['jsonl', '']]) {
    const out = await doc.convert({ ...results, format });
    assert.deepEqual([out.written, out.skipped, await out.blob.text()], [0, 0, expected]);
  }
  const progress = [];
  const csv = await doc.convert({ ...results, format: 'csv' }, (update) => progress.push(update));
  assert.equal(await exactText(csv.blob), '\uFEFFname,lateA,lateB\r\n');
  assert.deepEqual(progress.at(0), { phase: 'discover-columns', scanned: 0, total: 2 });
  assert.deepEqual(progress.at(-1), { phase: 'export', scanned: 0, total: 0 });
  const xlsx = await doc.convert({ ...results, format: 'xlsx' });
  const { book, info } = await Workbook.open(file(xlsx.blob, 'empty.xlsx'));
  assert.deepEqual([csv.written, xlsx.written, info.width, info.height], [0, 0, 3, 1]);
  assert.deepEqual([0, 1, 2].map((col) => book.get(0, col).raw), ['name', 'lateA', 'lateB']);
  const explicit = await doc.convert({ ...results, format: 'csv', fields: ['lateB'] });
  assert.equal(await explicit.blob.text(), 'lateB\r\n');
  assert.equal(await exactText(doc.export()), source);
});

test('refuses native JSON result exports without current scoped results and the requested order', async () => {
  const source = '{"a.b":[{"name":"first"},{"name":"second"}],"a":{"b":[{"name":"other"},{"name":"different"}]}}';
  const doc = await openDocument(file(source, 'siblings.json'), 'json');
  const recordRef = { path: ['a.b'] };
  const sibling = { path: ['a', 'b'] };
  const results = { scope: 'results', recordRef, format: 'jsonl' };
  const filter = { ...recordQuery, recordRef, rules: [{ path: 'name', op: 'exists' }] };
  const issue = { issue: 'batch-filter' };
  await assert.rejects(doc.convert(results), issue);
  await doc.scan(filter);
  for (const ref of [undefined, sibling, { path: ['a.b', 0] }, { path: ['a.b'], row: 0 }]) {
    await assert.rejects(doc.convert({ ...results, recordRef: ref }), issue);
  }
  await doc.order({ ref: recordRef, path: 'name', token: 'unfiltered', filtered: false });
  await assert.rejects(doc.convert({ ...results, orderToken: 'unfiltered' }), issue);
  await doc.order({ ref: sibling, path: 'name', token: 'sibling', filtered: true });
  await assert.rejects(doc.convert({ ...results, orderToken: 'sibling' }), issue);
  await doc.order({ ref: recordRef, path: 'name', token: 'old', filtered: true });
  const nextOrder = doc.order({ ref: recordRef, path: 'name', desc: true, token: 'new', filtered: true });
  await assert.rejects(doc.convert({ ...results, orderToken: 'old' }), issue);
  await nextOrder;
  assert.equal((await doc.convert({ ...results, orderToken: 'new' })).written, 2);

  let pendingCheck;
  await doc.scan({ ...filter, recordRef: sibling }, () => {
    pendingCheck ??= assert.rejects(doc.convert(results), issue);
  });
  await pendingCheck;
  await assert.rejects(doc.convert(results), issue);
  await doc.scan(filter);
  await assert.rejects(doc.convert({ ...results, orderToken: 'new' }), issue);
  await doc.scan(recordQuery);
  await assert.rejects(doc.convert(results), issue);
  await doc.scan(filter);
  await doc.edit({ ref: { path: ['a.b', 0, 'name'] }, edit: { action: 'set', text: '"edited"' } });
  await assert.rejects(doc.convert(results), issue);
  await doc.scan(filter);
  doc.cancelSearch({ clear: true });
  await assert.rejects(doc.convert(results), issue);
});

test('refuses JSONL conversion with an outdated order or an order for a different scope', async () => {
  const physical = ['{"rank":3}', '{"rank":1}', '{"rank":', '{"rank":2}'];
  const source = '\uFEFF' + physical.join('\r\n');
  const doc = await openDocument(file(source, 'readings.jsonl'), 'lines');
  const issue = { issue: 'export-order-stale' };
  const convert = (scope, orderToken) => doc.convert({ scope, orderToken, format: 'jsonl' });
  async function expectRanks(scope, orderToken, ranks) {
    const result = await convert(scope, orderToken);
    assert.equal(await result.blob.text(), ranks.map((rank) => JSON.stringify({ rank }) + '\n').join(''));
    assert.deepEqual([result.written, result.skipped], [3, 1]);
  }

  await assert.rejects(convert('file', 'missing'), issue);
  assert.equal((await doc.scan(recordQuery)).available, 4);
  await doc.order({ path: 'rank', token: 'file' });
  await expectRanks('file', 'file', [1, 2, 3]);
  await assert.rejects(convert('results', 'file'), issue);

  await doc.order({ path: 'rank', token: 'matches', filtered: true });
  await expectRanks('results', 'matches', [1, 2, 3]);
  await assert.rejects(convert('file', 'matches'), issue);
  await assert.rejects(doc.order({ path: '/rank~2', token: 'failed', filtered: true }), { issue: 'path-pointer' });
  await assert.rejects(convert('results', 'failed'), issue);
  await assert.rejects(convert('results', 'matches'), issue);
  await expectRanks('results', undefined, [3, 1, 2]);

  await doc.order({ path: 'rank', token: 'new', filtered: true, desc: true });
  await expectRanks('results', 'new', [3, 2, 1]);
  doc.cancelOrder();
  await assert.rejects(convert('results', 'new'), issue);
  await expectRanks('file', undefined, [3, 1, 2]);
  assert.equal(await exactText(doc.export()), source);
});

test('uses the confirmed root JSON record order in whole-file CSV and XLSX conversions', async () => {
  const records = [
    '{"id":"00017","score":3}',
    '{"id":"00042","score":90071992547409931284}',
    '{"id":"00061","score":90071992547409931283}',
    '{"id":"00084","score":90071992547409931284}',
    '{"id":"00091"}',
  ];
  const source = '\uFEFF[\r\n ' + records.join(',\r\n ') + '\r\n]\r\n';
  const doc = await openDocument(file(source, 'warehouse.json'), 'json');
  const ref = { path: [] };
  const orderToken = 'confirmed-root';
  await doc.order({ ref, path: 'score', desc: true, token: orderToken });
  const table = await doc.page({ ref, orderToken, offset: 0, limit: 10, records: true });
  assert.deepEqual(table.rows.map(({ key }) => key), [1, 3, 2, 0, 4]);
  const fields = ['id', 'score'];
  const expected = [
    fields,
    ['00042', '90071992547409931284'],
    ['00084', '90071992547409931284'],
    ['00061', '90071992547409931283'],
    ['00017', '3'],
    ['00091', ''],
  ];
  for (const format of ['csv', 'xlsx']) {
    const result = await doc.convert({ scope: 'file', format, fields, orderToken });
    const { book, info } = await Workbook.open(file(result.blob, 'warehouse.' + format));
    assert.deepEqual([result.written, result.skipped, info.width, info.height], [5, 0, 2, 6]);
    assert.deepEqual(expected.map((_, row) => fields.map((__, col) => book.get(row, col)?.raw ?? '')), expected);
  }
  const formatted = await doc.convert({ scope: 'file', format: 'compact', orderToken });
  assert.equal(await formatted.blob.text(), '[' + records.join(',') + ']\n');
  assert.equal(await exactText(doc.export()), source);
});

test('checks order lifetime and the exact file or results scope for JSON and JSONL', async () => {
  const root = { path: [] };
  const lines = ['{"rank":2}', '{"rank":4}', '{"rank":1}'];
  const issue = { issue: 'export-order-stale' };
  for (const mode of ['json', 'lines']) {
    const json = mode === 'json';
    const input = json ? file('[' + lines.join(',') + ']', 'ranks.json') : file(lines.join('\n'), 'ranks.jsonl');
    const doc = await openDocument(input, mode);
    const convert = (document, orderToken) => document.convert({ scope: 'file', format: 'csv', fields: ['rank'], orderToken });
    const order = { ref: root, path: 'rank', desc: true };
    const first = await doc.order(order);
    const next = doc.order({ ...order, desc: false });
    await assert.rejects(convert(doc, first.token), issue);
    const second = await next;
    assert.equal(await (await convert(doc, second.token)).blob.text(), 'rank\r\n1\r\n2\r\n4\r\n');

    await doc.scan({ ...recordQuery, recordRef: json ? root : undefined, rules: [{ path: 'rank', op: 'exists' }] });
    const filtered = await doc.order({ ...order, filtered: true });
    assert.equal(filtered.count, 3);
    await assert.rejects(convert(doc, filtered.token), issue);
    assert.equal(await (await convert(doc)).blob.text(), 'rank\r\n2\r\n4\r\n1\r\n');

    const beforeEdit = await doc.order(order);
    const ref = json ? { path: [0, 'rank'] } : { row: 0, path: ['rank'] };
    await doc.edit({ ref, edit: { action: 'set', text: '7' }, expectedRevision: 0 });
    await assert.rejects(convert(doc, beforeEdit.token), issue);
    const modified = await doc.order(order);
    assert.equal(await (await convert(doc, modified.token)).blob.text(), 'rank\r\n7\r\n4\r\n1\r\n');
    doc.undo();
    await assert.rejects(convert(doc, modified.token), issue);

    const beforeReopen = await doc.order(order);
    const reopened = await openDocument(input, mode);
    await reopened.restoreRecovery(doc.recovery().checkpoint);
    await assert.rejects(convert(reopened, beforeReopen.token), issue);
    const resumed = await reopened.order(order);
    assert.notEqual(resumed.token, beforeReopen.token);
    await assert.rejects(convert(reopened, beforeReopen.token), issue);
    assert.equal(await (await convert(reopened, resumed.token)).blob.text(), 'rank\r\n4\r\n2\r\n1\r\n');
    doc.cancelOrder();
    await assert.rejects(convert(doc, beforeReopen.token), issue);
  }
});

test('does not apply a nested record order to an outer array of equal length', async () => {
  const source = '[{"id":"outer-first","rows":[{"rank":1},{"rank":2}]},{"id":"outer-second"}]';
  const doc = await openDocument(file(source, 'nested.json'), 'json');
  const ref = { path: [0, 'rows'] };
  const token = 'confirmed-nested';
  await doc.order({ ref, path: 'rank', desc: true, token });
  const page = await doc.page({ ref, orderToken: token, records: true, offset: 0, limit: 2 });
  assert.deepEqual(page.rows.map(({ key }) => key), [1, 0]);

  const whole = { scope: 'file', format: 'csv', fields: ['id'] };
  await assert.rejects(doc.convert({ ...whole, orderToken: token }), { issue: 'export-order-stale' });
  assert.equal(await (await doc.convert(whole)).blob.text(), 'id\r\nouter-first\r\nouter-second\r\n');
  const selected = await doc.convert({ scope: 'selection', ref, format: 'jsonl' });
  assert.equal(await selected.blob.text(), '{"rank":1}\n{"rank":2}\n');
  assert.equal(await exactText(doc.export()), source);
});

test('exports all top-level fields including fields after the table-view sample', async () => {
  const ordinary = { id: '0010', name: 'FellowEra', status: 'ready', stock: 4, active: true, supplier: { code: 7 } };
  const source = Array.from({ length: 120 }, (_, index) => index === 119 ? { ...ordinary, optional: 'late' } : ordinary);
  const doc = await openDocument(file(JSON.stringify(source), 'inventory.json'), 'json');
  assert.deepEqual((await doc.catalog()).defaults.map(({ label }) => label), Object.keys(ordinary).slice(0, 5));
  for (const format of ['csv', 'xlsx']) {
    const { blob, written } = await doc.convert({ scope: 'file', format });
    const { book, info } = await Workbook.open(file(blob, 'inventory.' + format));
    assert.equal(written, 120);
    assert.deepEqual([info.height, info.width], [121, 7]);
    assert.deepEqual(Array.from({ length: info.width }, (_, index) => book.get(0, index).raw), [...Object.keys(ordinary), 'optional']);
    assert.equal(book.get(1, 5).raw, '{"code":7}');
    assert.equal(book.get(1, 6)?.raw ?? '', '');
    assert.equal(book.get(120, 6).raw, 'late');
  }
});

test('keeps the generated empty-field heading distinct in CSV and XLSX', async () => {
  const fields = { id: '0012', '': 'empty field', '""': 'literal quotes', '""_2': 'authored suffix' };
  const record = JSON.stringify(fields);
  const sources = [file(record + '\r\n', 'quotes.jsonl'), file('[' + record + ']', 'quotes.json')];
  const expected = [['id', '""_3', '""', '""_2'], Object.values(fields)];
  for (const source of sources) {
    const doc = await openDocument(source, 'auto');
    for (const format of ['csv', 'xlsx']) {
      const { blob } = await doc.convert({ scope: 'file', format });
      const { book, info } = await Workbook.open(file(blob, 'quotes.' + format));
      assert.deepEqual([info.height, info.width], [2, 4]);
      assert.deepEqual(expected.map((cells, row) => cells.map((_, col) => book.get(row, col).raw)), expected);
    }
    assert.equal(await exactText(doc.export()), await exactText(source));
  }
});

test('keeps protected CSV headings distinct from authored apostrophes and reserved suffixes', async () => {
  const fields = { id: '00017', '+Tax': 'fee', "'+Tax": 'note', "'+TAX_2": 'authored suffix', '+Tax_3': 'other fee',
    "'=Cost, net": 'quote', '=Cost, net': 'charge', Notes: 'São Paulo\r\n"North"\tbranch' };
  const record = JSON.stringify(fields);
  const csvLabels = ['id', "'+Tax_4", "'+Tax", "'+TAX_2", "'+Tax_3", "'=Cost, net", "'=Cost, net_2", 'Notes'];
  for (const source of [file(record + '\r\n', 'orders.jsonl'), file('[' + record + ']', 'orders.json')]) {
    const doc = await openDocument(source, 'auto');
    for (const format of ['csv', 'xlsx']) {
      const { blob } = await doc.convert({ scope: 'file', format });
      const { book, info } = await Workbook.open(file(blob, 'orders.' + format));
      const row = index => Object.keys(fields).map((_, col) => book.get(index, col).raw);
      assert.deepEqual(row(0), format === 'csv' ? csvLabels : Object.keys(fields));
      assert.deepEqual(row(1), Object.values(fields));
      if (format === 'csv') assert.equal(info.header, true);
    }
    const explicit = await doc.convert({ scope: 'file', format: 'csv', fields: ['/+Tax', "/'+Tax"] });
    assert.equal(await explicit.blob.text(), "/+Tax,/'+Tax\r\nfee,note\r\n");
    assert.equal(await exactText(doc.export()), await exactText(source));
  }
});

test('inferred CSV and XLSX object fields do not copy array elements from mixed records', async () => {
  const object = '{"0":"north","1":"south","Value":"field"}';
  const array = '["east","west"]';
  for (const source of [file('[' + object + ',' + array + ']', 'mixed.json'), file(object + '\n' + array, 'mixed.jsonl')]) {
    const doc = await openDocument(source, 'auto');
    for (const format of ['csv', 'xlsx']) {
      const { blob } = await doc.convert({ scope: 'file', format });
      const { book } = await Workbook.open(file(blob, 'mixed.' + format));
      const row = index => [0, 1, 2, 3].map(col => book.get(index, col)?.raw ?? '');
      assert.deepEqual(row(0), ['0', '1', 'Value', 'Value_2']);
      assert.deepEqual(row(1), ['north', 'south', 'field', '']);
      assert.deepEqual(row(2), ['', '', '', array]);
    }
    const projected = await doc.convert({ scope: 'file', format: 'csv', fields: ['$[0]', '$[1]'] });
    assert.equal((await projected.blob.text()).split('\r\n')[2], 'east,west');
  }
});

test('requires explicit fields when automatic export would exceed 32 columns', async () => {
  const wide = Array.from({ length: 32 }, (_, index) => [String.fromCharCode(65 + index % 26) + index, index]);
  const atLimit = await openDocument(file(JSON.stringify(Object.fromEntries(wide)), 'exact.json'), 'json');
  const fit = await atLimit.convert({ scope: 'file', format: 'csv' });
  assert.equal((await fit.blob.text()).split('\r\n')[0].split(',').length, 32);
  const doc = await openDocument(file(JSON.stringify(Object.fromEntries(wide)) + '\nfalse\n', 'mixed.jsonl'), 'lines');
  for (const format of ['csv', 'xlsx']) {
    await assert.rejects(doc.convert({ scope: 'file', format }), { issue: 'export-columns-limit' });
    const projected = await doc.convert({ scope: 'file', format, fields: ['A0', '$'] });
    const { book, info } = await Workbook.open(file(projected.blob, 'projection.' + format));
    assert.deepEqual([info.height, info.width], [3, 2]);
    assert.equal(book.get(1, 1).raw, JSON.stringify(Object.fromEntries(wide)));
  }
});

test('an original-format JSON edit preserves mixed inline layout, CRLF, BOM and exact numbers', async () => {
  const source = '\uFEFF{\r\n  "version": 3,\r\n  "metadata": {"code": 9007199254740993125, "text": "\\u0061, : [text]"},\r\n' +
    '  "items": [1, -0.001e+77, "c"]\r\n}\r\n';
  const doc = await openDocument(file(source, 'config.json'), 'json');
  await doc.edit({ ref: { path: ['version'] }, edit: { action: 'set', text: '4' } });
  assert.equal(await exactText(doc.export()), source.replace('"version": 3', '"version": 4'));
  doc.undo();
  assert.equal(await exactText(doc.export()), source);
  doc.redo();
  assert.equal(await exactText(doc.export()), source.replace('"version": 3', '"version": 4'));
  await doc.edit({ ref: { path: ['version'] }, edit: { action: 'set', text: '[4, 5]' } });
  assert.match(await exactText(doc.export()), /^\uFEFF\{\r\n  "version": \[\r\n    4,\r\n    5\r\n  \],/u);
});

test('unindented JSON edits preserve spaces around Unicode separators in keys and values', async () => {
  const label = 'Coast  \u2028   survey \u2029  notes';
  const key = 'zone \u2028  east';
  const record = { status: 'draft', [key]: label, 'zone \u2028east': 'other' };
  for (const ending of ['\n', '\r\n', '\r']) {
    const source = JSON.stringify(record, null, 1).replace(/\n +/gu, '\n').replaceAll('\n', ending) + ending;
    const doc = await openDocument(file(source, 'survey.json'), 'json');
    const status = { reviewed: true };
    await doc.edit({ ref: { path: ['status'] }, edit: { action: 'set', text: JSON.stringify(status) } });
    const edited = await exactText(doc.export());
    assert.deepEqual(JSON.parse(edited), { ...record, status });
    assert.ok(edited.startsWith('{' + ending + '"status": {' + ending + '"reviewed": true'));
    doc.undo();
    assert.equal(await exactText(doc.export()), source);
    doc.redo();
    assert.equal(await exactText(doc.export()), edited);
  }
});

test('filtered JSONL field edits preserve Unicode separator spacing across a structural change', async () => {
  // A bare CR between tokens is JSON whitespace inside one physical JSONL record.
  const first = '{"group":"keep",\r"status":"draft","text":"one  \\u2028  two   \\u2029    three"}';
  const last = '{"group":"skip","status":"draft"}';
  const source = first + '\r\n' + last + '\r\n';
  const doc = await openDocument(file(source, 'notes.jsonl'), 'lines');
  await doc.scan({ ...recordQuery, rules: [{ path: 'group', op: 'equals', value: 'keep' }] });
  const plan = await doc.prepareBatch({ scope: 'results', action: 'field', field: 'status', replacement: '["checked"]' });
  assert.deepEqual([plan.changed, plan.records], [1, 1]);
  doc.applyBatch({ token: plan.token });
  const edited = await exactText(doc.export());
  assert.ok(edited.endsWith('\r\n' + last + '\r\n'));
  assert.deepEqual(JSON.parse(edited.split('\n')[0]), { ...JSON.parse(first), status: ['checked'] });
  doc.undo();
  assert.equal(await exactText(doc.export()), source);
});

test('batch edit retains each JSONL record spacing and original row terminators', async () => {
  const source = '\uFEFF{"item": "before", "n": 9007199254740993125}\r\n' +
    '{"item":"before","n":-0e+77}\n { "item" : "before" , "n": 4 }  \r\n{"item":"other"}';
  const doc = await openDocument(file(source, 'records.jsonl'), 'lines');
  const planned = await doc.prepareBatch({ scope: 'file', action: 'replace', find: 'before', replacement: 'after' });
  assert.equal(planned.records, 3);
  doc.applyBatch({ token: planned.token });
  assert.equal(await exactText(doc.export()), source.replaceAll('before', 'after'));
  doc.undo();
  assert.equal(await exactText(doc.export()), source);
});

test('formats JSONL with one value per physical line and refuses an unreadable row', async () => {
  const source = '\uFEFF{"item":"a,:\\\"b","n":9007199254740993125}\r\n\t\r\n[1,-0e+77]\nfalse';
  const doc = await openDocument(file(source, 'records.jsonl'), 'lines');
  const pretty = await doc.convert({ scope: 'file', format: 'pretty' });
  const compact = await doc.convert({ scope: 'file', format: 'compact' });
  assert.deepEqual([pretty.written, compact.skipped, pretty.blob.type], [3, 0, 'application/x-ndjson']);
  assert.equal(await exactText(pretty.blob), '\uFEFF{"item": "a,:\\\"b", "n": 9007199254740993125}\r\n\t\r\n[1, -0e+77]\nfalse');
  assert.equal(await exactText(compact.blob), source);
  const broken = await openDocument(file('{"item":1}\n{incomplete\nfalse', 'broken.jsonl'), 'lines');
  await assert.rejects(broken.convert({ scope: 'file', format: 'pretty' }), { issue: 'format-jsonl-record', details: { row: 1 } });
  assert.equal(await exactText(broken.export()), '{"item":1}\n{incomplete\nfalse');
});

test('limits formatter previews to a valid UTF-8 prefix', async () => {
  const prefix = 'x'.repeat(limits.linePreviewBytes - 2);
  const blob = new Blob([prefix, '🧪', 'tail']);
  assert.deepEqual(await readFormatterPreview(blob), { text: prefix, truncated: true });
  assert.deepEqual(await readFormatterPreview(new Blob(['a🧪'])), { text: 'a🧪', truncated: false });
});

test('keeps the edited draft and sorted results when a generated JSONL record would exceed its line budget', async () => {
  const first = '{"group":"keep","rank":1}';
  const middle = '{"group":"skip","rank":9}';
  const template = '{"group":"keep","rank":2,"note":"x","padding":""}';
  const remaining = limits.lineBytes - Buffer.byteLength(template);
  const padding = '雪'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3);
  const last = template.replace('""}', '"' + padding + '"}');
  const source = file([first, middle, last].join('\n'), 'sorted-limit.jsonl');
  const doc = await openDocument(source, 'lines', undefined, { exactLines: true });
  await doc.edit({ ref: { row: 2, path: ['note'] }, edit: { action: 'set', text: '"y"' } });

  await assert.rejects(doc.convert({ scope: 'file', format: 'jsonl' }), {
    issue: 'jsonl-output-record-size', details: { record: 3, row: 2, limit: limits.lineBytes },
  });
  const matches = await doc.scan({
    term: '', scope: 'all', path: '', op: 'exists', issue: 'any', caseSensitive: false, value: '',
    rules: [{ path: 'group', op: 'equals', value: 'keep' }],
  });
  assert.equal(matches.total, 2);
  const orderToken = 'rank-descending';
  await doc.order({ path: 'rank', desc: true, filtered: true, token: orderToken });
  const sortedScope = { scope: 'results', orderToken };
  await assert.rejects(doc.convert({ ...sortedScope, format: 'jsonl' }), {
    issue: 'jsonl-output-record-size', details: { record: 1, row: 2, limit: limits.lineBytes },
  });
  assert.equal(doc.info.revision, 1);
  assert.equal(doc.info.dirty, true);

  const alternate = await doc.convert({ ...sortedScope, format: 'json' });
  const sorted = JSON.parse(await alternate.blob.text());
  assert.deepEqual(sorted.map(({ rank }) => rank), [2, 1]);
  assert.equal(sorted[0].note, 'y');
  assert.equal(sorted[0].padding, padding);
  const native = doc.export();
  assert.equal(native.size, source.size);
  assert.equal(await native.slice(-2).text(), '"}');
  doc.undo();
  assert.equal(doc.export(), source);
});

test('ignores hidden spreadsheet column settings for record downloads', async () => {
  const first = '{"unit price":9007199254740993123}';
  const last = '{"unit price":42}';
  for (const lines of [false, true]) {
    const source = lines ? file(first + '\n' + last, 'prices.jsonl') : file('[' + first + ',' + last + ']', 'prices.json');
    const doc = await openDocument(source, 'auto');
    const recordRef = lines ? undefined : { path: [] };
    const rules = [{ path: '/unit price', op: 'gt', value: '42' }];
    assert.equal((await doc.scan({ ...recordQuery, recordRef, rules })).total, 1);
    for (const [fields, issue] of [[['unit price'], 'path-syntax'], [Array(33).fill('/unit price'), 'export-columns-limit']]) {
      const request = { scope: 'results', recordRef, fields };
      for (const format of ['csv', 'xlsx']) await assert.rejects(doc.convert({ ...request, format }), { issue });
      const output = await doc.convert({ ...request, format: 'jsonl' });
      assert.equal(await output.blob.text(), first + '\n');
      if (lines) {
        const array = await doc.convert({ ...request, format: 'json' });
        assert.equal(await array.blob.text(), '[\n' + first + '\n]\n');
      }
    }
    assert.equal(doc.export(), source);
  }
});

test('checks the outer array depth before exporting readable JSONL records as JSON', async () => {
  const nested = depth => '['.repeat(depth) + '9007199254740993123' + ']'.repeat(depth);
  const fits = nested(limits.jsonDepth - 1);
  const full = nested(limits.jsonDepth);
  const source = file([fits, '', 'broken', full, '-0.00e+77'].join('\r\n'), 'readings.jsonl');
  const doc = await openDocument(source, 'auto');
  const selected = { scope: 'selection', ref: { row: 3, path: [] } };
  const records = { scope: 'results' };
  assert.equal((await doc.scan({ ...recordQuery, issue: 'valid' })).total, 3);
  for (const options of [{ scope: 'file' }, selected, records]) {
    await assert.rejects(doc.convert({ ...options, format: 'json' }), { issue: 'json-depth', details: { limit: limits.jsonDepth } });
  }
  assert.equal(await (await doc.convert({ ...selected, format: 'compact' })).blob.text(), full + '\n');
  const jsonl = await doc.convert({ ...records, format: 'jsonl' });
  assert.deepEqual([jsonl.written, jsonl.skipped, await jsonl.blob.text()], [3, 0, fits + '\n' + full + '\n-0.00e+77\n']);
  assert.equal(doc.export(), source);

  const quoted = JSON.stringify('[{\\"'.repeat(limits.jsonDepth));
  const safe = await openDocument(file([fits, '', 'broken', nested(limits.jsonDepth + 1), quoted].join('\n'), 'safe.jsonl'), 'auto');
  const out = await safe.convert({ format: 'json', scope: 'file' });
  assert.deepEqual([out.written, out.skipped, await out.blob.text()], [2, 3, '[\n' + fits + ',\n' + quoted + '\n]\n']);
  const reopened = await openDocument(file(out.blob, 'safe.json'), 'auto');
  assert.equal(reopened.info.total, 2);
});
