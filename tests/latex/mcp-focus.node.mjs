import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject, textReviewSourceId } from '../../src/latex/project.js';

const siteOrigin = 'https://workbench.example.test';
const apiOrigin = 'https://accounts.example.test';
const resource = apiOrigin + '/mcp';
const clientId = 'focus-fixture-client';
const redirectUri = 'https://assistant.example.test/callback';
const initialTime = Date.parse('2026-12-04T18:30:00.000Z');
const projectId = 'wetland-inventory';
const otherProjectId = 'private-floodplain';
const path = 'chapters/observations.tex';
const title = 'Estuary sampling';
const editorQuote = '潮汐 🌊 observations\r\nTen samples.';
const ownerQuote = 'Owner-only interpretation.';
const privateQuote = 'An unrelated paragraph.';
const otherQuote = 'Review fixture author.';
const source = ['\\begin{document}', editorQuote, privateQuote, ownerQuote, '\\end{document}', ''].join('\r\n');

async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), 'strata-mcp-focus-'));
  const databasePath = join(directory, 'account.sqlite');
  let time = initialTime;
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  const cloud = openLatexCloudStore(databasePath, { now, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } });
  const unexpectedSignIn = () => assert.fail('The test supplies only its own authenticated sessions');
  const server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath, now, enableMcp: true,
    identity: { authorizationUrl: unexpectedSignIn, exchangeCode: unexpectedSignIn },
    mcpOAuthClients: [{ clientId, name: 'Focus fixture client', redirectUris: [redirectUri] }] });
  const clientConnections = [];
  const doc = new Y.Doc();
  const extra = new Y.Doc();
  t.after(async () => {
    await Promise.all(clientConnections.map(client => client.close()));
    server.closeRooms();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    doc.destroy();
    extra.destroy();
    cloud.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  function account(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.example.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    return { principal, token, headers: { Cookie: '__Host-strata-latex-session=' + token,
      'X-Strata-Checkpoint-Owner': accountCheckpointOwner(token, principal) } };
  }
  const owner = account('author');
  const editor = account('editor');
  const viewer = account('viewer');
  const members = [{ accountId: editor.principal.accountId, role: 'editor' }, { accountId: viewer.principal.accountId, role: 'viewer' }];
  putProject(doc, { title, main: path, files: { [path]: source, 'refs.bib': '@book{f, title={' + otherQuote + '}}\r\n',
    'figure.png': new Uint8Array([137, 80, 78, 71]) } });
  putProject(extra, { title: 'Separate survey', main: path, files: { [path]: 'Different source.' } });
  const payload = Y.encodeStateAsUpdate(doc);
  const head = cloud.provisionProject({ projectId, ownerId: owner.principal.accountId, title, members, payload }).receipt;
  assert.equal(head.digest, createHash('sha256').update(payload).digest('hex'));
  cloud.provisionProject({ projectId: otherProjectId, ownerId: owner.principal.accountId, title: 'Separate survey', members,
    payload: Y.encodeStateAsUpdate(extra) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const endpoint = '/api/latex/projects/' + projectId + '/focus';

  return {
    owner, editor, viewer, head, cloud, doc, databasePath,
    advance: duration => { time += duration; },
    read(actor, id = projectId) { return fetch(origin + '/api/latex/projects/' + id + '/focus', { headers: actor?.headers }); },
    post(actor, operationId, action, headers = {}) {
      return fetch(origin + endpoint, { method: 'POST', headers: { Origin: siteOrigin, ...actor.headers, ...headers,
        'Content-Type': 'application/json', 'Idempotency-Key': operationId }, body: JSON.stringify(action) });
    },
    pat(actor, permissions = ['review'], options = { projectIds: [projectId] }) {
      return cloud.mcpPersonalTokens.create(actor.principal, { name: 'Focus proof', ...options, permissions, days: 7 });
    },
    oauth(actor) {
      const authorization = cloud.mcpOAuthGrants.authorization;
      const codeVerifier = 'v'.repeat(48);
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      const { requestId } = authorization.start({ clientId, redirectUri, resource, scope: 'review:read', responseType: 'code',
        codeChallenge, codeChallengeMethod: 'S256' });
      const selection = { projectIds: [projectId] };
      const { confirmation } = authorization.open(requestId, actor.token, selection);
      const { code } = authorization.decide(requestId, actor.token, { confirmation, decision: 'approve', ...selection });
      return authorization.exchange({ clientId, redirectUri, resource, code, codeVerifier }).access_token;
    },
    async client(credential) {
      const client = new Client({ name: 'Focus SDK fixture', version: '1.0.0' });
      clientConnections.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + credential } },
      }));
      return client;
    },
  };
}

