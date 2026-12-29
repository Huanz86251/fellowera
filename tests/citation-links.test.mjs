import assert from 'node:assert/strict';
import test from 'node:test';
import { readCitationLinks } from '../src/pdf/citation-links.js';
import { numberedCitationParts } from '../src/pdf/citation-marker.js';
import { citationPassagePattern, withoutNumericCitation } from '../src/pdf/citation-passages.js';

const reference = (key, x, y) => ({ dest: key, areas: [[x, y, x + 6, y + 9]] });
const signal = new AbortController().signal;

test('parses printed citation lists and ranges without treating unprinted members as links', () => {
  const quote = '[2; 007–009, 12]';
  const { tokens, implied, incomplete } = numberedCitationParts(quote);
  assert.deepEqual(tokens.map(({ from, to }) => quote.slice(from, to)), ['2', '007', '009', '12']);
  assert.deepEqual(implied, ['008']);
  assert.equal(incomplete, false);
  assert.deepEqual(numberedCitationParts('[1–3, 2]').implied, []);
  assert.equal(numberedCitationParts('[9–1]').incomplete, true);
  assert.equal(numberedCitationParts('[2–5000]').incomplete, true);
  assert.equal(numberedCitationParts('[2, text]'), null);
  assert.equal(withoutNumericCitation('Observed result ' + quote), 'Observed result');
  const relocated = new RegExp('^' + citationPassagePattern('Observed result [2, 7–9]', { allowRenumbering: true }) + '$', 'u');
  assert.equal(relocated.test('Observed result [3, 8–10]'), true);
  assert.equal(relocated.test('Observed result [10]'), false);
  assert.equal(relocated.test('Observed result with new meaning [3, 8–10]'), false);
});

test('binds citations by the link area inside each selected line, not by repeated printed numbers', async () => {
  const links = [reference('cite.0@primary', 32, 55), reference('cite.0@primary', 54, 45),
    reference('cite.secondary', 42, 50), reference('section.1', 32, 55)];
  const reader = { links: async () => links, destination: async (name) => {
    assert.equal(name, 'cite.0@primary');
    return { page: 4, destination: [3, { name: 'XYZ' }, 0, 80, null] };
  } };
  const known = await readCitationLinks(reader, { page: 2, quote: 'Claim [1] and [1]',
    rectangles: [[24, 54, 39, 65], [51, 44, 61, 55]] }, signal);
  assert.equal(known.entries[0].destination[3], 80);
  assert.equal(known.status, 'linked');
  assert.deepEqual(known.entries.map(({ key, page }) => ({ key, page })), [{ key: '0@primary', page: 4 }]);
  assert.deepEqual(await readCitationLinks(reader, { page: 2, quote: 'Literal [1]',
    rectangles: [[12, 30, 28, 42]] }, signal), { status: 'unresolved', entries: [] });
});

test('keeps unresolved links, read failures and cancellation distinct', async () => {
  const target = { page: 1, quote: 'Claim [1, 2]', rectangles: [[0, 0, 40, 20]] };
  const links = [reference('cite.moved', 5, 5), reference('cite.ok', 15, 5)];
  const reader = { links: async () => links, destination: async (name) => {
    if (name === 'cite.moved') throw new Error('Missing target');
    return { page: 3, destination: [2] };
  } };
  assert.deepEqual(await readCitationLinks(reader, target, signal), { status: 'partial',
    entries: [{ name: 'cite.ok', key: 'ok', page: 3, destination: [2] }] });
  assert.deepEqual(await readCitationLinks({ links: async () => { throw new Error('Read failed'); } }, target, signal),
    { status: 'read-failed', entries: [] });
  await assert.rejects(readCitationLinks(reader, target, AbortSignal.abort()), { name: 'AbortError' });
});

test('reports a numbered link and an unlinked marker separately in one selection', async () => {
  const direct = [1, { name: 'XYZ' }, 30, 140, null];
  const target = { page: 1, quote: 'Two sources [7] and [8]', rectangles: [[0, 0, 60, 20]] };
  const markers = [{ quote: '[7]', bounds: [10, 5, 18, 15] }, { quote: '[8]', bounds: [42, 5, 50, 15] }];
  const item = (str, y, size, width) => ({ str, dir: 'ltr', width, transform: [size, 0, 0, size, 30, y] });
  const items = [item('References', 176, 18, 92), item('[7] The source entry.', 132, 12, 122)];
  const reader = {
    links: async () => [{ dest: direct, areas: [[10, 5, 18, 15]] }],
    destination: async () => ({ page: 2, destination: direct }),
    optionalContent: async () => null,
    page: async () => ({
      streamTextContent: () => new ReadableStream({ start(controller) { controller.enqueue({ items }); controller.close(); } }),
      getViewport: () => ({ width: 300, height: 200, userUnit: 1, transform: [1, 0, 0, -1, 0, 200],
        convertToViewportPoint: (x, y) => [x, 200 - y] }),
    }),
  };
  const result = await readCitationLinks(reader, target, signal, async () => markers);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.entries.map(({ key, page, basis, reference }) => ({ key, page, basis, reference })),
    [{ key: '[7]', page: 2, basis: 'printed-number', reference: '[7] The source entry.' }]);

  const prefix = '[7] ' + 'a'.repeat(314);
  for (const [text, preview] of [['e\u0301.', '…'], ['👩🏽‍🔬.', '…'], ['é.1', 'é…'], ['📎', '📎']]) {
    items[1] = item(prefix + text, 132, 12, 220);
    const [linked] = (await readCitationLinks(reader, target, signal, async () => markers)).entries;
    assert.equal(linked.reference, prefix + preview);
  }
  items[1] = item('[7] The source entry.', 132, 12, 122);

  reader.links = async () => [{ dest: direct, areas: [[9, 4, 53, 16]] }];
  const ambiguous = await readCitationLinks(reader, target, signal, async () => markers);
  assert.equal(ambiguous.status, 'unresolved');
  assert.deepEqual(ambiguous.entries, []);
  assert.deepEqual(ambiguous.candidates.map(({ key, page }) => ({ key, page })),
    [{ key: '[7]', page: 2 }, { key: '[8]', page: 2 }]);
});
