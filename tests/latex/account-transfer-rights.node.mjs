import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { accountSessionDigest } from '../../scripts/latex-account-session-credentials.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { retireTransferRights } from '../../scripts/latex-account-transfer-rights.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const now = () => Date.parse('2026-12-12T01:00:00Z');
const resource = 'https://account.transfer.test/mcp';
const clientId = 'transfer-review';
const redirectUri = 'https://client.transfer.test/approved';
const paper = 'paper';
const other = 'appendix';
const quote = 'Verify the denominator.';

async function fixture(t, privateAssets = false) {
  const directory = await mkdtemp(join(tmpdir(), 'transfer-rights-'));
  const path = join(directory, 'sample.sqlite');
  const sessions = openLatexAccountSessions(path, now);
  const options = { now, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] },
    ...(privateAssets && { privateAssetAuthority: createPrivateAssetAuthority({
      controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [paper, other],
    }, { now, audience: resource }) }) };
  let store = openLatexCloudStore(path, options);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  t.after(async () => {
    db.close();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });
  function account(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.transfer.test', subject });
    const principal = sessions.principal(token);
    return { ...principal, token, checkpointOwner: accountCheckpointOwner(token, principal) };
  }
  const owner = account('author');
  const editor = account('editor');
  const viewer = account('viewer');
  const doc = new Y.Doc();
  try {
    putProject(doc, { title: 'Transfer sample', main: 'main.tex', files: { 'main.tex': quote } });
    for (const projectId of [paper, other]) {
      store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Transfer sample',
        members: [{ accountId: editor.accountId, role: 'editor' }, { accountId: viewer.accountId, role: 'viewer' }],
        payload: Y.encodeStateAsUpdate(doc) });
    }
  } finally { doc.destroy(); }

  function transfer(from = owner, to = editor, rollback = false) {
    const step = (actor, input) => store.projectTransfer(actor, paper, input, () => true);
    const { removalId: memberId } = store.listProjectSharing(from, paper).members.find(row => row.accountId === to.accountId);
    const preview = step(from, { action: 'preview', memberId });
    const { id } = step(from, { action: 'offer', memberId, fingerprint: preview.fingerprint });
    const { fingerprint } = step(to);
    const accept = () => step(to, { action: 'accept', id, fingerprint });
    if (!rollback) {
      assert.equal(accept().state, 'accepted');
      return;
    }
    // Fail the last receipt write after the owner and rights have changed.
    db.exec(`CREATE TRIGGER fail_receipt BEFORE UPDATE OF state ON latex_project_transfers
      WHEN NEW.state = 'accepted' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`);
    try { assert.throws(accept, /receipt unavailable/u); }
    finally { db.exec('DROP TRIGGER fail_receipt'); }
    assert.equal(step(from, { action: 'cancel', id }).state, 'cancelled');
  }
  function oauth(actor, selection) {
    const auth = store.mcpOAuthGrants.authorization;
    const codeVerifier = 'v'.repeat(48);
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const { requestId } = auth.start({ clientId, resource, redirectUri, responseType: 'code', scope: 'review:read',
      codeChallenge, codeChallengeMethod: 'S256' });
    const offer = selection.allProjects ? { projectIds: [], allowAllProjects: true } : selection;
    const { confirmation } = auth.open(requestId, actor.token, offer);
    const { code } = auth.decide(requestId, actor.token, { ...selection, decision: 'approve', confirmation });
    const issued = auth.exchange({ clientId, redirectUri, resource, codeVerifier, code });
    return use => auth.authenticate(issued.access_token, resource, use);
  }
  return { owner, editor, viewer, db, store, transfer, oauth, restart() {
    store.close();
    store = openLatexCloudStore(path, options);
    return store;
  } };
}

