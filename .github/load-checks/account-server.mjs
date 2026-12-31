// Fixed counts and a private loopback listener only. The timed values are
// diagnostics. Correct responses and durable project state are the gates.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { json } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';

const run = promisify(execFile);
const siteOrigin = 'https://paper.example.test';
const identity = {
  authorizationUrl() { throw new Error('Unexpected external login'); },
  exchangeCode() { throw new Error('Unexpected external exchange'); },
};

async function burst(origin, path) {
  // No shell, proxy, credentials or redirect following in the load generator.
  const { stdout } = await run('hey', ['-n', '24', '-c', '4', '-o', 'csv', '-t', '5', '-disable-redirects', origin + path],
    { env: { PATH: process.env.PATH }, timeout: 15_000 });
  const [header, ...rows] = stdout.trim().split(/\r?\n/u);
  const status = header.split(',').indexOf('status-code');
  assert.ok(status >= 0 && header.startsWith('response-time,'), 'Expected hey response times and status codes');
  assert.equal(rows.length, 24, path + ' lost requests');
  const latencies = rows.map(row => {
    const fields = row.split(',');
    assert.equal(fields[status], '200', path + ' response');
    return Number(fields[0]) * 1000;
  }).sort((a, b) => a - b);
  console.log(path, rows.length, 'OK, p95', latencies[Math.ceil(rows.length * 0.95) - 1].toFixed(1), 'ms');
}

async function serve(databasePath, check) {
  const server = createLatexAccountServer({ siteOrigin, apiOrigin: 'https://api.example.test',
    databasePath, identity, enableMcp: true,
    mcpOAuthClients: [{ clientId: 'paper-reader', name: 'Reader', redirectUris: ['https://reader.example.test/callback'] }] });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await check('http://127.0.0.1:' + server.address().port);
  } finally {
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
  }
}

function provision(databasePath) {
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const db = new DatabaseSync(databasePath);
  try {
    const login = accounts.createLogin();
    assert.ok(accounts.claimLogin(login.token, login.state));
    const session = accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject: 'synthetic-writer' });
    db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run('paper', accounts.principal(session).accountId);
    return { Cookie: '__Host-strata-latex-session=' + session, Origin: siteOrigin };
  } finally {
    db.close();
    accounts.close();
  }
}

const snapshot = '/api/latex/projects/paper/snapshot';
function write(origin, actor, key, revision, duringUpload) {
  const body = 'Local draft ' + key;
  return new Promise((resolve, reject) => {
    const upload = request(origin + snapshot, { method: 'PUT', signal: AbortSignal.timeout(30_000),
      headers: { ...actor, 'Content-Type': 'application/octet-stream', 'Content-Length': Buffer.byteLength(body),
        'Idempotency-Key': key, 'X-Strata-Expected-Revision': revision, Expect: '100-continue' } });
    upload.on('error', reject);
    upload.once('response', response => {
      json(response).then(data => resolve({ status: response.statusCode, data, body }), reject);
    });
    // Start the mixed workload only after the server has reserved the upload.
    upload.once('continue', () => Promise.resolve().then(duringUpload).then(() => upload.end(body), error => upload.destroy(error)));
    upload.flushHeaders();
  });
}

async function read(origin, actor, expected) {
  const response = await fetch(origin + snapshot, { headers: actor, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-strata-project-revision'), String(expected.data.headRevision));
  assert.equal(await response.text(), expected.body);
}

const directory = await mkdtemp(join(tmpdir(), 'fellowera-load-'));
const databasePath = join(directory, 'accounts.db');
try {
  let actor, original, latest;
  await serve(databasePath, async origin => {
    actor = provision(databasePath);
    original = await write(origin, actor, 'first', 0, async () => {
      await burst(origin, '/api/latex/auth/session');
      await burst(origin, '/.well-known/oauth-protected-resource/mcp');
    });
    assert.equal(original.status, 200);
    assert.equal(original.data.headRevision, 1);
    await read(origin, actor, original);

    // Two edits based on the same revision, each retried once. Either may win.
    const results = await Promise.all(['left', 'right', 'left', 'right'].map(key => write(origin, actor, key, 1)));
    const saved = results.filter(result => result.status === 200);
    assert.equal(saved.length, 2);
    assert.deepEqual(saved[0], saved[1]);
    latest = saved[0];
    assert.equal(latest.data.headRevision, 2);
    for (const rejected of results.filter(result => result.status !== 200)) {
      assert.equal(rejected.status, 409);
      assert.equal(rejected.data.error, 'revision-conflict');
    }
    await read(origin, actor, latest);
  });
  await serve(databasePath, async origin => {
    await read(origin, actor, latest);
    const replay = await write(origin, actor, 'first', 0, () => burst(origin, '/.well-known/oauth-authorization-server'));
    assert.deepEqual(replay, original);
    await read(origin, actor, latest);
    console.log('Competing edits committed once. Restart and replay preserved the latest draft.');
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
