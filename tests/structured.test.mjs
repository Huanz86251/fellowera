import test from 'node:test';
import assert from 'node:assert/strict';
import { inferSchema, validateSchema } from '../src/data/schema.js';
import { EditHistory, atPath, boundedEditText, boundedText, formatJson, jsonPointer, limits, mutation, parseDocumentJson, parseJson, pathLabel, readableJsonPointerFragment, readPath, summarize, webLink } from '../src/data/json.js';
import { openDocument, openPastedDocument } from '../src/data/document.js';
import { LinesDocument, indexLines, readChunkBytes } from '../src/data/lines.js';
import { xmlPreview } from '../src/reader/xml.js';
import { normalizeSearchNumbers, prepareSearch } from '../src/data/search.js';
import { readPrintedPage, printedTextStream } from '../src/pdf/text-accents.js';
import { findPageOccurrence, searchTextProjection } from '../src/pdf/reader-find.js';
import { locateText, pageRunLimit, pageTextLimit, readingLayout, textMatches, textOccurrence } from '../src/pdf/layout.js';
import { conversation, readingSummary, transcriptPage } from '../src/data/reading.js';
import { repairJson } from '../src/data/operations.js';
import { card, layoutTree, zoomTransform } from '../src/reader/graph-layout.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { ExcelBook } from '../src/spreadsheet/ooxml.js';

const file = (data, filename = 'data.jsonl') => new File([data], filename);
const row = (id, path = []) => ({ row: id, path });
const root = { path: [] };
const query = { term: '', scope: 'all', path: '', op: 'exists', issue: 'any', caseSensitive: false, value: '' };

test('XML formatting preserves mixed text, declarations, spaces and inline code', () => {
  for (const value of [
    '<p><b><i/></b> after</p>',
    '<p>before <b><i/></b></p>',
    '<p><i/>&#32;<i/></p>',
    '<p xml:space="preserve"><a><b/></a><c/></p>',
    '<p><a><b/></a><![CDATA[<!DOCTYPE text>]]></p>',
    '<p a="&#10;">line&#13;break</p>',
  ]) assert.equal(xmlPreview(value), value);
  const doc = '<?xml version="1.0"?>\r\n<!-- <!DOCTYPE example> --><?two < ? > ?><n:r xmlns:n="urn:n"><n:i a=">"/></n:r>';
  const formatted = '<?xml version="1.0"?>\n<!-- <!DOCTYPE example> -->\n<?two < ? > ?>\n<n:r xmlns:n="urn:n">\n  <n:i a=">"/>\n</n:r>';
  assert.equal(xmlPreview(doc), formatted);
  assert.equal(xmlPreview(formatted), formatted);
  assert.throws(() => xmlPreview('<!DOCTYPE note><note/>'), { issue: 'xml-doctype' });
  assert.throws(() => xmlPreview('<note><n:x/></note>'), { issue: 'xml-syntax' });
  assert.throws(() => xmlPreview('<note>ok</note><extra/>'), { issue: 'xml-syntax' });
  const large = '<r><child/><!--' + 'x'.repeat(limits.editChars - 23) + '--></r>';
  assert.ok(large.length < limits.editChars);
  assert.equal(xmlPreview(large), large);
});

test('preserves JSON numeric tokens and treats reserved object keys as data', () => {
  const source = '{"__proto__":{"nested":9007199254740997},"number":-0.00e+77,"array":[1]}';
  const value = parseJson(source);
  assert.equal(String(atPath(value, ['__proto__', 'nested'])), '9007199254740997');
  assert.equal(atPath(value, ['array', 'length']), undefined);
  assert.equal(atPath(value, ['constructor']), undefined);
  assert.equal(formatJson(value), source);
  assert.throws(() => parseJson('{"x":1,"x":2}'), /Duplicate key/);
});

test('round-trips paths containing quotes, slashes, empty keys and array indices', () => {
  const path = ['~x/y', 12, '', 'a.b', 'd"e', 'items'];
  assert.deepEqual(readPath(pathLabel(path)), path);
  assert.deepEqual(readPath(jsonPointer(path)), path.map(String));
  assert.throws(() => readPath('/illegal~x'), /JSON Pointer/);
  assert.throws(() => readPath('foo[*]'), /Use a path/);
});

test('locates explicit JSON Pointers with literal whitespace and escaped field names', async () => {
  const record = '{"foo":"plain","foo ":"trailing","a~b/c ":"escaped"}';
  for (const mode of ['json', 'lines']) {
    const lines = mode === 'lines';
    const doc = await openDocument(file(lines ? '{"foo":"first record"}\nbroken\n' + record : record), mode);
    const ref = lines ? row(2) : root;
    for (const [pointer, key, value] of [
      ['/foo ', 'foo ', 'trailing'], ['/foo', 'foo', 'plain'], ['/a~0b~1c ', 'a~b/c ', 'escaped'], ['  $.foo  ', 'foo', 'plain'],
    ]) {
      const selected = await doc.locate({ ref, path: pointer });
      assert.deepEqual(selected, { ...ref, path: [key] });
      assert.equal((await doc.describe({ ref: selected, expanded: true, limit: 0 })).fullString, value);
    }
  }
});

test('recognizes only absolute HTTP(S) hyperlinks without credentials', () => {
  assert.equal(webLink('https://example.com/path?q=2'), 'https://example.com/path?q=2');
  for (const text of ['javascript:void(0)', '//example.com', 'data:text/plain,hello', 'https://person@example.com', 'https://example.com/a b'])
    assert.equal(webLink(text), undefined);
});

test('finds the original text around Unicode case-insensitive name and value matches', async () => {
  const focus = 'AnKaRa-271';
  const lead = 'İ'.repeat(210);
  const key = lead + '|' + focus + '|end';
  const value = lead + '|' + focus + '|tail';
  const source = JSON.stringify({ name: value, [key]: true });
  for (const mode of ['json', 'lines']) {
    const lines = mode === 'lines';
    const doc = await openDocument(file(lines ? '{}\n' + source + '\n' : source), mode);
    for (const [scope, path, suffix] of [['keys', [key], 'end'], ['values', ['name'], 'tail']]) {
      assert.equal((await doc.scan({ ...query, scope, term: focus.toLowerCase() })).total, 1);
      const [match] = await doc.results({ offset: 0, limit: 1 });
      assert.deepEqual(match.ref, { ...(lines && { row: 1 }), path });
      assert.equal(match.hit, '…' + 'İ'.repeat(21) + '|' + focus + '|' + suffix);
    }
    assert.equal((await doc.scan({ ...query, scope: 'values', term: 'ankara-271', caseSensitive: true })).total, 0);
    assert.equal(await doc.export().text(), lines ? '{}\n' + source + '\n' : source);
  }
});

test('JSON and JSONL search trims partial graphemes around matched keys and values', async () => {
  const context = 'a'.repeat(21) + 'Straße' + 'b'.repeat(35);
  const text = 'İ'.repeat(200) + '🧪' + context + 'e\u0301nd';
  for (const mode of ['json', 'lines']) {
    const source = JSON.stringify({ [text]: text }) + (mode === 'lines' ? '\n' : '');
    const doc = await openDocument(file(source), mode);
    for (const scope of ['keys', 'values']) {
      assert.equal((await doc.scan({ ...query, scope, term: 'strasse' })).total, 1);
      const [match] = await doc.results({ offset: 0, limit: 1 });
      assert.equal(match.hit, '…' + context + '…');
      assert.deepEqual(match.ref, mode === 'lines' ? row(0, [text]) : { path: [text] });
    }
    assert.equal(await doc.export().text(), source);
  }
});

test('JSON summaries and duplicate key notices keep complete characters within their length limits', () => {
  const prefix = 'x'.repeat(107);
  for (const cluster of ['🧪', 'e\u0301', '👩‍💻', '🇨🇦', '\r\n']) {
    const text = prefix + cluster + 'end';
    const summary = summarize(text);
    assert.equal(summary.preview, prefix);
    assert.equal(summary.length, text.length);
    assert.equal(summary.truncated, true);
    assert.equal(summarize(text, prefix.length + cluster.length).preview, prefix + cluster);
  }
  assert.equal(summarize(prefix + 'abc').preview, prefix + 'a');
  const key = 'x'.repeat(95) + '🧪';
  const parsed = parseDocumentJson('{"' + key + '":1,"' + key + '":2}');
  assert.equal(parsed.duplicateKeys.key, 'x'.repeat(95) + '…');
  assert.equal(String(parsed.value[key]), '2');
});

test('reversible edits preserve dictionary order and prevent inherited property access', () => {
  const box = { value: parseJson('{"a":1,"b":2,"c":3}') };
  const history = new EditHistory();
  history.commit(mutation(box, ['b'], { action: 'rename', name: '__proto__' }));
  assert.equal(formatJson(box.value), '{"a":1,"__proto__":2,"c":3}');
  assert.equal(Object.getPrototypeOf(box.value), Object.prototype);
  history.commit(mutation(box, ['a'], { action: 'remove' }));
  history.undo();
  assert.equal(formatJson(box.value), '{"a":1,"__proto__":2,"c":3}');
  history.undo();
  assert.equal(formatJson(box.value), '{"a":1,"b":2,"c":3}');
  history.redo();
  history.markSaved();
  assert.equal(history.state.dirty, false);
  history.undo();
  assert.equal(history.state.dirty, true);
  history.commit(mutation(box, ['a'], { action: 'set', text: '100' }));
  assert.deepEqual(history.state, { edits: 1, dirty: true, canUndo: true, canRedo: false });
});

test('reports the actual renamed branch on undo and redo in JSON and JSONL', async () => {
  const text = '{"group":{"sample / ":[{"code":9007199254740993123}]},"label":"before"}';
  for (const mode of ['json', 'lines']) {
    const lines = mode === 'lines';
    const document = await openDocument(file(lines ? '{"group":{}}\r\n' + text : text), mode);
    const from = { ...(lines && { row: 1 }), path: ['group', 'sample / '] };
    const to = { ...from, path: ['group', ''] };
    await document.edit({ ref: from, edit: { action: 'rename', name: '' } });
    await document.edit({ ref: { ...from, path: ['label'] }, edit: { action: 'set', text: '"after"' } });
    assert.equal(document.undo().renamedBranch, undefined);
    assert.deepEqual(document.undo().renamedBranch, { from: to, to: from });
    assert.equal((await document.describe({ ref: { ...from, path: [...from.path, 0, 'code'] } })).node.preview, '9007199254740993123');
    assert.deepEqual(document.redo().renamedBranch, { from, to });
    assert.equal((await document.describe({ ref: { ...to, path: [...to.path, 0, 'code'] } })).node.preview, '9007199254740993123');
    assert.equal(document.redo().renamedBranch, undefined);
  }
});

test('reports canonical JSON deletion and restoration even when an array index is reused', async () => {
  const text = '\ufeff{"runs":[{"rows":[{"id":"0001","score":9007199254740993123}]},' +
    '{"rows":[{"id":"0002","score":7}]}],"status":"kept"}\r\n';
  const source = file(text, 'survey.json');
  const removed = { path: ['runs', 0] };
  const oldRecord = { path: ['runs', 0, 'rows', 0, 'id'] };
  const live = await openDocument(source, 'json');
  const edit = await live.edit({ ref: { path: ['runs', '0'] }, edit: { action: 'remove' } });
  assert.deepEqual(edit.info.removedBranch, removed);
  const edited = await live.export().text();
  assert.deepEqual(JSON.parse(edited), { runs: [{ rows: [{ id: '0002', score: 7 }] }], status: 'kept' });
  const restored = await openDocument(source, 'json');
  await restored.restoreRecovery(live.recovery().checkpoint);
  assert.equal(await restored.export().text(), edited);
  assert.deepEqual(restored.undo().restoredBranch, removed);
  assert.deepEqual(await restored.export().arrayBuffer(), await source.arrayBuffer());
  assert.equal((await restored.describe({ ref: oldRecord })).node.preview, '0001');
  assert.deepEqual(restored.redo().removedBranch, removed);
  assert.equal((await restored.describe({ ref: oldRecord })).node.preview, '0002');
  assert.equal(await restored.export().text(), edited);
  assert.equal(restored.redo().removedBranch, undefined);

  const object = await openDocument(file('{"runs":{"0":[],"1":[]}}', 'numbered-fields.json'), 'json');
  assert.deepEqual((await object.edit({ ref: removed, edit: { action: 'remove' } })).info.removedBranch,
    { path: ['runs', '0'] });
  assert.equal(object.undo().restoredBranch, undefined);
});

test('reports canonical JSON move paths through checkpoint reopen, undo and redo', async () => {
  const text = '\ufeff{"groups":[{"id":"Moved","value":9007199254740993123},{"id":"Middle"},' +
    '{"id":"Destination","children":[{"id":"First"},{"id":"Second"}]}]}\r\n';
  const source = file(text, 'branches.json');
  const old = { path: ['groups', 0] };
  const current = { path: ['groups', 1, 'children', 0] };
  const from = { path: ['groups', '0'] };
  const target = { path: ['groups', '2', 'children', '0'] };
  const live = await openDocument(source, 'json');
  const edited = await live.edit({ ref: from, edit: { action: 'move', target, placement: 'before' } });
  assert.deepEqual(edited.target, current);
  assert.deepEqual(edited.info.movedBranch, { from: old, to: current });
  assert.equal((await live.describe({ ref: { path: [...current.path, 'value'] } })).node.preview, '9007199254740993123');
  const changed = await live.export().text();

  const reopened = await openDocument(source, 'json');
  await reopened.restoreRecovery(live.recovery().checkpoint);
  assert.equal(await reopened.export().text(), changed);
  assert.deepEqual(reopened.undo().movedBranch, { from: current, to: old });
  assert.deepEqual(await reopened.export().arrayBuffer(), await source.arrayBuffer());
  assert.deepEqual(reopened.redo().movedBranch, { from: old, to: current });
  assert.equal(await reopened.export().text(), changed);
});

test('normal JSON opens as scalar, array or object, including pasted auto detection', async () => {
  for (const source of ['null', '123', '"hello"', '[1,2]', '{"data":[]}', 'false', ' \n{ "foo": 3 }\n']) {
    const doc = await openDocument(file(source, 'clipboard.txt'), 'auto');
    assert.equal(doc.mode, 'json');
    assert.equal(await doc.export().text(), source);
  }
  const lines = await openDocument(file('{"a":3}\n{"a":4}', 'clipboard.txt'), 'auto');
  assert.equal(lines.mode, 'lines');
  assert.equal(lines.info.total, 2);
  await assert.rejects(openDocument(file('{"a":', 'broken.json'), 'auto'), /Invalid JSON/);
});

test('restores exact JSON edits, saved revision, and redo without converting numeric tokens', async () => {
  const source = file('\ufeff{ "rank ": 9007199254740993123, "note": "before" }\r\n', 'draft.json');
  const live = await openDocument(source, 'json');
  assert.deepEqual(live.recovery(), { revision: 0, checkpoint: null });
  await live.edit({ ref: { path: ['rank '] }, edit: { action: 'rename', name: '$rank ' } });
  await live.edit({ ref: { path: ['note'] }, edit: { action: 'set', text: '"after · 编辑 🧪"' } });
  live.markSaved({ revision: live.info.revision });
  live.undo();
  const { revision, checkpoint } = structuredClone(live.recovery());
  assert.equal(revision, live.info.revision);
  const restored = await openDocument(source, 'json');
  await restored.restoreRecovery(checkpoint);
  assert.deepEqual(restored.info, live.info);
  assert.equal(await restored.export().text(), '{ "$rank ": 9007199254740993123, "note": "before" }\r\n');
  assert.equal(restored.redo().dirty, false);
  assert.equal(await restored.export().text(), '{ "$rank ": 9007199254740993123, "note": "after · 编辑 🧪" }\r\n');
  restored.undo();
  restored.undo();
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
  const stale = await openDocument(source, 'json');
  await assert.rejects(stale.restoreRecovery({ ...checkpoint, revision: revision + 1 }), { issue: 'recovery-invalid' });
  const malformed = structuredClone(checkpoint);
  malformed.operations.push(['undo', { unexpected: true }]);
  malformed.revision++;
  await assert.rejects(stale.restoreRecovery(malformed), { issue: 'recovery-invalid' });
  const wrongPath = structuredClone(checkpoint);
  wrongPath.operations[0][1].ref.path = 'rank ';
  await assert.rejects(stale.restoreRecovery(wrongPath), { issue: 'recovery-invalid' });
  assert.deepEqual(stale.recovery(), { revision: 0, checkpoint: null });
  await stale.restoreRecovery(checkpoint);
  assert.deepEqual(stale.info, live.info);
});

test('restores edited JSONL physical records and the exact prepared batch across a filter change', async () => {
  const original = '\ufeff{"note":"first","group":"old"}\r\n' +
    '{"note":"keep me","group":"pick","id":9007199254740993123}\n' +
    '{"note":"keep me","group":"other"}\r\nmalformed';
  const source = file(original);
  const live = await openDocument(source, 'lines');
  await live.edit({ ref: row(0), edit: { action: 'remove' } });
  await live.scan({ ...query, path: '/group', op: 'equals', value: 'pick' });
  const batch = await live.prepareBatch({ scope: 'results', ref: row(1), action: 'replace', find: 'keep me', replacement: 'changed' });
  assert.equal(batch.records, 1);
  await live.scan({ ...query, path: '/group', op: 'equals', value: 'other' });
  live.applyBatch({ token: batch.token });
  const restored = await openDocument(source, 'lines');
  await restored.restoreRecovery(structuredClone(live.recovery().checkpoint));
  assert.deepEqual(restored.info, live.info);
  assert.equal((await restored.describe({ ref: row(1, ['note']), source: true })).raw, '"changed"');
  assert.equal((await restored.describe({ ref: row(2, ['note']), source: true })).raw, '"keep me"');
  assert.equal((await restored.describe({ ref: row(3) })).issue, 'record-syntax');
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await live.export().arrayBuffer()));
  restored.undo();
  assert.equal((await restored.describe({ ref: row(1, ['note']), source: true })).raw, '"keep me"');
  restored.undo();
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
  restored.redo();
  restored.redo();
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await live.export().arrayBuffer()));
  const malformed = structuredClone(live.recovery().checkpoint);
  malformed.operations[1][1].rows[0] = 0;
  const stale = await openDocument(source, 'lines');
  await assert.rejects(stale.restoreRecovery(malformed), { issue: 'recovery-invalid' });
});