test('an editor invitation revoked during draft storage cannot grant membership or report a join', async t => {
  const { owner, store } = await fixture(t);
  const recipient = { accountId: 'guest', verifiedEmail: 'guest@example.test' };
  const { id, token } = store.createProjectInvitation(owner, paper, 'invite-guest', { email: recipient.verifiedEmail, role: 'editor' });
  const prepared = [];
  const joined = [];
  const accept = actor => store.acceptProjectInvitation({ token }, () => actor, project => joined.push(project),
    (project, accountId) => {
      prepared.push([project, accountId]);
      store.revokeProjectInvitation(owner, paper, id);
    });
  assert.throws(() => accept({ ...recipient, verifiedEmail: 'another@example.test' }), { code: 'invite-email-mismatch' });
  assert.deepEqual(prepared, []);
  assert.throws(() => accept(recipient), { code: 'invite-unavailable' });
  assert.deepEqual(prepared, [[paper, recipient.accountId]]);
  assert.deepEqual(joined, []);
  assert.equal(store.projectRole(recipient, paper), null);
});

test('transfer retires guest leases and pending invitations while keeping accepted members and authors', async t => {
  const { owner, editor, viewer, db, store, transfer } = await fixture(t);
  assert.throws(() => retireTransferRights(db, { projectId: paper, ownerId: owner.accountId, recipientId: editor.accountId }), TypeError);
  function share(id) {
    const { token } = store.createProjectShare(owner, id, 'offer', { role: 'editor', duration: '1h', password: '' });
    const redeem = () => store.redeemProjectShare(null, { token, password: '' });
    const guest = redeem();
    const invitation = store.createProjectInvitation(owner, id, 'pending', { email: 'reader@example.test', role: 'viewer' });
    const accept = () => store.acceptProjectInvitation({ token: invitation.token },
      () => ({ accountId: 'reader', verifiedEmail: 'reader@example.test' }));
    const member = store.listProjectSharing(owner, id).members.find(row => row.accountId === viewer.accountId);
    return { guest, redeem, accept, member };
  }
  const active = share(paper);
  const untouched = share(other);
  const joined = store.createProjectInvitation(owner, paper, 'accepted', { email: 'author@example.test', role: 'editor' });
  const accept = () => store.acceptProjectInvitation({ token: joined.token },
    () => ({ accountId: 'coauthor', verifiedEmail: 'author@example.test' }));
  const accepted = accept();
  assert.equal(accepted.status, 'joined');
  transfer(owner, editor, true);
  assert.equal(store.projectSharePrincipal(active.guest.token).role, 'editor');
  assert.ok(store.canRemoveProjectMember(owner, paper, active.member.removalId));
  transfer();
  assert.equal(store.projectRole(owner, paper), 'editor');
  assert.equal(store.projectRole(editor, paper), 'owner');
  assert.equal(store.projectRole(viewer, paper), 'viewer');
  assert.equal(store.projectRole({ accountId: 'coauthor' }, paper), 'editor');
  assert.deepEqual(accept(), accepted);
  assert.equal(store.projectSharePrincipal(active.guest.token), null);
  assert.equal(store.projectRole(active.guest, paper), null);
  assert.throws(active.redeem, { code: 'share-unavailable' });
  assert.throws(active.accept, { code: 'invite-unavailable' });
  assert.equal(store.canRemoveProjectMember(editor, paper, active.member.removalId), false);
  assert.equal(store.projectSharePrincipal(untouched.guest.token).role, 'editor');
  assert.ok(store.canRemoveProjectMember(owner, other, untouched.member.removalId));
  assert.equal(untouched.accept().status, 'joined');
  assert.equal(db.prepare('SELECT actor_id FROM latex_snapshots WHERE project_id = ?').get(paper).actor_id, owner.accountId);
  transfer(editor, owner);
  assert.throws(active.redeem, { code: 'share-unavailable' });
  assert.throws(active.accept, { code: 'invite-unavailable' });
  assert.equal(store.canRemoveProjectMember(owner, paper, active.member.removalId), false);
});

