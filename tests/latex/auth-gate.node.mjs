import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLatexAuthGate } from '../../scripts/latex-auth-gate.mjs';
import { webLocales } from '../../src/app/web-locales.js';
import { accountRetryAt, accountRetryCopy } from '../../src/shared/account-retry.js';
import accountRetryMessages from '../../src/shared/account-retry-copy.json' with { type: 'json' };

const host = 'api.fellowera.com';
const login = '/api/latex/auth/login';
const callback = '/api/latex/auth/callback';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return server.address().port;
}

function send(port, path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function assertPrivate(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'private, no-store');
}

test('keeps the default gate closed for its two routes and refuses other hosts and paths', async (t) => {
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer((_request, response) => {
    forwarded++;
    response.end();
  }));
  const gate = await listen(t, createLatexAuthGate({ upstreamPort }));
  for (const path of [login + '?lang=zh', callback + '?state=synthetic']) {
    const response = await send(gate, path);
    assertPrivate(response, 503);
    assert.equal(response.body, '');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers.location, undefined);
  }
  assertPrivate(await send(gate, callback, { method: 'HEAD' }), 503);
  assertPrivate(await send(gate, login, { method: 'POST' }), 503);
  assertPrivate(await send(gate, callback, { headers: { Cookie: '__Host-strata-latex-login=invite.' + 'A'.repeat(43) } }), 503);
  assertPrivate(await send(gate, login, { headers: { Host: 'api.fellowera.com.example' } }), 404);
  assertPrivate(await send(gate, login + '/extra'), 404);
  assert.equal(forwarded, 0);
});

test('forwards scoped Google account linking only when ordinary admission is open', async (t) => {
  const workbench = 'https://fellowera.com';
  const path = '/api/latex/auth/google/link';
  const captured = [];
  const upstreamPort = await listen(t, createServer(async (incoming, response) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    captured.push({ method: incoming.method, path: incoming.url, origin: incoming.headers.origin, body: Buffer.concat(chunks).toString() });
    response.writeHead(incoming.method === 'OPTIONS' ? 204 : 200, {
      'Access-Control-Allow-Origin': workbench, 'Access-Control-Allow-Credentials': 'true',
    }).end();
  }));
  const closed = await listen(t, createLatexAuthGate({ upstreamPort }));
  const open = await listen(t, createLatexAuthGate({ upstreamPort, loginEnabled: true }));
  const body = JSON.stringify({ locale: 'fr', returnPath: '/pdf-editor-fr.html?from=guide' });
  const headers = { Origin: workbench, 'Content-Type': 'application/json' };
  const post = { method: 'POST', headers, body };

  const blocked = await send(closed, path, post);
  assertPrivate(blocked, 503);
  assert.equal(blocked.headers['access-control-allow-origin'], workbench);
  assert.equal(blocked.headers['set-cookie'], undefined);
  assertPrivate(await send(open, path, { ...post, headers: { ...headers, Origin: 'https://other.example.test' } }), 403);
  assertPrivate(await send(open, path + '?extra=1', post), 404);
  assertPrivate(await send(open, path), 405);
  assert.equal(captured.length, 0);

  assertPrivate(await send(open, path, {
    method: 'OPTIONS', headers: { Origin: workbench, 'Access-Control-Request-Method': 'POST' },
  }), 204);
  assertPrivate(await send(open, path, post), 200);
  assert.deepEqual(captured, [
    { method: 'OPTIONS', path, origin: workbench, body: '' },
    { method: 'POST', path, origin: workbench, body },
  ]);
  const query = new URLSearchParams({ lang: 'en', locale: 'fr', return: '/pdf-editor-fr.html?foo=1&bar=2' });
  const recovery = await send(closed, login + '?' + query, { headers: { Accept: 'text/html' } });
  assert.match(recovery.body, /href="https:\/\/fellowera\.com\/pdf-editor-fr\.html\?foo=1&amp;bar=2"/u);
  query.set('return', '//untrusted.test/sample');
  const rejected = await send(closed, login + '?' + query, { headers: { Accept: 'text/html' } });
  assert.doesNotMatch(rejected.body, /untrusted\.test/u);
});