test('checkpoints original JSONL after the journal limit and replays a divergent batch', async () => {
  const original = '\ufeff{"note":"before","exact":9007199254740993123}\r\n{"note":"before"}';
  const source = file(original);
  const live = await openDocument(source, 'lines');
  await live.edit({ ref: row(1, ['note']), edit: { action: 'set', text: '"temporary"' } });
  for (let repeat = 0; repeat < 2047; repeat++) {
    live.undo();
    live.redo();
  }
  live.undo();
  assert.equal(live.recovery().checkpoint.version, 1);
  assert.equal(live.recovery().checkpoint.operations.length, 4096);
  assert.equal(live.redo().dirty, true);
  assert.throws(() => live.recovery(), { issue: 'recovery-size' });

  live.undo();
  const { revision, checkpoint } = live.recovery();
  assert.deepEqual(checkpoint, { version: 2, mode: 'lines', revision, operations: [], base: { revision, dirty: false } });
  const pristine = await openDocument(source, 'lines');
  await pristine.restoreRecovery(checkpoint);
  assert.equal(pristine.info.revision, revision);
  assert.equal(pristine.info.dirty, false);
  assert.equal(pristine.info.canRedo, false);
  assert.deepEqual(new Uint8Array(await pristine.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));

  assert.equal(live.info.canRedo, true);
  live.redo();
  assert.equal((await live.describe({ ref: row(1, ['note']) })).node.preview, 'temporary');
  assert.throws(() => live.recovery(), { issue: 'recovery-size' });
  live.undo();

  const batch = await live.prepareBatch({ scope: 'selection', ref: row(1), action: 'field', field: '/note', replacement: '"checked"' });
  assert.equal(batch.records, 1);
  live.applyBatch({ token: batch.token });
  assert.equal(live.info.canRedo, false);
  const branch = live.recovery().checkpoint;
  assert.deepEqual(branch.base, { revision: live.info.revision - 1, dirty: false });
  assert.deepEqual(branch.operations.map(([action]) => action), ['batch']);
  const restored = await openDocument(source, 'lines');
  await assert.rejects(restored.restoreRecovery({ ...branch, base: { ...branch.base, revision: branch.base.revision + 1 } }), {
    issue: 'recovery-invalid',
  });
  await restored.restoreRecovery(structuredClone(branch));
  assert.deepEqual(restored.info, live.info);
  assert.equal(await restored.export().text(), original.slice(1).replace('{"note":"before"}', '{"note":"checked"}'));
  assert.equal(restored.undo().dirty, false);
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
  assert.equal(restored.redo().dirty, true);
  assert.equal((await restored.describe({ ref: row(1, ['note']) })).node.preview, 'checked');
});

test('keeps the encoded original and saved state when an overflowing JSON history is abandoned', async () => {
  const source = file(Buffer.from('{"note":"café","status":"waiting"}\r\n', 'latin1'), 'draft.json');
  const encoding = 'iso-8859-1';
  const open = () => openDocument(source, 'json', undefined, { encoding });
  const live = await open();
  await live.edit({ ref: { path: ['note'] }, edit: { action: 'set', text: '"draft"' } });
  live.markSaved({ revision: live.info.revision });
  for (let repeat = 0; repeat < 2047; repeat++) {
    live.undo();
    live.redo();
  }
  assert.equal(live.recovery().checkpoint.operations.length, 4096);
  assert.equal(live.info.dirty, false);
  live.undo();
  const pristine = live.recovery().checkpoint;
  assert.deepEqual(pristine.base, { revision: live.info.revision, dirty: true });
  assert.equal(pristine.encoding, encoding);
  const reopened = await open();
  await reopened.restoreRecovery(pristine);
  assert.equal(reopened.info.dirty, true);
  assert.equal((await reopened.describe({ ref: { path: ['note'] } })).node.preview, 'café');
  assert.deepEqual(new Uint8Array(await reopened.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
  assert.equal(reopened.markSaved({ revision: reopened.info.revision }).dirty, false);
  const downloaded = await open();
  await downloaded.restoreRecovery(reopened.recovery().checkpoint);
  assert.equal(downloaded.info.dirty, false);

  await live.edit({ ref: { path: ['status'] }, edit: { action: 'set', text: '"reviewed"' } });
  const restored = await open();
  await restored.restoreRecovery(live.recovery().checkpoint);
  assert.deepEqual(restored.info, live.info);
  assert.equal((await restored.describe({ ref: { path: ['status'] } })).node.preview, 'reviewed');
  assert.equal(restored.undo().dirty, true);
  assert.deepEqual(new Uint8Array(await restored.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
});

test('recognizes and indexes a large UTF-8 JSONL paste in one byte scan', async () => {
  const first = '\uFEFF{"title":"出庫一","payload":"' + '漢'.repeat(1_400_000) + '"}\r\n';
  const last = '{"title":"出庫二","id":9007199254740993125}';
  const source = file(first + '\r\n' + last, 'clipboard.json');
  assert.ok(first.length > limits.editChars && Buffer.byteLength(first) > readChunkBytes);
  let read = 0;
  const slice = source.slice.bind(source);
  source.slice = (...args) => {
    const chunk = slice(...args);
    read += chunk.size;
    return chunk;
  };
  const opened = await openPastedDocument(source, 'json', 'clipboard-2.jsonl');
  const { document } = opened;
  assert.equal(opened.detectedLines, true);
  assert.equal(read, source.size);
  assert.equal(document.mode, 'lines');
  assert.equal(document.info.name, 'clipboard-2.jsonl');
  assert.equal(document.info.physicalCount, 3);
  assert.equal((await document.describe({ ref: row(1) })).issue, 'record-blank');
  assert.equal((await document.describe({ ref: row(2, ['id']) })).node.preview, '9007199254740993125');
  assert.deepEqual(new Uint8Array(await document.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
});

test('keeps explicit JSONL repair and complete JSON paste fallbacks', async () => {
  const formatted = '{\n  "item": ["' + '字'.repeat(limits.editChars) + '"]\n}';
  const json = await openPastedDocument(file(formatted, 'clipboard.jsonl'), 'lines', 'clipboard.json');
  assert.equal(json.detectedLines, undefined);
  assert.equal(json.document.mode, 'json');
  assert.equal(json.document.info.name, 'clipboard.json');
  assert.equal(await json.document.export().text(), formatted);

  const broken = '{"x":1}\n\uFEFF{"x":2}\nbroken\n{"x":4}';
  const lines = await openPastedDocument(file(broken), 'lines', 'clipboard.json');
  assert.equal(lines.detectedLines, undefined);
  assert.equal(lines.document.info.physicalCount, 4);
  assert.equal((await lines.document.describe({ ref: row(1) })).issue, 'record-bom');
  assert.equal((await lines.document.describe({ ref: row(2) })).issue, 'record-syntax');
  assert.equal(await lines.document.export().text(), broken);
  await assert.rejects(openPastedDocument(file(broken, 'clipboard.json'), 'json', 'clipboard.jsonl'), SyntaxError);

  const tooLong = new File(['1', ' '.repeat(limits.lineBytes - 1), '\n2'], 'clipboard.jsonl');
  const oversized = await openPastedDocument(tooLong, 'lines', 'clipboard.json');
  assert.equal(oversized.detectedLines, undefined);
  assert.equal((await oversized.document.describe({ ref: row(0) })).issue, 'record-size');
});

test('auto detects a complete JSONL record at EOF without a final line break', async () => {
  const header = 'Dispatch note: été\r\n';
  const record = '{"code":"00017","quantity":3}';
  const boundary = header + ' '.repeat(65536 - Buffer.byteLength(header + record)) + record;
  for (const source of [header + record, header + record + '\n', boundary, boundary + ' ']) {
    const document = await openDocument(file(source, 'dispatch.txt'), 'auto');
    assert.equal(document.mode, 'lines');
    assert.equal(document.info.physicalCount, 2);
    assert.equal(await document.export().text(), source);
  }
});

test('auto detects a long first JSONL record across the format sample and preserves the native copy', async () => {
  const lead = '\uFEFF{"id":"00017","comment":"備考 🧪 ';
  const ending = '"}\r\n';
  const next = '{"id":"00018","sequence":9007199254740993125}\n{"id":"00019","ready":false}';
  for (const firstBytes of [65_536, 65_537, 1_100_000]) {
    const first = lead + 'x'.repeat(firstBytes - Buffer.byteLength(lead + ending)) + ending;
    const original = file(first + next, 'shipments.txt');
    const document = await openDocument(original, 'auto');
    assert.equal(document.mode, 'lines');
    assert.equal(document.info.physicalCount, 3);
    assert.equal((await document.describe({ ref: row(0, ['id']) })).node.preview, '00017');
    assert.equal((await document.describe({ ref: row(1, ['sequence']) })).node.preview, '9007199254740993125');
    assert.equal((await document.describe({ ref: row(2, ['ready']) })).node.preview, 'false');
    assert.equal(Buffer.compare(Buffer.from(await document.export().arrayBuffer()), Buffer.from(await original.arrayBuffer())), 0);
  }
});

test('uses the native JSONL byte limit when completing the automatic format sample', async () => {
  const lead = '\uFEFF{"id":"00017","comment":"';
  const ending = '"}\r\n';
  const content = 'x'.repeat(limits.lineBytes - Buffer.byteLength(lead + ending));
  const suffix = ending + '{"id":"00018"}';
  const exact = new File([lead, content, suffix], 'shipments.txt');
  const document = await openDocument(exact, 'auto');
  assert.equal(document.info.physicalCount, 2);
  assert.equal((await document.describe({ ref: row(0, ['id']) })).node.preview, '00017');

  const overflow = new File([lead, content, 'x', suffix], 'shipments.txt');
  await assert.rejects(openDocument(overflow, 'auto'), /Could not detect the format/);
  const lines = await openDocument(overflow, 'lines');
  assert.equal((await lines.describe({ ref: row(0) })).issue, 'record-size');
  assert.equal((await lines.describe({ ref: row(1, ['id']) })).node.preview, '00018');
});

test('auto detection ignores a JSONL sample tail that ends before EOF', async () => {
  const header = 'Dispatch note: été\r\n';
  const record = '{"code":"00017"}';
  const padding = ' '.repeat(65536 - Buffer.byteLength(header + record));
  const source = header + padding + record + ' continues here';
  await assert.rejects(openDocument(file(source, 'dispatch.txt'), 'auto'), /Could not detect the format/);
});

test('previews and applies one literal string at the reviewed revision and keeps the original bytes for undo', async () => {
  const selected = 'mark/~ ';
  const record = '{"mark/~ ":"  原值\\r\\n  ","mark/~":"neighbor","number":9007199254740993123,"decimal":-0.00e+77}';
  const prefix = Buffer.concat([Buffer.from('\uFEFF{"mark/~ ":"first"}\r\n'), Buffer.from([0xff, 13, 10])]);
  const suffix = Buffer.from(' {"mark/~ ":"last"} ');
  for (const mode of ['json', 'lines']) {
    const lines = mode === 'lines';
    const source = lines ? Buffer.concat([prefix, Buffer.from(record + '\r\n'), suffix]) : Buffer.from('  ' + record + '\n');
    const doc = await openDocument(file(source), mode);
    const ref = lines ? row(2, [selected]) : { path: [selected] };
    const request = { ref, expectedRevision: doc.info.revision, value: '' };
    const prior = doc.info;
    assert.deepEqual(await doc.previewStringEdit(request), { before: '  原值\r\n  ', after: '' });
    assert.deepEqual(await doc.previewStringEdit({ ...request, value: ' \t\r ' }), { before: '  原值\r\n  ', after: ' \t\r ' });
    await assert.rejects(doc.previewStringEdit({ ...request, value: 2 }), { issue: 'draft-type' });
    await assert.rejects(doc.previewStringEdit({ ...request, ref: { ...ref, path: ['number'] } }), { issue: 'draft-type' });
    assert.deepEqual(doc.info, prior);
    assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), source);

    const { target, info } = await doc.edit({ ref, expectedRevision: request.expectedRevision, edit: { action: 'set', text: '""' } });
    assert.deepEqual(target, ref);
    assert.equal(info.revision, 1);
    assert.equal(info.edits, 1);
    assert.deepEqual(await doc.previewStringEdit({ ...request, expectedRevision: 1, value: '1e309' }), { before: '', after: '1e309' });
    const bytes = Buffer.from(await doc.export().arrayBuffer());
    const exported = parseJson(lines ? bytes.toString('utf8').split('\r\n')[2] : bytes.toString('utf8'));
    assert.equal(exported[selected], '');
    assert.equal(exported['mark/~'], 'neighbor');
    assert.equal(String(exported.number), '9007199254740993123');
    assert.equal(String(exported.decimal), '-0.00e+77');
    if (lines) {
      assert.deepEqual(bytes.subarray(0, prefix.length), prefix);
      assert.deepEqual(bytes.subarray(-suffix.length), suffix);
    }
    assert.equal(doc.undo().revision, 2);
    assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), source);
    await assert.rejects(doc.previewStringEdit(request), { issue: 'stale-target' });
    await assert.rejects(doc.edit({ ref, expectedRevision: request.expectedRevision, edit: { action: 'set', text: '"old proposal"' } }),
      { issue: 'stale-target' });
    assert.equal(doc.info.revision, 2);
    assert.equal(doc.info.canUndo, false);
    assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), source);
  }
});

test('checks the edit revision after asynchronous line preparation', async () => {
  const source = '{"status":"original"}\n';
  const doc = await openDocument(file(source), 'lines');
  const ref = row(0, ['status']);
  const requested = ['first reader', 'second reader'];
  const results = await Promise.allSettled(requested.map((value) =>
    doc.edit({ ref, expectedRevision: 0, edit: { action: 'set', text: JSON.stringify(value) } })));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.find(({ status }) => status === 'rejected').reason.issue, 'stale-target');
  const accepted = requested[results.findIndex(({ status }) => status === 'fulfilled')];
  assert.equal((await doc.describe({ ref, expanded: true, limit: 0 })).fullString, accepted);
  assert.equal(doc.info.revision, 1);
  assert.equal(doc.info.edits, 1);
  doc.undo();
  assert.equal(await doc.export().text(), source);
});

test('checks the native JSONL line limit while previewing a string', async () => {
  const template = '{"note":"x","padding":""}\r\n';
  const padding = 'x'.repeat(limits.lineBytes - Buffer.byteLength(template));
  const source = Buffer.from(JSON.stringify({ note: 'x', padding }) + '\r\n');
  assert.equal(source.length, limits.lineBytes);
  const doc = await openDocument(file(source), 'lines');
  const request = { ref: row(0, ['note']), expectedRevision: 0, value: 'xy' };
  await assert.rejects(doc.previewStringEdit(request), { issue: 'record-edit-size' });
  assert.deepEqual(await doc.previewStringEdit({ ...request, value: '' }), { before: 'x', after: '' });
  assert.equal(doc.info.revision, 0);
  assert.equal(doc.info.canUndo, false);
  assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), source);
});

test('edits a full final JSONL record without a newline and checks later changes to its boundaries', async () => {
  const head = '\ufeff0\r\n';
  const record = '{"note":"x","padding":"' + 'p'.repeat(limits.lineBytes - '{"note":"x","padding":""}'.length) + '"}';
  const source = new File([head, record], 'without-final-newline.jsonl');
  const doc = await openDocument(source, 'lines');
  const ref = row(1, ['note']);
  const request = { ref, expectedRevision: 0, value: 'y' };
  assert.deepEqual(await doc.previewStringEdit(request), { before: 'x', after: 'y' });
  await assert.rejects(doc.previewStringEdit({ ...request, value: 'é' }), { issue: 'record-edit-size' });
  await doc.edit({ ref, edit: { action: 'set', text: '"y"' } });
  const saved = doc.export();
  assert.equal(saved.size, source.size);
  assert.equal(Buffer.from(await saved.arrayBuffer()).toString(), head + record.replace('"x"', '"y"'));
  const reopened = await openDocument(file(saved), 'lines');
  assert.equal((await reopened.describe({ ref, source: true })).raw, '"y"');

  await doc.edit({ ref: root, edit: { action: 'append', text: '2' } });
  assert.throws(() => doc.export(), { issue: 'record-edit-size' });
  await assert.rejects(doc.previewStringEdit({ ...request, expectedRevision: doc.info.revision }), { issue: 'record-edit-size' });
  doc.undo();
  await doc.edit({ ref: row(0), edit: { action: 'remove' } });
  assert.throws(() => doc.export(), { issue: 'record-edit-size' });
  doc.undo();
  assert.equal(doc.export().size, saved.size);
});

