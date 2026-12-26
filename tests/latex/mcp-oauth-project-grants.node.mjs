import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import {
  latexMcpCreateCommentScope, latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope, latexMcpReplyScope,
} from '../../scripts/latex-account-mcp-authorization.mjs';
import { createLatexMcpOAuth } from '../../scripts/latex-account-mcp-oauth.mjs';
import consentCopy from '../../scripts/latex-account-mcp-copy.json' with { type: 'json' };
import projectCopy from '../../scripts/latex-account-mcp-project-copy.json' with { type: 'json' };
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const resource = 'https://api.scope.test/mcp';
const redirectUri = 'https://client.scope.test/oauth/callback';
const clientId = 'scope-fixture';
const initialTime = 1_800_000_000_000;
const day = 24 * 60 * 60_000;
const policy = { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] };
const verifier = 'scope-fixture-verifier'.padEnd(43, 'x');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const invalidGrant = { code: 'mcp-invalid-grant' };
const invalidSelection = { code: 'mcp-grant-input' };
const commentsScope = 'review:read-comments';
const historyScope = 'review:read ' + latexMcpHistoryScope + ' offline_access';
const baseReadScope = 'review:read offline_access';

async function fixture(t, { firstOpen = openLatexCloudStore, mcpPolicy = policy } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'strata-mcp-project-'));
  const path = join(directory, 'scope.db');
  let time = initialTime;
  const clock = () => time;
  const options = { now: clock, mcpOAuthGrants: mcpPolicy, mcpPersonalResource: resource };
  const opened = () => openLatexCloudStore(path, options);
  const sessions = openLatexAccountSessions(path, clock);
  let store = firstOpen(path, options);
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
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.scope.test', subject }, { state: flow.state });
    const current = sessions.principal(token);
    assert.ok(current);
    const checkpoint = accountCheckpointOwner(token, current);
    return { token, accountId: current.accountId, checkpoint, verify: () => {
      const principal = sessions.principal(token);
      return principal && { ...principal, checkpointOwner: accountCheckpointOwner(token, principal) };
    } };
  }

  const owner = login('scope-owner');
  const other = login('scope-other');
  const addProject = db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  for (const id of ['alpha', 'beta', 'gamma']) addProject.run(id, owner.accountId);
  addProject.run('foreign', other.accountId);
  addProject.run('private', other.accountId);
  db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)').run('foreign', owner.accountId, 'editor');
  db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)').run('alpha', other.accountId, 'editor');
  const document = new Y.Doc();
  try {
    const principal = owner.verify();
    const path = 'main.tex';
    const quote = 'Check this saved passage.';
    putProject(document, { main: path, files: { [path]: quote } });
    store.commitSnapshot(principal, { projectId: 'gamma', operationId: 'gamma-fixture-save', expectedRevision: 0,
      payload: Y.encodeStateAsUpdate(document), format: 'yjs-v1', requireHeadCoverage: true });
    const { event } = store.commitReviewAction(principal, 'gamma', 'gamma-fixture-thread', { type: 'thread', revision: 1,
      ...(firstOpen === openLatexCloudStore && { aiAccess: true }),
      anchor: { path, from: 0, to: quote.length, quote }, body: 'Verify the selected passage.' }, 'Fixture owner');
    const { task } = store.commitAiTask(principal, 'gamma', 'gamma-fixture-task', {
      type: 'create', revision: 1, threadIds: [event.id], instructions: 'Review the passage.',
    }, 'Fixture owner');
    assert.equal(task.id, 1);
  } finally { document.destroy(); }

  const grants = () => store.mcpOAuthGrants;
  const auth = () => grants().authorization;
  const start = (offline = true) => auth().start({ clientId, redirectUri, resource, scope: offline ? 'review:read offline_access' : 'review:read',
    responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'project-scope-fixture' });
  const exchange = code => auth().exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
  const refresh = (refreshToken, scope) => auth().refresh({ clientId, resource, refreshToken, scope });
  const access = accessToken => auth().authenticate(accessToken, resource);
  function projectConnection(projectIds, offline = true) {
    const { requestId } = start(offline);
    const offer = auth().open(requestId, owner.token, { projectIds });
    const decision = auth().decide(requestId, owner.token, { confirmation: offer.confirmation, decision: 'approve', projectIds });
    return exchange(decision.code);
  }
  function granularConnection() {
    const { requestId } = start();
    const offer = auth().open(requestId, owner.token, { projectId: 'gamma', taskIds: [1] });
    const decision = auth().decide(requestId, owner.token, { confirmation: offer.confirmation, decision: 'approve', taskIds: [1] });
    return exchange(decision.code);
  }
  function commentCode(projectIds = ['alpha'], allProjects = false) {
    const { requestId } = start();
    const offer = auth().open(requestId, owner.token, { projectIds, allowAllProjects: true, allowComments: true });
    return auth().decide(requestId, owner.token, {
      confirmation: offer.confirmation, decision: 'approve', projectIds, allProjects, allowComments: true,
    }).code;
  }
  function historyCode(projectIds = ['alpha']) {
    const { requestId } = start();
    const offer = auth().open(requestId, owner.token, { projectIds, allowHistory: true });
    return auth().decide(requestId, owner.token, { confirmation: offer.confirmation, decision: 'approve', projectIds, allowHistory: true }).code;
  }

  return { owner, other, path, db, login, start, auth, exchange, refresh, access, grants, projectConnection, granularConnection,
    sessions, commentCode, historyCode,
    get store() { return store; },
    move(id, to) { assert.equal(db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(to.accountId, id).changes, 1); },
    advance(days) { time += days * day; },
    restart() { store.close(); store = opened(); },
  };
}

test('directory credentials can inspect tool schemas without running any tool', async t => {
  const f = await fixture(t);
  const tokens = f.store.mcpPersonalTokens;
  const permissions = ['source', 'review', 'propose', 'evidence', 'propose-evidence', commentsScope,
    latexMcpCreateCommentScope, latexMcpReplyScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope];
  const probe = tokens.create(f.owner, { name: 'Directory probe', permissions, allProjects: true, days: 90 });
  f.db.prepare('DELETE FROM latex_mcp_personal_all_projects WHERE token_id=?').run(probe.id);
  f.db.prepare('INSERT INTO latex_mcp_personal_discovery(token_id) VALUES (?)').run(probe.id);
  const unexpected = () => assert.fail('Only use a local test account');
  let now = initialTime;
  const server = createLatexAccountServer({ siteOrigin: 'https://scope.test', apiOrigin: new URL(resource).origin,
    databasePath: f.path, now: () => now, enableMcp: true, identity: { authorizationUrl: unexpected, exchangeCode: unexpected },
    mcpOAuthClients: [{ clientId, name: 'Fixture', redirectUris: [redirectUri] }] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const sdk = new Client({ name: 'Directory', version: '1.0' });
  t.after(async () => {
    await sdk.close();
    server.closeRooms();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  for (const locale of ['en', 'ja', 'ar']) {
    const page = await fetch(origin + '/oauth/connections?view=tokens&locale=' + locale, {
      headers: { Cookie: '__Host-strata-latex-session=' + f.owner.token }, redirect: 'manual',
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes(projectCopy[locale].tokenDiscoveryOnly));
    assert.ok(html.includes(probe.id) && !html.includes(probe.token));
  }
  now += 365 * day;
  const headers = { Authorization: 'Bearer ' + probe.token };
  await sdk.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), { requestInit: { headers } }));
  await sdk.ping();
  const { tools } = await sdk.listTools();
  for (const name of ['list_projects', 'get_connection_info', 'read', 'create_project', 'edit_project_files', 'suggest']) {
    assert.ok(tools.some(tool => tool.name === name), name);
  }
  const post = async (method, params) => {
    const response = await fetch(origin + '/mcp', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    await response.text();
    return response.status;
  };
  for (const { name } of tools) assert.equal(await post('tools/call', { name, arguments: {} }), 403, name);
  assert.equal(await post('resources/read', { uri: 'test:gamma' }), 403);
  assert.equal(await post('unknown/method', {}), 403);
  assert.ok(tokens.revoke(f.owner, probe.id));
  assert.equal(await post('tools/list', {}), 401);
});

test('project consent is an explicit owned subset with one binding per rendered form', async t => {
  const f = await fixture(t);
  const { requestId } = f.start();
  assert.throws(() => f.auth().open(requestId, f.owner.token, { projectIds: ['alpha', 'private'] }), { code: 'access-denied' });
  const offered = f.auth().open(requestId, f.owner.token, { projectIds: ['beta', 'alpha'] });
  assert.deepEqual(offered.projectIds, ['beta', 'alpha']);
  assert.equal(offered.projectId, undefined);
  for (const selection of [[], ['beta', 'beta'], ['alpha', 'gamma'], ['foreign'], Array.from({ length: 21 }, (_, i) => 'x' + i)]) {
    assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: offered.confirmation,
      decision: 'approve', projectIds: selection }), invalidSelection);
  }
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: offered.confirmation,
    decision: 'approve', projectIds: ['beta'], taskIds: [1] }), invalidSelection);
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: offered.confirmation,
    decision: 'approve', projectIds: ['beta'], sourceFileIndexes: [0] }), invalidSelection);
  assert.throws(() => f.auth().decide(requestId, f.other.token, { confirmation: offered.confirmation,
    decision: 'approve', projectIds: ['alpha'] }), { code: 'review-session-changed' });

  const advanced = f.auth().open(requestId, f.owner.token, { projectId: 'gamma', taskIds: [1] });
  assert.equal(advanced.projectIds, undefined);
  assert.deepEqual(advanced.taskIds, [1]);
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: offered.confirmation,
    decision: 'approve', projectIds: ['alpha'] }), { code: 'mcp-confirmation-required' });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: advanced.confirmation,
    decision: 'approve', projectIds: ['alpha'] }), invalidSelection);
  const current = f.auth().open(requestId, f.owner.token, { projectIds: ['beta', 'alpha'] });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: advanced.confirmation,
    decision: 'approve', taskIds: [1] }), { code: 'mcp-confirmation-required' });
  f.move('alpha', f.other);
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: current.confirmation,
    decision: 'approve', projectIds: ['alpha', 'beta'] }), { code: 'access-denied' });
  const complete = f.auth().decide(requestId, f.owner.token, { confirmation: current.confirmation, decision: 'approve', projectIds: ['beta'] });
  assert.deepEqual(Object.keys(complete).sort(), ['code', 'redirectUri', 'state']);
  const tokens = f.exchange(complete.code);
  assert.equal(tokens.expires_in, 15 * 60);
  const scope = f.access(tokens.access_token);
  assert.deepEqual(scope.projectIds, ['beta']);
  assert.equal(scope.accountId, f.owner.accountId);
  assert.equal(scope.projectId, undefined);
  assert.equal(scope.taskIds, undefined);
  assert.equal(scope.sourceFiles, undefined);
  assert.equal(f.db.prepare('SELECT 1 FROM latex_mcp_oauth_grants WHERE grant_id = ?').get(scope.grantId), undefined);
  const bound = f.db.prepare('SELECT all_projects, grantor_id FROM latex_mcp_oauth_project_grants WHERE grant_id = ?').get(scope.grantId);
  assert.equal(bound.all_projects, 0);
  assert.equal(bound.grantor_id, f.owner.accountId);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_granted_tasks WHERE grant_id = ?').get(scope.grantId).n, 0);
});

test('binds OAuth history to selected ownership, credential issuance and the exact unchanged project selection', async t => {
  const f = await fixture(t);
  const { owner } = f;
  const update = (id, projects, options) => f.grants().updateProjects(id, projects, owner.checkpoint, owner.verify, options);
  const legacy = f.granularConnection();
  assert.equal(f.access(legacy.access_token).allowHistory, undefined);
  const pending = f.start();
  const offer = f.auth().open(pending.requestId, owner.token, { projectIds: ['alpha', 'beta', 'foreign'], allowHistory: true, allowAllProjects: true });
  const decide = selection => f.auth().decide(pending.requestId, owner.token, { confirmation: offer.confirmation, decision: 'approve',
    allowHistory: true, ...selection });
  assert.throws(() => decide({ projectIds: [], allProjects: true }), invalidSelection);
  assert.throws(() => decide({ projectIds: ['alpha', 'foreign'] }), { code: 'access-denied' });
  const unapproved = f.projectConnection(['foreign']);
  f.move('foreign', owner);
  assert.equal(f.refresh(unapproved.refresh_token, historyScope).scope, baseReadScope);

  const issued = f.exchange(decide({ projectIds: ['alpha'] }).code);
  assert.equal(issued.scope, historyScope);
  const current = () => f.access(issued.access_token);
  assert.equal(current().allowHistory, true);
  assert.equal(current().scope, 'review:read ' + latexMcpHistoryScope);
  assert.equal(current().allowProposals, undefined);
  f.restart();
  const { grantId } = current();
  assert.equal(update(grantId, ['alpha'], { allowHistory: true }).allowHistory, true);
  assert.throws(() => update(grantId, ['alpha', 'beta'], { allowHistory: true }), { code: 'mcp-history-selection' });
  assert.deepEqual(current().projectIds, ['alpha']);
  const refreshed = f.refresh(issued.refresh_token);
  assert.equal(refreshed.scope, historyScope);
  const narrower = f.refresh(refreshed.refresh_token, baseReadScope);
  assert.equal(narrower.scope, baseReadScope);
  assert.equal(f.refresh(narrower.refresh_token, historyScope).scope, baseReadScope);
  assert.equal(update(grantId, ['alpha', 'beta'], { allowHistory: false }).allowHistory, undefined);
  assert.equal(current().allowHistory, undefined);
  assert.equal(f.access(refreshed.access_token).allowHistory, undefined);
  assert.throws(() => update(grantId, ['alpha', 'beta'], { allowHistory: true }), { code: 'mcp-history-selection' });
  assert.equal(current().scope, 'review:read');

  const another = f.exchange(f.historyCode(['alpha', 'beta']));
  assert.equal(f.access(another.access_token).allowHistory, true);
  f.db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)').run('alpha', owner.accountId, 'viewer');
  f.move('alpha', f.other);
  assert.deepEqual(f.access(another.access_token).projectIds, ['alpha', 'beta']);
  assert.equal(f.access(another.access_token).allowHistory, undefined);
  f.move('alpha', owner);
  assert.equal(f.refresh(another.refresh_token, historyScope).scope, baseReadScope);
  const confirmedAgain = f.exchange(f.historyCode());
  assert.equal(f.access(confirmedAgain.access_token).allowHistory, true);
  assert.equal(f.access(another.access_token).allowHistory, undefined);
  assert.equal(current().allowHistory, undefined);
});

function savedChangeReader(f) {
  const { access_token: credential } = f.projectConnection(['gamma']);
  return (grantId, selection = {}, grants = f.grants()) => {
    const result = grants.authorization.authenticate(credential, resource, () => ({
      connection: grants.readEligibleSavedChangeConnection({
        projectId: 'alpha', grantId, ownerId: f.owner.accountId, time: initialTime, ...selection,
      }),
    }));
    assert.ok(result);
    return result.connection;
  };
}

test('saved change eligibility requires a live selected-project OAuth grant from the current owner', async t => {
  const f = await fixture(t);
  const eligible = savedChangeReader(f);
  const tokens = f.exchange(f.historyCode(['alpha', 'beta']));
  const { grantId } = f.access(tokens.access_token);
  const connection = eligible(grantId);
  assert.deepEqual(connection, { clientId, historyEpoch: connection.historyEpoch });
  assert.match(connection.historyEpoch, /^[a-f0-9-]{36}$/u);
  assert.deepEqual(eligible(grantId, { projectId: 'beta' }), connection);
  assert.equal(eligible(grantId, { projectId: 'gamma' }), null);
  assert.equal(eligible(grantId, { ownerId: f.other.accountId }), null);
  assert.equal(eligible(grantId, { projectId: 'foreign', ownerId: f.other.accountId }), null);
  assert.equal(eligible(grantId, { projectId: [] }), null);
  assert.equal(eligible(grantId, { time: NaN }), null);
  assert.equal(eligible(tokens.access_token), null);
  assert.throws(() => f.grants().readEligibleSavedChangeConnection({}), TypeError);

  const basic = f.access(f.projectConnection(['alpha']).access_token);
  const legacy = f.access(f.granularConnection().access_token);
  const { requestId } = f.start();
  const offer = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'], allowAllProjects: true });
  const allCode = f.auth().decide(requestId, f.owner.token, { confirmation: offer.confirmation, decision: 'approve',
    projectIds: [], allProjects: true }).code;
  const all = f.access(f.exchange(allCode).access_token);
  const pat = f.store.mcpPersonalTokens.create({ accountId: f.owner.accountId }, {
    name: 'History fixture PAT', projectIds: ['alpha'], days: 7, permissions: ['source', 'history:read'],
  });
  for (const grant of [basic.grantId, all.grantId, pat.id]) assert.equal(eligible(grant), null);
  assert.equal(eligible(legacy.grantId, { projectId: 'gamma' }), null);

  f.db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)').run('alpha', f.owner.accountId, 'editor');
  f.move('alpha', f.other);
  assert.equal(eligible(grantId), null);
  assert.equal(eligible(grantId, { ownerId: f.other.accountId }), null);
  assert.equal(f.access(tokens.access_token).projectIds.includes('alpha'), true);
  f.move('alpha', f.owner);
  assert.equal(eligible(grantId), null);
});

test('saved change eligibility checks the authoritative epoch, project selection, expiry and revocation', async t => {
  const f = await fixture(t);
  const eligible = savedChangeReader(f);
  const tokens = f.exchange(f.historyCode(['alpha', 'beta']));
  const { grantId } = f.access(tokens.access_token);
  const expiry = f.db.prepare('SELECT expires_ms FROM latex_mcp_oauth_project_grants WHERE grant_id = ?').get(grantId).expires_ms;
  const connection = eligible(grantId);
  assert.deepEqual(eligible(grantId, { time: expiry - 1 }), connection);
  assert.equal(eligible(grantId, { time: expiry }), null);

  const historyEpoch = '02110211-0211-4211-8211-021102110211';
  f.db.prepare('UPDATE latex_mcp_oauth_project_history_permissions SET epoch = ? WHERE grant_id = ?').run(historyEpoch, grantId);
  assert.notEqual(historyEpoch, connection.historyEpoch);
  assert.deepEqual(eligible(grantId), { clientId, historyEpoch });
  assert.equal(f.access(tokens.access_token).allowHistory, undefined);
  assert.ok(f.grants().updateProjects(grantId, ['beta'], f.owner.checkpoint, f.owner.verify, { allowHistory: false }));
  assert.equal(eligible(grantId), null);
  assert.equal(eligible(grantId, { projectId: 'beta' }), null);

  const next = f.access(f.exchange(f.historyCode()).access_token).grantId;
  assert.ok(eligible(next));
  assert.equal(f.grants().revoke(next, f.owner.checkpoint, f.owner.verify), true);
  assert.equal(eligible(next), null);
});