test('returns a closed sign-in navigation to the private workbench without forwarding or changing cookies', async (t) => {
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer((_request, response) => { forwarded++; response.end(); }));
  const gate = await listen(t, createLatexAuthGate({ upstreamPort }));
  const navigation = { Accept: 'text/html,application/xhtml+xml;q=0.9' };
  const check = (response, locale) => {
    assertPrivate(response, 503);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['x-robots-tag'], 'noindex');
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers.location, undefined);
    assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/u);
    assert.ok(response.body.includes('href="https://fellowera.com/latex-pilot/?lang=' + locale + '"'));
  };
  const french = await send(gate, login + '?lang=en&locale=fr&returnTo=https%3A%2F%2Fforeign.test', { headers: navigation });
  check(french, 'fr');
  const returnPath = '/pdf-editor-fr.html?from=guide&lang=fr';
  const returnNavigation = await send(gate, login + '?lang=en&return=' + encodeURIComponent(returnPath), { headers: navigation });
  assertPrivate(returnNavigation, 503);
  assert.match(returnNavigation.body, /href="https:\/\/fellowera\.com\/pdf-editor-fr\.html\?from=guide&amp;lang=fr"/u);

  assert.match(french.body, /<html lang="fr" dir="ltr">/u);
  assert.match(french.body, /<h1>La connexion directe avec Google n’est pas ouverte<\/h1>/u);
  assert.doesNotMatch(french.body, /foreign\.test/u);
  const traditional = await send(gate, login + '?lang=zh&locale=zh-hant', { headers: { 'Sec-Fetch-Dest': 'document' } });
  check(traditional, 'zh-hant');
  assert.match(traditional.body, /<html lang="zh-Hant" dir="ltr">/u);
  const expired = await send(gate, callback + '?lang=zh&locale=ar&state=hidden-state&code=hidden-code', { headers: navigation });
  check(expired, 'en');
  assert.doesNotMatch(expired.body, /hidden-state|hidden-code/u);
  check(await send(gate, login + '?lang=en&locale=fr&locale=ar', { headers: navigation }), 'en');
  check(await send(gate, login + '?lang=en&locale=zz-zz', { headers: navigation }), 'en');
  check(await send(gate, login + '?lang=zz&locale=ar', { headers: navigation }), 'en');
  check(await send(gate, login + '?lang=zh&locale=ar', { headers: navigation }), 'zh');
  const api = await send(gate, login, { headers: { Accept: 'application/json, text/html;q=0', 'Sec-Fetch-Dest': 'document' } });
  assertPrivate(api, 503);
  assert.equal(api.body, '');
  assert.equal(forwarded, 0);
});

test('localizes the browser retry deadline for every supported locale and accepts only finite seconds', () => {
  const at = Date.UTC(2026, 11, 10, 23, 58);
  assert.equal(accountRetryAt(' 120 ', at), Date.UTC(2026, 11, 11));
  for (const invalid of [0, -1, 1.5, Infinity, '', '12.5', 'Infinity', '1e3', '9007199254740991', null]) {
    assert.equal(accountRetryAt(invalid, at), undefined);
  }
  assert.deepEqual(Object.keys(accountRetryMessages).sort(), webLocales.map(locale => locale.id).sort());
  for (const { id } of webLocales) {
    const parts = accountRetryCopy(id);
    assert.equal(parts.length, 2, id);
    assert.ok(parts.join('').trim(), id);
    if (id !== 'en') assert.notEqual(parts.join(''), accountRetryCopy('en').join(''), id);
  }
});

test('the busy Google document adds only a pinned script and retains a localized script-free return', async t => {
  const upstreamPort = await listen(t, createServer((_incoming, response) => {
    response.writeHead(303, { Location: 'https://identity.test/authorize' }).end();
  }));
  const gate = await listen(t, createLatexAuthGate({ loginEnabled: true, maxLoginStartsPerMinute: 1,
    upstreamPort, now: () => Date.UTC(2026, 11, 10, 12) }));
  const navigation = { headers: { Accept: 'text/html' } };
  const path = login + '?lang=en&locale=ar';
  assertPrivate(await send(gate, path, navigation), 303);
  const before = Date.now();
  const denied = await send(gate, path, navigation);
  assertPrivate(denied, 429);
  assert.equal(denied.headers['retry-after'], '60');
  assert.deepEqual(denied.body.match(/<html lang="ar" dir="rtl">/gu), ['<html lang="ar" dir="rtl">']);
  const localTime = /<p id="login-retry-at" hidden>(.*?)<bdi><time datetime="([^"]+)"><\/time><\/bdi>(.*?)<\/p>/u.exec(denied.body);
  assert.deepEqual([localTime?.[1], localTime?.[3]], accountRetryCopy('ar'));
  assert.ok(Date.parse(localTime[2]) >= before + 60_000 && Date.parse(localTime[2]) <= Date.now() + 60_000);
  const scripts = [...denied.body.matchAll(/<script>(.*?)<\/script>/gsu)];
  assert.equal(scripts.length, 1);
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  assert.equal(denied.headers['content-security-policy'],
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'sha256-" + hash + "'");
  assert.match(denied.body, /60/u);
  assert.match(denied.body, /href="https:\/\/fellowera\.com\/latex-pilot\/\?lang=ar&amp;view=account"/u);

  const api = await send(gate, path);
  assertPrivate(api, 429);
  assert.equal(api.headers['content-type'], 'text/plain; charset=utf-8');
  assert.doesNotMatch(api.body, /<script|<time/u);
});

