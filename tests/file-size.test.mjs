import test from 'node:test';
import assert from 'node:assert/strict';
import { sizeLabel } from '../src/shared/file-size.js';
import { webLocales } from '../src/app/web-locales.js';
import { batchCompressionLimits } from '../src/pdf/compression-target.js';
import pdfOrganizeGuides from '../src/app/guides/pdf-organize.js';

test('file sizes use decimal units even for tiny records', () => {
  for (const [bytes, label] of [
    [0, '0 B'], [1, '1 B'], [55, '55 B'], [999, '999 B'], [1000, '1 KB'], [1024, '1 KB'], [103414, '103.4 KB'],
    [1177, '1.2 KB'], [999949, '999.9 KB'], [999999, '1 MB'], [1e6, '1 MB'], [1e9, '1 GB'], [1e12, '1 TB'],
  ]) assert.equal(sizeLabel(bytes), label);
});

test('hard limits round down to one decimal in all interface languages without changing actual sizes', () => {
  for (const { tag } of webLocales) {
    const format = new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }).format;
    assert.equal(sizeLabel(103414, tag), format(103.4) + ' KB');
    for (const bytes of [0, 1, 55, 999]) {
      assert.equal(sizeLabel(bytes, tag), format(bytes) + ' B');
      assert.equal(sizeLabel(bytes, tag, { exact: true }), format(bytes) + ' B');
    }
    assert.equal(sizeLabel(1000, tag), format(1) + ' KB');
    assert.equal(sizeLabel(1199, tag), format(1.2) + ' KB');
    assert.equal(sizeLabel(1199, tag, { exact: true }), format(1.1) + ' KB');
    assert.equal(sizeLabel(1200, tag, { exact: true }), format(1.2) + ' KB');
    assert.equal(sizeLabel(8 * 1024 ** 2, tag, { exact: true }), format(8.3) + ' MB');
    assert.equal(sizeLabel(192 * 1024 ** 2, tag, { exact: true }), format(201.3) + ' MB');
    assert.equal(sizeLabel(999999, tag, { exact: true }), format(999.9) + ' KB');
    assert.equal(sizeLabel(batchCompressionLimits.maxFileBytes, tag, { exact: true }), format(134.2) + ' MB');
    assert.equal(sizeLabel(batchCompressionLimits.maxBatchBytes, tag, { exact: true }), format(268.4) + ' MB');
  }
});

test('hard limits use decimal units only once the full unit fits', () => {
  for (const [multiple, unit] of [[1000, 'KB'], [1e6, 'MB'], [1e9, 'GB'], [1e12, 'TB']]) {
    const label = bytes => sizeLabel(bytes, 'en', { exact: true });
    assert.equal(label(multiple), '1 ' + unit);
    assert.equal(label(multiple + multiple / 10 - 1), '1 ' + unit);
    assert.equal(label(multiple + multiple / 10), '1.1 ' + unit);
    assert.equal(label(1000 * multiple - 1), '999.9 ' + unit);
  }
});

test('the batch compression guide and live limits agree', () => {
  const answers = pdfOrganizeGuides['batch-compress-pdf'].faq.map(([, answer]) => answer).join(' ');
  const { maxFiles, maxFileBytes, maxBatchBytes } = batchCompressionLimits;
  assert.ok(answers.includes(maxFiles + ' PDFs'));
  for (const limit of [maxFileBytes, maxBatchBytes]) {
    assert.ok(answers.includes(sizeLabel(limit, 'en', { exact: true })));
  }
});
