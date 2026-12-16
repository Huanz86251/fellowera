import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { createLatexMcpOAuth } from '../../scripts/latex-account-mcp-oauth.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const api = 'https://api.mcp-roles.test';
const resource = api + '/mcp';
const clientId = 'mcp-role-fixture';
const redirectUri = 'https://client.mcp-roles.test/callback';
const verifier = 'mcp-role-fixture-verifier'.padEnd(43, 'x');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const now = () => 1_800_000_000_000;
const comments = 'review:read-comments';
const denied = { code: 'access-denied' };
const paperA = 'mcp-paper-a';
const paperB = 'mcp-paper-b';
const pendingPaper = 'mcp-paper-private';
const mainPath = 'main.tex';
const sourceFor = id => 'Saved text for ' + id + '.';
const discussionFor = id => 'Review comment for ' + id + '.';
const patRequest = { name: 'Fixture token', permissions: ['source', 'review', comments, 'propose'], days: 7 };

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-mcp-roles-'));
  const path = join(directory, 'account.sqlite');
  const options = { now, mcpPersonalResource: resource, mcpOAuthGrants: {
    resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }],
  } };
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
    const token = sessions.completeLogin(flow.token, { issuer: 'https://id.mcp-roles.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    const checkpointOwner = accountCheckpointOwner(token, principal);
    return { token, principal, checkpointOwner, verify: () => ({ ...sessions.principal(token), checkpointOwner }) };
  }

  const owner = login('fixture-owner');
  const member = login('fixture-member');
  const future = login('fixture-future');
  const insertProject = db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  const insertMember = db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)');
  const updateRole = db.prepare('UPDATE latex_project_members SET role = ? WHERE project_id = ? AND account_id = ?');
  const originalHeads = new Map();

  for (const projectId of [paperA, paperB, pendingPaper]) {
    insertProject.run(projectId, owner.principal.accountId);
    const doc = new Y.Doc();
    try {
      const quote = sourceFor(projectId);
      putProject(doc, { title: 'Title for ' + projectId, main: mainPath, files: { [mainPath]: quote } });
      const payload = Y.encodeStateAsUpdate(doc);
      originalHeads.set(projectId, payload);
      store.commitSnapshot(owner.principal, { projectId, operationId: 'initial-save', expectedRevision: 0,
        payload, format: 'yjs-v1', requireHeadCoverage: true });
      const { event } = store.commitReviewAction(owner.principal, projectId, 'initial-comment', {
        type: 'thread', aiAccess: projectId === paperA || projectId === paperB, revision: 1,
        anchor: { path: mainPath, from: 0, to: quote.length, quote }, body: discussionFor(projectId),
      }, 'Synthetic owner');
      assert.equal(event.id, 1);
    } finally { doc.destroy(); }
  }
  const addMember = (projectId, role, account = member) => insertMember.run(projectId, account.principal.accountId, role);
  addMember(paperA, 'editor');
  addMember(paperB, 'viewer');

  const grants = () => store.mcpOAuthGrants;
  const oauth = () => grants().authorization;
  const start = () => oauth().start({ clientId, redirectUri, resource, scope: 'review:read offline_access',
    responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256' });
  function approve(account, projectIds, { allProjects = false, granular = false } = {}) {
    const { requestId } = start();
    const form = oauth().open(requestId, account.token, granular ? { projectId: projectIds[0], taskIds: [] } :
      { projectIds, allowAllProjects: true, allowComments: true, allowProposals: true });
    const { code } = oauth().decide(requestId, account.token, { confirmation: form.confirmation, decision: 'approve',
      ...(granular ? { taskIds: [], sourceFileIndexes: [0] } : { projectIds, allProjects, allowComments: true, allowProposals: true }) });
    return oauth().exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
  }
  const oauthAccess = (token, read) => oauth().authenticate(token.access_token, resource, read);
  const personal = () => store.mcpPersonalTokens;
  const personalAccess = (token, read) => personal().authenticate(token.token, read);
  const createPat = (account, fields) => personal().create(account.principal, { ...patRequest, ...fields });
  const refresh = token => oauth().refresh({ clientId, resource, refreshToken: token.refresh_token, scope: null });
  function restart() {
    store.close();
    store = openLatexCloudStore(path, options);
  }
  function migrate() {
    assert.equal(migrateLatexCommenterRoleSchema(path), 'migrated');
    restart();
  }

  function readSource(scope, projectId) {
    const context = store.mcpProjectContext(scope, projectId, 'source');
    return store.readMcpManuscriptFile(context, { path: mainPath, expectedRevision: 1 }).text;
  }
  function readComment(scope, projectId) {
    const context = store.mcpProjectContext(scope, projectId, comments);
    return store.readMcpProjectComment(context, { id: 1, expectedRevision: 1 });
  }
  function list(scope, selection) {
    return store.listMcpProjects(scope, selection);
  }
  const selectionIds = (table, parent, id) => db.prepare(
    'SELECT project_id FROM ' + table + ' WHERE ' + parent + ' = ? ORDER BY project_id',
  ).all(id).map(({ project_id }) => project_id);

  async function page(account, target, fields) {
    const service = createLatexMcpOAuth({
      api, site: 'https://mcp-roles.test', workbenchPath: '/latex/', clients: new Map([[clientId, { name: 'Fixture host' }]]),
      snapshots: store, sessions, send: (response, status, body, headers = {}) => Object.assign(response, {
        status, body: Buffer.isBuffer(body) ? body.toString('utf8') : body, headers,
      }), readBody: async request => request.body,
    });
    const response = {};
    const headers = fields ? { origin: api, 'content-type': 'application/x-www-form-urlencoded' } : {};
    const body = fields && Buffer.from(new URLSearchParams(fields).toString());
    await service.serve({ method: fields ? 'POST' : 'GET', headers, body }, response, new URL(target, api), account.token);
    return response;
  }

  return { owner, member, future, db, originalHeads, grants, oauth, start, approve, oauthAccess, personalAccess, createPat, personal,
    refresh, migrate, restart, readSource, readComment, list, page, addMember,
    setRole: (role, projectId = paperA) => assert.equal(updateRole.run(role, projectId, member.principal.accountId).changes, 1),
    addProject: id => insertProject.run(id, owner.principal.accountId),
    oauthRows: id => selectionIds('latex_mcp_oauth_granted_projects', 'grant_id', id),
    patRows: id => selectionIds('latex_mcp_personal_token_projects', 'token_id', id),
    get store() { return store; },
  };
}

const ids = result => result.projects.map(({ id }) => id);
const field = (body, name) => body.match(new RegExp('name="' + name + '" value="([^"]+)"', 'u'))?.[1];
const choice = id => new RegExp('name="project_id" value="' + id + '"', 'u');
const consentPath = requestId => '/oauth/authorize?' + new URLSearchParams({ request_id: requestId });
const settingsPath = '/oauth/connections';

test('filters consent and settings before the limit and keeps the signed saved review accessible', async t => {
  const f = await fixture(t);
  f.migrate();
  f.setRole('commenter');
  const { member, owner } = f;
  const ownerConsent = await f.page(owner, consentPath(f.start().requestId) + '&scope_mode=selected&project_id=' + paperA);
  assert.equal(ownerConsent.status, 200);
  assert.match(ownerConsent.body, /<option value="mcp-paper-a" selected>Title for mcp-paper-a</u);
  for (let index = 0; index < 102; index++) {
    const id = 'a-commenter-' + String(index).padStart(3, '0');
    f.addProject(id);
    f.addMember(id, 'commenter');
  }
  assert.ok(ids(f.store.listProjects(member.principal)).every(id => id.startsWith('a-commenter-')));
  assert.equal(f.store.projectInfo(member.principal, paperA).role, 'commenter');
  assert.deepEqual(f.store.readHead(member.principal, { projectId: paperA }).snapshot.payload, f.originalHeads.get(paperA));
  assert.equal(f.store.readReviewEvents(member.principal, paperA, 0).events[0].body, discussionFor(paperA));

  const consent = await f.page(member, consentPath(f.start().requestId));
  assert.equal(consent.status, 200);
  assert.ok(choice(paperB).test(consent.body), 'The eligible Viewer choice survives the catalog limit.');
  assert.ok(/Title for mcp-paper-b/u.test(consent.body), 'Consent shows the saved project title.');
  const otherProjects = /mcp-paper-a|a-commenter-|mcp-paper-private/u;
  assert.equal(otherProjects.test(consent.body), false);
  const connection = f.approve(member, [paperB]);
  const settings = await f.page(member, settingsPath);
  const patSettings = await f.page(member, settingsPath + '?view=tokens');
  for (const page of [settings, patSettings]) {
    assert.equal(page.status, 200);
    assert.ok(choice(paperB).test(page.body), 'Settings shows the eligible Viewer choice.');
    assert.equal(otherProjects.test(page.body), false);
  }
  assert.equal((await f.page(member, settingsPath + '?project_id=' + paperA)).status, 403);
  const refusedPat = await f.page(member, settingsPath, {
    action: 'create-token', confirmation: field(patSettings.body, 'confirmation'), name: 'Synthetic refused PAT',
    operation_id: field(patSettings.body, 'operation_id'), days: '7', project_scope: 'selected', project_id: paperA, permission: 'source',
  });
  assert.equal(refusedPat.status, 403);
  assert.deepEqual(f.oauthAccess(connection, scope => ids(f.list(scope))), [paperB]);

  const all = f.approve(member, [], { allProjects: true });
  assert.equal(f.oauthAccess(all, scope => f.readSource(scope)), '1 ' + sourceFor(paperB));
  assert.throws(() => f.oauthAccess(all, scope => f.readSource(scope, paperA)), denied);
  const link = f.store.createProjectShare(owner.principal, pendingPaper, 'independent-guest', { role: 'editor', duration: '1h', password: '' });
  const guest = f.store.redeemProjectShare(undefined, { token: link.token, password: '' });
  assert.equal(f.store.projectInfo(guest, pendingPaper).role, 'editor');
  assert.deepEqual(f.store.listMcpProjectChoices(guest), []);
  assert.throws(() => f.oauthAccess(all, scope => f.readSource(scope, pendingPaper)), denied);

  for (let index = 0; index < 101; index++) {
    const id = 'z-viewer-' + String(index).padStart(3, '0');
    f.addProject(id);
    f.addMember(id, 'viewer');
  }
  const first = f.oauthAccess(all, f.list);
  assert.equal(first.projects.length, 100);
  assert.equal(first.projects[0].id, paperB);
  assert.equal(first.nextAfter, 'z-viewer-098');
  const next = f.oauthAccess(all, scope => f.list(scope, { after: first.nextAfter }));
  assert.deepEqual(ids(next), ['z-viewer-099', 'z-viewer-100']);
  assert.equal(next.nextAfter, undefined);
});

test('retires only the Commenter project from earlier selected OAuth access and refresh', async t => {
  const f = await fixture(t);
  const { member, owner, future } = f;
  const mixed = f.approve(member, [paperA, paperB]);
  const onlyA = f.approve(member, [paperA]);
  const ownerA = f.approve(owner, [paperA], { granular: true });
  const all = f.approve(member, [], { allProjects: true });
  const initiallyEmpty = f.approve(future, [], { allProjects: true });
  assert.deepEqual(f.oauthAccess(initiallyEmpty, scope => ids(f.list(scope))), []);
  assert.equal(f.oauthAccess(mixed, scope => f.readSource(scope, paperA)), '1 ' + sourceFor(paperA));
  assert.equal(f.oauthAccess(mixed, scope => f.store.mcpProjectContext(scope, paperA, 'propose')).role, 'editor');
  f.migrate();
  const mixedId = f.oauthAccess(mixed).grantId;
  const onlyId = f.oauthAccess(onlyA).grantId;
  const allId = f.oauthAccess(all).grantId;
  const { requestId } = f.start();
  const stale = f.oauth().open(requestId, member.token, { projectIds: [paperA, paperB] });

  f.setRole('viewer');
  assert.equal(f.oauthAccess(mixed, scope => f.store.mcpProjectContext(scope, paperA, 'source')).role, 'viewer');
  assert.throws(() => f.oauthAccess(mixed, scope => f.store.mcpProjectContext(scope, paperA, 'propose')), denied);
  f.setRole('commenter');
  assert.deepEqual(f.oauthAccess(mixed).projectIds, [paperB]);
  assert.deepEqual(f.oauthRows(mixedId), [paperB]);
  assert.deepEqual(f.oauthRows(onlyId), []);
  assert.deepEqual(f.oauthRows(allId), []);
  assert.equal(f.oauthAccess(onlyA), null);
  assert.equal(f.db.prepare('SELECT revoked FROM latex_mcp_oauth_project_grants WHERE grant_id = ?').get(onlyId).revoked, 1);
  assert.throws(() => f.refresh(onlyA), { code: 'mcp-invalid-grant' });
  assert.throws(() => f.oauth().decide(requestId, member.token, {
    confirmation: stale.confirmation, decision: 'approve', projectIds: [paperA],
  }), denied);
  assert.throws(() => f.oauth().open(f.start().requestId, member.token, { projectIds: [paperA] }), denied);
  assert.throws(() => f.grants().updateProjects(mixedId, [paperA, paperB], member.checkpointOwner, member.verify), denied);
  assert.throws(() => f.oauthAccess(all, scope => f.readSource(scope, paperA)), denied);
  assert.throws(() => f.oauthAccess(mixed, scope => f.readComment(scope, paperA)), denied);
  assert.equal(f.oauthAccess(mixed, scope => f.readSource(scope)), '1 ' + sourceFor(paperB));
  const discussion = f.oauthAccess(mixed, scope => f.readComment(scope, paperB));
  assert.equal(discussion.comment.anchor.quote, sourceFor(paperB));
  assert.equal(discussion.discussion[0].body, discussionFor(paperB));
  const refreshed = f.refresh(mixed);
  assert.equal(f.oauthAccess(refreshed).allowComments, true);
  assert.deepEqual(f.oauthAccess(refreshed).projectIds, [paperB]);
  f.restart();
  assert.equal(f.oauthAccess(ownerA, scope => f.store.readMcpManuscriptFile(scope, { path: mainPath }).text), '1 ' + sourceFor(paperA));
  assert.equal(f.oauthAccess(refreshed, scope => f.readSource(scope)), '1 ' + sourceFor(paperB));

  f.addMember(paperA, 'commenter', future);
  assert.deepEqual(f.oauthAccess(initiallyEmpty, scope => ids(f.list(scope))), []);
  f.db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?")
    .run(paperA, future.principal.accountId);
  assert.equal(f.oauthAccess(initiallyEmpty, scope => f.readSource(scope)), '1 ' + sourceFor(paperA));
  f.setRole('viewer');
  assert.deepEqual(f.oauthAccess(all, scope => ids(f.list(scope))), [paperA, paperB]);
  assert.deepEqual(f.oauthAccess(f.refresh(refreshed)).projectIds, [paperB]);
  assert.equal(f.oauthAccess(onlyA), null);
  const approvedAgain = f.approve(member, [paperA]);
  assert.equal(f.oauthAccess(approvedAgain, scope => f.readSource(scope)), '1 ' + sourceFor(paperA));
});

test('retires only the Commenter project from earlier selected PATs in the role transaction', async t => {
  const f = await fixture(t);
  const { member, owner } = f;
  const mixed = f.createPat(member, { projectIds: [paperA, paperB] });
  const onlyA = f.createPat(member, { projectIds: [paperA] });
  const onlyB = f.createPat(member, { projectIds: [paperB] });
  const ownerA = f.createPat(owner, { projectIds: [paperA] });
  const all = f.createPat(member, { allProjects: true });
  f.migrate();
  assert.equal(f.personalAccess(onlyA, scope => f.readSource(scope)), '1 ' + sourceFor(paperA));

  f.db.exec('BEGIN IMMEDIATE');
  try {
    f.setRole('commenter');
    assert.deepEqual(f.patRows(mixed.id), [paperB]);
    assert.deepEqual(f.patRows(onlyA.id), []);
  } finally { f.db.exec('ROLLBACK'); }
  assert.deepEqual(f.personalAccess(mixed).projectIds, [paperA, paperB]);
  assert.equal(f.personalAccess(onlyA, scope => f.readSource(scope)), '1 ' + sourceFor(paperA));

  f.setRole('commenter');
  const surviving = f.personalAccess(mixed);
  assert.deepEqual(surviving?.projectIds, [paperB]);
  assert.deepEqual(surviving.permissions, ['source', 'review', 'propose', comments]);
  assert.deepEqual(f.patRows(mixed.id), [paperB]);
  assert.deepEqual(f.patRows(onlyA.id), []);
  assert.deepEqual(f.patRows(all.id), []);
  assert.equal(f.db.prepare('SELECT 1 FROM latex_mcp_personal_tokens WHERE id = ?').get(onlyA.id), undefined);
  assert.equal(f.personalAccess(onlyA), null);
  assert.throws(() => f.createPat(member, { projectIds: [paperA, paperB] }), denied);
  assert.deepEqual(f.personal().list(member.principal).find(({ id }) => id === mixed.id).projectIds, [paperB]);
  for (const permission of ['source', 'review', comments, 'propose']) {
    assert.throws(() => f.personalAccess(all, scope => f.store.mcpProjectContext(scope, paperA, permission)), denied);
  }
  assert.deepEqual(f.personalAccess(all, scope => ids(f.list(scope))), [paperB]);
  assert.equal(f.personalAccess(mixed, scope => f.readSource(scope)), '1 ' + sourceFor(paperB));
  assert.equal(f.personalAccess(mixed, scope => f.readComment(scope, paperB)).discussion[0].body, discussionFor(paperB));
  f.restart();
  assert.equal(f.personalAccess(ownerA, scope => f.readSource(scope)), '1 ' + sourceFor(paperA));
  assert.equal(f.personalAccess(onlyB, scope => f.readSource(scope)), '1 ' + sourceFor(paperB));
  f.setRole('editor');
  assert.deepEqual(f.personalAccess(all, scope => ids(f.list(scope))), [paperA, paperB]);
  assert.deepEqual(f.personalAccess(mixed).projectIds, [paperB]);
  assert.equal(f.personalAccess(onlyA), null);
  assert.equal(f.personalAccess(f.createPat(member, { projectIds: [paperA] }), scope => f.readSource(scope)), '1 ' + sourceFor(paperA));
});
