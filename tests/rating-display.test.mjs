import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudflareWorker } from '../tools/cloudflare-worker.mjs';
import { ratedAsset, ratedHtml } from '../tools/rating-display.mjs';
import { minimumRatings } from '../tools/rating-policy.mjs';
import labels from '../src/app/ratings-copy.json' with { type: 'json' };
import { webLocales, canonicalToolHref } from '../src/app/web-locales.js';

const origin = 'https://fellowera.com';
const rating = { value: 3.8, count: 12 };
const home = ['home', 'en'];
const markup = path => '<html><head><link rel="canonical" href="' + origin + path + '">' +
  '<script type="application/ld+json">{"@type":"WebSite","publisher":{"@type":"Organization"}}</script>' +
  '</head><body><div class="home-hero-copy"><h1>FellowEra</h1></div></body></html>';

test('one coherent, visible app score in every home language, never a publisher rating', () => {
  assert.deepEqual(Object.keys(labels).sort(), webLocales.map(l => l.id).sort());
  for (const { id } of webLocales) {
    const path = new URL(canonicalToolHref(null, id), origin).pathname;
    const html = ratedHtml(markup(path), path, ['home', id], rating, labels);
    const [site, app] = Array.from(html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/gu), m => JSON.parse(m[1]));
    assert.deepEqual(site, { '@type': 'WebSite', publisher: { '@type': 'Organization' } });
    assert.equal(app['@type'], 'WebApplication');
    assert.equal(app['@id'], origin + '/#app');
    assert.deepEqual(app.offers, { '@type': 'Offer', price: 0 });
    assert.deepEqual(app.aggregateRating, { '@type': 'AggregateRating', ratingValue: 3.8, ratingCount: 12,
      worstRating: 1, bestRating: 5 });
    assert.ok(html.includes(labels[id].summary) && html.includes(labels[id].count));
    assert.match(html, /3\.8 \/ 5.*<bdi>12<\/bdi>/u);
    assert.equal(ratedHtml(html, path, ['home', id], rating, labels), html);
  }
});

test('no fabricated fallback, no inherited score on another product or noindex page', () => {
  const html = markup('/');
  for (const data of [null, {}, { value: 5, count: 0 }, { value: 4, count: minimumRatings - 1 },
    { value: 3.8, count: 10.5 }, { value: '4', count: 10 }, { value: 5.1, count: 15 }]) {
    assert.equal(ratedHtml(html, '/', home, data, labels), html);
  }
  for (const page of [['compress-pdf', 'en'], ['latex-editor', 'en'], ['home', 'xx']]) {
    assert.equal(ratedHtml(html, '/', page, rating, labels), html);
  }
  for (const invalid of [markup('/other'), html.replace('<head>', '<head><meta name="robots" content="noindex, follow">'),
    html.replace('home-hero-copy', 'another-page')]) {
    assert.equal(ratedHtml(invalid, '/', home, rating, labels), invalid);
  }
});

function fixture(fail = false) {
  const requests = [];
  let queries = 0;
  const env = {
    FEEDBACK_DB: { prepare(sql) {
      queries++;
      if (fail) throw new Error('No database');
      assert.match(sql, /FROM app_rating_days/u);
      return { bind: () => ({ first: async () => ({ votes: 12, stars: 46 }) }) };
    } },
    ASSETS: { fetch(request) {
      requests.push(request);
      if (request.headers.has('if-none-match')) return new Response(null, { status: 304 });
      return new Response(request.method === 'HEAD' ? null : markup('/'), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"old"', 'Content-Length': '123' },
      });
    } },
  };
  const worker = cloudflareWorker([], {}, [['/', ...home], ['/compress-pdf-en.html', 'compress-pdf', 'en']],
    ratedAsset.bind(null, labels));
  return { requests, queries: () => queries, get: (path, options, ctx) =>
    worker.fetch(new Request(origin + path, options), env, ctx) };
}

test('render before gzip, avoid stale validators, leave normal asset traffic alone', async () => {
  const { get, queries } = fixture();
  await get('/compress-pdf-en.html');
  await get('/app.js');
  await get('/', { headers: { Range: 'bytes=0-100' } });
  assert.equal(queries(), 0);
  const head = await get('/', { method: 'HEAD' });
  assert.match(head.headers.get('ETag'), /^W\/"[a-f0-9]{64}"$/u);
  assert.equal(head.headers.get('Content-Length'), null);
  assert.equal(head.body, null);
  const response = await get('/', { headers: { 'If-None-Match': '"old"', 'Accept-Encoding': 'gzip' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Encoding'), 'gzip');
  const validator = head.headers.get('ETag');
  assert.equal(response.headers.get('ETag'), validator);
  for (const [method, condition] of [['HEAD', validator], ['GET', '"old", ' + validator.slice(2)]]) {
    const cached = await get('/', { method, headers: { 'If-None-Match': condition } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('ETag'), validator);
    assert.equal(cached.body, null);
  }
  const body = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).text();
  assert.equal(body, ratedHtml(markup('/'), '/', home, rating, labels));
  assert.equal(await (await fixture(true).get('/')).text(), markup('/'));
});

test('one public snapshot per UTC day independent of query strings and cookies', async t => {
  const stored = new Map();
  const prior = globalThis.caches;
  t.after(() => { if (!prior) delete globalThis.caches; else globalThis.caches = prior; });
  globalThis.caches = { open: async () => ({
    match: key => stored.get(key)?.clone(),
    put: async (key, value) => { stored.set(key, value); },
  }) };
  const { get, queries } = fixture();
  const writes = [];
  const ctx = { waitUntil(p) { writes.push(p); } };
  await get('/?sensitive=1', { headers: { Cookie: 'secret' } }, ctx);
  await Promise.all(writes);
  const body = await (await get('/?lang=en', {}, ctx)).text();
  assert.match(body, /data-app-rating/u);
  assert.equal(queries(), 1);
  assert.equal(stored.size, 1);
  assert.doesNotMatch([...stored.keys()][0], /sensitive|secret|lang/u);
  assert.deepEqual(await [...stored.values()][0].json(), rating);
});
