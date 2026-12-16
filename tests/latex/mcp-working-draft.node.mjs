import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { mcpWorkingDraftGranted } from '../../scripts/latex-account-mcp-working-draft.mjs';
import { attachLatexAccountRooms } from '../../scripts/latex-account-rooms.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const projectId = 'durable-manuscript';
const path = 'article.tex';
const title = 'Durable manuscript';
const savedText = '\\begin{document}\r\nSaved line.\r\n\\end{document}\r\n';
const siteOrigin = 'https://workbench.example.test';
const resource = 'https://api.example.test/mcp';

async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), 'strata-mcp-working-draft-'));
  const database = join(directory, 'account.sqlite');
  const sessions = openLatexAccountSessions(database);
  let store = openLatexCloudStore(database, { mcpPersonalResource: resource });
  const server = createServer();
  let roomLoads = 0;

  function signIn(subject) {
    const login = sessions.createLogin();
    assert.ok(sessions.claimLogin(login.token, login.state));
    const cookie = sessions.completeLogin(login.token, { issuer: 'https://identity.example.test', subject, displayName: subject });
    return { cookie, principal: sessions.principal(cookie) };
  }

  const owner = signIn('owner');
  const editor = signIn('editor');
  const viewer = signIn('viewer');
  const saved = new Y.Doc();
  putProject(saved, { title, main: path,
    files: { [path]: savedText, 'figure.png': new Uint8Array([137, 80, 78, 71]) } });
  const initial = store.provisionProject({ projectId, title, ownerId: owner.principal.accountId,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }, { accountId: viewer.principal.accountId, role: 'viewer' }],
    payload: Y.encodeStateAsUpdate(saved) }).receipt;

  const roomPrincipal = request => sessions.principal(request.headers['x-fixture-editor']);
  const roomBroker = attachLatexAccountRooms(server, {
    siteOrigin, workingDraftMs: 60_000,
    authorize(request, id) { return ['owner', 'editor'].includes(store.projectRole(roomPrincipal(request), id)); },
    loadRoom(id) {
      roomLoads++;
      return store.loadRoomState(id, { includeHead: true, includeWorkingDraft: true });
    },
    historyIsCurrent: (...args) => store.roomHistoryIsCurrent(...args),
    workingDraft(request, id, base, digest, capture) { return store.saveWorkingDraft(roomPrincipal(request), id, base, digest, capture); },
    checkpoint: {
      describe(request, id, head) { return store.describeRoomCheckpoint(roomPrincipal(request), id, head); },
      save() { assert.fail('This room must keep its original confirmed version'); },
    },
  });
  t.after(async () => {
    roomBroker.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    saved.destroy();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  return {
    initial, database, saved, owner, editor, viewer, roomBroker,
    get store() { return store; },
    roomLoads: () => roomLoads,
    restart() {
      store.close();
      store = openLatexCloudStore(database, { mcpPersonalResource: resource });
    },
    issue(account) {
      return store.mcpPersonalTokens.create(account.principal, { name: 'Fixture client', projectIds: [projectId], permissions: ['source'], days: 7 });
    },
    async connectRoom() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/latex/rooms/${projectId}`,
        { origin: siteOrigin, headers: { 'X-Fixture-Editor': editor.cookie } });
      await once(socket, 'open');
      const ready = roomNotice(socket, 'checkpoint-ready');
      socket.send(Buffer.from('Strata/checkpoint-v1'));
      await ready;
      const idle = roomNotice(socket, 'working-draft', 'idle');
      socket.send(Buffer.from('Strata/working-draft-v1'));
      await idle;
      return socket;
    },
  };
}

function roomNotice(socket, type, status) {
  return new Promise((resolve, reject) => {
    function onClose() {
      socket.off('message', onMessage);
      reject(new Error(`Room closed while waiting for ${type} ${status ?? ''}`.trim()));
    }
    function onMessage(bytes, binary) {
      if (binary) return;
      const notice = JSON.parse(bytes.toString());
      if (notice.type !== type || notice.status !== status) return;
      socket.off('message', onMessage);
      socket.off('close', onClose);
      resolve(notice);
    }
    socket.on('message', onMessage);
    socket.once('close', onClose);
  });
}

function sendEdits(socket, doc, edit) {
  const vector = Y.encodeStateVector(doc);
  edit();
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  sync.writeUpdate(encoder, Y.encodeStateAsUpdate(doc, vector));
  socket.send(encoding.toUint8Array(encoder));
}

// Simulate only the new consent field. Authentication, grants for selected projects, and revocation use the real store.
const workingPermission = scope => ({ ...scope, permissions: [...scope.permissions, 'working-draft'] });
function read(workspace, credential, selection = {}, approvals = workingPermission) {
  return workspace.store.mcpPersonalTokens.authenticate(credential.token, scope =>
    workspace.store.readMcpWorkingDraft(approvals(scope), { projectId, ...selection }));
}

test('reads only committed working text and keeps a continuation on its exact saved revision and draft generation', { timeout: 12_000 }, async t => {
  const space = await workspace(t);
  const credential = space.issue(space.editor);
  const empty = { projectId, revision: 1, source: 'working-draft', state: 'not-autosaved', draftGeneration: null };
  assert.deepEqual(read(space, credential), empty);
  assert.equal(space.roomLoads(), 0);

  const socket = await space.connectRoom();
  const live = new Y.Doc();
  const local = new Y.Doc();
  t.after(() => { live.destroy(); local.destroy(); });
  Y.applyUpdate(live, Y.encodeStateAsUpdate(space.saved));
  const { files } = projectMaps(live);
  const main = files.get(path);
  const firstLines = Array.from({ length: 74 }, (_, index) => `Reviewer line ${index + 1}.`).join('\r\n');
  const pending = roomNotice(socket, 'working-draft', 'pending');
  sendEdits(socket, live, () => live.transact(() => {
    main.insert(savedText.indexOf('Saved line'), `Revisión compartida 🧪\r\n${firstLines}\r\n`);
    files.set('new.bib', new Y.Text('@book{working, title={Draft only}}\n'));
  }));
  assert.equal((await pending).baseRevision, 1);
  assert.deepEqual(read(space, credential), empty);
  assert.equal(space.roomLoads(), 1);
  Y.applyUpdate(local, Y.encodeStateAsUpdate(live));
  projectMaps(local).files.get(path).insert(0, 'Private offline note. No upload.\n');

  const stored = roomNotice(socket, 'working-draft', 'stored');
  space.roomBroker.flushPendingWorkingDrafts(() => true);
  const first = read(space, credential, { expectedRevision: 1 });
  assert.equal(first.source, 'working-draft');
  assert.equal(first.state, 'available');
  assert.equal(first.unsaved_changes, true);
  assert.equal(first.path, path);
  assert.equal(first.revision, 1);
  assert.equal(first.draftGeneration, (await stored).digest);
  const database = new DatabaseSync(space.database, { readOnly: true });
  try {
    const row = database.prepare('SELECT payload, base_snapshot_id FROM latex_working_drafts WHERE project_id = ?').get(projectId);
    assert.equal(createHash('sha256').update(row.payload).digest('hex'), first.draftGeneration);
    assert.equal(row.base_snapshot_id, space.initial.snapshotId);
  } finally { database.close(); }
  assert.match(first.text, /2 Revisión compartida 🧪\r\n3 Reviewer line 1\./u);
  assert.doesNotMatch(first.text, /Private offline note/u);
  assert.ok(first.nextOffset > 0);
  assert.throws(() => read(space, credential, { offset: first.nextOffset }), { code: 'working-draft-cursor-required' });
  const second = read(space, credential,
    { offset: first.nextOffset, expectedRevision: first.revision, expectedDraftGeneration: first.draftGeneration });
  assert.equal(second.fromLine, first.toLine + 1);
  assert.match(second.text, /Reviewer line 74\.\r\n\d+ Saved line\./u);
  assert.equal(second.nextOffset, null);
  assert.match(read(space, credential, { fromLine: 3 }).text, /^3 Reviewer line 1\./u);
  assert.throws(() => read(space, credential, { fromLine: 3, offset: first.nextOffset }), { code: 'manuscript-range-unavailable' });
  assert.match(read(space, credential, { path: 'new.bib' }).text, /Draft only/u);
  assert.throws(() => read(space, credential, { path: 'figure.png' }), { code: 'working-draft-file-unavailable' });
  assert.throws(() => read(space, credential, { expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 1 });

  const saved = space.store.mcpPersonalTokens.authenticate(credential.token, scope =>
    space.store.readMcpManuscriptFile(space.store.mcpProjectContext(scope, projectId, 'source'), { path }));
  assert.match(saved.text, /2 Saved line\./u);
  assert.doesNotMatch(saved.text, /Revisión|Private offline note/u);

  const changed = roomNotice(socket, 'working-draft', 'pending');
  sendEdits(socket, live, () => main.insert(0, 'Next autosave.\r\n'));
  await changed;
  assert.deepEqual(read(space, credential, { expectedRevision: 1 }), first);
  const restorage = roomNotice(socket, 'working-draft', 'stored');
  space.roomBroker.flushPendingWorkingDrafts(() => true);
  const proof = await restorage;
  assert.throws(() => read(space, credential,
    { offset: first.nextOffset, expectedRevision: first.revision, expectedDraftGeneration: first.draftGeneration }),
    { code: 'working-draft-generation-conflict' });

  const closed = once(socket, 'close');
  socket.close();
  await closed;
  space.restart();
  const recovered = read(space, credential, { expectedRevision: 1, expectedDraftGeneration: proof.digest });
  assert.notEqual(recovered.draftGeneration, first.draftGeneration);
  assert.match(recovered.text, /^1 Next autosave\.\r\n/u);
  assert.equal(space.roomLoads(), 1);
});

test('requires explicit selected-project access and verifies the live member, saved head and credential on each read', async t => {
  const space = await workspace(t);
  const credential = space.issue(space.editor);
  const ownerCredential = space.issue(space.owner);
  const viewerCredential = space.issue(space.viewer);
  const allProjects = space.store.mcpPersonalTokens.create(space.owner.principal,
    { name: 'All projects without draft consent', allProjects: true, permissions: ['source'], days: 7 });
  const denied = { code: 'access-denied' };
  assert.throws(() => read(space, credential, {}, scope => scope), denied);
  assert.throws(() => read(space, allProjects), denied);
  assert.throws(() => read(space, credential, {}, scope => ({ ...workingPermission(scope), allProjects: true })), denied);
  assert.throws(() => read(space, credential, { projectId: 'other-project' }), denied);
  assert.throws(() => read(space, viewerCredential, { expectedRevision: 2 }), denied);
  assert.throws(() => space.store.readMcpWorkingDraft({}, { projectId }), /current MCP authorization transaction/u);
  const oauthScope = ({ accountId, projectIds }) => ({ accountId, projectIds, allowWorkingDraft: true });
  const scopedOAuth = oauthScope({ accountId: space.owner.principal.accountId, projectIds: [projectId] });
  assert.equal(mcpWorkingDraftGranted(scopedOAuth), true);
  assert.equal(mcpWorkingDraftGranted({ ...scopedOAuth, allowWorkingDraft: 'true' }), false);
  assert.equal(mcpWorkingDraftGranted({ ...scopedOAuth, projectIds: [] }), false);
  assert.equal(read(space, ownerCredential, {}, oauthScope).state, 'not-autosaved');

  const main = projectMaps(space.saved).files.get(path);
  main.insert(0, 'Confirmed alternative.\r\n');
  const saved = space.store.commitSnapshot(space.owner.principal, { projectId, operationId: 'saved-2', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(space.saved), format: roomSnapshotFormat, requireHeadCoverage: true });
  main.insert(0, 'Older durable draft.\r\n');
  const base = { headRevision: 2, snapshotId: saved.snapshotId };
  space.store.saveWorkingDraft(space.editor.principal, projectId, base, undefined, () => Y.encodeStateAsUpdate(space.saved));
  assert.match(read(space, credential).text, /Older durable draft/u);
  assert.equal(space.store.deleteSnapshot(space.owner.principal, { projectId, snapshotId: saved.snapshotId }), true);
  assert.throws(() => read(space, credential, { expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 3 });
  assert.throws(() => read(space, credential, { expectedRevision: 3 }), { code: 'working-draft-base-changed' });
  assert.equal(space.store.readHead(space.owner.principal, { projectId }).snapshot.snapshotId, space.initial.snapshotId);

  const database = new DatabaseSync(space.database);
  try {
    database.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE account_id = ? AND project_id = ?")
      .run(space.editor.principal.accountId, projectId);
  } finally { database.close(); }
  assert.throws(() => read(space, credential, { expectedRevision: 3 }), denied);
  assert.equal(space.store.mcpPersonalTokens.revoke(space.editor.principal, credential.id), true);
  assert.equal(read(space, credential, {}, () => assert.fail('Revoked credential entered the read')), null);
  assert.equal(space.roomLoads(), 0);
});

test('offers working-draft recovery that stays within a signed token’s approved tools', async t => {
  const space = await workspace(t);
  const apiOrigin = new URL(resource).origin;
  const unexpected = () => assert.fail('Use the synthetic fixture sessions.');
  const server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath: space.database, enableMcp: true,
    mcpOAuthClients: [{ clientId: 'draft-recovery', name: 'Draft recovery fixture', redirectUris: ['https://client.example.test/callback'] }],
    identity: { authorizationUrl: unexpected, exchangeCode: unexpected } });
  const clients = [];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const settings = origin + '/oauth/connections';
    const cookie = '__Host-strata-latex-session=' + space.editor.cookie;
    async function connect(permission) {
      const page = await fetch(settings + '?view=tokens&locale=en', { headers: { Cookie: cookie } });
      assert.equal(page.status, 200);
      const html = await page.text();
      const hidden = name => {
        const value = new RegExp('name="' + name + '" value="([^"]+)"', 'u').exec(html)?.[1];
        assert.ok(value, 'signed token form must supply ' + name);
        return value;
      };
      const body = new URLSearchParams({ locale: 'en', action: 'create-token', confirmation: hidden('confirmation'),
        operation_id: hidden('operation_id'), name: 'Draft with ' + permission, days: '7', project_scope: 'selected', project_id: projectId });
      body.append('permission', permission);
      body.append('permission', 'working-draft');
      const issued = await fetch(settings, { method: 'POST', headers: { Cookie: cookie, Origin: apiOrigin }, body });
      assert.equal(issued.status, 201);
      const token = /id="issued-token"[^>]+value="(fe_pat_[A-Za-z0-9_-]{43})"/u.exec(await issued.text())?.[1];
      assert.ok(token, 'signed token creation must issue its one-time credential');
      const sdk = new Client({ name: 'Signed draft recovery test', version: '1.0.0' });
      clients.push(sdk);
      await sdk.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }));
      return sdk;
    }
    const limited = await connect('review');
    const source = await connect('source');
    const draft = (sdk, expectedRevision) => sdk.callTool({ name: 'read_working_draft', arguments: { projectId, expectedRevision } });
    const sourceRead = (sdk, expectedRevision) => sdk.callTool({ name: 'read', arguments: { projectId, path, expectedRevision } });
    const limitedTools = (await limited.listTools()).tools;
    assert.ok(!limitedTools.some(({ name }) => name === 'read' || name === 'get_overview'));
    assert.ok((await sourceRead(limited, 1)).isError);
    const empty = { projectId, revision: 1, source: 'working-draft', state: 'not-autosaved', draftGeneration: null };
    assert.deepEqual((await draft(limited, 1)).structuredContent, empty);
    assert.deepEqual((await draft(source, 1)).structuredContent, empty);
    const limitedDescription = limitedTools.find(({ name }) => name === 'read_working_draft').description;
    const sourceDescription = (await source.listTools()).tools.find(({ name }) => name === 'read_working_draft').description;
    assert.doesNotMatch(limitedDescription, /Use read|has no working copy|Use get_overview/u);
    assert.match(limitedDescription, /no current working draft autosave is available\. Edits may still be pending/u);
    assert.match(sourceDescription, /Use read to inspect the separately approved saved version/u);

    const main = projectMaps(space.saved).files.get(path);
    main.insert(0, 'Second saved version.\r\n');
    const saved = space.store.commitSnapshot(space.owner.principal, { projectId, operationId: 'draft-recovery-saved-2', expectedRevision: 1,
      payload: Y.encodeStateAsUpdate(space.saved), format: roomSnapshotFormat, requireHeadCoverage: true });
    main.insert(0, 'Older draft edit.\r\n');
    space.store.saveWorkingDraft(space.editor.principal, projectId, { headRevision: 2, snapshotId: saved.snapshotId }, undefined,
      () => Y.encodeStateAsUpdate(space.saved));
    assert.match((await draft(limited, 2)).content[0].text, /Older draft edit/u);
    assert.equal(space.store.deleteSnapshot(space.owner.principal, { projectId, snapshotId: saved.snapshotId }), true);
    const catalog = await limited.callTool({ name: 'list_projects', arguments: {} });
    const { revision } = catalog.structuredContent.projects.find(({ id }) => id === projectId);
    assert.equal(revision, 3);
    for (const sdk of [limited, source]) {
      const outdated = await draft(sdk, revision);
      assert.equal(outdated.isError, true);
      assert.deepEqual(outdated.structuredContent, { error: 'working-draft-base-changed' });
      const { message } = JSON.parse(outdated.content[0].text);
      assert.match(message, /Use list_projects.*after the workbench confirms a current working draft autosave/u);
      assert.doesNotMatch(message, /get_overview|Older draft edit/u);
    }
    const confirmed = await sourceRead(source, revision);
    assert.ok(!confirmed.isError);
    assert.match(confirmed.content[0].text, /Saved line\./u);
    assert.doesNotMatch(confirmed.content[0].text, /Older draft edit|Second saved version/u);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    server.closeRooms();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
});
