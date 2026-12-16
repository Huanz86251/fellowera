import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createLatexAccountBackup, restoreLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { finalizeAccountClosure } from '../../scripts/latex-account-closure-finalize.mjs';
import { hashAccountPassword, verifyAccountPassword } from '../../scripts/latex-account-password.mjs';
import { accountSessionDigest, accountToken, openLatexAccountSessions, resolveLatexPilotAccount } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const minute = 60_000;
const day = 24 * 60 * minute;
const issuer = 'https://accounts.google.com';
const email = 'author@closure.example.test';
const author = { issuer, subject: 'author', displayName: 'Original author' };
const peer = { issuer, subject: 'peer', displayName: 'Other author' };
const skipFlush = () => {};

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-closure-session-'));
  const path = join(directory, 'accounts.sqlite');
  let at = Date.UTC(2026, 11, 12);
  const now = () => at;
  let sessions = openLatexAccountSessions(path, now);
  const store = openLatexCloudStore(path, { now });
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    store.close();
    sessions.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function begin(previous, options) {
    const { token, state } = sessions.createLogin('en', previous, undefined, options);
    assert.ok(sessions.claimLogin(token, state, previous));
    return (identity, other = {}) => sessions.completeLogin(token, identity, { state, previous, ...other });
  }
  function challenge(address = email, purpose = 'sign-in', token) {
    const mail = sessions.startEmail({ email: address, purpose, token });
    assert.ok(mail.token, mail.error);
    return { emailToken: mail.token, code: mail.code, purpose, token };
  }
  function provision(ownerId) {
    const doc = new Y.Doc();
    try {
      putProject(doc, { title: 'Paper', main: 'paper.tex', files: { 'paper.tex': 'A retained paper.' } });
      store.provisionProject({ projectId: 'paper', ownerId, members: [], title: 'Paper', payload: Y.encodeStateAsUpdate(doc) });
    } finally { doc.destroy(); }
  }
  return {
    path, db, now, store, begin, challenge, provision, login: (identity = author) => begin()(identity),
    advance(ms) { at += ms; },
    get sessions() { return sessions; },
    restart() { sessions.close(); sessions = openLatexAccountSessions(path, now); },
    finalize(requestId) {
      db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
      try {
        const result = finalizeAccountClosure(db, requestId, now());
        assert.equal(result?.requestId, requestId);
        assert.equal(result.finalizedAt, now());
        db.exec('COMMIT');
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    },
    request(token, flush = skipFlush, operationId = randomUUID()) {
      return sessions.requestAccountClosure(token, sessions.accountOnboarding(token).checkpointOwner, operationId, flush);
    },
  };
}

test('closure rechecks the same recent login, every device and ownership after the room flush', t => {
  const f = fixture(t);
  const s = f.sessions;
  const token = f.login();
  const user = s.principal(token);
  assert.deepEqual(s.requestAccountClosure(token, 'wrong', randomUUID(), assert.fail), { error: 'review-session-changed' });
  assert.deepEqual(f.request(token, skipFlush, 'invalid'), { error: 'account-closure-input' });
  assert.throws(() => f.request(token, () => { throw new Error('draft unavailable'); }), /draft unavailable/u);
  assert.deepEqual(f.request(token, () => f.login()), { error: 'account-devices-changed' });
  assert.deepEqual(f.request(token, () => f.advance(10 * minute)), { error: 'account-reauthenticate' });
  assert.deepEqual(f.request(token, assert.fail), { error: 'account-reauthenticate' });
  const fresh = f.login();
  assert.deepEqual(f.request(fresh, () => f.provision(user.accountId)), { error: 'owned-projects' });
  assert.deepEqual(s.principal(token), user);
  assert.deepEqual(s.principal(fresh), user);
  assert.equal(f.db.prepare('SELECT owner_id FROM latex_projects').get().owner_id, user.accountId);
  assert.equal(f.db.prepare('SELECT 1 FROM latex_account_closure_requests').get(), undefined);
});