test('counts all login starts before forwarding and preserves an OAuth callback after exhaustion', async (t) => {
  const forwarded = [];
  const cookies = [
    '__Host-strata-latex-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
    '__Host-strata-latex-session=synthetic; Path=/; Secure; HttpOnly; SameSite=Lax',
  ];
  const upstreamPort = await listen(t, createServer((incoming, response) => {
    forwarded.push({ path: incoming.url, headers: incoming.headers });
    const isCallback = incoming.url.startsWith(callback);
    response.writeHead(303, {
      Location: isCallback ? 'https://fellowera.com/latex/?lang=zh' : 'https://example.test/authorize',
      'Set-Cookie': isCallback ? cookies : '__Host-strata-latex-login=synthetic; Path=/; Secure; HttpOnly',
      'Cache-Control': 'public, max-age=600',
    });
    response.end();
  }));
  let at = Date.UTC(2026, 10, 27, 2, 0, 30, 250);
  const gate = await listen(t, createLatexAuthGate({
    loginEnabled: true, maxLoginStartsPerMinute: 2, now: () => at, upstreamPort,
  }));
  const starts = await Promise.all(Array.from({ length: 4 }, (_, index) => send(gate, login + '?lang=zh', {
    headers: { 'X-Forwarded-For': `192.0.2.${index + 1}`, 'CF-Connecting-IP': `198.51.100.${index + 1}` },
  })));
  assert.deepEqual(starts.map(({ status }) => status).sort(), [303, 303, 429, 429]);
  assert.equal(forwarded.length, 2);
  for (const response of starts) {
    assertPrivate(response, response.status);
    if (response.status === 429) {
      assert.equal(response.headers['retry-after'], '30');
      assert.equal(response.headers.location, undefined);
      assert.equal(response.headers['set-cookie'], undefined);
    } else {
      assert.equal(response.headers.location, 'https://example.test/authorize');
    }
  }
  assert.ok(forwarded.every(({ headers }) => headers['x-forwarded-for'] === undefined && headers['cf-connecting-ip'] === undefined));

  const callbackUrl = callback + '?state=synthetic%2Bstate&code=auth%2Bcode%3D';
  const browserHeaders = { Cookie: '__Host-strata-latex-login=synthetic', Accept: 'text/html', 'Sec-Fetch-Dest': 'document' };
  const result = await send(gate, callbackUrl, { headers: browserHeaders });
  assertPrivate(result, 303);
  assert.equal(result.headers.location, 'https://fellowera.com/latex/?lang=zh');
  assert.deepEqual(result.headers['set-cookie'], cookies);
  const last = forwarded.at(-1);
  assert.equal(last.path, callbackUrl);
  for (const [header, value] of Object.entries(browserHeaders)) assert.equal(last.headers[header.toLowerCase()], value);

  at = Date.UTC(2026, 10, 27, 2, 1);
  assertPrivate(await send(gate, login + '?lang=en'), 303);
  assert.equal(forwarded.length, 4);
});

test('limits a single gate peer without trusting or forwarding unverified addresses', async t => {
  const forwarded = [];
  const upstreamPort = await listen(t, createServer((incoming, response) => {
    forwarded.push(incoming.headers['cf-connecting-ip']);
    response.writeHead(303, { Location: 'https://identity.test/authorize' }).end();
  }));
  const server = createLatexAuthGate({ loginEnabled: true, upstreamPort,
    maxLoginStartsPerMinute: 10, maxLoginStartsPerIp: 1, rateNow: () => 15_000 });
  assert.equal(server.maxConnections, 1024);
  const port = await listen(t, server);
  assertPrivate(await send(port, login, { headers: { 'CF-Connecting-IP': '198.51.100.1' } }), 303);
  assertPrivate(await send(port, login, { headers: { 'CF-Connecting-IP': '198.51.100.2' } }), 429);
  assert.deepEqual(forwarded, [undefined]);
});

