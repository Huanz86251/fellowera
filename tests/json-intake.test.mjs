import assert from 'node:assert/strict';
import test from 'node:test';
import { openDocument } from '../src/data/document.js';
import { convertJsonArrayToLines } from '../src/data/json-array-intake.js';
import { nonFiniteLiterals, repairIntakeJson } from '../src/data/json-intake-repair.js';
import { formatJson, jsonSyntaxLocation, limits, parseDocumentJson, parseJson } from '../src/data/json.js';
import { looksLikeJsonArray, looksLikeMultilineJson, readStructuredText } from '../src/data/json-text.js';
import { readChunkBytes } from '../src/data/lines.js';

const input = (value, name = 'audit.json') => new File([value], name);
const decode = (base64) => Buffer.from(base64, 'base64');
const duplicate = decode('eyJkdXAiOiAxLCAiZHVwIjogMn0K');
const utf16 = decode('//57ACIAdQB0AGYAMQA2ACIAOgAgACIAD1zvehZ/AXgiAH0ACgA=');
const latin = decode('eyJuYW1lIjogImNhZukifQo=');
const nonFinite = decode('eyJhIjogTmFOLCAiYiI6IEluZmluaXR5LCAiYyI6IC1JbmZpbml0eX0K').toString('utf8');

test('opens a JSON with conflicting duplicates, keeping lossless latest values and the original bytes', async () => {
  const document = await openDocument(input(duplicate, 'v-only-dup.json'), 'json');
  assert.deepEqual(document.info.duplicateKeys, { count: 1, key: 'dup', offset: 11, line: 1, column: 12 });
  assert.equal((await document.describe({ ref: { path: ['dup'] } })).node.preview, '2');
  assert.deepEqual(Buffer.from(await document.export().arrayBuffer()), duplicate);
  assert.equal(await (await document.convert({ format: 'compact', scope: 'file' })).blob.text(), '{"dup":2}\n');
  const nested = '{"a":{"__proto__":0,"__proto__":9007199254740993123},"x":-0,"x":-0}';
  const { value, duplicateKeys } = parseDocumentJson(nested);
  assert(Object.hasOwn(value.a, '__proto__'));
  assert.equal(formatJson(value), '{"a":{"__proto__":9007199254740993123},"x":-0}');
  assert.equal(duplicateKeys.count, 1);
  assert.throws(() => parseJson(nested), /Duplicate key/u);
});

test('duplicate JSON fields compare types before keys, even in nested values', () => {
  const text = '\uFEFF{\r\n  "slot":{"data":[["a"]]},\r\n  "sl\\u006ft":{"data":[{"0":"a"}]},' +
    '"price":123,"price":{"value":"123","isLosslessNumber":true}}';
  const { value, duplicateKeys } = parseDocumentJson(text);
  assert.deepEqual(duplicateKeys, { key: 'slot', count: 2, line: 3, column: 3, offset: text.indexOf('"sl\\u') });
  assert.equal(formatJson(value), '{"slot":{"data":[{"0":"a"}]},"price":{"value":"123","isLosslessNumber":true}}');
  assert.throws(() => parseJson(text), /Duplicate key/u);
  assert.equal(parseDocumentJson('{"x":{"a":1,"b":[]},"x":{"b":[],"a":1}}').duplicateKeys, undefined);
});

test('honors UTF-16 BOMs and exact explicit legacy encodings', async () => {
  const expected = '{"utf16": "小端编码"}\n';
  const little = await readStructuredText(input(utf16));
  assert.equal(little.encoding, 'utf-16le');
  assert.equal(little.text, expected);
  const big = Buffer.from(utf16).swap16();
  assert.deepEqual(await readStructuredText(input(big)), { text: expected, encoding: 'utf-16be' });
  await assert.rejects(readStructuredText(input(latin)), { issue: 'json-intake-encoding' });
  assert.equal((await readStructuredText(input(latin), { encoding: 'iso-8859-1' })).text, '{"name": "café"}\n');
  const printable = Buffer.from([34, 0x80, 0x85, 34]);
  assert.equal((await readStructuredText(input(printable), { encoding: 'iso-8859-1' })).text, '"\u0080\u0085"');
  const gbk = Buffer.from([34, 0xd6, 0xd0, 0xce, 0xc4, 34]);
  assert.equal((await readStructuredText(input(gbk), { encoding: 'gbk' })).text, '"中文"');
  const original = input(latin);
  const selected = await openDocument(original, 'json', undefined, { encoding: 'iso-8859-1' });
  assert.equal((await selected.describe({ ref: { path: ['name'] } })).node.preview, 'café');
  assert.deepEqual(Buffer.from(await selected.export().arrayBuffer()), latin);
});

