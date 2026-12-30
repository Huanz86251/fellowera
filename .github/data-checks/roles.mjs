import assert from 'node:assert/strict';
import { json } from 'node:stream/consumers';
import { argv, stdin } from 'node:process';

if (argv.includes('--fallback')) delete Intl.Segmenter;
const { openDocument } = await import('../../src/data/document.js');
const runs = [];
for (const { name, messages, filters } of await json(stdin)) {
  const source = JSON.stringify({ messages });
  for (const kind of ['json', 'lines']) {
    const file = new File([source], kind === 'json' ? 'feed.json' : 'feed.jsonl');
    const doc = await openDocument(file, kind);
    const ref = kind === 'json' ? { path: [] } : { path: [], row: 0 };
    const { roles } = await doc.transcript({ ref, offset: 0, limit: 30 });
    const samples = [];
    for (const role of ['', ...filters, ...structuredClone(roles)]) {
      const rows = [];
      const sizes = [];
      const totals = [];
      for (const offset of [0, 30]) {
        const page = await doc.transcript({ ref, role, offset, limit: 30 });
        assert.equal(page.unrecognized, 0);
        assert.deepEqual(page.roles, roles);
        assert.ok(JSON.stringify(page).length < 16_384);
        sizes.push(page.rows.length);
        totals.push(page.total);
        rows.push(...page.rows.map((row) => [row.index, row.text]));
      }
      samples.push({ rows, sizes, totals });
    }
    assert.equal(await doc.export().text(), source);
    runs.push({ name, kind, options: roles.length, samples });
  }
}
console.log(JSON.stringify(runs));