test('saved change eligibility applies the existing named metadata client policy', async t => {
  const f = await fixture(t, { mcpPolicy: { ...policy, cimd: true } });
  const eligible = savedChangeReader(f);
  const metadataClientId = 'https://metadata.scope.test/client.json';
  const metadataRedirect = 'https://metadata.scope.test/callback';
  const client = { clientId: metadataClientId, name: 'Metadata fixture', authMethod: 'none', redirectUris: new Set([metadataRedirect]) };
  const { requestId } = f.auth().start({ clientId: metadataClientId, redirectUri: metadataRedirect, resource,
    responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' }, client);
  const offer = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'], allowHistory: true });
  const { code } = f.auth().decide(requestId, f.owner.token, { confirmation: offer.confirmation, decision: 'approve',
    projectIds: ['alpha'], allowHistory: true });
  const tokens = f.auth().exchange({ clientId: metadataClientId, redirectUri: metadataRedirect, resource, code, codeVerifier: verifier }, client);
  const { grantId } = f.access(tokens.access_token);
  assert.equal(eligible(grantId).clientId, metadataClientId);

  const restricted = openLatexCloudStore(f.path, { mcpOAuthGrants: policy, now: () => initialTime });
  try { assert.equal(eligible(grantId, {}, restricted.mcpOAuthGrants), null); }
  finally { restricted.close(); }
});

test('account management edits the same project token and transfer or deletion permanently retires removed projects', async t => {
  const f = await fixture(t);
  const tokens = f.projectConnection(['beta', 'alpha']);
  const scope = f.access(tokens.access_token);
  const granular = f.granularConnection();
  const oldScope = f.access(granular.access_token);
  assert.deepEqual(scope.projectIds, ['alpha', 'beta']);
  assert.deepEqual(f.grants().listOwned(f.owner.checkpoint, f.owner.verify).grants.map(({ grantId }) => grantId).sort(),
    [scope.grantId, oldScope.grantId].sort());
  assert.deepEqual(f.grants().listOwned(f.other.checkpoint, f.other.verify), { grants: [], next: null });
  assert.throws(() => f.grants().listOwned(f.owner.checkpoint, f.other.verify), { code: 'review-session-changed' });
  assert.equal(f.grants().updateProjects(scope.grantId, ['foreign'], f.other.checkpoint, f.other.verify), null);
  assert.equal(f.grants().updateProjects(oldScope.grantId, ['alpha'], f.owner.checkpoint, f.owner.verify), null);
  assert.throws(() => f.grants().updateProjects(scope.grantId, [], f.owner.checkpoint, f.owner.verify), invalidSelection);
  assert.throws(() => f.grants().updateProjects(scope.grantId, ['alpha', 'private'], f.owner.checkpoint, f.owner.verify), { code: 'access-denied' });
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['alpha', 'beta']);
  assert.deepEqual(f.grants().updateProjects(scope.grantId, ['gamma', 'beta', 'alpha'], f.owner.checkpoint, f.owner.verify).projectIds,
    ['alpha', 'beta', 'gamma']);
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['alpha', 'beta', 'gamma']);
  assert.deepEqual(f.grants().updateProjects(scope.grantId, ['beta', 'alpha'], f.owner.checkpoint, f.owner.verify).projectIds, ['alpha', 'beta']);
  f.move('alpha', f.other);
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['beta']);
  f.move('alpha', f.owner);
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['beta']);
  f.db.prepare("DELETE FROM latex_project_members WHERE project_id = 'alpha'").run();
  f.db.prepare("DELETE FROM latex_projects WHERE id = 'alpha'").run();
  assert.equal(f.db.prepare('SELECT project_id FROM latex_mcp_oauth_granted_projects WHERE grant_id = ?').get(scope.grantId).project_id, 'beta');
  f.restart();
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['beta']);
  f.move('beta', f.other);
  assert.equal(f.access(tokens.access_token), null);
  assert.throws(() => f.refresh(tokens.refresh_token), invalidGrant);
  f.move('beta', f.owner);
  assert.equal(f.access(tokens.access_token), null);
  assert.equal(f.grants().updateProjects(scope.grantId, ['beta'], f.owner.checkpoint, f.owner.verify), null);
  assert.deepEqual(f.access(granular.access_token), oldScope);
  assert.equal(f.grants().revoke(oldScope.grantId, f.other.checkpoint, f.other.verify), false);
  assert.equal(f.grants().revoke(oldScope.grantId, f.owner.checkpoint, f.owner.verify), true);
  assert.equal(f.access(granular.access_token), null);
});

