import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountBackup, inspectVerifiedLatexAccountBackup, proveManagedLatexWriterRecovery, restoreLatexAccountBackup,
  verifyLatexAccountBackup, withVerifiedManagedLatexRecoveryCopy } from '../../scripts/latex-account-backup.mjs';
import { readLatexAccountDatabaseCoverage } from '../../scripts/latex-account-database-coverage.mjs';
import { latexMcpCreateCommentScope } from '../../scripts/latex-account-mcp-authorization.mjs';
import { hashAccountPassword, verifyAccountPassword } from '../../scripts/latex-account-password.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import {
  closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase, publicFontRecoveryWriterScope, readManagedLatexWriterState,
  recoveryQuotaClock, runWithIsolatedLatexRecoveryWriter, runWithLatexAccountWriter,
} from '../../scripts/latex-account-writer-lease.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontVersion } from '../../src/latex/publicFont.js';
import { templateProject } from '../../src/latex/templates.js';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../../scripts/latex-account-backup.mjs', import.meta.url));
const format = 'fellowera-sqlite-backup-v1';
const siteOrigin = 'https://tools.example.test';
const apiOrigin = 'https://api.example.test';
const issuer = 'https://accounts.google.com';
const audience = apiOrigin + '/api/latex/mcp';
const auth = '/api/latex/auth';
const projectId = 'backup-manuscript';
const project = `/api/latex/projects/${projectId}`;
const task = `${project}/ai-tasks/1`;
const loginCookie = '__Host-strata-latex-login';
const sessionCookie = '__Host-strata-latex-session';
const options = { timeout: 90_000 };
const now = () => 1_800_000_000_000;

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-backup-test-'));
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    await rm(directory, { recursive: true, force: true });
  });
  const keyFile = join(directory, 'backup.key');
  const key = randomBytes(32);
  await writeFile(keyFile, key, { mode: 0o600 });
  const file = (name) => join(directory, name);
  async function run(command, input, output, secret = keyFile, ...options) {
    const paths = command === 'create' ? ['--database', input, '--archive', output] : ['--archive', input];
    if (command === 'restore') paths.push('--database', output);
    try {
      return { status: 0, ...await execute(process.execPath, [cli, command, ...paths, '--key-file', secret, ...options], { timeout: 30_000 }) };
    } catch (error) {
      if (!Number.isInteger(error.code)) throw error;
      return { status: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  }
  return { directory, cleanup, file, key, run };
}

function accepted(result, command) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.command, command);
  assert.equal(receipt.format, format);
  for (const stamp of [receipt.capture.from, receipt.capture.through]) assert.equal(new Date(stamp).toISOString(), stamp);
  assert.ok(Date.parse(receipt.capture.from) <= Date.parse(receipt.capture.through));
  return receipt;
}

function refused(result, error) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { error });
}

function identity(sessions, subject, displayName, verifiedEmail) {
  const flow = sessions.createLogin();
  assert.ok(sessions.claimLogin(flow.token, flow.state));
  const token = sessions.completeLogin(flow.token, { issuer, subject, displayName, verifiedEmail });
  const principal = sessions.principal(token);
  assert.ok(principal);
  return { subject, displayName, verifiedEmail, principal, token };
}

function sqlite(path, doWork, options = {}) {
  const db = new DatabaseSync(path, options);
  try { return doWork(db); } finally { db.close(); }
}

function emptyAccountDatabase(path) {
  openLatexAccountSessions(path, now).close();
  openLatexCloudStore(path, { now }).close();
}

// Authenticate the synthetic legacy input independently so restore inspects its database contents.
async function sealDatabase(database, archive, key) {
  const nonce = randomBytes(12);
  const times = Buffer.alloc(16);
  times.writeBigUInt64BE(BigInt(now()), 0);
  times.writeBigUInt64BE(BigInt(now()), 8);
  const header = Buffer.concat([Buffer.from(format + '\n'), nonce, times]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  const payload = cipher.update(gzipSync(await readFile(database)));
  await writeFile(archive, Buffer.concat([header, payload, cipher.final(), cipher.getAuthTag()]), { mode: 0o600 });
}

async function fileReceipt(path) {
  const data = await readFile(path);
  return { path, bytes: data.byteLength, sha256: createHash('sha256').update(data).digest('hex') };
}

async function serveRestored(workspace, databasePath, accounts, snapshotObjects) {
  const exchanges = [];
  const identity = {
    authorizationUrl({ state }) { return `${issuer}/authorize?` + new URLSearchParams({ state }); },
    async exchangeCode({ code }) {
      exchanges.push(code);
      const account = accounts.find(({ subject }) => subject === code);
      return { issuer, subject: code, displayName: account?.displayName, verifiedEmail: account?.verifiedEmail };
    },
  };
  const server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath, identity, now, enableMcp: true, snapshotObjects });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  workspace.cleanup.push(async () => {
    server.closeRooms();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options) => fetch(origin + path, { redirect: 'manual', ...options });
  const callback = (flow, state, code) => request(`${auth}/callback?` + new URLSearchParams({ state, code }), { headers: { Cookie: flow } });
  function cookie(response, name) {
    const value = response.headers.getSetCookie().find((item) => item.startsWith(name + '='));
    assert.ok(value);
    return value.split(';')[0];
  }
  async function login(account) {
    const start = await request(`${auth}/login`);
    assert.equal(start.status, 303);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const completed = await callback(cookie(start, loginCookie), state, account.subject);
    assert.equal(completed.status, 303);
    const session = cookie(completed, sessionCookie);
    assert.notEqual(session, `${sessionCookie}=${account.token}`);
    const proof = await request(`${auth}/session?include=checkpoint-owner`, { headers: { Cookie: session } });
    const { signedIn, checkpointOwner } = await proof.json();
    assert.equal(signedIn, true);
    assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    return { Cookie: session, Origin: siteOrigin, 'X-Strata-Checkpoint-Owner': checkpointOwner };
  }
  async function host(token) {
    const client = new Client({ name: 'FellowEra backup acceptance', version: '1' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/api/latex/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }));
    } catch (error) { await client.close(); throw error; }
    workspace.cleanup.push(() => client.close());
    return client;
  }
  return { request, callback, login, host, exchanges };
}

