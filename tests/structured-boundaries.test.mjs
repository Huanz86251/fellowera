import assert from 'node:assert/strict';
import test from 'node:test';
import { compareValues } from '../src/data/compare.js';
import { openDocument } from '../src/data/document.js';
import { readFormatterPreview } from '../src/data/formatter-preview.js';
import { compareScalar, formatJson, limits, parseJson } from '../src/data/json.js';
import { numericSchemaType } from '../src/data/schema-numbers.js';

const describe = (doc, row) => doc.describe({ ref: { row, path: [] }, source: true, original: true });

test('JSONL previews stop before a partial UTF-8 character and never carry bytes across records', async () => {
  const encoder = new TextEncoder();
  for (const character of ['é', '漢', '🧪']) {
    const size = encoder.encode(character).length;
    for (let available = 1; available <= size; available++) {
      const prefix = 'x'.repeat(limits.linePreviewBytes - available);
      const input = new File([prefix, character, 'tail\r\nnext\n', new Uint8Array([0xe2, 0x82])], 'sample.jsonl');
      const doc = await openDocument(input, 'lines');
      const preview = await describe(doc, 0);
      assert.equal(preview.issue, 'record-syntax');
      assert.equal(preview.sourceKind, 'record-preview');
      assert.equal(preview.truncated, true);
      assert.equal(preview.raw, available === size ? prefix + character : prefix);
      assert.equal(preview.raw, (await readFormatterPreview(input)).text);
      assert.equal((await describe(doc, 1)).raw, 'next');
      const broken = await describe(doc, 2);
      assert.equal(broken.issue, 'record-encoding');
      assert.equal(broken.raw, '\uFFFD');
      assert.equal(broken.truncated, false);
    }
  }
});

test('oversized JSONL record previews omit only the file BOM and preserve source bytes on download', async () => {
  const prefix = 'x'.repeat(limits.linePreviewBytes - 2);
  const input = new File(['\uFEFF', prefix, '🧪', 'z'.repeat(limits.lineBytes), '\r\n\uFEFF{}'], 'large.jsonl');
  const doc = await openDocument(input, 'lines');
  const preview = await describe(doc, 0);
  assert.equal(preview.issue, 'record-size');
  assert.equal(preview.raw, prefix);
  assert.equal(preview.truncated, true);
  const embedded = await describe(doc, 1);
  assert.equal(embedded.issue, 'record-bom');
  assert.equal(embedded.raw, '\uFEFF{}');
  const output = await doc.export();
  assert.equal(output.size, input.size);
  assert.deepEqual(new Uint8Array(await output.arrayBuffer()), new Uint8Array(await input.arrayBuffer()));
});

test('the 4096-digit exponent budget is independent of its sign', () => {
  const digits = '8'.repeat(4096);
  const one = parseJson('1');
  for (const sign of ['', '+', '-']) {
    const exact = parseJson('1e' + sign + digits);
    assert.equal(compareScalar(exact, one), sign === '-' ? -1 : 1);
    assert.equal(compareScalar(exact, parseJson('1.00E' + sign + '00' + digits)), 0);
    assert.throws(() => compareScalar(parseJson('1e' + sign + digits + '1'), one), /4,096 digits/);
  }
  assert.equal(compareScalar(parseJson('1e+' + digits), parseJson('1e' + digits)), 0);
});

test('array alignment recognizes signed exponents and falls back to literal identity beyond the digit budget', async () => {
  const digits = '8'.repeat(4096);
  const literal = '1e+' + digits + '1';
  const before = parseJson('[0,1e+' + digits + ',' + literal + ',2]');
  const after = parseJson('[5,0,1.00e' + digits + ',' + literal + ',2]');
  const noop = () => {};
  const result = await compareValues(before, after, noop, noop);
  assert.deepEqual(result.totals, { added: 1, removed: 0, changed: 0 });
  assert.deepEqual(result.differences[0].path, [0]);
});

test('comparison and schema typing preserve a distant significant digit and ignore trailing zeros', () => {
  const fraction = '1.' + '0'.repeat(64_000) + '1';
  const exponent = 'e-999999999999999999';
  const value = parseJson(fraction + exponent);
  assert.equal(compareScalar(value, parseJson('1' + exponent)), 1);
  assert.equal(compareScalar(value, parseJson(fraction + '000' + exponent)), 0);
  assert.equal(formatJson(value), fraction + exponent);
  assert.equal(numericSchemaType(value), 'number');
  assert.equal(numericSchemaType(parseJson(fraction + '000e64001')), 'integer');
  assert.equal(numericSchemaType(parseJson(fraction + '000e64000')), 'number');
});