test('keeps the attempted encoding on complete and streaming decode failures', async () => {
  const legacy = input(Buffer.from('["café"]\n', 'latin1'));
  const truncatedUtf16 = input(Buffer.from([0xff, 0xfe, 0x5b]));
  for (const [file, encoding, attempted] of [[legacy, 'auto', 'utf-8'], [legacy, 'gbk', 'gbk'], [truncatedUtf16, 'auto', 'utf-16le']]) {
    const diagnostic = { issue: 'json-intake-encoding', details: { encoding: attempted } };
    await assert.rejects(readStructuredText(file, { encoding }), diagnostic);
    await assert.rejects(convertJsonArrayToLines(file, undefined, { encoding }), diagnostic);
  }
});

test('recognizes complete multiline JSON without treating a valid JSONL first line as a format mismatch', async () => {
  const document = input('\ufeff\r\n[\n  {"id": 1},\n  {"id": 2}\n]\n');
  assert(await looksLikeJsonArray(document));
  assert(await looksLikeMultilineJson(document));
  await assert.rejects(openDocument(document, 'lines'), { issue: 'json-intake-expected-lines' });
  assert.equal((await openDocument(document, 'json')).info.total, 2);
  assert.equal((await openDocument(document, 'lines', undefined, { exactLines: true })).mode, 'lines');
  for (const source of ['{"id":1}\n{"id":2}\n', '[{"id":1}]\n', '{"dup":1,"dup":2}\n{"id":2}\n']) {
    assert.equal(await looksLikeMultilineJson(input(source)), false);
  }
  assert.equal(await looksLikeJsonArray(input('{"records":[]}')), false);
  assert.equal((await openDocument(input('{broken\n{"id":2}\n'), 'lines')).info.total, 2);
});

test('uses LF record boundaries when distinguishing JSON Lines from multiline JSON', async () => {
  const record = '{"id":1,\r"label":"survey"}';
  for (const ending of ['', '\n', '\r\n']) {
    const source = record + ending;
    const file = input(source, 'survey.jsonl');
    assert.equal(await looksLikeMultilineJson(file), false);
    for (const mode of ['auto', 'lines']) {
      const doc = await openDocument(file, mode);
      assert.equal(doc.mode, 'lines');
      assert.equal(doc.info.total, 1);
      const { blob } = await doc.convert({ scope: 'file', format: 'json' });
      assert.deepEqual(JSON.parse(await blob.text()), [{ id: 1, label: 'survey' }]);
    }
    assert.equal((await openDocument(input(source), 'auto')).mode, 'json');
  }
  const multiline = input(record.replace('\r', '\r\n'), 'survey.jsonl');
  await assert.rejects(openDocument(multiline, 'auto'), { issue: 'json-intake-expected-lines' });
  const joined = await openDocument(input('{"id":1}\r{"id":2}', 'survey.jsonl'), 'auto');
  assert.equal(joined.info.total, 1);
  assert.equal((await joined.describe({ ref: { row: 0, path: [] } })).issue, 'record-syntax');
});

test('locates syntax failures using original line and column across CRLF and UTF-16 code units', async () => {
  const source = '\ufeff[\r\n {"😀": 24 "missing": 7}\r\n]';
  let failure;
  try { parseJson(source); } catch (error) { failure = error; }
  const offset = source.indexOf('"missing"');
  assert.deepEqual(jsonSyntaxLocation(source, failure), { offset, line: 2, column: 12, kind: 'comma' });
  await assert.rejects(openDocument(input('[\r\n  {"id": 1,}\r\n]'), 'json'), (error) => error.details?.line === 2 && error.details.kind === 'trailing-comma');
});

test('reports JSONL causes and one-based source locations without rewriting or copying an entire key', async () => {
  const bad = '{"id": 99, "sku": "000099", "price": 1.0, ok: true}';
  const lines = ['{"id": 1}', '', '[]', '{}', bad, '{"a":1,}', '{"k":}', '{"a" 0}', '[1 2]', '{"z":1', '{"k":"x', '{' + 'x'.repeat(80) + ':1}'];
  const doc = await openDocument(input('\ufeff' + lines.join('\r\n'), 'logs.jsonl'), 'lines');
  const { rows } = await doc.page({ ref: { path: [] }, offset: 0, limit: lines.length });
  const selected = await doc.describe({ ref: { row: 4, path: [] }, source: true, original: true });
  assert.equal(selected.raw, bad);
  assert.deepEqual(selected.syntax, { line: 5, column: 43, offset: 42, kind: 'quoted-key', key: 'ok' });
  assert.deepEqual(rows[4].syntax, selected.syntax);
  assert.equal(rows[1].syntax, undefined);
  assert.deepEqual(rows.slice(5).map((row) => row.syntax.kind), ['trailing-comma', 'value', 'colon', 'comma', 'line-end', 'string', 'quoted-key']);
  assert.equal(rows.at(-1).syntax.key, undefined);
});