test('counts the BOM when editing a JSONL record at the read limit', async () => {
  const template = '\uFEFF{"note":"x","message":"North\\r\\nSouth","padding":""}\r\n';
  const padding = 'x'.repeat(limits.lineBytes - Buffer.byteLength(template));
  const first = template.replace('""}', '"' + padding + '"}');
  const next = '{"id":"00042"}\n{"id":"00061"}';
  const source = new File([first, next], 'limit.jsonl');
  const doc = await openDocument(source, 'lines');
  const ref = row(0, ['note']);
  const request = { ref, expectedRevision: 0, value: 'é' };
  assert.equal(Buffer.byteLength(first), limits.lineBytes);
  await assert.rejects(doc.previewStringEdit(request), { issue: 'record-edit-size' });
  await assert.rejects(doc.edit({ ref, edit: { action: 'set', text: '"é"' } }), { issue: 'record-edit-size' });
  assert.equal(doc.info.revision, 0);
  assert.equal(doc.info.dirty, false);
  assert.equal(doc.export(), source);

  await doc.edit({ ref, edit: { action: 'set', text: '"y"' } });
  const saved = doc.export();
  assert.equal(saved.size, source.size);
  const expected = first.replace('"note":"x"', '"note":"y"') + next;
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await saved.arrayBuffer()), expected);
  const reopened = await openDocument(file(saved), 'lines');
  assert.equal((await reopened.describe({ ref, source: true })).raw, '"y"');
  assert.equal((await reopened.describe({ ref: row(1, ['id']), source: true })).raw, '"00042"');
});

test('refuses a JSONL copy that adds both the relocated BOM and an appended separator to a full record', async () => {
  const body = '"' + 'x'.repeat(limits.lineBytes - 3 - 2) + '"';
  const doc = await openDocument(file('\uFEFF1\n' + body), 'lines');
  await doc.edit({ ref: row(0), edit: { action: 'remove' } });
  assert.equal(doc.export().size, limits.lineBytes);
  await doc.edit({ ref: root, edit: { action: 'append', text: '2' } });
  assert.throws(() => doc.export(), { issue: 'record-edit-size' });
  assert.equal(doc.info.total, 2);
  assert.equal(doc.info.dirty, true);
  doc.undo();
  const reopened = await openDocument(file(doc.export()), 'lines');
  assert.equal(reopened.info.total, 1);
  assert.equal((await reopened.describe({ ref: row(0), limit: 0 })).issue, undefined);
});

test('indexes UTF-8 BOM, CRLF, blanks and the newline at a chunk boundary', async () => {
  const head = new TextEncoder().encode('\uFEFF1');
  const padding = new Uint8Array(readChunkBytes - head.length - 1).fill(32);
  const source = new File([head, padding, '\r\n\r\n"站点"\n'], 'chunked.ndjson');
  const index = await indexLines(source);
  assert.equal(index.ending, '\r\n');
  assert.deepEqual(index.starts.slice(0, 3), [0, readChunkBytes + 1, readChunkBytes + 3]);
  const doc = new LinesDocument(source, index);
  assert.equal(String((await doc.row(0)).value), '1');
  assert.equal((await doc.row(1)).state, 'blank');
  assert.equal((await doc.row(2)).value, '站点');
  assert.deepEqual(new Uint8Array(await doc.exportBlob().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
});

test('reopens a BOM-only JSONL copy as empty and appends its first record without a blank line', async () => {
  const document = await openDocument(file('\uFEFF{"id":1}\r\n'), 'lines');
  await document.edit({ ref: row(0), edit: { action: 'remove' } });
  const empty = document.export();
  assert.equal(document.info.total, 0);
  assert.deepEqual(new Uint8Array(await empty.arrayBuffer()), Uint8Array.of(239, 187, 191));

  const reopened = await openDocument(new File([empty], 'empty.jsonl'), 'auto');
  assert.equal(reopened.info.total, 0);
  await reopened.edit({ ref: root, edit: { action: 'append', text: '{"id":2}' } });
  const refilled = reopened.export();
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await refilled.arrayBuffer()), '\uFEFF{"id":2}');
  assert.equal((await openDocument(new File([refilled], 'refilled.jsonl'), 'auto')).info.total, 1);

  for (const source of ['\uFEFF\r\n', '\uFEFF  ']) {
    const blank = await openDocument(file(source), 'lines');
    assert.equal(blank.info.total, 1);
    assert.equal((await blank.describe({ ref: row(0) })).issue, 'record-blank');
  }
});

test('showing, filtering and fixing malformed records retains untouched bytes', async () => {
  const doc = await openDocument(file('\uFEFF{"id":1}\r\nbroken\r\n\r\n{"id":4}'), 'lines');
  const result = await doc.scan({ ...query, issue: 'issues' });
  assert.deepEqual(result.counts, { valid: 2, invalid: 1, blank: 1, oversize: 0 });
  assert.equal(result.total, 2);
  assert.equal((await doc.results({ offset: 0, limit: 1 }))[0].ref.row, 1);
  const malformed = await doc.describe({ ref: row(1), source: true });
  assert.equal(malformed.raw, 'broken');
  assert.equal(malformed.issue, 'record-syntax');
  assert.equal((await doc.describe({ ref: row(2), source: true })).issue, 'record-blank');
  await assert.rejects(doc.locate({ ref: row(1), path: '/id' }), { issue: 'record-unreadable' });
  await assert.rejects(doc.locate({ ref: row(0), path: '/id~2' }), { issue: 'path-pointer' });
  await assert.rejects(doc.locate({ ref: row(0), path: '/missing' }), { issue: 'path-missing' });
  await doc.edit({ ref: row(1), edit: { action: 'set', text: '{"id":2}' } });
  await doc.edit({ ref: row(2), edit: { action: 'remove' } });
  await doc.edit({ ref: root, edit: { action: 'append', text: '{"id":5}' } });
  assert.equal(doc.info.total, 4);
  assert.equal(doc.linePosition({ id: 3, filtered: false }), 2);
  const blob = await doc.export();
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer()), '\uFEFF{"id":1}\r\n{"id":2}\r\n{"id":4}\r\n{"id":5}');
  doc.undo();
  doc.undo();
  doc.undo();
  assert.equal(doc.info.dirty, false);
  assert.equal(await doc.export().text(), '{"id":1}\r\nbroken\r\n\r\n{"id":4}');
});

test('appending after a removed appended line still separates records', async () => {
  const doc = await openDocument(file('1'), 'lines');
  await doc.edit({ ref: root, edit: { action: 'append', text: '2' } });
  await doc.edit({ ref: row(1), edit: { action: 'remove' } });
  await doc.edit({ ref: root, edit: { action: 'append', text: '3' } });
  assert.equal(await doc.export().text(), '1\n3');
});

test('preserves mixed JSONL source terminators through edits and history', async () => {
  const first = '\uFEFF{ "keep": "00042" } \r\n';
  const second = '{"note":"pending 港","reading":9007199254740993125}\n';
  const third = '{"note":"pending west"}\r\n';
  const last = '{"note":"pending EOF"}';
  const source = first + second + third + last;
  const document = await openDocument(file(source, 'mixed.jsonl'), 'auto');
  const verifyCopy = async (expected) => assert.deepEqual(Buffer.from(await document.export().arrayBuffer()), Buffer.from(expected));
  const edited = source.replace('pending 港', 'pending 港 revised');
  await document.edit({ ref: row(1, ['note']), edit: { action: 'set', text: '"pending 港 revised"' } });
  await verifyCopy(edited);
  document.undo();
  await verifyCopy(source);
  document.redo();
  await verifyCopy(edited);

  const batch = await document.prepareBatch({ scope: 'file', action: 'replace', find: 'pending', replacement: 'checked' });
  assert.deepEqual([batch.records, batch.changed], [3, 3]);
  document.applyBatch({ token: batch.token });
  const updated = edited.replaceAll('pending', 'checked');
  await verifyCopy(updated);
  document.undo();
  await verifyCopy(edited);
  document.redo();
  await verifyCopy(updated);

  await document.edit({ ref: root, edit: { action: 'append', text: 'false' } });
  await document.edit({ ref: root, edit: { action: 'append', text: 'null' } });
  await verifyCopy(updated + '\r\nfalse\r\nnull');
  const reopened = await openDocument(file(document.export()), 'lines');
  assert.equal(reopened.info.total, 6);
  assert.equal((await reopened.describe({ ref: row(4) })).node.preview, 'false');
  document.undo();
  document.undo();
  await verifyCopy(updated);
  await document.edit({ ref: row(3), edit: { action: 'remove' } });
  const removed = updated.slice(0, -'{"note":"checked EOF"}'.length);
  await verifyCopy(removed);
  document.undo();
  await verifyCopy(updated);
  document.redo();
  await verifyCopy(removed);
});

test('preserves mixed JSONL terminators across byte chunks and index pages', async () => {
  const rows = Array(65_536).fill('0\n');
  const alternate = [31, 32, rows.length - 1, rows.length];
  for (const id of alternate.slice(0, -1)) rows[id] = '2\r\n';
  const prefix = '\uFEFF' + rows.join('');
  const padding = new Uint8Array(readChunkBytes - Buffer.byteLength(prefix + '2\r')).fill(32);
  const last = '"駅"\r\n';
  const source = new File([prefix, '2', padding, '\r\n', last], 'mixed.ndjson');
  const document = await openDocument(source, 'auto');
  for (const id of alternate) {
    await document.edit({ ref: row(id), edit: { action: 'set', text: '3' } });
    rows[id] = (id === alternate.at(-1) ? '3' + Buffer.from(padding).toString('ascii') : '3') + '\r\n';
  }
  await document.edit({ ref: root, edit: { action: 'append', text: '4' } });
  assert.deepEqual(Buffer.from(await document.export().arrayBuffer()), Buffer.from('\uFEFF' + rows.join('') + last + '4\n'));
});

test('counts the actual mixed JSONL source terminators at the physical record limit', async () => {
  for (const [firstEnding, recordEnding] of [['\r\n', '\n'], ['\n', '\r\n']]) {
    const template = '{"note":"x","padding":""}' + recordEnding;
    const padding = 'p'.repeat(limits.lineBytes - Buffer.byteLength(template));
    const record = template.replace('""}', '"' + padding + '"}');
    const first = '\uFEFF1' + firstEnding;
    const original = new File([first, record, 'false'], 'mixed-limit.jsonl');
    const document = await openDocument(original, 'auto');
    const ref = row(1, ['note']);
    await assert.rejects(document.previewStringEdit({ ref, expectedRevision: 0, value: 'é' }), { issue: 'record-edit-size' });
    assert.equal(document.export(), original);
    await document.edit({ ref, edit: { action: 'set', text: '"y"' } });
    const updated = document.export();
    assert.equal(updated.size, original.size);
    assert.equal(await updated.slice(Buffer.byteLength(first), -'false'.length).text(), record.replace('"x"', '"y"'));
  }
});

test('does not silently replace malformed UTF-8 or discard oversized lines', async () => {
  const data = new File([new Uint8Array([0xff, 10]), ' '.repeat(8 * 1024 * 1024), '\n7\n'], 'oversized.jsonl');
  const doc = await openDocument(data, 'lines');
  const checked = await doc.scan({ ...query, validationOnly: true });
  assert.deepEqual(checked.counts, { valid: 1, invalid: 1, blank: 0, oversize: 1 });
  const invalid = await doc.describe({ ref: row(0), source: true });
  assert.match(invalid.message, /UTF-8/);
  assert.equal(invalid.issue, 'record-encoding');
  const oversized = await doc.describe({ ref: row(1), source: true });
  assert.equal(oversized.raw.length, limits.linePreviewBytes);
  assert.equal(oversized.issue, 'record-size');
  assert.equal(oversized.truncated, true);
  assert.equal((await doc.export()).size, data.size);

  const malformed = 'broken ' + '漢'.repeat(30_000) + ' end-marker';
  const bytes = new TextEncoder().encode(malformed);
  const readable = await openDocument(file(malformed + '\r\n\uFEFF{}'), 'lines');
  const preview = await readable.describe({ ref: row(0), source: true });
  assert.equal(preview.raw, new TextDecoder().decode(bytes.slice(0, limits.linePreviewBytes)));
  assert.equal(preview.truncated, true);
  assert.equal((await readable.describe({ ref: row(1), source: true })).issue, 'record-bom');
  assert.equal((await readable.scan({ ...query, issue: 'invalid', term: 'end-marker' })).total, 1);
  assert.equal((await readable.results({ offset: 0, limit: 1 }))[0].ref.row, 0);
});

test('branch windows jump to a deep child and preserve sparse table fields', async () => {
  const items = Array.from({ length: 300 }, (_, id) => ({ id, ...(id === 1 ? { details: { ready: true } } : {}) }));
  const doc = await openDocument(file(JSON.stringify({ 'items.all': items }), 'rows.json'), 'json');
  const ref = { path: ['items.all'] };
  const roundTrip = await doc.locate({ ref: root, path: '$["items.all"][225].id' });
  assert.deepEqual(roundTrip.path, ['items.all', 225, 'id']);
  const page = await doc.describe({ ref, reveal: 225, limit: 50 });
  assert.equal(page.offset, 200);
  assert.equal(page.children[25].key, 225);
  const { columns } = await doc.catalog({ ref });
  const details = columns.find((column) => column.path.join('.') === 'details.ready');
  const firstRows = await doc.page({ ref, offset: 0, limit: 2, columns: [details] });
  assert.equal(firstRows.rows[0].cells[0], null);
  assert.equal(firstRows.rows[1].cells[0].preview, 'true');
  assert.equal(boundedText(parseJson('"' + 'x'.repeat(3000) + '"'), 100), null);
});

test('admits a wide numeric JSON branch at the exact UTF-16 edit limit', async () => {
  const values = '[' + '0,'.repeat(199_998) + '1000]';
  const doc = await openDocument(file('{"measurements":' + values + '}', 'station.json'), 'json');
  const ref = { path: ['measurements'] };
  const expected = '[\n' + '  0,\n'.repeat(199_998) + '  1000\n]';
  assert.equal(expected.length, limits.editChars);
  assert.equal((await doc.describe({ ref, source: true, limit: 0 })).raw === expected, true);
  assert.equal((await doc.describe({ ref, source: true, editDraft: true, limit: 0 })).raw === values, true);
  const tooLarge = parseJson(values.replace('1000]', '10000]'));
  assert.equal(boundedText(tooLarge, limits.editChars, 2), null);
  assert.equal(boundedEditText(tooLarge) === values.replace('1000]', '10000]'), true);
});

test('distinguishes exact JSON and JSONL source copy from the generated preview at one million units', async () => {
  const start = '{ "id": "00017", "message": "🧪';
  const end = '", "exact" : 9007199254740993125 }';
  const escape = '\\u6771';
  const repeats = Math.floor((limits.editChars - start.length - end.length) / escape.length);
  const exact = (start + escape.repeat(repeats) + end).padEnd(limits.editChars);
  for (const mode of ['json', 'lines']) {
    const lines = mode === 'lines';
    const ref = lines ? row(0) : root;
    const filename = lines ? 'dispatch.jsonl' : 'dispatch.json';
    for (const above of [false, true]) {
      const physical = !above ? exact : lines ? exact + ' ' : '\uFEFF' + exact;
      const original = physical + (lines ? '\r\n{ "id": "00018", "untouched": true }' : '');
      const source = file(original, filename);
      const doc = await openDocument(source, 'auto');
      const describe = (target = ref) => doc.describe({ ref: target, source: true, original: true, limit: 0 });
      const details = await describe();
      assert.equal(physical.length, limits.editChars + Number(above));
      assert.equal(details.sourceKind, above ? 'generated' : 'original');
      assert.equal(details.originalCopy, 'available');
      assert.equal(details.raw === physical, !above);
      assert.equal(details.raw.includes(escape), !above);
      assert.ok(details.raw.includes('9007199254740993125'));
      const request = { ref, expectedRevision: doc.info.revision };
      assert.ok(await doc.copyOriginalSource(request) === physical);
      assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), Buffer.from(original));
      const nested = await describe({ ...ref, path: ['exact'] });
      assert.deepEqual([nested.raw, nested.sourceKind, nested.originalCopy], ['9007199254740993125', 'generated', undefined]);
      await assert.rejects(doc.copyOriginalSource({ ...request, ref: nested.ref }), { issue: 'source-original-unavailable' });
      const draft = await doc.describe({ ref, source: true, original: true, editDraft: true, limit: 0 });
      assert.equal(draft.sourceKind, undefined);
      assert.ok(draft.raw.includes('東'));

      if (!above) continue;
      await doc.edit({ ref: { ...ref, path: ['id'] }, edit: { action: 'set', text: '"new"' } });
      const changed = await describe();
      assert.equal(changed.sourceKind, 'generated');
      assert.equal(changed.originalCopy, undefined);
      assert.ok(changed.raw.includes('"new"'));
      await assert.rejects(doc.copyOriginalSource(request), { name: 'AbortError' });
      await assert.rejects(doc.copyOriginalSource({ ...request, expectedRevision: doc.info.revision }), { issue: 'source-original-unavailable' });
      doc.undo();
      assert.ok(await doc.copyOriginalSource({ ...request, expectedRevision: doc.info.revision }) === physical);
      assert.deepEqual(Buffer.from(await doc.export().arrayBuffer()), Buffer.from(original));
    }
  }
});

test('keeps exact copying separately bounded when a source preview is too large or unreadable', async () => {
  const large = '"' + 'x'.repeat(limits.editChars) + '"';
  const doc = await openDocument(file(large, 'large.json'), 'json');
  const options = { ref: root, source: true, original: true, limit: 0 };
  const preview = await doc.describe(options);
  assert.deepEqual([preview.raw, preview.sourceKind, preview.originalCopy], [null, 'unavailable', 'available']);
  assert.ok(await doc.copyOriginalSource({ ref: root, expectedRevision: 0 }) === large);

  const over = await openDocument(file('true'.padEnd(limits.editChars * 4 + 1), 'over.json'), 'json');
  const bounded = await over.describe(options);
  assert.deepEqual([bounded.raw, bounded.sourceKind, bounded.originalCopy], ['true', 'generated', 'too-large']);
  await assert.rejects(over.copyOriginalSource({ ref: root, expectedRevision: 0 }), { issue: 'source-original-unavailable' });

  const malformed = await openDocument(new File([new Uint8Array([0xff, 0x0a]), 'broken' + ' '.repeat(limits.linePreviewBytes)], 'invalid.jsonl'), 'lines');
  for (const rowId of [0, 1]) assert.equal((await malformed.describe({ ...options, ref: row(rowId) })).sourceKind, 'record-preview');
});