test('selected and account-wide MCP access follows current membership without inheriting owner permissions', async t => {
  const { owner, editor, viewer, store, transfer, oauth } = await fixture(t);
  function personal(actor, selection, permissions = ['source']) {
    const { token } = store.mcpPersonalTokens.create(actor, { name: 'Transfer review', days: 7, ...selection, permissions });
    return use => store.mcpPersonalTokens.authenticate(token, use);
  }
  const selected = { projectIds: [paper, other] };
  const all = { projectIds: [], allProjects: true };
  const pat = personal(owner, selected, ['source', 'history:read']);
  const connection = oauth(owner, { ...selected, allowHistory: true });
  const independent = oauth(owner, { projectIds: [other], allowHistory: true });
  const ownerAll = [personal(owner, all), oauth(owner, all)];
  const editorAll = [personal(editor, all), oauth(editor, all)];
  const excluded = oauth(editor, all);
  assert.ok(store.mcpOAuthGrants.setProjectExcluded(excluded().grantId, paper, editor.checkpointOwner, () => editor, true));
  const context = (read, id, permission = 'source') => read(scope => store.mcpProjectContext(scope, id, permission));
  for (const read of [pat, connection]) assert.equal(context(read, paper, 'history:read').role, 'owner');
  transfer();
  for (const read of [pat, connection, ...ownerAll]) {
    assert.equal(context(read, paper).role, 'editor');
    assert.equal(context(read, other).role, 'owner');
    assert.throws(() => context(read, paper, 'history:read'), { code: 'access-denied' });
  }
  for (const read of editorAll) {
    assert.equal(context(read, paper).role, 'owner');
    assert.throws(() => context(read, paper, 'history:read'), { code: 'access-denied' });
  }
  assert.throws(() => context(excluded, paper), { code: 'access-denied' });
  assert.equal(context(excluded, other).role, 'editor');
  assert.equal(context(personal(viewer, all), paper).role, 'viewer');
  assert.equal(context(pat, other, 'history:read').role, 'owner');
  assert.equal(context(independent, other, 'history:read').role, 'owner');
  // OAuth approves history for a complete selection. PAT grants store it per project.
  assert.throws(() => context(connection, other, 'history:read'), { code: 'access-denied' });
  transfer(editor, owner);
  for (const read of [pat, connection]) assert.throws(() => context(read, paper, 'history:read'), { code: 'access-denied' });
  transfer();
  const member = store.listProjectSharing(editor, paper).members.find(row => row.accountId === owner.accountId);
  store.removeProjectMember(editor, paper, member.removalId);
  for (const read of [pat, connection, ...ownerAll]) {
    assert.throws(() => context(read, paper), { code: 'access-denied' });
    assert.equal(context(read, other).role, 'owner');
  }
});

test('transfer retires task and project hosts, granular OAuth and review delegation without deleting tasks', async t => {
  const { owner, editor, store, db, transfer, oauth } = await fixture(t);
  function review(projectId) {
    const { event } = store.commitReviewAction(editor, projectId, 'review', { type: 'thread', revision: 1, aiAccess: true,
      anchor: { path: 'main.tex', from: 0, to: quote.length, quote }, body: 'Please check the result.' }, 'Reviewer');
    const { task } = store.commitAiTask(owner, projectId, 'task', { type: 'create', revision: 1,
      threadIds: [event.threadId], decisionDelegateThreadId: event.threadId, instructions: 'Check the calculation.' }, 'Author');
    const { grant } = store.updateAiHostAccess(owner, projectId, task.id, resource, true);
    const { token } = store.changeProjectAiHostAccess(owner, projectId, resource, {
      type: 'issue', grantId: null, scopeVersion: 0, taskIds: [task.id],
    });
    const read = oauth(owner, { projectId, taskIds: [task.id] });
    return { read, hosts: [grant.token, token] };
  }
  const current = review(paper);
  const unrelated = review(other);
  const delegation = db.prepare('SELECT delegate_id FROM latex_ai_task_decision_delegates WHERE project_id = ?');
  assert.equal(delegation.get(paper).delegate_id, editor.accountId);
  assert.deepEqual(current.read().taskIds, [1]);
  for (const host of current.hosts) assert.equal(store.aiHostCredentialState(resource, host), 'active');
  transfer();
  for (const host of current.hosts) assert.equal(store.aiHostCredentialState(resource, host), 'unknown');
  assert.equal(current.read(), null);
  assert.equal(delegation.get(paper), undefined);
  assert.equal(db.prepare('SELECT actor_id FROM latex_ai_tasks WHERE project_id = ?').get(paper).actor_id, owner.accountId);
  assert.equal(delegation.get(other).delegate_id, editor.accountId);
  assert.deepEqual(unrelated.read().taskIds, [1]);
  for (const host of unrelated.hosts) assert.equal(store.aiHostCredentialState(resource, host), 'active');
  transfer(editor, owner);
  assert.equal(current.read(), null);
  for (const host of current.hosts) assert.equal(store.aiHostCredentialState(resource, host), 'unknown');
});

