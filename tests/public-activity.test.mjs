import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { watchPublicStarts } from '../src/app/public-activity.js';
import { cloudflareWorker, publicReferral } from '../tools/cloudflare-worker.mjs';

const origin = 'https://fellowera.com';
const pages = [['/', 'home', 'en'], ['/json-viewer-fr.html', 'json-viewer', 'fr'], ['/latex/', 'latex', 'en']];
const agent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36';
const navigation = { 'User-Agent': agent, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const start = {
  'CF-Connecting-IP': '192.0.2.5',
  'User-Agent': agent, Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'same-origin',
  'Sec-Fetch-Dest': 'empty', 'X-FellowEra-Page': 'json-viewer:fr', 'X-FellowEra-Start': 'file_select',
};
const endpoint = '/_activity/start';

function fixture() {
  const worker = cloudflareWorker([], {}, pages);
  const events = [];
  const env = {
    FEEDBACK_RATE_LIMIT: { limit: () => ({ success: true }) },
    SITE_EVENTS: { writeDataPoint: event => events.push(event) },
    ASSETS: { fetch: () => new Response('static content', { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Server-Timing': 'asset', 'Cache-Control': 'must-revalidate',
    } }) },
  };
  const get = (path = '/', headers = {}, method = 'GET') =>
    worker.fetch(new Request(new URL(path, origin), { method, headers: { ...navigation, ...headers } }), env);
  const post = (headers = {}, path = endpoint, body) =>
    worker.fetch(new Request(origin + path, { method: 'POST', headers: { ...start, ...headers }, body }), env);
  return { worker, env, get, post, events };
}

test('public page data contains only a catalog entry, event, language, source category and count', async () => {
  const { events, get } = fixture();
  const response = await get('/json-viewer-fr.html', {
    Referer: 'https://www.google.co.uk/search?q=private', 'CF-Connecting-IP': '192.0.2.4',
  });
  assert.equal(await response.text(), 'static content');
  assert.equal(response.headers.get('Cache-Control'), 'must-revalidate, no-transform');
  assert.equal(response.headers.get('Server-Timing'), 'asset, fellowera-public;desc="json-viewer:fr"');
  assert.deepEqual(events, [{ indexes: ['json-viewer'], blobs: ['view', 'fr', 'google'], doubles: [1] }]);
  assert.equal(publicReferral('https://www.bing.com/search'), 'bing');
  assert.equal(publicReferral(origin + '/tools?private=1'), 'internal');
  assert.equal(publicReferral('https://google.com.example.org/'), 'other');
  assert.equal(publicReferral('invalid'), 'other');
  assert.equal(publicReferral(null), 'direct');
});

test('filters private requests, automation and opt-outs from both views and starts', async () => {
  const { events, get, post, worker, env } = fixture();
  for (const headers of [
    { Cookie: 'present' }, { Authorization: 'present' }, { DNT: '1' }, { 'Sec-GPC': '1' },
    { Purpose: 'prefetch' }, { 'Sec-Purpose': 'prefetch;prerender' }, { 'X-Moz': 'prefetch' },
    ...['curl/8.0', 'Googlebot/2.1', 'HeadlessChrome/133', 'ChromeHeadless/1', 'FellowEra release verification',
      agent + ' (compatible; Googlebot/2.1)', agent + ' Playwright', agent + ' HeadlessChrome/1'].map(ua => ({ 'User-Agent': ua })),
  ]) {
    assert.equal((await get('/', headers)).headers.get('Server-Timing'), 'asset');
    await post(headers);
  }
  const verified = new Request(origin, { headers: navigation });
  verified.cf = { botManagement: { verifiedBot: true } };
  await worker.fetch(verified, env);
  for (const path of ['/api/latex/projects', '/latex-pilot/', '/latex/?project=private', '/?account-status=ready',
    '/private.html', '/json-viewer-fr.html?document=1', 'https://preview.example.org/']) await get(path);
  await post({}, endpoint + '?value=secret');
  assert.deepEqual(events, []);
});