test('switches wide editor drafts to compact text while keeping the UTF-16 cap', () => {
  const nearLineLimit = Array(3_998).fill(0);
  assert.equal(boundedEditText(nearLineLimit), formatJson(nearLineLimit, 2));
  nearLineLimit.push(0);
  assert.equal(boundedEditText(nearLineLimit), formatJson(nearLineLimit));

  const phrase = '🧪'.repeat((limits.editChars - 4) / 2);
  const value = [phrase];
  const compact = JSON.stringify(value);
  assert.equal(compact.length, limits.editChars);
  assert.equal(boundedEditText(value) === compact, true);
  assert.equal(boundedEditText([phrase + 'x']), null);
});

test('counts JSON escapes, indent and lossless tokens at the serialized boundary', () => {
  const escaped = JSON.stringify('"\\\b\t\n\f\r\u0000\u0001\uD800🧪\uDC00');
  const value = parseJson('{"__proto__":{"constructor":[true,false,null,-0.00e+77,9007199254740993123,' + escaped +
    ']},"toJSON":{},"samples":[],"escaped\\nkey":""}');
  for (const indent of [undefined, 0, 2, 12, '\t', '\t'.repeat(12)]) {
    const expected = formatJson(value, indent);
    assert.equal(boundedText(value, expected.length, indent), expected);
    assert.equal(boundedText(value, expected.length - 1, indent), null);
  }
});

test('combines precise numeric filters and case-sensitive branch search', async () => {
  const doc = await openDocument(file('{"score":9007199254740992,"log":{"tag":"Alpha"}}\n{"score":9007199254740993,"log":{"tag":"alpha"}}\n{"log":null}\n'), 'lines');
  const precise = await doc.scan({ ...query, path: 'score', op: 'gt', value: '9007199254740992' });
  assert.equal(precise.total, 1);
  assert.deepEqual((await doc.results({ offset: 0, limit: 4 }))[0].ref, row(1, ['score']));
  const branch = await doc.scan({ ...query, path: '$.log.tag', term: 'Alpha', caseSensitive: true });
  assert.equal(branch.total, 1);
  assert.deepEqual((await doc.results({ offset: 0, limit: 4 }))[0].ref, row(0, ['log', 'tag']));
  const missing = await doc.scan({ ...query, path: '$.score', op: 'missing' });
  assert.equal(missing.total, 1);
  assert.deepEqual((await doc.results({ offset: 0, limit: 4 }))[0].ref, row(2));
});

test('filter preflight identifies the offending global field or rule control', () => {
  assert.throws(() => prepareSearch({ ...query, path: '/status~2' }), {
    issue: 'path-pointer', message: 'Use ~0 for ~ and ~1 for / in a JSON Pointer.', details: { field: 'path' },
  });
  assert.throws(() => prepareSearch({ ...query, path: '$.events[*].type' }), {
    issue: 'path-single', details: { field: 'path' },
  });
  assert.throws(() => prepareSearch({ ...query, path: 'score', op: 'gt', value: '1,25' }), {
    issue: 'filter-number', message: 'Enter a valid JSON number for this comparison.', details: { field: 'value' },
  });
  assert.throws(() => prepareSearch({ ...query, rules: [
    { path: 'events[*].type', op: 'exists' },
    { path: '/child'.repeat(41), op: 'exists' },
  ] }), { issue: 'filter-depth', details: { field: 'path', ruleIndex: 1 } });
});

test('localized inequalities still require a valid exact JSON number', () => {
  for (const [locale, op, value, expected] of [
    ['ar-EG', 'gte', ' −٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٣٫٥٠e+٠ ', '-9007199254740993.50e+0'],
    ['ar-EG', 'gt', '\u061c-١٢٫٥', '-12.5'],
    ['fa', 'gte', '\u200e−۹۰۰۷۱۹۹۲۵۴۷۴۰۹۹۳٫۵۰', '-9007199254740993.50'],
    ['fr-FR', 'lt', '12,50', '12.50'],
    ['ja-JP', 'lte', '－１２．５', '-12.5'],
    ['de-DE', 'gt', '1.234', '1.234'],
  ]) {
    const draft = { ...query, path: 'score', op, value };
    const next = normalizeSearchNumbers(draft, locale);
    assert.equal(next.value, expected);
    assert.equal(draft.value, value);
    assert.doesNotThrow(() => prepareSearch(next));
  }

  const rule = { path: 'score', op: 'gt', value: '١٢٫٥' };
  assert.throws(() => prepareSearch({ ...query, rules: [rule] }), {
    issue: 'filter-number', details: { field: 'value', ruleIndex: 0 },
  });
  for (const [locale, value] of [
    ['ar-EG', '١٢٬٥٠٠'], ['ar-EG', '\u061c−١٢٫٥'], ['fr-FR', '12\u202f500,5'], ['de-DE', '1.234,5'],
    ['en', '\u200e-12'], ['he', '\u200e\u200e-12'], ['he', '\u202e-12'], ['he', '-1\u200e2'],
    ['fa', '\u200e-۱۲٫۵'], ['fa', '\u200e−①'], ['fa', '\u200e−۱۲٫۵\u200e'],
    ['de-DE', '1²,3'], ['en-US', '①'], ['en-US', '1e⁻²'], ['en-US', '1ⓔ2'],
    ['en-US', '+12'], ['en-US', '01'], ['en-US', '.5'], ['en-US', '12,5'],
  ]) {
    const draft = { ...query, rules: [{ path: 'category', op: 'exists' }, { ...rule, value }] };
    assert.throws(() => prepareSearch(normalizeSearchNumbers(draft, locale)), {
      issue: 'filter-number', details: { field: 'value', ruleIndex: 1 },
    }, value);
  }
});

test('restored localized filters keep exact JSON and JSONL matches and literal equality', async () => {
  const records = [
    '{"name":"Before","score":9007199254740993.49,"label":"١٢٫٥"}',
    '{"name":"At","score":9007199254740993.50,"label":"١٢٫٥"}',
    '{"name":"After","score":9007199254740993.51,"label":"12.5"}',
    '{"name":"Other","score":9007199254740993.52,"label":12.5}',
  ];
  const threshold = { path: 'score', op: 'gte', value: '٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٣٫٥٠' };
  const literal = { path: 'label', op: 'equals', value: '١٢٫٥' };
  const applied = normalizeSearchNumbers({ ...query, rules: [threshold, literal] }, 'ar-EG');
  const restored = JSON.parse(JSON.stringify(applied));
  assert.equal(restored.rules[0].value, '9007199254740993.50');
  assert.deepEqual(restored.rules[1], literal);
  assert.deepEqual(normalizeSearchNumbers(restored, 'de-DE'), restored);

  for (const mode of ['json', 'lines']) {
    const source = mode === 'json' ? '[' + records.join(',') + ']' : records.join('\n') + '\n';
    const doc = await openDocument(file(source, mode === 'json' ? 'numbers.json' : 'numbers.jsonl'), mode);
    const scan = { ...(mode === 'json' && { recordRef: root }), ...restored };
    const download = async () => (await doc.convert({ format: 'jsonl', scope: 'results', recordRef: root })).blob.text();
    assert.equal((await doc.scan(scan)).total, 1);
    assert.equal(await download(), records[1] + '\n');

    const reversed = normalizeSearchNumbers({ ...scan, rules: [threshold, { ...literal, op: 'notEquals' }] }, 'ar-EG');
    assert.equal((await doc.scan(reversed)).total, 2);
    assert.equal(await download(), records.slice(2).join('\n') + '\n');
  }
});

test('rejected filters preserve ordered JSON and JSONL results and their download', async () => {
  const records = [
    '{"id":"boundary","events":[{"type":"ready"}],"score":9007199254740992}',
    '{"id":"lower","events":[{"type":"queued"},{"type":"ready"}],"score":9007199254740993}',
    '{"id":"higher","events":[{"type":"ready"}],"score":9007199254740994}',
    '{"id":"excluded","events":[{"type":"queued"}],"score":9007199254740995}',
  ];
  const rules = [
    { path: 'events[*].type', op: 'equals', value: 'ready' },
    { path: 'score', op: 'gte', value: '9007199254740993' },
  ];
  for (const mode of ['json', 'lines']) {
    const json = mode === 'json';
    const original = json ? '{"bundle":{"records":[' + records.join(',') + ']}}' : records.join('\r\n') + '\r\n';
    const doc = await openDocument(file(original, json ? 'input.json' : 'input.jsonl'), mode);
    const ref = json ? { path: ['bundle', 'records'] } : root;
    const scan = { ...query, rules, ...(json && { recordRef: ref }) };
    const orderToken = 'confirmed';
    assert.equal((await doc.scan(scan)).total, 2);
    await doc.order({ path: 'score', desc: true, filtered: true, token: orderToken, ref });

    const download = async () => (await doc.convert({ format: 'jsonl', scope: 'results', recordRef: ref, orderToken })).blob.text();
    const confirmed = [records[2], records[1]].join('\n') + '\n';
    assert.equal(await download(), confirmed);
    for (const [field, input, issue] of [['path', '$.score[', 'path-syntax'], ['value', '1,25', 'filter-number']]) {
      await assert.rejects(doc.scan({ ...scan, rules: [rules[0], { ...rules[1], [field]: input }] }), {
        issue, details: { field, ruleIndex: 1 },
      });
      assert.equal(await download(), confirmed);
    }
    if (json) {
      await assert.rejects(doc.scan({ ...scan, recordRef: { path: ['bundle'] } }), { issue: 'sort-records' });
      assert.equal(await download(), confirmed);
    }
    const page = await doc.page({ ref, records: json, offset: 0, limit: 4, filtered: true, orderToken });
    assert.equal(page.count, 2);
    assert.deepEqual(page.rows.map(({ key }) => key), [2, 1]);
    assert.equal(await doc.export().text(), original);
  }
});

test('a cancelled scan rejects and a fresh scan can finish', async () => {
  const doc = await openDocument(file('{"x":"Searching"}\n'.repeat(10000)), 'lines');
  await assert.rejects(doc.scan({ ...query, term: 'Searching' }, () => doc.cancelSearch()), { name: 'AbortError' });
  assert.equal((await doc.scan({ ...query, term: 'Searching' })).total, 10000);
});

test('PDF search matches word apostrophes without changing quotes, snippets or glyph offsets', () => {
  const text = "An oﬃce by the station’s café. The station's roof.";
  for (const options of [{}, { ignoreWhitespace: true }, { matchCase: true, wholeWord: true }]) {
    assert.deepEqual(locateText(text, "station's", options), { count: 2, excerpt: text });
    const hits = [...textMatches(text, 'station’s', options)];
    assert.deepEqual(hits.map(({ start, end }) => text.slice(start, end)), ['station’s', "station's"]);
  }
  assert.equal(locateText('‘Coast’ survey', "'Coast'"), null);
  assert.equal(locateText('‘Coast’ survey', 'Coast\''), null);
  assert.equal(locateText('5’ walk', "5'"), null);
});

test('overprinted accents have identical search, copy and highlight offsets at every PDF chunk boundary', async () => {
  const run = (str, x, width) => Object.freeze({ str, dir: 'ltr', fontName: 'F1', width, transform: [10, 0, 0, 10, x, 400] });
  const raw = [run('The caf´', 100, 38), run('e near the harbour displays a na¨', 133, 145),
    run('ıve fa¸', 274, 28), { ...run('cade.', 297, 22), hasEOL: true }, run('Literal ^', 325, 40)];
  const styles = { F1: { fontFamily: 'serif' } };
  const content = await readPrintedPage({ getTextContent: () => ({ items: raw, styles }) });
  const line = 'The café near the harbour displays a naïve façade.';
  assert.deepEqual(content.items, [{ ...run(line, 100, 219), hasEOL: true }, raw[4]]);
  assert.equal(content.styles, styles);
  const view = { transform: [1, 0, 0, -1, 0, 800], userUnit: 1, height: 800 };
  const page = readingLayout(content.items, 600, searchTextProjection(view, content.items), { retainRuns: true });
  for (const term of ['café', 'harbour', 'naïve', 'façade']) {
    const start = line.indexOf(term);
    assert.deepEqual(findPageOccurrence(page, term, 0).ranges, [{ item: 0, start, end: start + term.length, source: line }]);
  }
  assert.equal(findPageOccurrence(page, 'naive', 0), null);
  assert.equal(findPageOccurrence(page, 'Literal', 0).ranges[0].item, 1);
  const chunks = new ReadableStream({ start(queue) {
    queue.enqueue({ styles, items: [] });
    for (const item of raw) {
      queue.enqueue({ styles: {}, items: [item] });
      queue.enqueue({ styles: {}, items: [] });
    }
    queue.close();
  } });
  const painted = [];
  for await (const chunk of printedTextStream(chunks, (value) => value)) painted.push(chunk);
  assert.equal(painted[0].styles, styles);
  assert.deepEqual(painted.flatMap(({ items }) => items), content.items);
});

test('only a matching overprint composes, preserving punctuation, other fonts, directions and lines', async () => {
  const accent = { str: '´', dir: 'ltr', fontName: 'F1', width: 5, transform: [10, 0, 0, 10, 101, 402.5] };
  const base = { ...accent, str: 'Etude', width: 24, transform: [10, 0, 0, 10, 100, 400] };
  const read = (items) => readPrintedPage({ getTextContent: () => ({ items }) });
  assert.deepEqual((await read([accent, base])).items, [{ ...base, str: 'Étude' }]);
  const rotated = { ...base, str: 'un', transform: [0, 10, -10, 0, 100, 110] };
  assert.deepEqual((await read([{ ...accent, str: 'gr¨', width: 15, transform: [0, 10, -10, 0, 100, 100] }, rotated])).items,
    [{ ...rotated, str: 'grün', width: 34, transform: [0, 10, -10, 0, 100, 100], hasEOL: undefined }]);
  for (const pair of [
    [{ ...accent, hasEOL: true }, base], [{ ...accent, str: '’' }, base],
    [accent, { ...base, dir: 'rtl' }], [accent, { ...base, str: 'X' }], [accent, { ...base, fontName: 'F2' }],
    [accent, { ...base, transform: [10, 0, 0, 10, 106, 400] }], [accent, { ...base, transform: [10, 0, 0, 10, 100, 390] }],
    [accent, { ...base, transform: [8, 0, 0, 8, 100, 400] }], [accent, { type: 'endMarkedContent' }, base],
  ]) assert.equal((await read(pair)).items, pair);
});

test('reflow keeps a full-width title and reads the left column before the right', () => {
  const run = (str, x, y, width, size = 10) => ({ str, transform: [size, 0, 0, size, x, y], width });
  const items = [run('Annual figures', 24, 700, 300, 24)];
  for (let i = 0; i < 7; i++) {
    items.push(run('Left ' + i, 35, 660 - i * 14, 130));
    items.push(run('Right ' + i, 330, 660 - i * 14, 130));
  }
  const layout = readingLayout(items, 612);
  assert.equal(layout.blocks[0].kind, 'heading');
  assert.ok(layout.text.indexOf('Left 6') < layout.text.indexOf('Right 0'), layout.text);
  assert.equal(locateText(layout.text, 'left').count, 7);
  assert.equal(locateText(layout.text, 'absent'), null);
  assert.deepEqual(locateText('现场验收 记录\n\n现场验收记录', '现场 验收记录'), { count: 2, excerpt: '现场验收记录 现场验收记录' });
});

test('reflow separates wide Han fields and joins tight runs and ordinary line wraps', () => {
  const run = (str, x, y, width) => ({ str, transform: [18, 0, 0, 18, x, y], width });
  const items = [
    run('北岸', 38, 256, 36), run(' ', 74, 256, 110), run('南岸', 184, 256, 36),
    run('连', 38, 206, 18), run('续', 59, 206, 18),
    run('跨行', 38, 154, 36), run('保持', 38, 134, 36),
  ];
  const layout = readingLayout(items, 360, undefined, { retainRuns: true });
  assert.deepEqual(layout.blocks.map(({ text }) => text), ['北岸 南岸', '连续', '跨行保持']);
  assert.deepEqual(layout.blocks[0].parts.map(({ text }) => text), ['北岸', ' ', '南岸']);
  const match = (query) => {
    const { start, end } = textOccurrence(layout.text, query, 0);
    return layout.text.slice(start, end);
  };
  assert.equal(match('北岸南岸'), '北岸 南岸');
  assert.equal(match('南岸'), '南岸');
  assert.equal(match('跨行保持'), '跨行保持');
});

test('PDF reflow reports a partial result only when it omits a nonempty text run', () => {
  const run = (str) => ({ str, transform: [8, 0, 0, 8, 18, 100], width: str.length });
  const tail = run('AcceptedTail');
  const extra = run('OmittedTail');
  const trailing = [run('  '), { hasEOL: true }];
  const cases = [
    new Array(pageRunLimit - 1).fill(run('x')),
    [run('x'.repeat(pageTextLimit - tail.str.length))],
  ];
  for (const prefix of cases) {
    const items = [...prefix, tail, ...trailing];
    const accepted = prefix.reduce((length, item) => length + item.str.length, tail.str.length);
    const complete = readingLayout(items, 612, undefined, { detectColumns: false });
    assert.equal(complete.text.length, accepted);
    assert.ok(complete.text.endsWith(tail.str));
    assert.equal(complete.truncated, false);

    const partial = readingLayout([...items, extra], 612, undefined, { detectColumns: false });
    assert.equal(partial.text, complete.text);
    assert.equal(partial.truncated, true);
  }
});