test('all device scopes, pilot access, bound callbacks and mailbox proofs retire together or roll back together', t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const identity = { ...author, verifiedEmail: email, authoritativeEmail: true };
  const original = f.login(identity);
  const admitted = s.bindBrowserToken(original);
  f.advance(day);
  const rotated = s.refreshBrowserToken(original);
  const recent = f.login(identity);
  const current = s.bindBrowserToken(recent);
  const other = f.login(peer);
  const before = s.principal(original);
  const independent = s.principal(other);
  const { pilotCode } = s.pilotAccountCode(rotated);
  assert.deepEqual(resolveLatexPilotAccount(f.path, pilotCode, f.now), before);
  const attached = f.begin(rotated);
  const anonymous = f.begin();
  const unrelated = f.begin(other);
  const reset = f.challenge(email, 'reset-password');
  const link = f.challenge('link@closure.example.test', 'link-email', current);
  const otherLink = f.challenge('peer@closure.example.test', 'link-email', other);
  const scopes = db.prepare('SELECT scope_hash FROM latex_account_live_sessions WHERE account_id = ?').all(before.accountId);
  const expected = new Set([accountSessionDigest(admitted), accountSessionDigest(current)]);
  const flush = hashes => {
    assert.deepEqual(hashes, expected);
    assert.deepEqual(s.principal(current), before);
  };
  db.exec(`CREATE TRIGGER fail_retirement AFTER DELETE ON latex_account_sessions
    BEGIN SELECT RAISE(ABORT, 'retirement interrupted'); END`);
  assert.throws(() => f.request(current, flush), /retirement interrupted/u);
  assert.deepEqual(s.principal(rotated), before);
  assert.ok(s.emailVerificationPreview(reset));
  assert.ok(s.emailVerificationPreview(link));
  assert.equal(db.prepare('SELECT 1 FROM latex_account_closure_requests').get(), undefined);
  db.exec('DROP TRIGGER fail_retirement');
  const receipt = f.request(current, flush);
  assert.deepEqual(receipt.revoked, expected);
  assert.equal(receipt.requestedAt, new Date(f.now()).toISOString());
  assert.equal(receipt.withdrawUntil, new Date(f.now() + 7 * day).toISOString());
  for (const token of [original, admitted, rotated, recent, current]) {
    assert.equal(s.principal(token), null);
    assert.equal(s.invitationPrincipal(token), null);
    assert.equal(s.pilotAccountCode(token), null);
  }
  for (const { scope_hash } of scopes) {
    assert.equal(db.prepare('SELECT 1 FROM latex_account_revocation_tokens WHERE scope_hash = ?').get(scope_hash), undefined);
  }
  assert.equal(s.refreshBrowserToken(rotated), null);
  assert.throws(() => resolveLatexPilotAccount(f.path, pilotCode, f.now), { code: 'invalid-pilot-code' });
  assert.equal(attached(identity), null);
  assert.deepEqual(anonymous(identity), { error: 'account-session-changed' });
  assert.deepEqual(s.verifyEmail(reset), { error: 'email-code-unavailable' });
  assert.equal(s.emailStatus(null, link.emailToken), null);
  assert.deepEqual(s.startEmail({ email, purpose: 'sign-in' }), { error: 'email-code-rate', retryAfterSeconds: 60 });
  assert.ok(s.emailVerificationPreview(otherLink));
  assert.deepEqual(s.principal(other), independent);
  assert.deepEqual(s.principal(unrelated(peer)), independent);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a normal Google sign-in proves only the exact pending request, with no implicit profile or access changes', t => {
  const f = fixture(t);
  const token = f.login();
  const account = f.sessions.principal(token);
  const id = randomUUID();
  const { revoked, ...receipt } = f.request(token, skipFlush, id);
  assert.equal(revoked.size, 1);
  assert.deepEqual(f.request(token, assert.fail, id), { error: 'sign-in-required' });
  const lost = f.login();
  f.restart();
  const s = f.sessions;
  assert.equal(s.accountClosure(lost.closureToken), null);
  const proof = f.login({ ...author, displayName: 'Changed during closure' });
  assert.ok(accountToken(proof.closureToken));
  assert.deepEqual(proof.closure, receipt);
  assert.deepEqual(s.accountClosure(proof.closureToken), { ...receipt, displayName: author.displayName, verifiedEmail: null });
  assert.equal(s.principal(proof.closureToken), null);
  assert.equal(s.accountClosure(token), null);
  assert.equal(s.accountClosure(receipt.requestId), null);
  assert.deepEqual(s.withdrawAccountClosure(proof.closureToken, randomUUID()), { error: 'account-closure-proof' });
  s.discardAccountClosureProof(proof.closureToken);
  assert.equal(s.accountClosure(proof.closureToken), null);
  const expired = f.login();
  f.advance(10 * minute);
  assert.equal(s.accountClosure(expired.closureToken), null);
  assert.deepEqual(s.withdrawAccountClosure(expired.closureToken, receipt.requestId), { error: 'account-closure-proof' });
  const first = f.login();
  const second = f.login();
  const stale = f.begin();
  const resumed = s.withdrawAccountClosure(first.closureToken, receipt.requestId, 'Firefox/121');
  assert.deepEqual(s.principal(resumed.token), account);
  assert.equal(s.accountProfile(resumed.token).displayName, author.displayName);
  assert.equal(s.listDevices(resumed.token).devices.length, 1);
  assert.equal(s.principal(token), null);
  assert.deepEqual(stale(author), { error: 'account-session-changed' });
  for (const previous of [first, second]) {
    assert.equal(s.accountClosure(previous.closureToken), null);
    assert.deepEqual(s.withdrawAccountClosure(previous.closureToken, receipt.requestId), { error: 'account-closure-proof' });
  }
  assert.deepEqual(f.request(resumed.token, skipFlush, id), { error: 'account-closure-input' });
  const next = f.request(resumed.token);
  assert.notEqual(next.requestId, receipt.requestId);
  assert.deepEqual(s.withdrawAccountClosure(first.closureToken, next.requestId), { error: 'account-closure-proof' });
  assert.equal(f.login().closure.requestId, next.requestId);
});