test('isolates checked Cloudflare sources at the login gate and ignores wall-clock jumps', async t => {
  const forwarded = [];
  const upstreamPort = await listen(t, createServer((incoming, response) => {
    forwarded.push([incoming.headers['cf-connecting-ip'], incoming.headers['x-forwarded-for']]);
    response.writeHead(303, { Location: 'https://identity.test/authorize' }).end();
  }));
  const start = Date.UTC(2026, 11, 10, 0, 0, 4);
  let wall = start;
  let elapsed = 0;
  const gate = await listen(t, createLatexAuthGate({
    loginEnabled: true, maxLoginStartsPerMinute: 2, maxLoginStartsPerIp: 1, upstreamPort,
    trustCloudflareAuthAddress: true, now: () => wall, rateNow: () => start + elapsed,
  }));
  const begin = address => send(gate, login, { headers: {
    'CF-Connecting-IP': address, 'X-Forwarded-For': '198.51.100.9',
  } });
  assertPrivate(await begin('2001:0db8::1'), 303);
  const firstRefusal = await begin('2001:db8::0001');
  assertPrivate(firstRefusal, 429);
  assert.equal(firstRefusal.headers['retry-after'], '56');
  assertPrivate(await begin('2001:db8::ffff'), 429);
  wall += 60 * 60_000;
  assertPrivate(await begin('198.51.100.2'), 303);
  wall = start;
  assertPrivate(await begin('198.51.100.3'), 429);
  elapsed += 56_000;
  assertPrivate(await begin('198.51.100.3'), 303);
  assert.deepEqual(forwarded, [['2001:db8::1', undefined], ['198.51.100.2', undefined], ['198.51.100.3', undefined]]);
});

test('lets a rate-limited browser return to Online projects in the initiating language', async (t) => {
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer((_request, response) => {
    forwarded++;
    response.writeHead(303, { Location: 'https://identity.test/authorize' }).end();
  }));
  const at = Date.UTC(2026, 10, 27, 2, 0, 30, 250);
  const gate = await listen(t, createLatexAuthGate({
    loginEnabled: true, maxLoginStartsPerMinute: 1, now: () => at, upstreamPort,
  }));
  assertPrivate(await send(gate, login), 303);
  const navigation = { Accept: 'text/html,application/xhtml+xml;q=0.9' };
  const check = (response, locale) => {
    assertPrivate(response, 429);
    assert.equal(response.headers['retry-after'], '30');
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['x-robots-tag'], 'noindex');
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/u);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.ok(response.body.includes('href="https://fellowera.com/latex-pilot/?lang=' + locale + '&amp;view=account"'));
    assert.doesNotMatch(response.body, /foreign\.test|private-state|private-code/u);
  };
  const french = await send(gate, login + '?lang=en&locale=fr&returnTo=https%3A%2F%2Fforeign.test&state=private-state&code=private-code', {
    headers: navigation,
  });
  check(french, 'fr');
  assert.match(french.body, /<html lang="fr" dir="ltr">/u);
  assert.match(french.body, /Réessayez dans 30 secondes\./u);
  const traditional = await send(gate, login + '?lang=zh&locale=zh-hant', { headers: { 'Sec-Fetch-Dest': 'document' } });
  check(traditional, 'zh-hant');
  assert.match(traditional.body, /<html lang="zh-Hant" dir="ltr">/u);
  assert.match(traditional.body, /<p>[^<]+30[^<]+<\/p>/u);
  assert.doesNotMatch(traditional.body, /请在 30 秒后重试。/u);
  check(await send(gate, login + '?locale=fr&locale=ar', { headers: navigation }), 'en');
  const api = await send(gate, login, { headers: { Accept: 'application/json,text/html;q=0', 'Sec-Fetch-Dest': 'document' } });
  assertPrivate(api, 429);
  assert.equal(api.headers['retry-after'], '30');
  assert.equal(api.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(api.body, 'Sign-in is busy. Try again in 30 seconds.');
  assert.equal(forwarded, 1);
});

