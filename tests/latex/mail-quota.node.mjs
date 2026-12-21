import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { createMailQuota, mailLimitsFromEnv } from '../../scripts/latex-mail-quota.mjs';

const recipient = 'author@example.test';
const source = '192.0.2.1';
const allowed = { mailCooldownSeconds: 60 };
const hour = 3_600_000;
const start = Date.parse('2028-02-28T12:00:00Z');

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mail-quota-'));
  const filename = join(directory, 'quota.sqlite');
  const open = new Set();
  t.after(async () => {
    for (const quota of open) quota.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    filename, directory,
    connect(now, limits) {
      const quota = createMailQuota({ filename, now, limits });
      open.add(quota);
      return quota;
    },
    disconnect(quota) { quota.close(); open.delete(quota); },
  };
}

test('mail limits default consistently and require explicit positive integer overrides', () => {
  assert.deepEqual(mailLimitsFromEnv({}), {
    cooldownSeconds: 60, emailHourlyLimit: 5, ipHourlyLimit: 20, inviterDailyLimit: 50, dailyLimit: 10_000, monthlyLimit: 50_000,
  });
  const env = { MAIL_COOLDOWN_SECONDS: '75', MAIL_EMAIL_HOURLY_LIMIT: '2', MAIL_IP_HOURLY_LIMIT: '3',
    MAIL_DAILY_LIMIT: '4', MAIL_MONTHLY_LIMIT: '9', MAIL_INVITER_DAILY_LIMIT: '6' };
  assert.deepEqual(mailLimitsFromEnv(env), {
    cooldownSeconds: 75, emailHourlyLimit: 2, ipHourlyLimit: 3, inviterDailyLimit: 6, dailyLimit: 4, monthlyLimit: 9,
  });
  for (const name of Object.keys(env)) {
    for (const value of ['', '0', ' 1', '-4', '2.5', '1e5', '9007199254740992']) {
      assert.throws(() => mailLimitsFromEnv({ [name]: value }), new RegExp(name));
    }
  }
  for (const limits of [{ unknown: 1 }, { dailyLimit: 0 }, { ipHourlyLimit: 1.1 }, { monthlyLimit: '2' }]) {
    assert.throws(() => createMailQuota({ filename: ':memory:', limits }), TypeError);
  }
});

test('status checks do not charge quota and an admitted attempt survives a process restart without a delivery receipt', async t => {
  const f = await fixture(t);
  let time = start;
  const first = f.connect(() => time);
  for (let n = 0; n < 6; n++) assert.deepEqual(first.check(recipient, source), allowed);
  assert.deepEqual(first.reserve('  Author@EXAMPLE.Test ', source), allowed);
  f.disconnect(first);
  const second = f.connect(() => time);
  const otherIp = '198.51.100.7';
  time += 1;
  assert.deepEqual(second.check(recipient, otherIp), { error: 'mail-cooldown', retryAfterSeconds: 60 });
  time += 59_998;
  assert.deepEqual(second.reserve(recipient, otherIp), { error: 'mail-cooldown', retryAfterSeconds: 1 });
  time++;
  assert.deepEqual(second.reserve(recipient, source), allowed);
  for (const name of await readdir(f.directory)) {
    const file = join(f.directory, name);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0);
    const data = await readFile(file);
    for (const raw of [recipient, 'Author@EXAMPLE.Test', source, otherIp]) assert.equal(data.includes(raw), false);
  }
});

test('recipient hour is rolling and the longest outstanding wait replaces the short cooldown', async t => {
  const f = await fixture(t);
  let time = start;
  const q = f.connect(() => time);
  for (let i = 0; i < 5; i++) {
    time = start + i * 60_000;
    assert.deepEqual(q.reserve(recipient, source), allowed);
  }
  assert.deepEqual(q.check(recipient, source), { error: 'mail-email-hour', retryAfterSeconds: 3360 });
  time = start + hour - 1;
  assert.deepEqual(q.reserve(recipient, source), { error: 'mail-email-hour', retryAfterSeconds: 1 });
  time++;
  assert.deepEqual(q.reserve(recipient, source), allowed);
  time += 60_000;
  assert.deepEqual(q.reserve(recipient, source), allowed);
});

test('one source budget spans recipients, equivalent IP spellings and the UTC midnight boundary', async t => {
  const f = await fixture(t);
  let time = Date.parse('2028-02-29T23:59:59Z');
  const q = f.connect(() => time);
  for (let i = 0; i < 20; i++) assert.deepEqual(q.reserve('a' + i + '@example.test', source), allowed);
  time += 1000;
  assert.deepEqual(q.reserve(recipient, '::ffff:192.0.2.1'), { error: 'mail-ip-hour', retryAfterSeconds: 3599 });
  assert.deepEqual(q.reserve(recipient, '2001:db8::1'), allowed);
  const strict = f.connect(() => time, { ipHourlyLimit: 1 });
  assert.deepEqual(strict.check('another@example.test', '2001:0db8:0:0:0:0:0:1'), { error: 'mail-ip-hour', retryAfterSeconds: 3600 });
  assert.deepEqual(strict.reserve('new@example.test'), allowed);
  assert.deepEqual(strict.check('other@example.test', null), { error: 'mail-ip-hour', retryAfterSeconds: 3600 });
  time += hour - 1000;
  assert.deepEqual(q.reserve('b@example.test', source), allowed);
});

