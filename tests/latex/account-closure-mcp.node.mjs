import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { retireAccountMcpAccess } from '../../scripts/latex-account-closure-mcp.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject, textReviewSourceId } from '../../src/latex/project.js';

const now = () => Date.UTC(2026, 11, 12);
const resource = 'https://api.closure.test/mcp';
const clientId = 'closure-reader';
const redirectUri = 'https://client.closure.test/callback';
const codeVerifier = 's'.repeat(48);
const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
const projectId = 'shared';
const selected = { projectIds: [projectId] };
const all = { projectIds: [], allProjects: true };
const invalidGrant = { code: 'mcp-invalid-grant' };
const quote = 'Review this equation.';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'closure-mcp-'));
  const path = join(root, 'isolated.sqlite');
  const sessions = openLatexAccountSessions(path, now);
  const options = { now, mcpPersonalResource: resource, mcpCompileRequestsEnabled: true,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } };
  let store = openLatexCloudStore(path, options);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  t.after(async () => {
    db.close();
    store.close();
    sessions.close();
    await rm(root, { recursive: true, force: true });
  });

  function login(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.closure.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    return { ...principal, token, confirmation: accountCheckpointOwner(token, principal) };
  }
  const owner = login('author');
  const editor = login('editor');
  const doc = new Y.Doc();
  putProject(doc, { title: 'Sample', main: 'main.tex', files: { 'main.tex': quote } });
  const sourceId = textReviewSourceId(projectMaps(doc).files.get('main.tex'));
  const { receipt } = store.provisionProject({ projectId, title: 'Sample', ownerId: owner.accountId,
    members: [{ accountId: editor.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(doc) });
  doc.destroy();
  const focus = { type: 'share', revision: 1, savedDigest: receipt.digest, expectedGeneration: 0,
    marks: [{ path: 'main.tex', from: 0, to: quote.length, quote, sourceId }] };

  const auth = () => store.mcpOAuthGrants.authorization;
  function pending(actor, selection = selected, replaceGrantId) {
    const { requestId } = auth().start({ clientId, redirectUri, resource, responseType: 'code',
      scope: 'review:read offline_access', codeChallenge, codeChallengeMethod: 'S256' });
    const offer = selection.allProjects ? { projectIds: [], allowAllProjects: true } : selection;
    const { confirmation } = auth().open(requestId, actor.token, offer);
    return () => auth().decide(requestId, actor.token, { confirmation, decision: 'approve', ...selection, replaceGrantId }).code;
  }
  const exchange = code => auth().exchange({ clientId, resource, redirectUri, codeVerifier, code });
  const refresh = tokens => auth().refresh({ clientId, resource, refreshToken: tokens.refresh_token });
  const access = tokens => auth().authenticate(tokens.access_token, resource);
  const connect = (actor, selection) => exchange(pending(actor, selection)());
  const personal = (actor, selection) => store.mcpPersonalTokens.create(actor,
    { name: 'Reader', permissions: ['source'], days: 7, ...selection }).token;
  const readPersonal = token => store.mcpPersonalTokens.authenticate(token);
  function retire(actor, rollback = false) {
    db.exec('BEGIN IMMEDIATE');
    retireAccountMcpAccess(db, actor.accountId, now());
    assert.ok(db.isTransaction);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec(rollback ? 'ROLLBACK' : 'COMMIT');
  }
  return { db, owner, editor, login, focus, pending, exchange, refresh, access, connect, personal, readPersonal, retire,
    get store() { return store; },
    restart(enabled = true) {
      store.close();
      store = openLatexCloudStore(path, enabled ? options : { now });
    } };
}

test('retirement removes only the editor’s connections and bound consent across rollback, restart and fresh login', async t => {
  const f = await fixture(t);
  const { owner, editor, db } = f;
  const oauth = [f.connect(editor, selected), f.connect(editor, all)];
  const personal = [f.personal(editor, selected), f.personal(editor, all)];
  const replacement = f.pending(editor, selected, f.access(oauth[0]).grantId)();
  const unused = f.pending(editor)();
  const consent = f.pending(editor);
  const peer = f.connect(owner, selected);
  const peerPersonal = f.personal(owner, all);
  const peerConsent = f.pending(owner);
  for (const actor of [editor, owner]) f.store.commitMyFocus(actor, projectId, 'share', f.focus);

  f.retire(editor, true);
  for (const tokens of oauth) assert.equal(f.access(tokens).accountId, editor.accountId);
  for (const token of personal) assert.equal(f.readPersonal(token).accountId, editor.accountId);
  assert.equal(f.store.readMyFocus(editor, projectId).state, 'shared');
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_project_replacement_codes').get().n, 1);

  f.restart(false);
  f.retire(editor);
  f.retire(editor);
  f.restart();
  const returned = f.login('editor');
  assert.equal(returned.accountId, editor.accountId);
  assert.deepEqual(f.store.mcpPersonalTokens.list(returned), []);
  for (const tokens of oauth) {
    assert.equal(f.access(tokens), null);
    assert.throws(() => f.refresh(tokens), invalidGrant);
  }
  for (const token of personal) assert.equal(f.readPersonal(token), null);
  for (const code of [replacement, unused]) assert.throws(() => f.exchange(code), invalidGrant);
  assert.throws(consent, { code: 'mcp-authorization-unavailable' });
  assert.equal(f.store.commitMyFocus(returned, projectId, 'share', f.focus).focus.state, 'not-shared');
  assert.equal(f.store.readMyFocus(owner, projectId).state, 'shared');
  assert.equal(f.access(peer).accountId, owner.accountId);
  assert.equal(f.access(f.refresh(peer)).accountId, owner.accountId);
  assert.equal(f.access(f.exchange(peerConsent())).accountId, owner.accountId);
  assert.equal(f.readPersonal(peerPersonal).accountId, owner.accountId);
  assert.equal(f.store.projectRole(returned, projectId), 'editor');
});

test('retiring task and project hosts and granular OAuth leaves the paper and peer connection intact', async t => {
  const f = await fixture(t);
  const { owner, editor, store, db } = f;
  const { event } = store.commitReviewAction(owner, projectId, 'review', { type: 'thread', revision: 1, aiAccess: true,
    anchor: { path: 'main.tex', from: 0, to: quote.length, quote }, body: 'Check the source.' }, 'Author');
  const { task } = store.commitAiTask(owner, projectId, 'task', { type: 'create', revision: 1,
    threadIds: [event.threadId], instructions: 'Review the equation.' }, 'Author');
  const selection = { projectId, taskIds: [task.id] };
  const granular = f.connect(owner, selection);
  const unused = f.pending(owner, selection)();
  const peer = f.connect(editor, selected);
  const { grant } = store.updateAiHostAccess(owner, projectId, task.id, resource, true);
  const { token } = store.changeProjectAiHostAccess(owner, projectId, resource, {
    type: 'issue', grantId: null, scopeVersion: 0, taskIds: [task.id],
  });
  for (const host of [grant.token, token]) {
    assert.equal(store.aiHostCredentialState(resource, host), 'active');
    store.observeAiHostClient(resource, host, { name: 'Review app', version: '1' });
  }
  assert.deepEqual(f.access(granular).taskIds, [task.id]);
  const count = table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
  assert.equal(count('latex_ai_mcp_client_observations'), 2);
  // Exercise the helper directly. The full closure flow separately requires zero owned projects.
  f.retire(owner);
  for (const host of [grant.token, token]) assert.equal(store.aiHostCredentialState(resource, host), 'unknown');
  assert.equal(f.access(granular), null);
  assert.throws(() => f.refresh(granular), invalidGrant);
  assert.throws(() => f.exchange(unused), invalidGrant);
  assert.equal(f.access(peer).accountId, editor.accountId);
  for (const table of ['latex_ai_mcp_client_observations', 'latex_ai_project_host_tasks', 'latex_mcp_oauth_granted_tasks',
    'latex_mcp_oauth_tokens', 'latex_mcp_oauth_refresh', 'latex_mcp_oauth_codes']) assert.equal(count(table), 0, table);
  assert.equal(count('latex_ai_tasks'), 1);
  assert.equal(count('latex_snapshots'), 1);
});

test('retirement requires an enclosing transaction with cascades and supports an account without MCP tables', () => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  try {
    const retire = () => retireAccountMcpAccess(db, 'reader', now());
    db.exec('BEGIN IMMEDIATE');
    assert.throws(retire, TypeError);
    db.exec('ROLLBACK; PRAGMA foreign_keys = ON');
    assert.throws(retire, TypeError);
    db.exec('BEGIN IMMEDIATE');
    retire();
    db.exec('COMMIT');
  } finally { db.close(); }
});

