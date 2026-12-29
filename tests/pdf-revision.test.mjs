import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';
import { alignRevisionPages, attachRevisionText, normalizeRevisionOcrText, normalizeRevisionText, orderRevisionPairs, revisionTextChanges, revisionTokenChanges } from '../src/pdf/revision-diff.js';
import { reportFindings, revisionMatches, revisionNeedsReview } from '../src/pdf/revision-findings.js';

const pages = (text) => text.map((line, index) => ({ number: index + 1, text: normalizeRevisionText(line) }));
const pageMap = (value) => value.map(({ earlier, revised, reordered }) => [earlier, revised, reordered]);

test('pairs changed and moved PDF pages around an insertion in a report with repeated headers', () => {
  const header = 'Service report / Reference SR-017 ';
  const cover = 'Service report Delivery date: ';
  const field = 'Site requirements Inspect the pump and sensor.';
  const review = 'Reviewed by the site team No follow-up was needed.';
  const diagram = 'Inspection image Original appearance';
  const appendix = 'Appendix Retain the reference for the next visit.';
  const earlier = pages([cover + '22 November', field, review, diagram, appendix].map((text) => header + text));
  const revised = pages([cover + '3 December', review, 'Check electrical isolation switch.', field, diagram, appendix].map((text) => header + text));
  assert.deepEqual(pageMap(alignRevisionPages(earlier, revised)), [[1, 1, false], [3, 2, true], [null, 3, false], [2, 4, true], [4, 5, false], [5, 6, false]]);
});

test('uses appearance to distinguish repeated scan labels and exposes inferred replacements', () => {
  const scans = (keys) => keys.map((key, index) => ({ number: index + 1, text: 'Scanned report', visual: { key } }));
  const results = alignRevisionPages(scans(['cover', 'meter-blue', 'meter-orange', 'draft']), scans(['cover', 'meter-orange', 'meter-blue', 'amended']));
  assert.deepEqual(pageMap(results), [[1, 1, false], [3, 2, true], [2, 3, true], [4, 4, false]]);
  assert.equal(results.at(-1).method, 'position');
});

test('handles deletion, insertion and manual page pair order without calling shifts moves', () => {
  const front = 'Title page, production service guide';
  const back = 'Appendix, refer all inquiries to dispatch';
  const before = pages([front, 'Parts inventory', back]);
  const after = pages([front, 'Payment terms', 'Site review', back]);
  assert.deepEqual(pageMap(alignRevisionPages(before, after)), [[1, 1, false], [null, 2, false], [null, 3, false], [2, null, false], [3, 4, false]]);
  const rows = orderRevisionPairs([{ earlier: 1, revised: 1 }, { earlier: 4, revised: 7 }, { earlier: 5, revised: 8 }]);
  assert.deepEqual(rows.map(({ reordered }) => reordered), [false, false, false]);
});

test('pairs repeated pages in sequence when one identical page is removed', () => {
  const before = pages(['Inspection report', 'Blank separator', 'Blank separator', 'Blank separator', 'Appendix']);
  const after = pages(['Inspection report', 'Blank separator', 'Blank separator', 'Appendix']);
  assert.deepEqual(pageMap(alignRevisionPages(before, after)), [[1, 1, false], [2, 2, false], [3, 3, false], [4, null, false], [5, 4, false]]);
});

test('keeps word boundaries, Unicode and separate change locations', () => {
  const { changes, total } = revisionTextChanges('送货截止 22 November. Inspect the pump before leaving.',
    '送货截止 3 December. Inspect the sensor before leaving.');
  assert.equal(total, 2);
  assert.deepEqual(changes.map(({ before, after }) => [before, after]), [['22 November', '3 December'], ['pump', 'sensor']]);
  const { changes: [addition] } = revisionTextChanges('abc def', 'abc abc def');
  assert.equal(addition.lead + addition.before + addition.tail, 'abc def');
  assert.equal(addition.lead + addition.after + addition.tail, 'abc abc def');
  assert.deepEqual(revisionTextChanges(normalizeRevisionText('cafe\u0301\n  验收'), 'café 验收'), { changes: [], total: 0 });
});