test('upgrades the project refresh index for an existing grant and prunes only its expired receipt', async t => {
  const f = await fixture(t);
  const first = f.projectConnection(['alpha']);
  const other = f.projectConnection(['beta']);
  const firstGrant = f.access(first.access_token).grantId;
  const otherGrant = f.access(other.access_token).grantId;
  const cutoff = initialTime - 30 * day;
  const table = 'latex_mcp_oauth_project_refresh';
  f.db.exec(`
    DROP INDEX IF EXISTS latex_mcp_oauth_project_refresh_grant_history;
    CREATE INDEX IF NOT EXISTS latex_mcp_oauth_project_refresh_grant ON ${table}(grant_id);
  `);
  const addReceipt = f.db.prepare(`INSERT INTO ${table}
    (digest, grant_id, client_id, resource, redirect_uri, used, used_at_ms) VALUES (?, ?, ?, ?, ?, 1, ?)`);
  const tokenDigest = (name) => createHash('sha256').update(name).digest('hex');
  addReceipt.run(tokenDigest('expired receipt'), firstGrant, clientId, resource, redirectUri, cutoff);
  addReceipt.run(tokenDigest('retained receipt'), firstGrant, clientId, resource, redirectUri, cutoff + 1);
  addReceipt.run(tokenDigest('other expired receipt'), otherGrant, clientId, resource, redirectUri, cutoff);

  f.restart();
  const reopened = new DatabaseSync(f.path, { readOnly: true });
  try {
    const details = reopened.prepare(`EXPLAIN QUERY PLAN DELETE FROM ${table}
      WHERE grant_id = ? AND used = 1 AND used_at_ms <= ?`).all(firstGrant, cutoff).map(({ detail }) => detail).join(' ');
    assert.match(details, /grant_id=\? AND used=\? AND used_at_ms<\?/u);
    assert.equal(reopened.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'index'
      AND name = 'latex_mcp_oauth_project_refresh_grant'`).get(), undefined);
  } finally { reopened.close(); }

  const next = f.refresh(first.refresh_token);
  assert.deepEqual(f.access(next.access_token).projectIds, ['alpha']);
  assert.deepEqual(f.access(other.access_token).projectIds, ['beta']);
  const receipt = f.db.prepare(`SELECT grant_id, used_at_ms FROM ${table} WHERE digest = ?`);
  assert.equal(receipt.get(tokenDigest('expired receipt')), undefined);
  assert.equal(receipt.get(tokenDigest('retained receipt')).used_at_ms, cutoff + 1);
  assert.equal(receipt.get(tokenDigest('other expired receipt')).grant_id, otherGrant);
  f.restart();
  assert.deepEqual(f.access(next.access_token).projectIds, ['alpha']);
});

test('only a valid, unused project refresh extends the thirty-day window', async t => {
  const f = await fixture(t);
  const subscribed = f.projectConnection(['alpha', 'beta']);
  const granular = f.granularConnection();
  const short = f.projectConnection(['gamma'], false);
  assert.equal(short.refresh_token, undefined);
  assert.equal(short.expires_in, 15 * 60);
  assert.equal(f.access(subscribed.access_token).expiresAt, new Date(initialTime + 30 * day).toISOString());
  assert.equal(f.access(granular.access_token).expiresAt, new Date(initialTime + 30 * day).toISOString());

  f.advance(29);
  f.restart();
  const aroundFirstExpiry = f.refresh(subscribed.refresh_token);
  assert.equal(aroundFirstExpiry.expires_in, 15 * 60);
  assert.equal(f.access(aroundFirstExpiry.access_token).expiresAt, new Date(initialTime + 59 * day).toISOString());
  const granularDay29 = f.refresh(granular.refresh_token);
  assert.equal(f.access(granularDay29.access_token).expiresAt, new Date(initialTime + 30 * day).toISOString());
  f.advance(2);
  assert.throws(() => f.refresh(granularDay29.refresh_token), invalidGrant);
  const afterDay30 = f.refresh(aroundFirstExpiry.refresh_token);
  const surviving = f.access(afterDay30.access_token);
  assert.deepEqual(surviving.projectIds, ['alpha', 'beta']);
  assert.equal(surviving.expiresAt, new Date(initialTime + 61 * day).toISOString());
  f.advance(29);
  const newWindow = f.refresh(afterDay30.refresh_token);
  assert.equal(f.access(newWindow.access_token).expiresAt, new Date(initialTime + 90 * day).toISOString());
  // This first token was rotated 31 days ago. Its pruned digest is invalid and cannot retire the current connection.
  assert.throws(() => f.refresh(subscribed.refresh_token), invalidGrant);
  assert.deepEqual(f.access(newWindow.access_token).projectIds, ['alpha', 'beta']);
  // A recent replay still retires this connection and cannot be used to extend its window.
  assert.throws(() => f.refresh(afterDay30.refresh_token), invalidGrant);
  assert.equal(f.access(newWindow.access_token), null);
  assert.throws(() => f.refresh(newWindow.refresh_token), invalidGrant);
});

test('expired connections stay gone and the owner may explicitly close a different active project connection', async t => {
  const f = await fixture(t);
  const first = f.projectConnection(['alpha']);
  f.advance(29);
  const secondOwner = f.login('scope-owner');
  const start = f.start();
  const view = f.auth().open(start.requestId, secondOwner.token, { projectIds: ['beta'] });
  const confirmed = f.auth().decide(start.requestId, secondOwner.token, { confirmation: view.confirmation, decision: 'approve', projectIds: ['beta'] });
  const second = f.exchange(confirmed.code);
  f.advance(1);
  assert.throws(() => f.refresh(first.refresh_token), invalidGrant);
  const active = f.refresh(second.refresh_token);
  const current = f.access(active.access_token);
  assert.deepEqual(current.projectIds, ['beta']);
  const currentOwner = f.login('scope-owner');
  const currentOther = f.login('scope-other');
  assert.equal(f.grants().revoke(current.grantId, currentOther.checkpoint, currentOther.verify), false);
  assert.equal(f.grants().revoke(current.grantId, currentOwner.checkpoint, currentOwner.verify), true);
  assert.equal(f.access(active.access_token), null);
  assert.throws(() => f.refresh(active.refresh_token), invalidGrant);
});

test('new rows and pending consent fail closed to the previous authorization reader when provided', async t => {
  const f = await fixture(t);
  const project = f.projectConnection(['alpha', 'beta']);
  const granular = f.granularConnection();
  const { requestId } = f.start();
  const pending = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'] });
  const scope = f.access(project.access_token);
  const granularScope = f.access(granular.access_token);
  const priorRead = f.db.prepare('SELECT grant_id FROM latex_mcp_oauth_grants WHERE grant_id = ? AND revoked = 0');
  assert.equal(priorRead.get(scope.grantId), undefined);
  assert.equal(priorRead.get(granularScope.grantId).grant_id, granularScope.grantId);
  if (process.env.FELLOWERA_TEST_PREVIOUS_OAUTH_STORE) {
    const script = [
      "import assert from 'node:assert/strict';",
      "import { readFileSync } from 'node:fs';",
      'const [source, path] = process.argv.slice(1);',
      "const { openLatexCloudStore } = await import(source);",
      "const input = JSON.parse(readFileSync(0, 'utf8'));",
      'const store = openLatexCloudStore(path, { now: () => input.time, mcpOAuthGrants: input.policy });',
      'try {',
      '  const grants = store.mcpOAuthGrants;',
      '  const auth = grants.authorization;',
      '  assert.equal(grants.read(input.clientId, input.projectGrantId), null);',
      '  assert.equal(auth.authenticate(input.project.access_token, input.resource), null);',
      '  assert.throws(() => auth.refresh({clientId: input.clientId, resource: input.resource, refreshToken: input.project.refresh_token}), {code:"mcp-invalid-grant"});',
      '  assert.throws(() => auth.decide(input.requestId,input.session,{confirmation:input.confirmation,decision:"approve",taskIds:[1]}), {code:"mcp-grant-input"});',
      '  assert.deepEqual(auth.authenticate(input.granular.access_token,input.resource).taskIds, [1]);',
      '  console.log("Previous runtime denied the project scope and retained the granular grant.");',
      '} finally { store.close(); }',
    ].join('\n');
    const previous = spawnSync(process.execPath, ['--input-type=module', '-e', script, process.env.FELLOWERA_TEST_PREVIOUS_OAUTH_STORE, f.path],
      { input: JSON.stringify({ time: initialTime, project, granular, projectGrantId: scope.grantId, resource, clientId, policy,
        session: f.owner.token, requestId, confirmation: pending.confirmation }), encoding: 'utf8', timeout: 10_000 });
    assert.ifError(previous.error);
    assert.equal(previous.status, 0, previous.stderr);
    t.diagnostic(previous.stdout.trim());
  }
  f.restart();
  assert.deepEqual(f.access(project.access_token).projectIds, ['alpha', 'beta']);
  assert.deepEqual(f.access(granular.access_token).taskIds, [1]);
});

test('all-project consent can start empty and retains a live-catalog marker without storing individual project links', async t => {
  const f = await fixture(t);
  const emptyAccount = f.login('future-author');
  const initiated = f.start();
  const view = f.auth().open(initiated.requestId, emptyAccount.token, { projectIds: [], allowAllProjects: true });
  assert.deepEqual(view.projectIds, []);
  assert.throws(() => f.auth().decide(initiated.requestId, emptyAccount.token, { confirmation: view.confirmation,
    decision: 'approve', projectIds: ['private'], allProjects: true }), invalidSelection);
  const authorized = f.auth().decide(initiated.requestId, emptyAccount.token, { confirmation: view.confirmation,
    decision: 'approve', projectIds: [], allProjects: true });
  const tokens = f.exchange(authorized.code);
  const empty = f.access(tokens.access_token);
  assert.equal(empty.allProjects, true);
  assert.deepEqual(empty.projectIds, []);

  const add = f.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  const share = f.db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)');
  const unshare = f.db.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?');
  add.run('future-draft', emptyAccount.accountId);
  add.run('member-draft', f.other.accountId);
  assert.equal(f.access(tokens.access_token).allProjects, true);
  share.run('member-draft', emptyAccount.accountId, 'editor');
  assert.deepEqual(f.access(tokens.access_token).projectIds, []);
  f.db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?")
    .run('member-draft', emptyAccount.accountId);
  assert.deepEqual(f.access(tokens.access_token).projectIds, []);

  const selection = f.start();
  const listed = f.auth().open(selection.requestId, emptyAccount.token, { projectIds: ['member-draft', 'future-draft'] });
  assert.throws(() => f.auth().decide(selection.requestId, emptyAccount.token, { confirmation: listed.confirmation,
    decision: 'approve', projectIds: [], allProjects: true }), invalidSelection);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_granted_projects WHERE grant_id = ?').get(empty.grantId).n, 0);
  const memberApproved = f.auth().decide(selection.requestId, emptyAccount.token, { confirmation: listed.confirmation,
    decision: 'approve', projectIds: ['member-draft', 'future-draft'] });
  const selected = f.exchange(memberApproved.code);
  assert.deepEqual(f.access(selected.access_token).projectIds, ['future-draft', 'member-draft']);

  unshare.run('member-draft', emptyAccount.accountId);
  assert.equal(f.access(tokens.access_token).allProjects, true);
  assert.deepEqual(f.access(selected.access_token).projectIds, ['future-draft']);
  share.run('member-draft', emptyAccount.accountId, 'viewer');
  assert.deepEqual(f.access(tokens.access_token).projectIds, []);
  assert.deepEqual(f.access(selected.access_token).projectIds, ['future-draft']);
  assert.equal(f.grants().updateProjects(empty.grantId, ['member-draft'], emptyAccount.checkpoint, emptyAccount.verify).allProjects, undefined);
  assert.deepEqual(f.access(tokens.access_token).projectIds, ['member-draft']);
  assert.throws(() => f.grants().updateProjects(empty.grantId, ['member-draft'], emptyAccount.checkpoint, emptyAccount.verify,
    { allProjects: true }), invalidSelection);
  assert.equal(f.grants().updateProjects(empty.grantId, [], emptyAccount.checkpoint, emptyAccount.verify, { allProjects: true }).allProjects, true);
  f.restart();
  assert.equal(f.access(tokens.access_token).allProjects, true);
  assert.deepEqual(f.access(tokens.access_token).projectIds, []);
  assert.deepEqual(f.grants().listOwned(emptyAccount.checkpoint, emptyAccount.verify).grants.map(grant => grant.grantId).sort(),
    [empty.grantId, f.access(selected.access_token).grantId].sort());
});

test('proposal scope requires the rendered opt-in and remains bound to the scope of each access token', async t => {
  const f = await fixture(t);
  const { requestId } = f.start();
  const readView = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'] });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { confirmation: readView.confirmation,
    decision: 'approve', projectIds: ['alpha'], allowProposals: true }), invalidSelection);
  const offer = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'], allowProposals: true });
  const approval = f.auth().decide(requestId, f.owner.token, { confirmation: offer.confirmation,
    decision: 'approve', projectIds: ['alpha'], allowProposals: true });
  const writable = f.exchange(approval.code);
  assert.equal(writable.scope, 'review:read review:propose offline_access');
  const scope = f.access(writable.access_token);
  assert.equal(scope.allowProposals, true);
  assert.equal(f.auth().authenticate(writable.access_token, resource, allowed => allowed.grantId, true), scope.grantId);

  const narrowed = f.auth().refresh({ clientId, resource, refreshToken: writable.refresh_token, scope: 'review:read offline_access' });
  assert.equal(narrowed.scope, 'review:read offline_access');
  assert.equal(f.access(narrowed.access_token).allowProposals, undefined);
  assert.equal(f.auth().authenticate(narrowed.access_token, resource, () => assert.fail('Read-only token entered a write callback'), true), null);
  f.grants().updateProjects(scope.grantId, ['alpha'], f.owner.checkpoint, f.owner.verify, { allowProposals: false });
  assert.equal(f.auth().authenticate(writable.access_token, resource, () => assert.fail('Revoked proposal mode entered a write callback'), true), null);
  const afterDisable = f.refresh(narrowed.refresh_token);
  assert.equal(afterDisable.scope, 'review:read offline_access');
  f.grants().updateProjects(scope.grantId, ['alpha'], f.owner.checkpoint, f.owner.verify, { allowProposals: true });
  assert.equal(f.access(afterDisable.access_token).allowProposals, undefined);
  const afterEnable = f.refresh(afterDisable.refresh_token);
  assert.match(afterEnable.scope, /review:propose/u);
  assert.equal(f.access(afterEnable.access_token).allowProposals, true);
});

test('reads explicitly shared worksheet evidence under an independent live project consent', async t => {
  const f = await fixture(t);
  const principal = { accountId: f.owner.accountId };
  const path = 'paper.tex';
  const quote = 'The relative change was 6.5\\%.';
  const fileDigest = createHash('sha256').update(quote).digest('hex');
  const anchor = { path, from: 0, to: quote.length, fileDigest };
  const source = { kind: 'workbook', name: 'trials.xlsx', sheet: 'Sheet1', range: 'B9:C10', revision: 'sha256:' + '1'.repeat(64),
    sourceRows: 2, sourceColumns: 2, rows: [[
      { cell: 'B9', value: '0.412', originalFormula: 'AVERAGE(B2:B8)', usedFormulaCache: true },
      { cell: 'C9', value: '0.387', originalFormula: 'AVERAGE(C2:C8)', usedFormulaCache: true },
    ], [{ cell: 'B10', value: '0.0645994832041343', originalFormula: '(B9-C9)/C9', usedFormulaCache: true }]] };
  function share(projectId, label) {
    const doc = new Y.Doc();
    try {
      putProject(doc, { main: path, files: { [path]: quote, 'private.tex': 'Unshared manuscript sentinel.' } });
      f.store.commitSnapshot(principal, { projectId, operationId: 'saved', expectedRevision: 0,
        payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    } finally { doc.destroy(); }
    const { event: { threadId } } = f.store.commitReviewAction(principal, projectId, 'note', { type: 'thread', aiAccess: true, revision: 1,
      anchor: { path, from: 0, to: quote.length, quote }, body: 'Check the derivation.' }, 'Author');
    const { task: { id: taskId } } = f.store.commitAiTask(principal, projectId, 'task', { type: 'create', revision: 1,
      threadIds: [threadId], instructions: 'Review the derivation.' }, 'Author');
    const evidence = { recordId: 'worksheet-proof', label, assessment: 'direct', anchor, source };
    const { receipt } = f.store.shareCloudTaskEvidence(principal, projectId, taskId, 'evidence',
      { type: 'share', threadId, revision: 1, evidence }, 'Author');
    return { receipt, evidence };
  }
  const { receipt, evidence } = share('alpha', 'Published means');
  const sibling = share('beta', 'Other project sentinel');
  assert.equal(receipt.id, sibling.receipt.id);
  assert.equal(receipt.taskId, sibling.receipt.taskId);
  const { taskId } = receipt;

  const connection = f.projectConnection(['alpha']);
  const { grantId } = f.access(connection.access_token);
  const scope = () => f.access(connection.access_token);
  const read = (projectId, evidenceId, requestedTask = taskId) => f.auth().authenticate(connection.access_token, resource, current => {
    const context = f.store.mcpProjectContext(current, projectId, 'evidence');
    return f.store.readMcpConnectionEvidence(context, { taskId: requestedTask, evidenceId });
  });
  const change = (ids, options) => f.grants().updateProjects(grantId, ids, f.owner.checkpoint, f.owner.verify, options);
  assert.equal(scope().allowEvidence, undefined);
  assert.throws(() => read('alpha'), { code: 'access-denied' });
  assert.equal(f.grants().updateProjects(grantId, ['alpha'], f.other.checkpoint, f.other.verify, { allowEvidence: true }), null);
  assert.equal(change(['alpha'], { allowEvidence: true }).allowEvidence, true);
  assert.deepEqual(read('alpha'), { projectId: 'alpha', taskId, evidence: [receipt] });
  assert.deepEqual(read('alpha', receipt.id), { ...receipt, evidence });
  assert.throws(() => read('alpha', receipt.id, taskId + 1), { code: 'access-denied' });
  assert.throws(() => read('beta', sibling.receipt.id), { code: 'access-denied' });
  assert.throws(() => f.store.readMcpConnectionEvidence({ projectId: 'alpha', wholeProject: true }, { taskId }), /authorization transaction/u);
  assert.equal(f.auth().authenticate(connection.access_token, resource, () => assert.fail('Evidence obtained a write capability.'), true), null);
  assert.equal(f.store.projectInfo(principal, 'alpha').revision, 1);

  f.restart();
  assert.deepEqual(read('alpha', receipt.id), { ...receipt, evidence });
  assert.equal(change(['alpha']).allowEvidence, true);
  assert.equal(change(['alpha', 'beta']).allowEvidence, undefined);
  assert.throws(() => read('beta', sibling.receipt.id), { code: 'access-denied' });
  change(['alpha'], { allowEvidence: true });
  f.db.prepare('INSERT INTO latex_mcp_oauth_granted_projects VALUES (?, ?)').run(grantId, 'beta');
  assert.equal(scope().allowEvidence, undefined);
  change(['alpha'], { allowEvidence: true });
  change(['alpha'], { allowEvidence: false });
  assert.throws(() => read('alpha'), { code: 'access-denied' });

  const { requestId } = f.start();
  const offer = f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'] });
  const { code } = f.auth().decide(requestId, f.owner.token, { confirmation: offer.confirmation,
    decision: 'approve', projectIds: ['alpha'], allowEvidence: true });
  assert.equal(f.access(f.exchange(code).access_token).allowEvidence, true);
  assert.equal(f.access(f.granularConnection().access_token).allowEvidence, undefined);
  change(['alpha'], { allowEvidence: true });
  assert.equal(f.store.revokeCloudTaskEvidence(principal, 'alpha', taskId, receipt.id), true);
  assert.deepEqual(read('alpha').evidence, []);
  assert.throws(() => read('alpha', receipt.id), { code: 'cloud-evidence-missing' });
  f.store.commitAiTask(principal, 'alpha', 'cancel-evidence-task', { type: 'cancel', taskId }, 'Author');
  assert.throws(() => read('alpha'), { code: 'access-denied' });
});

test('requires separate selected editing projects for OAuth working-draft consent', async t => {
  const f = await fixture(t);
  const old = f.projectConnection(['alpha']);
  const { grantId } = f.access(old.access_token);
  assert.equal(f.access(old.access_token).allowWorkingDraft, undefined);
  assert.equal(f.access(f.granularConnection().access_token).allowWorkingDraft, undefined);

  const { requestId } = f.start();
  const approval = { decision: 'approve', projectIds: ['foreign'], allowWorkingDraft: true };
  const unoffered = f.auth().open(requestId, f.owner.token, { projectIds: ['foreign'] });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { ...approval, confirmation: unoffered.confirmation }), invalidSelection);
  const offer = f.auth().open(requestId, f.owner.token, { projectIds: ['foreign'], allowAllProjects: true, allowWorkingDraft: true });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { ...approval, confirmation: offer.confirmation,
    projectIds: [], allProjects: true }), invalidSelection);
  f.db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = 'foreign' AND account_id = ?").run(f.owner.accountId);
  assert.throws(() => f.auth().decide(requestId, f.owner.token, { ...approval, confirmation: offer.confirmation }), { code: 'access-denied' });
  f.db.prepare("UPDATE latex_project_members SET role = 'editor' WHERE project_id = 'foreign' AND account_id = ?").run(f.owner.accountId);
  const decision = f.auth().decide(requestId, f.owner.token, { ...approval, confirmation: offer.confirmation });
  const approved = f.exchange(decision.code);
  assert.equal(approved.scope, 'review:read offline_access');
  assert.deepEqual(f.access(approved.access_token).projectIds, ['foreign']);
  assert.equal(f.access(approved.access_token).allowWorkingDraft, true);
  assert.equal(f.access(approved.access_token).allowEvidence, undefined);
  assert.equal(f.access(approved.access_token).allowProposals, undefined);

  const update = (projectIds, flags) => f.grants().updateProjects(grantId, projectIds, f.owner.checkpoint, f.owner.verify, flags);
  assert.equal(update(['alpha'], { allowWorkingDraft: true }).allowWorkingDraft, true);
  f.restart();
  assert.equal(f.access(old.access_token).allowWorkingDraft, true);
  assert.equal(f.access(f.refresh(approved.refresh_token).access_token).allowWorkingDraft, true);
  f.db.prepare('INSERT INTO latex_mcp_oauth_granted_projects VALUES (?, ?)').run(grantId, 'beta');
  assert.equal(f.access(old.access_token).allowWorkingDraft, undefined);
  assert.equal(update(['alpha'], { allowWorkingDraft: true }).allowWorkingDraft, true);
  assert.equal(update(['alpha']).allowWorkingDraft, true);
  assert.equal(update(['alpha'], { allowWorkingDraft: false }).allowWorkingDraft, undefined);
  assert.equal(update(['alpha'], { allowWorkingDraft: true }).allowWorkingDraft, true);
  assert.throws(() => update([], { allProjects: true, allowWorkingDraft: true }), invalidSelection);
  assert.equal(update([], { allProjects: true }).allowWorkingDraft, undefined);
  assert.equal(f.access(old.access_token).allProjects, true);
  assert.equal(f.access(old.access_token).allowWorkingDraft, undefined);
});

test('binds evidence proposals to initial project consent and a live issuance', async t => {
  const f = await fixture(t);
  const access = (token, permission) => f.auth().authenticate(token, resource, undefined, permission);
  const initial = f.projectConnection(['alpha']);
  const manual = f.granularConnection();
  const update = (grantId, projectIds, flags) =>
    f.grants().updateProjects(grantId, projectIds, f.owner.checkpoint, f.owner.verify, flags);
  const optIn = { allowEvidenceProposals: true };
  const oldGrantId = f.access(initial.access_token).grantId;
  assert.equal(update(oldGrantId, ['alpha'], optIn).allowEvidenceProposals, undefined);
  assert.equal(access(initial.access_token, 'propose-evidence'), null);
  assert.equal(access(f.refresh(initial.refresh_token).access_token, 'propose-evidence'), null);
  assert.equal(access(manual.access_token, 'propose-evidence'), null);
  assert.deepEqual(f.access(manual.access_token).taskIds, [1]);

  const { requestId } = f.start();
  const approval = { decision: 'approve', projectIds: ['alpha'], ...optIn };
  const open = offer => f.auth().open(requestId, f.owner.token, { projectIds: ['alpha'], ...offer });
  const decide = offer => f.auth().decide(requestId, f.owner.token, { ...approval, confirmation: offer.confirmation });
  assert.throws(() => decide(open({})), invalidSelection);
  const granted = f.exchange(decide(open(optIn)).code);
  assert.equal(granted.scope, 'review:read review:propose-evidence offline_access');
  const scope = access(granted.access_token, 'propose-evidence');
  assert.equal(scope.allowEvidenceProposals, true);
  assert.equal(scope.allowEvidence, undefined);
  assert.equal(access(granted.access_token, true), null);

  f.restart();
  assert.equal(update(scope.grantId, ['alpha'], optIn).allowEvidenceProposals, true);
  const renewed = f.refresh(granted.refresh_token);
  assert.equal(access(renewed.access_token, 'propose-evidence').allowEvidenceProposals, true);
  assert.equal(update(scope.grantId, ['alpha', 'beta'], optIn).allowEvidenceProposals, undefined);
  assert.equal(access(granted.access_token, 'propose-evidence'), null);
  assert.equal(access(renewed.access_token, 'propose-evidence'), null);
  assert.equal(access(f.refresh(renewed.refresh_token).access_token, 'propose-evidence'), null);
  assert.deepEqual(f.access(renewed.access_token).projectIds, ['alpha', 'beta']);
  assert.equal(update(scope.grantId, ['alpha'], optIn).allowEvidenceProposals, undefined);
});

test('binds project comment reads to a fresh whole-project choice and each OAuth credential', async t => {
  const f = await fixture(t);
  const update = (grantId, projectIds, flags) => f.grants().updateProjects(grantId, projectIds, f.owner.checkpoint, f.owner.verify, flags);
  const optIn = { allowComments: true };
  const earlier = f.projectConnection(['alpha']);
  const earlierId = f.access(earlier.access_token).grantId;
  assert.equal(update(earlierId, ['alpha'], optIn).allowComments, undefined);
  assert.equal(f.access(earlier.access_token).allowComments, undefined);
  assert.equal(f.refresh(earlier.refresh_token, 'review:read ' + commentsScope + ' offline_access').scope, 'review:read offline_access');

  const { requestId } = f.start();
  const narrow = f.auth().open(requestId, f.owner.token, { projectId: 'gamma', taskIds: [1], ...optIn });
  assert.throws(() => f.auth().decide(requestId, f.owner.token, {
    confirmation: narrow.confirmation, decision: 'approve', taskIds: [1], ...optIn,
  }), invalidSelection);
  const narrowToken = f.exchange(f.auth().decide(requestId, f.owner.token, {
    confirmation: narrow.confirmation, decision: 'approve', taskIds: [1],
  }).code);
  assert.deepEqual(f.access(narrowToken.access_token).taskIds, [1]);
  assert.equal(f.access(narrowToken.access_token).allowComments, undefined);

  const uninformed = f.start();
  const offer = f.auth().open(uninformed.requestId, f.owner.token, { projectIds: ['alpha'] });
  assert.throws(() => f.auth().decide(uninformed.requestId, f.owner.token, {
    confirmation: offer.confirmation, decision: 'approve', projectIds: ['alpha'], ...optIn,
  }), invalidSelection);

  const granted = f.exchange(f.commentCode());
  const fullScope = 'review:read ' + commentsScope + ' offline_access';
  const scoped = f.access(granted.access_token);
  assert.equal(granted.scope, fullScope);
  assert.equal(scoped.scope, 'review:read ' + commentsScope);
  assert.equal(scoped.allowComments, true);
  assert.equal(scoped.allowEvidence, undefined);
  assert.equal(scoped.allowProposals, undefined);
  assert.equal(scoped.allowEvidenceProposals, undefined);
  assert.equal(scoped.allowWorkingDraft, undefined);

  f.restart();
  assert.equal(update(scoped.grantId, ['alpha'], optIn).allowComments, true);
  const renewed = f.refresh(granted.refresh_token);
  assert.equal(renewed.scope, fullScope);
  const downscoped = f.refresh(renewed.refresh_token, 'review:read offline_access');
  assert.equal(downscoped.scope, 'review:read offline_access');
  assert.equal(f.access(downscoped.access_token).allowComments, undefined);
  const attemptedWidening = f.refresh(downscoped.refresh_token, fullScope);
  assert.equal(attemptedWidening.scope, 'review:read offline_access');
  assert.equal(f.access(attemptedWidening.access_token).allowComments, undefined);
  assert.equal(f.access(renewed.access_token).allowComments, true);
  assert.equal(update(scoped.grantId, ['alpha'], { allowComments: false }).allowComments, undefined);
  assert.equal(update(scoped.grantId, ['alpha'], optIn).allowComments, undefined);
  assert.equal(f.access(granted.access_token).allowComments, undefined);
  assert.equal(f.access(renewed.access_token).allowComments, undefined);

  const wider = f.exchange(f.commentCode());
  const widerId = f.access(wider.access_token).grantId;
  assert.equal(update(widerId, ['alpha', 'beta'], optIn).allowComments, undefined);
  assert.deepEqual(f.access(wider.access_token).projectIds, ['alpha', 'beta']);
  assert.equal(f.access(wider.access_token).allowComments, undefined);
  assert.equal(f.refresh(wider.refresh_token).scope, 'review:read offline_access');

  const all = f.exchange(f.commentCode([], true));
  const allContext = f.access(all.access_token);
  assert.equal(allContext.allProjects, true);
  assert.equal(allContext.allowComments, true);
  assert.equal(f.grants().revoke(allContext.grantId, f.owner.checkpoint, f.owner.verify), true);
  assert.equal(f.access(all.access_token), null);
});

test('binds standalone comment creation to fresh signed project consent and each OAuth credential', async t => {
  const f = await fixture(t);
  const projectIds = ['alpha'];
  const optIn = { allowCreateComment: true };
  const fullScope = `review:read ${latexMcpCreateCommentScope} offline_access`;
  const update = (grantId, selected, flags) => f.grants().updateProjects(grantId, selected, f.owner.checkpoint, f.owner.verify, flags);
  const write = (token, scope = latexMcpCreateCommentScope) => f.auth().authenticate(token.access_token, resource, context => context, scope);
  const oldIntent = f.start();
  const oldOffer = f.auth().open(oldIntent.requestId, f.owner.token, {
    projectIds, allowProposals: true, allowComments: true, allowReviewReplies: true,
  });
  const existing = { allowProposals: true, allowComments: true, allowReviewReplies: true };
  const approve = (intent, offer, flags) => f.auth().decide(intent.requestId, f.owner.token, {
    confirmation: offer.confirmation, decision: 'approve', projectIds, ...flags,
  }).code;
  assert.throws(() => approve(oldIntent, oldOffer, { ...existing, ...optIn }), invalidSelection);
  const previous = f.exchange(approve(oldIntent, oldOffer, existing));
  const previousGrant = f.access(previous.access_token);
  assert.equal(previousGrant.allowComments, true);
  assert.equal(previousGrant.allowReviewReplies, true);
  assert.equal(previousGrant.allowProposals, true);
  assert.equal(previousGrant.allowCreateComment, undefined);
  assert.equal(write(previous), null);
  assert.equal(update(previousGrant.grantId, projectIds, optIn).allowCreateComment, undefined);
  assert.equal(f.refresh(previous.refresh_token, fullScope).scope, baseReadScope);

  const granular = f.granularConnection();
  assert.equal(write(granular), null);
  const open = () => {
    const intent = f.start();
    const offer = f.auth().open(intent.requestId, f.owner.token, { projectIds, ...optIn });
    assert.equal(offer.allowCreateComment, true);
    return approve(intent, offer, optIn);
  };
  const issued = f.exchange(open());
  const current = write(issued);
  assert.equal(issued.scope, fullScope);
  assert.deepEqual(current.projectIds, projectIds);
  assert.equal(current.allowCreateComment, true);
  assert.equal(current.allowComments, undefined);
  assert.equal(current.allowProposals, undefined);
  assert.equal(write(issued, latexMcpReplyScope), null);
  f.restart();
  assert.equal(update(current.grantId, projectIds, {}).allowCreateComment, true);
  const renewed = f.refresh(issued.refresh_token);
  assert.equal(write(renewed).allowCreateComment, true);
  const downscoped = f.refresh(renewed.refresh_token, baseReadScope);
  assert.equal(write(downscoped), null);
  assert.equal(f.refresh(downscoped.refresh_token, fullScope).scope, baseReadScope);
  assert.equal(update(current.grantId, projectIds, { allowCreateComment: false }).allowCreateComment, undefined);
  assert.equal(update(current.grantId, projectIds, optIn).allowCreateComment, undefined);
  assert.equal(write(issued), null);
  assert.equal(write(renewed), null);
  assert.equal(f.access(issued.access_token).scope, 'review:read');

  const otherCode = open();
  const onlyEnabled = f.grants().listOwned(f.owner.checkpoint, f.owner.verify).grants.find(grant => grant.allowCreateComment);
  assert.ok(onlyEnabled);
  assert.equal(update(onlyEnabled.grantId, ['alpha', 'beta'], optIn).allowCreateComment, undefined);
  const afterSelectionChange = f.exchange(otherCode);
  assert.equal(afterSelectionChange.scope, baseReadScope);
  assert.equal(write(afterSelectionChange), null);
});

test('advertises and renders a separate project comment choice with OAuth and personal token Settings readback', async t => {
  const f = await fixture(t);
  const api = new URL(resource).origin;
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
    clients: new Map([[clientId, { name: 'Fixture host', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body, headers = {}) => Object.assign(response, {
      status, body: Buffer.isBuffer(body) ? body.toString('utf8') : body, headers,
    }),
    readBody: async request => request.body,
  });
  const request = async (path, fields) => {
    const response = {};
    const method = fields ? 'POST' : 'GET';
    const headers = fields ? { origin: api, 'content-type': 'application/x-www-form-urlencoded' } : {};
    const body = fields ? Buffer.from(new URLSearchParams(fields).toString()) : undefined;
    await oauth.serve({ method, headers, body }, response, new URL(path, api), f.owner.token);
    return response;
  };
  const field = (body, name) => body.match(new RegExp('name="' + name + '" value="([^"]+)"', 'u'))?.[1];
  const connections = '/oauth/connections';
  const patSettings = connections + '?view=tokens';
  const baseScope = 'review:read offline_access';
  for (const url of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    const response = await request(url);
    assert.equal(response.status, 200);
    assert.ok(response.body.scopes_supported.includes(commentsScope));
  }
  const start = scope => request('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
    redirect_uri: redirectUri, resource, scope, code_challenge_method: 'S256', code_challenge: challenge }));
  assert.equal((await start(commentsScope)).status, 400);
  async function connection(scope, comments, createComment = false) {
    const first = await start(scope);
    assert.equal(first.status, 303);
    const form = await request(first.headers.Location);
    assert.equal(form.status, 200);
    assert.match(form.body, /name="allow_comments" value="1" checked> Read project comments and replies, including discussions outside linked review tasks\./u);
    assert.match(form.body, /name="allow_create_comment" value="1" checked> Allow this app to start review comments on saved source/u);
    const decided = await request('/oauth/authorize', { confirmation: field(form.body, 'confirmation'), request_id: field(form.body, 'request_id'),
      scope_mode: 'projects', project_scope: 'selected', project_id: 'alpha', decision: 'approve', ...(comments && { allow_comments: '1' }),
      ...(createComment && { allow_create_comment: '1' }) });
    assert.equal(decided.status, 303);
    const code = new URL(decided.headers.Location).searchParams.get('code');
    const issued = await request('/oauth/token', { grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
      resource, code, code_verifier: verifier });
    assert.equal(issued.status, 200);
    return issued.body;
  }
  const unchecked = await connection('review:read ' + commentsScope + ' offline_access', false);
  assert.equal(unchecked.scope, baseScope);
  assert.equal(f.access(unchecked.access_token).allowComments, undefined);
  const approved = await connection(baseScope, true);
  assert.equal(approved.scope, 'review:read ' + commentsScope + ' offline_access');
  const grantId = f.access(approved.access_token).grantId;
  const showing = await request(connections);
  assert.match(showing.body, /Project comments shared/u);
  assert.match(showing.body, /name="allow_comments" value="1" checked/u);
  const formSettings = { action: 'update-connection', confirmation: field(showing.body, 'confirmation'), grant_id: grantId,
    project_scope: 'selected', project_id: 'alpha', comments_choice: '1' };
  assert.equal((await request(connections, formSettings)).status, 303);
  assert.equal(f.access(approved.access_token).allowComments, undefined);
  const removed = await request(connections);
  assert.doesNotMatch(removed.body, /Project comments shared|name="allow_comments"/u);
  assert.ok(removed.body.includes(projectCopy.en.projectMutationReconnect));

  const patForm = await request(patSettings);
  assert.match(patForm.body, /name="permission" value="review:read-comments"> Read project comments and replies/u);
  assert.match(patForm.body, /Also select Read review tasks/u);
  function createPat(permission) {
    return request(connections, [
      ['action', 'create-token'], ['confirmation', field(patForm.body, 'confirmation')], ['operation_id', field(patForm.body, 'operation_id')],
      ['name', 'Project comment token'], ['days', '7'], ['project_scope', 'selected'], ['project_id', 'alpha'],
      ['permission', permission], ['permission', commentsScope],
    ]);
  }
  assert.equal((await createPat('source')).status, 400);
  const createCommentInput = patForm.body.match(/<input type="checkbox" name="permission" value="review:create-comment"[^>]*>/u);
  assert.ok(createCommentInput);
  assert.doesNotMatch(createCommentInput[0], /\bchecked\b/u);
  assert.ok(patForm.body.includes('Also allow reading saved files and review tasks.'));
  assert.ok(patForm.body.includes(projectCopy.en.commentReplyDescription));
  const created = await createPat('review');
  assert.equal(created.status, 201);
  const token = created.body.match(/id="issued-token"[^>]+ value="([^"]+)"/u)?.[1];
  const personal = f.store.mcpPersonalTokens;
  assert.deepEqual(personal.authenticate(token).permissions, ['review', commentsScope]);
  const stored = await request(patSettings);
  assert.match(stored.body, /<li>Read project comments and replies, including discussions outside linked review tasks\.<\/li>/u);
  const deleted = await request(connections, { action: 'revoke-token', confirmation: field(stored.body, 'confirmation'),
    token_id: field(stored.body, 'token_id') });
  assert.equal(deleted.status, 303);
  assert.equal(personal.authenticate(token), null);

  const createScope = `review:read ${latexMcpCreateCommentScope} offline_access`;
  assert.equal((await connection(createScope, false)).scope, baseScope);
  const creator = await connection(createScope, false, true);
  assert.equal(creator.scope, createScope);
  const creatorGrant = f.access(creator.access_token);
  assert.equal(creatorGrant.allowCreateComment, true);
  const creatorSettings = await request(connections);
  assert.match(creatorSettings.body, /name="allow_create_comment" value="1" checked/u);
  assert.ok(!creatorSettings.body.includes(projectCopy.en.commentReplyDescription));
  assert.equal((await request(connections, { action: 'update-connection', confirmation: field(creatorSettings.body, 'confirmation'),
    grant_id: creatorGrant.grantId, project_scope: 'selected', project_id: 'alpha', create_comment_choice: '1' })).status, 303);
  assert.equal(f.access(creator.access_token).allowCreateComment, undefined);
  assert.doesNotMatch((await request(connections)).body, /name="allow_create_comment"/u);

  const combined = await connection(baseScope, true, true);
  const combinedGrant = f.access(combined.access_token);
  assert.ok(combinedGrant.allowComments && combinedGrant.allowCreateComment);
  assert.ok(!combinedGrant.allowProjectWrite && !combinedGrant.allowReviewReplies);
  assert.ok((await request(connections)).body.includes(projectCopy.en.commentReplyDescription));
  for (const [locale, copy] of Object.entries(projectCopy)) {
    const response = {};
    await oauth.serveWorkbenchConnections({ method: 'GET' }, response, new URL('/api/latex/ai-connections?locale=' + locale, api),
      f.owner.token, f.owner.checkpoint);
    assert.equal(response.status, 200);
    const approval = response.body.grants.find(grant => grant.id === combinedGrant.grantId);
    const index = approval.permissionLabels.indexOf(copy.workbenchCommentAndReply);
    assert.ok(index >= 0, locale);
    assert.equal(approval.permissions[index], copy.createCommentConsent + ' ' + copy.commentReplyDescription, locale);
  }
  const fresh = (await request(patSettings)).body;
  const issued = await request(connections, [
    ['action', 'create-token'], ['confirmation', field(fresh, 'confirmation')], ['operation_id', field(fresh, 'operation_id')],
    ['name', 'Comment and reply'], ['days', '7'], ['project_scope', 'selected'], ['project_id', 'alpha'],
    ...['source', 'review', commentsScope, latexMcpCreateCommentScope].map(scope => ['permission', scope]),
  ]);
  assert.equal(issued.status, 201);
  assert.ok(issued.body.includes(projectCopy.en.commentReplyDescription));
  assert.ok((await request(patSettings)).body.includes('<li>' + projectCopy.en.createCommentConsent + ' ' +
    projectCopy.en.commentReplyDescription + '</li>'));
});

test('native OAuth decisions return a localised one-click continuation in every language', async t => {
  const f = await fixture(t);
  const api = new URL(resource).origin;
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
    clients: new Map([[clientId, { name: 'Consent fixture', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body, headers) => Object.assign(response, { status, body: body?.toString(), headers }),
    readBody: async request => request.body });
  const callbackOrigin = new URL(redirectUri).origin;
  assert.equal(Object.keys(consentCopy).length, 30);
  for (const [locale, copy] of Object.entries(consentCopy)) {
    const { requestId } = f.start();
    const form = {};
    const page = new URL('/oauth/authorize?' + new URLSearchParams({ request_id: requestId, locale }), api);
    await oauth.serve({ method: 'GET', headers: {} }, form, page, f.owner.token);
    const confirmation = /name="confirmation" value="([^"]+)"/u.exec(form.body)?.[1];
    assert.ok(confirmation && form.body.includes(copy.decisionPending), locale);
    assert.ok(form.body.includes('value="' + locale + '" lang="' + form.headers['Content-Language'] + '" selected'), locale);
    const headers = { origin: api, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-mode': 'navigate', accept: 'text/html' };
    const body = Buffer.from(new URLSearchParams({ request_id: requestId, confirmation, locale, decision: 'deny',
      scope_mode: 'projects', project_scope: 'all' }).toString());
    const result = {};
    await oauth.serve({ method: 'POST', headers, body }, result, new URL('/oauth/authorize', api), f.owner.token);
    assert.equal(result.status, 200, locale);
    assert.equal(result.headers['Content-Language'], form.headers['Content-Language'], locale);
    assert.equal(result.headers['Referrer-Policy'], 'no-referrer');
    assert.match(result.headers['Content-Security-Policy'], /form-action 'self';/u);
    assert.ok(result.body.includes(copy.callbackTitle.replace('{origin}', callbackOrigin)), locale);
    assert.ok(result.body.includes(copy.callbackHelp.replaceAll("'", '&#39;')), locale);
    assert.ok(result.body.includes(copy.callbackContinue.replace('{origin}', '<bdi>' + callbackOrigin + '</bdi>').replaceAll("'", '&#39;')), locale);
    assert.ok(result.body.includes('href="' + redirectUri + '?error=access_denied&amp;state=project-scope-fixture&amp;iss='), locale);
    assert.doesNotMatch(result.body, /[?&]code=/u);
    f.advance(1 / 1440);
  }
});

const previousCommentsStore = process.env.FELLOWERA_TEST_PREVIOUS_COMMENTS_STORE;
test('preselects eligible OAuth permissions in all account languages and keeps history scoped and revocable', async t => {
  const f = await fixture(t);
  const api = new URL(resource).origin;
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
    clients: new Map([[clientId, { name: 'History fixture', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body, headers = {}) => Object.assign(response, { status, body, headers }),
    readBody: async request => request.body });
  async function request(path, values) {
    const response = {};
    const method = values ? 'POST' : 'GET';
    const headers = values ? { origin: api, 'content-type': 'application/x-www-form-urlencoded' } : {};
    const body = values ? Buffer.from(new URLSearchParams(values).toString()) : undefined;
    await oauth.serve({ method, headers, body }, response, new URL(path, api), f.owner.token);
    if (Buffer.isBuffer(response.body)) response.body = response.body.toString('utf8');
    return response;
  }
  const field = (body, name) => body.match(new RegExp('name="' + name + '" value="([^"]+)"', 'u'))?.[1];
  const settings = '/oauth/connections';
  for (const url of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    const advertised = (await request(url)).body.scopes_supported;
    for (const scope of [latexMcpHistoryScope, latexMcpProjectCreateScope, latexMcpProjectWriteScope, latexMcpCreateCommentScope]) {
      assert.ok(advertised.includes(scope), scope);
    }
  }
  const manyLanguages = f.start();
  assert.equal(Object.keys(projectCopy).length, 30);
  for (const [locale, copy] of Object.entries(projectCopy)) {
    const form = await request('/oauth/authorize?' + new URLSearchParams({ request_id: manyLanguages.requestId, locale }));
    assert.equal(form.status, 200, locale);
    const permissions = /<fieldset class="project-permissions" aria-describedby="mcp-project-access-description">(.*?)<\/fieldset>/su.exec(form.body);
    assert.ok(permissions, `${locale} shows the ordinary permissions`);
    assert.ok(permissions[1].startsWith('<legend>' + copy.tokenPermissions + '</legend>'), locale);
    assert.ok(form.body.includes('<p id="mcp-project-access-description">' + copy.projectAccessDescription + '</p>'), locale);
    const optionalFields = [...permissions[1].matchAll(/<input type="checkbox" name="(allow_[a-z_]+)" value="1"[^>]*>/gu)];
    assert.deepEqual(optionalFields.map(([, name]) => name), ['allow_comments', 'allow_review_replies', 'allow_create_comment', 'allow_evidence',
      'allow_evidence_proposals', 'allow_proposals', 'allow_project_create', 'allow_project_write'], locale);
    const advanced = /<details class="advanced-permissions">(.*?)<\/details>/su.exec(form.body);
    assert.ok(advanced?.[1].startsWith('<summary>' + copy.advancedPermissions + '</summary>'), locale);
    assert.ok(advanced[1].includes(copy.advancedProjectAccess), locale);
    assert.match(advanced[1], /class="selected-project-permissions"[^>]*>.*name="allow_working_draft".*name="allow_history"/su, locale);
    assert.match(form.body, /name="project_scope" value="all" checked>/u, locale);
    assert.doesNotMatch(form.body, /name="project_scope" value="selected" checked/u, locale);
    assert.doesNotMatch(form.body, /name="project_id"[^>]*\bchecked>/u, locale);
    assert.deepEqual(optionalFields.filter(([input]) => input.endsWith(' checked>')).map(([, name]) => name),
      ['allow_comments', 'allow_review_replies', 'allow_create_comment', 'allow_evidence', 'allow_evidence_proposals', 'allow_proposals', 'allow_project_create', 'allow_project_write'], locale);
    assert.ok(copy.commentsPreset && permissions[1].includes('<button type="button" hidden id="comments-preset">' + copy.commentsPreset + '</button>'), locale);
    assert.ok(permissions[1].includes(copy.reviewReplyConsent), locale);
    assert.ok(copy.commentReplyDescription && copy.workbenchCommentAndReply, locale);
    assert.ok(permissions[1].includes(copy.createCommentConsent + ' ' + copy.commentReplyDescription), locale);
    const personal = await request('/oauth/connections?view=tokens&locale=' + locale);
    assert.ok(personal.body.includes(copy.createCommentConsent + ' ' + copy.commentReplyDescription), locale);
    assert.match(form.body, /<form id="mcp-project-consent" method="post" action="\/oauth\/authorize">/u, locale);
    const policy = form.headers['Content-Security-Policy'];
    const nonce = /; script-src 'nonce-([A-Za-z0-9+/]{24})'$/u.exec(policy)?.[1];
    assert.ok(nonce, locale);
    const scripts = [...form.body.matchAll(/<script\b[^>]*>/gu)].map(([tag]) => tag);
    assert.deepEqual(scripts, ['<script nonce="' + nonce + '">'], locale);
    assert.match(policy, /form-action 'self' https:\/\/client\.scope\.test;/u, locale);
    assert.match(form.body, /name="allow_history" value="1" aria-describedby="mcp-history-consent">/u, locale);
    assert.ok(form.body.includes(copy.historyConsent) && form.body.includes(copy.historyDescription), locale);
    for (const action of ['Create', 'Write']) {
      for (const key of ['Consent', 'Description']) assert.ok(form.body.includes(copy['project' + action + key]), locale);
    }
  }
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_mcp_oauth_project_grants').get().count, 0);
  async function connect(projectScope, checked, requestedScope = baseReadScope, optsOut) {
    const start = await request('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
      redirect_uri: redirectUri, resource, scope: requestedScope, code_challenge_method: 'S256', code_challenge: challenge }));
    const form = await request(start.headers.Location);
    const defaults = optsOut ? Object.fromEntries([...form.body.matchAll(/name="(allow_[a-z_]+)" value="1"[^>]* checked>/gu)]
      .flatMap(([, name]) => optsOut.includes(name) ? [] : [[name, '1']])) : {};
    const decided = await request('/oauth/authorize', { confirmation: field(form.body, 'confirmation'), request_id: field(form.body, 'request_id'),
      scope_mode: 'projects', project_scope: projectScope, ...(projectScope === 'selected' && { project_id: 'alpha' }),
      decision: 'approve', ...(checked && { allow_history: '1' }), ...defaults });
    assert.equal(decided.status, 303);
    return f.exchange(new URL(decided.headers.Location).searchParams.get('code'));
  }
  assert.equal((await connect('selected', false)).scope, baseReadScope);
  assert.equal((await connect('all', true)).scope, baseReadScope);
  const defaultGrant = f.access((await connect('all', false, baseReadScope, [])).access_token);
  assert.equal(defaultGrant.allProjects, true);
  assert.deepEqual(defaultGrant.projectIds, []);
  for (const permission of ['allowProposals', 'allowEvidence', 'allowEvidenceProposals', 'allowComments', 'allowCreateComment', 'allowProjectCreate', 'allowProjectWrite']) {
    assert.equal(defaultGrant[permission], true, permission);
  }
  assert.equal(defaultGrant.allowWorkingDraft, undefined);
  assert.equal(defaultGrant.allowHistory, undefined);
  const declined = ['allow_proposals', 'allow_evidence_proposals', 'allow_project_create', 'allow_project_write'];
  const narrowed = f.access((await connect('all', false, baseReadScope, declined)).access_token);
  assert.equal(narrowed.allProjects, true);
  assert.equal(narrowed.allowEvidence, true);
  assert.equal(narrowed.allowComments, true);
  assert.equal(narrowed.allowProposals, undefined);
  assert.equal(narrowed.allowEvidenceProposals, undefined);
  assert.equal(narrowed.allowProjectCreate, undefined);
  assert.equal(narrowed.allowProjectWrite, undefined);
  const commentOnly = f.access((await connect('selected', false, baseReadScope, [...declined, 'allow_evidence'])).access_token);
  assert.deepEqual(commentOnly.projectIds, ['alpha']);
  assert.equal(commentOnly.allowComments, true);
  assert.equal(commentOnly.allowCreateComment, true);
  for (const permission of ['allowProjectWrite', 'allowProjectCreate', 'allowEvidence', 'allowProposals', 'allowEvidenceProposals', 'allowHistory', 'allowWorkingDraft']) {
    assert.equal(commentOnly[permission], undefined, permission);
  }
  const short = await connect('selected', true, 'review:read');
  assert.equal(short.scope, 'review:read ' + latexMcpHistoryScope);
  assert.equal(short.refresh_token, undefined);
  const approved = await connect('selected', true);
  assert.equal(approved.scope, historyScope);
  const { grantId } = f.access(approved.access_token);
  const showing = await request(settings);
  const id = 'mcp-history-' + grantId;
  assert.ok(showing.body.includes('aria-describedby="' + id + '" checked') && showing.body.includes('id="' + id + '"'));
  assert.ok(showing.body.includes(projectCopy.en.historyActive));
  const values = { action: 'update-connection', confirmation: field(showing.body, 'confirmation'), grant_id: grantId,
    project_scope: 'selected', project_id: 'alpha', history_choice: '1' };
  const changed = await request(settings, { ...values, project_id: 'beta', allow_history: '1' });
  assert.equal(changed.status, 400);
  assert.ok(changed.body.includes(projectCopy.en.historyReconnect));
  assert.deepEqual(f.access(approved.access_token).projectIds, ['alpha']);
  assert.equal((await request(settings, values)).status, 303);
  assert.equal(f.access(approved.access_token).allowHistory, undefined);
});

test('OAuth and personal token forms grant project creation and direct writes separately', async t => {
  const f = await fixture(t);
  const api = new URL(resource).origin;
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
    clients: new Map([[clientId, { name: 'Project writes fixture', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body, headers = {}) => Object.assign(response, { status, body, headers }),
    readBody: async request => request.body });
  async function request(path, values) {
    const response = {};
    const method = values ? 'POST' : 'GET';
    const headers = values ? { origin: api, 'content-type': 'application/x-www-form-urlencoded' } : {};
    const body = values ? Buffer.from(new URLSearchParams(values).toString()) : undefined;
    await oauth.serve({ method, headers, body }, response, new URL(path, api), f.owner.token);
    if (Buffer.isBuffer(response.body)) response.body = response.body.toString('utf8');
    return response;
  }
  const field = (body, name) => body.match(new RegExp('name="' + name + '" value="([^"]+)"', 'u'))?.[1];
  const settings = '/oauth/connections';
  const mutationScope = ['review:read', latexMcpProjectCreateScope, latexMcpProjectWriteScope, 'offline_access'].join(' ');
  async function connect({ projectScope = 'all', scope = mutationScope, choices = {} } = {}) {
    const start = await request('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
      redirect_uri: redirectUri, resource, scope, code_challenge_method: 'S256', code_challenge: challenge }));
    assert.equal(start.status, 303);
    const form = await request(start.headers.Location);
    const decided = await request('/oauth/authorize', { confirmation: field(form.body, 'confirmation'), request_id: field(form.body, 'request_id'),
      scope_mode: 'projects', decision: 'approve', project_scope: projectScope, ...(projectScope === 'selected' && { project_id: 'alpha' }),
      ...choices });
    assert.equal(decided.status, 303);
    return f.exchange(new URL(decided.headers.Location).searchParams.get('code'));
  }
  const readOnly = await connect();
  assert.equal(readOnly.scope, baseReadScope);
  const originalClient = await connect({ scope: baseReadScope });
  assert.equal(originalClient.scope, baseReadScope);
  const consent = { allow_project_create: '1', allow_project_write: '1' };
  const selected = await connect({ projectScope: 'selected', choices: consent });
  assert.equal(selected.scope, 'review:read ' + latexMcpProjectWriteScope + ' offline_access');
  assert.deepEqual(f.access(selected.access_token).projectIds, ['alpha']);
  assert.equal(f.access(selected.access_token).allowProjectCreate, undefined);

  const all = await connect({ scope: baseReadScope, choices: consent });
  assert.equal(all.scope, mutationScope);
  const { grantId } = f.access(all.access_token);
  const showing = await request(settings);
  assert.ok(showing.body.includes(projectCopy.en.projectCreateActive) && showing.body.includes(projectCopy.en.projectWriteActive));
  assert.ok(showing.body.includes(projectCopy.en.projectMutationSelection) && showing.body.includes(projectCopy.en.projectMutationReconnect));
  const checked = kind => 'name="allow_project_' + kind + '" value="1" aria-describedby="mcp-project-' + kind + '-' + grantId + '" checked>';
  assert.ok(showing.body.includes(checked('create')) && showing.body.includes(checked('write')));
  const update = { action: 'update-connection', confirmation: field(showing.body, 'confirmation'), grant_id: grantId,
    project_scope: 'all', project_create_choice: '1', project_write_choice: '1' };
  assert.equal((await request(settings, { ...update, allow_project_create: '1' })).status, 303);
  assert.equal(f.access(all.access_token).allowProjectCreate, true);
  assert.equal(f.access(all.access_token).allowProjectWrite, undefined);
  const narrowed = await request(settings);
  assert.ok(narrowed.body.includes(checked('create')));
  assert.ok(!narrowed.body.includes(checked('write')));
  assert.equal((await request(settings, { ...update, allow_project_write: '1' })).status, 303);
  assert.equal(f.access(all.access_token).allowProjectCreate, undefined);
  assert.equal(f.access(f.refresh(all.refresh_token).access_token).allowProjectWrite, undefined);

  const patSettings = settings + '?view=tokens';
  const patForm = await request(patSettings);
  assert.match(patForm.body, /name="permission" value="project:create" aria-describedby="mcp-project-create-pat pat-mutation-source">/u);
  assert.match(patForm.body, /name="permission" value="project:write" aria-describedby="mcp-project-write-pat pat-mutation-source">/u);
  assert.ok(patForm.body.includes(projectCopy.en.projectMutationNeedSource));
  const createToken = (...permissions) => request(settings, [
    ['action', 'create-token'], ['confirmation', field(patForm.body, 'confirmation')], ['operation_id', field(patForm.body, 'operation_id')],
    ['name', 'Cloud writes fixture'], ['days', '7'], ['project_scope', 'all'], ...permissions.map(permission => ['permission', permission]),
  ]);
  assert.equal((await createToken(latexMcpProjectWriteScope)).status, 400);
  assert.equal((await createToken('source', latexMcpProjectCreateScope, latexMcpProjectWriteScope)).status, 201);
  const personal = await request(patSettings);
  assert.ok(personal.body.includes('<li>' + projectCopy.en.projectCreateConsent + '</li>'));
  assert.ok(personal.body.includes('<li>' + projectCopy.en.projectWriteConsent + '</li>'));
});

const previousHistoryStore = process.env.FELLOWERA_TEST_PREVIOUS_HISTORY_STORE;
test('keeps historical metadata off for previous OAuth consent, token and refresh records', async t => {
  const olderStore = previousHistoryStore ? (await import(previousHistoryStore)).openLatexCloudStore : undefined;
  const f = await fixture(t, { firstOpen: olderStore });
  const { owner } = f;
  const previous = f.projectConnection(['alpha']);
  const pending = f.start();
  const oldForm = f.auth().open(pending.requestId, owner.token, { projectIds: ['alpha'] });
  const unredeemed = f.start();
  const codeForm = f.auth().open(unredeemed.requestId, owner.token, { projectIds: ['alpha'] });
  const unredeemedCode = f.auth().decide(unredeemed.requestId, owner.token, { confirmation: codeForm.confirmation,
    decision: 'approve', projectIds: ['alpha'] }).code;
  f.restart();
  assert.equal(f.access(previous.access_token).allowHistory, undefined);
  assert.equal(f.refresh(previous.refresh_token, historyScope).scope, baseReadScope);
  assert.equal(f.exchange(unredeemedCode).scope, baseReadScope);
  assert.throws(() => f.auth().decide(pending.requestId, owner.token, { confirmation: oldForm.confirmation,
    decision: 'approve', projectIds: ['alpha'], allowHistory: true }), invalidSelection);

  if (!olderStore) return;
  const rotated = f.exchange(f.historyCode());
  const edited = f.exchange(f.historyCode());
  const freshCode = f.historyCode();
  const editedId = f.access(edited.access_token).grantId;
  const older = olderStore(f.path, { now: () => initialTime, mcpOAuthGrants: policy, mcpPersonalResource: resource });
  try {
    const grants = older.mcpOAuthGrants;
    const auth = grants.authorization;
    assert.equal(auth.authenticate(rotated.access_token, resource).allowHistory, undefined);
    const refreshed = auth.refresh({ clientId, resource, refreshToken: rotated.refresh_token });
    const exchanged = auth.exchange({ clientId, redirectUri, resource, code: freshCode, codeVerifier: verifier });
    assert.equal(refreshed.scope, baseReadScope);
    assert.equal(exchanged.scope, baseReadScope);
    assert.equal(f.access(refreshed.access_token).allowHistory, undefined);
    assert.equal(f.refresh(refreshed.refresh_token, historyScope).scope, baseReadScope);
    assert.equal(f.access(exchanged.access_token).allowHistory, undefined);
    assert.equal(f.access(edited.access_token).allowHistory, true);
    grants.updateProjects(editedId, ['alpha', 'beta'], owner.checkpoint, owner.verify);
    grants.updateProjects(editedId, ['alpha'], owner.checkpoint, owner.verify);
    assert.equal(f.access(edited.access_token).allowHistory, undefined);
    assert.equal(f.refresh(edited.refresh_token, historyScope).scope, baseReadScope);
  } finally { older.close(); }
});

test('keeps existing grants without comment consent through restart and any supplied previous runtime', async t => {
  const firstOpen = previousCommentsStore ? (await import(previousCommentsStore)).openLatexCloudStore : undefined;
  const f = await fixture(t, { firstOpen });
  const principal = { accountId: f.owner.accountId };
  const earlier = f.projectConnection(['alpha']);
  const earlierPat = f.store.mcpPersonalTokens.create(principal,
    { name: 'Earlier client', projectIds: ['alpha'], permissions: ['review'], days: 7 });
  const commentColumn = () => f.db.prepare('PRAGMA table_info(latex_mcp_oauth_project_tokens)').all()
    .some(({ name }) => name === 'comments_epoch');
  assert.equal(commentColumn(), !firstOpen);
  f.restart();
  assert.equal(commentColumn(), true);
  assert.equal(f.access(earlier.access_token).allowComments, undefined);
  assert.equal(f.refresh(earlier.refresh_token, 'review:read ' + commentsScope + ' offline_access').scope, 'review:read offline_access');
  assert.deepEqual(f.store.mcpPersonalTokens.authenticate(earlierPat.token).permissions, ['review']);
  if (!previousCommentsStore) return;

  const retained = f.exchange(f.commentCode());
  const rotated = f.exchange(f.commentCode());
  const widened = f.exchange(f.commentCode());
  const withdrawn = f.exchange(f.commentCode());
  const pendingCode = f.commentCode();
  const widenedId = f.access(widened.access_token).grantId;
  const withdrawnId = f.access(withdrawn.access_token).grantId;
  const personal = f.store.mcpPersonalTokens;
  const patInput = { name: 'Opted-in client', projectIds: ['alpha'], permissions: ['review', commentsScope], days: 7 };
  const patRetained = personal.create(principal, patInput);
  const patRevoked = personal.create(principal, patInput);

  const script = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    const [source, path] = process.argv.slice(1);
    const { openLatexCloudStore } = await import(source);
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const { resource, clientId, redirectUri, verifier, policy, time, owner } = input;
    const store = openLatexCloudStore(path, { now: () => time, mcpOAuthGrants: policy, mcpPersonalResource: resource });
    try {
      const grants = store.mcpOAuthGrants;
      const auth = grants.authorization;
      const pat = store.mcpPersonalTokens;
      const verify = () => ({ accountId: owner.accountId, checkpointOwner: owner.checkpoint });
      const read = credential => auth.authenticate(credential.access_token, resource);
      for (const credential of [input.retained, input.rotated, input.widened, input.withdrawn]) {
        assert.equal(read(credential).scope, 'review:read');
        assert.equal(read(credential).allowComments, undefined);
      }
      assert.deepEqual(pat.authenticate(input.patRetained.token).permissions, ['review']);
      assert.ok(pat.revoke(owner, input.patRevoked.id));
      const rotated = auth.refresh({ clientId, resource, refreshToken: input.rotated.refresh_token });
      const exchanged = auth.exchange({ clientId, resource, redirectUri, code: input.pendingCode, codeVerifier: verifier });
      assert.equal(rotated.scope, 'review:read offline_access');
      assert.equal(exchanged.scope, 'review:read offline_access');
      assert.deepEqual(grants.updateProjects(input.widenedId, ['alpha', 'beta'], owner.checkpoint, verify).projectIds, ['alpha', 'beta']);
      assert.ok(grants.revoke(input.withdrawnId, owner.checkpoint, verify));
      const minted = pat.create(owner, { name: 'Previous client', projectIds: ['alpha'], permissions: ['review'], days: 7 });
      process.stdout.write(JSON.stringify({ rotated, exchanged, minted }));
    } finally { store.close(); }
  `;
  const previous = spawnSync(process.execPath, ['--input-type=module', '-e', script, previousCommentsStore, f.path], {
    input: JSON.stringify({ clientId, resource, redirectUri, verifier, time: initialTime, policy,
      owner: { accountId: f.owner.accountId, checkpoint: f.owner.checkpoint },
      retained, rotated, widened, withdrawn, pendingCode, widenedId, withdrawnId, patRetained, patRevoked }),
    encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(previous.error);
  assert.equal(previous.status, 0, previous.stderr);
  const old = JSON.parse(previous.stdout);
  f.restart();
  assert.equal(f.access(retained.access_token).allowComments, true);
  for (const credential of [old.rotated, old.exchanged]) {
    assert.equal(f.access(credential.access_token).allowComments, undefined);
    const restored = f.refresh(credential.refresh_token, 'review:read ' + commentsScope + ' offline_access');
    assert.equal(restored.scope, 'review:read offline_access');
    assert.equal(f.access(restored.access_token).allowComments, undefined);
  }
  assert.deepEqual(f.access(widened.access_token).projectIds, ['alpha', 'beta']);
  assert.equal(f.access(widened.access_token).allowComments, undefined);
  assert.equal(f.grants().updateProjects(widenedId, ['alpha'], f.owner.checkpoint, f.owner.verify, { allowComments: true }).allowComments, undefined);
  assert.equal(f.access(withdrawn.access_token), null);
  const upgraded = f.store.mcpPersonalTokens;
  assert.deepEqual(upgraded.authenticate(patRetained.token).permissions, ['review', commentsScope]);
  assert.equal(upgraded.authenticate(patRevoked.token), null);
  assert.deepEqual(upgraded.authenticate(old.minted.token).permissions, ['review']);
});

test('cleans only the explicitly confirmed unused approvals of a trusted app through the workbench API', async t => {
  const secondClientId = 'scope-fixture-second';
  const clientIds = [clientId, secondClientId];
  const f = await fixture(t, { mcpPolicy: { resource, clientIds,
    clientRedirects: clientIds.map(clientId => ({ clientId, redirectUris: [redirectUri] })) } });
  const first = f.projectConnection(['alpha']);
  const second = f.projectConnection(['beta'], false);
  const third = f.projectConnection(['gamma']);
  const remains = f.projectConnection(['alpha']);
  const recent = f.projectConnection(['beta']);
  const verified = f.projectConnection(['gamma']);
  const legacy = f.granularConnection();
  const grantId = tokens => f.access(tokens.access_token).grantId;
  const [firstId, secondId, thirdId, remainsId, recentId, verifiedId, legacyId] =
    [first, second, third, remains, recent, verified, legacy].map(grantId);
  const personal = f.store.mcpPersonalTokens.create({ accountId: f.owner.accountId },
    { name: 'Personal fixture', projectIds: ['alpha'], permissions: ['review'], days: 7 });
  const personalId = f.store.mcpPersonalTokens.authenticate(personal.token).grantId;

  function approve(otherClient, actor, projectId) {
    const { requestId } = f.auth().start({ clientId: otherClient, redirectUri, resource, scope: baseReadScope,
      responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' });
    const projectIds = [projectId];
    const offer = f.auth().open(requestId, actor.token, { projectIds });
    const { code } = f.auth().decide(requestId, actor.token, { confirmation: offer.confirmation, decision: 'approve', projectIds });
    return grantId(f.auth().exchange({ clientId: otherClient, redirectUri, resource, code, codeVerifier: verifier }));
  }
  const differentGroup = approve(secondClientId, f.owner, 'alpha');
  const anotherAccount = approve(clientId, f.other, 'private');
  const insert = f.db.prepare(`INSERT INTO latex_mcp_oauth_project_grants
    (approval_id, grant_id, approval_digest, client_id, resource, grantor_id, expires_ms, all_projects, allow_proposals)
    VALUES (?, ?, 'fixture', ?, ?, ?, ?, 1, 0)`);
  const unregistered = randomUUID();
  const anotherResource = randomUUID();
  insert.run('unregistered-app-fixture', unregistered, 'retired-registration', resource, f.owner.accountId, initialTime + 30 * day);
  insert.run('other-resource-fixture', anotherResource, clientId, 'https://other.scope.test/mcp', f.owner.accountId, initialTime + 30 * day);
  const verifiedAt = new Date(initialTime).toISOString();

  const site = 'https://scope.test';
  const unexpected = () => assert.fail('Use only the signed fixture sessions.');
  const server = createLatexAccountServer({ siteOrigin: site, apiOrigin: new URL(resource).origin, databasePath: f.path,
    now: () => initialTime, enableMcp: true, identity: { authorizationUrl: unexpected, exchangeCode: unexpected },
    mcpOAuthClients: clientIds.map(clientId => ({ clientId, name: 'Same displayed name', redirectUris: [redirectUri] })) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeRooms();
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const endpoint = origin + '/api/latex/ai-connections';
  async function call(tokens, name) {
    const sdk = new Client({ name: 'Connection cleanup fixture', version: '1.0.0' });
    try {
      await sdk.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + tokens.access_token } },
      }));
      const result = await sdk.callTool({ name, arguments: {} });
      assert.notEqual(result.isError, true);
    } finally { await sdk.close(); }
  }
  function request(body, actor = f.owner, marker = actor.checkpoint) {
    return fetch(endpoint, { headers: { Origin: site, Cookie: '__Host-strata-latex-session=' + actor.token,
      'X-Strata-Checkpoint-Owner': marker, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  }
  async function page() {
    const response = await request();
    assert.equal(response.status, 200);
    const { grants, next } = await response.json();
    assert.equal(next, null);
    return new Map(grants.map(grant => [grant.id, grant]));
  }
  const before = await page();
  const group = before.get(firstId).group;
  for (const grant of [firstId, secondId, thirdId, remainsId, recentId, verifiedId]) {
    assert.equal(before.get(grant).group, group);
    assert.equal(before.get(grant).cleanupEligible, true);
  }
  assert.deepEqual(before.get(firstId).permissionLabels, ['Read saved source', 'Read review tasks']);
  assert.deepEqual(before.get(firstId).permissions, ['Read saved LaTeX and BibTeX files', 'Read review tasks and their linked source excerpts']);
  assert.deepEqual(before.get(legacyId).permissionLabels, [], 'task grants do not receive project-wide badges');
  assert.equal(before.get(firstId).renewable, true);
  assert.equal(before.get(secondId).renewable, undefined);
  for (const grant of [legacyId, unregistered]) assert.equal(before.get(grant).cleanupEligible, undefined);
  assert.equal(before.get(legacyId).renewable, undefined, 'the legacy refresh does not roll the grant window');
  assert.equal(before.get(unregistered).group, unregistered);
  assert.equal(before.get(unregistered).renewable, undefined, 'a long expiry is not evidence of rolling refresh');
  assert.notEqual(before.get(differentGroup).group, group);
  for (const grant of [personalId, anotherAccount, anotherResource]) assert.equal(before.has(grant), false);

  async function assertChanged(unusedGrantIds, targetGroup = group) {
    const response = await request({ group: targetGroup, unusedGrantIds });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'connection-cleanup-changed' });
    assert.ok(f.access(first.access_token));
  }
  await call(recent, 'list_projects');
  await call(verified, 'get_connection_info');
  const observed = await page();
  assert.equal(observed.get(recentId).lastUsedAt, verifiedAt);
  assert.equal(observed.get(verifiedId).lastVerifiedAt, verifiedAt);
  assert.equal(observed.get(verifiedId).lastUsedAt, undefined);
  for (const grant of [recentId, verifiedId]) assert.equal(observed.get(grant).cleanupEligible, undefined);
  for (const blocked of [recentId, verifiedId, legacyId, unregistered, differentGroup, anotherAccount, anotherResource, personalId]) {
    await assertChanged([firstId, blocked]);
  }
  await assertChanged([unregistered], unregistered);
  assert.equal((await request({ group, unusedGrantIds: [firstId, firstId] })).status, 400);
  assert.equal((await request({ group, unusedGrantIds: Array.from({ length: 21 }, () => randomUUID()) })).status, 400);
  assert.equal((await request({ group, unusedGrantIds: [firstId] }, f.other, f.owner.checkpoint)).status, 409);

  const revoked = f.projectConnection(['gamma']);
  const revokedId = grantId(revoked);
  assert.equal((await request({ grantId: revokedId })).status, 204);
  await assertChanged([firstId, revokedId]);
  assert.equal((await request({ group, unusedGrantIds: [firstId, secondId, thirdId] })).status, 204);
  for (const tokens of [first, second, third]) assert.equal(f.access(tokens.access_token), null);
  assert.throws(() => f.refresh(first.refresh_token), invalidGrant);
  const after = await page();
  for (const id of [firstId, secondId, thirdId]) assert.equal(after.has(id), false);
  assert.equal(after.get(remainsId).cleanupEligible, true);
  assert.ok(f.store.mcpPersonalTokens.authenticate(personal.token));
});

test('groups first-page approvals by verified client identity and manages each signed connection independently', async t => {
  const secondClientId = 'scope-fixture-second';
  const secondRedirect = 'https://second.scope.test/oauth/callback';
  const name = 'Same app name <fixture> ' + 'x'.repeat(88);
  const clients = new Map([[clientId, { name, redirectUris: [redirectUri] }],
    [secondClientId, { name, redirectUris: [secondRedirect] }]]);
  const f = await fixture(t, { mcpPolicy: { resource, cimd: true, clientIds: [...clients.keys()],
    clientRedirects: [...clients].map(([clientId, { redirectUris }]) => ({ clientId, redirectUris })) } });

  function approve(clientId, redirectUri, projectId, metadata, actor = f.owner) {
    const { requestId } = f.auth().start({ clientId, redirectUri, resource, scope: baseReadScope,
      responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' }, metadata);
    const projectIds = [projectId];
    const offer = f.auth().open(requestId, actor.token, { projectIds });
    const { code } = f.auth().decide(requestId, actor.token, { confirmation: offer.confirmation, decision: 'approve', projectIds });
    const token = f.auth().exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier }, metadata);
    return { token, id: f.access(token.access_token).grantId };
  }
  const alpha = approve(clientId, redirectUri, 'alpha');
  const beta = approve(clientId, redirectUri, 'beta');
  const granular = f.granularConnection();
  const granularId = f.access(granular.access_token).grantId;
  const secondAlpha = approve(secondClientId, secondRedirect, 'alpha');
  const secondGamma = approve(secondClientId, secondRedirect, 'gamma');
  const ownToOther = approve(clientId, redirectUri, 'private', undefined, f.other);
  const metadataId = 'https://metadata.scope.test/registration.json';
  const alternateMetadataId = metadataId + '?channel=second';
  const metadataRedirect = 'https://metadata.scope.test/callback';
  const profile = (clientId, name) => ({ clientId, name, authMethod: 'none', canRefresh: true, redirectUris: new Set([metadataRedirect]) });
  const metadataAlpha = approve(metadataId, metadataRedirect, 'alpha', profile(metadataId, 'Metadata app <fixture>'));
  const metadataBeta = approve(metadataId, metadataRedirect, 'beta', profile(metadataId, 'Metadata app renamed'));
  const metadataGamma = approve(alternateMetadataId, metadataRedirect, 'gamma', profile(alternateMetadataId, 'Metadata app <fixture>'));
  const manual = f.store.mcpPersonalTokens.create({ accountId: f.owner.accountId },
    { name: 'Manual fixture', projectIds: ['alpha'], permissions: ['review'], days: 7 });

  const api = new URL(resource).origin;
  const route = '/oauth/connections';
  function build(clients, metadataEnabled) {
    return createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
      clients, sessions: f.sessions, clientMetadata: metadataEnabled ? { client() { assert.fail('settings must use stored identity'); } } : undefined,
      send: (response, status, body, headers) => Object.assign(response, {
        status, body: Buffer.isBuffer(body) ? body.toString('utf8') : body, headers,
      }), readBody: async request => request.body });
  }
  const oauth = build(clients, true);
  async function request({ path = route, fields, actor = f.owner, service = oauth, origin = api } = {}) {
    const response = {};
    const headers = fields ? { origin, 'content-type': 'application/x-www-form-urlencoded' } : {};
    const body = fields && Buffer.from(new URLSearchParams(fields).toString());
    await service.serve({ method: fields ? 'POST' : 'GET', headers, body }, response, new URL(path, api), actor.token);
    return response;
  }
  const grantActions = (body, action = 'revoke-connection') => [...body.matchAll(new RegExp(
    'name="action" value="' + action + '"><input type="hidden" name="grant_id" value="([^"]+)"', 'gu'))].map(([, id]) => id);
  const memberships = body => [...body.matchAll(/<details class="connection-approvals"(?: open)?><summary(?: id="connection-return")?>(.*?)<\/summary><ul class="access-list">(.*?)<\/ul><\/details><\/li>/gsu)]
    .map(([, heading, group]) => ({ heading, body: group, ids: grantActions(group).sort() }));
  const returnField = (body, revokedId) => new RegExp('name="action" value="revoke-connection"><input type="hidden" name="grant_id" value="' +
    revokedId + '"><input type="hidden" name="return_grant" value="([^"]+)"', 'u').exec(body)?.[1];
  const displayed = await request();
  assert.equal(displayed.status, 200);
  assert.doesNotMatch(displayed.body, /<details class="connection-approvals" open/u);
  assert.equal([...displayed.body.matchAll(/<script\b/gu)].length, 1);
  assert.match(displayed.body, /<script nonce="[^"]+">document\.getElementById\('copy-connection-address'\)/u);
  assert.deepEqual(grantActions(displayed.body).sort(), [alpha.id, beta.id, granularId, secondAlpha.id, secondGamma.id,
    metadataAlpha.id, metadataBeta.id, metadataGamma.id].sort());
  const groups = memberships(displayed.body);
  const groupWith = id => groups.find(group => group.ids.includes(id));
  assert.equal(groups.length, 3);
  assert.deepEqual(groupWith(alpha.id).ids, [alpha.id, beta.id, granularId].sort());
  assert.deepEqual(grantActions(groupWith(alpha.id).body, 'update-connection').sort(), [alpha.id, beta.id].sort());
  assert.match(groupWith(alpha.id).heading, /Same app name &lt;fixture&gt;.*Approvals on this page \(<bdi>3<\/bdi>\)/u);
  assert.match(groupWith(alpha.id).body, /Specific files or tasks/u);
  assert.match(groupWith(alpha.id).body, /<bdi>alpha<\/bdi>.*<bdi>beta<\/bdi>|<bdi>beta<\/bdi>.*<bdi>alpha<\/bdi>/u);
  assert.deepEqual(groupWith(secondAlpha.id).ids, [secondAlpha.id, secondGamma.id].sort());
  assert.deepEqual(groupWith(metadataAlpha.id).ids, [metadataAlpha.id, metadataBeta.id].sort());
  assert.match(groupWith(metadataAlpha.id).body, /Metadata app &lt;fixture&gt;/u);
  assert.match(groupWith(metadataAlpha.id).body, /Metadata app renamed/u);
  assert.equal(groupWith(metadataGamma.id), undefined);
  const manualPage = await request({ path: route + '?view=tokens' });
  assert.match(manualPage.body, /Manual fixture/u);
  assert.doesNotMatch(manualPage.body, /class="connection-approvals"/u);

  for (const [locale, copy] of Object.entries(projectCopy)) {
    const localized = await request({ path: route + '?locale=' + locale });
    assert.equal(localized.status, 200, locale);
    const [, tag] = /^<!doctype html><html lang="([^"]+)"/u.exec(localized.body);
    const count = '<bdi>' + (3).toLocaleString(tag) + '</bdi>';
    const approvalGroup = memberships(localized.body).find(group => group.ids.includes(alpha.id));
    assert.ok(approvalGroup.heading.includes(copy.connectionApprovals.replace('{count}', count)), locale);
  }

  const formerRegistration = new Map([[clientId, clients.get(clientId)], [metadataId, { name, redirectUris: [metadataRedirect] }]]);
  for (const [registered, metadataEnabled] of [[formerRegistration, true], [clients, false]]) {
    const retained = await request({ service: build(registered, metadataEnabled) });
    assert.equal(retained.status, 200);
    assert.deepEqual(grantActions(retained.body).sort(), grantActions(displayed.body).sort());
    assert.ok(!memberships(retained.body).some(group => group.ids.includes(metadataAlpha.id)));
    assert.equal(memberships(retained.body).some(group => group.ids.includes(secondAlpha.id)), registered.has(secondClientId));
  }
  const differentOwner = await request({ actor: f.other });
  assert.deepEqual(grantActions(differentOwner.body), [ownToOther.id]);
  const unavailableReturn = await request({ path: route + '?return_grant=' + ownToOther.id });
  assert.match(unavailableReturn.body, /<ul class="access-list" id="connection-return" tabindex="-1">/u);
  assert.ok(!unavailableReturn.body.includes(ownToOther.id));

  const revocation = { action: 'revoke-connection', grant_id: alpha.id, confirmation: f.owner.checkpoint,
    return_grant: returnField(displayed.body, alpha.id) };
  assert.ok([beta.id, granularId].includes(revocation.return_grant));
  assert.equal((await request({ fields: revocation, origin: 'https://second.scope.test' })).status, 403);
  assert.equal((await request({ fields: { ...revocation, confirmation: f.other.checkpoint }, actor: f.other })).status, 404);
  assert.equal((await request({ fields: { action: 'update-connection', grant_id: beta.id, confirmation: f.owner.checkpoint,
    project_scope: 'selected', project_id: 'gamma' } })).status, 303);
  assert.deepEqual(f.access(beta.token.access_token).projectIds, ['gamma']);
  assert.deepEqual(f.access(alpha.token.access_token).projectIds, ['alpha']);
  const revoked = await request({ fields: revocation });
  assert.equal(revoked.status, 303);
  assert.equal(revoked.headers.Location, route + '?return_grant=' + revocation.return_grant + '&locale=en#connection-return');
  const returned = await request({ path: revoked.headers.Location });
  assert.match(returned.body, /<details class="connection-approvals" open><summary id="connection-return">/u);
  assert.deepEqual(memberships(returned.body).find(group => group.ids.includes(beta.id)).ids, [beta.id, granularId].sort());
  assert.equal(f.access(alpha.token.access_token), null);
  assert.throws(() => f.refresh(alpha.token.refresh_token), invalidGrant);
  assert.equal(f.access(f.refresh(beta.token.refresh_token).access_token).grantId, beta.id);
  const otherRefresh = f.auth().refresh({ clientId: secondClientId, resource, refreshToken: secondGamma.token.refresh_token });
  assert.equal(f.access(otherRefresh.access_token).grantId, secondGamma.id);
  const lastRevocation = await request({ fields: { ...revocation, grant_id: granularId, return_grant: returnField(returned.body, granularId) } });
  assert.equal(lastRevocation.status, 303);
  assert.equal(lastRevocation.headers.Location, route + '?return_grant=' + beta.id + '&locale=en#connection-return');
  const remaining = await request({ path: lastRevocation.headers.Location });
  assert.match(remaining.body, /<li id="connection-return" tabindex="-1"><strong dir="auto">/u);
  assert.deepEqual(grantActions(remaining.body).sort(), grantActions(displayed.body).filter(id => id !== alpha.id && id !== granularId).sort());
  assert.ok(!memberships(remaining.body).some(group => group.ids.includes(beta.id)));
  assert.ok(f.store.mcpPersonalTokens.authenticate(manual.token));
});

