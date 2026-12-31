import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { openProjectShare, readSharedProject } from '../../src/latex/accountProjectSharing.js';
import { accountRetryCopy } from '../../src/shared/account-retry.js';

const token = 'fe_share_' + 'x'.repeat(43);
const firstResponseAt = Date.UTC(2026, 11, 10, 15, 50);
const retryAt = Date.UTC(2026, 11, 10, 16, 5);
const lastMinute = firstResponseAt + 14 * 60_000;

test('retains the retry deadline for a share password denial and leaves explicit retries to the server', async (t) => {
  let now = firstResponseAt;
  let header = '900';
  let status = 429;
  let code = 'share-rate';
  const requests = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/latex/project-access/redeem');
    assert.equal(options.method, 'POST');
    const request = JSON.parse(options.body);
    requests.push(request);
    if (status === 200) return Response.json({ projectId: 'manuscript', role: 'viewer' });
    const response = Response.json({ error: code }, { status, headers: header ? { 'Retry-After': header } : undefined });
    t.mock.method(response, 'json', async () => {
      now += 500;
      return { error: code };
    });
    return response;
  });
  let limited;
  await assert.rejects(openProjectShare(token, 'first password'), (error) => {
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(error.retryAt, retryAt);
    limited = error;
    return true;
  });
  now = lastMinute;
  assert.equal(limited.retryAt, retryAt);
  for (const invalid of [null, '0', '-30', '12.5', '1e3', '9007199254740991']) {
    header = invalid;
    await assert.rejects(openProjectShare(token, 'first password'), (error) => {
      assert.equal(error.code, 'share-rate');
      assert.equal(error.retryAt, undefined);
      return true;
    });
  }
  header = '60';
  status = 507;
  code = 'share-capacity';
  await assert.rejects(openProjectShare(token, 'first password'), (error) => {
    assert.equal(error.code, 'share-capacity');
    assert.equal(error.retryAt, undefined);
    return true;
  });
  status = 200;
  assert.deepEqual(await openProjectShare(token, 'correct password'), { projectId: 'manuscript', role: 'viewer' });
  assert.equal(requests.length, 9);
  assert.ok(requests.every(request => request.token === token));
  assert.equal(requests.at(-1).password, 'correct password');
});

test('direct project GET retries a temporary response but not stale, denied or rate-limited access', async () => {
  for (const status of [408, 500, 502, 503, 504, 401, 403, 404, 410, 429]) {
    const attempts = [];
    let retries = 0;
    const read = readSharedProject('paper', new AbortController().signal, async (url, options) => {
      assert.equal(url, '/api/latex/projects/paper');
      assert.equal(options.method, 'GET');
      attempts.push(options.signal);
      return attempts.length === 1 ? Response.json({ error: 'unavailable' }, { status }) : Response.json({ id: 'paper' });
    }, undefined, () => { retries++; });
    if (status === 408 || status >= 500) {
      assert.deepEqual(await read, { id: 'paper' });
      assert.equal(attempts.length, 2);
      assert.notEqual(attempts[0], attempts[1]);
      assert.equal(retries, 1);
    } else {
      await assert.rejects(read, { status });
      assert.equal(attempts.length, 1);
      assert.equal(retries, 0);
    }
  }
});

test('a single project lookup discards a late response without entering its body or starting another request', async () => {
  for (const status of [200, 204, 403]) {
    const caller = new AbortController();
    const reason = new DOMException('Left the project', 'AbortError');
    let cancelled = false;
    const body = status === 204 ? null : new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode('{"id":"paper"}')); },
      pull(stream) { stream.close(); },
      cancel() { cancelled = true; },
    });
    const request = () => {
      caller.abort(reason);
      return new Response(body, { status });
    };
    await assert.rejects(readSharedProject('paper', caller.signal, request), error => error === reason);
    if (body) assert.equal(cancelled, true);
    await assert.rejects(readSharedProject('paper', caller.signal, () => assert.fail('Already cancelled')), error => error === reason);
  }
});