test('filtered PDF counts, previews and positions use the same word boundaries and source offsets', () => {
  const text = 'CAT cat scatter cat2 Cat CAT_x 甲CAT乙 İST oﬃce\n\nDoor office  北岸，北岸线。';
  const matches = (term, options) => {
    const ranges = [...textMatches(text, term, options)];
    assert.equal(locateText(text, term, options)?.count ?? 0, ranges.length);
    for (const [index, expected] of ranges.entries()) {
      assert.deepEqual(textOccurrence(text, term, index, options), expected);
    }
    assert.equal(textOccurrence(text, term, ranges.length, options), null);
    return ranges.map(({ start, end }) => text.slice(start, end));
  };
  const wholeWord = true;
  assert.deepEqual(matches('CAT', { wholeWord }), ['CAT', 'cat', 'Cat']);
  assert.deepEqual(matches('CAT', { matchCase: true, wholeWord }), ['CAT']);
  assert.deepEqual(matches('cat', { matchCase: true }), ['cat', 'cat', 'cat']);
  assert.deepEqual(matches('office', { wholeWord }), ['oﬃce', 'office']);
  assert.deepEqual(matches('office Door', { wholeWord, matchCase: true }), ['oﬃce\n\nDoor']);
  assert.deepEqual(matches('北岸', { wholeWord }), ['北岸']);
  assert.deepEqual(matches('CAT', { wholeWord: false, matchCase: true }), ['CAT', 'CAT', 'CAT']);
});

test('PDF accents are significant unless ignored, with original word, mark and ligature ranges', () => {
  const text = 'Cafe Café Cafe\u0301 CAFÉ cafétéria C a f é oﬃce\n\nfaçade e\u0301clair côté cote avó avo';
  function matches(term, options = {}) {
    const hits = [...textMatches(text, term, options)];
    assert.equal(locateText(text, term, options)?.count ?? 0, hits.length);
    return hits.map(({ start, end }, index) => {
      assert.deepEqual(textOccurrence(text, term, index, options), { start, end });
      return text.slice(start, end);
    });
  }
  const exact = { wholeWord: true };
  const loose = { ...exact, ignoreAccents: true };
  assert.deepEqual(matches('Cafe', exact), ['Cafe']);
  assert.deepEqual(matches('Café', exact), ['Café', 'Cafe\u0301', 'CAFÉ']);
  assert.deepEqual(matches('cote'), ['cote']);
  assert.deepEqual(matches('avo'), ['avo']);
  assert.deepEqual(matches('côté', loose), ['côté', 'cote']);
  assert.deepEqual(matches('avo', loose), ['avó', 'avo']);
  assert.deepEqual(matches('Cafe', loose), ['Cafe', 'Café', 'Cafe\u0301', 'CAFÉ']);
  assert.deepEqual(matches('Cafe', { ...loose, ignoreWhitespace: true, matchCase: true }),
    ['Cafe', 'Café', 'Cafe\u0301', 'C a f é']);
  assert.deepEqual(matches('office facade', loose), ['oﬃce\n\nfaçade']);
  assert.deepEqual(matches('e', { ...loose, ignoreWhitespace: true }), ['é']);
  assert.deepEqual(matches('\u0301', loose), []);
  assert.deepEqual([...textMatches('Caf\u00e9      avo', 'cafe avo', { ...loose, columnBreaks: [10] })], []);
  assert.deepEqual([...textMatches('A e\u0301\u0327!', 'e', loose)], [{ start: 2, end: 5 }]);
});

test('PDF space folding keeps source offsets and does not join distant fields or lines', () => {
  const items = [
    ['Ref. R J 71 end', 30, 500, 98],
    ['RJ', 30, 460, 20], ['71', 430, 460, 20],
    ['RJ', 30, 420, 20], ['71', 30, 406, 20],
    ['RJ71 RJ-71 rJ71_x', 30, 350, 120],
  ].map(([str, x, y, width]) => ({ str, width, transform: [12, 0, 0, 12, x, y] }));
  const searchBreaks = [];
  const { text } = readingLayout(items, 520, undefined, { searchBreaks });
  const options = { ignoreWhitespace: true, searchBreaks };
  const exact = { ...options, wholeWord: true, matchCase: true };
  const ranges = [...textMatches(text, 'RJ 71', exact)];
  assert.deepEqual(ranges.map(({ start, end }) => text.slice(start, end)), ['R J 71', 'RJ71']);
  assert.equal(locateText(text, 'RJ71', options).count, 3);
  assert.equal(locateText(text, 'RJ71', exact).count, 2);
  assert.deepEqual(textOccurrence(text, 'RJ71', 1, exact), ranges[1]);
  assert.equal(textOccurrence(text, 'RJ71', 2, exact), null);
  assert.equal(locateText('RJ\n71', 'RJ71', options), null);
  assert.equal(locateText('RJ\t71', 'R J 7 1', options).count, 1);
  assert.equal(locateText('RJ-71', 'RJ71', options), null);
  assert.equal(locateText('R J 71', 'RJ71'), null);
  assert.deepEqual(textOccurrence('前文 溪松 舟', '溪松舟', 0, exact), { start: 3, end: 7 });
  assert.deepEqual(textOccurrence('o ﬃ ce', 'office', 0, exact), { start: 0, end: 6 });
});

test('PDF column breaks survive normalized spaces, ligatures, repeated terms and display rotation', () => {
  const row = (str, x, y, width) => ({ str, width, transform: [12, 0, 0, 12, x, y] });
  const searchBreaks = [];
  const items = [
    row('oﬃce    north', 20, 550, 70),
    row('RJ', 20, 500, 18), row('71  RJ 71', 380, 500, 60),
    row('RJ', 20, 440, 18), row('71', 54, 440, 18),
    row('RJ', 20, 410, 18), row('71', 20, 394, 18),
  ];
  const { text, columnBreaks, blocks } = readingLayout(items, 520, undefined, { searchBreaks });
  assert.equal(text, readingLayout(items, 520).text);
  const options = { searchBreaks, columnBreaks, wholeWord: true };
  const hits = [...textMatches(text, 'RJ 71', options)];
  assert.deepEqual(hits.map(({ start, end }) => text.slice(start, end)), ['RJ 71', 'RJ 71', 'RJ 71']);
  assert.equal(hits[0].start, text.indexOf('RJ 71', text.indexOf('71  RJ')));
  const summary = locateText(text, 'RJ 71', options);
  assert.equal(summary.count, 3);
  assert.ok(!summary.excerpt.includes('north'));
  assert.equal(textOccurrence(text, 'RJ 71', 1, options).start, hits[1].start);
  const first = blocks.find((block) => block.columnBreaks);
  assert.equal(locateText(first.text, 'RJ 71', first).count, 1);
  assert.equal(locateText(text, 'RJ71', { ...options, ignoreWhitespace: true }).count, 2);
  assert.equal(locateText(text, 'office north', options).count, 1);

  const columns = readingLayout(Array.from({ length: 5 }, (_, i) => [
    row(i === 4 ? 'RJ' : 'left', 20, 520 - i * 16, 25),
    row(i === 0 ? '71' : 'right', 380, 520 - i * 16, 25),
  ]).flat(), 520, undefined, { searchBreaks: [] });
  assert.match(columns.text, /RJ\s+71/);
  assert.equal(locateText(columns.text, 'RJ 71', columns), null);
  assert.equal(locateText(columns.text, 'left RJ', columns).count, 1);

  const rotated = (str, y) => ({ str, width: 18, transform: [0, 12, -12, 0, 50, y] });
  const upright = readingLayout([rotated('RJ', 10), rotated('71', 380)], 400, undefined, { searchBreaks: [] });
  assert.equal(locateText(upright.text, 'RJ 71', upright), null);
  const nearby = readingLayout([rotated('RJ', 10), rotated('71', 40)], 400, undefined, { searchBreaks: [] });
  assert.equal(locateText(nearby.text, 'RJ 71', nearby).count, 1);
});

test('PDF match offsets survive joined CJK, multiline spaces and Unicode lowercasing', () => {
  const text = 'İstanbul\n\tSAMPLE\n\n现场   验收   记录 sample';
  const matched = (term, index = 0) => {
    const range = textOccurrence(text, term, index);
    return range && text.slice(range.start, range.end);
  };
  assert.equal(locateText(text, 'i').count, 1);
  assert.equal(matched('i'), 'İ');
  assert.equal(matched('istanbul'), 'İstanbul');
  assert.equal(textOccurrence(text, 'istanbul', 0, { matchCase: true }), null);
  assert.equal(matched('İstanbul sample'), 'İstanbul\n\tSAMPLE');
  assert.equal(matched('验收'), '验收');
  assert.equal(matched('现场 验收记录'), '现场   验收   记录');
  assert.equal(matched('sample', 1), 'sample');
  assert.equal(matched('sample', 2), null);
});

test('moving array items adjusts their destination, retains numeric tokens and can be undone', async () => {
  const doc = await openDocument(file('{"items":[{"value":9007199254740997},{"group":[]},{"other":true}]}', 'moves.json'), 'json');
  const edited = await doc.edit({ ref: { path: ['items', 0] }, edit: { action: 'move', target: { path: ['items', 1, 'group'] }, placement: 'inside' } });
  assert.deepEqual(edited.target.path, ['items', 0, 'group', 0]);
  assert.equal(await doc.export().text(), '{"items":[{"group":[{"value":9007199254740997}]},{"other":true}]}');
  doc.undo();
  assert.equal(await doc.export().text(), '{"items":[{"value":9007199254740997},{"group":[]},{"other":true}]}');
  doc.redo();
  assert.equal((await doc.describe({ ref: edited.target })).node.kind, 'object');
  const swap = await doc.edit({ ref: { path: ['items', 1] }, edit: { action: 'move', target: { path: ['items', 0] }, placement: 'before' } });
  assert.deepEqual(swap.target.path, ['items', 0]);
  assert.match(await doc.export().text(), /^\{"items":\[\{"other":true\}/);
});

test('refuses duplicate destination names and cycles without modifying a document', async () => {
  const original = '{"from":{"value":{"nested":{}}},"to":{"value":42}}';
  const doc = await openDocument(file(original, 'moves.json'), 'json');
  const ref = { path: ['from', 'value'] };
  await assert.rejects(doc.edit({ ref, edit: { action: 'move', target: { path: ['to'] } } }), /already has a field/);
  await assert.rejects(doc.edit({ ref, edit: { action: 'move', target: { path: ['from', 'value', 'nested'] } } }), /itself or a child/);
  assert.equal(doc.info.revision, 0);
  assert.equal(await doc.export().text(), original);
});

test('tracks JSONL branch locations across rows and through recovery, including array removals', async () => {
  const source = file('{"a":[1,2]}\r\nmalformed\r\n{"a":[4,5]}\r\n');
  const doc = await openDocument(source, 'lines');
  const from = row(0, ['a', 1]);
  const to = row(2, ['a', 0]);
  const move = await doc.edit({ ref: row(0, ['a', '1']), edit: { action: 'move', target: to, placement: 'before' } });
  assert.deepEqual(move.info.movedBranch, { from, to });
  assert.deepEqual(move.target, to);
  const removal = await doc.edit({ ref: row(2, ['a', '0']), edit: { action: 'remove' } });
  assert.deepEqual(removal.info.removedBranch, to);
  const reopened = await openDocument(source, 'lines');
  await reopened.restoreRecovery(doc.recovery().checkpoint);
  assert.deepEqual(reopened.undo().restoredBranch, to);
  assert.deepEqual(reopened.undo().movedBranch, { from: to, to: from });
  assert.equal(await reopened.export().text(), await source.text());
  assert.deepEqual(reopened.redo().movedBranch, { from, to });
  assert.deepEqual(reopened.redo().removedBranch, to);
  assert.equal(await reopened.export().text(), '{"a":[1]}\r\nmalformed\r\n{"a":[4,5]}\r\n');
});

test('a JSONL move across records is one reversible edit and retains other source bytes', async () => {
  const original = '\uFEFF{"a":{"keep":true,"note":"text"}}\r\n{"b":{"count":2}}\r\nmalformed';
  const doc = await openDocument(file(original), 'lines');
  const result = await doc.edit({ ref: row(0, ['a', 'note']), edit: { action: 'move', target: row(1, ['b']), placement: 'inside' } });
  assert.deepEqual(result.target, row(1, ['b', 'note']));
  assert.equal(await doc.export().text(), '{"a":{"keep":true}}\r\n{"b":{"count":2,"note":"text"}}\r\nmalformed');
  doc.undo();
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await (await doc.export()).arrayBuffer()), original);
});

test('compound record filters support array roles and whole-result order preserves ties and missing values', async () => {
  const source = ['{"score":9007199254740993,"city":"A","messages":[{"role":"tool","content":"x"}]}',
    '{"score":9007199254740992,"city":"A","messages":[{"role":"user","content":"x"}]}',
    '{"city":"B","messages":[{"role":"user","content":"x"}]}',
    '{"score":9007199254740993,"city":"B","messages":[{"role":"user","content":"x"}]}'].join('\n');
  const doc = await openDocument(file(source), 'lines');
  const selected = await doc.scan({ ...query, rules: [
    { path: 'messages[*].role', op: 'equals', value: 'user' },
    { path: 'city', op: 'notEquals', value: 'C' },
  ] });
  assert.equal(selected.total, 3);
  await doc.order({ path: 'score', desc: true, filtered: true, token: 'first' });
  const first = await doc.page({ ref: root, offset: 0, limit: 3, filtered: true, orderToken: 'first', summaries: true });
  assert.deepEqual(first.rows.map(({ key }) => key), [3, 1, 2]);
  assert.equal(doc.linePosition({ id: 2, filtered: true, orderToken: 'first' }), 2);
  await doc.order({ path: 'score', desc: true, filtered: false, token: 'second' });
  assert.deepEqual((await doc.page({ ref: root, offset: 0, limit: 4, orderToken: 'second' })).rows.map(({ key }) => key), [0, 3, 1, 2]);
  assert.equal(await doc.export().text(), source);
});

test('keeps whole characters at the limits for transcript titles, roles, message parts and tool calls', () => {
  for (const mark of ['👩🏾‍🔬', '🇳🇿', 'e\u0301', 'क्\u200dष', 'は\u3099', 'ن\u0651']) {
    const title = 'x'.repeat(94);
    assert.equal(readingSummary({ title: title + mark + 'xx' }).title, title + '…');
    assert.equal(readingSummary({ title: title + 'a'.repeat(2) }).title, title + 'aa');
    const cut = n => 'a'.repeat(n - 1) + mark;
    const call = { id: cut(160), function: { name: cut(160), arguments: cut(4000) } };
    const feed = [
      { role: cut(60), content: cut(12000), tool_calls: [call] },
      { role: 'tool', tool_call_id: call.id, content: 'Found' },
      { role: 'user', content: [{ text: 'a'.repeat(11998) }, { text: mark }, { text: 'X' }] },
    ];
    const { rows } = transcriptPage(feed, 0, 3);
    assert.equal(rows[0].role, 'a'.repeat(59));
    assert.equal(rows[0].text, 'a'.repeat(11999));
    assert.equal(rows[0].truncated, true);
    const [tool] = rows[0].tools;
    assert.equal(tool.args, 'a'.repeat(3999));
    assert.equal(tool.name, 'a'.repeat(159));
    assert.equal(tool.id, 'a'.repeat(159));
    assert.deepEqual(rows[1].result, { id: tool.id, name: tool.name });
    assert.equal(rows[2].text, 'a'.repeat(11998));
    assert.equal(rows[2].truncated, true);
    assert.equal(feed[0].content, cut(12000));
  }
});

test('keeps transcript filter identities distinct when labels are shortened', () => {
  const stem = 'Reviewer'.padEnd(60, 'x');
  const a = stem + 'A', b = stem + 'B';
  const fake = 'user' + 'e' + '\u0301'.repeat(65);
  const messages = [stem, a, b, a, fake, 'user'].map((role, index) => ({ role, content: String(index) }));
  const page = transcriptPage(messages, 0, 10);
  assert.equal(page.roles.length, 5);
  assert.equal(page.roles[0], stem);
  assert.deepEqual(transcriptPage(messages, 0, 10, stem).rows.map(row => row.index), [0]);
  assert.deepEqual(transcriptPage(messages, 0, 10, a).rows.map(row => row.index), [1, 3]);
  const selected = structuredClone(page.roles[1]);
  assert.deepEqual(transcriptPage(messages, 1, 1, selected).rows.map(row => row.index), [3]);
  assert.deepEqual(transcriptPage([...messages].reverse(), 0, 10, selected).rows.map(row => row.text), ['3', '1']);
  assert.equal(transcriptPage(messages, 0, 10, 'user').total, 1);
  assert.equal(readingSummary([messages[0], messages[4]]).title, '0');
  assert.equal(conversation({ role: fake }), null);
  assert.equal(page.rows[4].role, 'user');
  assert.deepEqual(page.rows[4].roleOption, page.roles[3]);
  assert.notDeepEqual(page.roles[3], 'user');
  const huge = 'a'.repeat(32768);
  const feed = [huge + '👋🏽', huge + '👋'].map(role => ({ role, content: 'Hello' }));
  const large = transcriptPage(feed, 0, 2);
  assert.ok(JSON.stringify(large).length < 1024);
  assert.deepEqual(transcriptPage(feed, 0, 2, large.roles[1]).rows.map(row => row.index), [1]);
});