test('filters the signed connection list before paging and follows current project membership', async t => {
  const f = await fixture(t);
  const idFor = ({ access_token }) => f.access(access_token).grantId;
  const all = idFor(f.exchange(f.commentCode([], true)));
  const selected = idFor(f.projectConnection(['alpha']));
  const otherProject = idFor(f.projectConnection(['beta']));
  const { requestId } = f.start();
  const offer = f.auth().open(requestId, f.other.token, { projectIds: [], allowAllProjects: true });
  const { code } = f.auth().decide(requestId, f.other.token, { confirmation: offer.confirmation,
    decision: 'approve', projectIds: [], allProjects: true });
  const otherAccount = idFor(f.exchange(code));

  const addGranular = f.db.prepare('INSERT INTO latex_mcp_oauth_grants ' +
    '(approval_id, grant_id, approval_digest, client_id, resource, project_id, grantor_id, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const matching = Array.from({ length: 20 }, (_, i) => '00000000-0000-0000-0000-' + String(i + 100).padStart(12, '0'));
  const unrelated = '00000000-0000-0000-0000-000000000001';
  for (const [id, projectId] of [...matching.map(id => [id, 'alpha']), [unrelated, 'beta']]) {
    addGranular.run('paging-' + id, id, 'synthetic', clientId, resource, projectId, f.owner.accountId, initialTime + day);
  }

  const api = new URL(resource).origin;
  const route = '/oauth/connections';
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store,
    clients: new Map([[clientId, { name: 'Fixture host', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body) => Object.assign(response, { status, body: Buffer.isBuffer(body) ? body.toString() : body }) });
  async function request(projectId, actor = f.owner, after = '') {
    const response = {};
    const query = new URLSearchParams({ project_id: projectId, locale: 'en', ...(after && { after }) });
    await oauth.serve({ method: 'GET', headers: {} }, response, new URL(route + '?' + query, api), actor.token);
    return response;
  }
  const listed = body => [...body.matchAll(
    /name="action" value="revoke-connection"><input type="hidden" name="grant_id" value="([^"]+)"/gu)].map(([, id]) => id);

  const first = await request('alpha');
  assert.equal(first.status, 200);
  assert.equal(listed(first.body).length, 20);
  const cursor = /href="[^"]+project_id=alpha[^"]+after=([a-f0-9-]+)/u.exec(first.body)?.[1];
  assert.ok(cursor);
  const second = await request('alpha', f.owner, cursor);
  assert.equal(second.status, 200);
  assert.deepEqual([...listed(first.body), ...listed(second.body)], [...matching, selected, all].sort());
  assert.ok(!second.body.includes('after='));
  for (const id of [otherProject, unrelated, otherAccount]) {
    assert.ok(!first.body.includes(id) && !second.body.includes(id));
  }

  const shared = await request('alpha', f.other);
  assert.equal(shared.status, 200);
  assert.deepEqual(listed(shared.body), [otherAccount]);
  f.db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?").run('alpha', f.other.accountId);
  const viewer = await request('alpha', f.other);
  assert.equal(viewer.status, 200);
  assert.deepEqual(listed(viewer.body), [otherAccount]);
  assert.equal((await request('private')).status, 403);
  assert.equal((await request('alpha', {})).status, 401);
  const removeMembership = f.db.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?');
  removeMembership.run('alpha', f.other.accountId);
  const removed = await request('alpha', f.other);
  assert.equal(removed.status, 403);
  assert.deepEqual(listed(removed.body), []);

  const empty = f.login('empty-filter-owner');
  f.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run('empty-filter', empty.accountId);
  const stillEmpty = await request('empty-filter', empty);
  assert.equal(stillEmpty.status, 200);
  assert.match(stillEmpty.body, /No active connections for this selection\./u);
  assert.deepEqual(listed(stillEmpty.body), []);
});

test('shows first-use setup and verifies only the selected active connection in the signed settings page', async t => {
  const f = await fixture(t);
  const grants = f.store.mcpOAuthGrants;
  const observed = new Map();
  const snapshots = { ...f.store, mcpOAuthGrants: { ...grants, listOwned(...args) {
    const page = grants.listOwned(...args);
    return { ...page, grants: page.grants.map(grant => ({ ...grant, lastVerifiedAt: observed.get(grant.grantId) })) };
  } } };
  const api = new URL(resource).origin;
  const route = '/oauth/connections';
  const oauth = createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots,
    clients: new Map([[clientId, { name: 'Fixture app', redirectUris: [redirectUri] }]]), sessions: f.sessions,
    send: (response, status, body, headers) => Object.assign(response, { status, body: body?.toString(), headers }) });
  async function request(parameters, actor = f.owner) {
    const response = {};
    const query = new URLSearchParams({ locale: 'en', ...parameters });
    await oauth.serve({ method: 'GET', headers: {} }, response, new URL(route + '?' + query, api), actor.token);
    return response;
  }

  const setup = await request();
  assert.equal(setup.status, 200);
  assert.match(setup.body, /<h1>AI connections<\/h1>/u);
  assert.match(setup.body, /class="connection-setup" open/u);
  assert.match(setup.body, /id="connection-address"[^>]+value="https:\/\/api\.scope\.test\/mcp" readonly/u);
  assert.match(setup.body, /Claude[\s\S]+ChatGPT[\s\S]+Other clients[\s\S]+get_connection_info/u);
  for (const anchor of ['claude', 'chatgpt', 'connect']) {
    assert.ok(setup.body.includes('/latex-mcp/#' + anchor + '" hreflang="en"'));
  }
  const nonce = /script-src 'nonce-([^']+)'/u.exec(setup.headers['Content-Security-Policy'])?.[1];
  assert.ok(nonce);
  assert.ok(setup.body.includes('<script nonce="' + nonce + '">'));
  assert.doesNotMatch(setup.body, /name="test_connection"/u);

  const alpha = f.access(f.projectConnection(['alpha']).access_token).grantId;
  const beta = f.access(f.projectConnection(['beta']).access_token).grantId;
  const granular = f.access(f.granularConnection().access_token).grantId;
  const pending = await request({ test_connection: alpha, project_id: 'alpha' });
  assert.match(pending.body, /id="connection-test" tabindex="-1" role="status">Approved\. Waiting/u);
  assert.doesNotMatch(pending.body, /Connection verified/u);
  observed.set(beta, '2026-12-06T08:09:10.000Z');
  const restored = await request({ test_connection: beta });
  assert.match(restored.body, /<details class="connection-approvals" open>/u);
  assert.match(restored.body, /id="connection-test"[^>]+>Connection verified · Last verified <time datetime="2026-12-06T08:09:10\.000Z">/u);
  assert.equal([...restored.body.matchAll(/id="connection-test"/gu)].length, 1);
  const noLongerShown = /id="connection-test"[^>]*>This approval is no longer shown here\./u;
  const otherProject = await request({ test_connection: beta, project_id: 'alpha' });
  assert.equal(otherProject.status, 404);
  assert.match(otherProject.body, noLongerShown);
  assert.match(otherProject.body, /<option value="alpha" selected>/u);
  assert.ok(otherProject.body.includes('name="test_connection" value="' + alpha + '"'));
  assert.ok(!otherProject.body.includes(beta));
  const otherAccount = await request({ test_connection: alpha }, f.other);
  assert.equal(otherAccount.status, 404);
  assert.match(otherAccount.body, noLongerShown);
  assert.ok(!otherAccount.body.includes(alpha));
  const savedTask = await request({ test_connection: granular });
  assert.equal(savedTask.status, 404);
  assert.match(savedTask.body, noLongerShown);
  const tokens = await request({ view: 'tokens' });
  assert.match(tokens.body, /<h1>Personal access tokens<\/h1>/u);
  assert.doesNotMatch(tokens.body, /name="test_connection"/u);
});