test('serves both recovery documents with the language and direction of every supported workbench locale', async (t) => {
  const upstreamPort = await listen(t, createServer((_request, response) => response.end()));
  const closed = await listen(t, createLatexAuthGate({ upstreamPort }));
  const limited = await listen(t, createLatexAuthGate({
    loginEnabled: true, maxLoginStartsPerMinute: 1, now: () => Date.UTC(2026, 10, 27, 0, 0, 30), upstreamPort,
  }));
  await send(limited, login);
  const navigation = { headers: { Accept: 'text/html' } };
  for (const { id, tag, base, dir } of webLocales) {
    const start = login + '?' + new URLSearchParams({ lang: base, locale: id });
    const responses = [await send(closed, start, navigation), await send(limited, start, navigation)];
    for (const { status, body, headers } of responses) {
      assert.ok(body.startsWith('<!doctype html><html lang="' + tag + '" dir="' + dir + '">'), id);
      assert.match(body, /<title>[^<]+ \| FellowEra<\/title>.*<h1>[^<]+<\/h1>.*<p>[^<]+<\/p>/u);
      assert.equal(headers['x-robots-tag'], 'noindex');
      assert.ok(body.includes('?lang=' + id + (status === 429 ? '&amp;view=account' : '') + '"'));
      assert.doesNotMatch(body, /\{seconds\}/u);
      if (id !== 'en') assert.doesNotMatch(body, /Direct Google sign-in is closed|Sign-in is busy|Return to the LaTeX workbench|Return to Online projects/u);
    }
    assert.deepEqual(responses.map(({ status }) => status), [503, 429]);
    assert.match(responses[1].body, /<p>[^<]*30[^<]*<\/p>/u);
  }
});