test('only a fresh sign-in code can prove a mailbox account, without registering or linking a new identity', async t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const { token } = s.verifyEmail(f.challenge());
  const account = s.principal(token);
  const other = f.login(peer);
  const otherAccount = s.principal(other);
  f.advance(minute);
  const stale = f.challenge();
  const receipt = f.request(token);
  assert.deepEqual(s.verifyEmail(stale), { error: 'email-code-unavailable' });
  const google = { ...author, verifiedEmail: email, authoritativeEmail: true };
  assert.deepEqual(f.login(google), { error: 'account-closure-pending' });
  assert.equal(db.prepare('SELECT 1 FROM latex_account_google_links').get(), undefined);
  f.advance(minute);
  assert.deepEqual(s.verifyEmail(f.challenge(email, 'sign-in', other)), { error: 'account-closure-pending' });
  assert.deepEqual(s.principal(other), otherAccount);
  f.advance(minute);
  const register = f.challenge(email, 'register-password');
  assert.deepEqual(s.verifyEmail({ ...register, credential: await hashAccountPassword(randomUUID()) }), { error: 'account-closure-pending' });
  assert.equal(db.prepare('SELECT 1 FROM latex_account_passwords').get(), undefined);
  f.advance(minute);
  const fresh = f.challenge();
  const proof = s.verifyEmail(fresh);
  assert.equal(proof.token, undefined);
  assert.equal(s.accountClosure(proof.closureToken).verifiedEmail, email);
  assert.deepEqual(s.verifyEmail(fresh), { error: 'email-code-unavailable' });
  const resumed = s.withdrawAccountClosure(proof.closureToken, receipt.requestId);
  assert.deepEqual(s.principal(resumed.token), account);
  assert.equal(s.accountProfile(resumed.token).googleLinked, false);
  assert.equal(s.principal(token), null);
});

