import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { openDocument } from '../../src/data/document.js';

// Keep numeric scores within the exact range shared by jq and the editor.
const source = [
  { id: '001', group: 'keep', score: 20, note: { draft: 'draft/draft', parts: ['draft', false, null] } },
  { id: '002', group: 'skip', score: 5, note: 'draft' },
  { id: '003', group: 'keep', score: -1, note: ['Été draft', '東京'] },
  { id: '004', group: 'keep', score: 20, note: 'draft\ndraft' },
].map(row => JSON.stringify(row) + '\r\n').join('');
const replacement = '$& ✓';

function jq(input, program, options = '-cs') {
  return JSON.parse(execFileSync('jq', [options, '--arg', 'replacement', replacement, program],
    { input, encoding: 'utf8', timeout: 10_000 }));
}

// Raw input and fromjson require a complete value on each physical line.
const readLines = text => jq(text, '[inputs | fromjson]', '-Rnc');

const expected = jq(source, `
  map(if .group == "keep" then
    walk(if type == "string" then split("draft") | join($replacement) else . end)
  else . end)
  | {all: ., selected: map(select(.group == "keep"))}
  | {all, ascending: (.selected | sort_by(.score)), descending: (.selected | sort_by(-.score))}
`);
assert.deepEqual(expected.ascending.map(row => row.id), ['003', '001', '004']);
assert.deepEqual(expected.descending.map(row => row.id), ['001', '004', '003']);

const input = new File([source], 'records.jsonl');
const document = await openDocument(input, 'lines');
const query = { term: '', scope: 'all', path: '', issue: 'any', caseSensitive: true,
  rules: [{ path: 'group', op: 'equals', value: 'keep' }] };
assert.equal((await document.scan(query)).total, 3);
const plan = await document.prepareBatch({ scope: 'results', action: 'replace', find: 'draft', replacement });
assert.deepEqual([plan.changed, plan.records], [4, 3]);
assert.deepEqual(await document.export().bytes(), await input.bytes());
document.applyBatch({ token: plan.token });
const edited = await document.export().text();
assert.deepEqual(readLines(edited), expected.all);

async function checkCopy(doc, options, records) {
  for (const format of ['json', 'jsonl']) {
    const { blob, written, skipped } = await doc.convert({ ...options, format });
    assert.deepEqual([written, skipped], [records.length, 0]);
    const text = await blob.text();
    if (format === 'jsonl') assert.deepEqual(readLines(text), records);
    else assert.deepEqual(jq(text, '.'), [records]);
  }
}

await document.scan(query);
for (const desc of [false, true]) {
  const { token } = await document.order({ path: 'score', desc, filtered: true });
  await checkCopy(document, { scope: 'results', orderToken: token }, desc ? expected.descending : expected.ascending);
  // A filtered order must never be applied to the entire file.
  await assert.rejects(document.convert({ scope: 'file', format: 'jsonl', orderToken: token }), { issue: 'export-order-stale' });
}
await checkCopy(document, { scope: 'file' }, expected.all);

document.undo();
assert.deepEqual(await document.export().bytes(), await input.bytes());
document.redo();
assert.equal(await document.export().text(), edited);
const reopened = await openDocument(new File([document.export()], 'reopened.jsonl'), 'auto');
await checkCopy(reopened, { scope: 'file' }, expected.all);

// Changing a scalar into an object forces the original-format writer to
// rebuild the layout. Spaces on either side of a Unicode separator are data.
for (const lines of [false, true]) {
  const record = '{"group":"keep",\r"status":"draft",\r"area  \\u2028  name":"East   \\u2028  Bay  \\u2029   Pier"}';
  const original = lines ? record + '\r\n' : record.replaceAll('\r', '\r\n') + '\r\n';
  if (lines) assert.deepEqual(readLines(original), jq(original, '.'));
  const doc = await openDocument(new File([original], lines ? 'notes.jsonl' : 'notes.json'), 'auto');
  if (lines) await doc.scan(query);
  const batch = await doc.prepareBatch({ scope: lines ? 'results' : 'file', action: 'field',
    field: 'status', replacement: '{"reviewed":true}' });
  doc.applyBatch({ token: batch.token });
  const records = jq(original, 'map(if .group == "keep" then .status = {reviewed: true} else . end)');
  const output = await doc.export().text();
  assert.deepEqual(lines ? readLines(output) : jq(output, '.'), records);
}
console.log('jq verified filtered edits, stable sorting, JSON and JSONL copies, undo, redo, reopening and Unicode spacing.');