test('an online encrypted backup restores the committed WAL state and requires fresh account and host access', options, async (t) => {
  const workspace = await fixture(t);
  const { file, run, cleanup, directory } = workspace;
  const database = file('live.sqlite');
  const archive = file('paper.backup');
  const restored = file('restored.sqlite');
  const store = openLatexCloudStore(database, { now });
  cleanup.push(() => store.close());
  const sessions = openLatexAccountSessions(database, now);
  cleanup.push(() => sessions.close());
  const reader = new DatabaseSync(database);
  cleanup.push(() => reader.close());
  reader.exec('PRAGMA wal_checkpoint(TRUNCATE); BEGIN');
  assert.equal(reader.prepare('SELECT count(*) AS n FROM latex_projects').get().n, 0);

  const owner = identity(sessions, 'backup-owner', 'Backup Author');
  const editor = identity(sessions, 'backup-editor', 'Backup Editor', 'backup-editor@example.test');
  const viewer = identity(sessions, 'backup-viewer', 'Backup Viewer', 'backup-viewer@example.test');
  const oldFlow = sessions.createLogin();
  const emailFlow = sessions.startEmail({ email: 'pending-backup@example.test', purpose: 'sign-in' });
  assert.ok(emailFlow.token);

  sqlite(database, (db) => {
    db.prepare('INSERT INTO latex_projects(id, owner_id) VALUES (?, ?)').run(projectId, owner.principal.accountId);
    db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?), (?, ?, ?)').run(projectId, editor.principal.accountId, 'editor',
      projectId, viewer.principal.accountId, 'viewer');
  });
  const pendingInvite = store.createProjectInvitation(owner.principal, projectId, 'old-pending-invite', { email: editor.verifiedEmail, role: 'viewer' });
  const priorInvite = store.createProjectInvitation(owner.principal, projectId, 'old-accepted-invite', { email: viewer.verifiedEmail, role: 'editor' });
  assert.deepEqual(store.acceptProjectInvitation({ token: priorInvite.token }, () => sessions.invitationPrincipal(viewer.token)),
    { projectId, role: 'viewer', status: 'already-member' });
  const sourcePath = 'sections/methods.tex';
  const before = 'Mean loss';
  const after = 'Average loss';
  const original = 'Committed WAL-only manuscript. ' + before + ' uses the full cohort.';
  const files = { 'main.tex': '\\input{sections/methods}', [sourcePath]: original, 'figure.bin': Uint8Array.of(0, 7, 255) };
  const doc = new Y.Doc();
  cleanup.push(() => doc.destroy());
  putProject(doc, { title: 'WAL manuscript', main: 'main.tex', files });
  const { confirmedHead: _, ...checkpoint } = store.commitRoomCheckpoint(owner.principal, {
    projectId, operationId: 'original-checkpoint', expectedRevision: 0, roomEpoch: 'captured-room', generation: 1, clientGeneration: 1,
  }, () => Y.encodeStateAsUpdate(doc));
  assert.equal(checkpoint.receipt.headRevision, 1);
  const from = original.indexOf(before);
  const to = from + before.length;
  const comment = { type: 'thread', aiAccess: true, revision: 1, anchor: { path: sourcePath, from, to, quote: before },
    body: 'Private source review.' };
  const { event } = store.commitReviewAction(editor.principal, projectId, 'original-comment', comment, editor.displayName);
  const review = store.readReviewEvents(viewer.principal, projectId, 0);
  const taskInput = { type: 'create', revision: 1, threadIds: [event.threadId], instructions: 'Review the estimator.' };
  const waiting = store.commitAiTask(owner.principal, projectId, 'original-task', taskInput, owner.displayName).task;
  const { grant } = store.updateAiHostAccess(owner.principal, projectId, waiting.id, audience, true);
  const { token: projectToken, access: projectAccess } = store.changeProjectAiHostAccess(owner.principal, projectId, audience, {
    type: 'issue', grantId: null, scopeVersion: 0, taskIds: [waiting.id],
  });
  const liveService = await serveRestored(workspace, database, [owner, editor, viewer]);
  await liveService.host(grant.token);
  const projectHost = await liveService.host(projectToken);
  const claimProjectTask = await projectHost.callTool({ name: 'claim_review_task', arguments: { taskId: waiting.id } });
  assert.equal(claimProjectTask.structuredContent.baseRevision, 1);
  assert.equal(store.claimAiTask(audience, grant.token).claim.baseRevision, 1);
  const prepared = await projectHost.callTool({ name: 'read_review_source',
    arguments: { taskId: waiting.id, threadId: event.threadId, expectedRevision: 1 } });
  assert.deepEqual(prepared.structuredContent, {
    projectId, taskId: waiting.id, threadId: event.threadId, revision: 1, path: sourcePath, anchor: { from, to },
    excerpt: { from: 0, to: original.length, text: original },
  });
  const evidenceOrigins = [{ kind: 'source', threadId: event.threadId, grants: [{ kind: 'project', grantId: projectAccess.grantId }] }];
  const evidence = {
    recordId: 'original-evidence', label: 'Reviewed cell', assessment: 'direct',
    anchor: { path: sourcePath, from, to, fileDigest: createHash('sha256').update(original).digest('hex') },
    source: { kind: 'workbook', name: 'Estimator', revision: 'sha256:' + '7'.repeat(64), sheet: 'Runs', range: 'B2',
      sourceRows: 1, sourceColumns: 1, rows: [[{ cell: 'B2', value: '0017' }]] },
  };
  const share = { type: 'share', threadId: event.threadId, revision: 1, evidence };
  const { receipt: evidenceReceipt } = store.shareCloudTaskEvidence(owner.principal, projectId, waiting.id, 'original-evidence', share, owner.displayName);
  const { receipt: withdrawn } = store.shareCloudTaskEvidence(owner.principal, projectId, waiting.id, 'withdrawn-evidence',
    { ...share, evidence: { ...evidence, recordId: 'withdrawn-evidence' } }, owner.displayName);
  assert.equal(store.revokeCloudTaskEvidence(owner.principal, projectId, waiting.id, withdrawn.id), true);
  const evidenceRead = { ...evidenceReceipt, evidence };
  const hostEvidence = await projectHost.callTool({ name: 'read_review_evidence',
    arguments: { taskId: waiting.id, evidenceId: evidenceReceipt.id } });
  assert.deepEqual(hostEvidence.structuredContent, evidenceRead);
  const proposalInput = { operationId: 'original-proposal', baseRevision: 1, rationale: 'Clarify the estimator.',
    questions: ['Confirm the cohort.'], changes: [{ threadId: event.threadId, from, to, before, after }] };
  const { receipt: proposalReceipt } = store.submitAiTaskProposal(audience, grant.token, proposalInput);
  const decisionInput = { acceptedChangeIds: [1], expectedRevision: 1, roomEpoch: 'captured-room' };
  const { decision, publish } = store.decideAiTaskProposal(owner.principal, projectId, waiting.id, 'original-decision', decisionInput,
    owner.displayName, () => ({ doc, publish: ({ update }) => Y.applyUpdate(doc, update) }));
  publish();
  assert.equal(decision.revision, 2);
  const reviewed = store.readAiTaskProposal(viewer.principal, projectId, waiting.id);
  assert.deepEqual(reviewed.proposal.reportedHostClient, { name: 'FellowEra backup acceptance', version: '1' });
  assert.deepEqual(reviewed.proposal.evidenceOrigins, evidenceOrigins);
  assert.deepEqual(reviewed.proposal.submittingGrant, { kind: 'task', grantId: grant.grantId });
  assert.deepEqual(reviewed.proposal.preparedEvidence, {
    sourceReads: [{ threadId: event.threadId, revision: 1, path: sourcePath, fromLine: 1, toLine: 1, recordedAt: new Date(now()).toISOString() }],
    sourceReadSpans: [{ threadId: event.threadId, from: 0, to: original.length }],
  });
  const capturedHead = store.readHead(viewer.principal, { projectId });
  assert.equal(capturedHead.revision, 2);
  const link = store.createProjectShare(owner.principal, projectId, 'backup-share', { role: 'viewer', duration: '24h', password: '' });
  const guest = store.redeemProjectShare(null, { token: link.token, password: '' });
  assert.equal(store.readHead(guest, { projectId }).revision, 2);
  const authCounts = (path) => sqlite(path, (db) => ({
    revocationTokens: db.prepare('SELECT count(*) AS n FROM latex_account_revocation_tokens').get().n,
    sessions: db.prepare(`SELECT (SELECT count(*) FROM latex_account_sessions) +
      (SELECT count(*) FROM latex_project_share_sessions) AS n`).get().n,
    loginFlows: db.prepare(`SELECT (SELECT count(*) FROM latex_account_login_flows) +
      (SELECT count(*) FROM latex_account_email_challenges) AS n`).get().n,
    hostGrants: db.prepare(`SELECT (SELECT count(*) FROM latex_ai_task_hosts) +
      (SELECT count(*) FROM latex_ai_project_hosts) AS n`).get().n,
    invitations: db.prepare('SELECT count(*) AS n FROM latex_project_invitations WHERE revoked = 0').get().n,
    shareLinks: db.prepare('SELECT count(*) AS n FROM latex_project_share_links WHERE revoked = 0').get().n,
  }), { readOnly: true });
  const hostRows = (path) => sqlite(path, (db) => db.prepare(`SELECT
    (SELECT count(*) FROM latex_ai_task_hosts) AS taskGrants, (SELECT count(*) FROM latex_ai_project_hosts) AS projectGrants,
    (SELECT count(*) FROM latex_ai_project_host_tasks) AS projectScope,
    (SELECT count(*) FROM latex_ai_mcp_client_observations) AS observations`).get(), { readOnly: true });
  const originalHostRows = hostRows(database);
  assert.deepEqual({ ...originalHostRows }, { taskGrants: 1, projectGrants: 1, projectScope: 1, observations: 2 });
  const invalidated = authCounts(database);
  assert.equal(invalidated.sessions, 4);
  assert.equal(invalidated.loginFlows, 2);
  assert.equal(invalidated.hostGrants, 2);
  assert.equal(invalidated.invitations, 2);
  assert.equal(invalidated.shareLinks, 1);
  assert.ok(invalidated.revocationTokens > 0);

  assert.ok((await stat(database + '-wal')).size > 32);
  const baseOnly = file('bare-main.sqlite');
  await copyFile(database, baseOnly);
  assert.equal(sqlite(baseOnly, (db) => db.prepare('SELECT count(*) AS n FROM latex_projects').get().n, { readOnly: true }), 0);
  const beforeCreate = await readdir(directory);
  const earliest = Date.now();
  const createStarted = performance.now();
  const backup = accepted(await run('create', database, archive), 'create');
  const createMs = performance.now() - createStarted;
  assert.ok(Date.parse(backup.capture.from) >= earliest);
  assert.ok(Date.parse(backup.capture.through) <= Date.now());
  assert.deepEqual(backup.archive, await fileReceipt(archive));
  assert.deepEqual((await readdir(directory)).sort(), [...beforeCreate, 'paper.backup'].sort());
  const encrypted = await readFile(archive);
  for (const plaintext of ['SQLite format 3', 'Committed WAL-only manuscript.', 'Private source review.', 'backup-owner',
    editor.verifiedEmail, pendingInvite.token, link.token, guest.token]) {
    assert.equal(encrypted.includes(plaintext), false);
  }
  assert.equal(sessions.principal(owner.token).accountId, owner.principal.accountId);
  assert.equal(store.readAiTaskStatus(audience, grant.token).status, 'reviewed');
  projectMaps(doc).files.get(sourcePath).insert(0, 'Saved after the archive. ');
  const later = store.commitSnapshot(owner.principal, { projectId, operationId: 'later-save', expectedRevision: 2,
    payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
  assert.equal(later.headRevision, 3);

  const beforeRestore = await readdir(directory);
  const restoreStarted = performance.now();
  const restoredReceipt = accepted(await run('restore', archive, restored), 'restore');
  const restoreMs = performance.now() - restoreStarted;
  assert.deepEqual(restoredReceipt.capture, backup.capture);
  assert.deepEqual(restoredReceipt.archive, backup.archive);
  assert.deepEqual(restoredReceipt.database, await fileReceipt(restored));
  assert.deepEqual(restoredReceipt.invalidated, invalidated);
  assert.deepEqual((await readdir(directory)).sort(), [...beforeRestore, 'restored.sqlite'].sort());
  assert.deepEqual(authCounts(restored), { sessions: 0, loginFlows: 0, revocationTokens: 0, hostGrants: 0, invitations: 0, shareLinks: 0 });
  assert.deepEqual({ ...hostRows(restored) }, { taskGrants: 0, projectGrants: 0, projectScope: 0, observations: 0 });
  assert.deepEqual(hostRows(database), originalHostRows);
  assert.equal(sqlite(restored, (db) => db.prepare('SELECT count(*) AS n FROM latex_account_session_emails').get().n, { readOnly: true }), 0);
  assert.deepEqual(authCounts(database), invalidated);
  assert.equal(sqlite(restored, (db) => db.prepare('SELECT owner_id FROM latex_projects WHERE id = ?').get(projectId).owner_id,
    { readOnly: true }), owner.principal.accountId);

  const service = await serveRestored(workspace, restored, [owner, editor, viewer]);
  const oldSession = { Cookie: `${sessionCookie}=${owner.token}` };
  assert.deepEqual(await (await service.request(`${auth}/session`, { headers: oldSession })).json(), { signedIn: false });
  assert.equal((await service.request(project + '/snapshot', { headers: oldSession })).status, 401);
  assert.equal((await service.request(project + '/snapshot', { headers: { Cookie: '__Host-fellowera-project=' + guest.token } })).status, 401);
  const rejoin = await service.request('/api/latex/project-access/redeem', { method: 'POST',
    headers: { Origin: siteOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: link.token, password: '' }) });
  assert.equal(rejoin.status, 410);
  const oldCallback = await service.callback(`${loginCookie}=${oldFlow.token}`, oldFlow.state, owner.subject);
  assert.equal(oldCallback.status, 400);
  assert.deepEqual(service.exchanges, []);
  await assert.rejects(service.host(grant.token), { code: 401 });
  await assert.rejects(service.host(projectToken), { code: 401 });

  const [ownerHeaders, editorHeaders, viewerHeaders] = await Promise.all([owner, editor, viewer].map((account) => service.login(account)));
  const listedInvites = await service.request(project + '/invitations', { headers: ownerHeaders });
  assert.equal(listedInvites.status, 200);
  assert.deepEqual(await listedInvites.json(), { invitations: [], emailDeliveryEnabled: false });
  for (const [invitation, headers] of [[pendingInvite, editorHeaders], [priorInvite, viewerHeaders]]) {
    const result = await service.request('/api/latex/invitations/accept', { method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: invitation.token }) });
    assert.equal(result.status, 410);
    assert.deepEqual(await result.json(), { error: 'invite-unavailable' });
  }
  for (const [account, headers, role] of [[owner, ownerHeaders, 'owner'], [editor, editorHeaders, 'editor'], [viewer, viewerHeaders, 'viewer']]) {
    const membership = await service.request(project + '/membership', { headers });
    assert.equal(membership.status, 200);
    assert.deepEqual(await membership.json(), { id: accountProjectMemberId(projectId, account.principal.accountId), role, displayName: account.displayName });
  }
  const read = await service.request(project + '/snapshot', { headers: viewerHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('x-strata-project-revision'), '2');
  const bytes = new Uint8Array(await read.arrayBuffer());
  assert.deepEqual(bytes, capturedHead.snapshot.payload);
  const replica = new Y.Doc();
  cleanup.push(() => replica.destroy());
  Y.applyUpdate(replica, bytes);
  assert.deepEqual(snapshot(replica).files, { ...files, [sourcePath]: original.replace(before, after) });

  const restoredReview = await service.request(`${project}/review?after=0`, { headers: viewerHeaders });
  assert.deepEqual(await restoredReview.json(), { ...review, aiAccessSupported: true,
    viewerMemberId: accountProjectMemberId(projectId, viewer.principal.accountId) });
  const reviewTask = await service.request(`${project}/ai-tasks?taskId=1`, { headers: viewerHeaders });
  assert.equal(reviewTask.status, 200);
  const { tasks: [restoredTask] } = await reviewTask.json();
  assert.equal(restoredTask.status, 'reviewed');
  assert.deepEqual(restoredTask.evidenceOrigins, evidenceOrigins);
  assert.equal(restoredTask.hostAccessGrantId, undefined);
  const readProposal = await service.request(task + '/proposal', { headers: viewerHeaders });
  assert.deepEqual(await readProposal.json(), reviewed);
  const savedEvidence = await service.request(task + '/shared-evidence/' + evidenceReceipt.id, { headers: viewerHeaders });
  assert.equal(savedEvidence.status, 200);
  assert.deepEqual(await savedEvidence.json(), evidenceRead);
  const withdrawnEvidence = await service.request(task + '/shared-evidence/' + withdrawn.id, { headers: viewerHeaders });
  assert.equal(withdrawnEvidence.status, 404);
  const readCheckpoint = await service.request(`${project}/checkpoints/original-checkpoint`, { headers: ownerHeaders });
  assert.deepEqual(await readCheckpoint.json(), { type: 'checkpoint-result', version: 1, operationId: 'original-checkpoint', status: 200, ...checkpoint });

  async function post(path, operation, input, headers) {
    return service.request(path, { method: 'POST', body: JSON.stringify(input),
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': operation } });
  }
  const replayComment = await post(project + '/review', 'original-comment', comment, editorHeaders);
  assert.equal(replayComment.status, 200);
  assert.deepEqual(await replayComment.json(), review.events[0]);
  const replayTask = await post(project + '/ai-tasks', 'original-task', taskInput, ownerHeaders);
  assert.equal(replayTask.status, 200);
  assert.deepEqual(await replayTask.json(), { task: waiting });
  const replayDecision = await post(task + '/proposal', 'original-decision', decisionInput, ownerHeaders);
  assert.equal(replayDecision.status, 200);
  const originalDecisionPayload = JSON.parse(JSON.stringify({ decision }));
  assert.deepEqual(await replayDecision.json(), originalDecisionPayload);

  const newGrant = await post(task + '/host-access', 'unused', { type: 'issue' }, ownerHeaders);
  assert.equal(newGrant.status, 201);
  const { token, grantId: newGrantId } = await newGrant.json();
  assert.notEqual(token, grant.token);
  assert.notEqual(newGrantId, grant.grantId);
  const external = await service.host(token);
  const call = (name, args = {}) => external.callTool({ name, arguments: args });
  const claim = await call('claim_review_task');
  assert.equal(claim.structuredContent.baseRevision, 2);
  assert.deepEqual((await call('submit_review_proposal', proposalInput)).structuredContent, proposalReceipt);
  const replayedProposal = await service.request(task + '/proposal', { headers: viewerHeaders });
  assert.deepEqual(await replayedProposal.json(), reviewed);
  const status = (await call('read_review_task_status')).structuredContent;
  assert.equal(status.status, 'reviewed');
  assert.equal(status.currentRevision, 2);
  assert.equal(status.decision.snapshotId, decision.snapshotId);
  t.diagnostic(JSON.stringify({ archiveBytes: backup.archive.bytes, restoredBytes: restoredReceipt.database.bytes,
    captureMs: Date.parse(backup.capture.through) - Date.parse(backup.capture.from), createMs: Math.round(createMs),
    restoreMs: Math.round(restoreMs), restoreAndReadbackMs: Math.round(performance.now() - restoreStarted) }));
});

test('restoring grants-only and OAuth-enabled backups retires previous application access', options, async (t) => {
  const { file, run, cleanup } = await fixture(t);
  const database = file('source.sqlite');
  const sessions = openLatexAccountSessions(database, now);
  cleanup.push(() => sessions.close());
  const clientId = 'archive-review-client';
  const callback = 'https://client.example.test/return';
  const config = { resource: audience, clientIds: [clientId] };
  const grantStore = openLatexCloudStore(database, { now, mcpOAuthGrants: config });
  cleanup.push(() => grantStore.close());
  const owner = identity(sessions, 'application-owner', 'Author');
  sqlite(database, db => db.prepare('INSERT INTO latex_projects(id, owner_id) VALUES(?, ?)').run(projectId, owner.principal.accountId));
  const document = new Y.Doc();
  const quote = 'A saved reading.';
  try {
    putProject(document, { title: 'Application restore', main: 'paper.tex', files: { 'paper.tex': quote } });
    grantStore.commitSnapshot(owner.principal, { projectId, operationId: 'saved', expectedRevision: 0,
      payload: Y.encodeStateAsUpdate(document), format: 'yjs-v1', requireHeadCoverage: true });
  } finally { document.destroy(); }
  const { event } = grantStore.commitReviewAction(owner.principal, projectId, 'note', { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: 'paper.tex', from: 0, to: quote.length, quote }, body: 'Check this reading.' }, owner.displayName);
  const { task: waiting } = grantStore.commitAiTask(owner.principal, projectId, 'task', { type: 'create', revision: 1,
    threadIds: [event.threadId], instructions: 'Review the saved reading.' }, owner.displayName);
  const checkpointOwner = accountCheckpointOwner(owner.token, owner.principal);
  const appGrant = grantStore.mcpOAuthGrants.approve({
    requestId: randomBytes(32).toString('base64url'), requestExpiresAt: now() + 60_000, checkpointOwner,
    clientId, projectId, taskIds: [waiting.id],
  }, () => ({ ...sessions.principal(owner.token), checkpointOwner }));
  assert.deepEqual(appGrant.taskIds, [waiting.id]);

  async function recoverWithApplications(label, grantCount) {
    const archive = file(label + '.backup');
    const target = file(label + '.sqlite');
    accepted(await run('create', database, archive), 'create');
    const result = accepted(await run('restore', archive, target), 'restore');
    assert.equal(result.invalidated.hostGrants, grantCount);
    return target;
  }
  const grantsOnly = await recoverWithApplications('grants-only', 1);
  const rows = (path, table) => sqlite(path, (db) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, { readOnly: true });
  assert.equal(rows(grantsOnly, 'latex_mcp_oauth_grants'), 0);
  assert.equal(rows(grantsOnly, 'latex_mcp_oauth_granted_tasks'), 0);

  const settings = { now, mcpOAuthGrants: { ...config, clientRedirects: [{ clientId, redirectUris: [callback] }] } };
  const applicationStore = openLatexCloudStore(database, settings);
  cleanup.push(() => applicationStore.close());
  const application = applicationStore.mcpOAuthGrants.authorization;
  const codeVerifier = randomBytes(32).toString('base64url');
  const begin = () => application.start({ clientId, redirectUri: callback, resource: audience, scope: 'review:task-list',
    responseType: 'code', codeChallengeMethod: 'S256', codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') });
  const { requestId } = begin();
  const { confirmation } = application.open(requestId, owner.token, { projectId, taskIds: [waiting.id] });
  const { code } = application.decide(requestId, owner.token, { confirmation, decision: 'approve', taskIds: [waiting.id] });
  const { access_token: appToken } = application.exchange({ clientId, redirectUri: callback, resource: audience, code, codeVerifier });
  const pending = begin();
  assert.deepEqual(application.authenticate(appToken, audience).taskIds, [waiting.id]);
  const withCodes = await recoverWithApplications('authorized-application', 2);
  const restoredAppStore = openLatexCloudStore(withCodes, settings);
  try {
    const afterRestore = restoredAppStore.mcpOAuthGrants.authorization;
    assert.equal(afterRestore.authenticate(appToken, audience), null);
    assert.throws(() => afterRestore.open(pending.requestId, owner.token), { code: 'mcp-authorization-unavailable' });
    for (const table of ['latex_mcp_oauth_intents', 'latex_mcp_oauth_grants', 'latex_mcp_oauth_granted_tasks',
      'latex_mcp_oauth_codes', 'latex_mcp_oauth_tokens']) {
      assert.equal(rows(withCodes, table), 0);
    }
    assert.deepEqual(application.authenticate(appToken, audience).taskIds, [waiting.id]);
  } finally { restoredAppStore.close(); }
});

test('restores password credentials with their account while expiring password challenges and sessions', options, async (t) => {
  const { file, run, cleanup } = await fixture(t);
  const database = file('password-live.sqlite');
  const archive = file('password.backup');
  const restored = file('password-restored.sqlite');
  emptyAccountDatabase(database);
  let time = now();
  const sessions = openLatexAccountSessions(database, () => time);
  cleanup.push(() => sessions.close());
  const email = 'backup-password@fixture.invalid';
  const password = 'local fixture backup password';
  const registration = sessions.startEmail({ email, purpose: 'register-password' });
  const { token } = sessions.verifyEmail({ emailToken: registration.token, code: registration.code, purpose: 'register-password',
    credential: await hashAccountPassword(password) });
  const { accountId } = sessions.principal(token);
  assert.ok(accountId);
  time += 60_000;
  const pending = sessions.startEmail({ email, purpose: 'reset-password' });
  assert.ok(pending.token);
  accepted(await run('create', database, archive), 'create');
  const receipt = accepted(await run('restore', archive, restored), 'restore');
  assert.equal(receipt.invalidated.sessions, 1);
  assert.equal(receipt.invalidated.loginFlows, 1);
  const restoredSessions = openLatexAccountSessions(restored, () => time);
  cleanup.push(() => restoredSessions.close());
  assert.equal(restoredSessions.principal(token), null);
  assert.equal(restoredSessions.emailStatus(undefined, pending.token), null);
  const { credential } = restoredSessions.reservePasswordAttempt(email);
  assert.equal(credential.accountId, accountId);
  assert.equal(await verifyAccountPassword(password, credential), true);
  assert.deepEqual(restoredSessions.principal(restoredSessions.signInPassword({ email, credential })), { accountId });
  assert.ok(sessions.emailStatus(undefined, pending.token));
});

test('creation keeps writer headroom and the last good archive when space disappears', options, async t => {
  const { directory, file, run } = await fixture(t);
  const database = file('paper.sqlite');
  const archive = file('new.backup');
  const previous = file('last.backup');
  const keyFile = file('backup.key');
  emptyAccountDatabase(database);
  accepted(await run('create', database, previous), 'create');
  const receipt = await fileReceipt(previous);
  const create = () => createLatexAccountBackup({ database, archive, keyFile });
  const before = await fileReceipt(database);
  const existing = (await readdir(directory)).sort();
  const blocks = Math.ceil(before.bytes / 4096);
  let observations = 0;
  let available = () => blocks;
  t.mock.method(filesystem, 'statfs', async path => {
    assert.equal(path.startsWith(directory + '/'), true);
    observations++;
    return { bsize: 4096n, bavail: BigInt(available()), bfree: BigInt(blocks * 100) };
  });
  // First the snapshot itself cannot fit. Then another writer consumes the
  // remaining scratch space between the online copy and archive encoding.
  for (const sample of [() => blocks, () => observations === 1 ? blocks * 4 : 1]) {
    available = sample;
    observations = 0;
    await assert.rejects(create(), { code: 'backup-create-space-unavailable' });
    assert.deepEqual(await fileReceipt(database), before);
    assert.deepEqual(await fileReceipt(previous), receipt);
    assert.deepEqual((await readdir(directory)).sort(), existing);
  }
  // A compressible database can fit without space for two uncompressed copies.
  available = () => Math.ceil(blocks * 1.6);
  const result = await create();
  assert.deepEqual(result.archive, await fileReceipt(archive));
  assert.deepEqual(await fileReceipt(previous), receipt);
  accepted(await run('verify', archive), 'verify');
});

test('backup authentication and service database checks reject damaged, unrelated, or mismatched inputs without output', options, async (t) => {
  const { cleanup, file, directory, key, run } = await fixture(t);
  const good = file('valid.sqlite');
  emptyAccountDatabase(good);
  const archive = file('valid.backup');
  accepted(await run('create', good, archive), 'create');
  const wrongKey = file('wrong.key');
  const different = Buffer.from(key);
  different[0] ^= 1;
  await writeFile(wrongKey, different, { mode: 0o600 });
  const shortKey = file('short.key');
  await writeFile(shortKey, key.subarray(0, 31), { mode: 0o600 });
  const damaged = file('damaged.backup');
  const cipher = await readFile(archive);
  cipher[Math.floor(cipher.length / 2)] ^= 1;
  await writeFile(damaged, cipher);
  const invalidEnvelope = file('arbitrary.backup');
  await writeFile(invalidEnvelope, 'This file is not a backup envelope.');

  const unrelated = file('unrelated.sqlite');
  sqlite(unrelated, (db) => db.exec("CREATE TABLE independent(value); INSERT INTO independent VALUES ('keep me');"));
  const unrelatedBytes = await readFile(unrelated);
  const invalidDatabase = file('corrupt.sqlite');
  await writeFile(invalidDatabase, 'This file is not a database.');
  const danglingHead = file('dangling-head.sqlite');
  emptyAccountDatabase(danglingHead);
  const dangling = new DatabaseSync(danglingHead);
  cleanup.push(() => dangling.close());
  dangling.exec("INSERT INTO latex_projects(id, owner_id, revision, head_snapshot_id) VALUES ('dangling', 'test-owner', 1, 'missing-snapshot');");

  const before = (await readdir(directory)).sort();
  refused(await run('create', good, file('short-key.backup'), shortKey), 'backup-key-invalid');
  refused(await run('restore', archive, file('invalid-key.sqlite'), shortKey), 'backup-key-invalid');
  refused(await run('restore', archive, file('wrong-key.sqlite'), wrongKey), 'backup-archive-authentication');
  refused(await run('restore', damaged, file('damaged.sqlite')), 'backup-archive-authentication');
  refused(await run('restore', invalidEnvelope, file('arbitrary.sqlite')), 'backup-archive-invalid');
  refused(await run('verify', archive, undefined, wrongKey), 'backup-archive-authentication');
  refused(await run('verify', damaged), 'backup-archive-authentication');
  refused(await run('verify', invalidEnvelope), 'backup-archive-invalid');
  for (const database of [unrelated, invalidDatabase, danglingHead]) {
    refused(await run('create', database, file('invalid-database.backup')), 'backup-database-invalid');
  }
  assert.deepEqual(await readFile(unrelated), unrelatedBytes);
  assert.deepEqual((await readdir(directory)).sort(), before);
});

test('verify and restore can enforce the create receipt for a downloaded archive', options, async (t) => {
  const { directory, file, run } = await fixture(t);
  const source = file('source.sqlite');
  emptyAccountDatabase(source);
  const owner = { accountId: 'archive-receipt-owner' };
  sqlite(source, (db) => db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, owner.accountId));
  const store = openLatexCloudStore(source, { now });
  const doc = new Y.Doc();
  const main = 'paper.tex';
  const attachment = 'figure.bin';
  const latestAttachment = new Uint8Array(randomBytes(32 * 1024));
  const earlier = file('earlier.backup');
  const selected = file('selected.backup');
  const other = file('other-valid.backup');
  let chosen;
  try {
    putProject(doc, { title: 'Receipt fixture', main, files: { [main]: 'Earlier saved source.\n' } });
    const save = (operationId, expectedRevision) => store.commitSnapshot(owner, { projectId, operationId,
      expectedRevision, payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    save('earlier', 0);
    const old = accepted(await run('create', source, earlier), 'create');
    projectMaps(doc).files.set(attachment, latestAttachment);
    save('selected', 1);
    chosen = accepted(await run('create', source, selected), 'create');
    const equivalentCapture = accepted(await run('create', source, other), 'create');
    assert.notEqual(old.archive.bytes, chosen.archive.bytes);
    assert.equal(equivalentCapture.archive.bytes, chosen.archive.bytes);
    assert.notEqual(equivalentCapture.archive.sha256, chosen.archive.sha256);
  } finally { doc.destroy(); store.close(); }

  const downloaded = file('latest-download.backup');
  const target = file('recovered.sqlite');
  const receipt = file('archive-receipt.json');
  const receiptArgs = ['--archive-receipt', receipt];
  await copyFile(selected, downloaded);
  await writeFile(receipt, JSON.stringify(chosen));
  const before = (await readdir(directory)).sort();
  refused(await run('create', source, file('unexpected.backup'), undefined, ...receiptArgs), 'backup-input');
  refused(await run('verify', downloaded, undefined, undefined, '--database', target), 'backup-input');
  for (const incorrect of [earlier, other]) {
    refused(await run('restore', incorrect, target, undefined, ...receiptArgs), 'backup-archive-mismatch');
    refused(await run('verify', incorrect, undefined, undefined, ...receiptArgs), 'backup-archive-mismatch');
    assert.deepEqual((await readdir(directory)).sort(), before);
  }
  const verified = accepted(await run('verify', downloaded, undefined, undefined, ...receiptArgs), 'verify');
  assert.deepEqual(verified.archive, { ...chosen.archive, path: downloaded });
  assert.deepEqual(verified.archive, await fileReceipt(downloaded));
  assert.deepEqual(verified.capture, chosen.capture);
  assert.equal(verified.database, undefined);
  assert.equal(verified.invalidated, undefined);
  assert.deepEqual((await readdir(directory)).sort(), before);
  const recovered = accepted(await run('restore', downloaded, target, undefined, ...receiptArgs), 'restore');
  assert.deepEqual(recovered.archive, { ...chosen.archive, path: downloaded });
  assert.deepEqual(recovered.capture, chosen.capture);
  const restored = openLatexCloudStore(target, { now });
  const replica = new Y.Doc();
  try {
    const head = restored.readHead(owner, { projectId });
    assert.equal(head.revision, 2);
    Y.applyUpdate(replica, head.snapshot.payload);
    assert.deepEqual(snapshot(replica).files[attachment], latestAttachment);
  } finally { replica.destroy(); restored.close(); }
  await writeFile(receipt, JSON.stringify(recovered));
  refused(await run('restore', downloaded, file('unexpected.sqlite'), undefined, ...receiptArgs), 'backup-archive-receipt-invalid');
});

test('trusted recovery limits bound the archive and staged output without leaving a restore target', options, async t => {
  const { file } = await fixture(t);
  const database = file('source.sqlite');
  const keyFile = file('backup.key');
  const archive = file('source.backup');
  const target = file('recovered.sqlite');
  const archiveSetting = 'FELLOWERA_LATEX_RECOVERY_ARCHIVE_BYTES';
  const databaseSetting = 'FELLOWERA_LATEX_RECOVERY_DATABASE_BYTES';
  for (const name of [archiveSetting, databaseSetting]) {
    const prior = process.env[name];
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  emptyAccountDatabase(database);
  const captured = await createLatexAccountBackup({ database, archive, keyFile });
  const source = { archive, keyFile };
  process.env[archiveSetting] = String(captured.archive.bytes - 1);
  await assert.rejects(verifyLatexAccountBackup(source), { code: 'backup-archive-too-large' });
  process.env[archiveSetting] = String(captured.archive.bytes);
  process.env[databaseSetting] = String((await stat(database)).size - 1);
  await assert.rejects(restoreLatexAccountBackup({ ...source, database: target }), { code: 'backup-database-too-large' });
  await assert.rejects(stat(target), { code: 'ENOENT' });
  process.env[databaseSetting] = '1MiB';
  await assert.rejects(verifyLatexAccountBackup(source), { code: 'backup-recovery-limit-invalid' });

  process.env[databaseSetting] = String(2 ** 31);
  const recovered = await restoreLatexAccountBackup({ ...source, database: target });
  assert.equal(recovered.archive.sha256, captured.archive.sha256);
  assert.deepEqual(await fileReceipt(target), recovered.database);
  assert.equal((await readdir(file('.'))).some(name => name.startsWith('.fellowera-backup-')), false);
});

test('whole-database recovery covers a legacy opaque save larger than the old per-row ceiling', options, async t => {
  const { file } = await fixture(t);
  const database = file('legacy.sqlite');
  const keyFile = file('backup.key');
  const archive = file('legacy.backup');
  const setting = 'FELLOWERA_LATEX_RECOVERY_ROW_BYTES';
  const prior = process.env[setting];
  t.after(() => { if (prior === undefined) delete process.env[setting]; else process.env[setting] = prior; });
  delete process.env[setting];

  const sessions = openLatexAccountSessions(database, now);
  const store = openLatexCloudStore(database, { now });
  const doc = new Y.Doc();
  const opaqueBytes = 33 * 1024 * 1024;
  const opaque = Buffer.alloc(opaqueBytes, 0x5a);
  try {
    const { principal } = identity(sessions, 'legacy-owner', 'Legacy author', 'owner@example.test');
    const title = 'Legacy manuscript';
    putProject(doc, { title, main: 'paper.tex', files: { 'paper.tex': 'Previously saved manuscript.' } });
    store.provisionProject({ projectId, ownerId: principal.accountId, title, members: [], payload: Y.encodeStateAsUpdate(doc) });
    store.commitSnapshot(principal, { projectId, operationId: 'legacy-binary-save', expectedRevision: 1, payload: opaque });
  } finally { doc.destroy(); store.close(); sessions.close(); }

  const coverage = sqlite(database, db => {
    db.exec('BEGIN');
    return readLatexAccountDatabaseCoverage(db);
  }, { readOnly: true });
  assert.equal(coverage.status, 'covered');
  assert(coverage.bytes >= opaqueBytes);
  const captured = await createLatexAccountBackup({ database, archive, keyFile });
  const check = () => inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive: captured.archive },
    readLatexAccountDatabaseCoverage);
  assert.deepEqual((await check()).observation, coverage);
  process.env[setting] = String(32 * 1024 * 1024);
  assert.deepEqual((await check()).observation, { status: 'held', reason: 'coverage-limit' });
});

test('rejects orphaned saved source and preserves empty projects and legacy deletion history', options, async (t) => {
  const { directory, file, key, run } = await fixture(t);
  const source = file('source.sqlite');
  const owner = { accountId: 'head-owner' };
  const emptyProject = 'empty-paper';
  const releasedProject = 'released-paper';
  emptyAccountDatabase(source);
  sqlite(source, (db) => db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?), (?, ?), (?, ?)')
    .run(projectId, owner.accountId, emptyProject, owner.accountId, releasedProject, owner.accountId));
  const doc = new Y.Doc();
  const store = openLatexCloudStore(source, { now });
  let payload;
  try {
    putProject(doc, { main: 'paper.tex', files: { 'paper.tex': 'Confirmed source remains recoverable.\n' } });
    payload = Y.encodeStateAsUpdate(doc);
    store.commitSnapshot(owner, { projectId, operationId: 'first-head', expectedRevision: 0, payload, format: 'yjs-v1' });
    const released = store.commitSnapshot(owner, { projectId: releasedProject, operationId: 'first-released',
      expectedRevision: 0, payload, format: 'yjs-v1' });
    assert.equal(store.deleteSnapshot(owner, released), true);
    projectMaps(doc).files.get('paper.tex').insert(0, '% Later version\n');
    const newer = store.commitSnapshot(owner, { projectId, operationId: 'second-head', expectedRevision: 1,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1' });
    assert.equal(store.deleteSnapshot(owner, newer), true);
  } finally { doc.destroy(); store.close(); }

  const goodArchive = file('good.backup');
  const restored = file('recovered.sqlite');
  accepted(await run('create', source, goodArchive), 'create');
  accepted(await run('verify', goodArchive), 'verify');
  accepted(await run('restore', goodArchive, restored), 'restore');
  const recovered = openLatexCloudStore(restored, { now });
  try {
    const confirmed = recovered.readHead(owner, { projectId });
    assert.equal(confirmed.revision, 3);
    assert.equal(confirmed.snapshot.snapshotRevision, 1);
    assert.deepEqual(Buffer.from(confirmed.snapshot.payload), Buffer.from(payload));
    assert.deepEqual(recovered.readHead(owner, { projectId: emptyProject }), { revision: 0, snapshot: null });
    assert.deepEqual(recovered.readHead(owner, { projectId: releasedProject }), { revision: 2, snapshot: null });
  } finally { recovered.close(); }

  const damaged = file('missing-confirmed-head.sqlite');
  const oldArchive = file('missing-confirmed-head.backup');
  await copyFile(source, damaged);
  sqlite(damaged, (db) => {
    db.exec('PRAGMA journal_mode = DELETE');
    db.prepare('UPDATE latex_projects SET head_snapshot_id = NULL WHERE id = ?').run(projectId);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
  await sealDatabase(damaged, oldArchive, key);
  const initial = (await readdir(directory)).sort();
  const original = await fileReceipt(damaged);
  refused(await run('create', damaged, file('blocked.backup')), 'backup-database-invalid');
  refused(await run('verify', oldArchive), 'backup-database-invalid');
  refused(await run('restore', oldArchive, file('blocked.sqlite')), 'backup-database-invalid');
  assert.deepEqual((await readdir(directory)).sort(), initial);
  assert.deepEqual(await fileReceipt(damaged), original);
});

test('backups require the newest retained head and a logical revision covering released saves', options, async t => {
  const { directory, file, key } = await fixture(t);
  const source = file('versions.sqlite');
  const keyFile = file('backup.key');
  const owner = { accountId: 'version-owner' };
  const released = 'released-only';
  emptyAccountDatabase(source);
  sqlite(source, db => db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?), (?, ?)')
    .run(projectId, owner.accountId, released, owner.accountId));
  const store = openLatexCloudStore(source, { now });
  const save = (projectId, expectedRevision) => store.commitSnapshot(owner, {
    projectId, expectedRevision, operationId: 'save-' + expectedRevision, payload: Buffer.from('Source ' + (expectedRevision + 1)),
  });
  let first;
  try {
    first = save(projectId, 0);
    save(projectId, 1);
    assert.equal(store.deleteSnapshot(owner, save(projectId, 2)), true);
    assert.equal(store.deleteSnapshot(owner, save(released, 0)), true);
  } finally { store.close(); }

  const valid = { archive: file('versions.backup'), keyFile };
  await createLatexAccountBackup({ database: source, ...valid });
  await verifyLatexAccountBackup(valid);
  const restored = file('versions-restored.sqlite');
  await restoreLatexAccountBackup({ database: restored, ...valid });
  const reader = openLatexCloudStore(restored, { now });
  try {
    const head = reader.readHead(owner, { projectId });
    assert.equal(head.revision, 4);
    assert.equal(head.snapshot.snapshotRevision, 2);
    assert.deepEqual(Buffer.from(head.snapshot.payload), Buffer.from('Source 2'));
    assert.deepEqual(reader.readHead(owner, { projectId: released }), { revision: 2, snapshot: null });
  } finally { reader.close(); }

  for (const [label, project, revision, head] of [
    ['older-retained', projectId, 4, first.snapshotId],
    ['reused-receipt', projectId, 2],
    ['empty-with-receipt', released, 0],
  ]) {
    const database = file(label + '.sqlite');
    const previous = { archive: file(label + '.backup'), keyFile };
    await copyFile(source, database);
    sqlite(database, db => {
      db.exec('PRAGMA journal_mode = DELETE');
      db.prepare('UPDATE latex_projects SET revision = ?, head_snapshot_id = coalesce(?, head_snapshot_id) WHERE id = ?')
        .run(revision, head ?? null, project);
      assert.equal(db.prepare('PRAGMA integrity_check(1)').get().integrity_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
    await sealDatabase(database, previous.archive, key);
    const initial = (await readdir(directory)).sort();
    const invalid = { code: 'backup-database-invalid' };
    await assert.rejects(createLatexAccountBackup({ database, archive: file('blocked.backup'), keyFile }), invalid, label);
    await assert.rejects(verifyLatexAccountBackup(previous), invalid, label);
    await assert.rejects(restoreLatexAccountBackup({ database: file('blocked.sqlite'), ...previous }), invalid, label);
    assert.deepEqual((await readdir(directory)).sort(), initial);
  }
});

test('rechecks the logical revision for waiting object reads after restoring a rewound project', options, async (t) => {
  const workspace = await fixture(t);
  const { file, run, cleanup } = workspace;
  const database = file('rewound.sqlite');
  const restored = file('restored-rewind.sqlite');
  const archive = file('rewound.backup');
  const store = openLatexCloudStore(database, { now });
  const sessions = openLatexAccountSessions(database, now);
  const doc = new Y.Doc();
  cleanup.push(() => store.close(), () => sessions.close(), () => doc.destroy());
  const owner = identity(sessions, 'rewind-owner', 'Rewind Author');
  const viewer = identity(sessions, 'rewind-viewer', 'Rewind Viewer');
  sqlite(database, (db) => {
    db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, owner.principal.accountId);
    db.prepare("INSERT INTO latex_project_members VALUES (?, ?, 'viewer')").run(projectId, viewer.principal.accountId);
  });

  putProject(doc, { main: 'paper.tex', files: { 'paper.tex': 'Source before rewind.\n', 'figure.bin': Uint8Array.of(0, 255, 4) } });
  const first = Buffer.from(Y.encodeStateAsUpdate(doc));
  const original = store.commitSnapshot(owner.principal, {
    projectId, operationId: 'rewind-first', expectedRevision: 0, payload: first, format: 'yjs-v1',
  });
  projectMaps(doc).files.get('paper.tex').insert(0, '% Later save\n');
  const edited = Y.encodeStateAsUpdate(doc);
  const second = store.commitSnapshot(owner.principal, {
    projectId, operationId: 'rewind-second', expectedRevision: 1, payload: edited, format: 'yjs-v1',
  });
  assert.equal(store.deleteSnapshot(owner.principal, second), true);
  assert.equal(store.readHead(owner.principal, { projectId }).revision, 3);
  accepted(await run('create', database, archive), 'create');
  accepted(await run('restore', archive, restored), 'restore');

  const opened = Promise.withResolvers();
  const freshSelected = Promise.withResolvers();
  const release = Promise.withResolvers();
  let selections = 0;
  let reads = 0;
  const live = await serveRestored(workspace, restored, [viewer], {
    locate(head) {
      assert.equal(head.snapshotId, original.snapshotId);
      assert.equal(head.snapshotRevision, 1);
      if (++selections === 2) freshSelected.resolve();
      return original.snapshotId;
    },
    async open(objectId) {
      assert.equal(objectId, original.snapshotId);
      reads++;
      opened.resolve();
      await release.promise;
      return [first];
    },
  });
  const writer = openLatexCloudStore(restored, { now });
  cleanup.push(() => writer.close());
  const snapshotPath = project + '/snapshot';
  const oldSession = await live.request(snapshotPath, { headers: { Origin: siteOrigin, Cookie: sessionCookie + '=' + viewer.token } });
  assert.equal(oldSession.status, 401);
  assert.equal(selections, 0);
  const headers = await live.login(viewer);
  const read = (revision) => live.request(snapshotPath, {
    headers: { ...headers, 'X-Strata-Expected-Revision': String(revision) },
    signal: AbortSignal.timeout(6_000),
  });
  const stale = read(3);
  try {
    await Promise.race([opened.promise, stale.then(() => assert.fail('The original object was not opened.'))]);
    const next = writer.commitSnapshot(owner.principal, {
      projectId, operationId: 'rewind-after-restore', expectedRevision: 3, payload: edited, format: 'yjs-v1',
    });
    assert.equal(writer.deleteSnapshot(owner.principal, next), true);
    const fresh = read(5);
    await Promise.race([freshSelected.promise, fresh.then(() => assert.fail('The newer revision did not join the pending read.'))]);
    assert.equal(reads, 1);
    release.resolve();
    const [earlier, current] = await Promise.all([stale, fresh]);
    assert.equal(earlier.status, 409);
    assert.equal(earlier.headers.get('X-Strata-Project-Revision'), '5');
    assert.equal(earlier.headers.get('Content-Disposition'), null);
    assert.deepEqual(await earlier.json(), { error: 'revision-conflict' });
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('X-Strata-Project-Revision'), '5');
    assert.equal(current.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await current.arrayBuffer()), first);
    assert.equal(reads, 1);
  } finally { release.resolve(); }
});

test('backup and restore verify retained snapshot and working draft bytes without requiring released payloads', options, async (t) => {
  const { directory, file, key, run } = await fixture(t);
  const source = file('intact.sqlite');
  emptyAccountDatabase(source);
  const owner = { accountId: 'payload-owner' };
  const viewer = { accountId: 'payload-viewer' };
  sqlite(source, (db) => {
    db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, owner.accountId);
    db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)').run(projectId, viewer.accountId, 'viewer');
  });
  const store = openLatexCloudStore(source, { now });
  const doc = new Y.Doc();
  const snapshots = [];
  const attachment = 'figures/shared.bin';
  const confirmedFile = Uint8Array.of(0, 0x80, 0x41);
  const workingFile = Uint8Array.of(0, 0x81, 0x42, 0xff);
  const releasedOperation = { projectId, operationId: 'released-attachment' };
  let exactWorking;
  let releasedReceipt;
  try {
    const main = 'paper.tex';
    putProject(doc, { title: 'Integrity fixture', main,
      files: { [main]: 'Retained manuscript.\nRevision 1\n', [attachment]: Uint8Array.of(0, 1, 0xff) } });
    const { files } = projectMaps(doc);
    const tex = files.get(main);
    const first = store.commitRoomCheckpoint(owner, { ...releasedOperation, expectedRevision: 0, roomEpoch: 'fixture-room',
      generation: 1, clientGeneration: 1 }, () => Y.encodeStateAsUpdate(doc));
    snapshots.push(first.receipt);
    releasedReceipt = store.readRoomCheckpoint(owner, releasedOperation);
    assert.deepEqual(releasedReceipt.receipt, first.receipt);
    files.set(attachment, confirmedFile);
    for (const expectedRevision of [1, 2]) {
      tex.insert(tex.length, 'Revision ' + (expectedRevision + 1) + '\n');
      snapshots.push(store.commitSnapshot(owner, { projectId, operationId: 'save-' + expectedRevision,
        expectedRevision, payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true }));
    }
    store.releaseHistoricalSnapshot(owner, { projectId, snapshotId: snapshots[0].snapshotId });
    tex.insert(tex.length, 'Later working edit.\n');
    files.set(attachment, workingFile);
    exactWorking = Y.encodeStateAsUpdate(doc);
    store.saveWorkingDraft(owner, projectId, { headRevision: 3, snapshotId: snapshots[2].snapshotId }, undefined, () => exactWorking);
  } finally { doc.destroy(); store.close(); }

  const clean = file('intact.backup');
  const cleanRestored = file('intact-restored.sqlite');
  const inspection = (database) => sqlite(database, (db) => ({
    snapshots: db.prepare('SELECT revision, digest, byte_length, payload FROM latex_snapshots WHERE project_id = ? ORDER BY revision').all(projectId),
    draft: db.prepare('SELECT digest, byte_length, payload FROM latex_working_drafts WHERE project_id = ?').get(projectId),
  }), { readOnly: true });
  const original = inspection(source);
  assert.equal(original.snapshots[0].payload, null);
  assert.deepEqual(original.draft.payload, exactWorking);
  const validated = accepted(await run('create', source, clean), 'create');
  const recovered = accepted(await run('restore', clean, cleanRestored), 'restore');
  assert.deepEqual(recovered.archive, validated.archive);
  assert.deepEqual(inspection(cleanRestored), original);

  const restoredStore = openLatexCloudStore(cleanRestored, { now });
  try {
    const confirmed = restoredStore.readHead(viewer, { projectId });
    const room = restoredStore.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true });
    assert.equal(confirmed.revision, 3);
    assert.equal(room.headRevision, confirmed.revision);
    assert.equal(room.workingDigest, original.draft.digest);
    for (const [update, expectedFile] of [[confirmed.snapshot.payload, confirmedFile], [room.update, workingFile]]) {
      const replica = new Y.Doc();
      try {
        Y.applyUpdate(replica, update);
        assert.deepEqual(snapshot(replica).files[attachment], expectedFile);
      } finally { replica.destroy(); }
    }
    assert.deepEqual(restoredStore.readRoomCheckpoint(owner, releasedOperation), releasedReceipt);
    assert.equal(restoredStore.readSnapshot(owner, { projectId, snapshotId: snapshots[0].snapshotId }), null);
  } finally { restoredStore.close(); }

  for (const [label, table, field, id] of [
    ['historical', 'latex_snapshots', 'id', snapshots[1].snapshotId],
    ['confirmed', 'latex_snapshots', 'id', snapshots[2].snapshotId],
    ['working', 'latex_working_drafts', 'project_id', projectId],
  ]) {
    const database = file(label + '.sqlite');
    await copyFile(source, database);
    sqlite(database, (db) => {
      db.exec('PRAGMA journal_mode = DELETE');
      const { payload } = db.prepare(`SELECT payload FROM ${table} WHERE ${field} = ?`).get(id);
      const damaged = Buffer.from(payload);
      const offset = damaged.indexOf('Retained manuscript.');
      assert.ok(offset >= 0);
      damaged[offset] = 'M'.charCodeAt(0);
      db.prepare(`UPDATE ${table} SET payload = ? WHERE ${field} = ?`).run(damaged, id);
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
    const previous = file(label + '-legacy.backup');
    await sealDatabase(database, previous, key);
    const contents = (await readdir(directory)).sort();
    refused(await run('create', database, file(label + '-blocked.backup')), 'backup-database-invalid');
    refused(await run('verify', previous), 'backup-database-invalid');
    refused(await run('restore', previous, file(label + '-blocked.sqlite')), 'backup-database-invalid');
    assert.deepEqual((await readdir(directory)).sort(), contents);
  }
});

test('backup and restore publish exactly one winner without replacing existing targets or SQLite sidecars', options, async (t) => {
  const { cleanup, file, directory, run } = await fixture(t);
  const database = file('source.sqlite');
  emptyAccountDatabase(database);
  const source = new DatabaseSync(database);
  cleanup.push(() => source.close());
  source.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, 'legacy-owner');
  const legacyBytes = Buffer.from('Legacy manuscript bytes.');
  const store = openLatexCloudStore(database, { now });
  try {
    store.commitSnapshot({ accountId: 'legacy-owner' }, { projectId, operationId: 'legacy-save', expectedRevision: 0, payload: legacyBytes });
  } finally { store.close(); }
  source.exec(`
    DROP TRIGGER latex_project_invite_revoke_on_transfer;
    DROP TABLE latex_project_invitation_emails;
    DROP TABLE latex_project_invitations;
    DROP TABLE latex_project_invitation_key;
    DROP TABLE latex_account_session_emails;
    DROP INDEX latex_snapshot_head_metadata;
    DROP INDEX latex_snapshot_head_catalog;
    DROP INDEX latex_snapshot_retained_history;
    DROP TABLE latex_working_drafts;
    ALTER TABLE latex_snapshots DROP COLUMN format;
  `);
  const archive = file('exclusive.backup');
  const restored = file('exclusive.sqlite');
  async function contest(command, input, output) {
    const results = await Promise.all([run(command, input, output), run(command, input, output)]);
    const successes = results.filter(({ status }) => status === 0);
    const refusals = results.filter(({ status }) => status !== 0);
    assert.equal(successes.length, 1);
    assert.equal(refusals.length, 1);
    refused(refusals[0], 'backup-target-exists');
    return accepted(successes[0], command);
  }
  const initial = await readdir(directory);
  const backup = await contest('create', database, archive);
  assert.deepEqual(backup.archive, await fileReceipt(archive));
  const recovery = await contest('restore', archive, restored);
  assert.deepEqual(recovery.database, await fileReceipt(restored));
  assert.deepEqual(recovery.invalidated, { sessions: 0, loginFlows: 0, revocationTokens: 0, hostGrants: 0 });
  assert.deepEqual(sqlite(restored, (db) => db.prepare('SELECT payload FROM latex_snapshots WHERE project_id = ?').get(projectId).payload,
    { readOnly: true }), new Uint8Array(legacyBytes));
  refused(await run('create', database, archive), 'backup-target-exists');
  refused(await run('restore', archive, restored), 'backup-target-exists');
  assert.deepEqual(backup.archive, await fileReceipt(archive));
  assert.deepEqual(recovery.database, await fileReceipt(restored));

  const occupied = file('occupied.sqlite');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = occupied + suffix;
    await writeFile(sidecar, 'Preserve existing SQLite state.');
    try {
      refused(await run('restore', archive, occupied), 'backup-target-exists');
      assert.equal(await readFile(sidecar, 'utf8'), 'Preserve existing SQLite state.');
    } finally { await rm(sidecar); }
  }
  assert.deepEqual((await readdir(directory)).sort(), [...initial, 'exclusive.backup', 'exclusive.sqlite'].sort());
});