test('keeps the JSONL suggestion when file detection encounters a long parser diagnostic', async () => {
  const text = '{\r\n  "reading": ' + '7'.repeat(1_010_000) + 'e}\r\n';
  await assert.rejects(openDocument(input(text, 'Readings.txt'), 'auto'), {
    name: 'SyntaxError', message: 'Could not detect the format. Select JSONL to inspect malformed lines.',
  });
});

test('offers explicit non-finite replacements and preserves literals already inside strings', async () => {
  assert.deepEqual(nonFiniteLiterals(nonFinite).map(({ token }) => token), ['NaN', 'Infinity', '-Infinity']);
  await assert.rejects(repairIntakeJson({ text: nonFinite }), { issue: 'repair-non-finite' });
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: nonFinite, nonFinite: 'string' })), { a: 'NaN', b: 'Infinity', c: '-Infinity' });
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: nonFinite, nonFinite: 'null' })), { a: null, b: null, c: null });
  const mixed = '{ "Infinity": "NaN", /* Infinity */ original: "-Infinity", value: +Infinity }';
  assert.deepEqual(nonFiniteLiterals(mixed).map(({ token }) => token), ['+Infinity']);
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: mixed, nonFinite: 'null' })), { Infinity: 'NaN', original: '-Infinity', value: null });
  assert.deepEqual(nonFiniteLiterals('{"template": "NaN and Infinity", NaN /* key */ : "literal"}'), []);
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: '{"a": NaN "b": Infinity}', nonFinite: 'null' })), { a: null, b: null });
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: 'NaN\nInfinity', nonFinite: 'null' })), [null, null]);
  assert.deepEqual(JSON.parse(await repairIntakeJson({ text: '{"a":NaN and more}' })), { a: 'NaN and more' });
});

test('converts scoped array items with lossless values and does not deliver malformed arrays', async () => {
  const source = '[\r\n{"code":9007199254740993123,"text":"Escaped ] and \\" text"},\n[2,-0],\nnull,\n"雪"\n]';
  const progress = [];
  const result = await convertJsonArrayToLines(input(source), (value) => progress.push(value));
  assert.equal(result.file.name, 'audit.jsonl');
  assert.equal(result.records, 4);
  const lines = (await result.file.text()).trimEnd().split('\n');
  assert.deepEqual(lines, ['{"code":9007199254740993123,"text":"Escaped ] and \\" text"}', '[2,-0]', 'null', '"雪"']);
  assert.equal(progress.at(-1).count, 4);
  assert.equal(progress.at(-1).read, progress.at(-1).total);
  for (const malformed of ['[1,]', '[1,,2]', '[\uFEFF1]', '[\u00A01]', '[{"name":"absent"}', '[1] true']) {
    await assert.rejects(convertJsonArrayToLines(input(malformed)), { issue: 'json-array-syntax' });
  }
  assert.equal((await convertJsonArrayToLines(input('[ \n ]'))).file.size, 0);
});

test('keeps UTF-8 characters and escape state across Blob chunk boundaries and honors cancellation', async () => {
  const start = '["';
  const value = 'a'.repeat(readChunkBytes - start.length - 1) + '雪';
  const file = input(start + value + '\\"hello", 9007199254740993123]');
  const result = await convertJsonArrayToLines(file);
  const [first, last] = (await result.file.text()).trimEnd().split('\n');
  assert.equal(JSON.parse(first), value + '"hello');
  assert.equal(last, '9007199254740993123');
  const controller = new AbortController();
  await assert.rejects(convertJsonArrayToLines(file, ({ read }) => {
    if (read >= readChunkBytes) controller.abort();
  }, { signal: controller.signal }), { name: 'AbortError' });
});

test('converts an escaped array item larger than its compact UTF-8 JSONL record', async () => {
  const count = 1_398_102;
  const escaped = '"' + '\\u4e2d'.repeat(count) + '"';
  assert(Buffer.byteLength(escaped) > limits.lineBytes);
  const result = await convertJsonArrayToLines(input('[' + escaped + ',9007199254740993123]'));
  assert.equal(result.records, 2);
  assert.equal(await result.file.text(), '"' + '中'.repeat(count) + '"\n9007199254740993123\n');
  const reopened = await openDocument(result.file, 'lines', undefined, { exactLines: true });
  assert.equal(reopened.info.total, 2);
  assert.equal((await reopened.describe({ ref: { row: 0, path: [] } })).issue, undefined);
});

