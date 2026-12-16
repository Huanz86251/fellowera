import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createLatexAccountBackup, restoreLatexAccountBackup, verifyLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { processDueAccountClosures } from '../../scripts/latex-account-closure-maintenance.mjs';
import { withdrawalWindow } from '../../scripts/latex-account-closure.mjs';
import { enrollAccountDispositions, reconcileInterruptedDispositions } from '../../scripts/latex-account-dispositions.mjs';
import { rehearseManagedLatexWriterRecovery } from '../../scripts/latex-account-managed-recovery-rehearsal.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { runWithLatexAccountWriter } from '../../scripts/latex-account-writer-lease.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const held = { code: 'account-disposition-held' };
const source = 'An original manuscript.';
const paper = 'disposition-paper';

function login(sessions, subject) {
  const { token, state } = sessions.createLogin('en');
  sessions.claimLogin(token, state);
  const signed = sessions.completeLogin(token, { issuer: 'https://accounts.google.com', subject }, { state });
  return { token: signed, actor: sessions.principal(signed) };
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'latex-disposition-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, 'accounts.sqlite');
  const keyFile = join(dir, 'key');
  const dispositionLedger = join(dir, 'independent.sqlite');
  const policy = { dispositionLedger };
  const now = () => Date.UTC(2026, 11, 12);
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  const backup = async name => {
    const options = { keyFile, archive: join(dir, name + '.encrypted') };
    await createLatexAccountBackup({ database, ...options });
    return options;
  };
  const sessions = openLatexAccountSessions(database, now);
  const store = openLatexCloudStore(database, { now });
  const doc = new Y.Doc();
  const a = login(sessions, 'author');
  const b = login(sessions, 'recipient');
  try {
    putProject(doc, { title: paper, main: 'main.tex', files: { 'main.tex': source } });
    const { receipt } = store.provisionProject({ projectId: paper, ownerId: a.actor.accountId, title: paper,
      members: [{ ...b.actor, role: 'editor' }], payload: Y.encodeStateAsUpdate(doc) });
    doc.getMap('files').get('main.tex').insert(0, 'Unpublished work. ');
    store.saveWorkingDraft(a.actor, paper, receipt, undefined, () => Y.encodeStateAsUpdate(doc));
  } finally { doc.destroy(); store.close(); sessions.close(); }
  const legacy = await backup('legacy');
  const db = new DatabaseSync(database);
  try {
    db.exec('BEGIN IMMEDIATE');
    enrollAccountDispositions(db, dispositionLedger);
    db.exec('COMMIT');
  } finally { db.close(); }
  const write = run => runWithLatexAccountWriter(database, run, policy);
  const refuse = async (options, config = policy) => {
    const target = join(dir, randomUUID());
    assert.equal((await verifyLatexAccountBackup(options)).command, 'verify');
    await assert.rejects(restoreLatexAccountBackup({ ...options, ...config, database: target }), held);
    for (const suffix of ['', '-wal', '-shm', '-journal', '.writer-lease']) assert.equal(existsSync(target + suffix), false);
  };
  const request = (s, token) => {
    const result = s.requestAccountClosure(token, s.accountOnboarding(token).checkpointOwner, randomUUID(), () => {});
    assert.ok(result.requestId, result.error);
    return result.requestId;
  };
  return { dir, database, policy, now, legacy, a, b, backup, write, refuse, request };
}

