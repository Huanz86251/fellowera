import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { latexProblemReportPath, readLatexProblemReport } from '../../scripts/latex-problem-reports.mjs';

const siteOrigin = 'https://workbench.reports.test';
const apiOrigin = 'https://account.reports.test';
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const start = Date.UTC(2026, 11, 12);
const receiptFormat = /^FE-[A-F0-9]{16}$/u;
const options = { timeout: 10_000 };

function report(sequence, overrides = {}) {
  return { operationId: sequence.toString(16).padStart(32, '0'), build: 'latex-CdYo3gJd', browser: 'Chromium 156',
    stage: 'compile', code: 'LTX-101', ...overrides };
}

async function fixture(t, { enabled = true, trustCloudflareAuthAddress = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-problem-reports-'));
  const account = join(directory, 'account.sqlite');
  const inbox = join(directory, 'reports.sqlite');
  const clock = { now: start };
  const now = () => clock.now;
  const sessions = openLatexAccountSessions(account, now);
  const { token, state } = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(token, state));
  const signed = sessions.completeLogin(token, { issuer: 'https://identity.reports.test', subject: 'private-fixture-user',
    displayName: 'Private fixture subject' }, { state });
  sessions.close();
  const cookie = '__Host-strata-latex-session=' + signed;
  let server;
  let base;

  async function stop() {
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  async function listen() {
    server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath: account, trustCloudflareAuthAddress, now,
      problemReportDatabasePath: enabled ? inbox : undefined,
      identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    base = 'http://127.0.0.1:' + server.address().port;
  }
  await listen();

  function request({ path = latexProblemReportPath, method = 'POST', headers, body, origin = siteOrigin } = {}) {
    return fetch(base + path, { method, headers: { ...(origin && { Origin: origin }), ...headers }, body, signal: t.signal });
  }
  const post = (body, overrides = {}) => request({ body: JSON.stringify(body), ...overrides,
    headers: { 'Content-Type': 'application/json', ...overrides.headers } });
  function rows() {
    const db = new DatabaseSync(inbox, { readOnly: true });
    try { return db.prepare('SELECT * FROM latex_problem_reports ORDER BY operation_id').all(); }
    finally { db.close(); }
  }
  function sessionExpiry() {
    const db = new DatabaseSync(account, { readOnly: true });
    try { return db.prepare('SELECT expires_at FROM latex_account_session_activity').get().expires_at; }
    finally { db.close(); }
  }

  return { account, inbox, clock, now, cookie, request, post, rows, sessionExpiry,
    async restart() { await stop(); await listen(); } };
}

async function reply(pending, status, expected) {
  const response = await pending;
  assert.equal(response.status, status);
  if (expected) assert.deepEqual(await response.json(), expected);
  return response;
}

test('opens the configured anonymous route with exact credential-free CORS and no public lookup', options, async t => {
  const f = await fixture(t);
  const preflight = { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } };
  const response = await reply(f.request(preflight), 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), siteOrigin);
  assert.equal(response.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
  await reply(f.request({ ...preflight, origin: 'https://other.reports.test' }), 403, { error: 'request-origin' });
  await reply(f.request({ ...preflight, headers: { ...preflight.headers, 'Access-Control-Request-Headers': 'authorization,content-type' } }),
    403, { error: 'request-preflight' });
  await reply(f.post(report(1), { origin: '' }), 403, { error: 'request-origin' });
  await reply(f.request({ method: 'GET' }), 405, { error: 'method-not-allowed' });
  await reply(f.post(report(1), { path: latexProblemReportPath + '?lookup=FE-0123456789ABCDEF' }), 400, { error: 'problem-report-input' });
  await reply(f.post(report(1), { path: latexProblemReportPath + '/FE-0123456789ABCDEF' }), 404, { error: 'not-found' });
  assert.deepEqual(f.rows(), []);
});

test('reports are disabled by default and do not create another SQLite file', options, async t => {
  const f = await fixture(t, { enabled: false });
  await reply(f.post(report(1)), 404, { error: 'not-found' });
  await assert.rejects(stat(f.inbox), { code: 'ENOENT' });
  const session = await reply(f.request({ path: '/api/latex/auth/session', method: 'GET', headers: { Cookie: f.cookie } }), 200);
  assert.equal((await session.json()).signedIn, true);
});