function mark(doc, quote, location = path) {
  const text = projectMaps(doc).files.get(location);
  const from = text.toString().indexOf(quote);
  assert.ok(from >= 0);
  return { path: location, from, to: from + quote.length, quote, sourceId: textReviewSourceId(text) };
}

function share(head, marks, extras = {}) {
  return { type: 'share', expectedGeneration: 0, revision: head.headRevision, savedDigest: head.digest, marks, ...extras };
}

async function post(space, actor, operation, action, status = 200, headers) {
  const response = await space.post(actor, operation, action, headers);
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

const tool = (client, arguments_ = { projectId }) => client.callTool({ name: 'get_focus', arguments: arguments_ });
const advertised = async client => (await client.listTools()).tools.some(entry => entry.name === 'get_focus');

test('an explicit browser share reaches only the same account’s current project-review MCP connections', { timeout: 12_000 }, async t => {
  const space = await workspace(t);
  const { owner, editor, viewer, cloud, doc, head } = space;
  const reviewCredential = space.pat(editor);
  const editorClient = await space.client(reviewCredential.token);
  const oauthClient = await space.client(space.oauth(editor));
  const ownerClient = await space.client(space.pat(owner).token);
  const viewerClient = await space.client(space.pat(viewer).token);
  const sourceClient = await space.client(space.pat(editor, ['source']).token);
  const allProjectsClient = await space.client(space.pat(editor, ['review'], { allProjects: true }).token);

  assert.equal((await space.read()).status, 401);
  assert.equal((await space.read(viewer)).status, 404);
  const editorMark = mark(doc, editorQuote);
  const bibliographyMark = mark(doc, otherQuote, 'refs.bib');
  const action = share(head, [editorMark, bibliographyMark], { note: 'Check the count against the cited notes.' });
  assert.equal((await post(space, editor, 'foreign', action, 403, { Origin: 'https://foreign.example.test' })).error, 'request-origin');
  assert.equal((await post(space, editor, 'wrong-session', action, 409,
    { 'X-Strata-Checkpoint-Owner': owner.headers['X-Strata-Checkpoint-Owner'] })).error, 'review-session-changed');
  assert.equal((await post(space, viewer, 'viewer-share', action, 403)).error, 'edit-access-required');
  assert.equal(await advertised(editorClient), true);
  assert.equal(await advertised(oauthClient), true);
  assert.equal(await advertised(viewerClient), false);
  assert.equal(await advertised(sourceClient), false);
  assert.equal(await advertised(allProjectsClient), true);
  assert.equal((await tool(editorClient)).structuredContent.state, 'not-shared');

  const result = await post(space, editor, 'share-first-marks', action);
  assert.deepEqual(result.receipt, { operationId: 'share-first-marks', generation: 1 });
  assert.equal(result.replayed, false);
  assert.equal(result.focus.state, 'shared');
  assert.equal(result.focus.revision, 1);
  assert.equal(result.focus.savedDigest, head.digest);
  assert.equal(result.focus.expiresAt, new Date(initialTime + 15 * 60_000).toISOString());
  assert.deepEqual(result.focus.marks, [
    { path, from: editorMark.from, to: editorMark.to, quote: editorQuote, fromLine: 2, toLine: 3 },
    { path: 'refs.bib', from: bibliographyMark.from, to: bibliographyMark.to, quote: otherQuote, fromLine: 1, toLine: 1 },
  ]);
  assert.equal(result.focus.note, action.note);
  assert.doesNotMatch(JSON.stringify(result), /An unrelated paragraph|Owner-only interpretation/u);
  for (const client of [editorClient, oauthClient, allProjectsClient]) {
    assert.deepEqual((await tool(client, { projectId, expectedRevision: 1 })).structuredContent, result.focus);
  }
  assert.equal((await tool(editorClient, { projectId: otherProjectId })).isError, true);
  assert.equal((await tool(editorClient, { projectId, accountId: owner.principal.accountId })).isError, true);
  assert.equal((await tool(editorClient, { projectId, expectedRevision: 2 })).structuredContent.currentRevision, 1);
  assert.equal((await tool(ownerClient)).structuredContent.state, 'not-shared');
  const owned = await post(space, owner, 'owner-share', share(head, [mark(doc, ownerQuote)]));
  assert.deepEqual((await tool(ownerClient)).structuredContent, owned.focus);
  assert.deepEqual((await tool(editorClient)).structuredContent, result.focus);
  assert.deepEqual((await (await space.read(editor)).json()).focus, result.focus);

  cloud.mcpPersonalTokens.revoke(editor.principal, reviewCredential.id);
  await assert.rejects(tool(editorClient), { code: 401, message: /authorization-required/u });
  assert.deepEqual((await tool(oauthClient)).structuredContent, result.focus);
});

test('focus cannot expose a working draft, outlive expiry or revive through an old share after clearing or saving', { timeout: 12_000 }, async t => {
  const space = await workspace(t);
  const { editor, doc, head, owner, cloud, databasePath } = space;
  const client = await space.client(space.pat(editor).token);
  const payload = Y.encodeStateAsUpdate(doc);
  const working = new Y.Doc();
  t.after(() => working.destroy());
  Y.applyUpdate(working, payload);
  const unsaved = 'New working-draft text.';
  projectMaps(working).files.get(path).insert(0, unsaved + '\r\n');
  const draftDigest = cloud.saveWorkingDraft(editor.principal, projectId, { headRevision: 1, snapshotId: head.snapshotId }, undefined,
    () => Y.encodeStateAsUpdate(working));
  assert.notEqual(draftDigest, head.digest);
  const workingMark = mark(working, unsaved);
  const claimedDraft = await post(space, editor, 'claim-unsaved', share(head, [workingMark], { savedDigest: draftDigest }), 409);
  assert.equal(claimedDraft.error, 'focus-saved-version');
  assert.equal((await post(space, editor, 'claim-unsaved-quote', share(head, [workingMark]), 422)).error, 'review-anchor-mismatch');
  const savedMark = mark(doc, editorQuote);
  assert.equal((await post(space, editor, 'other-source-id', share(head, [{ ...savedMark, sourceId: '9:9' }]), 422)).error, 'review-anchor-mismatch');

  const action = share(head, [savedMark]);
  const first = await post(space, editor, 'first-share', action);
  space.advance(123);
  const replay = await post(space, editor, 'first-share', action);
  assert.deepEqual(replay, { ...first, replayed: true });
  assert.equal((await post(space, editor, 'first-share', { ...action, note: 'Altered' }, 409)).error, 'operation-conflict');
  space.advance(15 * 60_000 - 123);
  assert.equal((await tool(client)).structuredContent.state, 'not-shared');
  const expired = await post(space, editor, 'first-share', action);
  assert.deepEqual(expired.receipt, first.receipt);
  assert.equal(expired.replayed, true);
  assert.equal(expired.focus.state, 'not-shared');

  const secondAction = share(head, [savedMark], { expectedGeneration: 1 });
  const next = await post(space, editor, 'second-share', secondAction);
  assert.equal(next.focus.generation, 2);
  const clear = { type: 'clear', expectedGeneration: 2 };
  const cleared = await post(space, editor, 'clear-marks', clear);
  assert.equal(cleared.focus.state, 'not-shared');
  assert.equal(cleared.focus.generation, 3);
  assert.deepEqual(await post(space, editor, 'clear-marks', clear), { ...cleared, replayed: true });
  assert.equal((await post(space, editor, 'second-share', secondAction, 409)).error, 'focus-version-conflict');
  assert.equal((await tool(client)).structuredContent.state, 'not-shared');

  const db = new DatabaseSync(databasePath);
  try {
    const query = db.prepare('SELECT selection FROM latex_mcp_focus WHERE project_id = ? AND account_id = ?');
    const accountId = editor.principal.accountId;
    assert.equal(query.get(projectId, accountId).selection, null);
    const third = share(head, [savedMark], { expectedGeneration: 3 });
    await post(space, editor, 'third-share', third);
    const role = db.prepare('UPDATE latex_project_members SET role = ? WHERE project_id = ? AND account_id = ?');
    role.run('viewer', projectId, accountId);
    assert.equal(await advertised(client), false);
    assert.equal(query.get(projectId, accountId).selection, null);
    role.run('editor', projectId, accountId);
    assert.equal(await advertised(client), true);
    assert.equal((await tool(client)).structuredContent.state, 'not-shared');
    assert.equal((await post(space, editor, 'third-share', third)).focus.state, 'not-shared');

    const fourth = share(head, [savedMark], { expectedGeneration: 4 });
    assert.equal((await post(space, editor, 'fourth-share', fourth)).focus.state, 'shared');
    cloud.commitSnapshot(owner.principal, { operationId: 'publish-working-version', projectId, expectedRevision: 1,
      payload: Y.encodeStateAsUpdate(working), format: roomSnapshotFormat, requireHeadCoverage: true });
    const afterSave = (await tool(client)).structuredContent;
    assert.deepEqual(afterSave, { projectId, revision: 2, generation: 5, state: 'not-shared' });
    assert.equal(query.get(projectId, accountId).selection, null);
    assert.equal((await post(space, editor, 'fourth-share', fourth)).focus.state, 'not-shared');
    assert.equal((await post(space, editor, 'stale-share', { ...fourth, expectedGeneration: 5 }, 409)).error, 'revision-conflict');
  } finally { db.close(); }
});