test('matches the signed Saved changes approval reference to its own SDK connection and report', async t => {
  const siblingClientId = 'scope-history-sibling';
  const f = await fixture(t, { mcpPolicy: {
    ...policy, clientIds: [clientId, siblingClientId], clientRedirects: [...policy.clientRedirects, { clientId: siblingClientId, redirectUris: [redirectUri] }],
  } });
  const projectId = 'alpha';
  const path = 'main.tex';
  const companionPath = 'companion.tex';
  const owner = f.owner.verify();
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const savedSource = 'Opening\nCurrent sentence.\nBridge.\nClosing.\n';
  putProject(doc, { main: path, files: {
    [path]: 'Opening\nEarlier sentence.\nBridge.\nRemoved line.\nClosing.\n',
    [companionPath]: 'Opening\rEarlier companion sentence.\rClosing\r',
  } });
  const files = projectMaps(doc).files;
  const source = files.get(path);
  const companion = files.get(companionPath);
  const save = (expectedRevision, actor = owner) => f.store.commitSnapshot(actor, { projectId, expectedRevision,
    operationId: 'reference-save-' + expectedRevision, format: 'yjs-v1', payload: Y.encodeStateAsUpdate(doc), requireHeadCoverage: true });
  assert.equal(save(0).headRevision, 1);
  source.delete(0, source.length);
  source.insert(0, savedSource);
  companion.delete(0, companion.length);
  companion.insert(0, 'Opening\rCurrent companion sentence.\rClosing\r');
  assert.equal(save(1).headRevision, 2);
  source.insert(source.length, 'Temporary save.\n');
  const temporary = save(2);
  assert.equal(f.store.deleteSnapshot(owner, { projectId, snapshotId: temporary.snapshotId }), true);
  const restored = f.store.readHead(owner, { projectId }, { expectedRevision: 4 });
  assert.equal(restored.snapshot.snapshotRevision, 2);

  const first = f.exchange(f.historyCode()).access_token;
  const oauth = f.auth();
  const siblingRequest = oauth.start({ clientId: siblingClientId, redirectUri, resource, scope: baseReadScope,
    responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' });
  const siblingOffer = oauth.open(siblingRequest.requestId, f.owner.token, { projectIds: [projectId], allowHistory: true });
  const siblingDecision = oauth.decide(siblingRequest.requestId, f.owner.token, { confirmation: siblingOffer.confirmation,
    decision: 'approve', projectIds: [projectId], allowHistory: true });
  const sibling = oauth.exchange({ clientId: siblingClientId, redirectUri, resource, code: siblingDecision.code, codeVerifier: verifier }).access_token;
  const noHistory = f.projectConnection([projectId]).access_token;
  const grantIds = [first, sibling, noHistory].map(token => f.access(token).grantId);
  assert.equal(new Set(grantIds).size, 3);
  const apiOrigin = new URL(resource).origin;
  const route = '/oauth/connections';
  const unexpected = () => assert.fail('Use only the signed fixture sessions.');
  const server = createLatexAccountServer({ siteOrigin: 'https://scope.test', apiOrigin, databasePath: f.path, now: () => initialTime,
    enableMcp: true, enableMcpSavedChanges: true,
    mcpOAuthClients: [clientId, siblingClientId].map(id => ({ clientId: id, name: 'Repeated fixture app', redirectUris: [redirectUri] })),
    identity: { authorizationUrl: unexpected, exchangeCode: unexpected } });
  const clients = [];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function connect(token) {
      const sdk = new Client({ name: 'Saved changes reference fixture', version: '1.0.0' });
      clients.push(sdk);
      await sdk.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }));
      return sdk;
    }
    const input = { projectId, path, fromSave: 1, toSave: 2, expectedRevision: 4 };
    const compare = (sdk, selection = input) => sdk.callTool({ name: 'get_changes', arguments: selection });
    const diff = (sdk, selection) => sdk.callTool({ name: 'get_diff', arguments: selection });
    const caller = await connect(first);
    const neighbor = await connect(sibling);
    const denials = await Promise.all([compare(caller), compare(neighbor)]);
    const references = denials.map(({ isError, content, structuredContent }) => {
      assert.equal(isError, true);
      assert.equal(structuredContent.error, 'saved-changes-unavailable');
      assert.match(structuredContent.approvalReference, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/u);
      assert.equal(JSON.parse(content[0].text).approvalReference, structuredContent.approvalReference);
      return structuredContent.approvalReference;
    });
    assert.notEqual(...references);
    for (const grantId of grantIds) assert.ok(!JSON.stringify(denials).includes(grantId));
    const denied = await compare(caller, { ...input, projectId: 'beta' });
    assert.deepEqual(denied.structuredContent, { error: 'access-denied' });
    const limited = (await (await connect(noHistory)).listTools()).tools.map(({ name }) => name);
    assert.ok(limited.includes('read'));
    assert.ok(!limited.includes('get_changes'));
    assert.ok(!limited.includes('get_diff'));

    function settings(address, actor = f.owner, fields) {
      return fetch(new URL(address, origin), { redirect: 'manual', headers: { Cookie: '__Host-strata-latex-session=' + actor.token,
        ...(fields && { Origin: apiOrigin }) }, ...(fields && { method: 'POST', body: new URLSearchParams(fields) }) });
    }
    const selected = route + '?locale=en&project_id=' + projectId;
    const otherSettings = await settings(selected, f.other);
    assert.equal(otherSettings.status, 200);
    const otherPage = await otherSettings.text();
    assert.doesNotMatch(otherPage, /name="grant_id"|saved_changes=/u);
    for (const grantId of grantIds) assert.ok(!otherPage.includes(grantId));
    assert.equal((await settings(selected + '&saved_changes=' + grantIds[0], f.other)).status, 403);
    const response = await settings(selected);
    assert.equal(response.status, 200);
    const rows = [...(await response.text()).matchAll(/<li><strong dir="auto">[\s\S]*?<\/li>/gu)].map(([row]) => row);
    const label = reference => projectCopy.en.connectionApprovalReference + ' <bdi dir="ltr">' + reference + '</bdi>';
    const matched = references.map(reference => {
      const found = rows.filter(row => row.includes(label(reference)));
      assert.equal(found.length, 1);
      return found[0];
    });
    assert.notEqual(...matched);
    const reportLinks = matched.map(row => {
      const link = /href="(\/oauth\/connections\?[^"\n]+)">Saved changes<\/a>/u.exec(row);
      assert.ok(link);
      return link[1].replaceAll('&amp;', '&');
    });
    async function approveReport(index, toSave, expectedRevision, { includeDiffText = false, file = path } = {}) {
      const opened = await settings(reportLinks[index]);
      assert.equal(opened.status, 200);
      const approve = [...(await opened.text()).matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gu)]
        .map(([form]) => form).find(form => form.includes('name="action" value="approve-saved-changes"'));
      assert.ok(approve);
      const values = Object.fromEntries([...approve.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]+)"/gu)]
        .map(([, name, value]) => [name, value]));
      assert.equal(values.grant_id, grantIds[index]);
      assert.equal(values.expected_revision, String(expectedRevision));
      const choices = name => new RegExp('<select\\b[^>]*name="' + name + '"[^>]*>([\\s\\S]*?)<\\/select>', 'u').exec(approve)?.[1];
      assert.match(choices('from_save') ?? '', /<option value="1"/u);
      assert.match(choices('to_save') ?? '', new RegExp('<option value="' + toSave + '"', 'u'));
      const diffOption = /<input\b[^>]*name="include_diff_text"[^>]*>/u.exec(approve)?.[0];
      assert.match(diffOption ?? '', /\btype="checkbox"/u);
      assert.doesNotMatch(diffOption, /\bchecked\b/u);
      assert.equal((await settings(route, f.owner, { ...values, path: file, from_save: '1', to_save: String(toSave),
        ...(includeDiffText ? { include_diff_text: '1' } : {}) })).status, 303);
    }
    await approveReport(0, 2, 4);
    const current = await compare(caller);
    assert.ok(!current.isError);
    const replacement = { fromLine: 2, toLine: 2 };
    assert.deepEqual(current.structuredContent.changes, [{ before: replacement, after: replacement },
      { before: { fromLine: 4, toLine: 4 }, after: null }]);
    assert.equal(current.structuredContent.approvalReference, undefined);
    assert.deepEqual(current.content, [{ type: 'text', text: JSON.stringify(current.structuredContent) }]);
    assert.deepEqual(await compare(neighbor), denials[1]);

    const firstPage = await compare(caller, { ...input, limit: 1 });
    assert.equal(firstPage.content[0].text, JSON.stringify(firstPage.structuredContent));
    assert.equal(firstPage.content.length, 2);
    const hint = /^\[More saved changes\. Continue with get_changes using (.+)\]$/u.exec(firstPage.content[1].text);
    assert.ok(hint);
    const continuation = JSON.parse(hint[1]);
    assert.deepEqual(continuation, { ...input, limit: 1, cursor: firstPage.structuredContent.nextCursor });
    const wrongRevision = await compare(caller, { ...continuation, expectedRevision: 2 });
    assert.deepEqual(wrongRevision.structuredContent, { error: 'revision-conflict', currentRevision: 4 });
    assert.match(JSON.parse(wrongRevision.content[0].text).message, /logical saved revision 4 as expectedRevision.*same cursor/u);
    const lastPage = await compare(caller, continuation);
    assert.equal(lastPage.structuredContent.nextCursor, null);
    assert.deepEqual(lastPage.content, [{ type: 'text', text: JSON.stringify(lastPage.structuredContent) }]);
    assert.deepEqual(lastPage.structuredContent.changes, current.structuredContent.changes.slice(1));

    await approveReport(1, 2, 4);
    const siblingPage = await compare(neighbor, { ...input, limit: 1 });
    const siblingCursor = siblingPage.structuredContent.nextCursor;
    assert.ok(siblingCursor);
    assert.notEqual(siblingCursor, continuation.cursor);
    assert.deepEqual((await compare(neighbor, continuation)).structuredContent, { error: 'saved-changes-cursor' });

    source.insert(source.length, 'Confirmed by the collaborator.\n');
    assert.equal(save(4, f.other.verify()).headRevision, 5);
    const stale = await compare(caller, continuation);
    assert.deepEqual(stale.structuredContent, { error: 'revision-conflict', currentRevision: 5 });
    assert.match(JSON.parse(stale.content[0].text).message, /owner to approve a new comparison for saved revision 5 in Connected apps.*without a cursor/u);
    assert.deepEqual(await compare(caller, { ...continuation, expectedRevision: 5 }), stale);
    const staleWithSiblingCursor = await compare(caller, { ...continuation, cursor: siblingCursor });
    assert.deepEqual(staleWithSiblingCursor.structuredContent, { error: 'saved-changes-cursor' });
    assert.doesNotMatch(staleWithSiblingCursor.content[0].text, /revision 5|approve a new comparison/u);
    assert.deepEqual(await compare(caller, { ...continuation, projectId: 'beta' }), denied);

    await approveReport(0, 2, 5);
    const historical = { ...input, expectedRevision: 5, limit: 1 };
    const historicalPage = await compare(caller, historical);
    assert.equal(historicalPage.structuredContent.headRevision, 5);
    assert.deepEqual(historicalPage.structuredContent.changes, current.structuredContent.changes.slice(0, 1));
    const historicalCursor = historicalPage.structuredContent.nextCursor;
    assert.ok(historicalCursor);
    assert.deepEqual((await compare(caller, { ...historical, cursor: historicalCursor })).structuredContent.changes,
      current.structuredContent.changes.slice(1));

    const savedHead = f.store.readHead(owner, { projectId }, { expectedRevision: 5 });
    const diffInput = { projectId, from: 1, to: 2, expectedRevision: 5 };
    function assertWithheld(result, error, reference) {
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent.diff, undefined);
      assert.equal(result.structuredContent.error, error);
      assert.equal(result.structuredContent.approvalReference, reference);
      assert.doesNotMatch(JSON.stringify(result), /Earlier sentence\.|Current sentence\.|Removed line\.|companion sentence\./u);
    }
    assertWithheld(await diff(caller, diffInput), 'saved-diff-approval-required', references[0]);
    const rangesInput = { ...input, expectedRevision: 5 };
    const existingRanges = await compare(caller, rangesInput);
    await approveReport(1, 2, 5);
    const refreshedSibling = await compare(neighbor, historical);
    assert.ok(!refreshedSibling.isError && refreshedSibling.structuredContent.nextCursor);
    const refreshedSiblingNext = { ...historical, cursor: refreshedSibling.structuredContent.nextCursor };

    await approveReport(0, 2, 5, { includeDiffText: true });
    const allDiff = await diff(caller, diffInput);
    assert.ok(!allDiff.isError, JSON.stringify(allDiff));
    const { diff: unified, lineCount, nextCursor, ...diffScope } = allDiff.structuredContent;
    assert.deepEqual(diffScope, { projectId, path, from: 1, to: 2, headRevision: 5, changed: true });
    assert.equal(nextCursor, null);
    const changedLines = patch => patch.split('\n').filter(line => /^[+-]/u.test(line) && !/^(?:---|\+\+\+) /u.test(line));
    const expectedChanges = ['-Earlier sentence.', '+Current sentence.', '-Removed line.'];
    assert.deepEqual(changedLines(unified), expectedChanges);
    assert.equal(lineCount, expectedChanges.length);
    const unapprovedText = /companion sentence\.|Confirmed by the collaborator|Opening|Bridge\.|Closing\./u;
    assert.doesNotMatch(unified, unapprovedText);

    const diffPageInput = { ...diffInput, path, limit: 2 };
    const diffFirst = await diff(caller, diffPageInput);
    assert.ok(!diffFirst.isError && diffFirst.structuredContent.nextCursor);
    assert.equal(diffFirst.content[0].text, diffFirst.structuredContent.diff);
    const diffHint = /^\[More diff lines\. Continue with get_diff using (.+)\]$/u.exec(diffFirst.content[1].text);
    assert.ok(diffHint);
    const diffNext = JSON.parse(diffHint[1]);
    assert.deepEqual(diffNext, { ...diffPageInput, cursor: diffFirst.structuredContent.nextCursor });
    const diffLast = await diff(caller, diffNext);
    assert.ok(!diffLast.isError);
    assert.equal(diffLast.structuredContent.nextCursor, null);
    const pagedChanges = [diffFirst, diffLast].flatMap(({ structuredContent: page }) => {
      const changes = changedLines(page.diff);
      assert.equal(page.lineCount, changes.length);
      assert.doesNotMatch(page.diff, unapprovedText);
      return changes;
    });
    assert.deepEqual(pagedChanges, expectedChanges);
    assert.deepEqual(await compare(caller, rangesInput), existingRanges);
    const activeRanges = await compare(caller, historical);
    assert.ok(!activeRanges.isError && activeRanges.structuredContent.nextCursor);
    assertWithheld(await diff(caller, { ...diffInput, path: companionPath }), 'saved-changes-unavailable', references[0]);
    assertWithheld(await diff(caller, { ...diffInput, to: 5 }), 'saved-changes-unavailable', references[0]);
    assertWithheld(await diff(neighbor, diffInput), 'saved-diff-approval-required', references[1]);

    const authorized = await (await settings(reportLinks[0])).text();
    const report = /<p class="saved-changes-report">([\s\S]*?)<\/p>/u.exec(authorized)?.[1].replace(/<[^>]+>/gu, '');
    const wording = projectCopy.en.savedChangesReport.replace('{path}', path).replace('{from}', '1').replace('{to}', '2');
    assert.ok(report?.includes(wording));
    assert.equal((await settings(route, f.owner, { action: 'withdraw-saved-changes', confirmation: f.owner.checkpoint,
      grant_id: grantIds[0], project_id: projectId })).status, 303);
    const withdrawnRanges = await compare(caller, { ...historical, cursor: activeRanges.structuredContent.nextCursor });
    assert.equal(withdrawnRanges.structuredContent.error, 'saved-changes-unavailable');
    assertWithheld(await diff(caller, diffNext), 'saved-changes-unavailable', references[0]);
    assertWithheld(await diff(caller, diffInput), 'saved-changes-unavailable', references[0]);
    assert.deepEqual(f.store.readHead(owner, { projectId }, { expectedRevision: 5 }).snapshot, savedHead.snapshot);

    await approveReport(0, 2, 5, { includeDiffText: true, file: companionPath });
    const rangeCall = { name: 'get_changes', arguments: { projectId, path: companionPath, fromSave: 1, toSave: 2, expectedRevision: 5 } };
    const unsupported = await diff(caller, { projectId, from: 1, to: 2, limit: 400 });
    assert.equal(unsupported.isError, true);
    assert.deepEqual(unsupported.structuredContent, { error: 'saved-diff-unsupported-line-endings', nextCall: rangeCall });
    const advice = JSON.parse(unsupported.content[0].text);
    assert.deepEqual(advice.nextCall, rangeCall);
    assert.match(advice.message, /standalone carriage returns.*get_changes/u);
    assert.doesNotMatch(JSON.stringify(unsupported), /companion sentence\.|Opening|Closing/u);
    const ranges = await caller.callTool(rangeCall);
    assert.deepEqual(ranges.structuredContent, { projectId, path: companionPath, fromSave: 1, toSave: 2, headRevision: 5,
      changed: true, changes: [{ before: replacement, after: replacement }], nextCursor: null });
    const unrelated = await neighbor.callTool(rangeCall);
    assert.equal(unrelated.structuredContent.error, 'saved-changes-unavailable');
    assert.equal(unrelated.structuredContent.nextCall, undefined);
    assert.deepEqual(f.store.readHead(owner, { projectId }, { expectedRevision: 5 }).snapshot, savedHead.snapshot);

    await approveReport(0, 5, 5);
    assert.equal((await caller.callTool(rangeCall)).structuredContent.error, 'saved-changes-unavailable');
    const renewed = { ...input, toSave: 5, expectedRevision: 5, limit: 1 };
    const fresh = await compare(caller, renewed);
    assert.equal(fresh.structuredContent.headRevision, 5);
    assert.ok(fresh.structuredContent.nextCursor);
    assert.deepEqual((await compare(caller, { ...renewed, cursor: continuation.cursor })).structuredContent, { error: 'saved-changes-cursor' });
    const siblingBeforeRevocation = await compare(neighbor, refreshedSiblingNext);
    assert.deepEqual(siblingBeforeRevocation.structuredContent.changes, current.structuredContent.changes.slice(1));
    assert.equal((await settings(route, f.owner, { action: 'revoke-connection', confirmation: f.owner.checkpoint,
      grant_id: grantIds[0], project_id: projectId })).status, 303);
    await assert.rejects(compare(caller, { ...renewed, cursor: fresh.structuredContent.nextCursor }), { code: 401 });
    assert.deepEqual(await compare(neighbor, refreshedSiblingNext), siblingBeforeRevocation);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    server.closeRooms();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
});

