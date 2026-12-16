import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const accountEntry = fileURLToPath(new URL('../../scripts/latex-account-server.mjs', import.meta.url));
const gateEntry = fileURLToPath(new URL('../../scripts/latex-auth-gate.mjs', import.meta.url));
const privateFixtureValue = 'synthetic-configuration-value-to-keep-private';

function invoke(entry, env = {}) {
  const result = spawnSync(process.execPath, [entry, '--report-limits'], { env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.ok(!result.stdout.includes(privateFixtureValue) && !result.stderr.includes(privateFixtureValue));
  return result;
}

function report(entry, env) {
  const result = invoke(entry, env);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const overriddenLimits = {
  STRATA_LATEX_ACCOUNT_OWNER_DAILY_SAVES: '0',
  STRATA_LATEX_ACCOUNT_TOTAL_DAILY_SAVES: '0',
  STRATA_LATEX_ACCOUNT_TOTAL_STORED_BYTES: '12000000',
  STRATA_LATEX_ACCOUNT_WORKING_DRAFT_BYTES: '1000000',
  STRATA_LATEX_ACCOUNT_TOTAL_WORKING_DRAFT_BYTES: '7000000',
  STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_MINUTE: '90',
  STRATA_LATEX_ACCOUNT_MAX_ROOMS: '9',
  STRATA_LATEX_ACCOUNT_ROOM_CLIENTS: '6',
  STRATA_LATEX_ACCOUNT_UPLOAD_IDLE_MS: '15000',
  STRATA_LATEX_ACCOUNT_UPLOAD_TOTAL_MS: '120000',
  STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_IP: '25',
  STRATA_LATEX_ACCOUNT_PASSWORD_WORKERS: '2',
  STRATA_LATEX_ACCOUNT_EMAIL_CODES_PER_DAY: '160',
  FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP: '1',
};

test('reports ordinary Account defaults without credentials, a database or a listener', () => {
  assert.deepEqual(report(accountEntry), {
    event: 'latex-account-limits', source: 'launch-environment',
    snapshots: {
      ownerDailySaves: null, serviceDailySaves: null,
      legacyOwnerRetainedBytes: 50_000_000, serviceRetainedBytes: 500_000_000,
      ownerWorkingDraftBytes: 50_000_000, serviceWorkingDraftBytes: 250_000_000,
    },
    rooms: { residents: 'adaptive', connectionsPerRoom: 12, frameBytes: 8_388_608, fullUpdateBytes: 8_388_602 },
    uploadBodyTimeouts: { idleMs: 30_000, totalMs: 600_000 },
    selfCreatedProjects: { owner: 20, service: 1000 },
    requestAdmission: { perPrincipal: 4, uploads: 12, uploadBytes: 100_000_000, browserWrites: 24,
      mcpReads: 24, mcpReadsPerPrincipal: 8, mcpWrites: 12, mcpWaits: 24, waitMs: 2_000, mcpReadWaitMs: 4_500 },
    directShare: { maxLinkSessions: 500, maxServiceSessions: 10_000, pendingBodies: 256,
      passwordFailuresPerAddressAndLink: 15, passwordWindowSeconds: 900, trustCloudflareShareAddress: false },
    googleLoginStartsPerMinute: 60,
    emailCodeRequests: { cooldownSeconds: 60, perAddressPerHour: 5, servicePerTenMinutes: 60, servicePerDay: 200 },
    authentication: {
      loginPerIp: 20, loginPerAccount: 12, oauth: 60, oauthPerIp: 20, oauthPerAccount: 12,
      password: 60, passwordPerEmail: 10, passwordPerIp: 20, emailCooldownSeconds: 60,
      emailPerAddress: 5, emailPerTenMinutes: 60, emailPerDay: 200, emailPerIpPerTenMinutes: 20, emailPerIpPerDay: 80,
      requests: 24, requestsPerIp: 12, passwordWorkers: Math.min(availableParallelism(), 4), passwordQueueMs: 2_000,
      trustCloudflareAuthAddress: false,
    },
  });
});

test('reports launch overrides and rejects invalid limits without opening configured files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'latex-limits-report-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...overriddenLimits, STRATA_LATEX_ACCOUNT_DB: join(directory, privateFixtureValue),
    GOOGLE_CLIENT_SECRET: privateFixtureValue, FELLOWERA_LATEX_ACCOUNT_WRITER_LEASE: '1',
    FELLOWERA_LATEX_PRIVATE_ASSETS_CONTROL_KEY_FILE: join(directory, privateFixtureValue) };
  const observed = report(accountEntry, env);
  assert.deepEqual(observed.snapshots, {
    ownerDailySaves: 0, serviceDailySaves: 0,
    legacyOwnerRetainedBytes: 50_000_000, serviceRetainedBytes: 12_000_000,
    ownerWorkingDraftBytes: 1_000_000, serviceWorkingDraftBytes: 7_000_000,
  });
  assert.deepEqual(observed.rooms, { residents: 9, connectionsPerRoom: 6, frameBytes: 8_388_608, fullUpdateBytes: 8_388_602 });
  assert.equal(observed.googleLoginStartsPerMinute, 90);
  assert.deepEqual(observed.uploadBodyTimeouts, { idleMs: 15_000, totalMs: 120_000 });
  assert.equal(observed.authentication.loginPerIp, 25);
  assert.equal(observed.authentication.passwordWorkers, 2);
  assert.equal(observed.authentication.trustCloudflareAuthAddress, true);
  assert.equal(observed.emailCodeRequests.servicePerDay, 160);
  for (const [setting, value] of [
    ['STRATA_LATEX_ACCOUNT_OWNER_DAILY_SAVES', '-1'],
    ['STRATA_LATEX_ACCOUNT_MAX_ROOMS', '0'], ['STRATA_LATEX_ACCOUNT_TOTAL_STORED_BYTES', '1MB'],
    ['STRATA_LATEX_ACCOUNT_UPLOAD_TOTAL_MS', '5000'],
    ['STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_IP', '0'], ['FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP', 'arbitrary'],
  ]) {
    const invalid = invoke(accountEntry, { ...env, [setting]: value });
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    assert.match(invalid.stderr, new RegExp(setting, 'u'));
  }
  assert.deepEqual(await readdir(directory), []);
});

test('the actual loopback Account startup reports the same policy as the command', { timeout: 10_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'latex-limits-startup-'));
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  const probeClosed = once(portProbe, 'close');
  portProbe.close();
  await probeClosed;
  const env = { ...overriddenLimits, STRATA_LATEX_ACCOUNT_PORT: String(port),
    STRATA_LATEX_ACCOUNT_ORIGIN: 'https://operator-fixture.example.test', STRATA_LATEX_ACCOUNT_DB: join(directory, privateFixtureValue),
    GOOGLE_CLIENT_ID: 'synthetic-operator-check', GOOGLE_CLIENT_SECRET: privateFixtureValue };
  const child = spawn(process.execPath, [accountEntry], { env });
  const exited = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  let started;
  for await (const line of lines) {
    assert.ok(!line.includes(privateFixtureValue));
    if (line.startsWith('{')) { started = JSON.parse(line); break; }
  }
  assert.ok(started, stderr);
  assert.deepEqual(started, { ...report(accountEntry, env), source: 'started-listener' });
});