test('linked Google and password logins preserve the credential and stop stale callbacks, invitations and resets', async t => {
  const f = fixture(t);
  const { sessions: s, store } = f;
  const password = randomUUID();
  const registration = f.challenge(email, 'register-password');
  const { token } = s.verifyEmail({ ...registration, credential: await hashAccountPassword(password) });
  const account = s.principal(token);
  const google = { ...author, verifiedEmail: email, authoritativeEmail: true };
  const linked = f.begin(token, { linkGoogle: true })(google);
  assert.deepEqual(s.principal(linked), account);
  const other = f.login(peer);
  const owner = s.principal(other);
  f.provision(owner.accountId);
  const invitation = store.createProjectInvitation(owner, 'paper', randomUUID(), { email, role: 'viewer' });
  const passwordLogin = () => ({ email, credential: s.reservePasswordAttempt(email).credential });
  const stale = passwordLogin();
  const receipt = f.request(linked);
  assert.deepEqual(s.signInPassword(stale), { error: 'account-session-changed' });
  assert.deepEqual(f.begin(undefined, { invitationToken: invitation.token })(google), { error: 'account-closure-pending' });
  assert.deepEqual(f.begin(other)(google, { previous: undefined }), { error: 'account-closure-pending' });
  assert.deepEqual(f.begin()(google, { existingAccountOnly: true }), { error: 'account-closure-pending' });
  assert.deepEqual(s.signInPassword({ ...passwordLogin(), token: other }), { error: 'account-closure-pending' });
  assert.deepEqual(s.principal(other), owner);
  f.advance(minute);
  const reset = f.challenge(email, 'reset-password');
  assert.deepEqual(s.verifyEmail({ ...reset, credential: await hashAccountPassword(randomUUID()) }), { error: 'account-closure-pending' });
  f.advance(minute);
  const suspended = f.challenge(email, 'reset-password');
  const passwordProof = passwordLogin();
  assert.ok(await verifyAccountPassword(password, passwordProof.credential));
  const proof = s.signInPassword(passwordProof);
  assert.ok(accountToken(proof.closureToken));
  const googleProof = f.login(google);
  assert.deepEqual(googleProof.closure, proof.closure);
  assert.equal(s.principal(proof.closureToken), null);
  assert.deepEqual(s.principal(s.withdrawAccountClosure(proof.closureToken, receipt.requestId).token), account);
  assert.deepEqual(s.signInPassword(passwordProof), { error: 'account-session-changed' });
  assert.equal(s.accountClosure(googleProof.closureToken), null);
  assert.deepEqual(s.verifyEmail(suspended), { error: 'email-code-unavailable' });
  const fresh = passwordLogin();
  assert.ok(await verifyAccountPassword(password, fresh.credential));
  assert.deepEqual(s.principal(s.signInPassword(fresh)), account);
  assert.deepEqual(s.principal(f.login(google)), account);
  assert.equal(s.principal(linked), null);
  assert.deepEqual(s.principal(other), owner);
});