test('scopes saved-change form rendering and POST to the signed owner and the selected OAuth connection', async t => {
  const f = await fixture(t);
  const api = new URL(resource).origin;
  const route = '/oauth/connections';
  const projectId = 'alpha';
  const eligible = f.access(f.exchange(f.historyCode([projectId])).access_token);
  const unrelated = f.access(f.exchange(f.historyCode(['beta'])).access_token);
  const unapproved = f.access(f.projectConnection([projectId]).access_token);
  const all = f.access(f.exchange(f.commentCode([], true)).access_token);
  const { grantId } = eligible;
  const path = "parts/draft & author's notes.tex";
  const escapedPath = 'parts/draft &amp; author&#39;s notes.tex';
  const legacyPath = "parts/<draft>&\"' notes.tex";
  const opened = route + '?project_id=alpha&saved_changes=' + grantId + '&locale=en';
  const calls = { options: [], approve: [], withdraw: [] };
  let prepared = { headRevision: 9, toSave: 2, fromSaves: [{ save: 7, savedAt: '2026-12-05T08:01:00.000Z' }], files: [path] };
  const ownerProof = { token: f.owner.token, confirmation: f.owner.checkpoint };
  const selection = { projectId, grantId };
  let report;
  let reject;
  let optionError;
  let holdOptions;
  let hold;

  const savedChanges = {
    async options(browser, target) {
      calls.options.push([browser, target]);
      if (holdOptions) {
        holdOptions.started.resolve();
        await holdOptions.finish.promise;
      }
      if (optionError) throw Object.assign(new Error('Internal options fixture detail'), { code: optionError });
      return { ...prepared, ...(report && { report }) };
    },
    async approve(browser, target, signal) {
      calls.approve.push([browser, target]);
      assert.equal(signal.aborted, false);
      if (hold) {
        hold.resolve(signal);
        await new Promise((_, reject) => signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('Request stopped'), { code: 'saved-changes-aborted' }));
        }, { once: true }));
      }
      if (reject) throw Object.assign(new Error('Internal fixture detail'), { code: reject });
      report = { path, fromSave: 7, toSave: 2, expiresAt: '2026-12-05T08:31:00.000Z' };
    },
    withdraw(browser, target) {
      calls.withdraw.push([browser, target]);
      if (!report) return false;
      report = undefined;
      return true;
    },
  };
  function build(service) {
    return createLatexMcpOAuth({ api, site: 'https://scope.test', workbenchPath: '/latex/', snapshots: f.store, savedChanges: service,
      clients: new Map([[clientId, { name: 'Fixture host', redirectUris: [redirectUri] }]]), sessions: f.sessions,
      send: (response, status, body, headers = {}) => Object.assign(response, {
        status, body: Buffer.isBuffer(body) ? body.toString('utf8') : body, headers,
      }),
      readBody: async request => request.body,
    });
  }
  const oauth = build(savedChanges);
  function request(address, fields, actor = f.owner, origin = api, instance = oauth) {
    const request = Object.assign(new EventEmitter(), {
      method: fields ? 'POST' : 'GET',
      headers: fields ? { origin, 'content-type': 'application/x-www-form-urlencoded' } : {},
      body: fields ? Buffer.from(new URLSearchParams(fields).toString()) : undefined,
    });
    const response = new EventEmitter();
    return { request, response, done: instance.serve(request, response, new URL(address, api), actor.token).then(() => response) };
  }
  const tokenSetup = route + '?view=tokens&locale=en';
  const form = { confirmation: f.owner.checkpoint, action: 'approve-saved-changes', locale: 'en', project_id: projectId,
    grant_id: grantId, path, from_save: '7', to_save: '2', expected_revision: '9' };
  const withdrawal = { confirmation: f.owner.checkpoint, action: 'withdraw-saved-changes', locale: 'en', project_id: projectId, grant_id: grantId };

  assert.doesNotMatch((await request(route).done).body, /name="action" value="approve-saved-changes"/u);
  assert.doesNotMatch((await request(tokenSetup).done).body, /saved_changes=|approve-saved-changes|withdraw-saved-changes/u);
  const selected = await request(route + '?project_id=alpha&locale=en').done;
  assert.equal(selected.status, 200);
  assert.ok(selected.body.includes('saved_changes=' + grantId));
  for (const excluded of [unrelated.grantId, unapproved.grantId, all.grantId]) {
    assert.ok(!selected.body.includes('saved_changes=' + excluded));
  }
  assert.deepEqual(calls.options, []);
  const noRights = await request(opened, undefined, f.other).done;
  assert.equal(noRights.status, 403);
  assert.doesNotMatch(noRights.body, /saved-changes-file|approve-saved-changes/u);
  const legacy = build(undefined);
  assert.doesNotMatch((await request(opened, undefined, f.owner, api, legacy).done).body, /saved-changes-file|approve-saved-changes/u);
  assert.equal((await request(route, form, f.owner, api, legacy).done).status, 400);
  assert.deepEqual(calls.options, []);
  assert.deepEqual(calls.approve, []);

  const ready = await request(opened).done;
  assert.equal(ready.status, 200);
  assert.ok(ready.body.includes('name="confirmation" value="' + f.owner.checkpoint + '"'));
  assert.match(ready.body, /name="path" required><option value="" disabled selected>/u);
  assert.match(ready.body, /name="from_save" required><option value="" disabled selected>/u);
  assert.ok(ready.body.includes('value="' + escapedPath + '">' + escapedPath));
  assert.ok(!ready.body.includes(path));
  assert.match(ready.body, /name="to_save" value="2"/u);
  assert.match(ready.body, /name="expected_revision" value="9"/u);
  assert.match(ready.body, /Dec 5, 2026, 8:01 AM UTC/u);
  assert.doesNotMatch(ready.body, /withdraw-saved-changes/u);
  assert.deepEqual(calls.options, [[ownerProof, selection]]);
  assert.deepEqual(calls.approve, []);
  const previous = prepared;
  prepared = { preparing: true };
  const waiting = await request(opened).done;
  assert.equal(waiting.status, 200);
  assert.ok(waiting.body.includes(projectCopy.en.savedChangesPreparing));
  assert.ok(waiting.body.includes(projectCopy.en.revokeEntireConnection));
  assert.match(waiting.body, /<section class="comparison" aria-labelledby="saved-changes">/u);
  assert.match(waiting.body, /name="action" value="withdraw-saved-changes"/u);
  assert.doesNotMatch(waiting.body, /name="action" value="approve-saved-changes"/u);
  prepared = previous;
  for (const [error, message] of [['saved-changes-unavailable', projectCopy.en.savedChangesUnavailable],
    ['saved-changes-busy', projectCopy.en.savedChangesBusy]]) {
    optionError = error;
    const result = await request(opened).done;
    assert.equal(result.status, 200);
    assert.ok(result.body.includes(message));
    assert.match(result.body, /name="action" value="revoke-connection"/u);
    assert.match(result.body, /name="action" value="update-connection"/u);
    assert.doesNotMatch(result.body, /name="action" value="approve-saved-changes"|Internal options fixture detail/u);
  }
  optionError = null;

  // A legacy name must still be escaped on GET, even though it cannot be submitted.
  prepared.files = [legacyPath];
  const legacyOptions = await request(opened).done;
  assert.ok(legacyOptions.body.includes('parts/&lt;draft&gt;&amp;&quot;&#39; notes.tex'));
  prepared.files = [path];
  const wrongOrigin = await request(route, form, f.owner, 'https://other.scope.test').done;
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await request(route, { ...form, confirmation: f.other.checkpoint }).done).status, 409);
  assert.equal((await request(route, { ...form, confirmation: f.other.checkpoint }, f.other).done).status, 403);
  for (const invalid of [{ path: '../memo.tex' }, { path: legacyPath }, { from_save: '01' }, { from_save: '2' }, { expected_revision: '6' },
    { to_save: 'NaN' }, { after: 'bad' }]) {
    assert.equal((await request(route, { ...form, ...invalid }).done).status, 400);
  }
  assert.equal((await request(route, [...Object.entries(form), ['path', 'another.tex']]).done).status, 400);
  assert.deepEqual(calls.approve, []);

  const approved = await request(route, form).done;
  assert.equal(approved.status, 303);
  const location = new URL(approved.headers.Location, api);
  assert.equal(location.searchParams.get('project_id'), projectId);
  assert.equal(location.searchParams.get('saved_changes'), grantId);
  assert.equal(location.hash, '#saved-changes');
  const exact = { ...selection, path, fromSave: 7, toSave: 2, expectedRevision: 9 };
  assert.deepEqual(calls.approve, [[ownerProof, exact]]);
  const showing = await request(approved.headers.Location).done;
  assert.ok(showing.body.includes('<bdi>' + escapedPath + '</bdi>'));
  assert.match(showing.body, /datetime="2026-12-05T08:31:00.000Z">Dec 5, 2026, 8:31 AM UTC/u);
  assert.match(showing.body, /name="action" value="withdraw-saved-changes"/u);
  const allOptions = prepared;
  prepared = { ...allOptions, files: [], fromSaves: [] };
  const withdrawOnly = await request(approved.headers.Location).done;
  assert.equal(withdrawOnly.status, 200);
  assert.match(withdrawOnly.body, /name="action" value="withdraw-saved-changes"/u);
  assert.doesNotMatch(withdrawOnly.body, /name="action" value="approve-saved-changes"/u);
  prepared = allOptions;
  assert.equal((await request(route, withdrawal).done).status, 303);
  assert.deepEqual(calls.withdraw, [[ownerProof, selection]]);
  assert.doesNotMatch((await request(opened).done).body, /withdraw-saved-changes/u);

  for (const [error, status] of [['saved-changes-input', 400], ['saved-changes-unavailable', 404], ['revision-conflict', 409],
    ['saved-changes-aborted', 409], ['saved-changes-busy', 503]]) {
    reject = error;
    const failed = await request(route, form).done;
    assert.equal(failed.status, status);
    if (error === 'revision-conflict') assert.ok(failed.body.includes(projectCopy.en.savedChangesStale));
    if (error === 'saved-changes-aborted') {
      assert.ok(failed.body.includes(projectCopy.en.savedChangesCanceled));
      assert.ok(!failed.body.includes(projectCopy.en.savedChangesBusy));
    }
    assert.doesNotMatch(failed.body, /Internal fixture detail/u);
  }
  reject = null;
  hold = Promise.withResolvers();
  const interrupted = request(route, form);
  const signal = await hold.promise;
  interrupted.response.emit('close');
  const closed = await interrupted.done;
  assert.equal(signal.aborted, true);
  assert.equal(closed.status, undefined);
  assert.equal(interrupted.request.listenerCount('aborted'), 0);
  assert.equal(interrupted.response.listenerCount('close'), 0);

  // Simulate the comparison service holding unrelated fully parsed
  // approvals. Their original request bodies must not block withdrawal.
  const waitingForms = [];
  try {
    for (let index = 0; index < 10; index++) {
      hold = Promise.withResolvers();
      const running = request(route, { ...form, grant_id: randomUUID() });
      waitingForms.push(running);
      const waitingSignal = await Promise.race([hold.promise, running.done.then(() => null)]);
      assert.ok(waitingSignal && !waitingSignal.aborted);
    }
    report = prepared;
    assert.equal((await request(route, withdrawal).done).status, 303);
    assert.equal(report, undefined);
  } finally {
    for (const pending of waitingForms) pending.response.emit('close');
    await Promise.all(waitingForms.map(pending => pending.done));
    hold = null;
  }

  const addDirect = f.db.prepare('INSERT INTO latex_mcp_oauth_grants ' +
    '(approval_id, grant_id, approval_digest, client_id, resource, project_id, grantor_id, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const oldDirect = 'ffffffff-0000-0000-0000-000000000001';
  addDirect.run('alpha-direct', oldDirect, 'synthetic', clientId, resource, projectId, f.owner.accountId, initialTime + day);
  let sparseAfter;
  for (let index = 1; index <= 20; index++) {
    sparseAfter = '00000000-0000-0000-0000-' + String(index).padStart(12, '0');
    addDirect.run('beta-direct-' + index, sparseAfter, 'synthetic', clientId, resource, 'beta', f.owner.accountId, initialTime + day);
  }
  const sparse = await request(route + '?project_id=alpha&locale=en').done;
  assert.doesNotMatch(sparse.body, /class="connection-approvals"/u);
  assert.ok(sparse.body.includes('name="grant_id" value="' + oldDirect + '"'));
  assert.ok(sparse.body.includes('saved_changes=' + grantId));
  assert.ok(sparse.body.includes('name="grant_id" value="' + all.grantId + '"'));
  assert.ok(!sparse.body.includes('after='));
  const accountPage = await request(route).done;
  assert.match(accountPage.body, /class="connection-approvals".*Approvals on this page \(<bdi>20<\/bdi>\)/u);
  assert.match(accountPage.body, /name="action" value="revoke-connection"/u);
  assert.ok(accountPage.body.includes('after=' + sparseAfter));
  const moreConnections = await request(route + '?locale=en&after=' + sparseAfter).done;
  assert.doesNotMatch(moreConnections.body, /class="connection-approvals"/u);
  assert.ok(moreConnections.body.includes('name="grant_id" value="' + oldDirect + '"'));
  const nextPage = await request(route + '?project_id=alpha&locale=en&after=' + sparseAfter).done;
  assert.ok(nextPage.body.includes('saved_changes=' + grantId + '&amp;after=' + sparseAfter));
  assert.ok(nextPage.body.includes('name="grant_id" value="' + oldDirect + '"'));
  assert.ok(!nextPage.body.includes('saved_changes=' + oldDirect));
  const revoke = await request(route, { action: 'revoke-connection', confirmation: f.owner.checkpoint, grant_id: oldDirect, project_id: projectId }).done;
  assert.equal(revoke.status, 303);
  assert.equal(f.db.prepare('SELECT revoked FROM latex_mcp_oauth_grants WHERE grant_id = ?').get(oldDirect).revoked, 1);

  holdOptions = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
  const losingOwnership = request(opened + '&after=' + sparseAfter);
  await holdOptions.started.promise;
  f.move(projectId, f.other);
  holdOptions.finish.resolve();
  const deniedPage = await losingOwnership.done;
  assert.equal(deniedPage.status, 403);
  assert.ok(!deniedPage.body.includes(escapedPath));
});