test('a running compile loses its lease on retirement while completed results and peer jobs survive', async t => {
  const f = await fixture(t);
  const { owner, editor, db, store } = f;
  const queue = store.mcpCompileRequests;
  const room = { projectId, roomEpoch: 'room', revision: 1, savedDigest: f.focus.savedDigest };
  const verified = (id, checkpoint, epoch) => id === projectId && epoch === room.roomEpoch &&
    [owner.confirmation, editor.confirmation].includes(checkpoint);
  for (const actor of [owner, editor]) queue.setDevice(actor, { ...room, enabled: true }, verified);
  queue.setTeamApproval(owner, { projectId, enabled: true });
  function request(actor) {
    const tokens = f.connect(actor, selected);
    const { grantId } = f.access(tokens);
    queue.setApproval(actor, { projectId, grantId, enabled: true });
    return queue.request(tokens.access_token, { projectId, expectedRevision: 1 },
      () => ({ grantId, kind: 'oauth', name: 'Reader' })).requestId;
  }
  function claim(requestId, leaseNonce) {
    const proof = { ...room, leaseNonce };
    assert.equal(queue.claim(owner, proof, verified).requestId, requestId);
    return () => queue.finish(owner, { ...proof, requestId, outcome: 'compiled', pageCount: 2 }, verified);
  }
  const completed = request(editor);
  assert.equal(claim(completed, 'a'.repeat(43))().status, 'compiled');
  const running = request(editor);
  const finish = claim(running, 'b'.repeat(43));
  const peer = request(owner);
  f.retire(editor);
  assert.throws(finish, { code: 'access-denied' });
  assert.equal(queue.readDevice(editor, room, verified).enabled, false);
  const result = db.prepare('SELECT outcome, page_count FROM latex_mcp_compile_requests WHERE id = ?');
  assert.equal(result.get(running), undefined);
  assert.equal(result.get(completed).page_count, 2);
  assert.equal(claim(peer, 'c'.repeat(43))().status, 'compiled');
  assert.deepEqual(queue.readActivity(owner, { projectId }).activity.map(entry => entry.status),
    ['compiled', 'access-ended', 'compiled']);
});
