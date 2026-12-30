import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { openDocument } from '../../src/data/document.js';
import { limits } from '../../src/data/json.js';

// The independent reader enforces the same limit on complete, valid documents.
// Check the serialized result too. Quoted brackets do not count as containers.
function accepted(text) {
  const result = execFileSync('perl', ['-MJSON::PP', '-0777', '-e', `
    my $reader = JSON::PP->new->max_depth(shift @ARGV);
    my $text = <STDIN>;
    eval { $reader->decode($text) };
    die $@ if $@ && $@ !~ /max_depth|nesting level/;
    print $@ ? "too deep" : "accepted";
  `, String(limits.jsonDepth)], { input: text, encoding: 'utf8', timeout: 10000 });
  return result === 'accepted';
}

let compared = 0;
for (const mode of ['json', 'lines']) {
  const name = mode === 'lines' ? 'tree.jsonl' : 'tree.json';
  const ref = key => ({ path: [key], ...(mode === 'lines' && { row: 0 }) });
  for (const action of ['set', 'add', 'batch', 'move', 'wrap']) {
    if (action === 'wrap' && mode !== 'lines') continue;
    for (const delta of [-1, 0, 1]) {
      const list = action === 'move' || action === 'add';
      const depth = limits.jsonDepth + delta - (list ? 2 : 1);
      const start = action === 'batch' || action === 'move' ? '{"k":' : '[';
      const end = start === '[' ? ']' : '}';
      const text = start.repeat(depth) + JSON.stringify('"[[[{') + end.repeat(depth);
      const wrapped = action === 'wrap';
      const expected = wrapped ? '[' + text + ']' : list ? '{"list":[' + text + ']}' : '{"branch":' + text + '}';
      const fits = accepted(expected);
      assert.equal(fits, delta <= 0);
      const source = wrapped ? text : list ? (action === 'move' ? '{"extra":' + text + ',"list":[]}' : '{"list":[]}') : '{"branch":0}';
      const original = new File([source], name);
      const doc = await openDocument(original, mode);
      const perform = async () => {
        if (wrapped) return (await doc.convert({ scope: 'file', format: 'json' })).blob;
        if (action === 'batch') {
          const plan = await doc.prepareBatch({ scope: 'file', action: 'field', field: 'branch', replacement: text });
          await doc.applyBatch({ token: plan.token });
        } else if (action === 'move') {
          await doc.edit({ ref: ref('extra'), edit: { action, target: ref('list') } });
        } else {
          await doc.edit({ ref: ref(list ? 'list' : 'branch'), edit: { action, text } });
        }
        return doc.export();
      };
      if (fits) {
        const output = await perform();
        const actual = await output.text();
        assert.ok(accepted(actual), name + ' ' + action);
        assert.deepEqual(JSON.parse(actual), JSON.parse(expected));
      } else {
        await assert.rejects(perform(), { issue: 'json-depth' }, name + ' ' + action);
        assert.equal(await doc.export().text(), source);
        assert.equal(doc.info.revision, 0);
      }
      compared++;
    }
  }
}
console.log('Perl JSON::PP verified ' + compared + ' edits and conversions at the nesting limit.');