test('renders the share password retry in the device time zone and preserves other alerts', async (t) => {
  const timezone = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  t.after(() => {
    if (timezone === undefined) delete process.env.TZ;
    else process.env.TZ = timezone;
  });
  let now = firstResponseAt;
  t.mock.method(Date, 'now', () => now);
  const loader = registerHooks({
    load(url, context, next) {
      // The alert does not use these browser-only assets.
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      if (url.endsWith('?worker&url')) return { format: 'module', source: 'export default "";', shortCircuit: true };
      // Vite accepts asset JSON imports without an attribute. Node needs the type.
      if (url.endsWith('.json') && !context.importAttributes?.type) {
        return next(url, { ...context, importAttributes: { ...context.importAttributes, type: 'json' } });
      }
      if (!url.endsWith('.jsx')) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic' });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  let SharedProjectAccessError;
  let LanguageProvider;
  try {
    ({ SharedProjectAccessError } = await import('../../src/latex/AccountProjects.jsx'));
    ({ LanguageProvider } = await import('../../src/shared/locale.jsx'));
  } finally {
    loader.deregister();
  }

  const fallback = 'Too many attempts. Try again later.';
  const unavailable = 'This link is at guest capacity. Try again later or ask the owner for an invitation.';
  const translatedFallbacks = new Set(['de', 'es-es', 'fr', 'ja', 'pt-br', 'zh-hant', 'ar']);
  for (const { id, tag, dir: direction } of webLocales) {
    const base = id === 'en' || id === 'zh' ? { messages: {} }
      : JSON.parse(readFileSync(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const { messages } = await webCopyWithMessages(id, base);
    const render = error => renderToStaticMarkup(createElement(LanguageProvider, {
      language: id, locale: tag, direction, messages,
    }, createElement(SharedProjectAccessError, { error })));
    const interrupted = render({ code: 'timeout' });
    assert.equal(interrupted, render({ code: 'share-unavailable', status: 503 }), id);
    assert.notEqual(interrupted, render({ code: 'share-unavailable', status: 410 }), id);
    if (id !== 'en') assert.doesNotMatch(interrupted, /The account service is temporarily unavailable/u, id);
    const error = { code: 'share-rate', status: 429, retryAt };
    now = firstResponseAt;
    const onArrival = render(error);
    now = lastMinute;
    assert.equal(render(error), onArrival);
    const match = /^<p role="alert">(.*?)<bdi><time datetime="([^"]+)">([^<]+)<\/time><\/bdi>(.*?)<\/p>$/iu.exec(onArrival);
    assert.ok(match, id);
    assert.deepEqual([match[1], match[4]], accountRetryCopy(id), id);
    assert.equal(match[2], '2026-12-10T16:05:00.000Z');
    const localTime = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Shanghai' });
    assert.equal(match[3], localTime.format(retryAt), id);
    const noDelay = render({ code: error.code, status: 429 });
    assert.doesNotMatch(noDelay, /<time|\{time\}/u);
    if (id === 'en') {
      assert.equal(match[3], 'Dec 11, 2026, 12:05:00 AM');
      assert.equal(noDelay, '<p role="alert">' + fallback + '</p>');
      assert.equal(render({ code: 'share-capacity', status: 507 }), '<p role="alert">' + unavailable + '</p>');
      assert.equal(render({ code: 'share-password-invalid', status: 400 }), '<p role="alert">Check the password and try again.</p>');
    } else if (id === 'zh') {
      assert.equal(noDelay, '<p role="alert">尝试次数过多。请稍后重试。</p>');
    } else if (translatedFallbacks.has(id)) {
      assert.ok(messages[fallback] && messages[fallback] !== fallback, id);
      assert.equal(noDelay, '<p role="alert">' + messages[fallback] + '</p>');
    }
  }
});