test('the last millisecond permits withdrawal, the deadline leaves the account locked without deleting it', t => {
  const f = fixture(t);
  const s = f.sessions;
  const first = f.login();
  const second = f.login(peer);
  const user = s.principal(first);
  const other = s.principal(second);
  const one = f.request(first);
  const two = f.request(second);
  f.advance(7 * day - 1);
  const proof = f.login();
  const otherProof = f.login(peer);
  assert.deepEqual(s.withdrawAccountClosure(otherProof.closureToken, one.requestId), { error: 'account-closure-proof' });
  assert.deepEqual(s.principal(s.withdrawAccountClosure(proof.closureToken, one.requestId).token), user);
  assert.equal(s.accountClosure(otherProof.closureToken).requestId, two.requestId);
  f.advance(1);
  assert.equal(s.accountClosure(otherProof.closureToken), null);
  assert.deepEqual(s.withdrawAccountClosure(otherProof.closureToken, two.requestId), { error: 'account-closure-expired' });
  assert.deepEqual(f.login(peer), { error: 'account-closure-expired' });
  f.restart();
  f.advance(day);
  assert.deepEqual(f.login(peer), { error: 'account-closure-expired' });
  assert.equal(f.sessions.displayName(other), peer.displayName);
  assert.deepEqual(f.sessions.principal(f.login()), user);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a pending request migrates with open Google logins and retires only the matching callbacks across restarts', t => {
  const f = fixture(t);
  const { db } = f;
  const original = f.login();
  const closed = f.sessions.principal(original);
  const other = f.sessions.principal(f.login(peer));
  const receipt = f.request(original);
  f.advance(7 * day - 1);
  const returning = f.begin();
  const independent = f.begin();
  const newcomer = f.begin();
  const { token, state } = f.sessions.createLogin('en');
  // Reopen the withdrawal-only schema with a mixture of claimed and unclaimed flows.
  db.exec(`DROP INDEX latex_account_closure_due; DROP TABLE latex_account_login_retirements;
    ALTER TABLE latex_account_closure_requests DROP COLUMN finalized_at`);
  f.restart();
  assert.deepEqual(f.login().closure, { requestId: receipt.requestId, requestedAt: receipt.requestedAt,
    withdrawUntil: receipt.withdrawUntil });
  f.advance(1);
  f.finalize(receipt.requestId);
  f.restart();
  const s = f.sessions;
  assert.deepEqual(s.principal(independent(peer)), other);
  const third = s.principal(newcomer({ ...peer, subject: 'newcomer' }));
  assert.ok(third && third.accountId !== other.accountId && third.accountId !== closed.accountId);
  assert.ok(s.claimLogin(token, state));
  assert.deepEqual(s.completeLogin(token, author, { state }), { error: 'account-session-changed' });
  const fresh = s.principal(f.login({ ...author, displayName: 'New author' }));
  assert.notEqual(fresh.accountId, closed.accountId);
  assert.deepEqual(returning(author), { error: 'account-session-changed' });
  assert.equal(s.displayName(fresh), 'New author');
  assert.equal(db.prepare('SELECT 1 FROM latex_account_login_retirements').get(), undefined);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a new mailbox registration cannot inherit the former linked Google login, open email code or withdrawal proof', t => {
  const f = fixture(t);
  const s = f.sessions;
  const { token } = s.verifyEmail(f.challenge());
  const old = s.principal(token);
  const google = { ...author, verifiedEmail: email, authoritativeEmail: true };
  const linked = f.begin(token, { linkGoogle: true })(google);
  assert.deepEqual(s.principal(linked), old);
  const { requestId } = f.request(linked);
  f.advance(7 * day - minute);
  const code = f.challenge();
  assert.ok(s.emailVerificationPreview(code));
  f.advance(minute - 1);
  const { closureToken } = f.login(google);
  assert.equal(s.accountClosure(closureToken).requestId, requestId);
  f.advance(1);
  // Both old callbacks and the fresh registration start at the same clock reading.
  const bySubject = f.begin();
  const byAddress = f.begin();
  f.finalize(requestId);
  const fresh = s.verifyEmail(f.challenge());
  const current = s.principal(fresh.token);
  assert.notEqual(current.accountId, old.accountId);
  assert.deepEqual(s.verifyEmail(code), { error: 'email-code-unavailable' });
  assert.deepEqual(s.withdrawAccountClosure(closureToken, requestId), { error: 'account-closure-proof' });
  assert.deepEqual(bySubject(author), { error: 'account-session-changed' });
  assert.deepEqual(byAddress({ ...google, subject: 'another', verifiedEmail: email.toUpperCase() }),
    { error: 'account-session-changed' });
  assert.equal(s.accountProfile(fresh.token).googleLinked, false);
  assert.deepEqual(s.principal(f.login(google)), current);
  assert.equal(s.accountProfile(fresh.token).googleLinked, true);
});

test('a restored pending request requires another proof and confirmation does not extend the interactive login window', async t => {
  const f = fixture(t);
  const original = f.login();
  const user = f.sessions.principal(original);
  const { requestId, withdrawUntil } = f.request(original);
  const old = f.login();
  const archive = f.path + '.backup';
  const keyFile = f.path + '.key';
  const database = f.path + '.restored';
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  await createLatexAccountBackup({ database: f.path, archive, keyFile });
  await restoreLatexAccountBackup({ database, archive, keyFile });
  const restored = openLatexAccountSessions(database, f.now);
  try {
    assert.equal(restored.principal(original), null);
    assert.equal(restored.accountClosure(old.closureToken), null);
    const { token, state } = restored.createLogin('en');
    assert.ok(restored.claimLogin(token, state));
    const fresh = restored.completeLogin(token, author, { state });
    assert.equal(fresh.closure.withdrawUntil, withdrawUntil);
    assert.equal(fresh.closure.requestId, requestId);
    f.advance(10 * minute - 1);
    const resumed = restored.withdrawAccountClosure(fresh.closureToken, requestId);
    assert.deepEqual(restored.principal(resumed.token), user);
    assert.equal(restored.accountProfile(resumed.token).recentAuthentication, true);
    f.advance(1);
    assert.equal(restored.accountProfile(resumed.token).recentAuthentication, false);
  } finally { restored.close(); }
});