test('checks the UTF-8 size of a converted JSONL record including its newline', async () => {
  const value = '中'.repeat(Math.floor((limits.lineBytes - 3) / 3));
  const atLimit = input('["' + value + 'ab"]');
  const result = await convertJsonArrayToLines(atLimit);
  assert.equal(result.file.size, limits.lineBytes);
  await assert.rejects(convertJsonArrayToLines(input('["' + value + 'abc"]')), {
    issue: 'jsonl-output-record-size', details: { record: 1, limit: limits.lineBytes },
  });
});

test('enforces a distinct UTF-8 source item budget before parsing the item', async () => {
  const limit = 16 * 1024 * 1024;
  const literal = '中'.repeat(1024 * 1024);
  const available = limit - Buffer.byteLength(literal) - 2;
  const escaped = '\\u0061'.repeat(Math.floor(available / 6));
  const last = 'a'.repeat(available % 6);
  const atLimit = input('[0,"' + literal + escaped + last + '"]');
  assert.equal(atLimit.size - '[0,]'.length, limit);
  const result = await convertJsonArrayToLines(atLimit);
  assert.equal(result.records, 2);
  assert.equal(result.file.size, Buffer.byteLength(literal) + escaped.length / 6 + last.length + '0\n""\n'.length);
  const overflow = '[0,"' + literal + escaped + last + 'a"]';
  assert(overflow.length < limit);
  await assert.rejects(convertJsonArrayToLines(input(overflow)), {
    issue: 'json-array-item-size', details: { record: 2, limit },
  });
});

test('nesting capacity is separate from syntax errors across JSON, JSONL and array conversion', async () => {
  const nested = count => '['.repeat(count) + '9007199254740993123' + ']'.repeat(count);
  const boundary = nested(limits.jsonDepth);
  await openDocument(input(boundary), 'json');
  const quoted = JSON.stringify({ key: '[{\\"}]['.repeat(1500) });
  assert.deepEqual(parseJson(quoted), JSON.parse(quoted));
  for (const count of [limits.jsonDepth + 1, 3000, 200000]) {
    for (const mode of ['json', 'auto']) {
      await assert.rejects(openDocument(input(nested(count)), mode), { issue: 'json-depth', details: { limit: limits.jsonDepth } });
    }
  }
  await assert.rejects(convertJsonArrayToLines(input('[' + nested(3000) + ']')), { issue: 'json-depth' });
  const records = await openDocument(input(nested(3000) + '\n{"ok":true}', 'mixed.jsonl'), 'lines');
  const { rows } = await records.page({ ref: { path: [] }, offset: 0, limit: 2 });
  assert.equal(rows[0].issue, 'json-depth');
  assert.equal(rows[0].state, 'oversize');
  assert.equal(rows[1].state, 'valid');
  await assert.rejects(openDocument(input('{"broken":}'), 'json'), { name: 'SyntaxError', issue: 'json-intake-syntax' });
});

for (const mode of ['json', 'lines']) {
  test(mode + ' checks the destination depth before editing or moving a branch', async () => {
    const nested = (depth) => '['.repeat(depth) + '7' + ']'.repeat(depth);
    const source = '{"node":0,"list":[],"deep":' + nested(limits.jsonDepth - 1) + '}\n';
    const file = input(source, mode === 'lines' ? 'deep.jsonl' : 'deep.json');
    const document = await openDocument(file, mode);
    const ref = (key) => ({ path: [key], ...(mode === 'lines' && { row: 0 }) });
    const original = document.info;
    const issue = { issue: 'json-depth', details: { limit: limits.jsonDepth } };
    await assert.rejects(document.edit({ ref: ref('node'), edit: { action: 'set', text: nested(limits.jsonDepth) } }), issue);
    await assert.rejects(document.edit({ ref: ref('list'), edit: { action: 'add', text: nested(limits.jsonDepth - 1) } }), issue);
    await assert.rejects(document.edit({ ref: ref('deep'), edit: { action: 'move', target: ref('list') } }), issue);
    await assert.rejects(document.prepareBatch({ scope: 'file', action: 'field', field: 'node', replacement: nested(limits.jsonDepth) }), issue);
    assert.deepEqual(document.info, original);
    assert.equal(document.export(), file);
    await document.edit({ ref: ref('node'), edit: { action: 'set', text: nested(limits.jsonDepth - 1) } });
    const copy = await document.export();
    const reopened = await openDocument(input(copy, file.name), 'auto');
    assert.equal((await reopened.describe({ ref: ref('node') })).node.kind, 'array');
    assert.equal((await reopened.describe({ ref: ref('deep') })).node.kind, 'array');
    document.undo();
    assert.equal(document.export(), file);
  });
}