test('an authenticated pre-transfer copy cannot reinstate the previous owner, a withdrawal or a finalized identity', async t => {
  const f = await fixture(t);
  const { a, b, policy, now } = f;
  const before = await f.backup('before');
  await f.refuse(f.legacy);
  await f.refuse(before, {});
  await f.refuse(before, { dispositionLedger: join(f.dir, 'absent') });
  const dormant = join(f.dir, 'previously-verified.sqlite');
  await restoreLatexAccountBackup({ ...before, ...policy, database: dormant });
  assert.throws(() => openLatexAccountSessions(dormant, now), { code: 'account-writer-lease-required' });
  await assert.rejects(runWithLatexAccountWriter(dormant, assert.fail), held);
  let first, resumed, finalRequest;
  const withSessions = action => f.write((db, writerLease) => {
    const sessions = openLatexAccountSessions(db, now, { writerLease });
    try { action(sessions); } finally { sessions.close(); }
  });
  await f.write(async (db, writerLease) => {
    await f.refuse(before);
    const sessions = openLatexAccountSessions(db, now, { writerLease });
    const store = openLatexCloudStore(db, { now, writerLease });
    try {
      assert.deepEqual(sessions.principal(a.token), a.actor);
      const step = (actor, input) => store.projectTransfer(actor, paper, input, () => true);
      const { removalId: memberId } = store.listProjectSharing(a.actor, paper).members.find(row => row.role === 'editor');
      const { fingerprint } = step(a.actor, { action: 'preview', memberId });
      const { id } = step(a.actor, { action: 'offer', memberId, fingerprint });
      assert.equal(step(b.actor, { action: 'accept', id, fingerprint }).state, 'accepted');
      assert.throws(() => processDueAccountClosures(db, writerLease, now() + withdrawalWindow), held);
    } finally { store.close(); sessions.close(); }
  });
  // Each change alone must invalidate the previous capture, even when every
  // decision arrived at the same millisecond and no new head was saved.
  await f.refuse(before);
  await assert.rejects(runWithLatexAccountWriter(dormant, assert.fail, policy), held);
  const transferred = await f.backup('transferred');
  await withSessions(s => { first = f.request(s, a.token); });
  await f.refuse(transferred);
  const pending = await f.backup('pending');
  await withSessions(s => {
    resumed = s.withdrawAccountClosure(login(s, 'author').token.closureToken, first);
  });
  await f.refuse(pending);
  const withdrawn = await f.backup('withdrawn');
  await withSessions(s => { finalRequest = f.request(s, resumed.token); });
  await f.refuse(withdrawn);
  const grace = await f.backup('grace');
  await restoreLatexAccountBackup({ ...grace, ...policy, database: join(f.dir, 'pending.sqlite') });
  await f.write((db, lease) => {
    const at = now() + withdrawalWindow;
    assert.deepEqual(processDueAccountClosures(db, lease, at - 1), { results: [], next: null });
    const { results } = processDueAccountClosures(db, lease, at);
    assert.equal(results.length, 1);
    assert.equal(results[0].requestId, finalRequest);
    assert.equal(results[0].finalizedAt, at);
    assert.deepEqual(processDueAccountClosures(db, lease, at), { results: [], next: null });
  });
  await f.refuse(grace);
  const current = await f.backup('finalized');
  const target = join(f.dir, 'finalized.sqlite');
  await restoreLatexAccountBackup({ ...current, ...policy, database: target });
  const restored = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(restored.prepare('SELECT owner_id FROM latex_projects').get().owner_id, b.actor.accountId);
    for (const table of ['latex_snapshots', 'latex_working_drafts']) {
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, restored.prepare('SELECT payload FROM ' + table).get().payload);
        assert.equal(doc.getMap('files').get('main.tex').toString(), table === 'latex_snapshots' ? source : 'Unpublished work. ' + source);
      } finally { doc.destroy(); }
    }
    assert.equal(restored.prepare('SELECT 1 FROM latex_account_sessions').get(), undefined);
    assert.equal(restored.prepare('SELECT 1 FROM latex_project_members WHERE account_id = ?').get(a.actor.accountId), undefined);
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { restored.close(); }
});

