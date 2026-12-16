import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { gitHubRepositorySource } from '../../src/latex/repositoryEvidence.js';
import { comparePublicRepositoryQuote } from '../../src/latex/publicRepositoryQuote.js';
import { maxRepositoryQuoteFileBytes } from '../../src/latex/repositoryQuoteComparison.js';

const commit = 'a18f'.repeat(10);
const path = 'analyse/m%C3%A9thode%20%23%3F%25.py';
const github = 'https://github.com/synthetic-owner/sample-paper/blob/' + commit + '/' + path;
const raw = 'https://raw.githubusercontent.com/synthetic-owner/sample-paper/' + commit + '/' + path;
const pin = gitHubRepositorySource(github + '#L2-L3');

function reply(url, body, { status = 200, type = 'text/plain; charset=utf-8', length, redirected = false } = {}) {
  const headers = { 'content-type': type };
  if (length !== undefined) headers['content-length'] = String(length);
  const response = new Response(body, { status, headers });
  Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
  return response;
}

function readFixture(body, locator = pin, quote = 'α = 4\n  assert α', options) {
  return comparePublicRepositoryQuote(locator, quote, { request: async url => reply(url, body, options) });
}

test('compares the exact pinned range against one anonymous canonical GitHub raw request', async () => {
  const body = '\ufeff# Source\r\n  α = 4\r\n  assert α  \r\n';
  const requests = [];
  const result = await comparePublicRepositoryQuote(pin, 'α = 4\n  assert α', {
    request: async (url, options) => {
      requests.push({ url, ...options });
      return reply(url, body);
    },
  });
  assert.equal(requests.length, 1);
  const { signal, ...request } = requests[0];
  assert.ok(signal instanceof AbortSignal && !signal.aborted);
  assert.deepEqual(request, { url: raw, method: 'GET', mode: 'cors', credentials: 'omit',
    referrer: '', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' });
  assert.deepEqual(result, { status: 'match', sha256: createHash('sha256').update(body).digest('hex') });
});

test('requires the complete cited lines and never searches other lines in the file', async () => {
  const source = 'first\nother\nα = 4\n  assert α\n';
  assert.equal((await readFixture(source)).status, 'mismatch');
  assert.equal((await readFixture(source, { ...pin, fromLine: 3, toLine: 4 })).status, 'match');
  assert.deepEqual(await readFixture(source, { ...pin, fromLine: 5, toLine: 5 }), { status: 'range' });

  const locator = { ...pin };
  const initialRange = await comparePublicRepositoryQuote(locator, 'α = 4\n  assert α', {
    request: async url => {
      Object.assign(locator, { fromLine: 3, toLine: 4 });
      return reply(url, source);
    },
  });
  assert.equal(initialRange.status, 'mismatch');
});

test('malformed locators and absent quotes never perform a request', async () => {
  let calls = 0;
  const request = async () => { calls++; throw new Error('unexpected request'); };
  for (const bad of [
    { host: 'github.com.example' }, { owner: 'sample%2Fother' }, { repository: '..' },
    { commit: 'refs/heads/main' }, { path: 'script/../escape' }, { path: 'script/%2fescape' },
    { path: 'a\\b' }, { path: 'a\ud800.py' }, { fromLine: '2' }, { toLine: 0 },
  ]) assert.deepEqual(await comparePublicRepositoryQuote({ ...pin, ...bad }, 'quote', { request }),
    { status: 'unsupported' });
  assert.deepEqual(await comparePublicRepositoryQuote(pin, '  ', { request }), { status: 'unsupported' });
  assert.equal(calls, 0);
});

test('private or unreachable files, unexpected media and redirects produce no match or alternate request', async () => {
  const failing = [
    url => reply(url, 'private', { status: 401 }),
    url => reply(url, 'forbidden', { status: 403 }),
    url => reply(url, 'missing', { status: 404 }),
    url => reply(url, 'limited', { status: 429 }),
    url => reply(url, 'α = 4\n  assert α', { type: 'text/html' }),
    url => reply(url, 'redirect', { status: 302 }),
    url => reply(url, 'redirect', { redirected: true }),
    url => reply(url + '/different', 'different'),
    () => { throw new TypeError('network, CORS or redirect error'); },
  ];
  for (const failure of failing) {
    let calls = 0;
    const result = await comparePublicRepositoryQuote(pin, 'α = 4\n  assert α', {
      request: async (url, options) => {
        calls++;
        assert.equal(options.redirect, 'error');
        return failure(url);
      },
    });
    assert.deepEqual(result, { status: 'unavailable' });
    assert.equal(calls, 1);
  }
});

test('rejects invalid UTF-8 and binary bytes using the local comparison rule', async () => {
  for (const body of [Uint8Array.of(0xc3, 0x28), Uint8Array.of(0x61, 0x00, 0x62), 'first\rold']) {
    assert.deepEqual(await readFixture(body), { status: 'unsupported' });
  }
  assert.equal((await readFixture('line\nα = 4\n  assert α', pin, 'α = 4\n  assert α',
    { type: 'application/octet-stream' })).status, 'match');
});

test('a Git LFS pointer is never compared or followed', async () => {
  let calls = 0;
  const header = 'version https://git-lfs.github.com/spec/v1';
  const pointer = '\ufeff' + header + '\r\noid sha256:' + 'c'.repeat(64) + '\r\nsize 3478922\r\n';
  const result = await comparePublicRepositoryQuote({ ...pin, fromLine: 1, toLine: 1 }, header, {
    request: async url => { calls++; return reply(url, pointer); },
  });
  assert.deepEqual(result, { status: 'lfs' });
  assert.equal(calls, 1);
});

test('caps declared and streamed bytes and still accepts a complete file at the cap', async () => {
  let pulls = 0;
  let cancels = 0;
  const backing = () => new ReadableStream({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(pulls === 1 ? maxRepositoryQuoteFileBytes : 1).fill(46));
    },
    cancel() { cancels++; },
  }, { highWaterMark: 0 });
  assert.deepEqual(await readFixture(backing(), pin, 'quote', { length: maxRepositoryQuoteFileBytes + 1 }),
    { status: 'size' });
  assert.equal(pulls, 0);
  assert.deepEqual(await readFixture(backing(), pin, 'quote', { length: 1 }), { status: 'size' });
  assert.equal(pulls, 2);
  assert.equal(cancels, 2);

  const singleLine = { ...pin, fromLine: 1, toLine: 1 };
  const body = 'assertion\n' + '.'.repeat(maxRepositoryQuoteFileBytes - 'assertion\n'.length);
  assert.equal((await readFixture(body, singleLine, 'assertion')).status, 'match');
});

test('a retired review cancels the body, discards its result and avoids requests on a stale signal', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  let canceled = false;
  let count = 0;
  const stream = new ReadableStream({
    pull() { started.resolve(); },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const request = async url => { count++; return reply(url, stream); };
  const read = comparePublicRepositoryQuote(pin, 'quote', { signal: controller.signal, request });
  await started.promise;
  controller.abort();
  assert.deepEqual(await read, { status: 'aborted' });
  assert.equal(canceled, true);
  assert.deepEqual(await comparePublicRepositoryQuote(pin, 'quote', { signal: controller.signal, request }),
    { status: 'aborted' });
  assert.equal(count, 1);
});

test('the anonymous request stops at the deadline before headers arrive', { timeout: 13_000 }, async () => {
  const keepAlive = setTimeout(() => {}, 12_000);
  let abortCause;
  try {
    const result = await comparePublicRepositoryQuote(pin, 'quote', {
      request: async (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          abortCause = signal.reason.name;
          reject(signal.reason);
        }, { once: true });
      }),
    });
    assert.deepEqual(result, { status: 'timeout' });
    assert.equal(abortCause, 'TimeoutError');
  } finally {
    clearTimeout(keepAlive);
  }
});