test('private confirmations bind to the committed transfer epoch across restarts and a same-instant return', async t => {
  const { owner, editor, transfer, store, restart } = await fixture(t, true);
  let assets = store.privateAssets;
  function working(projectId) {
    const session = accountSessionDigest(owner.token);
    const { snapshotId, revision } = assets.head(owner, session, projectId);
    const input = { path: 'chart.png', snapshotId, byteLength: 4, sha256: 'a'.repeat(64) };
    const { uploadId } = assets.reserveUpload(owner, session, projectId, revision, 'chart', input);
    const { intent, ...object } = assets.uploadDecision(owner, session, { action: 'authorize-confirm', uploadId });
    const observed = { ...object, r2Version: 'version-1', etag: 'c'.repeat(32) };
    const confirmUpload = () => assets.uploadDecision(owner, session, { action: 'commit-upload', uploadId, intent, observed });
    assert.equal(confirmUpload().assetId, uploadId);
    const reference = { kind: 'private-asset-v1', assetId: uploadId, sha256: input.sha256, bytes: input.byteLength };
    const draft = new Y.Doc();
    let draftDigest;
    try {
      Y.applyUpdate(draft, store.loadRoomState(projectId));
      draft.getMap('files').set(input.path, reference);
      draftDigest = store.saveWorkingDraft(owner, projectId, { headRevision: revision, snapshotId }, undefined,
        () => Y.encodeStateAsUpdate(draft));
    } finally { draft.destroy(); }
    function read(actor, exporting = false) {
      const digest = accountSessionDigest(actor.token);
      const scope = { method: 'GET', projectId, snapshotId, revision, path: input.path, assetId: uploadId,
        ...(exporting ? { scope: 'draft-export', draftDigest } : { scope: 'working', roomEpoch: 'same-room' }) };
      const decision = assets.readDecision(actor, digest, { action: 'authorize-read', ...scope }, reference);
      if (!decision) return null;
      return () => assets.readDecision(actor, digest, { action: 'confirm-read', ...scope, intent: decision.intent, observed }, reference);
    }
    return { confirmUpload, read, observed };
  }
  const current = working(paper);
  const unrelated = working(other);
  const oldOwnerRead = current.read(owner);
  const oldEditorRead = current.read(editor);
  const oldExport = current.read(owner, true);
  assert.deepEqual(oldExport(), current.observed);
  assert.equal(current.read(editor, true), null);
  const unrelatedRead = unrelated.read(owner);
  transfer(owner, editor, true);
  assert.deepEqual(oldOwnerRead(), current.observed);
  assert.deepEqual(oldEditorRead(), current.observed);
  assert.ok(current.confirmUpload());
  transfer();
  assets = restart().privateAssets;
  assert.equal(oldOwnerRead(), null);
  assert.equal(oldEditorRead(), null);
  assert.equal(current.confirmUpload(), null);
  assert.equal(current.read(owner, true), null);
  assert.deepEqual(current.read(editor, true)(), current.observed);
  const newRead = current.read(editor);
  assert.deepEqual(newRead(), current.observed);
  assert.deepEqual(current.read(owner)(), current.observed);
  transfer(editor, owner);
  assert.equal(oldOwnerRead(), null);
  assert.equal(newRead(), null);
  assert.equal(oldExport(), null);
  assert.deepEqual(current.read(owner, true)(), current.observed);
  assert.equal(current.confirmUpload(), null);
  assert.deepEqual(current.read(owner)(), current.observed);
  assert.deepEqual(unrelatedRead(), unrelated.observed);
  assert.ok(unrelated.confirmUpload());
});