test('managed recovery verifies the exact interrupted database before constructing a held clone',
  { ...options, skip: process.platform !== 'linux' }, async t => {
    const { file } = await fixture(t);
    const database = file('managed.sqlite');
    const target = file('recovered-held.sqlite');
    const keyFile = file('backup.key');
    const command = { database, keyFile, restoreDatabase: target, databaseByteLimit: 8 * 1024 * 1024 };
    const archiveReceiptPath = file('selected-recovery.json');
    const capture = archive => createLatexAccountBackup({ database, archive: file(archive), keyFile });
    const prove = ({ archive }, options = {}) => proveManagedLatexWriterRecovery({
      ...command, archive: archive.path, expectedArchive: archive, ...options,
    });

    emptyAccountDatabase(database);
    await runWithLatexAccountWriter(database, () => {});
    const clean = await capture('clean.backup');
    await assert.rejects(prove(clean), { code: 'backup-managed-source-not-interrupted' });

    const clientId = 'archive-recovery-test';
    const resource = apiOrigin + '/mcp';
    const redirectUri = 'https://client.example.test/return';
    const config = { now, mcpPersonalResource: resource,
      mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } };
    const accessRows = path => sqlite(path, db => ({
      tasks: db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_granted_tasks').get().n,
      usage: db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_project_usage').get().n,
      commentCreation: db.prepare('SELECT count(*) AS n FROM latex_mcp_personal_comment_create_permissions').get().n,
      discovery: db.prepare('SELECT count(*) AS n FROM latex_mcp_personal_discovery').get().n,
      oauthLimits: db.prepare('SELECT count(*) AS n FROM latex_mcp_oauth_project_limits').get().n,
      personalLimits: db.prepare('SELECT count(*) AS n FROM latex_mcp_personal_project_limits').get().n,
    }), { readOnly: true });
    const artificialInterruption = new Error('synthetic interrupted writer');
    let owner, member, stale;
    await assert.rejects(runWithLatexAccountWriter(database, async (path, writerLease) => {
      const sessions = openLatexAccountSessions(path, now, { writerLease });
      const store = openLatexCloudStore(path, { ...config, writerLease });
      const writer = openLatexAccountWriterDatabase(path, writerLease);
      const document = new Y.Doc();
      try {
        owner = identity(sessions, 'managed-owner', 'Managed author', 'managed-owner@example.test');
        member = identity(sessions, 'managed-member', 'Managed reviewer', 'managed-member@example.test');
        const quote = 'A retained observation.';
        putProject(document, { title: 'Managed recovery', main: 'paper.tex', files: { 'paper.tex': quote } });
        writer.prepare('INSERT INTO latex_projects(id, owner_id) VALUES(?, ?)').run(projectId, owner.principal.accountId);
        writer.prepare("INSERT INTO latex_project_members(project_id,account_id,role) VALUES(?,?,'editor')")
          .run(projectId, member.principal.accountId);
        const first = store.commitSnapshot(owner.principal, { projectId, operationId: 'original', expectedRevision: 0,
          payload: Y.encodeStateAsUpdate(document), format: 'yjs-v1', requireHeadCoverage: true });
        const { event } = store.commitReviewAction(owner.principal, projectId, 'review', { type: 'thread', aiAccess: true,
          revision: 1, anchor: { path: 'paper.tex', from: 0, to: quote.length, quote }, body: 'Confirm the observation.' }, owner.displayName);
        const { task: review } = store.commitAiTask(owner.principal, projectId, 'prepare', { type: 'create', revision: 1,
          threadIds: [event.threadId], instructions: 'Check the evidence.' }, owner.displayName);
        const checkpointOwner = accountCheckpointOwner(owner.token, owner.principal);
        store.mcpOAuthGrants.approve({ requestId: randomBytes(32).toString('base64url'), requestExpiresAt: now() + 60_000,
          checkpointOwner, clientId, projectId, taskIds: [review.id] },
        () => ({ ...sessions.principal(owner.token), checkpointOwner }));
        const application = store.mcpOAuthGrants.authorization;
        const codeVerifier = randomBytes(32).toString('base64url');
        const { requestId } = application.start({ clientId, redirectUri, resource, scope: 'review:read',
          responseType: 'code', codeChallengeMethod: 'S256', codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') });
        const selection = { projectIds: [projectId], allowProjectWrite: true };
        const { confirmation } = application.open(requestId, owner.token, selection);
        const { code } = application.decide(requestId, owner.token, { ...selection, confirmation, decision: 'approve' });
        const { access_token: token } = application.exchange({ clientId, redirectUri, resource, code, codeVerifier });
        application.observeConnectionUse(token, resource, application.authenticate(token, resource).grantId);
        store.mcpPersonalTokens.create(owner.principal, { name: 'Managed recovery', projectIds: [projectId], days: 7,
          permissions: ['source', 'review', latexMcpCreateCommentScope, 'project:write'] });
        const probe = store.mcpPersonalTokens.create(owner.principal, { name: 'Directory', allProjects: true, days: 7, permissions: ['source'] });
        writer.prepare('DELETE FROM latex_mcp_personal_all_projects WHERE token_id=?').run(probe.id);
        writer.prepare('INSERT INTO latex_mcp_personal_discovery(token_id) VALUES (?)').run(probe.id);
        for (const { id } of store.listProjectApps(owner.principal, projectId).apps) {
          store.setProjectAppMode(owner.principal, projectId, { id, mode: 'comment', expectedMode: 'edit' });
        }
        const tex = projectMaps(document).files.get('paper.tex');
        tex.insert(tex.length, '\nA separate working edit.');
        store.saveWorkingDraft(owner.principal, projectId, { headRevision: 1, snapshotId: first.snapshotId }, undefined,
          () => Y.encodeStateAsUpdate(document));
        stale = await capture('earlier-same-epoch.backup');
        await assert.rejects(prove(stale), { code: 'account-writer-busy' });
        writer.prepare("UPDATE latex_project_members SET role='viewer' WHERE project_id=? AND account_id=?")
          .run(projectId, member.principal.accountId);
        throw artificialInterruption;
      } finally {
        document.destroy();
        closeLatexAccountWriterDatabase(writer, writerLease);
        store.close();
        sessions.close();
      }
    }), artificialInterruption);

    const state = readManagedLatexWriterState(database);
    assert.equal(state.active, true);
    assert.equal(state.interruptedEpoch, null);
    assert.deepEqual(accessRows(database), { tasks: 1, usage: 1, commentCreation: 1, discovery: 1, oauthLimits: 1, personalLimits: 1 });
    const selected = await capture('selected.backup');
    const before = await fileReceipt(database);
    await assert.rejects(prove(stale), { code: 'backup-managed-source-mismatch' });
    await assert.rejects(prove(selected, { expectedArchive: { ...selected.archive, sha256: '1'.repeat(64) } }),
      { code: 'backup-archive-mismatch' });
    await assert.rejects(prove(selected, { databaseByteLimit: 500 }), { code: 'backup-database-too-large' });
    await assert.rejects(stat(target), { code: 'ENOENT' });
    await writeFile(archiveReceiptPath, JSON.stringify(selected), { mode: 0o600 });

    const receipt = accepted({ status: 0, ...await execute(process.execPath, [cli, 'prove-managed-recovery',
      '--source-database', database, '--database', target, '--archive', selected.archive.path, '--archive-receipt', archiveReceiptPath,
      '--key-file', keyFile, '--database-byte-limit', String(2 ** 31)], { timeout: 30_000 }) },
    'prove-managed-writer-recovery');
    assert.equal(receipt.status, 'verified-held');
    assert.deepEqual(receipt.sourceWriter, state);
    assert.deepEqual(receipt.database, await fileReceipt(target));
    assert.deepEqual(receipt.archive, selected.archive);
    assert.equal(receipt.invalidated.sessions, 2);
    assert.equal(receipt.invalidated.hostGrants, 4);
    assert.deepEqual(await fileReceipt(database), before);
    assert.deepEqual(readManagedLatexWriterState(database), state);
    assert.deepEqual(readManagedLatexWriterState(target), { status: 'held', reason: 'writer-file-mismatch' });

    const readProjectData = path => sqlite(path, db => ({
      owner: db.prepare('SELECT owner_id FROM latex_projects WHERE id=?').get(projectId).owner_id,
      role: db.prepare('SELECT role FROM latex_project_members WHERE project_id=? AND account_id=?')
        .get(projectId, member.principal.accountId).role,
      stored: db.prepare('SELECT payload FROM latex_snapshots WHERE project_id=?').get(projectId).payload,
      draft: db.prepare('SELECT payload FROM latex_working_drafts WHERE project_id=?').get(projectId).payload,
      review: db.prepare('SELECT * FROM latex_review_events').all(),
      identities: db.prepare('SELECT * FROM latex_account_identities ORDER BY account_id').all(),
    }), { readOnly: true });
    const original = readProjectData(database);
    assert.ok(original.draft.length > original.stored.length);
    assert.equal(original.role, 'viewer');
    assert.equal(original.review.length, 1);
    assert.deepEqual(readProjectData(target), original);
    assert.deepEqual(accessRows(target), { tasks: 0, usage: 0, commentCreation: 0, discovery: 0, oauthLimits: 0, personalLimits: 0 });
    assert.throws(() => openLatexAccountSessions(target, now), { code: 'account-writer-lease-required' });
    await assert.rejects(runWithIsolatedLatexRecoveryWriter(receipt, () => assert.fail('ordinary receipt admitted')),
      { code: 'account-recovery-proof-required' });
    const exerciseCopy = file('exercised-copy.sqlite');
    const rehearseOptions = { ...command, archive: selected.archive.path, expectedArchive: selected.archive, restoreDatabase: exerciseCopy };
    const active = Promise.withResolvers();
    const releaseCopy = Promise.withResolvers();
    let fork;
    const exerciseResult = withVerifiedManagedLatexRecoveryCopy(rehearseOptions, async verified => {
      await assert.rejects(runWithIsolatedLatexRecoveryWriter(structuredClone(verified), () => assert.fail('copy admitted')),
        { code: 'account-recovery-proof-required' });
      fork = runWithIsolatedLatexRecoveryWriter(verified, async (path, writerLease) => {
        const writer = openLatexAccountWriterDatabase(path, writerLease);
        try {
          active.resolve();
          await releaseCopy.promise;
          writer.prepare("UPDATE latex_project_members SET role = 'editor' WHERE account_id = ?").run(member.principal.accountId);
        } finally { closeLatexAccountWriterDatabase(writer, writerLease); }
        return 'copy-written';
      });
      await Promise.race([active.promise, fork]);
      await assert.rejects(runWithIsolatedLatexRecoveryWriter(verified, () => assert.fail('replayed proof admitted')),
        { code: 'account-recovery-proof-required' });
      // The source guard owns the actual write promise even when its caller returns first.
      return 'returned-before-copy-closed';
    });
    try {
      await Promise.race([active.promise, exerciseResult]);
      await assert.rejects(runWithLatexAccountWriter(database, () => assert.fail('source admitted during copy')),
        { code: 'account-writer-busy' });
    } finally { releaseCopy.resolve(); }

    assert.equal(await exerciseResult, 'returned-before-copy-closed');
    const exercised = await fork;
    assert.equal(exercised.result, 'copy-written');
    assert.equal(exercised.lineage.sourceLedgerId, state.ledgerId);
    assert.equal(exercised.lineage.sourceInterruptedEpoch, state.epoch);
    assert.deepEqual(readProjectData(database), original);
    assert.equal(readProjectData(exerciseCopy).role, 'editor');
    const lineage = sqlite(exerciseCopy, db => db.prepare('SELECT id,closed_at AS closedAt FROM latex_account_isolated_recovery_lineage').get(),
      { readOnly: true });
    assert.equal(lineage.id, exercised.lineage.id);
    assert.ok(lineage.closedAt > 0);
    assert.equal(readManagedLatexWriterState(exerciseCopy).status, 'held');
    await assert.rejects(runWithLatexAccountWriter(exerciseCopy, () => assert.fail('ordinary copy launch admitted')),
      { code: 'account-writer-state-held' });

    const replaced = file('target-replaced.sqlite');
    await assert.rejects(withVerifiedManagedLatexRecoveryCopy({ ...rehearseOptions, restoreDatabase: replaced }, async verified => {
      const replacement = file('identical-bytes.sqlite');
      await copyFile(replaced, replacement);
      await rename(replacement, replaced);
      return runWithIsolatedLatexRecoveryWriter(verified, () => assert.fail('replaced target admitted'));
    }), { code: 'account-recovery-copy-held', message: /target-file-changed/u });

    await runWithLatexAccountWriter(database, (path, writerLease) => {
      const sessions = openLatexAccountSessions(path, now, { writerLease });
      try { assert.deepEqual(sessions.principal(owner.token), owner.principal); }
      finally { sessions.close(); }
    });
    assert.equal(readManagedLatexWriterState(database).interruptedEpoch, state.epoch);

    // An unexpected credential-cleanup trigger may not change persistent project data.
    await runWithLatexAccountWriter(database, (path, writerLease) => {
      const writer = openLatexAccountWriterDatabase(path, writerLease);
      try {
        writer.exec(`CREATE TRIGGER fixture_unexpected_access_change AFTER DELETE ON latex_account_sessions
          BEGIN UPDATE latex_project_members SET role = 'editor'; END`);
      } finally { closeLatexAccountWriterDatabase(writer, writerLease); }
    });
    const affected = await capture('affected-by-trigger.backup');
    const refusedTarget = file('refused-trigger.sqlite');
    await assert.rejects(prove(affected, { restoreDatabase: refusedTarget }), { code: 'backup-managed-restore-projection-mismatch' });
    await assert.rejects(stat(refusedTarget), { code: 'ENOENT' });
    assert.deepEqual(readProjectData(database), original);
  });

test('a managed fixed-font receiver is bound to one historical snapshot and its isolated origins',
  { ...options, skip: process.platform !== 'linux' }, async t => {
    const { file } = await fixture(t);
    const database = file('fixed-font-source.sqlite');
    const keyFile = file('backup.key');
    const archive = file('fixed-font.backup');
    const interrupted = new Error('synthetic interrupted fixed-font writer');
    const document = new Y.Doc();
    t.after(() => document.destroy());
    const paper = templateProject('zh-indexed-report');
    let owner, selectedSnapshot, next;
    await assert.rejects(runWithLatexAccountWriter(database, (path, writerLease) => {
      const sessions = openLatexAccountSessions(path, Date.now, { writerLease });
      const store = openLatexCloudStore(path, { writerLease });
      try {
        owner = identity(sessions, 'fixed-font-author', 'Fixed font author', 'font-author@example.test');
        putProject(document, paper);
        const { receipt: first } = store.provisionProject({ projectId, ownerId: owner.principal.accountId, members: [],
          title: paper.title, payload: Y.encodeStateAsUpdate(document) });
        selectedSnapshot = { projectId, ownerId: owner.principal.accountId, snapshotId: first.snapshotId,
          snapshotRevision: first.snapshotRevision, snapshotSha256: first.digest };
        projectMaps(document).files.get(paper.main).insert(0, '% Later saved version.\n');
        next = store.commitSnapshot(owner.principal, { projectId, operationId: 'fixed-font-next', expectedRevision: 1,
          payload: Y.encodeStateAsUpdate(document), format: 'yjs-v1' });
        throw interrupted;
      } finally { store.close(); sessions.close(); }
    }), interrupted);
    const source = await fileReceipt(database);
    const backup = await createLatexAccountBackup({ database, archive, keyFile });
    const restorative = { database, archive, keyFile, expectedArchive: backup.archive, databaseByteLimit: 8 * 1024 * 1024 };
    const publicFontRecovery = { selectedSnapshot, siteOrigin, apiOrigin };
    const exercise = (restoreDatabase, fontRecovery, run) => withVerifiedManagedLatexRecoveryCopy({ ...restorative, restoreDatabase },
      verified => runWithIsolatedLatexRecoveryWriter(verified, run, { publicFontRecovery: fontRecovery }));
    await assert.rejects(exercise(file('wrong-font-pin.sqlite'), {
      ...publicFontRecovery, selectedSnapshot: { ...selectedSnapshot, snapshotSha256: '0'.repeat(64) },
    }, () => assert.fail('Wrong snapshot admitted')),
    { code: 'account-recovery-copy-held', reason: 'unverified-public-font-snapshot' });

    const copy = file('fixed-font-copy.sqlite');
    const { lineage, result: expectedBindingSha256 } = await exercise(copy, publicFontRecovery, (path, writerLease) => {
      const binding = publicFontRecoveryWriterScope(writerLease);
      const bound = binding.snapshotFor(projectId, selectedSnapshot.snapshotId);
      assert.equal(bound.publicFont, chineseAcademicFontReference);
      assert.equal(binding.profile, chineseAcademicFontReference);
      assert.equal(binding.snapshotFor(projectId, next.snapshotId), undefined);
      const identityProvider = { authorizationUrl() {}, async exchangeCode() {} };
      assert.throws(() => createLatexAccountServer({ siteOrigin: 'https://different.example.test', apiOrigin,
        databasePath: path, writerLease, identity: identityProvider }), /bound isolated retained-source receiver/u);
      const sessions = openLatexAccountSessions(path, Date.now, { writerLease });
      const store = openLatexCloudStore(path, { writerLease });
      try {
        assert.equal(sessions.principal(owner.token), null);
        const fresh = identity(sessions, owner.subject, owner.displayName, owner.verifiedEmail).principal;
        const read = store.readRetainedDownload(fresh, { projectId, snapshotId: selectedSnapshot.snapshotId, revision: 1 });
        assert.equal(read.digest, selectedSnapshot.snapshotSha256);
        assert.equal(store.readRetainedDownload(fresh, { projectId, snapshotId: next.snapshotId, revision: 2 }), null);
        assert.throws(() => store.releaseHistoricalSnapshot(fresh, { projectId, snapshotId: selectedSnapshot.snapshotId }), /readonly database/u);
      } finally { store.close(); sessions.close(); }
      return createHash('sha256').update(JSON.stringify(['fellowera-managed-public-font-v1', backup.archive.sha256,
        { ...selectedSnapshot, siteOrigin, apiOrigin, historyId: bound.historyId, publicFont: chineseAcademicFontReference },
        publicFontVersion(chineseAcademicFontReference).assets])).digest('hex');
    });
    assert.equal(lineage.publicFontBindingSha256, expectedBindingSha256);
    assert.equal(sqlite(copy, db => db.prepare('SELECT public_font_binding_sha256 AS hash FROM latex_account_isolated_recovery_lineage')
      .get().hash, { readOnly: true }), lineage.publicFontBindingSha256);
    assert.equal(readManagedLatexWriterState(copy).status, 'held');
    assert.deepEqual(await fileReceipt(database), source);
  });

test('an enrolled lifecycle copy requires the original quota cohort and preserves stored cutoff and accounting',
  { ...options, skip: process.platform !== 'linux' }, async (t) => {
    const { file } = await fixture(t);
    const database = file('lifecycle.sqlite');
    const keyFile = file('backup.key');
    const databaseByteLimit = 8 * 1024 * 1024;
    const day = 86_400_000;
    const cutoff = Date.now() + 60_000;
    const sourceClock = () => cutoff - 1;
    const interrupted = new Error('synthetic interrupted lifecycle writer');
    let owner, quotaUsagePilot, sourceUsage;

    await assert.rejects(runWithLatexAccountWriter(database, (path, writerLease) => {
      const sessions = openLatexAccountSessions(path, sourceClock, { writerLease });
      owner = identity(sessions, 'lifecycle-context', 'Lifecycle author', 'lifecycle@example.test');
      quotaUsagePilot = { accountIds: [owner.principal.accountId], enforce: true, recoveryDays: 7 };
      const store = openLatexCloudStore(path, { writerLease, quotaUsagePilot, now: sourceClock });
      const writer = openLatexAccountWriterDatabase(path, writerLease);
      const doc = new Y.Doc();
      try {
        putProject(doc, { title: 'Lifecycle archive', main: 'main.tex', files: { 'main.tex': 'Original lifecycle manuscript.' } });
        store.provisionProject({ projectId, ownerId: owner.principal.accountId, members: [], title: 'Lifecycle archive',
          payload: Y.encodeStateAsUpdate(doc) });
        putProject(doc, { title: 'Lifecycle archive', main: 'main.tex', files: { 'main.tex': 'Latest lifecycle manuscript.' } });
        store.commitSnapshot(owner.principal, { projectId, operationId: 'lifecycle-second-save', expectedRevision: 1,
          payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1' });
        sourceUsage = store.readQuotaSourceUsage(owner.principal);
        assert.ok(sourceUsage.historyBytes > 0);
        // A calendar control models an earlier overflow; the store computed the saved-root charge.
        assert.equal(writer.prepare(`UPDATE latex_project_lifecycle_projects
          SET state='temporary',temporary_since=?,recovery_days=7,owner_priority=4 WHERE owner_id=? AND project_id=?`)
          .run(cutoff - 30 * day, owner.principal.accountId, projectId).changes, 1);
        throw interrupted;
      } finally {
        doc.destroy();
        closeLatexAccountWriterDatabase(writer, writerLease);
        store.close();
        sessions.close();
      }
    }), interrupted);
    const archive = file('lifecycle.backup');
    const selected = await createLatexAccountBackup({ database, archive, keyFile });
    const original = await fileReceipt(database);
    const lifecycleRow = db => db.prepare('SELECT * FROM latex_project_lifecycle_projects WHERE project_id=?').get(projectId);
    const archivedRow = sqlite(database, lifecycleRow, { readOnly: true });

    function rehearse(restoreDatabase, policy, run = () => assert.fail('unexpected writer')) {
      return withVerifiedManagedLatexRecoveryCopy({ database, keyFile, archive, restoreDatabase, databaseByteLimit,
        expectedArchive: selected.archive },
      receipt => runWithIsolatedLatexRecoveryWriter(receipt, run, { quotaUsagePilot: policy }));
    }
    const refusal = ['requires-original-storage-policy', 'enrolled-owners-changed'];
    await assert.rejects(rehearse(file('missing-policy.sqlite')), { code: 'account-recovery-copy-held', message: new RegExp(refusal[0], 'u') });
    await assert.rejects(rehearse(file('unrelated-policy.sqlite'), { ...quotaUsagePilot, accountIds: ['other-synthetic-owner'] }),
      { code: 'account-recovery-quota-policy-mismatch', message: new RegExp(refusal[1], 'u') });
    await assert.rejects(rehearse(file('invalid-recovery-days.sqlite'), { ...quotaUsagePilot, recoveryDays: 100_000_000 }),
      { code: 'account-recovery-quota-policy-mismatch' });

    let now = cutoff;
    const databaseCopy = file('lifecycle-copy.sqlite');
    // Archived calendars keep their recorded seven days when the operator selects fourteen for future cycles.
    const recoveryPolicy = { ...quotaUsagePilot, recoveryDays: 14 };
    const execution = await rehearse(databaseCopy, recoveryPolicy, (path, writerLease) => {
      assert.deepEqual(sqlite(path, lifecycleRow, { readOnly: true }), archivedRow);
      assert.equal(recoveryQuotaClock(writerLease, () => 0)(), Date.parse(selected.capture.through));
      for (const mismatched of [undefined, { ...recoveryPolicy, enforce: false }, quotaUsagePilot]) {
        assert.throws(() => openLatexCloudStore(path, { writerLease, quotaUsagePilot: mismatched }),
          { code: 'account-recovery-quota-policy-mismatch' });
      }
      const sessions = openLatexAccountSessions(path, () => now, { writerLease });
      const store = openLatexCloudStore(path, { writerLease, quotaUsagePilot: recoveryPolicy, now: () => now });
      try {
        assert.equal(sessions.principal(owner.token), null);
        const recovered = identity(sessions, 'lifecycle-context', 'Lifecycle author', 'lifecycle@example.test');
        assert.equal(recovered.principal.accountId, owner.principal.accountId);
        assert.equal(store.quotaRoomAccess(projectId), false);
        const view = store.readProjectQuota(recovered.principal);
        assert.equal(view.totalLimitBytes, 100_000_000);
        assert.equal(view.longTermLimitBytes, 50_000_000);
        assert.equal(view.totalBytes, sourceUsage.totalBytes);
        assert.deepEqual(view.projects.map(({ state, ownerPriority, temporarySince, expiresAt, recoveryDays, recoveryUntil }) =>
          ({ state, ownerPriority, temporarySince, expiresAt, recoveryDays, recoveryUntil })), [{
          state: 'recovery', ownerPriority: 4, temporarySince: cutoff - 30 * day, expiresAt: cutoff, recoveryDays: 7,
          recoveryUntil: cutoff + 7 * day,
        }]);
        now = cutoff - 1;
        assert.equal(store.quotaRoomAccess(projectId), false);
        return view.totalBytes;
      } finally { store.close(); sessions.close(); }
    });
    assert.equal(execution.result, sourceUsage.totalBytes);
    assert.match(execution.lineage.quotaPolicySha256, /^[a-f0-9]{64}$/u);
    assert.deepEqual(await fileReceipt(database), original);
    assert.deepEqual(sqlite(database, lifecycleRow, { readOnly: true }), archivedRow);
    assert.equal(readManagedLatexWriterState(databaseCopy).status, 'held');

    // A valid archive with matching payload digests must also have every historical charge.
    await runWithLatexAccountWriter(database, (path, writerLease) => {
      const writer = openLatexAccountWriterDatabase(path, writerLease);
      try {
        assert.equal(writer.prepare(`DELETE FROM latex_quota_inline_snapshot_items WHERE kind='text' AND snapshot_id =
          (SELECT id FROM latex_snapshots WHERE project_id = ? AND revision = 1)`).run(projectId).changes, 1);
      } finally { closeLatexAccountWriterDatabase(writer, writerLease); }
    });
    const undercounted = file('undercounted-lifecycle.backup');
    const missingItem = await createLatexAccountBackup({ database, archive: undercounted, keyFile });
    await assert.rejects(withVerifiedManagedLatexRecoveryCopy({ database, keyFile, archive: undercounted,
      restoreDatabase: file('undercounted-held.sqlite'), databaseByteLimit, expectedArchive: missingItem.archive },
    receipt => runWithIsolatedLatexRecoveryWriter(receipt, () => assert.fail('undercounted history admitted'), { quotaUsagePilot })),
    { code: 'account-recovery-copy-held', message: /unverified-quota-footprint/u });

    // A missing live phase row independently holds the copy, even with authentic project bytes.
    await runWithLatexAccountWriter(database, (path, writerLease) => {
      const writer = openLatexAccountWriterDatabase(path, writerLease);
      try { writer.prepare('DELETE FROM latex_project_lifecycle_projects WHERE project_id = ?').run(projectId); }
      finally { closeLatexAccountWriterDatabase(writer, writerLease); }
    });
    const incomplete = file('incomplete-lifecycle.backup');
    const stale = await createLatexAccountBackup({ database, archive: incomplete, keyFile });
    await assert.rejects(withVerifiedManagedLatexRecoveryCopy({ database, keyFile, archive: incomplete,
      restoreDatabase: file('incomplete-held.sqlite'), databaseByteLimit, expectedArchive: stale.archive },
    receipt => runWithIsolatedLatexRecoveryWriter(receipt, () => assert.fail('missing phase admitted'), { quotaUsagePilot })),
    { code: 'account-recovery-copy-held', message: /unverified-lifecycle-heads/u });
  });
