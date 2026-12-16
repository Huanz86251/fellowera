import assert from 'node:assert/strict';
import test from 'node:test';
import { openDocument } from '../src/data/document.js';
import { limits } from '../src/data/json.js';
import { batchEditLimit, editBudget } from '../src/data/operations.js';

const root = { path: [] };
const query = { term: '', scope: 'all', path: '', op: 'exists', value: '', issue: 'any', caseSensitive: false };
const file = (text, name = 'records.json') => new File([text], name);

test('filters and orders JSON object records using lossless keys and physical edit paths', async () => {
  const original = '[\n' + [
    '  {"active":true,"score":9007199254740992}',
    '  {"active":false,"score":1e400}',
    '  {"active":true,"score":9007199254740993}',
    '  {"active":true}',
    '  {"active":true,"score":9007199254740993}',
  ].join(',\n') + '\n]\n';
  const document = await openDocument(file(original), 'json');
  const rules = [{ path: 'active', op: 'equals', value: 'true' }];
  assert.equal((await document.scan({ ...query, rules, recordRef: root })).total, 4);
  const phases = [];
  const token = 'active-score-descending';
  await document.order({ ref: root, path: 'score', desc: true, filtered: true, token }, (update) => phases.push(update));
  assert.deepEqual(phases[0], { phase: 'order', scanned: 0, total: 4 });
  assert.equal(phases.at(-1).phase, 'arrange-records');
  const page = { ref: root, records: true, offset: 0, limit: 3, filtered: true, orderToken: token, summaries: true };
  const first = await document.page(page);
  assert.equal(first.count, 4);
  assert.deepEqual(first.rows.map(({ ref }) => ref.path), [[2], [4], [0]]);
  assert.deepEqual(first.rows.map(({ sortValue }) => sortValue.preview), [
    '9007199254740993', '9007199254740993', '9007199254740992',
  ]);
  const last = await document.page({ ...page, offset: 3 });
  assert.equal(last.rows[0].key, 3);
  assert.equal(last.rows[0].sortValue, null);
  assert.equal(await (await document.export()).text(), original);

  const ref = { path: [...first.rows[0].ref.path, 'score'] };
  await document.edit({ ref, edit: { action: 'set', text: '17' } });
  assert.equal((await document.describe({ ref })).node.preview, '17');
  assert.equal((await document.describe({ ref: { path: [4, 'score'] } })).node.preview, '9007199254740993');
  assert.deepEqual((await document.page(page)).rows.map(({ key }) => key), [0, 1, 2]);
  document.undo();
  assert.equal(await (await document.export()).text(), original);
});

test('keeps nested record results and ordering within their source array', async () => {
  const document = await openDocument(file(JSON.stringify({ groups: [
    { records: [{ note: 'hill', rank: 1 }, { note: 'river west', rank: 7 }, { note: 'river east', rank: 3 }] },
    { records: [{ note: 'lake', rank: 99 }, { note: 'bay', rank: 98 }] },
  ] })), 'json');
  const ref = { path: ['groups', 0, 'records'] };
  const other = { path: ['groups', 1, 'records'] };
  const rules = [{ path: 'rank', op: 'gt', value: '2' }];
  const result = await document.scan({ ...query, term: 'river', rules, recordRef: ref });
  assert.equal(result.total, 2);
  const token = 'nested-rank';
  await document.order({ ref, path: 'rank', desc: false, filtered: true, token });
  const page = { ref, records: true, offset: 0, limit: 25, filtered: true, orderToken: token, summaries: true };
  const filtered = await document.page(page);
  assert.deepEqual(filtered.rows.map(({ ref, match }) => [...ref.path, ...match.path]), [
    ['groups', 0, 'records', 2, 'note'], ['groups', 0, 'records', 1, 'note'],
  ]);
  assert.equal(document.linePosition({ id: 2, ref, filtered: true, orderToken: token }), 0);
  assert.equal(document.linePosition({ id: 1, ref, filtered: true, orderToken: token }), 1);
  assert.equal(document.linePosition({ id: 0, ref, filtered: true, orderToken: token }), -1);
  assert.equal(document.linePosition({ id: 1, ref: other, filtered: true, orderToken: token }), 1);
  assert.throws(() => document.linePosition({ id: 2, ref: other }), { issue: 'record-missing' });
  assert.deepEqual((await document.page({ ...page, ref: other })).rows.map(({ ref: row, key }) => [row.path, key]), [
    [['groups', 1, 'records', 0], 0], [['groups', 1, 'records', 1], 1],
  ]);
});

test('reports a rejected batch with the first count beyond its limit and preserves the source', async () => {
  const original = '{"stage":"queued"}\n'.repeat(batchEditLimit + 1);
  const document = await openDocument(file(original, 'records.jsonl'), 'lines');
  await assert.rejects(document.prepareBatch({ scope: 'file', action: 'replace', find: 'queued', replacement: 'done' }), (error) => {
    assert.equal(error.issue, 'batch-count');
    assert.deepEqual(error.details, { count: batchEditLimit + 1, limit: batchEditLimit });
    return true;
  });
  assert.equal(document.info.revision, 0);
  assert.equal(await (await document.export()).text(), original);
  assert.throws(() => editBudget()(limits.historyBytes + 1), { issue: 'batch-size' });
});
