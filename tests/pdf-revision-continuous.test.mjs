import assert from 'node:assert/strict';
import test from 'node:test';
import { compareContinuousWording } from '../src/pdf/revision-continuous.js';
import { reportFindings, revisionMatches, revisionOcrNotes, revisionPageChanged } from '../src/pdf/revision-findings.js';

const pages = (...entries) => entries.map((entry, index) => ({ number: index + 1,
  ...(typeof entry === 'string' ? { text: entry } : entry) }));
const edits = (result) => result.rows.flatMap((row) => row.text.changes.map(({ before, after }) => [before, after]));

test('compares unchanged reflow across page counts and locates a real replacement in both sources', () => {
  const header = 'Maintenance handover for the North Pump Station.';
  const scope = 'After the isolation permit is closed, attach the leak check sheet.';
  const body = 'Acceptance threshold: 18 psi at the bypass connection.';
  const earlier = pages(header + ' ' + scope, body);
  const revised = pages(header, scope, body);
  assert.equal(compareContinuousWording(earlier, revised).total, 0);
  revised[2].text = body.replace('18', '21');
  const result = compareContinuousWording(earlier, revised);
  assert.deepEqual(edits(result), [['18', '21']]);
  assert.deepEqual(result.rows[0].sources, { earlier: [2], revised: [3] });
  assert.equal(revisionPageChanged(result.rows[0]), false);
});

test('keeps all selected source pages for a spanning change and respects extraction permissions', () => {
  const earlier = pages('Use the approved evacuation', { number: 4, text: 'route. Report to the lead.' });
  const revised = pages('Use the approved emergency exit. Report to the lead.');
  const result = compareContinuousWording(earlier, revised);
  const [row] = result.rows;
  assert.deepEqual(edits(result), [['evacuation route', 'emergency exit']]);
  assert.deepEqual(row.sources, { earlier: [1, 4], revised: [1] });
  assert(revisionMatches(row, '4'));
  assert(!revisionMatches(row, '3'));
  assert.deepEqual(reportFindings([row], { scope: 'all', textAllowed: true })[0].sources, row.sources);
  assert.deepEqual(reportFindings([row], { scope: 'all', textAllowed: false }), []);
});

test('keeps CJK pagination out of wording changes and identifies actual OCR page sources', () => {
  const left = pages('交付状态等待', { text: '审核。检查设备。', ocr: { status: 'recognized', low: true } });
  assert.equal(compareContinuousWording(left, pages('交付状态等待审核。', '检查设备。')).total, 0);
  const result = compareContinuousWording(left, pages('交付状态完成验收。', '检查设备。'));
  assert.deepEqual(edits(result), [['等待审核', '完成验收']]);
  assert.deepEqual(revisionOcrNotes(result.rows[0]), [{ side: 'earlier', page: 2, status: 'low' }]);
  assert(revisionMatches(result.rows[0], '完成 验收'));
});

test('keeps unreadable scans from turning known clauses into changes and checks wording beyond the gap', () => {
  const before = pages('Maintenance work order with confirmed start time and safety team contact.',
    'The isolator on the north pipeline must remain closed during work.',
    'The engineer validates the position of the bypass valve before collecting the baseline reading. Set pressure to 18 psi.');
  const after = [before[0], { number: 2, text: '', sourceText: false }, { ...before[2], text: before[2].text.replace('18', '21') }];
  const result = compareContinuousWording(before, after);
  assert.deepEqual(result.coverage, { earlier: [], revised: [2] });
  assert.deepEqual(edits(result), [['18', '21']]);
  assert.deepEqual(result.rows[0].sources, { earlier: [3], revised: [3] });
});

test('aligns widely distributed edits in a long report and exposes the local text limit', () => {
  const text = Array.from({ length: 360 }, (_, i) =>
    `Record ${i} confirms the calibration interval for this pressure device. Attach the inspection sheet and reset the gauge afterward.`);
  const earlier = pages(...text);
  const revised = pages(...text.map((line, i) => i % 3 === 0 ? line.replace('interval', 'threshold') : line));
  const result = compareContinuousWording(earlier, revised);
  assert.equal(result.total, 120);
  assert.equal(result.hidden, 0);
  assert(result.rows.every((row) => !row.text.coarse));
  assert.deepEqual(result.rows.at(-1).sources, { earlier: [358], revised: [358] });
  assert.equal(compareContinuousWording(pages(...Array(130).fill('aa '.repeat(6666))), revised).limited, true);
});

test('retains complete context on both sides of a change across a page break', () => {
  const lead = 'l'.repeat(148);
  const tail = 'r'.repeat(148);
  const text = (word) => pages('Page 📎' + lead, word + ' ' + tail + '👩‍🔬.');
  const { rows } = compareContinuousWording(text('draft'), text('final'));
  assert.deepEqual(rows[0].sources, { earlier: [2], revised: [2] });
  assert.deepEqual(rows[0].text.changes, [{
    lead: lead + ' ', revisedLead: lead + ' ', before: 'draft', after: 'final', tail: ' ' + tail, revisedTail: ' ' + tail,
  }]);
});
