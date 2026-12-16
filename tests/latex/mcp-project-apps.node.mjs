import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { accountCheckpointOwner, accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { latexMcpOAuthApprovalReference } from '../../scripts/latex-account-mcp-authorization.mjs';

const resource = 'https://app-storage.test/mcp';
const redirectUri = 'https://client.storage.test/callback';
const clientId = 'storage-review';
const verifier = 'review-permissions'.padEnd(43, 'x');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const denied = { code: 'access-denied' };
const invalid = { code: 'project-app-input' };
const both = { allowComments: true, allowCreateComment: true, allowProjectWrite: true,
  allowProposals: true, allowReviewReplies: true };
const appName = grant => grant.clientId === clientId ? '  Review App  ' : assert.fail('unexpected client');

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-apps-'));
  const path = join(directory, 'account.sqlite');
  let time = 1_800_000_000_000;
  const now = () => time;
  const options = { now, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } };
  const sessions = openLatexAccountSessions(path, now);
  let store = openLatexCloudStore(path, options);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  t.after(async () => {
    db.close();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });
  function login(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.storage.test', subject, displayName: subject }, { state: flow.state });
    const principal = sessions.principal(token);
    const checkpoint = accountCheckpointOwner(token, principal);
    return { ...principal, token, checkpoint, verify: () => ({ ...sessions.principal(token), checkpointOwner: checkpoint }) };
  }
  const owner = login('Owner');
  const editor = login('Author');
  const viewer = login('Observer');
  const outsider = login('Other');
  const create = db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  const joinProject = db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)');
  for (const id of ['paper', 'appendix']) {
    create.run(id, owner.accountId);
    joinProject.run(id, editor.accountId, 'editor');
    joinProject.run(id, viewer.accountId, 'viewer');
  }
  create.run('private-notes', editor.accountId);

  const authorization = () => store.mcpOAuthGrants.authorization;
  function connect(user, projectIds, flags = both, replaceGrantId) {
    const auth = authorization();
    const { requestId } = auth.start({ clientId, redirectUri, resource, scope: 'review:read offline_access', responseType: 'code',
      codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'storage-test' });
    const { confirmation } = auth.open(requestId, user.token, { projectIds, allowAllProjects: true, ...flags });
    const { code } = auth.decide(requestId, user.token, { confirmation, decision: 'approve', projectIds,
      allProjects: !projectIds.length, ...flags, replaceGrantId });
    return auth.exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
  }
  const token = (user, name, selection = { allProjects: true }, permissions = ['source', 'review', 'project:write',
    'propose', 'review:read-comments', 'review:create-comment', 'review:reply']) =>
    store.mcpPersonalTokens.create(user, { name, ...selection, permissions, days: 7 });
  const list = (who, id = 'paper') => store.listProjectApps(who, id, appName);
  const set = (who, id, mode, expectedMode, projectId = 'paper') =>
    store.setProjectAppMode(who, projectId, { id, mode, expectedMode }, appName);
  const access = (issued, read) => issued.access_token
    ? authorization().authenticate(issued.access_token, resource, read) : store.mcpPersonalTokens.authenticate(issued.token, read);
  const modes = (issued, project = 'paper') => access(issued, current => {
    const { projectId } = store.mcpProjectContext(current, project, 'source');
    const result = store.mcpProjectAppModes(current, projectId);
    assert.equal(store.mcpProjectAppMode(current, projectId), result.mode);
    return result;
  });
  return { db, owner, editor, viewer, outsider, list, set, connect, token, modes, access,
    get store() { return store; },
    advanceDays(days) { time += days * 86_400_000; },
    restart() { store.close(); store = openLatexCloudStore(path, options); },
    refresh: issued => authorization().refresh({ clientId, resource, refreshToken: issued.refresh_token }),
  };
}