test('excludes only the configured release network from both views and starts', async () => {
  const { events, get, post, env } = fixture();
  env.RELEASE_TEST_IPV4_PREFIX = '198.51.100.';
  for (const address of ['198.51.100.152', '::ffff:198.51.100.151', '::FFFF:198.51.100.42']) {
    const headers = { 'CF-Connecting-IP': address };
    assert.equal((await get('/', headers)).headers.get('Server-Timing'), 'asset');
    assert.equal((await post(headers)).status, 204);
  }
  assert.deepEqual(events, []);
  const neighbor = { 'CF-Connecting-IP': '198.51.101.152' };
  await get('/', neighbor);
  await post(neighbor);
  assert.deepEqual(events, [
    { indexes: ['home'], blobs: ['view', 'en', 'direct'], doubles: [1] },
    { indexes: ['json-viewer'], blobs: ['file_select', 'fr', 'none'], doubles: [1] },
  ]);
});

test('missing or invalid release network settings leave views and starts enabled', async () => {
  for (const prefix of [undefined, '', '198.', '198.51.', '198.51.100', '198.51.100.1', '198.51.100.*',
    '198.51.256.', '198.051.100.', '.*', 198]) {
    const { events, get, post, env } = fixture();
    if (prefix !== undefined) env.RELEASE_TEST_IPV4_PREFIX = prefix;
    const headers = { 'CF-Connecting-IP': '198.51.100.152' };
    await get('/', headers);
    await post(headers);
    assert.deepEqual(events.map(event => event.blobs[0]), ['view', 'file_select']);
  }
});

test('only successful top-level HTML navigations count', async () => {
  const { get, events, env } = fixture();
  await get('/', {}, 'HEAD');
  await get('/', {}, 'POST');
  await get('/', { Range: 'bytes=0-10' });
  await get('/', { 'Sec-Fetch-Mode': 'cors' });
  await get('/', { 'Sec-Fetch-Dest': 'iframe' });
  for (const status of [204, 206, 301, 304, 404, 503]) {
    env.ASSETS.fetch = () => new Response(null, { status, headers: { 'Content-Type': 'text/html' } });
    assert.equal((await get()).status, status);
  }
  for (const headers of [{ 'Content-Type': 'text/plain' }, { 'Set-Cookie': 'present' }, { 'Content-Disposition': 'attachment' }]) {
    env.ASSETS.fetch = () => new Response('asset', { headers: { 'Content-Type': 'text/html', ...headers } });
    await get();
  }
  assert.deepEqual(events, []);
});