test('the separate gate reports its defaults, overrides and an elapsed configured deadline', () => {
  assert.deepEqual(report(gateEntry), {
    event: 'latex-auth-gate-limits', source: 'launch-environment',
    loginEnabled: false, loginOpenAtStartup: false, loginOpenUntilEpochMs: null,
    googleLoginStartsPerMinute: 60, googleLoginStartsPerIp: 20, trustCloudflareAuthAddress: false,
    invitationLoginEnabled: false,
    invitation: { concurrentStarts: 8, requestBodyBytes: 1024, requestBodyTimeoutMs: 5000 },
  });
  const cutoff = '2000-01-01T00:00:00Z';
  const env = {
    STRATA_LATEX_AUTH_GATE_OPEN: '1', STRATA_LATEX_AUTH_GATE_INVITATIONS: '1',
    STRATA_LATEX_AUTH_GATE_OPEN_UNTIL: cutoff, STRATA_LATEX_AUTH_GATE_LOGIN_STARTS_PER_MINUTE: '75',
    STRATA_LATEX_ACCOUNT_ORIGIN: 'https://' + privateFixtureValue + '.example.test',
    STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_IP: '25', FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP: '1',
  };
  const elapsed = report(gateEntry, env);
  assert.equal(elapsed.loginEnabled, true);
  assert.equal(elapsed.invitationLoginEnabled, true);
  assert.equal(elapsed.loginOpenAtStartup, false);
  assert.equal(elapsed.loginOpenUntilEpochMs, Date.parse(cutoff));
  assert.equal(elapsed.googleLoginStartsPerMinute, 75);
  assert.equal(elapsed.googleLoginStartsPerIp, 25);
  assert.equal(elapsed.trustCloudflareAuthAddress, true);
  const invalid = invoke(gateEntry, { ...env, STRATA_LATEX_AUTH_GATE_LOGIN_STARTS_PER_MINUTE: '0' });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /positive login limit/u);
});