test('isolates each project approval, member and personal token and intersects both limits', async t => {
  const f = await fixture(t);
  const { owner, editor, viewer, outsider } = f;
  const oauth = f.connect(editor, []);
  const selected = f.connect(editor, ['paper', 'private-notes']);
  const grantId = f.access(oauth).grantId;
  const first = f.token(editor, 'Proofreader');
  const second = f.token(editor, 'Proofreader', { projectIds: ['paper', 'appendix'] });
  f.token(editor, 'Private token', { projectIds: ['private-notes'] });
  f.token(viewer, 'Viewer tool');
  f.token(owner, 'Read only', { allProjects: true }, ['source']);
  const details = f.list(owner);
  assert.equal(details.projectId, 'paper');
  assert.equal(details.role, 'owner');
  assert.equal(details.apps.length, 6);
  const app = details.apps.find(row => row.approvalReference === latexMcpOAuthApprovalReference(grantId));
  assert.deepEqual(app, { id: app.id, kind: 'oauth', name: 'Review App', memberId: accountProjectMemberId('paper', editor.accountId),
    displayName: 'Author', role: 'editor', mine: false, ownerMode: 'edit', memberMode: 'edit', mode: 'edit',
    approvalReference: latexMcpOAuthApprovalReference(grantId),
    canEditFiles: true, canSubmitProposal: true, canCreateComment: true, canReplyToComment: true, canReplyToReview: true });
  assert.ok(details.apps.every(entry => /^[A-Za-z0-9_-]{43}$/u.test(entry.id)));
  assert.equal(new Set(details.apps.map(row => row.id)).size, details.apps.length);
  for (const raw of [grantId, editor.accountId, first.id, first.token, oauth.access_token, 'private-notes', 'Private token']) {
    assert.ok(!JSON.stringify(details).includes(raw));
  }
  const none = details.apps.filter(row => row.mine || row.role === 'viewer');
  assert.equal(none.length, 2);
  assert.ok(none.every(row => !row.canCreateComment && !row.canSubmitProposal && !row.canEditFiles && !row.canReplyToComment));
  assert.equal(f.list(editor).apps.length, 4);
  assert.ok(f.list(editor).apps.every(row => row.mine));
  assert.equal(f.list(viewer).apps.length, 1);
  assert.throws(() => f.list(outsider), denied);
  assert.throws(() => f.list({ ...owner, projectId: 'paper' }), denied);
  assert.throws(() => f.set(viewer, app.id, 'comment', 'edit'), denied);
  assert.throws(() => f.set(editor, app.id, 'comment', 'edit', 'appendix'), denied);
  assert.throws(() => f.set(editor, app.id, 'viewer', 'edit'), invalid);
  assert.throws(() => f.set(editor, app.id, 'comment'), invalid);
  assert.throws(() => f.store.setProjectAppMode(owner, 'paper', { id: app.id, mode: 'comment', expectedMode: 'edit', role: 'owner' }), invalid);

  f.set(owner, app.id, 'comment', 'edit');
  assert.deepEqual(f.modes(oauth), { ownerMode: 'comment', memberMode: 'edit', mode: 'comment' });
  assert.equal(f.modes(selected).mode, 'edit');
  assert.equal(f.modes(oauth, 'appendix').mode, 'edit');
  assert.throws(() => f.set(owner, app.id, 'comment', 'edit'),
    { code: 'project-app-conflict', ownerMode: 'comment', memberMode: 'edit', mode: 'comment' });
  f.set(editor, app.id, 'comment', 'edit');
  f.set(owner, app.id, 'edit', 'comment');
  assert.deepEqual(f.modes(oauth), { ownerMode: 'edit', memberMode: 'comment', mode: 'comment' });
  const duplicate = f.list(editor).apps.filter(item => item.name === 'Proofreader');
  f.set(owner, duplicate[0].id, 'comment', 'edit');
  assert.deepEqual([f.modes(first).mode, f.modes(second).mode].sort(), ['comment', 'edit']);
  assert.equal(f.modes(first, 'appendix').mode, 'edit');
  assert.equal(f.modes(second, 'appendix').mode, 'edit');
  f.restart();
  const refreshed = f.refresh(oauth);
  assert.equal(f.modes(refreshed).mode, 'comment');
  assert.equal(f.list(editor).apps.find(row => row.id === duplicate[0].id).mode, 'comment');
  f.set(editor, app.id, 'edit', 'comment');
  assert.equal(f.modes(refreshed).mode, 'edit');
  assert.equal(f.access(refreshed).allowProjectWrite, true);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('preserves project limits through OAuth replacement and rechecks visibility, revocation and expiry', async t => {
  const f = await fixture(t);
  const { owner, editor } = f;
  const connection = f.connect(editor, []);
  const grantId = f.access(connection).grantId;
  const [{ id }] = f.list(owner).apps;
  f.set(owner, id, 'comment', 'edit');
  f.set(editor, id, 'comment', 'edit');
  const exclude = flag => f.store.mcpOAuthGrants.setProjectExcluded(grantId, 'paper', editor.checkpoint, editor.verify, flag);
  assert.equal(exclude(true), true);
  assert.deepEqual(f.list(owner).apps, []);
  assert.throws(() => f.set(owner, id, 'edit', 'comment'), denied);
  assert.equal(exclude(false), true);
  const replacement = f.connect(editor, ['paper', 'appendix'], both, grantId);
  assert.equal(f.access(connection), null);
  assert.deepEqual(f.modes(replacement), { ownerMode: 'comment', memberMode: 'comment', mode: 'comment' });
  assert.equal(f.modes(replacement, 'appendix').mode, 'edit');
  assert.throws(() => f.set(owner, id, 'edit', 'comment'), denied);
  assert.equal(f.store.mcpOAuthGrants.revoke(f.access(replacement).grantId, editor.checkpoint, editor.verify), true);
  assert.deepEqual(f.list(owner).apps, []);
  const personal = f.token(editor, 'Trial');
  f.set(owner, f.list(owner).apps[0].id, 'comment', 'edit');
  assert.equal(f.store.mcpPersonalTokens.revoke(editor, personal.id), true);
  assert.equal(f.access(personal), null);
  f.token(editor, 'Seven days');
  f.advanceDays(8);
  assert.deepEqual(f.list(owner).apps, []);
});

test('transfers project oversight without elevating an app or changing the human role', async t => {
  const f = await fixture(t);
  const { owner, editor, viewer } = f;
  const personal = f.token(editor, 'Reviewer');
  const own = f.connect(owner, ['paper'], { allowComments: true, allowCreateComment: true });
  const mine = f.list(owner).apps.find(row => row.mine);
  f.set(owner, mine.id, 'comment', 'edit');
  assert.deepEqual(f.modes(own), { ownerMode: 'comment', memberMode: 'edit', mode: 'comment' });
  const [app] = f.list(editor).apps;
  f.set(editor, app.id, 'comment', 'edit');
  f.db.prepare("UPDATE latex_projects SET owner_id = ? WHERE id = 'paper'").run(editor.accountId);
  assert.throws(() => f.list(owner), denied);
  assert.throws(() => f.set(owner, app.id, 'edit', 'comment'), denied);
  assert.equal(f.list(editor).role, 'owner');
  assert.deepEqual(f.modes(personal), { ownerMode: 'comment', memberMode: 'edit', mode: 'comment' });
  f.set(editor, app.id, 'edit', 'comment');
  assert.equal(f.modes(personal).mode, 'edit');
  assert.equal(f.list(viewer).role, 'viewer');
  assert.equal(f.access(own), null);
});