test('accepts only empty same-origin requests for cataloged starts, with no referrer or credentials', async () => {
  const { post, events } = fixture();
  for (const headers of [{ Origin: 'https://elsewhere.example' }, { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Mode': 'cors' }, { 'Sec-Fetch-Dest': 'document' }, { 'X-FellowEra-Page': 'private:en' },
    { 'X-FellowEra-Start': 'secret.pdf' }, { Referer: origin }, { 'Content-Length': '10' }]) {
    assert.equal((await post(headers)).status, 204);
  }
  await post({}, endpoint, 'filename');
  assert.deepEqual(events, []);
  const response = await post({ 'Content-Length': '0' });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
  await post({ 'X-FellowEra-Page': 'home:en', 'X-FellowEra-Start': 'workbench_open' });
  assert.deepEqual(events, [
    { indexes: ['json-viewer'], blobs: ['file_select', 'fr', 'none'], doubles: [1] },
    { indexes: ['home'], blobs: ['workbench_open', 'en', 'none'], doubles: [1] },
  ]);
});

test('missing or failing analytics never interrupt asset delivery or enable client requests', async () => {
  const { env, get, post } = fixture();
  for (const binding of [undefined, { writeDataPoint() { throw new Error('unavailable'); } }]) {
    env.SITE_EVENTS = binding;
    const response = await get();
    assert.equal(response.headers.get('Server-Timing'), 'asset');
    assert.equal(await response.text(), 'static content');
    assert.equal((await post()).status, 204);
  }
});

function discovery({ dataset, guest = true, offline = false, marker = true, navigator = {}, path = '/', responseStatus = 200 } = {}) {
  const listeners = new Map();
  const calls = [];
  const serverTiming = [];
  if (marker) serverTiming.push({ name: 'fellowera-public', description: 'home:en' });
  if (offline) serverTiming.push({ name: 'fellowera-offline-document' });
  const win = {
    navigator: { onLine: true, ...navigator }, location: new URL(path, origin),
    performance: { getEntriesByType: () => [{ serverTiming, responseStatus }] },
    fetch: async (...args) => { calls.push(args); throw new Error('network unavailable'); },
  };
  watchPublicStarts({
    dataset, ownerDocument: { referrer: 'https://www.google.com/search?q=private', defaultView: win, visibilityState: 'visible', querySelector: () => null },
    querySelector: selector => selector.includes('[data-guest="true"]') && guest,
    addEventListener: (name, listener) => listeners.set(name, listener), removeEventListener: name => listeners.delete(name),
  });
  const select = (length = 1, isTrusted = true) => listeners.get('change')?.({ type: 'change', isTrusted,
    target: { matches: () => true, files: { length, get 0() { throw new Error('file access'); } } } });
  const open = (path = '/latex/') => listeners.get('click')?.({ type: 'click', isTrusted: true,
    target: { closest: () => ({ href: origin + path, hasAttribute: () => false }) } });
  return { win, calls, select, open };
}

test('only a trusted guest action on a measured online discovery page can signal once', () => {
  for (const options of [{ guest: false }, { marker: false }, { responseStatus: 304 }, { offline: true }, { path: '/?project=1' },
    { path: '/#private' }, { path: 'https://preview.example.org/' }, { navigator: { onLine: false } },
    { navigator: { webdriver: true } }, { navigator: { doNotTrack: '1' } }, { navigator: { globalPrivacyControl: true } }]) {
    const { select, open, calls } = discovery(options);
    select();
    open();
    assert.deepEqual(calls, []);
  }
  const { select, open, calls } = discovery();
  select(0);
  select(1, false);
  open('/latex/?view=account');
  assert.deepEqual(calls, []);
  select();
  select();
  open();
  assert.deepEqual(calls, [[endpoint, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', mode: 'same-origin',
    redirect: 'error', keepalive: true, headers: { 'X-FellowEra-Page': 'home:en', 'X-FellowEra-Start': 'file_select' },
  }]]);
  const link = discovery();
  link.open();
  assert.equal(link.calls[0][1].headers['X-FellowEra-Start'], 'workbench_open');
});

test('public HTML negotiates streaming gzip without edge transformations, including HEAD and validators', async () => {
  const { env, events, get, worker } = fixture();
  const source = new TextEncoder().encode('<article>地球 🌍</article>'.repeat(2_000));
  const headers = {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'must-revalidate, no-transform',
    'Content-Length': String(source.byteLength), ETag: '"source"', Vary: 'Origin',
  };
  env.ASSETS.fetch = ({ method }) => new Response(method === 'GET' ? source : null, { headers });
  const offer = { 'Accept-Encoding': 'br, gzip' };
  const response = await get('/', offer);
  assert.equal(response.headers.get('Content-Encoding'), 'gzip');
  assert.equal(response.headers.get('Vary'), 'Origin, Accept-Encoding, Range');
  assert.equal(response.headers.get('Cache-Control'), headers['Cache-Control']);
  assert.equal(response.headers.get('Content-Length'), null);
  assert.equal(response.headers.get('ETag'), 'W/"source"');
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length < source.length);
  assert.deepEqual(new Uint8Array(gunzipSync(bytes)), source);
  const head = await get('/', offer, 'HEAD');
  assert.equal(head.headers.get('Content-Encoding'), 'gzip');
  assert.equal(head.headers.get('Content-Length'), null);
  assert.equal(head.body, null);
  const request = new Request(origin, { headers: offer });
  request.cf = { clientAcceptEncoding: 'identity' };
  assert.equal((await worker.fetch(request, env)).headers.get('Content-Encoding'), null);
  env.ASSETS.fetch = () => new Response(null, { status: 304, headers: { ETag: '"source"' } });
  const cached = await get('/', offer);
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('ETag'), 'W/"source"');
  assert.match(cached.headers.get('Vary'), /Accept-Encoding/);
  assert.equal(cached.body, null);
  assert.equal(events.length, 1);
});