test('admits only the scoped invitation POST and its callback while ordinary sign-in is closed', async (t) => {
  const workbench = 'https://fellowera.com';
  const body = JSON.stringify({ token: 'fe_invite_' + 'A'.repeat(43), lang: 'en' });
  const unknown = JSON.stringify({ token: 'fe_invite_' + 'B'.repeat(42) + 'A', lang: 'en' });
  const loginHeaders = { Origin: workbench, 'Content-Type': 'application/json' };
  const captured = [];
  const flow = '__Host-strata-latex-login=invite.' + 'A'.repeat(43);
  const oldFlow = '__Host-strata-latex-login=' + 'B'.repeat(43);
  let admitted = false;
  const upstreamPort = await listen(t, createServer(async (incoming, response) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    captured.push({ method: incoming.method, url: incoming.url, headers: incoming.headers, body: Buffer.concat(chunks).toString() });
    if (incoming.method === 'OPTIONS') {
      response.writeHead(204, { 'Access-Control-Allow-Origin': workbench, 'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' });
    } else if (incoming.method === 'POST') {
      if (captured.at(-1).body !== body) return response.writeHead(410).end();
      if (admitted) return response.writeHead(429, { 'Retry-After': '30', 'Access-Control-Allow-Origin': workbench,
        'Access-Control-Expose-Headers': 'Retry-After', 'Content-Type': 'application/json' }).end('{"error":"login-start-limit"}');
      admitted = true;
      response.writeHead(200, { 'Access-Control-Allow-Origin': workbench, 'Access-Control-Allow-Credentials': 'true',
        'Content-Type': 'application/json', 'Set-Cookie': flow + '; Secure; HttpOnly; Path=/; SameSite=Lax' });
    } else response.writeHead(303, { Location: workbench + '/latex-pilot/?view=invite&lang=en' });
    response.end();
  }));
  const gate = await listen(t, createLatexAuthGate({ invitationLoginEnabled: true, maxLoginStartsPerMinute: 1, upstreamPort,
    now: () => Date.UTC(2026, 10, 27, 2, 0, 30) }));
  assertPrivate(await send(gate, login + '?lang=en'), 503);
  assertPrivate(await send(gate, callback, { headers: { Cookie: oldFlow } }), 503);
  assertPrivate(await send(gate, callback, { headers: { Cookie: flow + '; ' + oldFlow } }), 503);
  assertPrivate(await send(gate, callback, { method: 'HEAD', headers: { Cookie: flow } }), 503);
  assertPrivate(await send(gate, login, { method: 'POST', headers: { ...loginHeaders, Origin: 'https://foreign.test' }, body }), 403);
  assertPrivate(await send(gate, login, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }), 403);
  assertPrivate(await send(gate, login, { method: 'POST', headers: { ...loginHeaders, 'Content-Length': '1025' } }), 413);
  assertPrivate(await send(gate, login + '?lang=en', { method: 'POST', headers: loginHeaders, body }), 503);
  assertPrivate(await send(gate, login, { method: 'OPTIONS', headers: { Origin: workbench, 'Access-Control-Request-Method': 'GET' } }), 403);
  assert.equal(captured.length, 0);

  const preflight = await send(gate, login, { method: 'OPTIONS', headers: { Origin: workbench,
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assertPrivate(preflight, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], workbench);
  assert.equal(preflight.headers['access-control-allow-credentials'], 'true');
  assert.equal(preflight.headers['access-control-allow-headers'], 'content-type');
  assert.equal(preflight.headers['access-control-allow-methods'], 'POST');
  assert.match(preflight.headers.vary, /Access-Control-Request-Method/u);

  for (let attempt = 0; attempt < 3; attempt++) {
    assertPrivate(await send(gate, login, { method: 'POST', headers: loginHeaders, body: unknown }), 410);
  }
  const started = await send(gate, login, { method: 'POST', headers: loginHeaders, body });
  assertPrivate(started, 200);
  assert.equal(started.headers['access-control-allow-origin'], workbench);
  assert.equal(started.headers['set-cookie'].length, 1);
  const throttled = await send(gate, login, { method: 'POST', headers: loginHeaders, body });
  assertPrivate(throttled, 429);
  assert.ok(Number(throttled.headers['retry-after']) > 0);
  assert.equal(throttled.headers['access-control-expose-headers'], 'Retry-After');
  assert.equal(throttled.headers['access-control-allow-origin'], workbench);
  assert.deepEqual(JSON.parse(throttled.body), { error: 'login-start-limit' });
  const url = callback + '?state=synthetic&code=synthetic';
  const completed = await send(gate, url, { headers: { Cookie: flow } });
  assertPrivate(completed, 303);
  assert.equal(completed.headers.location, workbench + '/latex-pilot/?view=invite&lang=en');
  assert.deepEqual(captured.map(record => [record.method, record.url, record.body]), [
    ['OPTIONS', login, ''], ...Array.from({ length: 3 }, () => ['POST', login, unknown]),
    ['POST', login, body], ['POST', login, body], ['GET', url, ''],
  ]);
  assert.equal(captured[4].headers['content-length'], String(Buffer.byteLength(body)));

  const both = await listen(t, createLatexAuthGate({ loginEnabled: true, invitationLoginEnabled: true, maxLoginStartsPerMinute: 1,
    now: () => Date.UTC(2026, 10, 27, 2, 0, 30), upstreamPort }));
  assertPrivate(await send(both, login, { method: 'POST', headers: loginHeaders, body: unknown }), 410);
  assertPrivate(await send(both, login), 303);
  assertPrivate(await send(both, login), 429);
});

test('bounds slow and concurrent invitation login bodies independently of the ordinary rate limit', async (t) => {
  const workbench = 'https://fellowera.com';
  const headers = { Origin: workbench, 'Content-Type': 'application/json' };
  const arrived = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer(async (incoming, response) => {
    incoming.resume();
    forwarded++;
    arrived.resolve();
    await release.promise;
    response.writeHead(200).end();
  }));
  const gate = await listen(t, createLatexAuthGate({ invitationLoginEnabled: true, maxActiveInvitationStarts: 1,
    invitationBodyTimeoutMs: 100, upstreamPort }));
  const slow = request({ host: '127.0.0.1', port: gate, path: login, method: 'POST',
    headers: { Host: host, ...headers, 'Content-Length': '30' } });
  try {
    slow.write('{');
    const [timedOut] = await once(slow, 'response');
    assert.equal(timedOut.statusCode, 408);
    timedOut.resume();
    await once(timedOut, 'end');
  } finally { slow.destroy(); }
  assert.equal(forwarded, 0);

  const first = send(gate, login, { method: 'POST', headers, body: '{}' });
  try {
    await Promise.race([arrived.promise, first.then(() => assert.fail('Expected the first request to occupy the only slot.'))]);
    const busy = await send(gate, login, { method: 'POST', headers, body: '{}' });
    assertPrivate(busy, 503);
    assert.equal(busy.headers['retry-after'], '1');
    assert.equal(forwarded, 1);
  } finally { release.resolve(); }
  assertPrivate(await first, 200);
  assertPrivate(await send(gate, login, { method: 'POST', headers, body: '{}' }), 200);
});

