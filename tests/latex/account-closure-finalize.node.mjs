import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { finalizeAccountClosure } from '../../scripts/latex-account-closure-finalize.mjs';
import { accountClosureSchema } from '../../scripts/latex-account-closure.mjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { hashAccountPassword } from '../../scripts/latex-account-password.mjs';
import { latexPrivateCreationSchema } from '../../scripts/latex-account-private-creation.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const email = 'author@closure.example.test';
const googleEmail = 'provider@closure.example.test';
const author = { issuer: 'https://accounts.google.com', subject: 'closing', displayName: 'Original author' };
const peer = { ...author, subject: 'peer', displayName: 'Other author' };
const quote = 'Saved source.';

function fixture(t, { commenterInvitationsEnabled = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-closure-finalize-'));
  const path = join(directory, 'accounts.sqlite');
  let time = Date.UTC(2026, 11, 12);
  const now = () => time;
  if (commenterInvitationsEnabled) {
    openLatexCloudStore(path, { now }).close();
    migrateLatexCommenterRoleSchema(path);
  }
  const sessions = openLatexAccountSessions(path, now, { commenterInvitationsEnabled });
  const store = openLatexCloudStore(path, { now, commenterInvitationsEnabled });
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  t.after(() => {
    db.close();
    store.close();
    sessions.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function begin(previous, options) {
    const { token, state } = sessions.createLogin('en', previous, undefined, options);
    assert.ok(sessions.claimLogin(token, state, previous));
    return identity => sessions.completeLogin(token, identity, { state, previous });
  }
  function challenge(address = email, purpose = 'sign-in', token) {
    const mail = sessions.startEmail({ email: address, purpose, token });
    assert.ok(mail.token, mail.error);
    return { emailToken: mail.token, code: mail.code, purpose, token };
  }
  function request(token) {
    const { checkpointOwner } = sessions.accountOnboarding(token);
    const result = sessions.requestAccountClosure(token, checkpointOwner, randomUUID(), () => {});
    assert.ok(result.requestId, result.error);
    return result.requestId;
  }
  function finish(id, commit = true) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = finalizeAccountClosure(db, id, now());
      assert.ok(db.isTransaction);
      if (commit) db.exec('COMMIT');
      return result;
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
    }
  }
  function provision(projectId, owner, members = []) {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    putProject(doc, { title: projectId, main: 'main.tex', files: { 'main.tex': quote } });
    store.provisionProject({ projectId, ownerId: owner.accountId, members, title: projectId, payload: Y.encodeStateAsUpdate(doc) });
    return doc;
  }
  const rows = table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
  const receipt = id => db.prepare('SELECT * FROM latex_account_closure_requests WHERE request_id = ?').get(id);
  return { sessions, store, db, begin, login: (identity = author) => begin()(identity), request, finish,
    provision, challenge, receipt, rows, now, advance(ms) { time += ms; } };
}

test('only the latest unwithdrawn request can finalize at seven days, once, in the caller’s transaction', t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const original = f.login();
  const account = s.principal(original);
  const old = f.request(original);
  const resumed = s.withdrawAccountClosure(f.login().closureToken, old);
  const id = f.request(resumed.token);
  const other = f.request(f.login(peer));
  const before = f.receipt(id);
  assert.throws(() => finalizeAccountClosure(db, id, f.now()), TypeError);
  db.exec('PRAGMA foreign_keys = OFF');
  assert.throws(() => f.finish(id), TypeError);
  db.exec('PRAGMA foreign_keys = ON');
  f.advance(week - 1);
  assert.equal(f.finish(id), null);
  db.exec('BEGIN IMMEDIATE');
  db.prepare('UPDATE latex_account_closure_requests SET withdraw_until = ? WHERE request_id = ?').run(f.now(), id);
  assert.equal(finalizeAccountClosure(db, id, f.now()), null);
  db.exec('ROLLBACK');
  const proof = f.login();
  const stale = f.begin();
  f.advance(1);
  assert.equal(f.finish(old), null);
  assert.equal(f.finish(randomUUID()), null);
  assert.deepEqual(f.receipt(id), before);
  const result = { requestId: id, finalizedAt: f.now(), version: f.receipt(other).version + 1 };
  assert.deepEqual(f.finish(id, false), result);
  assert.deepEqual(f.receipt(id), before);
  assert.equal(s.displayName(account), author.displayName);
  assert.deepEqual(f.finish(id), result);
  assert.equal(f.finish(id), null);
  assert.deepEqual({ ...f.receipt(id) }, { ...before, finalized_at: f.now(), version: result.version });
  assert.equal(f.receipt(other).finalized_at, null);
  assert.equal(s.accountClosure(proof.closureToken), null);
  assert.ok(s.withdrawAccountClosure(proof.closureToken, id).error);
  assert.equal(s.principal(original), null);
  assert.equal(s.displayName(account), null);
  assert.deepEqual(stale(author), { error: 'account-session-changed' });
  assert.equal(f.rows('latex_account_identities').length, 2);
  const fresh = s.principal(f.login());
  assert.ok(fresh);
  assert.notEqual(fresh.accountId, account.accountId);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a former owner leaves transferred and shared papers with the saved sources, drafts, authors and costs intact', t => {
  const f = fixture(t);
  const { sessions: s, store, db } = f;
  const token = f.login();
  const former = s.principal(token);
  const remaining = f.login(peer);
  const recipient = s.principal(remaining);
  const doc = f.provision('paper', former, [{ ...recipient, role: 'editor' }]);
  const untouched = s.principal(f.login({ ...peer, subject: 'untouched' }));
  f.provision('shared', recipient, [{ ...former, role: 'viewer' }, { ...untouched, role: 'editor' }]);
  store.commitReviewAction(former, 'paper', randomUUID(), { type: 'thread', revision: 1, aiAccess: false,
    anchor: { path: 'main.tex', from: 0, to: quote.length, quote }, body: 'Keep this discussion.' }, author.displayName);
  const text = doc.getMap('files').get('main.tex');
  text.insert(0, 'Saved change.\n');
  const receipt = store.commitSnapshot(former, { projectId: 'paper', operationId: randomUUID(), expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  text.insert(0, 'Unpublished draft.\n');
  store.saveWorkingDraft(former, 'paper', receipt, undefined, () => Y.encodeStateAsUpdate(doc));
  const step = (actor, input) => store.projectTransfer(actor, 'paper', input, () => true);
  const { removalId: memberId } = store.listProjectSharing(former, 'paper').members.find(row => row.role === 'editor');
  const { fingerprint } = step(former, { action: 'preview', memberId });
  const offer = step(former, { action: 'offer', memberId, fingerprint });
  assert.equal(step(recipient, { action: 'accept', id: offer.id, fingerprint }).state, 'accepted');
  const history = () => store.listRetainedAuthorHistory(recipient, { projectId: 'paper' }).versions[0].savedBy;
  const savedBy = history();
  assert.equal(savedBy.displayName, author.displayName);
  const review = () => store.readReviewEvents(recipient, 'paper', 0).events;
  const discussion = review();
  assert.equal(discussion[0].actor.displayName, author.displayName);
  const retained = ['latex_projects', 'latex_snapshots', 'latex_working_drafts', 'latex_project_transfers',
    'latex_snapshot_storage_total', 'latex_working_draft_storage_total', 'latex_review_events', 'latex_deleted_project_saves'];
  const before = retained.map(f.rows);
  assert.equal(f.rows('latex_working_drafts').length, 1);
  assert.ok(f.rows('latex_snapshots').some(row => row.save_owner_id === former.accountId));
  const id = f.request(token);
  f.advance(week);
  assert.ok(f.finish(id));
  assert.deepEqual(retained.map(f.rows), before);
  assert.deepEqual(review(), discussion);
  assert.deepEqual(history(), { id: savedBy.id, kind: 'former' });
  assert.deepEqual(s.principal(remaining), recipient);
  assert.deepEqual(f.rows('latex_project_members').map(row => row.account_id), [untouched.accountId]);
  assert.deepEqual(f.rows('latex_project_member_grants').map(row => row.account_id), [untouched.accountId]);
  assert.throws(() => store.readReviewEvents(former, 'paper', 0), { code: 'access-denied' });
  assert.throws(() => store.readReviewEvents(s.principal(f.login()), 'paper', 0), { code: 'access-denied' });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('retiring linked identities clears late mailbox proofs and reset attempts without resetting rate limits', async t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const registration = s.verifyEmail({ ...f.challenge(email, 'register-password'), credential: await hashAccountPassword(randomUUID()) });
  const google = { ...author, verifiedEmail: googleEmail };
  const token = f.begin(registration.token, { linkGoogle: true })(google);
  const { accountId } = s.principal(token);
  const { checkpointOwner } = s.accountOnboarding(token);
  assert.equal(s.completeAccountOnboarding(token, checkpointOwner).completed, true);
  assert.equal(s.updateAccountDisplayName(token, checkpointOwner, 'Custom name').displayName, 'Custom name');
  const id = f.request(token);
  f.advance(week - 3 * minute);
  const reset = f.challenge(email, 'reset-password');
  const providerProof = f.challenge(googleEmail);
  const credential = s.reservePasswordAttempt(email).credential;
  const callback = f.begin();
  const anotherSubject = f.begin();
  f.advance(minute);
  const signIn = f.challenge();
  f.advance(minute);
  const other = f.login(peer);
  const untouched = f.challenge('other@closure.example.test', 'link-email', other);
  const rebind = f.challenge(email, 'link-email', other);
  const proof = f.login(google);
  const rates = ['latex_account_email_delivery_budget', 'latex_account_password_attempts'];
  const usage = rates.map(f.rows);
  const profiles = ['latex_account_passwords', 'latex_account_google_links', 'latex_account_google_emails',
    'latex_account_verified_emails', 'latex_account_display_name_overrides', 'latex_account_display_names', 'latex_account_onboarding_v1'];
  const mine = table => f.rows(table).filter(row => row.account_id === accountId);
  for (const table of profiles) assert.equal(mine(table).length, 1, table);
  f.advance(minute);
  assert.ok(f.finish(id));
  for (const table of profiles) assert.equal(mine(table).length, 0, table);
  assert.deepEqual(rates.map(f.rows), usage);
  assert.deepEqual(mine('latex_account_identities').map(row => ({ ...row })),
    [{ issuer: 'urn:fellowera:closed-account', subject: accountId, account_id: accountId }]);
  assert.equal(s.signInPassword({ email, credential }), null);
  for (const challenge of [signIn, reset, rebind, providerProof]) {
    assert.deepEqual(s.verifyEmail(challenge), { error: 'email-code-unavailable' });
  }
  assert.ok(s.emailVerificationPreview(untouched));
  assert.deepEqual(callback(google), { error: 'account-session-changed' });
  assert.deepEqual(anotherSubject({ ...peer, subject: 'other-subject', verifiedEmail: email }), { error: 'account-session-changed' });
  f.advance(-1);
  assert.deepEqual(s.withdrawAccountClosure(proof.closureToken, id), { error: 'account-closure-proof' });
  f.advance(minute);
  const current = s.verifyEmail(f.challenge());
  assert.ok(s.principal(current.token));
  assert.notEqual(s.principal(current.token).accountId, accountId);
  assert.equal(s.accountOnboarding(current.token).completed, false);
  assert.equal(s.accountProfile(current.token).googleLinked, false);
  assert.equal(s.accountProfile(current.token).displayName, null);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('closure retires pending invitations and old commenter invitations cannot admit a new account', t => {
  const f = fixture(t, { commenterInvitationsEnabled: true });
  const { sessions: s, store, db } = f;
  const owner = s.principal(f.login(peer));
  f.provision('invited', owner);
  const token = s.verifyEmail(f.challenge()).token;
  const provider = f.begin(token, { linkGoogle: true })({ ...author, verifiedEmail: googleEmail });
  f.advance(minute);
  const verified = s.verifyEmail(f.challenge()).token;
  assert.deepEqual(s.principal(provider), s.principal(verified));
  const invite = address => store.createProjectInvitation(owner, 'invited', randomUUID(), { email: address, role: 'commenter' });
  const accept = (invitation, current) => store.acceptProjectInvitation({ token: invitation.token },
    () => s.invitationPrincipal(current));
  const accepted = invite(email);
  assert.equal(accept(accepted, verified).status, 'joined');
  const expiring = invite(email);
  const providerInvite = invite(googleEmail);
  const id = f.request(verified);
  f.advance(minute);
  const unrelated = invite('other@closure.example.test');
  assert.deepEqual(store.listProjectInvitations(owner, 'invited').invitations.map(row => row.id), [unrelated.id]);
  for (const address of [email, googleEmail]) assert.throws(() => invite(address), { code: 'invite-unavailable' });
  // Emulate a still-pending invitation from a closure started by an older build.
  db.prepare('UPDATE latex_project_invitations SET revoked = 0 WHERE id = ?').run(providerInvite.id);
  f.advance(week - minute);
  assert.ok(f.finish(id));
  assert.equal(db.prepare('SELECT revoked FROM latex_project_invitations WHERE id = ?').get(providerInvite.id).revoked, 1);
  assert.deepEqual(store.listProjectInvitations(owner, 'invited').invitations.map(row => row.id), [unrelated.id]);
  const current = s.verifyEmail(f.challenge()).token;
  for (const invitation of [accepted, expiring, providerInvite]) {
    assert.throws(() => accept(invitation, current), { code: 'invite-unavailable' });
  }
  assert.equal(f.rows('latex_project_members').length, 0);
  assert.equal(accept(invite(email), current).status, 'joined');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('new ownership, pending files and interrupted cleanup all roll back within the enclosing batch', t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const token = f.login({ ...author, verifiedEmail: email, authoritativeEmail: true });
  const { accountId } = s.principal(token);
  const owner = s.principal(f.login(peer));
  f.provision('shared', owner, [{ accountId, role: 'editor' }]);
  const id = f.request(token);
  const other = f.request(f.login({ ...author, subject: 'independent' }));
  const pending = f.receipt(id);
  f.advance(week);
  db.exec(latexPrivateCreationSchema);
  db.exec('BEGIN IMMEDIATE');
  db.prepare("INSERT INTO latex_projects (id, owner_id) VALUES ('incomplete', ?)").run(accountId);
  const finalize = () => finalizeAccountClosure(db, id, f.now());
  assert.throws(finalize, { code: 'owned-projects', statusCode: 409 });
  assert.deepEqual(f.receipt(id), pending);
  db.exec('ROLLBACK');
  db.exec('BEGIN IMMEDIATE');
  db.prepare(`INSERT INTO latex_private_creation_stages
    VALUES ('import', $owner, 'create', 'browser', $digest, '{}', $digest, 10, $expiry, NULL)`)
    .run({ $owner: accountId, $digest: 'a'.repeat(64), $expiry: f.now() + 1 });
  assert.throws(finalize, { code: 'asset-work-in-flight', statusCode: 409 });
  assert.deepEqual(f.receipt(id), pending);
  f.advance(1);
  db.exec(`CREATE TRIGGER fail_cleanup AFTER DELETE ON latex_project_members
    BEGIN SELECT RAISE(ABORT, 'interrupted member cleanup'); END`);
  assert.throws(finalize, /interrupted member cleanup/u);
  assert.ok(finalizeAccountClosure(db, other, f.now()));
  db.exec('COMMIT');
  assert.deepEqual(f.receipt(id), pending);
  assert.deepEqual(f.rows('latex_account_verified_emails').map(row => row.email), [email]);
  assert.equal(s.displayName({ accountId }), author.displayName);
  assert.equal(f.rows('latex_project_members').length, 1);
  db.exec('DROP TRIGGER fail_cleanup');
  assert.ok(f.finish(id));
  assert.equal(f.rows('latex_private_creation_stages').length, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a shared provider address keeps the verified mailbox owner’s code and pending Google sign-in', t => {
  const f = fixture(t);
  const { sessions: s, db } = f;
  const mailbox = s.verifyEmail(f.challenge()).token;
  const owner = s.principal(mailbox);
  const google = { ...peer, verifiedEmail: email, authoritativeEmail: true };
  const ownerSession = f.begin(mailbox, { linkGoogle: true })(google);
  assert.deepEqual(s.principal(ownerSession), owner);
  const original = f.login();
  const linked = f.login({ ...author, verifiedEmail: email });
  assert.deepEqual(s.principal(linked), s.principal(original));
  assert.notEqual(s.principal(linked).accountId, owner.accountId);
  const id = f.request(original);
  const other = f.request(f.login({ ...peer, subject: 'independent' }));
  f.advance(week - minute);
  const code = f.challenge();
  const callback = f.begin();
  db.exec(accountClosureSchema);
  const addProof = db.prepare('INSERT INTO temp.latex_account_closure_proofs VALUES (?, ?, ?, ?, ?)');
  for (const request of [id, other]) addProof.run(randomUUID(), request, email, f.now(), f.now() + 10 * minute);
  f.advance(minute);
  assert.ok(f.finish(id));
  assert.deepEqual(f.rows('temp.latex_account_closure_proofs').map(row => row.request_id), [other]);
  assert.deepEqual(s.principal(s.verifyEmail(code).token), owner);
  assert.deepEqual(s.principal(callback(google)), owner);
  assert.deepEqual(s.principal(ownerSession), owner);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a guest password check revalidates access when a link is revoked during background work', async t => {
  const f = fixture(t);
  const { sessions, store, db } = f;
  const owner = sessions.principal(f.login(peer));
  f.provision('paper', owner);
  const input = { role: 'viewer', duration: '1h', password: 'guest passphrase' };
  const create = () => store.createProjectShare(owner, 'paper', 'same-request', input);
  const [one, two] = await Promise.all([create(), create()]);
  assert.deepEqual(one, two, 'concurrent retries must return a single receipt');
  const redeem = store.redeemProjectShare(null, { token: one.token, password: input.password }, '192.0.2.10');
  db.exec('BEGIN IMMEDIATE');
  db.exec('ROLLBACK');
  store.revokeProjectShare(owner, 'paper', one.id);
  await assert.rejects(redeem, { code: 'share-unavailable' });
});
