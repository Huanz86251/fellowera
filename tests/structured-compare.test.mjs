import assert from 'node:assert/strict';
import test from 'node:test';
import { compareLineDocuments, compareValues } from '../src/data/compare.js';
import { parseJson } from '../src/data/json.js';
import { LinesDocument, indexLines, yieldToWorker } from '../src/data/lines.js';

const noOp = () => {};
const compare = (before, after, alignment) => compareValues(parseJson(before), parseJson(after), noOp, yieldToWorker, noOp, { alignment });
async function lines(content, name = 'source.jsonl') {
  const file = new File([content], name);
  return new LinesDocument(file, await indexLines(file));
}

test('matches uniquely keyed JSON records, compares fields on the right record and counts shared order changes once', async () => {
  const before = '{"items":[{"id":1,"name":"Fern","price":10},{"id":2,"name":"Ivy","price":5},{"id":3,"name":"Moss","price":4}],"meta":{"v":1}}';
  const after = '{"items":[{"id":2,"name":"Ivy","price":5},{"id":1.0,"name":"Fern","price":12},{"id":4,"name":"Cactus","price":7}],"meta":{"v":2,"added":true}}';
  const { totals, byType } = await compare(before, after);
  assert.deepEqual(totals, { added: 2, removed: 1, changed: 2, reordered: 1 });
  assert.deepEqual(byType.changed[0], {
    type: 'changed', path: ['items', 0, 'price'], label: '$.items[0].price', rightLabel: '$.items[1].price',
    match: { field: 'id', text: '1' }, before: { kind: 'number', text: '10' }, after: { kind: 'number', text: '12' },
  });
  assert.equal(byType.removed[0].match.text, '3');
  assert.equal(byType.added[0].match.text, '4');
  assert.equal(byType.reordered[0].field, 'id');
  assert.equal(byType.reordered[0].before.text, '1, 2');
  assert.equal(byType.reordered[0].after.text, '2, 1.0');
  const positional = await compare(before, after, 'position');
  assert.equal(positional.totals.reordered, undefined);
  assert.ok(positional.byType.changed.some(({ label, before, after }) => label === '$.items[1].price' && before.text === '5' && after.text === '12'));
});

test('keeps exact large numeric and string identities, and ignores shifts caused only by adding or removing records', async () => {
  const a = '[{"key":9007199254740993,"enabled":true},{"key":"9007199254740993","enabled":false},{"key":9007199254740994}]';
  const b = '[{"key":9007199254740993.0,"enabled":true},{"key":"9007199254740993","enabled":true},{"key":9007199254740998}]';
  const { totals, byType } = await compare(a, b);
  assert.deepEqual(totals, { added: 1, removed: 1, changed: 1 });
  assert.equal(byType.changed[0].match.text, '"9007199254740993"');
  const duplicate = await compare('[{"id":1,"state":"A"},{"id":1e0,"state":"B"}]', '[{"id":1,"state":"B"},{"id":1.0,"state":"A"}]');
  assert.deepEqual(duplicate.totals, { added: 0, removed: 0, changed: 2 });
  assert.ok(duplicate.differences.every(({ match }) => match === undefined));
  const inserted = await compare('[{"id":"B"},{"id":"C"}]', '[{"id":"A"},{"id":"B"},{"id":"C"}]');
  assert.deepEqual(inserted.totals, { added: 1, removed: 0, changed: 0 });
});

test('shows the divergent part of long unique identities in a record-order difference', async () => {
  const prefix = 'unchanged identity '.repeat(9);
  const a = { id: prefix + 'station N' };
  const b = { id: prefix + 'station S' };
  const result = await compare(JSON.stringify([a, b]), JSON.stringify([b, a]));
  const [order] = result.byType.reordered;
  assert.match(order.before.text, /station N.*station S/u);
  assert.match(order.after.text, /station S.*station N/u);
});

test('reports every array over the key limit while retaining key matching at the exact boundary', async () => {
  const exact = Array.from({ length: 50_000 }, (_, id) => ({ id }));
  const larger = [...exact, { id: exact.length }];
  const rotate = ([first, ...rest]) => [...rest, first];
  const before = { first: larger, nested: { unchanged: larger }, exact };
  const after = { first: rotate(larger), nested: { unchanged: larger }, exact: rotate(exact) };
  const result = await compare(JSON.stringify(before), JSON.stringify(after));
  assert.deepEqual(result.arrayPositionFallback, { count: 2, limit: 50_000 });
  assert.deepEqual(result.totals, { added: 0, removed: 0, changed: 50_001, reordered: 1 });
  assert.equal(result.byType.changed.length, 1000);
  assert.equal(result.byType.reordered[0].label, '$.exact');
  assert.equal(result.byType.reordered[0].field, 'id');
});

test('compares all JSONL rows including last records, stable working-copy references and blank or unreadable lines', async () => {
  const before = await lines('\uFEFF{"id":0}\r\n{"id":1}\n\r\nBROKEN\r\n{"count":9007199254740993}');
  const after = await lines('{"id":1}\n{"id":2}\n{"status":"readable"}\n{"count":9007199254740994}\n{"extra":true}', 'revision.ndjson');
  (await before.edit({ row: 0, path: [] }, { action: 'remove' })).change.redo();
  const result = await compareLineDocuments(before, after, noOp, yieldToWorker);
  assert.deepEqual(result.records, { before: 4, after: 5 });
  assert.deepEqual(result.unchecked, { before: 1, after: 0 });
  assert.deepEqual(result.totals, { added: 1, removed: 0, changed: 2 });
  assert.equal(result.byType.changed[0].before.kind, 'blank');
  assert.deepEqual(result.byType.changed[1], {
    type: 'changed', path: ['count'], label: '$.count', leftRow: 4, rightRow: 3, leftLine: 4, rightLine: 4,
    match: undefined, before: { kind: 'number', text: '9007199254740993' }, after: { kind: 'number', text: '9007199254740994' },
  });
  assert.equal(result.byType.added[0].rightLine, 5);
  const partial = await compareLineDocuments(before, before, noOp, yieldToWorker, noOp, { alignment: 'auto' });
  assert.equal(partial.fallback, 'keys');
  assert.deepEqual(partial.unchecked, { before: 1, after: 1 });
});

test('keys JSONL rows independent of physical order and includes the complete checked record range', async () => {
  const before = await lines('{"name":"June","amount":8}\n{"name":"Li","amount":4}\n{"name":"Rian"}');
  const after = await lines('{"name":"Li","amount":4}\r\n{"name":"June","amount":9}\r\n{"name":"Mariam"}', 'new.ndjson');
  const aligned = await compareLineDocuments(before, after, noOp, yieldToWorker, noOp, { alignment: 'auto' });
  assert.equal(aligned.alignment, 'name');
  assert.deepEqual(aligned.totals, { added: 1, removed: 1, changed: 1, reordered: 1 });
  assert.deepEqual(aligned.byType.changed.map(({ leftLine, rightLine, leftRow }) => [leftLine, rightLine, leftRow]), [[1, 2, 0]]);
  assert.deepEqual(aligned.unchecked, { before: 0, after: 0 });
});
