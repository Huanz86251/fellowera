// Carry numbers as text through the harness. Only the editor parses them as JSON.
import assert from 'node:assert/strict';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { openDocument } from '../../src/data/document.js';

const { values, minimum } = await json(stdin);
const rows = values.map((n, i) => '{"id":"' + i + '","score":' + n + ',"note":"draft"}');
rows.splice(2, 0, '{"id":"excluded","score":9e500,"note":"other"}');
const ref = { path: [] };
const query = { term: '', scope: 'all', path: '', issue: 'any', caseSensitive: true };

for (const lines of [true, false]) {
  const source = lines ? rows.join('\r\n') : '[' + rows.join(',') + ']';
  const input = lines ? 'jsonl' : 'json';
  const doc = await openDocument(new File([source], 'scores.' + input), lines ? 'lines' : 'auto');
  const batch = await doc.prepareBatch({ scope: 'file', action: 'replace', find: 'draft', replacement: 'ready' });
  assert.equal(batch.changed, values.length);
  doc.applyBatch({ token: batch.token });
  for (const bounded of [false, true]) {
    const rules = [{ path: 'note', op: 'equals', value: 'ready' }];
    if (bounded) rules.push({ path: 'score', op: 'gte', value: minimum });
    const { total } = await doc.scan({ ...query, rules, ...(!lines && { recordRef: ref }) });
    for (const desc of [false, true]) {
      const { token } = await doc.order({ path: 'score', desc, filtered: true, ref });
      for (const format of ['jsonl', 'json']) {
        const { blob, written, skipped } = await doc.convert({ scope: 'results', format, recordRef: ref, orderToken: token });
        assert.deepEqual([written, skipped], [total, 0]);
        console.log(JSON.stringify({ input, bounded, desc, format, text: await blob.text() }));
      }
    }
  }
}
