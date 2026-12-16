import assert from 'node:assert/strict';
import test from 'node:test';
import { maxMcpReferenceBibtexBytes, normalizeReferenceDoi, resolveMcpReferenceDoi } from '../../scripts/latex-account-mcp-reference-lookup.mjs';
import { bibtexBlocks, bibtexFieldLiteral, validBibtexFieldExpression } from '../../src/latex/bibtexEntries.js';

const doi = '10.1002/example/2026(3)+2';
const metadata = {
  DOI: doi.toUpperCase(), type: 'journal-article', title: ['Évaluer <jats:italic>東京</jats:italic> &amp; la fiabilité'],
  author: [{ family: 'García', given: 'Ana' }, { name: 'Center for Data and Society' }, { family: '林', given: '美葉' }],
  published: { 'date-parts': [[2026, 1]] }, volume: '8', issue: '2', page: '17–24', 'container-title': ['Data & Science'],
};
const fromCrossref = message => Response.json({ status: 'ok', 'message-type': 'work', message });
const error = code => ({ code });

function readEntry(bibtex) {
  const [entry, ...additional] = bibtexBlocks(bibtex);
  assert.ok(entry?.key);
  assert.deepEqual(additional, []);
  assert.equal(entry.from, 0);
  assert.equal(bibtex.slice(entry.to), '\n');
  assert.ok(Buffer.byteLength(bibtex) <= maxMcpReferenceBibtexBytes);
  assert.ok(entry.fields.every(validBibtexFieldExpression));
  const fields = Object.fromEntries(entry.fields.map(field => [field.name, bibtexFieldLiteral(field).contents]));
  assert.equal(fields.doi, doi);
  return { entry, fields };
}

test('normalizes only an unambiguous DOI or official HTTPS resolver link', async () => {
  assert.equal(normalizeReferenceDoi(' ' + doi.toUpperCase() + ' '), doi);
  assert.equal(normalizeReferenceDoi('https://DOI.org/10.1002/EXAMPLE%2F2026%283%29%2b2'), doi);
  assert.equal(normalizeReferenceDoi('10.1207/S1532690XCI0203&4_4'), '10.1207/s1532690xci0203&4_4');
  for (const input of [null, {}, '', 'see ' + doi, 'doi: ' + doi, 'http://doi.org/' + doi,
    'https://doi.org.evil.test/' + doi, 'https://doi.org:443/' + doi, 'https://user@doi.org/' + doi,
    'https://doi.org/' + doi + '?secret=1', 'https://doi.org/' + doi + '#section', 'https://doi.org/' + doi + '%0A',
    'https://doi.org/10.1002/%252F', 'https://doi.org/10.1002/%GG', '10.1002/a/../b',
    '10.1234/a\\b', '10.1234/a b', '10.1002/' + 'a'.repeat(513)]) {
    assert.throws(() => normalizeReferenceDoi(input), error('reference-doi-input'));
  }
  await assert.rejects(resolveMcpReferenceDoi('https://somewhere.test/doc', { fetcher() { assert.fail('Unexpected fetch'); } }),
    error('reference-doi-input'));
});

