import test from 'node:test';
import assert from 'node:assert/strict';
import { sizeLabel } from '../src/shared/file-size.js';
import { webLocales } from '../src/app/web-locales.js';
import { batchCompressionLimits } from '../src/pdf/compression-target.js';

test('file sizes use decimal units even for tiny records', () => {
  for (const [bytes, label] of [
    [0, '0 KB'], [1, '0.001 KB'], [55, '0.055 KB'], [1000, '1 KB'], [1024, '1 KB'], [103414, '103.4 KB'],
    [1177, '1.2 KB'], [999949, '999.9 KB'], [999999, '1 MB'], [1e6, '1 MB'], [1e9, '1 GB'], [1e12, '1 TB'],
  ]) assert.equal(sizeLabel(bytes), label);
});

test('hard limits and small sizes follow the active language without rounding the allowance', () => {
  for (const { tag } of webLocales) {
    const format = new Intl.NumberFormat(tag, { maximumFractionDigits: 6 }).format;
    assert.equal(sizeLabel(103414, tag), format(103.4) + ' KB');
    assert.equal(sizeLabel(55, tag), format(0.055) + ' KB');
    assert.equal(sizeLabel(batchCompressionLimits.maxFileBytes, tag, { exact: true }), format(134.217728) + ' MB');
    assert.equal(sizeLabel(batchCompressionLimits.maxBatchBytes, tag, { exact: true }), format(268.435456) + ' MB');
  }
});
