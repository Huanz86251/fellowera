import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { attachLatexAccountRooms } from '../../scripts/latex-account-rooms.mjs';
import { latexMcpCompileRequestSchema, prepareLatexMcpCompileRequests } from '../../scripts/latex-account-mcp-compile-requests.mjs';
import { accountCheckpointOwner, accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const projectId = 'instrument-paper';
const otherProject = 'separate-paper';
const siteOrigin = 'https://workbench.compile-requests.test';
const resource = 'https://api.compile-requests.test/mcp';
const clientId = 'browser-compile-fixture';
const redirectUri = 'https://client.compile-requests.test/callback';
const initial = { projectId, expectedRevision: 1 };
const firstLease = 'p'.repeat(43);
const secondLease = 'q'.repeat(43);
const denied = { code: 'access-denied' };
const writer = ({ grantId }) => ({ grantId, kind: 'oauth', name: 'Registered test app' });

function requestActor(requester) {
  return { id: accountProjectMemberId(projectId, requester.accountId), kind: 'ai', role: 'owner', displayName: 'Synthetic Author',
    mcpClient: { kind: requester.grantKind, name: requester.grantId } };
}

function fixture(t, { integrated = false, trustedPdfPagesEnabled = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-compile-requests-'));
  const databasePath = join(directory, 'account.sqlite');
  let time = Date.UTC(2026, 11, 6);
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  const storeOptions = { now, trustedPdfPagesEnabled, ...(integrated && { mcpCompileRequestsEnabled: true,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } }) };
  const openStore = (overrides = {}) => openLatexCloudStore(databasePath, { ...storeOptions, ...overrides });
  const store = openStore();
  const doc = new Y.Doc();
  let db;
  let queue;
  let roomService;
  t.after(async () => {
    await roomService?.close();
    db?.close();
    store.close();
    sessions.close();
    doc.destroy();
    rmSync(directory, { recursive: true, force: true });
  });
  function login(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.compile-requests.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    return { principal, token, checkpointOwner: accountCheckpointOwner(token, principal) };
  }
  const author = login('synthetic-author');
  const collaborator = login('synthetic-editor');
  const owner = author.principal;
  const app = { accountId: owner.accountId, grantKind: 'oauth', grantId: 'methods-reviewer', grantEpoch: 'compile-approval-1' };
  const otherApp = { ...app, grantKind: 'personal', grantId: 'format-reviewer' };
  putProject(doc, { title: 'Instrument paper', main: 'main.tex', files: { 'main.tex': 'Saved instrument report.' } });
  const { receipt: saved } = store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Instrument paper',
    members: [{ accountId: collaborator.principal.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(doc) });
  if (integrated) {
    const other = new Y.Doc();
    try {
      putProject(other, { title: 'Separate paper', main: 'main.tex', files: { 'main.tex': 'Separate source.' } });
      store.provisionProject({ projectId: otherProject, ownerId: owner.accountId, title: 'Separate paper', members: [],
        payload: Y.encodeStateAsUpdate(other) });
    } finally { other.destroy(); }
  }
  function open() {
    db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
    db.exec(latexMcpCompileRequestSchema);
    db.exec('CREATE TABLE IF NOT EXISTS fixture_compile_grants (project_id TEXT, account_id TEXT, kind TEXT, grant_id TEXT, epoch TEXT)');
    db.exec('CREATE TABLE IF NOT EXISTS fixture_compile_opt_in (project_id TEXT, account_id TEXT, checkpoint_owner TEXT, room_epoch TEXT)');
    const eligible = db.prepare('SELECT 1 FROM fixture_compile_grants WHERE project_id = ? AND account_id = ? AND kind = ? AND grant_id = ? AND epoch = ?');
    const optedIn = db.prepare('SELECT 1 FROM fixture_compile_opt_in WHERE project_id = ? AND account_id = ? AND checkpoint_owner = ? AND room_epoch = ?');
    const editor = db.prepare("SELECT 1 FROM latex_project_members WHERE project_id = ? AND account_id = ? AND role = 'editor'");
    const owning = db.prepare('SELECT 1 FROM latex_projects WHERE id = ? AND owner_id = ?');
    queue = prepareLatexMcpCompileRequests(db, {
      now,
      allowsRequester(id, requester) {
        return Boolean(eligible.get(id, requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch));
      },
      readBrowserConsent(id, browser) {
        if (optedIn.get(id, browser.accountId, browser.checkpointOwner, browser.roomEpoch) &&
            (editor.get(id, browser.accountId) || owning.get(id, browser.accountId))) return browser.checkpointOwner;
      },
    });
  }
  open();
  function transact(mode, method, ...args) {
    db.exec(mode);
    try {
      const result = queue[method](...args);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function approve(requester) {
    db.prepare('INSERT INTO fixture_compile_grants VALUES (?, ?, ?, ?, ?)')
      .run(projectId, requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch);
  }
  function optIn(browser) {
    db.prepare('INSERT INTO fixture_compile_opt_in VALUES (?, ?, ?, ?)')
      .run(projectId, browser.accountId, browser.checkpointOwner, browser.roomEpoch);
  }
  const proof = ({ principal: { accountId }, checkpointOwner }) => ({ accountId, checkpointOwner, roomEpoch: 'active-room',
    revision: saved.headRevision, savedDigest: saved.digest });
  function connectOAuth(actor = author, projectIds = [projectId], allProjects = false) {
    const auth = store.mcpOAuthGrants.authorization;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { requestId } = auth.start({ clientId, redirectUri, resource, responseType: 'code', scope: 'review:read offline_access',
      codeChallenge: challenge, codeChallengeMethod: 'S256' });
    const { confirmation } = auth.open(requestId, actor.token, { projectIds, allowAllProjects: true });
    const { code } = auth.decide(requestId, actor.token, { confirmation, decision: 'approve', projectIds, allProjects });
    const tokens = auth.exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
    return { ...tokens, grantId: auth.authenticate(tokens.access_token, resource).grantId };
  }
  async function startRoomService() {
    const server = createServer();
    const sockets = [];
    const readPrincipal = request => {
      const token = request.headers.cookie?.split('=')[1];
      const principal = sessions.principal(token);
      return principal && { principal, checkpointOwner: accountCheckpointOwner(token, principal) };
    };
    const authorized = (request, id) => {
      const current = readPrincipal(request);
      const role = current && store.projectRole(current.principal, id);
      return (role === 'owner' || role === 'editor') && { ...current, role };
    };
    const rooms = attachLatexAccountRooms(server, {
      siteOrigin,
      authorize: authorized,
      loadRoom: id => store.loadRoomState(id, { includeHead: true }),
      historyIsCurrent: store.roomHistoryIsCurrent,
      presenceMember(request, id) {
        const current = authorized(request, id);
        return current && { id: current.checkpointOwner, role: current.role, displayName: 'Verified collaborator' };
      },
      checkpoint: {
        describe(request, id, head) {
          const current = authorized(request, id);
          return { ...store.describeRoomCheckpoint(current.principal, id, head), checkpointOwner: current.checkpointOwner, compilationSuccess: true };
        },
        save: () => assert.fail('Compile requests should leave the source alone.'),
      },
    });
    roomService = {
      live: rooms.hasVerifiedRoomMember,
      async open(actor) {
        const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/latex/rooms/' + projectId, {
          headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + actor.token },
        });
        sockets.push(socket);
        const ready = new Promise((resolve, reject) => {
          socket.once('error', reject);
          socket.on('message', (data, binary) => {
            if (binary) return;
            const message = JSON.parse(data);
            if (message.type === 'checkpoint-ready') resolve(message);
          });
        });
        await once(socket, 'open', { signal: AbortSignal.timeout(2000) });
        socket.send(Buffer.from('Strata/checkpoint-v1'));
        return { socket, ready: await ready };
      },
      async close() {
        for (const socket of sockets) socket.terminate();
        rooms.close();
        await new Promise(resolve => server.close(resolve));
      },
    };
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return roomService;
  }
  return {
    approve, optIn, saved, app, otherApp, author, collaborator, store, connectOAuth, startRoomService, openStore, databasePath,
    browser: actor => ({ token: actor.token, confirmation: actor.checkpointOwner }),
    hasQueueSchema: () => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'latex_mcp_compile_approvals'").get()),
    clearVisibility() { db.prepare('DELETE FROM latex_mcp_file_visibility WHERE project_id = ?').run(projectId); },
    transferOwner(accountId) { db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(accountId, projectId); },
    hideMain() { return store.writeProjectFileVisibility(owner, projectId, { path: 'main.tex', visible: false, revision: 1, epoch: 0 }); },
    authorBrowser: proof(author),
    editorBrowser: proof(collaborator),
    request: (requester = app, input = initial, actor = () => requestActor(requester)) =>
      transact('BEGIN IMMEDIATE', 'request', requester, input, actor),
    claim: (browser, leaseNonce, options) => transact('BEGIN IMMEDIATE', 'claim', browser, { projectId, leaseNonce }, options),
    renew: (browser, fields) => transact('BEGIN IMMEDIATE', 'renew', browser, { projectId, ...fields }),
    finish: (browser, fields) => transact('BEGIN IMMEDIATE', 'finish', browser, { projectId, ...fields }),
    read: (requester, requestId) => transact('BEGIN', 'read', requester, { projectId, requestId }),
    poll: (requester, selection) => transact('BEGIN', 'poll', requester, { projectId, ...selection }),
    readActivity: () => transact('BEGIN', 'readActivity', projectId),
    countActivity: () => db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_activity').get().total,
    advance(ms) { time += ms; },
    reopen() { db.close(); open(); },
    revoke(requester) { db.prepare('DELETE FROM fixture_compile_grants WHERE grant_id = ?').run(requester.grantId); },
    revokeBrowser(browser) { db.prepare('DELETE FROM fixture_compile_opt_in WHERE checkpoint_owner = ?').run(browser.checkpointOwner); },
    inspect() { return store.readHead(owner, { projectId }).snapshot; },
    saveNext() {
      projectMaps(doc).files.get('main.tex').insert(0, 'A revised protocol. ');
      return store.commitSnapshot(owner, { projectId, expectedRevision: 1, operationId: 'save-next',
        payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    },
    restore(snapshotId) { return store.deleteSnapshot(owner, { projectId, snapshotId }); },
  };
}

test('queues the same authorized saved revision once and leases it only to an opted-in browser', t => {
  const f = fixture(t);
  const { app, otherApp } = f;
  assert.throws(() => f.request(), denied);
  f.approve(app);
  f.approve(otherApp);
  assert.throws(() => f.request(app, { ...initial, expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 1 });
  const requested = f.request();
  assert.equal(requested.status, 'queued');
  assert.deepEqual(f.request(), requested);
  f.reopen();
  assert.deepEqual(f.read(app, requested.requestId), requested);
  assert.throws(() => f.read(otherApp, requested.requestId), denied);
  assert.throws(() => f.claim(f.authorBrowser, firstLease), denied);
  f.optIn(f.authorBrowser);
  f.optIn(f.editorBrowser);
  const own = f.claim(f.authorBrowser, firstLease);
  assert.deepEqual(own, { ...requested, status: 'running' });
  assert.deepEqual(f.claim(f.authorBrowser, firstLease), own);
  assert.equal(f.claim(f.editorBrowser, secondLease), null);
  const peer = f.request(otherApp);
  assert.equal(peer.status, 'queued');
  assert.equal(f.claim(f.editorBrowser, secondLease), null);
  const result = { requestId: requested.requestId, leaseNonce: firstLease, outcome: 'compiled', pageCount: 2 };
  assert.throws(() => f.finish(f.editorBrowser, result), denied);
  assert.throws(() => f.finish(f.authorBrowser, { ...result, log: 'untrusted compiler text' }), { code: 'compile-request-input' });
  assert.throws(() => f.finish(f.authorBrowser, { ...result, pageCount: 10_001 }), { code: 'compile-request-input' });
  const compiled = f.finish(f.authorBrowser, result);
  assert.equal(compiled.status, 'compiled');
  assert.equal(compiled.pageCount, 2);
  assert.deepEqual(f.claim(f.authorBrowser, firstLease), compiled);
  assert.deepEqual(f.finish(f.authorBrowser, result), compiled);
  assert.deepEqual(f.read(app, requested.requestId), compiled);
  assert.throws(() => f.finish(f.authorBrowser, { ...result, pageCount: 3 }), { code: 'operation-conflict' });
  assert.equal(f.claim(f.editorBrowser, secondLease).requestId, peer.requestId);
  const saved = f.inspect();
  assert.equal(saved.snapshotId, f.saved.snapshotId);
  assert.equal(saved.digest, f.saved.digest);
});

test('renews only the same live authorized lease and returns the current deadline on retry', t => {
  const f = fixture(t);
  const { app, authorBrowser, editorBrowser } = f;
  f.approve(app);
  f.optIn(authorBrowser);
  f.optIn(editorBrowser);
  const queued = f.request(app);
  const first = f.claim(authorBrowser, firstLease, { includeLease: true });
  const binding = { leaseNonce: firstLease, requestId: queued.requestId, leaseDeadline: first.lease.deadline };
  assert.equal(first.compilation.status, 'running');
  assert.equal(first.lease.remainingMs, 120_000);
  assert.deepEqual(f.read(app, queued.requestId), first.compilation);
  assert.throws(() => f.renew(editorBrowser, binding), denied);
  assert.throws(() => f.renew(authorBrowser, { ...binding, leaseDeadline: binding.leaseDeadline + 1 }),
    { code: 'compile-request-lease-expired' });
  f.advance(59_999);
  assert.equal(f.renew(authorBrowser, binding).lease.deadline, binding.leaseDeadline);
  f.advance(2);
  const extended = f.renew(authorBrowser, binding);
  assert.equal(extended.lease.deadline, binding.leaseDeadline + 60_001);
  f.reopen();
  f.advance(60_000);
  assert.equal(f.renew(authorBrowser, binding).lease.deadline, extended.lease.deadline);
  assert.equal(f.claim(editorBrowser, secondLease), null);

  f.revoke(app);
  assert.throws(() => f.renew(authorBrowser, { ...binding, leaseDeadline: extended.lease.deadline }), denied);
  f.approve(app);
  f.advance(60_000);
  assert.throws(() => f.renew(authorBrowser, { ...binding, leaseDeadline: extended.lease.deadline }),
    { code: 'compile-request-lease-expired' });
  const replacement = f.claim(editorBrowser, secondLease, { includeLease: true });
  assert.equal(replacement.compilation.requestId, queued.requestId);
  assert.throws(() => f.renew(authorBrowser, binding), denied);
  const result = { requestId: queued.requestId, leaseNonce: secondLease, outcome: 'compiled', pageCount: 2 };
  const compiled = f.finish(editorBrowser, result);
  f.advance(120_001);
  assert.deepEqual(f.finish(editorBrowser, result), compiled);
  assert.throws(() => f.renew(editorBrowser, { leaseNonce: secondLease, requestId: queued.requestId,
    leaseDeadline: replacement.lease.deadline }), { code: 'compile-request-lease-expired' });
});

test('caps a renewal at the original request expiry', t => {
  const f = fixture(t);
  f.approve(f.app);
  f.optIn(f.authorBrowser);
  const queued = f.request();
  const expires = Date.parse(queued.expiresAt);
  f.advance(60 * 60_000 - 150_000);
  const first = f.claim(f.authorBrowser, firstLease, { includeLease: true });
  assert.equal(first.lease.deadline, expires - 30_000);
  const binding = { leaseNonce: firstLease, requestId: queued.requestId, leaseDeadline: first.lease.deadline };
  f.advance(60_001);
  const renewed = f.renew(f.authorBrowser, binding);
  assert.equal(renewed.lease.deadline, expires);
  f.advance(89_999);
  assert.throws(() => f.renew(f.authorBrowser, binding), denied);
});

test('takes back an expired lease and rechecks the requester, runner and local opt-in', t => {
  const f = fixture(t);
  const { app } = f;
  f.approve(app);
  f.optIn(f.authorBrowser);
  f.optIn(f.editorBrowser);
  const { requestId } = f.request();
  f.claim(f.authorBrowser, firstLease);
  f.advance(120_001);
  assert.equal(f.read(app, requestId).status, 'queued');
  const failed = { requestId, leaseNonce: firstLease, outcome: 'failed' };
  assert.throws(() => f.finish(f.authorBrowser, failed), { code: 'compile-request-lease-expired' });
  assert.equal(f.claim(f.editorBrowser, secondLease).requestId, requestId);
  assert.throws(() => f.finish(f.authorBrowser, failed), denied);
  f.revokeBrowser(f.editorBrowser);
  assert.throws(() => f.finish(f.editorBrowser, { ...failed, leaseNonce: secondLease }), denied);
  f.optIn(f.editorBrowser);
  f.revoke(app);
  assert.throws(() => f.finish(f.editorBrowser, { ...failed, leaseNonce: secondLease }), denied);
  assert.throws(() => f.read(app, requestId), denied);
  const reapproved = { ...app, grantEpoch: 'compile-approval-2' };
  f.approve(reapproved);
  assert.throws(() => f.read(reapproved, requestId), denied);
  assert.notEqual(f.request(reapproved).requestId, requestId);
});

test('keeps bounded source diagnostics attached to the original failed browser lease', t => {
  const f = fixture(t);
  f.approve(f.app);
  f.approve(f.otherApp);
  f.optIn(f.authorBrowser);
  const { requestId } = f.request();
  f.claim(f.authorBrowser, firstLease);
  const failed = { requestId, leaseNonce: firstLease, outcome: 'failed' };
  const issue = { severity: 'error', path: 'main.tex', line: 1, message: 'Example compiler error.' };
  const report = diagnostic => f.finish(f.authorBrowser, { ...failed, diagnostics: [diagnostic] });
  assert.throws(() => report({ ...issue, line: 10 }), { code: 'compile-request-input' });
  assert.throws(() => report({ ...issue, path: 'other.tex' }), { code: 'compile-request-input' });
  assert.throws(() => report({ ...issue, log: 'Full native log' }), { code: 'compile-request-input' });
  assert.throws(() => report({ ...issue, message: 'x'.repeat(241) }), { code: 'compile-request-input' });
  const receipt = report(issue);
  assert.deepEqual(receipt.diagnostics, [issue]);
  assert.equal(receipt.status, 'failed');
  assert.deepEqual(report({ message: issue.message, path: issue.path, line: issue.line, severity: issue.severity }), receipt);
  assert.throws(() => report({ ...issue, message: 'Different retry.' }), { code: 'operation-conflict' });
  assert.throws(() => f.finish(f.authorBrowser, failed), { code: 'operation-conflict' });
  assert.throws(() => f.read(f.otherApp, requestId), denied);
  f.reopen();
  assert.deepEqual(f.read(f.app, requestId), receipt);
  const [activity] = f.readActivity();
  assert.equal(activity.status, 'failed');
  assert.equal(activity.completedAt, receipt.completedAt);
  assert.deepEqual(Object.keys(activity).sort(), ['actor', 'completedAt', 'id', 'requestedAt', 'revision', 'status']);
  assert.doesNotMatch(JSON.stringify(activity), /Example compiler error|main\.tex/u);
  assert.equal(f.inspect().digest, f.saved.digest);
});

test('sweeps expired diagnostics without a new request or a wait for another SQLite writer', t => {
  const f = fixture(t, { integrated: true });
  const db = new DatabaseSync(f.databasePath);
  t.after(() => db.close());
  const queue = f.store.mcpCompileRequests;
  const diagnostics = db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_request_diagnostics');
  f.approve(f.app);
  f.approve(f.otherApp);
  f.optIn(f.authorBrowser);
  const { requestId } = f.request();
  f.claim(f.authorBrowser, firstLease);
  f.finish(f.authorBrowser, { requestId, leaseNonce: firstLease, outcome: 'failed',
    diagnostics: [{ severity: 'error', path: 'main.tex', line: 1, message: 'Synthetic cleanup diagnostic.' }] });
  f.advance(1);
  const active = f.request(f.otherApp);
  f.advance(3_599_999);
  assert.equal(diagnostics.get().total, 1);
  assert.throws(() => f.poll(f.app, { requestId }), { code: 'compile-request-expired' });

  db.exec('BEGIN IMMEDIATE');
  try {
    const started = performance.now();
    assert.equal(queue.sweepExpired(), 0);
    assert.ok(performance.now() - started < 1_000);
  } finally { db.exec('ROLLBACK'); }
  assert.equal(diagnostics.get().total, 1);
  assert.equal(queue.sweepExpired(), 1);
  assert.equal(queue.sweepExpired(), 0);
  assert.equal(diagnostics.get().total, 0);
  assert.deepEqual(f.poll(f.otherApp, { requestId: active.requestId }), active);
  assert.throws(() => f.poll(f.app, { requestId }), { code: 'compile-request-expired' });
  assert.throws(() => f.poll(f.otherApp, { requestId }), { code: 'compile-request-unavailable' });
  assert.deepEqual(f.readActivity().map(entry => entry.status), ['queued', 'failed']);
  assert.equal(f.inspect().digest, f.saved.digest);
});

test('binds a job to the logical revision and exact physical save even when source is restored', t => {
  const f = fixture(t);
  const { app } = f;
  f.approve(app);
  f.optIn(f.authorBrowser);
  const initialJob = f.request();
  f.claim(f.authorBrowser, firstLease);
  const newer = f.saveNext();
  assert.throws(() => f.finish(f.authorBrowser,
    { requestId: initialJob.requestId, leaseNonce: firstLease, outcome: 'compiled', pageCount: 1 }),
  { code: 'compile-request-version', currentRevision: 2 });
  assert.throws(() => f.read(app, initialJob.requestId), denied);
  assert.throws(() => f.poll(app, { requestId: initialJob.requestId }), { code: 'revision-conflict', currentRevision: 2 });
  assert.equal(f.poll(app), null);
  const newerJob = f.request(app, { ...initial, expectedRevision: newer.headRevision });
  assert.notEqual(newerJob.requestId, initialJob.requestId);
  assert.equal(f.restore(newer.snapshotId), true);
  const restored = f.inspect();
  assert.equal(restored.snapshotRevision, 1);
  assert.equal(restored.digest, f.saved.digest);
  assert.throws(() => f.read(app, newerJob.requestId), denied);
  assert.throws(() => f.claim(f.authorBrowser, firstLease), { code: 'compile-request-version', currentRevision: 3 });
  const current = { ...f.authorBrowser, revision: 3 };
  assert.equal(f.claim(current, firstLease), null);
  const requested = f.request(app, { ...initial, expectedRevision: 3 });
  assert.notEqual(requested.requestId, initialJob.requestId);
  assert.equal(f.claim(current, firstLease).requestId, requested.requestId);
  assert.equal(f.finish(current, { requestId: requested.requestId, leaseNonce: firstLease, outcome: 'failed' }).status, 'failed');
});

test('reclaims expired queue entries while keeping pending requests bounded', t => {
  const f = fixture(t);
  const requesters = Array.from({ length: 9 }, (_, index) => ({ ...f.app, grantId: 'reviewer-' + index }));
  for (const requester of requesters) f.approve(requester);
  const jobs = requesters.slice(0, 8).map(requester => f.request(requester));
  assert.throws(() => f.request(requesters[8]), { code: 'compile-request-limit' });
  assert.deepEqual(f.request(requesters[0]), jobs[0]);
  assert.deepEqual(f.poll(requesters[0]), jobs[0]);
  assert.throws(() => f.poll(requesters[1], { requestId: jobs[0].requestId }), { code: 'compile-request-unavailable' });
  f.advance(60 * 60_000);
  assert.throws(() => f.read(requesters[0], jobs[0].requestId), denied);
  assert.throws(() => f.poll(requesters[0], { requestId: jobs[0].requestId }), { code: 'compile-request-expired' });
  assert.equal(f.poll(requesters[0]), null);
  assert.equal(f.request(requesters[8]).status, 'queued');
  assert.notEqual(f.request(requesters[0]).requestId, jobs[0].requestId);
});

test('keeps authenticated compile integration disabled until explicitly configured', t => {
  const f = fixture(t);
  assert.equal(f.store.mcpCompileRequests, undefined);
  assert.equal(f.hasQueueSchema(), false);
  assert.throws(() => openLatexCloudStore(':memory:', { mcpCompileRequestsEnabled: true }), /standard MCP OAuth/u);
  assert.throws(() => openLatexCloudStore(':memory:', { trustedPdfPagesEnabled: true }), /browser compile requests/u);
});

test('pins trusted PDF input to the physical saved bytes and the current logical revision and visibility', t => {
  const f = fixture(t, { integrated: true, trustedPdfPagesEnabled: true });
  const queue = f.store.mcpCompileRequests;
  const connection = f.connectOAuth();
  const token = connection.access_token;
  const browser = f.browser(f.author);
  const approval = { projectId, grantId: connection.grantId, enabled: true };
  const room = { projectId, roomEpoch: 'trusted-test-room', savedDigest: f.saved.digest, leaseNonce: firstLease, revision: 1 };
  const verified = (id, owner, epoch) => id === projectId && owner === browser.confirmation && epoch === room.roomEpoch;
  assert.throws(() => queue.setPdfPageApproval(browser, { ...approval, generation: '0'.repeat(64) }), denied);
  queue.setApproval(browser, approval);
  const generation = queue.readPdfPageApproval(browser, approval).generation;
  queue.setPdfPageApproval(browser, { ...approval, generation });
  queue.setDevice(browser, { projectId, roomEpoch: room.roomEpoch, enabled: true }, verified);
  function compile(revision, proof) {
    const selection = { projectId, expectedRevision: revision };
    const job = queue.request(token, selection, writer);
    assert.deepEqual(queue.readTrustedPdfHead(token, selection), { head: null });
    queue.claim(browser, proof, verified);
    queue.finish(browser, { ...proof, requestId: job.requestId, outcome: 'compiled', pageCount: 1 }, verified);
    return queue.readTrustedPdfHead(token, selection, { includeSource: true });
  }
  const original = compile(1, room);
  const bytes = Buffer.from('Saved instrument report.');
  assert.deepEqual(original.source.files, [{ path: 'main.tex', bytes, sha256: createHash('sha256').update(bytes).digest('hex'), approved: true }]);
  assert.equal(original.head.snapshotSha256, f.saved.digest);
  assert.equal(queue.stillAllowsTrustedPdf(original.head), true);
  const newer = f.saveNext();
  assert.equal(queue.stillAllowsTrustedPdf(original.head), false);
  assert.equal(f.restore(newer.snapshotId), true);
  assert.equal(f.inspect().digest, original.head.snapshotSha256);
  assert.equal(queue.stillAllowsTrustedPdf(original.head), false);
  const restored = compile(3, { ...room, revision: 3 });
  assert.equal(restored.head.snapshotId, original.head.snapshotId);
  assert.equal(restored.head.snapshotSha256, original.head.snapshotSha256);
  assert.notEqual(restored.head.requestId, original.head.requestId);
  assert.equal(queue.stillAllowsTrustedPdf(restored.head), true);

  const visibility = fixture(t, { integrated: true, trustedPdfPagesEnabled: true });
  const otherQueue = visibility.store.mcpCompileRequests;
  const otherBrowser = visibility.browser(visibility.author);
  const otherGrant = visibility.connectOAuth();
  const otherApproval = { projectId, grantId: otherGrant.grantId, enabled: true };
  otherQueue.setApproval(otherBrowser, otherApproval);
  const otherGeneration = otherQueue.readPdfPageApproval(otherBrowser, otherApproval).generation;
  otherQueue.setPdfPageApproval(otherBrowser, { ...otherApproval, generation: otherGeneration });
  assert.equal(otherQueue.readPdfPageApproval(otherBrowser, otherApproval).enabled, true);
  visibility.hideMain();
  assert.equal(otherQueue.readPdfPageApproval(otherBrowser, otherApproval).available, false);
  visibility.clearVisibility();
  const cleared = otherQueue.readPdfPageApproval(otherBrowser, otherApproval);
  assert.equal(cleared.available, true);
  assert.equal(cleared.enabled, false);
  assert.notEqual(cleared.generation, otherGeneration);
  assert.throws(() => otherQueue.setPdfPageApproval(otherBrowser, { ...otherApproval, generation: otherGeneration }),
    { code: 'trusted-pdf-approval-changed' });
});

test('persists editor and team approvals and retires them across project ownership transfer', t => {
  const f = fixture(t, { integrated: true });
  const editor = f.browser(f.collaborator);
  const owner = f.browser(f.author);
  const { grantId, access_token: credential } = f.connectOAuth(f.collaborator);
  const selection = { projectId, grantId, enabled: true };
  const queue = f.store.mcpCompileRequests;
  assert.throws(() => queue.setApproval(editor, selection), { code: 'compile-team-approval-required' });
  assert.throws(() => queue.setTeamApproval(editor, { projectId, enabled: true }), denied);
  queue.setTeamApproval(owner, { projectId, enabled: true });
  queue.setApproval(editor, selection);
  const pending = queue.request(credential, initial, scope => ({ ...writer(scope), displayName: 'Synthetic person@example.test' }));
  assert.equal(pending.status, 'queued');
  const [entry] = queue.readActivity(owner, initial).activity;
  assert.equal(entry.actor.displayName, null);
  assert.equal(entry.actor.role, 'editor');
  assert.equal(entry.actor.mcpClient.name, 'Registered test app');
  assert.deepEqual(queue.request(credential, initial, scope => ({ ...writer(scope), displayName: 'Renamed editor' })), pending);
  assert.deepEqual(queue.readActivity(editor, initial).activity, [entry]);

  const previousMode = f.openStore({ mcpCompileRequestsEnabled: false });
  t.after(() => previousMode.close());
  assert.equal(previousMode.mcpCompileRequests, undefined);
  assert.equal(previousMode.readHead(f.author.principal, { projectId }).snapshot.digest, f.saved.digest);
  const reopened = f.openStore();
  t.after(() => reopened.close());
  const durable = reopened.mcpCompileRequests;
  assert.deepEqual(durable.readTeamApproval(owner, { projectId }), { enabled: true, available: true });
  assert.deepEqual(durable.readApproval(editor, selection), { enabled: true, available: true });
  assert.deepEqual(durable.read(credential, { projectId, requestId: pending.requestId }), pending);

  f.transferOwner(f.collaborator.principal.accountId);
  assert.throws(() => durable.readTeamApproval(owner, { projectId }), denied);
  assert.deepEqual(durable.readTeamApproval(editor, { projectId }), { enabled: false, available: true });
  assert.deepEqual(durable.readApproval(editor, selection), { enabled: false, available: true });
  assert.throws(() => durable.request(credential, initial, writer), denied);
  durable.setTeamApproval(editor, { projectId, enabled: true });
  assert.throws(() => durable.request(credential, initial, writer), denied);
  durable.setApproval(editor, selection);
  const fresh = durable.request(credential, initial, writer);
  assert.notEqual(fresh.requestId, pending.requestId);
  assert.throws(() => durable.read(credential, { projectId, requestId: pending.requestId }), denied);
  assert.equal(reopened.readHead(f.collaborator.principal, { projectId }).snapshot.digest, f.saved.digest);
});

test('rechecks an actual OAuth connection and a signed, opted-in room session before accepting a compile result', { timeout: 8000 }, async t => {
  const f = fixture(t, { integrated: true });
  const queue = f.store.mcpCompileRequests;
  const connection = f.connectOAuth();
  const other = f.connectOAuth();
  const author = f.browser(f.author);
  const editor = f.browser(f.collaborator);
  const approval = { projectId, grantId: connection.grantId, enabled: true };
  assert.equal(connection.scope, 'review:read offline_access');
  assert.throws(() => queue.request(connection.access_token, initial, writer), denied);
  assert.throws(() => queue.setApproval(editor, approval), denied);
  assert.throws(() => queue.setApproval({ ...author, confirmation: editor.confirmation }, approval), { code: 'review-session-changed' });
  assert.deepEqual(queue.setApproval(author, approval), { enabled: true });
  assert.throws(() => queue.request(other.access_token, initial, writer), denied);
  const requested = queue.request(connection.access_token, initial, writer);
  assert.equal(requested.status, 'queued');
  assert.deepEqual(queue.request(connection.access_token, initial, writer), requested);
  assert.throws(() => queue.read(other.access_token, { projectId, requestId: requested.requestId }), denied);

  const rooms = await f.startRoomService();
  const { socket, ready } = await rooms.open(f.collaborator);
  assert.equal(ready.compilationSuccess, true);
  assert.equal(ready.checkpointOwner, editor.confirmation);
  const proof = { projectId, roomEpoch: ready.roomEpoch, revision: ready.revision, savedDigest: ready.savedDigest };
  const claim = { ...proof, leaseNonce: firstLease };
  const optIn = { projectId, roomEpoch: ready.roomEpoch, enabled: true };
  assert.equal(proof.savedDigest, f.saved.digest);
  assert.throws(() => queue.claim(editor, claim, rooms.live), denied);
  assert.throws(() => queue.setDevice(author, optIn, rooms.live), denied);
  assert.throws(() => queue.setDevice(editor, { ...optIn, roomEpoch: 'another-room' }, rooms.live), denied);
  assert.deepEqual(queue.setDevice(editor, optIn, rooms.live), { enabled: true });
  assert.throws(() => queue.claim(editor, { ...claim, savedDigest: 'd'.repeat(64) }, rooms.live), {
    code: 'compile-request-version', currentRevision: 1,
  });
  assert.equal(queue.claim(editor, claim, rooms.live).requestId, requested.requestId);
  const outcome = { ...claim, requestId: requested.requestId, outcome: 'compiled', pageCount: 2 };
  assert.deepEqual(queue.setDevice(editor, { projectId, enabled: false }), { enabled: false });
  assert.throws(() => queue.finish(editor, outcome, rooms.live), denied);
  queue.setDevice(editor, optIn, rooms.live);
  assert.throws(() => queue.finish(editor, outcome, rooms.live), denied);
  f.advance(120_001);
  assert.equal(queue.claim(editor, { ...proof, leaseNonce: secondLease }, rooms.live).requestId, requested.requestId);
  const report = queue.finish(editor, { ...outcome, leaseNonce: secondLease }, rooms.live);
  assert.equal(report.status, 'compiled');
  assert.equal(report.pageCount, 2);
  assert.deepEqual(queue.read(connection.access_token, { projectId, requestId: requested.requestId }), report);
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(2000) });
  socket.close();
  await closed;
  assert.throws(() => queue.setDevice(editor, optIn, rooms.live), denied);
  assert.equal(f.inspect().digest, f.saved.digest);
});

test('retires compile approvals across grant reconfiguration, revocation, file policy and ownership changes', t => {
  const f = fixture(t, { integrated: true });
  const queue = f.store.mcpCompileRequests;
  const grants = f.store.mcpOAuthGrants;
  const author = f.browser(f.author);
  const ownerPrincipal = () => ({ ...f.author.principal, checkpointOwner: author.confirmation });
  const connection = f.connectOAuth(f.author, [projectId, otherProject]);
  const all = f.connectOAuth(f.author, [], true);
  const approval = { projectId, grantId: connection.grantId, enabled: true };
  const request = () => queue.request(connection.access_token, initial, writer);
  const read = operation => queue.read(connection.access_token, { projectId, requestId: operation.requestId });
  assert.throws(() => queue.setApproval(author, { ...approval, grantId: all.grantId }), denied);
  assert.throws(() => queue.request(all.access_token, initial, writer), denied);
  queue.setApproval(author, approval);
  const opened = request();
  const update = projects => grants.updateProjects(connection.grantId, projects, author.confirmation, ownerPrincipal);
  assert.deepEqual(update([otherProject]).projectIds, [otherProject]);
  assert.throws(() => read(opened), denied);
  assert.deepEqual(update([projectId]).projectIds, [projectId]);
  assert.throws(request, denied);
  queue.setApproval(author, approval);
  const reapproved = request();
  assert.notEqual(reapproved.requestId, opened.requestId);
  assert.throws(() => read(opened), denied);
  f.transferOwner(f.collaborator.principal.accountId);
  assert.throws(() => read(reapproved), denied);
  f.transferOwner(f.author.principal.accountId);
  assert.throws(request, denied);
  assert.throws(() => queue.setApproval(author, approval), denied);
  const revocable = f.connectOAuth();
  queue.setApproval(author, { ...approval, grantId: revocable.grantId });
  const current = queue.request(revocable.access_token, initial, writer);
  assert.equal(grants.revoke(revocable.grantId, author.confirmation, ownerPrincipal), true);
  assert.throws(() => queue.read(revocable.access_token, { projectId, requestId: current.requestId }), denied);

  const allowed = f.connectOAuth();
  queue.setApproval(author, { ...approval, grantId: allowed.grantId });
  const publicSource = queue.request(allowed.access_token, initial, writer);
  f.hideMain();
  assert.throws(() => queue.read(allowed.access_token, { projectId, requestId: publicSource.requestId }), denied);
  assert.throws(() => queue.request(allowed.access_token, initial, writer), denied);
});

test('records one attributed activity on acceptance and retains the first completion after saved and queue cleanup', t => {
  const f = fixture(t);
  const { app, otherApp, editorBrowser } = f;
  const olderGrant = { ...app, grantId: 'later-analysis' };
  for (const requester of [app, otherApp, olderGrant]) f.approve(requester);
  const invalidActor = () => { throw new Error('Missing trusted attribution'); };
  assert.throws(() => f.request(app, initial, invalidActor), /Missing trusted attribution/u);
  assert.equal(f.poll(app, {}), null);
  assert.deepEqual(f.readActivity(), []);
  assert.throws(() => f.request(app, { ...initial, expectedRevision: 2 }), { code: 'revision-conflict' });
  assert.deepEqual(f.readActivity(), []);

  const job = f.request(app);
  const [receipt] = f.readActivity();
  assert.notEqual(receipt.id, job.requestId);
  assert.deepEqual(receipt.actor, requestActor(app));
  assert.equal(receipt.status, 'queued');
  f.advance(10);
  assert.deepEqual(f.request(app, initial, invalidActor), job);
  assert.deepEqual(f.readActivity(), [receipt]);

  f.optIn(editorBrowser);
  f.claim(editorBrowser, firstLease);
  assert.deepEqual(f.readActivity(), [{ ...receipt, status: 'running' }]);
  f.advance(120_000);
  assert.deepEqual(f.readActivity(), [receipt]);
  f.claim(editorBrowser, secondLease);
  const outcome = { requestId: job.requestId, leaseNonce: secondLease, outcome: 'compiled', pageCount: 7 };
  const completion = f.finish(editorBrowser, outcome);
  const result = { ...receipt, status: 'compiled', completedAt: completion.completedAt };
  f.advance(10);
  assert.deepEqual(f.finish(editorBrowser, outcome), completion);
  assert.deepEqual(f.readActivity(), [result]);

  f.request(otherApp);
  f.claim(editorBrowser, firstLease);
  f.revoke(otherApp);
  assert.equal(f.readActivity()[0].status, 'access-ended');
  f.request(olderGrant);
  const next = f.saveNext();
  assert.equal(f.readActivity()[0].status, 'superseded');
  f.restore(f.saved.snapshotId);
  assert.deepEqual(f.readActivity().at(-1), result);
  f.advance(60 * 60_000);
  f.request(app, { ...initial, expectedRevision: next.headRevision });
  f.reopen();
  assert.throws(() => f.read(app, job.requestId), denied);
  assert.deepEqual(f.readActivity().map(({ revision, status }) => [revision, status]),
    [[2, 'queued'], [1, 'expired'], [1, 'expired'], [1, 'compiled']]);
  assert.deepEqual(f.readActivity().at(-1), result);
});

test('bounds retained compile activity even when repeated admissions use the same saved revision and timestamp', t => {
  const f = fixture(t);
  const requesters = Array.from({ length: 8 }, (_, index) => ({ ...f.app, grantId: `bounded-app-${index}` }));
  for (const requester of requesters) f.approve(requester);
  const ids = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    if (cycle) f.advance(60 * 60_000);
    for (const requester of requesters) {
      f.request(requester);
      ids.push(f.readActivity()[0].id);
    }
  }
  assert.equal(f.countActivity(), 20);
  assert.deepEqual(f.readActivity().map(({ id }) => id), ids.slice(-20).reverse());
});
