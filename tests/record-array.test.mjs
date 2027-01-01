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

test('JSONL exports and batch edits use only the current completed filter', async () => {
  const rows = Array.from({ length: 6 }, (_, id) => ({ id, gate: id % 2 ? 'east' : 'west', state: 'queued' }));
  const text = (records, ending) => records.map((r) => JSON.stringify(r) + ending).join('');
  const source = file('\uFEFF' + text(rows, '\r\n'), 'routes.jsonl');
  const doc = await openDocument(source, 'lines');
  const scan = (value) => doc.scan({ ...query, rules: [{ path: 'gate', op: 'equals', value }] });
  const convert = (orderToken) => doc.convert({ scope: 'results', format: 'jsonl', orderToken });
  const batch = { scope: 'results', action: 'replace', find: 'queued', replacement: 'done' };
  const stale = { issue: 'batch-filter' };
  const west = rows.filter((r) => r.gate === 'west');
  const east = rows.filter((r) => r.gate === 'east');

  await scan('west');
  const { token } = await doc.order({ path: 'id', desc: true, filtered: true });
  await doc.scan({ ...query, validationOnly: true });
  assert.equal(await (await convert(token)).blob.text(), text(west.slice().reverse(), '\n'));

  // Each consumer starts before the replacement scan yields its first result.
  await Promise.all([scan('east'), assert.rejects(convert(token), stale)]);
  for (const operation of [() => convert(), () => doc.prepareBatch(batch)]) {
    await scan('west');
    await Promise.all([scan('east'), assert.rejects(operation(), stale)]);
  }
  assert.equal(await (await convert()).blob.text(), text(east, '\n'));

  const range = { offset: 0, limit: 6 };
  for (const operation of [() => convert(), () => doc.prepareBatch(batch), () => doc.results(range),
    () => doc.page({ ...range, ref: root, filtered: true, summaries: true })]) {
    await scan('west');
    const started = operation();
    await Promise.all([scan('east'), assert.rejects(started, { name: 'AbortError' })]);
  }
  assert.equal(doc.info.revision, 0);
  assert.deepEqual(await doc.export().arrayBuffer(), await source.arrayBuffer());

  // A completed preview remains bound to its exact saved record IDs.
  const preview = await doc.prepareBatch(batch);
  await scan('west');
  doc.applyBatch(preview);
  const expected = text(rows.map((r) => r.gate === 'east' ? { ...r, state: 'done' } : r), '\r\n');
  assert.equal(await doc.export().text(), expected);
  const restored = await openDocument(source, 'lines');
  await restored.restoreRecovery(doc.recovery().checkpoint);
  assert.equal(await restored.export().text(), expected);
  restored.undo();
  assert.deepEqual(await restored.export().arrayBuffer(), await source.arrayBuffer());
});

test('record pages and positions ignore orders belonging to a different filter scope', async () => {
  const records = [{ id: 0, gate: 'west' }, { id: 1, gate: 'east' }, { id: 2, gate: 'west' }];
  for (const mode of ['json', 'lines']) {
    const json = mode === 'json';
    const source = json ? file(JSON.stringify(records)) : file(records.map((r) => JSON.stringify(r)).join('\n'), 'routes.jsonl');
    const doc = await openDocument(source, mode);
    await doc.scan({ ...query, recordRef: json ? root : undefined, rules: [{ path: 'gate', op: 'equals', value: 'west' }] });
    for (const filtered of [true, false]) {
      const { token } = await doc.order({ ref: root, path: 'id', filtered, desc: true });
      const request = { ref: root, orderToken: token, filtered: !filtered };
      const page = await doc.page({ ...request, records: true, offset: 0, limit: 3 });
      const expected = filtered ? [0, 1, 2] : [0, 2];
      assert.deepEqual(page.rows.map(({ key }) => key), expected);
      for (const { id } of records) assert.equal(doc.linePosition({ ...request, id }), expected.indexOf(id));
    }
    if (json) {
      // The JSON editor only supports edits to a selection or the entire file.
      await assert.rejects(doc.prepareBatch({ scope: 'results', action: 'field', field: 'gate', replacement: '"done"' }),
        { issue: 'batch-filter' });
    }
    assert.equal(doc.info.revision, 0);
  }
});

test('deleting a JSONL row skips removed neighbors before falling back to the previous row', async () => {
  const rows = [0, 1, 2, 3, 4, 5];
  const source = file(rows.join('\r\n') + '\r\n', 'numbers.jsonl');
  const doc = await openDocument(source, 'lines');
  for (const id of [3, 2, 1, 5, 4, 0]) {
    const index = rows.indexOf(id);
    rows.splice(index, 1);
    const next = rows[index] ?? rows.at(-1);
    const { target } = await doc.edit({ ref: { row: id, path: [] }, edit: { action: 'remove' } });
    assert.equal(target?.row, next);
    assert.equal(await doc.export().text(), rows.map((row) => row + '\r\n').join(''));
  }
  while (doc.info.canUndo) doc.undo();
  assert.deepEqual(await doc.export().arrayBuffer(), await source.arrayBuffer());
});

test('a replacement scan prevents old sorted JSON matches from being read or exported', async () => {
  const source = file('[{"id":1,"gate":"west"},{"id":2,"gate":"east"},{"id":3,"gate":"west"}]');
  const doc = await openDocument(source, 'json');
  const scan = (value) => doc.scan({ ...query, recordRef: root, rules: [{ path: 'gate', op: 'equals', value }] });
  for (const replacement of [() => scan('east'), () => doc.scan({ ...query, term: 'east' })]) {
    await scan('west');
    const { token } = await doc.order({ path: 'id', ref: root, desc: true, filtered: true });
    const convert = () => doc.convert({ scope: 'results', format: 'jsonl', orderToken: token, recordRef: root });
    const started = convert();
    const pending = replacement();
    await Promise.all([pending, assert.rejects(started, { name: 'AbortError' }),
      assert.rejects(doc.page({ ref: root, records: true, filtered: true, orderToken: token, offset: 0, limit: 3 }), { name: 'AbortError' })]);
    await assert.rejects(convert(), { issue: 'batch-filter' });
  }
  const matches = await doc.results({ offset: 0, limit: 3 });
  assert.deepEqual(matches.map(({ ref }) => ref.path), [[1, 'gate']]);
  assert.deepEqual(await doc.export().arrayBuffer(), await source.arrayBuffer());
});