test('only an approved capture of the same stopped writer can reconcile an interrupted disposition sweep', async t => {
  const f = await fixture(t);
  const copy = await f.backup('before');
  let beforeRequest;
  await assert.rejects(f.write(async (db, writerLease) => {
    beforeRequest = await f.backup('before-request');
    const s = openLatexAccountSessions(db, f.now, { writerLease });
    try { f.request(s, f.b.token); } finally { s.close(); }
    throw new Error('fixture stop');
  }), /fixture stop/);
  await f.refuse(copy);
  await assert.rejects(f.write(assert.fail), held);
  const current = await f.backup('after-request');
  const reconcile = async options => reconcileInterruptedDispositions({
    database: f.database, ...f.policy, ...options, expectedArchive: (await verifyLatexAccountBackup(options)).archive,
  });
  await assert.rejects(reconcile(beforeRequest), held);
  await assert.rejects(f.write(assert.fail), held);
  await assert.rejects(reconcileInterruptedDispositions({ database: f.database, ...f.policy, ...current }), TypeError);
  const receipt = await reconcile(current);
  assert.equal(receipt.status, 'reconciled');
  assert.equal(receipt.epoch, 1);
  await assert.rejects(reconcile(current), held);
  await f.refuse(beforeRequest);
  const restore = { ...current, database: f.database, expectedArchive: (await verifyLatexAccountBackup(current)).archive };
  const service = { siteOrigin: 'https://papers.example.test', apiOrigin: 'https://services.example.test',
    identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } };
  await assert.rejects(rehearseManagedLatexWriterRecovery({ ...restore, restoreDatabase: join(f.dir, 'omitted.db') },
    service, assert.fail), held);
  const observation = await rehearseManagedLatexWriterRecovery({
    ...restore, ...f.policy, restoreDatabase: join(f.dir, 'isolated.db'),
  }, service, async ({ baseUrl, siteOrigin }) => {
    const headers = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + f.a.token };
    const session = await fetch(baseUrl + '/api/latex/auth/session', { headers });
    assert.deepEqual(await session.json(), { signedIn: false });
    const catalog = await fetch(baseUrl + '/api/latex/projects', { headers });
    return catalog.status;
  });
  assert.equal(observation.status, 'rehearsed-held');
  assert.equal(observation.result, 401);
  await f.write((db, writerLease) => {
    const s = openLatexAccountSessions(db, f.now, { writerLease });
    try {
      assert.equal(s.principal(f.b.token), null);
      assert.ok(login(s, 'recipient').token.closureToken);
      assert.deepEqual(s.principal(f.a.token), f.a.actor);
    } finally { s.close(); }
  });
});

test('a held applicant does not starve the next page at the same deadline', async t => {
  const f = await fixture(t);
  await f.write((db, writerLease) => {
    const s = openLatexAccountSessions(db, f.now, { writerLease });
    const store = openLatexCloudStore(db, { now: f.now, writerLease });
    let first, second;
    try {
      const holder = login(s, 'holder');
      first = f.request(s, holder.token);
      second = f.request(s, login(s, 'second').token);
      const doc = new Y.Doc();
      try {
        putProject(doc, { title: paper, main: 'main.tex', files: { 'main.tex': source } });
        store.provisionProject({ projectId: 'late-ownership', ownerId: holder.actor.accountId,
          members: [], title: paper, payload: Y.encodeStateAsUpdate(doc) });
      } finally { doc.destroy(); }
    } finally { store.close(); s.close(); }
    const at = f.now() + withdrawalWindow;
    const a = processDueAccountClosures(db, writerLease, at, { limit: 1 });
    assert.deepEqual(a.results, [{ requestId: first, held: 'owned-projects' }]);
    assert.ok(a.next);
    const b = processDueAccountClosures(db, writerLease, at, { limit: 1, after: a.next });
    assert.equal(b.results[0].requestId, second);
    assert.equal(b.results[0].finalizedAt, at);
    assert.equal(b.next, null);
    assert.deepEqual(processDueAccountClosures(db, writerLease, at).results, a.results);
  });
});

test('a replacement copy of the previous clean ledger cannot admit a parallel writer', async t => {
  const f = await fixture(t);
  const backup = await f.backup('copy');
  const sibling = join(f.dir, 'sibling.sqlite');
  await restoreLatexAccountBackup({ ...backup, ...f.policy, database: sibling });
  const replacement = join(f.dir, 'replacement.sqlite');
  copyFileSync(f.policy.dispositionLedger, replacement);
  let checked = false;
  await assert.rejects(f.write(async () => {
    renameSync(replacement, f.policy.dispositionLedger);
    await assert.rejects(runWithLatexAccountWriter(sibling, assert.fail, f.policy), held);
    checked = true;
  }), held);
  assert.equal(checked, true);
});