test('UTC daily and monthly costs persist after rolling events expire, including leap day', async t => {
  const f = await fixture(t);
  const limits = { dailyLimit: 2, monthlyLimit: 3 };
  let time = start;
  const q = f.connect(() => time, limits);
  assert.deepEqual(q.reserve(recipient, source), allowed);
  assert.deepEqual(q.reserve('b@example.test', source), allowed);
  time += 2 * hour;
  assert.deepEqual(q.reserve('c@example.test', source), { error: 'mail-day', retryAfterSeconds: 36_000 });
  const db = new DatabaseSync(f.filename, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('SELECT count(*) AS n FROM latex_mail_attempts').get().n, 0);
  } finally { db.close(); }
  f.disconnect(q);
  const next = f.connect(() => time, limits);
  time = Date.parse('2028-02-29T00:00:00Z');
  assert.deepEqual(next.reserve(recipient, source), allowed);
  assert.deepEqual(next.check('d@example.test', source), { error: 'mail-month', retryAfterSeconds: 86_400 });
  time = Date.parse('2028-02-29T23:59:59.999Z');
  assert.deepEqual(next.reserve('d@example.test', source), { error: 'mail-month', retryAfterSeconds: 1 });
  time++;
  assert.deepEqual(next.reserve(recipient, source), allowed);
});

test('a long configured cooldown survives expiry of the rolling hour and a clock rollback', async t => {
  const f = await fixture(t);
  let time = start;
  const q = f.connect(() => time, { cooldownSeconds: 7200 });
  assert.deepEqual(q.reserve(recipient, source), { mailCooldownSeconds: 7200 });
  time -= 1000;
  assert.deepEqual(q.check(recipient, source), { error: 'mail-cooldown', retryAfterSeconds: 7201 });
  time = start + hour;
  assert.deepEqual(q.reserve(recipient, source), { error: 'mail-cooldown', retryAfterSeconds: 3600 });
  time += hour;
  assert.deepEqual(q.reserve(recipient, source), { mailCooldownSeconds: 7200 });
});

test('independent senders competing for the last daily admission cannot both reserve it', async t => {
  const { filename } = await fixture(t);
  const module = new URL('../../scripts/latex-mail-quota.mjs', import.meta.url).href;
  const script = `
    import { createMailQuota } from ${JSON.stringify(module)};
    process.stdout.write('ready\\n');
    for await (const _ of process.stdin) {}
    const quota = createMailQuota({ filename: process.argv[1], now: () => ${start}, limits: { dailyLimit: 1 } });
    try { console.log(JSON.stringify(quota.reserve(process.argv[2], '192.0.2.2'))); }
    finally { quota.close(); }
  `;
  const run = promisify(execFile);
  const senders = Array.from({ length: 6 }, (_, i) => run(process.execPath,
    ['--input-type=module', '-e', script, filename, 'author' + i + '@example.test'], { timeout: 15_000 }));
  // Start every process before any attempts to initialize the shared WAL file.
  try {
    await Promise.all(senders.map(sender => Promise.race([once(sender.child.stdout, 'data'), sender])));
  } finally {
    for (const sender of senders) sender.child.stdin.end();
  }
  const results = (await Promise.all(senders)).map(({ stdout }) => JSON.parse(stdout.split('\n')[1]));
  assert.deepEqual(results.filter(result => !result.error), [allowed]);
  assert.deepEqual(results.filter(result => result.error), Array(5).fill({ error: 'mail-day', retryAfterSeconds: 43_200 }));
});

test('invitation quota follows a sender across restarts, networks and UTC days without reducing sign-in capacity', async t => {
  const store = await fixture(t);
  let now = start;
  const limits = { ipHourlyLimit: 1, inviterDailyLimit: 1 };
  const initial = store.connect(() => now, limits);
  assert.deepEqual(initial.reserve(recipient, '2001:db8::1', 'demo-author'), allowed);
  assert.deepEqual(initial.reserve('next@example.test', '2001:db8::2', 'different-author'),
    { error: 'mail-ip-hour', retryAfterSeconds: 3600 });
  store.disconnect(initial);
  now += 16 * hour;
  const quota = store.connect(() => now, limits);
  assert.deepEqual(quota.reserve('next@example.test', source, 'demo-author'),
    { error: 'mail-inviter-day', retryAfterSeconds: 8 * 3600 });
  assert.deepEqual(quota.reserve('next@example.test', source), allowed);
  assert.deepEqual(quota.reserve('different@example.test', '192.0.2.3', 'different-author'), allowed);
  now += 8 * hour;
  assert.deepEqual(quota.reserve(recipient, source, 'demo-author'), allowed);
});