test('record reading labels and conversation pages use human text and filter roles', () => {
  const value = parseJson('{"messages":[{"role":"system","content":"Context"},{"role":"user","content":[{"type":"text","text":"Hello"}]},{"role":"assistant","content":"Answer"}]}');
  assert.deepEqual(readingSummary(value), { title: 'Hello', details: [], messages: 3 });
  const feed = transcriptPage(conversation(value), 0, 1, 'assistant');
  assert.deepEqual(feed.rows, [{ index: 2, role: 'assistant', text: 'Answer', truncated: false }]);
  assert.deepEqual(feed.roles, ['system', 'user', 'assistant']);
});

test('diagram layout connects each child below its parent, separates siblings and zooms around the pointer', () => {
  const leaf = (id) => ({ id, children: [] });
  const layout = layoutTree({ id: 'r', children: [{ id: 'a', children: [leaf('c'), leaf('d')] }, leaf('b')] });
  assert.equal(layout.edges.length, 4);
  assert.ok(layout.edges.every(({ y1, y2 }) => y1 < y2));
  const [, a, , , b] = layout.nodes;
  assert.ok(b.x > a.x + card.width);
  assert.deepEqual(zoomTransform({ x: 10, y: 20, scale: 1 }, 2, 100, 110), { scale: 2, x: -80, y: -70 });
});

test('batch previews distinguish array indices from numeric object keys for the same JSON Pointer', async () => {
  const value = { 'a/b~ ': 'draft', 'a/b~': 'keep' };
  const first = { items: [value] };
  const second = { items: { '0': value } };
  const source = JSON.stringify(first) + '\r\n{}\n' + JSON.stringify(second);
  const doc = await openDocument(file(source), 'lines');
  const draft = { scope: 'file', action: 'field', field: '/items/0/a~1b~0 ', replacement: '"reviewed"' };
  const plan = await doc.prepareBatch(draft);
  assert.deepEqual(plan.samples, [
    { row: 0, path: '$.items[0]["a/b~ "]', before: 'draft', after: 'reviewed' },
    { row: 2, path: '$.items["0"]["a/b~ "]', before: 'draft', after: 'reviewed' },
  ]);
  assert.equal(await doc.export().text(), source);
  doc.applyBatch({ token: plan.token });
  assert.equal(await doc.export().text(), source.replaceAll('"draft"', '"reviewed"'));
  doc.undo();
  assert.equal(await doc.export().text(), source);

  const json = await openDocument(file(JSON.stringify(second), 'orders.json'), 'json');
  const nested = await json.prepareBatch({ ...draft, field: '$.items[0]["a/b~ "]' });
  assert.equal(nested.samples[0].path, '$.items["0"]["a/b~ "]');
});

test('batch previews clip whole graphemes at 90 characters without clipping the actual changes', async () => {
  const prefix = 'x'.repeat(88);
  const values = ['💡z', 'e\u0301z', '\r\nz', 'x💡', 'more text'].map(tail => prefix + tail);
  const source = values.map(label => JSON.stringify({ label })).join('\n');
  const doc = await openDocument(file(source), 'lines');
  const replacement = prefix + 'e\u0301x';
  const plan = await doc.prepareBatch({ scope: 'file', action: 'field', field: '/label', replacement: JSON.stringify(replacement) });
  assert.equal(plan.changed, 5);
  assert.deepEqual(plan.samples.map(item => item.before), ['…', '…', '…', 'x…'].map(end => prefix + end));
  assert.ok(plan.samples.every(item => item.after === prefix + '…'));
  doc.applyBatch({ token: plan.token });
  assert.equal(await doc.export().text(), values.map(() => JSON.stringify({ label: replacement })).join('\n'));

  const json = await openDocument(file(JSON.stringify({ label: prefix + '💡' }), 'values.json'), 'json');
  const exact = await json.prepareBatch({ scope: 'file', action: 'replace', find: '💡', replacement: 'e\u0301' });
  assert.deepEqual(exact.samples, [{ path: '$.label', before: prefix + '💡', after: prefix + 'e\u0301' }]);
});

test('batch preview leaves cached JSONL values untouched and commits a single reversible change', async () => {
  const original = '{"status":"todo","name":"late"}\r\ninvalid line\r\n{"status":"done","name":"late"}\r\n';
  const doc = await openDocument(new File([original], 'task.jsonl'), 'lines');
  const ref = { row: 0, path: ['name'] };
  await doc.describe({ ref });
  await doc.scan({ term: '', scope: 'all', path: '', issue: 'any', rules: [{ path: 'status', op: 'equals', value: 'todo' }] });
  const plan = await doc.prepareBatch({ scope: 'results', ref, action: 'replace', find: 'late', replacement: '$& soon' });
  assert.equal(plan.records, 1);
  assert.equal(plan.changed, 1);
  assert.equal(plan.samples[0].after, '$& soon');
  assert.equal((await doc.describe({ ref })).node.preview, 'late');
  assert.equal(await doc.export().text(), original);
  doc.applyBatch({ token: plan.token });
  assert.equal((await doc.describe({ ref })).node.preview, '$& soon');
  assert.equal(await doc.export().text(), original.replace('late', () => '$& soon'));
  doc.undo();
  assert.equal(await doc.export().text(), original);
});

test('converted exports respect filters, retain numeric tokens and protect spreadsheet text cells', async () => {
  const formula = JSON.stringify('=HYPERLINK("unsafe")');
  const doc = await openDocument(new File([
    '{"title":' + formula + ',"score":9007199254740997}\nbad\n{"title":"Notes","score":2}\n',
  ], 'plans.jsonl'), 'lines');
  await assert.rejects(doc.edit({ ref: row(1), edit: { action: 'set', text: '{' } }), { issue: 'draft-json', message: /position 1/ });
  await assert.rejects(doc.prepareBatch({ scope: 'file', action: 'field', field: '/title', replacement: '{' }), { issue: 'draft-json' });
  await assert.rejects(doc.convert({ format: 'csv', scope: 'results', fields: ['title'] }), { issue: 'batch-filter' });
  await assert.rejects(doc.convert({ format: 'csv', scope: 'file', fields: Array(33).fill('title') }), { issue: 'export-columns-limit' });
  const csv = await doc.convert({ format: 'csv', scope: 'file', fields: ['title', 'score'] });
  assert.equal(csv.written, 2);
  assert.equal(csv.skipped, 1);
  assert.match(await csv.blob.text(), /"'=HYPERLINK\(""unsafe""\)",9007199254740997/);
  await doc.scan({ term: '', scope: 'all', path: '', issue: 'any', rules: [{ path: 'score', op: 'gte', value: '3' }] });
  const output = await doc.convert({ format: 'json', scope: 'results' });
  assert.equal(output.written, 1);
  assert.match(await output.blob.text(), /9007199254740997/);
  assert.doesNotMatch(await output.blob.text(), /Notes/);
});

test('rejects a missing selected export path after repair without exporting its containing record', async () => {
  const original = '{"share":"approved","internal":"LOCAL_ONLY","optional":null,"flag":false,"score":9007199254740993125,"state":"ready"}';
  const repaired = original.replace('"share":"approved",', '');
  const broken = repaired.slice(0, -1) + ',}';
  const other = '{"state":"later"}';
  assert.equal(await repairJson({ text: broken }), repaired);

  for (const mode of ['lines', 'json']) {
    const lines = mode === 'lines';
    const source = lines ? original + '\nbad\n' + other + '\n' : original;
    const doc = await openDocument(file(source), mode);
    const selectedRoot = lines ? row(0) : root;
    const selected = await doc.locate({ ref: selectedRoot, path: '/share' });
    const intoSelection = (ref, format = 'jsonl') => doc.convert({ format, scope: 'selection', ref });
    await assert.rejects(doc.edit({ ref: selectedRoot, edit: { action: 'set', text: broken } }), { issue: 'draft-json' });
    assert.equal(doc.info.revision, 0);
    assert.equal(await (await intoSelection(selected)).blob.text(), '"approved"\n');
    assert.equal(await doc.export().text(), source);

    await doc.edit({ ref: selectedRoot, edit: { action: 'set', text: repaired } });
    const saved = await doc.export().text();
    const edited = doc.info;
    if (lines) {
      const filter = { ...query, rules: [{ path: 'state', op: 'equals', value: 'ready' }] };
      assert.equal((await doc.scan(filter)).total, 1);
      await assert.rejects(doc.scan({ ...query, term: 'missing' }, () => doc.cancelSearch()), { name: 'AbortError' });
    }
    for (const format of ['jsonl', 'json', 'csv', 'xlsx', 'pretty', 'compact']) {
      await assert.rejects(intoSelection(selected, format), { issue: 'path-missing' });
    }
    for (const [key, token] of [['optional', 'null'], ['flag', 'false'], ['score', '9007199254740993125']]) {
      const ref = { ...selectedRoot, path: [key] };
      assert.equal(await (await intoSelection(ref)).blob.text(), token + '\n');
    }
    assert.equal(await (await intoSelection(selectedRoot)).blob.text(), repaired + '\n');
    const fileCopy = await doc.convert({ format: 'jsonl', scope: 'file', ref: selected });
    assert.equal(await fileCopy.blob.text(), repaired + '\n' + (lines ? other + '\n' : ''));
    if (lines) {
      const invalid = await intoSelection(row(1));
      assert.deepEqual([invalid.written, invalid.skipped, await invalid.blob.text()], [0, 1, '']);
      assert.deepEqual((await doc.results({ offset: 0, limit: 5 })).map(({ ref }) => ref.row), [0]);
      const matches = await doc.convert({ format: 'jsonl', scope: 'results', ref: selected });
      assert.equal(await matches.blob.text(), repaired + '\n');
    }
    assert.deepEqual(doc.info, edited);
    assert.equal(await doc.export().text(), saved);
  }
});

test('preserves a selected array as one JSONL record in JSON and JSONL exports', async () => {
  const array = '[9007199254740993125,0]';
  const empty = '[]';
  const object = '{"id":"0007","values":[false,null]}';
  const records = [array, empty, object];
  const original = file('\uFEFF' + records.join('\r\n') + '\r\nbad\r\n', 'array-records.jsonl');
  const document = await openDocument(original, 'lines');
  assert.equal((await document.scan({ ...query, issue: 'valid' })).total, 3);
  const filtered = await document.page({ ref: root, offset: 0, limit: 4, filtered: true });
  assert.deepEqual(filtered.rows.map(({ ref }) => ref), [row(0), row(1), row(2)]);
  const selection = (index, format, path = []) =>
    document.convert({ scope: 'selection', ref: { ...filtered.rows[index].ref, path }, format });
  for (const [index, value] of records.entries()) {
    const jsonl = await selection(index, 'jsonl');
    assert.deepEqual([jsonl.written, jsonl.skipped, await jsonl.blob.text()], [1, 0, value + '\n']);
    const reopened = await openDocument(file(jsonl.blob), 'auto');
    assert.equal(reopened.info.physicalCount, 1);
    assert.equal((await reopened.describe({ ref: row(0), source: true, original: true })).raw, value);

    const json = await selection(index, 'json');
    const jsonText = await json.blob.text();
    assert.deepEqual([json.written, json.skipped, jsonText], [1, 0, '[\n' + value + '\n]\n']);
    const jsonDocument = await openDocument(file(json.blob, 'selected.json'), 'auto');
    assert.equal(jsonDocument.info.total, 1);
  }

  const csv = await selection(0, 'csv');
  assert.deepEqual([csv.written, await csv.blob.text()], [2, 'Value\r\n9007199254740993125\r\n0\r\n']);
  const xlsx = await selection(0, 'xlsx');
  const { book, info } = await Workbook.open(file(xlsx.blob, 'selected.xlsx'));
  assert.deepEqual([xlsx.written, info.height, info.width], [2, 3, 1]);
  assert.deepEqual([0, 1, 2].map((index) => [book.get(index, 0).type, book.get(index, 0).raw]),
    [['s', 'Value'], ['s', '9007199254740993125'], ['n', '0']]);
  assert.equal(await (await selection(1, 'csv')).blob.text(), 'Value\r\n');
  const nested = await selection(2, 'jsonl', ['values']);
  assert.deepEqual([nested.written, await nested.blob.text()], [2, 'false\nnull\n']);
  const plainJson = await openDocument(file(array, 'array.json'), 'auto');
  const split = await plainJson.convert({ scope: 'file', format: 'jsonl' });
  assert.deepEqual([split.written, await split.blob.text()], [2, '9007199254740993125\n0\n']);
  for (const [scope, skipped] of [['results', 0], ['file', 1]]) {
    const out = await document.convert({ scope, format: 'jsonl' });
    assert.deepEqual([out.written, out.skipped, await out.blob.text()], [3, skipped, records.join('\n') + '\n']);
  }
  assert.deepEqual(new Uint8Array(await document.export().arrayBuffer()), new Uint8Array(await original.arrayBuffer()));
});

test('discovers automatic export columns from the matched JSONL records', async () => {
  const source = [
    { kind: 'dispatch', template: 'daily', operator: 'north', dock: 'preflight', stage: 'sent' },
    { kind: 'arrival', parcel: '00017', cases: 12, cleared: true },
    { kind: 'arrival', parcel: '00042', cases: 7, cleared: false },
  ].map((record) => JSON.stringify(record) + '\n').join('');
  const doc = await openDocument(file(source), 'lines');
  const wholeFile = 'kind,template,operator,dock,stage,parcel,cases,cleared\r\n';
  assert.deepEqual((await doc.catalog()).defaults.map(({ label }) => label), ['kind', 'template', 'operator', 'dock', 'stage']);
  const filter = { path: 'kind', op: 'equals', value: 'arrival' };
  assert.equal((await doc.scan({ ...query, rules: [filter] })).total, 2);
  const orderToken = 'parcel-descending';
  await doc.order({ path: 'parcel', desc: true, filtered: true, token: orderToken });
  const results = { scope: 'results', orderToken };
  const csv = await doc.convert({ ...results, format: 'csv' });
  assert.equal(await csv.blob.text(), 'kind,parcel,cases,cleared\r\narrival,00042,7,false\r\narrival,00017,12,true\r\n');
  const xlsx = await doc.convert({ ...results, format: 'xlsx' });
  const { book, info } = await Workbook.open(file(xlsx.blob, 'arrivals.xlsx'));
  assert.deepEqual([info.width, info.height], [4, 3]);
  assert.deepEqual([0, 1, 2, 3].map((col) => book.get(0, col).raw), ['kind', 'parcel', 'cases', 'cleared']);
  assert.deepEqual([book.get(1, 1), book.get(1, 2), book.get(1, 3)].map(({ type, raw }) => [type, raw]),
    [['s', '00042'], ['n', '7'], ['b', '0']]);
  assert.deepEqual([book.get(2, 1), book.get(2, 2), book.get(2, 3)].map(({ type, raw }) => [type, raw]),
    [['s', '00017'], ['n', '12'], ['b', '1']]);
  const explicit = await doc.convert({ ...results, format: 'csv', fields: ['cleared', 'parcel'] });
  assert.equal(await explicit.blob.text(), 'cleared,parcel\r\nfalse,00042\r\ntrue,00017\r\n');
  assert.ok((await (await doc.convert({ format: 'csv', scope: 'file' })).blob.text()).startsWith(wholeFile));
  assert.equal((await doc.scan({ ...query, rules: [{ ...filter, value: 'missing' }] })).total, 0);
  assert.equal(await (await doc.convert({ format: 'csv', scope: 'results' })).blob.text(), wholeFile);
  assert.equal(await doc.export().text(), source);
});

test('gives a generated whole-record column an unused heading in CSV and XLSX', async () => {
  const exact = '9007199254740993125';
  const records = [
    '{"Value":"North β","vAlUe_2":"First","ref":"00042","reading":' + exact + '}',
    'false',
    '{"Value":"南 dock","vAlUe_2":"Second","ref":"00017","reading":0}',
  ];
  const sources = [file('\uFEFF' + records.join('\r\n') + '\r\n', 'mixed.jsonl'),
    file('[\n' + records.join(',\n') + '\n]\n', 'mixed.json')];

  for (const source of sources) {
    const document = await openDocument(source, 'auto');
    for (const format of ['csv', 'xlsx']) {
      const converted = await document.convert({ format, scope: 'file' });
      assert.deepEqual([converted.written, converted.skipped], [3, 0]);
      const { book, info } = await Workbook.open(file(converted.blob, 'mixed.' + format));
      const expected = [
        ['Value', 'vAlUe_2', 'ref', 'reading', 'Value_3'],
        ['North β', 'First', '00042', exact, null],
        [null, null, null, null, format === 'csv' ? 'false' : '0'],
        ['南 dock', 'Second', '00017', '0', null],
      ];
      assert.deepEqual([info.height, info.width], [4, 5]);
      assert.deepEqual(expected.map((cells, row) => cells.map((_, col) => book.get(row, col)?.raw ?? null)), expected);
      if (format === 'csv') assert.equal(info.header, true);
      else {
        assert.equal(book.get(1, 3).type, 's');
        assert.equal(book.get(2, 4).type, 'b');
      }
      const explicit = await document.convert({ format, scope: 'file', fields: ['/vAlUe_2', '/Value', '$'] });
      const { book: projected } = await Workbook.open(file(explicit.blob, 'fields.' + format));
      assert.deepEqual([0, 1, 2].map((col) => projected.get(0, col).raw), ['/vAlUe_2', '/Value', '$']);
      assert.deepEqual([0, 1, 2].map((col) => projected.get(1, col).raw), ['First', 'North β', records[0]]);
    }
    const lines = await document.convert({ format: 'jsonl', scope: 'file' });
    assert.equal(await lines.blob.text(), records.join('\n') + '\n');
    assert.equal(document.export(), source);
  }

  const unambiguous = await openDocument(file('{"Value_2":"Authored"}\nfalse\n'), 'lines');
  const csv = await unambiguous.convert({ format: 'csv', scope: 'file' });
  assert.match(await csv.blob.text(), /^Value_2,Value\r\n/);
});