test('requests only the encoded DOI and emits a stable UTF-8 article', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    const { signal, ...request } = options;
    assert.ok(signal instanceof AbortSignal);
    calls.push({ url, request });
    return fromCrossref(metadata);
  };
  const { bibtex } = await resolveMcpReferenceDoi('https://doi.org/' + doi, { fetcher });
  assert.deepEqual(calls, [{ url: 'https://api.crossref.org/works/10.1002%2Fexample%2F2026%283%29%2B2',
    request: { method: 'GET', redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' } } }]);
  const { entry, fields } = readEntry(bibtex);
  assert.equal(entry.type, 'article');
  assert.match(entry.key, /^Garcia2026-[0-9a-f]{12}$/);
  assert.deepEqual(fields, {
    title: '{Évaluer 東京 \\& la fiabilité}', author: 'García, Ana and {Center for Data and Society} and 林, 美葉',
    year: '2026', journal: 'Data \\& Science', doi, volume: '8', number: '2', pages: '17--24',
  });
  assert.equal((await resolveMcpReferenceDoi(doi, { fetcher })).bibtex, bibtex);
});

test('formats books and conference papers and keeps provider text inert', async () => {
  const title = 'On {data}, 50% of $x #1_ and a \\input{private}; <limits> ~ ^';
  const book = readEntry((await resolveMcpReferenceDoi(doi, { fetcher: async () => fromCrossref({ DOI: doi,
    type: 'book', title: [title], editor: [{ family: 'Ng', given: 'Mai' }], publisher: 'Press & Co.', ISBN: ['978-0-000-00000-0'],
    issued: { 'date-parts': [[2025]] }, URL: 'https://different.test/location', abstract: '@preamble{not included}',
  }) })).bibtex);
  assert.equal(book.entry.type, 'book');
  assert.equal(book.fields.editor, 'Ng, Mai');
  assert.equal(book.fields.publisher, 'Press \\& Co.');
  assert.equal(book.fields.isbn, '978-0-000-00000-0');
  assert.equal(book.fields.year, '2025');
  assert.equal(book.fields.url, undefined);
  assert.equal(book.fields.abstract, undefined);
  assert.match(book.fields.title, /\\textbraceleft\{\}data\\textbraceright\{\}/);
  assert.match(book.fields.title, /50\\% of \\\$x \\#1\\_/);
  assert.match(book.fields.title, /\\textbackslash\{\}input/);
  assert.match(book.fields.title, /\\textless\{\}limits\\textgreater\{\}/);

  const conference = readEntry((await resolveMcpReferenceDoi(doi, { fetcher: async () => fromCrossref({ DOI: doi,
    type: 'proceedings-article', title: ['Transfer'], 'container-title': ['Proceedings of the Conference'],
    'article-number': 'A5', author: [{ given: 'Juan', family: 'First, Second' }],
  }) })).bibtex);
  assert.equal(conference.entry.type, 'inproceedings');
  assert.equal(conference.fields.booktitle, 'Proceedings of the Conference');
  assert.equal(conference.fields.author, '{First, Second}, Juan');
  assert.equal(conference.fields.eid, 'A5');
});

test('requires exact returned DOI and bounds the entry in UTF-8 bytes', async () => {
  for (const message of [{ ...metadata, DOI: '10.5555/another-record' }, { ...metadata, DOI: null },
    { ...metadata, title: [''] }, { ...metadata, title: ['界'.repeat(530)] }]) {
    await assert.rejects(resolveMcpReferenceDoi(doi, { fetcher: async () => fromCrossref(message) }),
      error('reference-doi-unavailable'));
  }
  const { bibtex } = await resolveMcpReferenceDoi(doi, { fetcher: async () => fromCrossref({ ...metadata, volume: '界'.repeat(520) }) });
  const { fields } = readEntry(bibtex);
  assert.equal(fields.volume, undefined);
  assert.equal(fields.number, '2');
  assert.equal(fields.year, '2026');
});

test('distinguishes absent DOI from redirects, service faults and malformed bodies', async () => {
  await assert.rejects(resolveMcpReferenceDoi(doi, { fetcher: async () => new Response(null, { status: 404 }) }),
    error('reference-doi-not-found'));
  for (const fetcher of [async () => new Response(null, { status: 302, headers: { Location: 'https://somewhere.test' } }),
    async () => new Response(null, { status: 429 }), async () => { throw new TypeError('transport detail'); },
    async () => Response.json(null), async () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    async () => new Response(new Uint8Array([0xff]), { headers: { 'Content-Type': 'application/json' } }),
    async () => new Response(JSON.stringify({ status: 'ok', message: metadata }))]) {
    await assert.rejects(resolveMcpReferenceDoi(doi, { fetcher }), error('reference-doi-unavailable'));
  }
});

test('bounds announced and decoded body sizes and closes rejected streams', async () => {
  for (const announced of [String(300_000), null, '20']) {
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream({
      pull(controller) { pulls++; controller.enqueue(new Uint8Array(140_000)); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (announced !== null) headers.set('Content-Length', announced);
    await assert.rejects(resolveMcpReferenceDoi(doi, { fetcher: async () => new Response(body, { headers }) }),
      error('reference-doi-unavailable'));
    assert.equal(cancelled, true);
    assert.equal(pulls, announced === '300000' ? 0 : 2);
  }
});

test('honors abort before fetch, during I/O and during a body that does not end', async () => {
  await assert.rejects(resolveMcpReferenceDoi(doi, { signal: AbortSignal.abort(), fetcher() { assert.fail('Unexpected fetch'); } }),
    error('reference-doi-unavailable'));
  const fetchAbort = new AbortController();
  const stalledFetch = resolveMcpReferenceDoi(doi, { signal: fetchAbort.signal, fetcher: async () => new Promise(() => {}) });
  fetchAbort.abort();
  await assert.rejects(stalledFetch, error('reference-doi-unavailable'));

  const bodyAbort = new AbortController();
  const pulled = Promise.withResolvers();
  let cancelled = false;
  const body = new ReadableStream({ pull() { pulled.resolve(); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const stalledBody = resolveMcpReferenceDoi(doi, { signal: bodyAbort.signal,
    fetcher: async () => new Response(body, { headers: { 'Content-Type': 'application/json' } }) });
  await pulled.promise;
  bodyAbort.abort();
  await assert.rejects(stalledBody, error('reference-doi-unavailable'));
  assert.equal(cancelled, true);
});

test('applies the internal deadline even if a transport never settles', async t => {
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 5_000);
    return deadline.signal;
  });
  const stalled = resolveMcpReferenceDoi(doi, { fetcher: async (_, { signal }) => {
    assert.equal(signal, deadline.signal);
    await new Promise(() => {});
  } });
  deadline.abort(new DOMException('Deadline expired', 'TimeoutError'));
  await assert.rejects(stalled, error('reference-doi-unavailable'));
  assert.equal(timeout.mock.callCount(), 1);
});