test('refuses unsupported methods and reports upstream failure without cookies or redirects', async (t) => {
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer((incoming) => {
    forwarded++;
    incoming.socket.destroy();
  }));
  const gate = await listen(t, createLatexAuthGate({ loginEnabled: true, upstreamPort }));
  const invalid = await send(gate, login, { method: 'POST' });
  assertPrivate(invalid, 405);
  assert.equal(invalid.headers.allow, 'GET');
  assert.equal(forwarded, 0);
  const broken = await send(gate, callback + '?state=synthetic');
  assertPrivate(broken, 502);
  assert.equal(broken.headers.location, undefined);
  assert.equal(broken.headers['set-cookie'], undefined);
  assert.equal(broken.body, '');

  const navigation = { headers: { Accept: 'text/html' } };
  const selected = await send(gate, login + '?lang=en&locale=fr', navigation);
  assertPrivate(selected, 502);
  assert.equal(selected.headers['x-robots-tag'], 'noindex');
  assert.match(selected.body, /<html lang="fr" dir="ltr">/u);
  assert.match(selected.body, /<h1>Connexion temporairement indisponible<\/h1>/u);
  assert.match(selected.body, /href="https:\/\/fellowera\.com\/latex-pilot\/\?lang=fr"/u);
  const late = await send(gate, callback + '?lang=zh&locale=zh-hant&state=synthetic', navigation);
  assertPrivate(late, 502);
  assert.match(late.body, /<html lang="en" dir="ltr">.*<h1>Sign-in temporarily unavailable<\/h1>/u);
  assert.doesNotMatch(late.body, /synthetic/u);
  assert.equal(late.headers['set-cookie'], undefined);
  assert.equal(forwarded, 3);
});

test('closes login and callback at the configured instant and keeps them closed after a clock correction', async (t) => {
  let forwarded = 0;
  const upstreamPort = await listen(t, createServer((_incoming, response) => {
    forwarded++;
    response.writeHead(204).end();
  }));
  const start = Date.UTC(2026, 10, 27, 2, 0);
  let wall = start;
  let elapsed = 20;
  const gate = await listen(t, createLatexAuthGate({
    loginEnabled: true, openUntil: start + 500, now: () => wall, monotonicNow: () => elapsed, upstreamPort,
  }));
  wall = start + 499;
  assertPrivate(await send(gate, login), 204);
  wall++;
  for (const path of [login, callback]) {
    const result = await send(gate, path);
    assertPrivate(result, 503);
    assert.equal(result.body, '');
    assert.equal(result.headers.location, undefined);
    assert.equal(result.headers['set-cookie'], undefined);
  }
  wall = start;
  assertPrivate(await send(gate, callback), 503);
  assert.equal(forwarded, 1);

  const corrected = await listen(t, createLatexAuthGate({
    loginEnabled: true, openUntil: start + 500, now: () => wall, monotonicNow: () => elapsed, upstreamPort,
  }));
  wall = start - 1000;
  elapsed = 519;
  assertPrivate(await send(corrected, callback), 204);
  elapsed++;
  assertPrivate(await send(corrected, login), 503);
  assert.equal(forwarded, 2);

  wall = start + 500;
  const restarted = await listen(t, createLatexAuthGate({
    loginEnabled: true, openUntil: start + 500, now: () => wall, monotonicNow: () => elapsed, upstreamPort,
  }));
  assertPrivate(await send(restarted, callback), 503);
  assert.equal(forwarded, 2);
});

test('rejects invalid OAuth cutoff configuration before binding the gate', () => {
  for (const openUntil of [0, Infinity, 42.5, '2026-11-27T02:00:00Z']) {
    assert.throws(() => createLatexAuthGate({ loginEnabled: true, openUntil }), TypeError);
  }
  const entry = fileURLToPath(new URL('../../scripts/latex-auth-gate.mjs', import.meta.url));
  for (const cutoff of ['2026-11-31T02:00:00Z', '2026-11-27T02:00:00-08:00', 'tomorrow']) {
    const result = spawnSync(process.execPath, [entry], {
      env: { STRATA_LATEX_AUTH_GATE_OPEN: '1', STRATA_LATEX_AUTH_GATE_OPEN_UNTIL: cutoff }, encoding: 'utf8', timeout: 3000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STRATA_LATEX_AUTH_GATE_OPEN_UNTIL/u);
  }
});