test('retains object row keys in automatically selected CSV and XLSX columns', async () => {
  const records = {
    '00017': { Key: 'North desk', key_2: 'First', Lane: 'East' },
    'Quai/β~': { Key: 'Night desk', key_2: 'Second', Lane: 'West' },
    '': { Key: 'Other desk', key_2: 'Third', Lane: 'South' },
  };
  const original = JSON.stringify(records, null, 2) + '\n';
  const document = await openDocument(file(original, 'dock.json'), 'json');
  const options = { scope: 'file' };
  const expected = [['Key_3', 'Key', 'key_2', 'Lane'], ['00017', 'North desk', 'First', 'East'],
    ['Quai/β~', 'Night desk', 'Second', 'West'], ['', 'Other desk', 'Third', 'South']];
  const csv = await document.convert({ ...options, format: 'csv' });
  assert.equal(await csv.blob.text(), expected.map((cells) => cells.join(',') + '\r\n').join(''));
  const excel = await document.convert({ ...options, format: 'xlsx' });
  const { book } = await Workbook.open(file(excel.blob, 'dock.xlsx'));
  assert.deepEqual(expected.map((cells, row) => cells.map((_, col) => book.get(row, col).raw)), expected);
  assert.equal(book.get(1, 0).type, 's');
  assert.equal(await document.export().text(), original);
  const explicit = await document.convert({ ...options, format: 'csv', fields: ['Lane', 'Key'] });
  assert.equal(await explicit.blob.text(), 'Lane,Key\r\nEast,North desk\r\nWest,Night desk\r\nSouth,Other desk\r\n');

  const values = Object.values(records);
  const array = await openDocument(file(JSON.stringify(values), 'dock.json'), 'json');
  const lines = await openDocument(file(values.map((value) => JSON.stringify(value)).join('\n')), 'lines');
  const ordinary = expected.map((cells) => cells.slice(1).join(',') + '\r\n').join('');
  for (const control of [array, lines]) {
    assert.equal(await (await control.convert({ ...options, format: 'csv' })).blob.text(), ordinary);
  }
});

test('keeps visible object row keys in a selection export from filtered JSONL', async () => {
  const keys = ['00042', 'Quai/β~', ''];
  const quantity = '9007199254740993125';
  const cells = '{"Key":"same","key_2":"same","code":"0005","quantity":' + quantity + '}';
  const team = '{' + keys.map((key) => JSON.stringify(key) + ':' + cells).join(',') + '}';
  const source = file('\uFEFF{"status":"ready","team":' + team + '}\r\n{"status":"queued","team":{}}\r\n');
  const document = await openDocument(source, 'lines');
  assert.equal((await document.scan({ ...query, path: 'status', op: 'equals', value: 'ready' })).total, 1);
  const visible = await document.page({ ref: root, offset: 0, limit: 10, filtered: true });
  assert.deepEqual(visible.rows.map(({ ref }) => ref.row), [0]);
  const ref = await document.locate({ ref: visible.rows[0].ref, path: '/team' });
  const catalog = await document.catalog({ ref });
  const items = await document.page({ ref, offset: 0, limit: 10, columns: catalog.defaults });
  assert.deepEqual(items.rows.map(({ key }) => key), keys);

  const selection = { scope: 'selection', ref };
  const expected = [['Key_3', 'Key', 'key_2', 'code', 'quantity'],
    ...keys.map((key) => [key, 'same', 'same', '0005', quantity])];
  const csv = await document.convert({ ...selection, format: 'csv' });
  assert.equal(await csv.blob.text(), expected.map((cells) => cells.join(',') + '\r\n').join(''));
  const excel = await document.convert({ ...selection, format: 'xlsx' });
  const { book, info } = await Workbook.open(file(excel.blob, 'team.xlsx'));
  assert.deepEqual([info.height, info.width], [4, 5]);
  assert.deepEqual(expected.map((cells, index) => cells.map((_, col) => book.get(index, col).raw)), expected);
  assert.deepEqual([book.get(1, 0).type, book.get(1, 3).type, book.get(1, 4).type], ['s', 's', 's']);

  const explicit = { ...selection, fields: ['code', 'quantity'] };
  const columnRows = [['code', 'quantity'], ...keys.map(() => ['0005', quantity])];
  assert.equal(await (await document.convert({ ...explicit, format: 'csv' })).blob.text(),
    columnRows.map((cells) => cells.join(',') + '\r\n').join(''));
  const explicitBook = await Workbook.open(file((await document.convert({ ...explicit, format: 'xlsx' })).blob, 'columns.xlsx'));
  assert.deepEqual([explicitBook.info.height, explicitBook.info.width], [4, 2]);
  assert.deepEqual(columnRows.map((cells, index) => cells.map((_, col) => explicitBook.book.get(index, col).raw)), columnRows);
  for (const [scope, count] of [['results', 1], ['file', 2]]) {
    const out = await document.convert({ format: 'csv', scope, ref });
    assert.equal(out.written, count);
    assert.match(await out.blob.text(), /^status,team\r\n/);
  }
  assert.deepEqual(new Uint8Array(await document.export().arrayBuffer()), new Uint8Array(await source.arrayBuffer()));
});

test('rejects lossy table cells while preserving original JSON and the supported projection', async () => {
  const readings = ['A\uFFFD\u0000\u001f\ufffe\uffff\r\t🚀_x0000_Z', 'A\ud800Z', 'A\udc00Z', 'A🚀Z', 'A\\ud800Z'];
  const records = readings.map((reading, index) => JSON.stringify({ id: '000' + (index + 1), reading, nested: { reading } }));
  const sources = [file('\uFEFF' + records.join('\r\n') + '\r\n', 'readings.jsonl'),
    file('[\n' + records.join(',\n') + '\n]\n', 'readings.json')];
  for (const source of sources) {
    const document = await openDocument(source, 'auto');
    const lines = document.mode === 'lines';
    const lost = (path, row) => ({ issue: 'export-unpaired-surrogate', details: { path, heading: false, row } });
    for (const format of ['csv', 'xlsx']) {
      const options = { format, scope: 'file' };
      await assert.rejects(document.convert({ ...options, fields: ['id', 'reading'] }),
        lines ? lost('$.reading', 1) : lost('$[1].reading', undefined));
      const selected = lines ? row(2, ['reading']) : { path: [2, 'reading'] };
      await assert.rejects(document.convert({ format, scope: 'selection', ref: selected }),
        lines ? lost('$.reading', 2) : lost('$[2].reading', undefined));

      const nested = await document.convert({ ...options, fields: ['id', 'nested'] });
      assert.deepEqual([nested.written, nested.skipped], [5, 0]);
      const { book } = await Workbook.open(file(nested.blob, 'readings.' + format));
      assert.deepEqual(readings.map((_, index) => book.get(index + 1, 0).raw), ['0001', '0002', '0003', '0004', '0005']);
      assert.deepEqual(readings.map((_, index) => JSON.parse(book.get(index + 1, 1).raw).reading), readings);
      const first = lines ? row(0) : { path: [0] };
      const safe = await document.convert({ format, scope: 'selection', ref: first, fields: ['reading'] });
      const { book: safeBook } = await Workbook.open(file(safe.blob, 'control.' + format));
      assert.equal(safeBook.get(1, 0).raw, readings[0]);
    }
    if (lines) {
      const filter = await document.scan({ ...query, rules: [{ path: 'id', op: 'equals', value: '0003' }] });
      assert.equal(filter.total, 1);
      await assert.rejects(document.convert({ format: 'csv', scope: 'results', fields: ['reading'] }), lost('$.reading', 2));
    }
    const jsonl = await document.convert({ format: 'jsonl', scope: 'file' });
    const reopened = await openDocument(file(jsonl.blob), 'auto');
    assert.deepEqual(await Promise.all(readings.map((_, index) =>
      reopened.describe({ ref: row(index, ['reading']) }).then(({ node }) => node.preview))), readings);
    const json = await document.convert({ format: lines ? 'json' : 'pretty', scope: 'file' });
    assert.deepEqual(JSON.parse(await json.blob.text()).map(({ reading }) => reading), readings);
    assert.equal(document.export(), source);
    assert.equal(document.info.revision, 0);
  }
});

test('locates an unrepresentable table heading and generated object key', async () => {
  const heading = 'reading\ud800';
  const headingPath = '$["reading\\ud800"]';
  const source = file(JSON.stringify({ id: '0031', [heading]: 'whole' }) + '\n');
  const document = await openDocument(source, 'auto');
  const mapping = { good: { value: 'ok' }, ['item\udc00']: { value: 'retained' } };
  const keyed = await openDocument(file(JSON.stringify({ items: mapping }), 'mapping.json'), 'auto');
  for (const format of ['csv', 'xlsx']) {
    await assert.rejects(document.convert({ format, scope: 'file' }), {
      issue: 'export-unpaired-surrogate', details: { path: headingPath, heading: true, row: undefined },
    });
    const safe = await document.convert({ format, scope: 'file', fields: [headingPath] });
    const { book } = await Workbook.open(file(safe.blob, 'heading.' + format));
    assert.deepEqual([book.get(0, 0).raw, book.get(1, 0).raw], [headingPath, 'whole']);

    const selection = { format, scope: 'selection', ref: { path: ['items'] } };
    await assert.rejects(keyed.convert(selection), {
      issue: 'export-unpaired-surrogate', details: { path: '$.items["item\\udc00"]', heading: false, row: undefined },
    });
    const explicit = await keyed.convert({ ...selection, fields: ['value'] });
    const { book: rows } = await Workbook.open(file(explicit.blob, 'keys.' + format));
    assert.deepEqual([rows.get(1, 0).raw, rows.get(2, 0).raw], ['ok', 'retained']);
  }
});

test('reports an XLSX cell text limit and keeps longer structured values in other formats', async () => {
  const notes = '港'.repeat(32_766) + '終';
  const selection = { scope: 'file', fields: ['id', 'notes'] };
  const open = (text) => openDocument(file(JSON.stringify({ id: '00017', notes: text }) + '\n'), 'lines');
  const atLimit = await open(notes);
  const xlsx = await atLimit.convert({ ...selection, format: 'xlsx' });
  const { book } = await Workbook.open(file(xlsx.blob, 'dispatch.xlsx'));
  assert.equal(book.value({ row: 1, col: 0 }).text, '00017');
  assert.equal(book.value({ row: 1, col: 1 }).text, notes);

  const longer = notes + '岸';
  const overLimit = await open(longer);
  const issue = { issue: 'sheet-xlsx-cell-text-limit' };
  await assert.rejects(overLimit.convert({ ...selection, format: 'xlsx' }), issue);
  const csv = await overLimit.convert({ ...selection, format: 'csv' });
  const csvBytes = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await csv.blob.arrayBuffer());
  assert.equal(csvBytes, '\uFEFFid,notes\r\n00017,' + longer + '\r\n');
  const reopened = await Workbook.open(file(csv.blob, 'dispatch.csv'));
  await assert.rejects(reopened.book.convert({ scope: 'sheet', format: 'xlsx' }), issue);
  const jsonl = await overLimit.convert({ ...selection, format: 'jsonl' });
  assert.deepEqual(JSON.parse(await jsonl.blob.text()), { id: '00017', notes: longer });
});

test('preserves JSONL numbers below the Excel worksheet minimum as literal text', async () => {
  const values = [
    ['1.23e-323', 's'], ['-1.22e-323', 's'], ['1e-309', 's'], ['-1e-309', 's'],
    ['2.2250738585072e-308', 's'], ['2.22507385850721e-308', 'n'], ['-2.22507385850721e-308', 'n'],
    ['1e-325', 's'], ['-1e-325', 's'], ['0', 'n'], ['-0.00e+77', 'n'],
    ['-12.3456789012345', 'n'], ['9007199254740993123', 's'],
  ];
  const source = values.map(([raw]) => '{"id":"0028","reading":' + raw + ',"unselected":true}').join('\n');
  const doc = await openDocument(file(source), 'lines');
  const columns = { scope: 'file', fields: ['reading', 'id'] };
  const xlsx = await doc.convert({ format: 'xlsx', ...columns });
  const { book, info } = await Workbook.open(file(xlsx.blob, 'readings.xlsx'));
  assert.equal(info.width, 2);
  assert.equal(book.value({ row: 0, col: 0 }).text, 'reading');
  for (const [index, [raw, type]] of values.entries()) {
    const { cell } = book.value({ row: index + 1, col: 0 });
    assert.deepEqual({ raw: cell.raw, type: cell.type }, { raw, type });
    assert.equal(book.value({ row: index + 1, col: 1 }).text, '0028');
  }
  const csv = await doc.convert({ format: 'csv', ...columns });
  const csvBytes = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await csv.blob.arrayBuffer());
  assert.equal(csvBytes, '\uFEFFreading,id\r\n' + values.map(([raw]) => raw + ',0028\r\n').join(''));
});

test('preserves trailing blank record positions when selected JSONL columns are exported to XLSX', async () => {
  const original = '{"id":"0028","lane":"North","state":"Checked"}\n' +
    '{"state":"Unassigned","operator":17}\n' +
    '{"id":"0042","lane":"South","state":"Checked"}\n' +
    '{"state":"Closed","operator":18}\n';
  const document = await openDocument(file(original, 'dispatch.jsonl'), 'lines');
  const selection = { scope: 'file', fields: ['id', 'lane'] };
  const xlsx = await document.convert({ format: 'xlsx', ...selection });
  assert.deepEqual([xlsx.written, xlsx.skipped], [4, 0]);
  const exported = file(xlsx.blob, 'dispatch.xlsx');
  const { book, info } = await Workbook.open(exported);
  assert.deepEqual([info.height, info.width], [5, 2]);
  const expected = [['id', 'lane'], ['0028', 'North'], [null, null], ['0042', 'South'], [null, null]];
  assert.deepEqual(expected.map((cells, row) => cells.map((_, col) => book.get(row, col)?.raw ?? null)), expected);
  const preview = await ExcelBook.open(exported, { windowed: true });
  const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 5, columns: 2 });
  assert.deepEqual([window.totalRows, window.totalColumns], [5, 2]);
  assert.deepEqual(window.cells, expected.map((cells) => cells.map((cell) => cell ?? '')));
  const csv = await document.convert({ format: 'csv', ...selection });
  const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await csv.blob.arrayBuffer());
  assert.equal(csvText, '\uFEFFid,lane\r\n0028,North\r\n,\r\n0042,South\r\n,\r\n');
  assert.equal(await document.export().text(), original);
});

test('keeps records with one empty field in a selected-column CSV', async () => {
  const doc = await openDocument(file('{"id":"0017"}\n{}\n{"id":""}\n{"id":null}\n{"id":"0042"}\n{}\n', 'dispatch.jsonl'), 'lines');
  const csv = await doc.convert({ format: 'csv', scope: 'file', fields: ['id'] });
  assert.deepEqual([csv.written, csv.skipped], [6, 0]);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await csv.blob.arrayBuffer());
  assert.equal(text, '\uFEFFid\r\n0017\r\n""\r\n""\r\n""\r\n0042\r\n""\r\n');
});

test('reopens structured CSV with literal delimiters in its column labels', async (t) => {
  const source = file('{"Supplier; facility":"Raven Works; West Pier","Reference; lot":"00017"}\n' +
    '{"Supplier; facility":"Cedar Shop; North Yard","Reference; lot":"00021"}\n');
  const doc = await openDocument(source, 'lines');
  const cases = [
    ['automatic columns', [], [['Supplier; facility', 'Reference; lot'], ['Raven Works; West Pier', '00017'], ['Cedar Shop; North Yard', '00021']]],
    ['single explicit column', ['/Reference; lot'], [['/Reference; lot'], ['00017'], ['00021']]],
  ];
  for (const [label, fields, expected] of cases) await t.test(label, async () => {
    const { blob } = await doc.convert({ format: 'csv', scope: 'file', fields });
    const { book, info } = await Workbook.open(file(blob, 'converted.csv'));
    assert.deepEqual([info.height, info.width], [expected.length, expected[0].length]);
    const rows = expected.map((values, row) => values.map((_, col) => book.value({ row, col }).text));
    assert.deepEqual(rows, expected);
  });
});

test('structure comparison distinguishes added and removed paths and ignores numeric spelling differences', async () => {
  const original = '{"group":{"items":[1,2],"name":"old"},"gone":true,"id":9007199254740997}';
  const doc = await openDocument(new File([original], 'left.json'), 'json');
  await assert.rejects(doc.diff({ left: root, file: { size: limits.jsonBytes + 1 } }), { issue: 'diff-size' });
  await assert.rejects(doc.diff({ left: root, file: file(new Uint8Array([0xff])) }), { issue: 'diff-encoding' });
  await assert.rejects(doc.diff({ left: root, file: file('{') }), { issue: 'diff-syntax', message: /position 1/ });
  const result = await doc.diff({ left: { path: [] }, file: new File([
    '{"group":{"items":[1.0,3],"name":"old","new":true},"id":9007199254740997.0}',
  ], 'right.json') });
  assert.deepEqual(result.totals, { added: 1, removed: 1, changed: 1 });
  assert.deepEqual(result.differences.map(({ path }) => path), [['group', 'items', 1], ['group', 'new'], ['gone']]);
  const records = await openDocument(file('{"x":1}\n{\n'), 'lines');
  await assert.rejects(records.diff({ left: row(0), right: row(1) }), { issue: 'diff-record' });
});

