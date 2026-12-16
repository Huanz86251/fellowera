import assert from 'node:assert/strict';
import test from 'node:test';
import { citationSearchState, pendingCitationSearch, searchCitationSources } from '../src/evidence/citation-search.js';
import { citationPassagePattern, citationStreamText } from '../src/pdf/citation-passages.js';

test('matches a numeric citation marker after renumbering under explicit source verification', () => {
  const changed = new RegExp(citationPassagePattern('Outcome (p < .05) [1]', { allowRenumbering: true }), 'u');
  assert.ok(changed.test('Outcome (p < .05)\n[ 22 ]'));
  assert.ok(!changed.test('Outcome (p < .50) [22]'));
  assert.ok(!changed.test('Outcome (p < .05) [22, 23]'));
  const marker = new RegExp(citationPassagePattern('[1]', { allowRenumbering: true }), 'u');
  assert.ok(marker.test('[12]'));
  assert.ok(!marker.test('A plain paragraph.'));
  assert.ok(!new RegExp(citationPassagePattern('Outcome [1]'), 'u').test('Outcome [12]'));
});

const files = [{ name: 'Study.pdf' }, { name: 'Prior report.pdf' }];
const quote = 'The original result.';
const match = (page) => ({ status: 'located', matches: [{ quote, bounds: [0, page, 10, page + 3],
  rectangles: [[0, page, 10, page + 3]], context: 'Study · ' + quote }] });

test('resumes a local candidate search at its next physical page and keeps unavailable pages distinct', async () => {
  const first = new AbortController();
  const attempted = [];
  const closed = [];
  const sources = {
    'Study.pdf': [match(1), { status: 'no-text', matches: [] }, match(3)],
    'Prior report.pdf': ['Damaged page data', match(2)],
  };
  let current = citationSearchState(files);
  const open = async (file) => ({ reader: { total: sources[file.name].length, revision: 'revision:' + file.name,
    close: () => closed.push(file.name),
    passages(page) {
      attempted.push([file.name, page]);
      const item = sources[file.name][page - 1];
      if (typeof item === 'string') throw new Error(item);
      return item;
    } } });

  await assert.rejects(searchCitationSources({ files, quote, current, open, signal: first.signal, update(next) {
    current = next;
    if (next.found === 1) first.abort();
  } }), { name: 'AbortError' });
  assert.deepEqual(attempted, [['Study.pdf', 1]]);
  assert.deepEqual(closed, ['Study.pdf']);
  assert.equal(pendingCitationSearch(current), true);

  await searchCitationSources({ files, quote, current, open, signal: new AbortController().signal,
    update(next) { current = next; } });
  assert.deepEqual(attempted, [['Study.pdf', 1], ['Study.pdf', 2], ['Study.pdf', 3], ['Prior report.pdf', 1], ['Prior report.pdf', 2]]);
  assert.deepEqual(current.candidates.map(({ id, name, page }) => [id, name, page]),
    [['0:1:0', 'Study.pdf', 1], ['0:3:0', 'Study.pdf', 3], ['1:2:0', 'Prior report.pdf', 2]]);
  assert.deepEqual(current.sources.map(({ issuePages }) => issuePages), [[{ page: 2, status: 'no-text' }],
    [{ page: 1, status: 'read-failed', error: 'Damaged page data' }]]);
  assert.deepEqual(closed, ['Study.pdf', 'Study.pdf', 'Prior report.pdf']);
  assert.equal(pendingCitationSearch(current), false);
});

test('leaves a resumed source unresolved if its bytes change, and enforces the given physical page', async () => {
  const controller = new AbortController();
  let current = citationSearchState(files);
  const update = (next) => { current = next; };
  const first = async () => ({ reader: { total: 4, revision: 'first', close() {},
    passages(page) { assert.equal(page, 3); controller.abort(); } } });
  await assert.rejects(searchCitationSources({ files, page: 3, quote, current, open: first, update, signal: controller.signal }),
    { name: 'AbortError' });
  const reopened = async ({ name }) => ({ reader: { total: name === 'Study.pdf' ? 4 : 2, revision: 'different', close() {},
    passages() { assert.fail('No pages of either PDF are available at this scope.'); } } });
  await searchCitationSources({ files, page: 3, quote, current, open: reopened, update, signal: new AbortController().signal });
  assert.deepEqual(current.sources.map(({ issue }) => issue), ['changed', 'outside']);
  assert.equal(current.found, 0);
});

test('keeps literal punctuation and matches a space across a PDF text-layer line break', () => {
  const pattern = new RegExp(citationPassagePattern('Effect (p < .05). observed'), 'u');
  assert.equal(pattern.test(citationStreamText([{ str: 'Effect (p < .05).', hasEOL: true }, { str: 'observed' }])), true);
  assert.equal(pattern.test('Effect (p < x05). observed'), false);
  assert.equal(pattern.test('Effect(p < .05). observed'), false);
});