test('range, identity, gzip refusal, bodyless and non-catalog responses stay intact', async () => {
  const { get, env } = fixture();
  delete env.SITE_EVENTS;
  const offer = { 'Accept-Encoding': 'gzip' };
  for (const headers of [{ ...offer, Range: 'bytes=0-8' }, { 'Accept-Encoding': 'identity' },
    { 'Accept-Encoding': 'gzip;q=0, *;q=1' }, { 'Accept-Encoding': 'gzip;q=0.3, identity;q=0.9' }]) {
    const response = await get('/', headers);
    assert.equal(response.headers.get('Content-Encoding'), null);
    assert.match(response.headers.get('Vary'), /Accept-Encoding/);
    assert.equal(await response.text(), 'static content');
  }
  assert.equal((await get('/latex-pilot/', offer)).headers.get('Content-Encoding'), null);
  const gzip = await get('/', offer);
  assert.equal(gunzipSync(await gzip.arrayBuffer()).toString(), 'static content');
  const headers = { 'Content-Type': 'text/html' };
  env.ASSETS.fetch = () => new Response(null, { headers });
  assert.equal((await get('/', offer)).headers.get('Content-Encoding'), null);
  env.ASSETS.fetch = () => new Response('br bytes', { headers: { ...headers, 'Content-Encoding': 'br' } });
  const encoded = await get('/', offer);
  assert.equal(encoded.headers.get('Content-Encoding'), 'br');
  assert.equal(await encoded.text(), 'br bytes');
});

test('activity uses one bounded anonymous allowance per network independently of votes', async () => {
  const { post, env, events } = fixture();
  const keys = new Map();
  env.FEEDBACK_RATE_LIMIT.limit = ({ key }) => {
    assert.match(key, /^activity:[0-9a-f]{64}$/u);
    keys.set(key, (keys.get(key) ?? 0) + 1);
    return { success: keys.get(key) <= 5 };
  };
  for (let i = 1; i <= 7; i++) await post({ 'CF-Connecting-IP': '2001:db8::' + i });
  assert.equal(events.length, 5);
  await post({ 'CF-Connecting-IP': '2001:db8:1::2' });
  assert.equal(events.length, 6);
  assert.equal(keys.size, 2);
});

test('static tools send only a canonical label and a referral category, never a URL', async () => {
  const dataset = { tool: 'json-viewer', language: 'fr' };
  const { calls } = discovery({ dataset, marker: false, path: '/json-viewer-fr.html' });
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, endpoint);
  assert.deepEqual(init.headers, {
    'X-FellowEra-Page': 'json-viewer:fr', 'X-FellowEra-Start': 'view', 'X-FellowEra-Source': 'google',
  });
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'no-referrer');
  for (const path of ['/json-viewer-fr.html?private=1', '/json-viewer-fr.html#note', '/different.html']) {
    assert.equal(discovery({ dataset, marker: false, path }).calls.length, 0);
  }
  const { events, post } = fixture();
  await post({ ...init.headers, 'X-FellowEra-Source': 'private' });
  await post({ ...init.headers, 'X-FellowEra-Page': 'home:en' });
  assert.equal(events.length, 0);
  await post(init.headers);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].blobs, ['view', 'fr', 'google']);
});

test('Office editions send one converter category and blocked cookies do not block startup', () => {
  for (const officeEdition of ['word-to-pdf', 'excel-to-pdf', 'powerpoint-to-pdf']) {
    const dataset = { tool: 'office-to-pdf', officeEdition, language: 'en' };
    const { calls } = discovery({ dataset, marker: false, path: '/' + officeEdition + '-en.html' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].headers['X-FellowEra-Page'], 'office-to-pdf:en');
  }
  assert.doesNotThrow(() => watchPublicStarts({ get ownerDocument() { throw new Error('Blocked'); } }));
});