test('bounds heavily rewritten pages and long lists of word changes', () => {
  const rewritten = revisionTextChanges('old clause '.repeat(1600), 'fresh text '.repeat(1600));
  assert.equal(rewritten.coarse, true);
  assert.ok(rewritten.changes[0].before.length <= 450);
  const before = Array.from({ length: 48 }, (_, i) => 'clause' + i + ' old');
  const after = Array.from({ length: 48 }, (_, i) => 'clause' + i + ' edited');
  const report = revisionTextChanges(before.join(' '), after.join(' '));
  assert.equal(report.total, 48);
  assert.equal(report.changes.length, 32);
});

test('compares mixed OCR and selectable text without treating Han spacing as an edit', () => {
  const earlier = { text: '交付 状态：等 待 审核 Batch AB' };
  const revised = { text: '交付状态 ：完成 验收 Batch A B', ocr: { status: 'recognized' } };
  const row = attachRevisionText({ earlier: 2, revised: 3 }, earlier, revised);
  assert.deepEqual(row.text.changes.map(({ before, after }) => [before, after]), [
    ['等待审核', '完成验收'], ['AB', 'A B'],
  ]);
  assert(revisionMatches(row, '完成 验 收'));
  assert.equal(revisionNeedsReview(row), false);
  assert.equal(normalizeRevisionOcrText('巡检   记录 SR  018  3 December'), '巡检记录 SR 018 3 December');
});

test('separates unreadable OCR from a real change and retains review status in reports', () => {
  const known = { text: 'Delivery date: 3 December', ocr: { status: 'recognized', low: true } };
  const unreadable = attachRevisionText({ earlier: 1, revised: 1 }, { text: 'Annotation only', ocr: { status: 'empty' } }, known);
  assert.equal(unreadable.text, null);
  assert(revisionNeedsReview(unreadable));
  assert.deepEqual(reportFindings([unreadable], { scope: 'all', textAllowed: true })[0].ocr, unreadable.ocr);
  const fallback = attachRevisionText({ earlier: 1, revised: 1 }, { text: 'Delivery date: 22 November',
    ocr: { status: 'unavailable', fallback: true } }, known);
  assert.equal(fallback.text.changes[0].after, '3 December');
  assert(revisionNeedsReview(fallback));
});

test('preserves grapheme boundaries and supports non-English revision text without Intl.Segmenter', () => {
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    delete Intl.Segmenter;
    const { graphemeSegments } = await import(${JSON.stringify(new URL('../src/shared/text-segments.js', import.meta.url).href)});
    const { tokenizeRevisionText, revisionTextChanges } = await import(${JSON.stringify(new URL('../src/pdf/revision-diff.js', import.meta.url).href)});
    const compound = 'e\\u0301👩‍🔬🇨🇳';
    assert.deepEqual([...graphemeSegments(compound)].map(part => part.segment), ['e\\u0301', '👩‍🔬', '🇨🇳']);
    const change = revisionTextChanges('Team 👩‍🔬 confirmed', 'Team 👩‍💻 confirmed').changes[0];
    assert.equal(change.before, '👩‍🔬');
    assert.equal(change.after, '👩‍💻');
    assert.equal(tokenizeRevisionText('Révision 中文 20 نوفمبر').join(''), 'Révision 中文 20 نوفمبر');
    assert.equal(revisionTextChanges('送货截止 22 novembre', '送货截止 23 novembre').total, 1);
  `], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});

test('keeps complete characters in PDF change excerpts and both context edges without moving token ranges', () => {
  const left = 'l'.repeat(149);
  const right = 'r'.repeat(149);
  const old = 'a'.repeat(447);
  const next = 'b'.repeat(446);
  const earlier = ['📎' + left, old + '😀notes', right + 'e\u0301'];
  const revised = [earlier[0], next + '👩🏾‍🔬notes', earlier[2]];
  assert.deepEqual(revisionTokenChanges(earlier, revised, { includeRanges: true }).changes, [{
    before: old + '…', after: next + '…', lead: left, tail: right, earlierRange: [1, 2], revisedRange: [1, 2],
  }]);
  const fits = 'a'.repeat(448) + '📎';
  assert.equal(revisionTokenChanges([fits], ['new']).changes[0].before, fits);
  const context = 'A'.repeat(148) + '📎';
  assert.equal(revisionTokenChanges([context, 'old'], [context, 'new']).changes[0].lead, context);
});