test('plain JSON comparisons retain both sources’ duplicate-field locations and compare the last values', async () => {
  const original = '\uFEFF{\r\n  "amount": 1,\r\n  "amount": 9007199254740997123\r\n}\r\n';
  const revision = '{\n  "amount": 2,\n  "amount": 9007199254740997124\n}\n';
  const document = await openDocument(file(original, 'original.json'), 'json');
  const result = await document.diff({ left: root, file: file(revision, 'revision.json') });
  assert.deepEqual(result.duplicateKeys.before, document.info.duplicateKeys);
  assert.deepEqual(result.duplicateKeys.after, { key: 'amount', offset: 19, line: 3, column: 3, count: 1 });
  assert.deepEqual(result.byType.changed, [{
    type: 'changed', path: ['amount'], label: '$.amount',
    before: { kind: 'number', text: '9007199254740997123' },
    after: { kind: 'number', text: '9007199254740997124' },
  }]);
  await assert.rejects(document.diff({
    left: root, file: file(revision.replace('124', '124,'), 'invalid.json'),
  }), { issue: 'diff-syntax' });

  const records = await openDocument(file('{"amount":9007199254740997124}\n{"amount":2}', 'original.jsonl'), 'lines');
  const comparedRecord = await records.diff({ left: row(0), file: file(revision, 'revision.json') });
  assert.equal(comparedRecord.duplicateKeys.before, undefined);
  assert.deepEqual(comparedRecord.duplicateKeys.after, result.duplicateKeys.after);
  assert.equal(comparedRecord.differences.length, 0);
  const comparedLines = await records.diff({ left: root, whole: true,
    file: file('{"amount":2,"amount":9007199254740997124}\n{"amount":2}', 'revision.jsonl') });
  assert.deepEqual(comparedLines.unchecked, { before: 0, after: 1 });
  assert.equal(comparedLines.duplicateKeys, undefined);
});

test('preserves bounded previews for every comparison category', async () => {
  const keys = Array.from({ length: 1001 }, (_, index) => 'field' + index);
  const original = Object.fromEntries(keys.map((key, index) => [key, index]));
  const revised = Object.fromEntries(keys.map((key, index) => [key, index + 1]));
  original.removed = 'from the earlier draft';
  revised.added = 'from the revised draft';
  const document = await openDocument(file(JSON.stringify(original), 'original.json'), 'json');
  const { totals, differences, byType } = await document.diff({
    left: root, file: file(JSON.stringify(revised), 'revised.json'),
  });
  assert.deepEqual(totals, { added: 1, removed: 1, changed: 1001 });
  assert.equal(differences.length, 1000);
  assert.deepEqual(differences.at(-1).path, ['field999']);
  assert.deepEqual(byType.changed, differences);
  assert.equal(byType.removed[0].before.text, 'from the earlier draft');
  assert.equal(byType.added[0].after.text, 'from the revised draft');
});

test('reports exact comparison file bytes before switching to structural comparison', async () => {
  const doc = await openDocument(file('{"text":"before"}'), 'json');
  const input = file('{"text":"实际修改"}');
  const progress = [];
  const result = await doc.diff({ left: root, file: input }, (step) => progress.push(step));
  assert.deepEqual(progress[0], { phase: 'json-read', read: 0, total: input.size });
  assert.deepEqual(progress.at(-2), { phase: 'json-read', read: input.size, total: input.size });
  assert.deepEqual(progress.at(-1), { phase: 'compare' });
  assert.equal(result.differences[0].after.text, '实际修改');
});

test('cancels an in-progress comparison read and compares another source on the same document', async () => {
  const doc = await openDocument(file('{"text":"before"}'), 'json');
  const input = file('{"text":"after"}');
  const started = Promise.withResolvers();
  let cancelled = false;
  input.stream = () => new ReadableStream({
    cancel() { cancelled = true; },
  });
  const pending = doc.diff({ left: root, file: input }, (step) => started.resolve(step));
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(await started.promise, { phase: 'json-read', read: 0, total: input.size });
  doc.cancelOperation();
  await rejected;
  assert.equal(cancelled, true);
  const result = await doc.diff({ left: root, file: file('{"text":"after"}') });
  assert.equal(result.differences[0].after.text, 'after');
  assert.equal(doc.info.revision, 0);
});

test('shows the first different digit when two exact JSON numbers have the same preview', async () => {
  const prefix = '-1.' + '2'.repeat(170);
  const tail = '5'.repeat(180);
  const exponent = '8'.repeat(170);
  const pairs = {
    coefficient: [prefix + '3e-104', prefix + '4e-104'],
    distantExponent: [prefix + '3' + tail + 'E-' + exponent, prefix + '4' + tail + 'E-' + exponent],
    exponent: ['2E-' + exponent + '3', '2E-' + exponent + '4'],
    small: ['-7e-401', '-8e-401'],
    equal: ['1e1000000000000000', '10e999999999999999'],
  };
  const side = (index) => file('{' + Object.entries(pairs).map(([key, numbers]) => JSON.stringify(key) + ':' + numbers[index]).join(',') + '}');
  const original = side(0);
  const doc = await openDocument(original, 'json');
  const result = await doc.diff({ left: root, file: side(1) });
  assert.deepEqual(result.totals, { added: 0, removed: 0, changed: 4 });
  const values = Object.fromEntries(result.differences.map(({ path: [key], before, after }) => [key, [before.text, after.text]]));
  assert.deepEqual(values.small, pairs.small);
  for (const key of ['coefficient', 'distantExponent', 'exponent']) {
    const [before, after] = values[key];
    assert.notEqual(before, after);
    assert.ok(before.length <= 151 && after.length <= 151);
    if (key !== 'exponent') assert.ok(before.startsWith('-1.') && after.startsWith('-1.'));
  }
  assert.ok(values.coefficient[0].endsWith('3e-104') && values.coefficient[1].endsWith('4e-104'));
  assert.ok(values.distantExponent[0].includes('22223') && values.distantExponent[1].includes('22224'));
  assert.ok(values.distantExponent.every((value) => value.includes('E-')));
  assert.ok(values.exponent[0].endsWith('3') && values.exponent[1].endsWith('4'));
  assert.equal(doc.export(), original);
});

test('shows a bounded Unicode excerpt when long JSON strings have identical prefixes', async () => {
  const prefix = 'unchanged chapter. '.repeat(20);
  const tail = ' continuing verbatim'.repeat(20);
  const pairs = {
    note: [prefix + 'North depot' + tail, prefix + 'South depot' + tail],
    emoji: [prefix + '😀 Shift' + tail, prefix + '😃 Shift' + tail],
    hidden: [prefix + '\t ready' + tail, prefix + '\u200b ready' + tail],
    boundary: [prefix + '😀' + 'B'.repeat(11) + '4' + tail, prefix + '😀' + 'B'.repeat(11) + '5' + tail],
    suffix: [prefix + 'ready', prefix + 'ready '],
    controls: [prefix + '\u0000'.repeat(14) + 'a' + '\u0000'.repeat(14), prefix + '\u0000'.repeat(14) + 'b' + '\u0000'.repeat(14)],
    short: ['open', 'closed'],
    equal: [prefix, prefix],
  };
  const side = (index) => file(JSON.stringify(Object.fromEntries(Object.entries(pairs).map(([key, values]) => [key, values[index]]))));
  const original = side(0);
  const doc = await openDocument(original, 'json');
  const { totals, differences } = await doc.diff({ left: root, file: side(1) });
  assert.deepEqual(totals, { added: 0, removed: 0, changed: 7 });
  const values = Object.fromEntries(differences.map(({ path: [key], before, after }) => [key, [before.text, after.text]]));
  assert.deepEqual(values.short, pairs.short);
  for (const key of Object.keys(values).filter((key) => key !== 'short')) {
    const [before, after] = values[key];
    assert.notEqual(before, after, key);
    assert.ok(before.length <= 151 && after.length <= 151, key);
    assert.ok(before.isWellFormed() && after.isWellFormed(), key);
  }
  assert.ok(values.note[0].includes('North depot') && values.note[1].includes('South depot'));
  assert.ok(values.emoji[0].includes('😀') && values.emoji[1].includes('😃'));
  assert.ok(values.hidden[0].includes('\\t') && values.hidden[1].includes('\\u200b'));
  assert.ok(values.suffix[0].endsWith('ready"') && values.suffix[1].endsWith('ready "'));
  assert.equal(doc.export(), original);
});

test('displays a pointer fragment by decoding its URI layer once', () => {
  const source = '#/%D9%83%D9%8A%D9%84%252F/1/%23~1~0';
  const label = readableJsonPointerFragment(source);
  assert.equal(label, '#/كيل%2F/1/#~1~0');
  assert.deepEqual(readPath(label.slice(1)), ['كيل%2F', '1', '#/~']);
  assert.equal(readableJsonPointerFragment('#%2Fprice'), '#/price');
  for (const value of ['#', '#/properties/price', '#/invalid%Q0', '#/invalid%FF', '#/line%0Abreak', '#/bidi%E2%80%AE', '#anchor%20text', '/literal%2F']) {
    assert.equal(readableJsonPointerFragment(value), value);
  }
});

test('schema checks use local references, and infer a schema for mixed input', () => {
  const schema = '{"$defs":{"money":{"type":"number","minimum":1}},"properties":{"price":{"$ref":"#/$defs/money"}}}';
  assert.equal(validateSchema('{"price":2.5}', schema).valid, true);
  const result = validateSchema('{"price":0}', schema);
  assert.equal(result.valid, false);
  const minimum = result.errors.find(({ keyword }) => keyword === 'minimum');
  assert.equal(minimum.instanceLocation, '#/price');
  assert.match(minimum.keywordLocation, /\/minimum$/u);
  assert.throws(() => validateSchema('{"price":9007199254740997}', schema), {
    issue: 'schema-number', message: /exact numeric comparison at \$\.price/u,
    details: { path: ['price'], keyword: 'minimum' },
  });
  assert.equal(validateSchema('{"price":9007199254740997}', '{"type":"object"}').valid, true);
  assert.throws(() => validateSchema('{}', '{"$ref":"https://example.test/demo"}'), { issue: 'schema-reference', message: /current file/ });
  assert.throws(() => validateSchema('{}', '{'), { issue: 'schema-syntax', message: /position 1/ });
  assert.throws(() => validateSchema('{}', '[]'), { issue: 'schema-type' });
  assert.throws(() => validateSchema('"x"', '{"pattern":"["}'), { issue: 'schema-rule' });
  const mixed = '[{"name":"mint"},true]';
  assert.equal(validateSchema(mixed, inferSchema(mixed)).valid, true);
  assert.equal(validateSchema('[null]', inferSchema(mixed)).valid, false);
});

for (const key of ['$ref', '$recursiveRef']) {
  test('treats ' + key + ' in JSON Schema samples and literal values as data', () => {
    const sample = { [key]: 'invoice/127' };
    for (const schema of [
      { const: sample },
      { enum: [sample] },
      { type: 'object', default: sample, examples: [sample], 'x-note': sample },
      { $defs: { record: { const: sample } }, $ref: '#/$defs/record' },
      { type: 'object', properties: { [key]: { const: sample[key] } } },
    ]) {
      const text = JSON.stringify(schema);
      assert.equal(validateSchema(JSON.stringify(sample), text).valid, true);
      assert.equal(validateSchema('42', text).valid, false);
    }
  });

  test('rejects external ' + key + ' at declared and locally referenced schema targets', () => {
    const external = { [key]: 'invoice/127' };
    for (const schema of [
      external,
      { properties: { unused: external } },
      { allOf: [{ items: external }] },
      { $defs: { record: external }, $ref: '#/$defs/record' },
      { 'x-rules': { 'record/a%': external }, $ref: '#/x-rules/record~1a%25' },
      { contentSchema: { $anchor: 'packet', ...external }, $ref: '#packet' },
    ]) {
      assert.throws(() => validateSchema('{}', JSON.stringify(schema)), { issue: 'schema-reference', message: /current file/ });
    }
  });
}

test('reports unsupported dynamic references at declared and resolved local schema targets', () => {
  const draft = 'https://json-schema.org/draft/2020-12/schema';
  const types = { record: { $dynamicAnchor: 'record', type: 'object', properties: { label: { type: 'string' } } } };
  const dynamic = { $dynamicRef: '#record' };
  const invalid = '{"label":42}';
  const unsupported = { issue: 'schema-dynamic-ref', message: /Draft 2020-12 \$dynamicRef/u };
  const content = { contentMediaType: 'application/json', contentSchema: { $anchor: 'packet', ...dynamic } };
  for (const schema of [
    { $defs: { ...types, active: dynamic }, $ref: '#/$defs/active' },
    { $schema: draft, $defs: types, ...content, $ref: '#/contentSchema' },
    { $schema: draft, $defs: types, ...content, $ref: '#packet' },
    { $schema: draft, $defs: types, 'x-rules': { 'Dispatch/ref%': dynamic }, $ref: '#/x-rules/Dispatch~1ref%25' },
  ]) assert.throws(() => validateSchema(invalid, JSON.stringify(schema)), unsupported);

  const literal = { $dynamicRef: 'Visible sample text' };
  const example = { $schema: draft, const: literal, default: literal, examples: [literal],
    properties: { $dynamicRef: { type: 'string' } }, ...content };
  assert.equal(validateSchema(JSON.stringify(literal), JSON.stringify(example)).valid, true);
  const ordinary = JSON.stringify({ $schema: draft, $defs: types, examples: [literal], ...content,
    contentSchema: { $anchor: 'packet', $ref: '#/$defs/record' }, $ref: '#packet' });
  assert.equal(validateSchema('{"label":"Bay 17"}', ordinary).valid, true);
  const mismatch = validateSchema(invalid, ordinary);
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.errors.some(({ keyword, instanceLocation }) => keyword === 'type' && instanceLocation === '#/label'));
  assert.throws(() => validateSchema(invalid, JSON.stringify({ $schema: draft, examples: [dynamic], $ref: '#/examples/0' })),
    { issue: 'schema-rule', message: /Unresolved \$ref/u });
});

test('uses the referenced resource dialect and visits a cyclic local schema once', () => {
  const draft2020 = 'https://json-schema.org/draft/2020-12/schema';
  const draft7 = 'http://json-schema.org/draft-07/schema#';
  const branch = (draft) => ({ $schema: draft, $id: 'urn:example:resource', 'x-rules': {
    child: { $id: 'urn:example:child', 'x-rules': { target: { type: 'string', $dynamicRef: '#node' } } },
  } });
  const target = '/resource/x-rules/child/x-rules/target';
  const legacy = { $schema: draft2020, $defs: { resource: branch(draft7) }, $ref: '#/$defs' + target };
  assert.equal(validateSchema('"Text"', JSON.stringify(legacy)).valid, true);
  assert.equal(validateSchema('42', JSON.stringify(legacy)).valid, false);
  const modern = { $schema: draft7, definitions: { resource: branch(draft2020) }, $ref: '#/definitions' + target };
  assert.throws(() => validateSchema('"Text"', JSON.stringify(modern)),
    { issue: 'schema-dynamic-ref', message: /Draft 2020-12 \$dynamicRef/u });

  const cycle = { $schema: draft2020, type: 'string', examples: [{ $dynamicRef: '#literal' }],
    $defs: { start: { $ref: '#/x-rules/a' } }, 'x-rules': { a: { $ref: '#/x-rules/b' }, b: { $ref: '#/x-rules/a' } } };
  assert.equal(validateSchema('"Notes"', JSON.stringify(cycle)).valid, true);
  cycle['x-rules'].b.$dynamicRef = '#node';
  assert.throws(() => validateSchema('"Notes"', JSON.stringify(cycle)),
    { issue: 'schema-dynamic-ref', message: /Draft 2020-12 \$dynamicRef/u });
});

test('numeric bracket paths never round a long identifier into a neighbouring key', async () => {
  const id = '9007199254740993';
  const record = '{"9007199254740992":"other","9007199254740993":"selected"}';
  const path = '$[' + id + ']';
  for (const mode of ['json', 'lines']) {
    const doc = await openDocument(file(record), mode);
    const ref = mode === 'lines' ? row(0) : root;
    const selected = await doc.locate({ ref, path });
    assert.deepEqual(selected, { ...ref, path: [id] });
    assert.equal((await doc.describe({ ref: selected, expanded: true, limit: 0 })).fullString, 'selected');
    await assert.rejects(doc.locate({ ref, path: '$[9007199254740992' + '0'.repeat(400) + ']' }), { issue: 'path-missing' });
  }
  assert.equal(atPath(['first'], readPath(path)), undefined);
  assert.deepEqual(readPath('$[0]'), [0]);
});

test('JSON and JSONL search fold expanded characters and preserve the surrounding source offsets', async () => {
  const lead = 'ß'.repeat(208);
  const item = lead + '|STRAẞE|End';
  const json = JSON.stringify({ [item]: 'Straße', note: item });
  for (const mode of ['json', 'lines']) {
    const original = mode === 'lines' ? json + '\n' : json;
    const doc = await openDocument(file(original), mode);
    for (const scope of ['keys', 'values']) {
      assert.equal((await doc.scan({ ...query, term: 'strasse|', scope })).total, 1);
      const [match] = await doc.results({ offset: 0, limit: 1 });
      assert.equal(match.hit, '…' + 'ß'.repeat(21) + '|STRAẞE|End');
    }
    assert.equal((await doc.scan({ ...query, scope: 'values', op: 'equals', value: 'strasse' })).total, 1);
    assert.equal((await doc.scan({ ...query, term: 'strasse', caseSensitive: true })).total, 0);
    assert.equal(await doc.export().text(), original);
  }
});