test('commits anonymous receipts, survives restart, and reads them by number without renewing an account', options, async t => {
  const f = await fixture(t);
  const { cookie } = f;
  const expiry = f.sessionExpiry();
  f.clock.now += minute;
  const description = '一行文本\n' + '😀'.repeat(997) + '。';
  assert.equal(description.length, 2000);
  const original = report(1, { description });
  const sent = await reply(f.post(original, { headers: { Cookie: cookie, 'User-Agent': 'raw-user-agent-marker' } }), 201);
  const first = await sent.json();
  assert.deepEqual(Object.keys(first), ['reportId']);
  assert.match(first.reportId, receiptFormat);
  assert.equal(sent.headers.get('Set-Cookie'), null);
  assert.equal(sent.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal(sent.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(f.sessionExpiry(), expiry);
  assert.equal((await stat(f.inbox)).mode & 0o777, 0o600);

  const { operationId, ...diagnostics } = original;
  const expected = { ...first, ...diagnostics, receivedAt: new Date(f.clock.now).toISOString() };
  assert.deepEqual(readLatexProblemReport(f.inbox, first.reportId, f.now), expected);
  const before = await stat(f.inbox);
  const cli = fileURLToPath(new URL('../../scripts/latex-problem-reports.mjs', import.meta.url));
  const lookup = spawnSync(process.execPath, [cli, f.inbox, first.reportId], { encoding: 'utf-8' });
  assert.equal(lookup.status, 0, lookup.stderr);
  assert.deepEqual(JSON.parse(lookup.stdout), expected);
  assert.equal((await stat(f.inbox)).mtimeMs, before.mtimeMs);

  await f.restart();
  await reply(f.post({ ...diagnostics, operationId }), 200, first);
  await reply(f.post({ ...original, description: 'A different report' }), 409, { error: 'problem-report-conflict' });
  const guestPayload = report(2, { build: 'development', browser: 'unknown', stage: 'workbench', code: 'LTX-000' });
  const concurrent = await Promise.all([f.post(guestPayload), f.post(guestPayload)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 201]);
  const receipts = await Promise.all(concurrent.map(response => response.json()));
  assert.deepEqual(receipts[0], receipts[1]);
  const rows = f.rows();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].description, description);
  assert.equal(rows[1].description, null);
  assert.equal(rows[0].operation_id, operationId);
  assert.doesNotMatch(JSON.stringify(rows), /raw-user-agent-marker|private-fixture-user|__Host-strata-latex-session/u);
  assert.throws(() => readLatexProblemReport(f.account, first.reportId, f.now), /not a FellowEra problem report inbox/u);

  const session = await reply(f.request({ path: '/api/latex/auth/session', method: 'GET', headers: { Cookie: cookie } }), 200);
  assert.equal((await session.json()).signedIn, true);
  assert.ok(f.sessionExpiry() > expiry, 'the ordinary account route still renews the same session');
});

test('validates the diagnostic whitelist, preserves retry after an unavailable write and independently limits requests', options, async t => {
  const f = await fixture(t);
  const input = { error: 'problem-report-input' };
  await reply(f.post(report(1), { headers: { 'Content-Type': 'text/plain' } }), 415, input);
  await reply(f.request({ headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(16 * 1024 + 1) }), 413, input);
  for (const override of [
    { browser: 'full UA' }, { stage: 'runtime' }, { code: 'LTX-999' }, { compilerLogExcerpt: 'PRIVATE' },
    { operationId: 'A'.repeat(32) }, { description: '' }, { description: '😀'.repeat(1001) }, { build: 'secret/account/file.js' },
  ]) await reply(f.post(report(1, override)), 400, input);
  const limited = await reply(f.post(report(1), { headers: { 'CF-Connecting-IP': '192.0.2.10' } }),
    429, { error: 'problem-report-rate-limited' });
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.deepEqual(f.rows(), []);

  f.clock.now += minute;
  const lock = new DatabaseSync(f.inbox);
  try {
    lock.exec('BEGIN EXCLUSIVE');
    await reply(f.post(report(1)), 503, { error: 'problem-report-unavailable' });
  } finally {
    if (lock.isTransaction) lock.exec('ROLLBACK');
    lock.close();
  }
  assert.deepEqual(f.rows(), []);
  const accepted = await reply(f.post(report(1)), 201);
  const { reportId } = await accepted.json();
  assert.match(reportId, receiptFormat);
  assert.equal(f.rows().length, 1);
});

test('expires and physically clears persisted reports without further submissions', options, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture(t);
  const accepted = await reply(f.post(report(1)), 201);
  const { reportId } = await accepted.json();
  f.clock.now += 30 * day - 1;
  assert.ok(readLatexProblemReport(f.inbox, reportId, f.now));
  t.mock.timers.tick(hour);
  assert.equal(f.rows().length, 1);
  f.clock.now++;
  assert.equal(readLatexProblemReport(f.inbox, reportId, f.now), null);
  assert.equal(f.rows().length, 1);
  t.mock.timers.tick(hour);
  assert.equal(f.rows().length, 0);
  await f.restart();
  await reply(f.post(report(1)), 201);
});

test('bounds aggregate intake even when trusted proxy client addresses differ', options, async t => {
  const f = await fixture(t, { trustCloudflareAuthAddress: true });
  function addressed(sequence, address) {
    return f.post(report(sequence), { headers: { 'CF-Connecting-IP': '192.0.2.' + address } });
  }
  for (let id = 1; id <= 60; id++) {
    const accepted = await reply(addressed(id, id), 201);
    assert.match((await accepted.json()).reportId, receiptFormat);
  }
  await reply(addressed(61, 61), 429, { error: 'problem-report-rate-limited' });
  f.clock.now += minute;
  await reply(addressed(61, 61), 201);
});
