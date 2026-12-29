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
  assert.deepEqual(duplicate.totals, { added: 0, removed: 0, changed: 0, reordered: 1 });
  assert.ok(duplicate.differences.every(({ match }) => match === undefined));
  const inserted = await compare('[{"id":"B"},{"id":"C"}]', '[{"id":"A"},{"id":"B"},{"id":"C"}]');
  assert.deepEqual(inserted.totals, { added: 1, removed: 0, changed: 0 });
});

test('matches sequences between insertions and removals even with repeated values', async () => {
  const forward = await compare('[1,2,3,4]', '[0,1,2,3,4]');
  assert.deepEqual(forward.totals, { added: 1, removed: 0, changed: 0 });
  assert.deepEqual(forward.differences[0].path, [0]);
  assert.equal(forward.differences[0].after.text, '0');
  const back = await compare('[false,null,"end",false,null]', '[false,"end",null]');
  assert.deepEqual(back.totals, { added: 0, removed: 2, changed: 0 });
  assert.deepEqual(back.differences.map(item => item.path), [[1], [3]]);
  const both = await compare('[1,2,3]', '[0,1,3,4]');
  assert.deepEqual(both.totals, { added: 2, removed: 1, changed: 0 });
  assert.deepEqual(both.byType.removed[0].path, [1]);
  const duplicate = await compare('[1,2,1]', '[2,1,2,1,3]');
  assert.deepEqual(duplicate.totals, { added: 2, removed: 0, changed: 0 });
  assert.deepEqual(duplicate.differences.map(item => item.path), [[0], [4]]);
});

test('reports moves in arrays without identities and keeps the original path navigable', async () => {
  const a = '{"items":[{"x":1},{"x":2}]}';
  const b = '{"items":[{"x":2},{"x":1}]}';
  const result = await compare(a, b);
  assert.deepEqual(result.totals, { added: 0, removed: 0, changed: 0, reordered: 1 });
  const [move] = result.differences;
  assert.deepEqual(move.path, ['items', 0]);
  assert.equal(move.rightLabel, '$.items[1]');
  assert.equal(move.before.text, '{"x":1}');
  assert.deepEqual((await compare(a, b, 'position')).totals, { added: 0, removed: 0, changed: 2 });
  const mixed = await compare('[1,"A",1,4,2,5]', '[1,1,"A",4,3,5,0]');
  assert.deepEqual(mixed.totals, { added: 1, removed: 0, changed: 1, reordered: 1 });
  assert.deepEqual(mixed.byType.changed[0].path, [4]);
  assert.deepEqual(mixed.byType.added[0].path, [6]);
  const crossing = await compare('[1,{"x":2},3]', '[3,{"x":7},1]');
  assert.deepEqual(crossing.totals, { added: 0, removed: 0, changed: 1, reordered: 1 });
  assert.equal(crossing.byType.changed[0].label, '$[1].x');
});

test('unkeyed matches use the full structure, object key sets and lossless numeric values', async () => {
  const large = '9'.repeat(340);
  const a = '[{"x":[1e1000000000000000,-0,9007199254740993],"__proto__":true},' + large + ',9007199254740994]';
  const b = '["start",{"__proto__":true,"x":[10e999999999999999,0.0,9007199254740993.0]},' + large + '.0,9007199254740995]';
  const result = await compare(a, b);
  assert.deepEqual(result.totals, { added: 1, removed: 0, changed: 1 });
  assert.deepEqual(result.byType.changed[0].path, [2]);
  assert.equal(result.byType.changed[0].rightLabel, '$[3]');
  const varied = await compare('[["a,b"],["a","b"],1,"1",true,"true",null,"null"]',
    '[null,["a,b"],["a","b"],"1",1,"true",true,"null"]');
  assert.deepEqual(varied.totals, { added: 0, removed: 0, changed: 0, reordered: 1 });
});

test('retains different source and destination indexes for edits inside a shifted keyed record', async () => {
  const a = '[{"id":"a","data":[{"x":1},{"x":2},{"x":3}]},{"id":"b"}]';
  const b = '[{"id":"b"},{"id":"a","data":[{"x":0},{"x":1},{"x":20},{"x":3}]}]';
  const result = await compare(a, b);
  assert.deepEqual(result.totals, { added: 1, removed: 0, changed: 1, reordered: 1 });
  const [change] = result.byType.changed;
  assert.deepEqual(change.path, [0, 'data', 1, 'x']);
  assert.equal(change.rightLabel, '$[1].data[2].x');
  assert.deepEqual(change.match, { field: 'id', text: '"a"' });
  assert.equal(result.byType.added[0].label, '$[1].data[0]');
});

test('bounds repeated matches and yields during unkeyed comparisons', async () => {
  const before = Array.from({ length: 50_000 }, (_, index) => index % 2);
  const after = [...before.slice(1), before[0]];
  let checks = 0;
  const result = await compareValues(before, after, () => checks++, noOp);
  assert.ok(checks > 10);
  assert.deepEqual(result.totals, { added: 0, removed: 0, changed: 0, reordered: 1 });
  assert.equal(result.arrayPositionFallback, undefined);
  await assert.rejects(compareValues(before, after, () => { throw new Error('cancelled'); }, noOp), /cancelled/u);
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

test('finds a hidden JSON change before the nominal excerpt limit and keeps whole record IDs', async () => {
  const label = 'c'.repeat(41);
  const id = label + 'e\u0301 notes';
  const prefix = 'p'.repeat(148);
  const side = (symbol) => JSON.stringify([{ id, text: prefix + symbol + ' same ending'.repeat(20) }]);
  const { byType } = await compare(side('👩‍🔬'), side('👨‍🔬'));
  const row = byType.changed[0];
  assert.notEqual(row.before.text, row.after.text);
  assert.ok(row.before.text.includes('👩\\u200d🔬'));
  assert.ok(row.after.text.includes('👨\\u200d🔬'));
  assert.equal(row.match.text, '"' + label + '"…');
});

test('keeps a changed JSON character distinct when either context boundary falls inside a cluster', async () => {
  const lead = 'n'.repeat(180);
  const side = (change) => JSON.stringify(lead + 'e\u0301' + 'x'.repeat(11) + change + 'z'.repeat(10) + 'e\u0301 remainder');
  const { byType } = await compare(side('A'), side('B'));
  assert.equal(byType.changed[0].before.text, '…"' + 'x'.repeat(11) + 'A' + 'z'.repeat(10) + '"…');
  const huge = (mark) => JSON.stringify(lead + 'a' + '\u0300'.repeat(10000) + mark + '\u0300'.repeat(10000));
  const result = await compare(huge('\u0301'), huge('\u0302'));
  const { before, after } = result.byType.changed[0];
  assert.notEqual(before.text, after.text);
  assert.ok(before.text.length <= 150 && after.text.length <= 150);
  assert.match(before.text, /U\+0301/u);
});
