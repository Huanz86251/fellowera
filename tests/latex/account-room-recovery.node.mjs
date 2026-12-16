import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { exportProject } from '../../src/latex/archive.js';
import { putProject, snapshot as projectData } from '../../src/latex/project.js';

const origin = 'https://workbench.example.test';
const api = 'https://account.example.test';
const resource = api + '/mcp';
const app = { clientId: 'recovery-witness', name: 'Recovery witness', redirectUris: ['https://recovery-client.example.test/callback'] };
const dayMs = 86_400_000;
const clock = Date.parse('2026-04-06T19:00:00Z');
const projectId = 'quota-room-recovery';
const savedText = '\\documentclass{article}\n\\begin{document}\nSaved manuscript.\n\\end{document}\n';
const pendingText = '% Editor change accepted before expiry.\n';
const snapshotPath = '/api/latex/projects/' + projectId + '/snapshot';

function seedAccount(sessions, subject) {
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  const token = sessions.completeLogin(login.token, { issuer: 'https://identity.example.test/', subject, displayName: subject });
  const principal = sessions.principal(token);
  return { accountId: principal.accountId, checkpointOwner: accountCheckpointOwner(token, principal), token,
    cookie: '__Host-strata-latex-session=' + token };
}

function approveReviewClient(store, actor) {
  const authorization = store.mcpOAuthGrants.authorization;
  const verifier = randomBytes(32).toString('base64url');
  const binding = { clientId: app.clientId, resource, redirectUri: app.redirectUris[0] };
  const { requestId } = authorization.start({ ...binding, responseType: 'code', scope: 'review:read offline_access',
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'), codeChallengeMethod: 'S256' });
  const choices = { projectIds: [projectId], allowCreateComment: true, allowReviewReplies: true, allowProposals: true,
    allowComments: true, allowEvidenceProposals: true };
  const { confirmation } = authorization.open(requestId, actor.token, choices);
  const { code } = authorization.decide(requestId, actor.token, { ...choices, confirmation, decision: 'approve' });
  return authorization.exchange({ ...binding, code, codeVerifier: verifier }).access_token;
}

async function until(check, signal) {
  while (!check()) await wait(10, undefined, { signal });
}

function joinRoom(t, url, actor) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${url}/api/latex/rooms`, projectId, doc, {
    connect: false, disableBc: true,
    WebSocketPolyfill: class extends WebSocket {
      constructor(address) { super(address, { origin, headers: { Cookie: actor.cookie } }); }
    },
  });
  t.after(() => { provider.destroy(); doc.destroy(); });
  const ready = new Promise(resolve => provider.on('sync', synced => { if (synced) resolve(); }));
  provider.connect();
  return { doc, provider, ready, source: () => doc.getMap('files').get('main.tex') };
}

function refusal(url, actor, signal) {
  const client = new WebSocket(`${url}/api/latex/rooms/${projectId}`, { origin, headers: { Cookie: actor.cookie }, signal });
  return new Promise((resolve, reject) => {
    client.on('error', reject);
    client.once('open', () => { client.terminate(); reject(new Error('The project unexpectedly joined a live room.')); });
    client.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode);
      client.terminate();
    });
  });
}

function sourceFrom(payload) {
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, payload); return projectData(doc); }
  finally { doc.destroy(); }
}

test('an in-flight project upload cannot postpone unrelated room drafts until the maintenance deadline',
  { timeout: 12_000 }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'latex-room-upload-'));
    const databasePath = join(directory, 'account.sqlite');
    const sessions = openLatexAccountSessions(databasePath);
    const owner = seedAccount(sessions, 'Uploading author');
    const editor = seedAccount(sessions, 'Editing collaborator');
    sessions.close();
    const store = openLatexCloudStore(databasePath);
    const seed = new Y.Doc();
    try {
      putProject(seed, { title: 'Concurrent work', engine: 'pdflatex', main: 'main.tex', files: { 'main.tex': savedText } });
      for (const id of [projectId, 'uploading']) store.provisionProject({
        projectId: id, title: 'Concurrent work', ownerId: owner.accountId, payload: Y.encodeStateAsUpdate(seed),
        members: id === projectId ? [{ accountId: editor.accountId, role: 'editor' }] : [],
      });
    } finally { seed.destroy(); store.close(); }
    const observer = new DatabaseSync(databasePath);
    const server = createLatexAccountServer({ siteOrigin: origin, apiOrigin: api, databasePath,
      enableWriteQuiescence: true, workingDraftMs: 60_000,
      identity: { authorizationUrl() { assert.fail(); }, exchangeCode() { assert.fail(); } } });
    let upload;
    t.after(async () => {
      upload?.destroy();
      upload?.on('error', () => {});
      observer.close();
      server.closeRooms();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      rmSync(directory, { recursive: true, force: true });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    const port = server.address().port;
    const reader = joinRoom(t, 'ws://127.0.0.1:' + port, owner);
    const writer = joinRoom(t, 'ws://127.0.0.1:' + port, editor);
    await Promise.all([reader.ready, writer.ready]);
    writer.source().insert(0, pendingText);
    await until(() => reader.source()?.toString() === pendingText + savedText, t.signal);
    const draft = observer.prepare('SELECT payload, digest FROM latex_working_drafts WHERE project_id=?');
    assert.equal(draft.get(projectId), undefined);

    upload = request({ hostname: '127.0.0.1', port, method: 'PUT', path: '/api/latex/projects/uploading/snapshot',
      headers: { Origin: origin, Cookie: owner.cookie, Expect: '100-continue', 'Content-Type': 'application/octet-stream',
        'Content-Length': '2', 'Idempotency-Key': 'independent-upload', 'X-Strata-Expected-Revision': '1' } });
    const admitted = once(upload, 'continue', { signal: t.signal });
    upload.flushHeaders();
    await admitted;
    upload.write('A');
    // Also make the first write contend for SQLite. Recovery cannot depend on
    // the final byte of an unrelated upload arriving before the shutdown timer.
    observer.exec('BEGIN IMMEDIATE');
    const stop = new AbortController();
    const waiting = server.quiesceAccountWrites({ signal: stop.signal });
    try { await wait(60); }
    finally { observer.exec('ROLLBACK'); }
    const limit = AbortSignal.timeout(2500);
    while (!draft.get(projectId) && !limit.aborted) await wait(15);
    stop.abort();
    assert.deepEqual(await waiting, { status: 'held', reason: 'account-drain-interrupted', pendingRequests: 1 });
    const stored = draft.get(projectId);
    assert.ok(stored, 'the edit observed by the other peer should already be on disk');
    assert.equal(createHash('sha256').update(stored.payload).digest('hex'), stored.digest);
    assert.equal(sourceFrom(stored.payload).files['main.tex'], pendingText + savedText);
    assert.equal(observer.prepare('SELECT revision FROM latex_projects WHERE id=?').get(projectId).revision, 1);

    const response = once(upload, 'response', { signal: t.signal });
    upload.end('B');
    const [completed] = await response;
    completed.resume();
    assert.equal(completed.statusCode, 200);
    assert.deepEqual(await server.quiesceAccountWrites({ signal: t.signal }),
      { status: 'quiescent', checkedRooms: 1, heldRooms: 0, unprovenDiscards: 0 });
    assert.deepEqual(draft.get(projectId), stored);
  });

test('maintenance retains a failed pre-cutoff room draft and verifies its cold SQLite readback on retry',
  { timeout: 10_000 }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'latex-room-maintenance-'));
    const databasePath = join(directory, 'account.sqlite');
    let time = clock - 1;
    const now = () => time;
    const sessions = openLatexAccountSessions(databasePath, now);
    let owner, editor;
    try {
      owner = seedAccount(sessions, 'Maintenance owner');
      editor = seedAccount(sessions, 'Maintenance editor');
    } finally { sessions.close(); }
    const quotaUsagePilot = { accountIds: [owner.accountId], enforce: true };
    const seed = new Y.Doc();
    const initial = openLatexCloudStore(databasePath, { now, quotaUsagePilot });
    try {
      putProject(seed, { title: 'Maintenance fixture', engine: 'pdflatex', main: 'main.tex', files: { 'main.tex': savedText } });
      initial.provisionProject({ projectId, title: 'Maintenance fixture', ownerId: owner.accountId,
        members: [{ accountId: editor.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(seed) });
    } finally { initial.close(); seed.destroy(); }
    const observer = new DatabaseSync(databasePath);
    const server = createLatexAccountServer({ siteOrigin: origin, apiOrigin: api, databasePath, now, quotaUsagePilot,
      enableWriteQuiescence: true, workingDraftMs: 60_000,
      identity: { authorizationUrl: () => 'https://identity.example.test/', exchangeCode() { assert.fail(); } } });
    t.after(async () => {
      observer.exec('DROP TRIGGER IF EXISTS rehearsal_unavailable');
      server.closeRooms();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      observer.close();
      rmSync(directory, { recursive: true, force: true });
    });
    assert.equal(observer.prepare(`UPDATE latex_project_lifecycle_projects SET state='temporary', temporary_since=?, recovery_days=7
      WHERE owner_id=? AND project_id=?`).run(clock - 30 * dayMs, owner.accountId, projectId).changes, 1);
    const draft = observer.prepare('SELECT payload, digest FROM latex_working_drafts WHERE project_id=?');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    const http = `http://127.0.0.1:${server.address().port}`;
    const ws = http.replace('http:', 'ws:');
    const watching = joinRoom(t, ws, owner);
    const editing = joinRoom(t, ws, editor);
    await Promise.all([watching.ready, editing.ready]);
    editing.doc.getMap('files').get('main.tex').insert(0, pendingText);
    await until(() => watching.source()?.toString() === pendingText + savedText, t.signal);
    assert.equal(draft.get(projectId), undefined);

    observer.exec(`CREATE TRIGGER rehearsal_unavailable BEFORE INSERT ON latex_working_drafts BEGIN
      SELECT RAISE(ABORT, 'synthetic disk write refusal');
    END`);
    time = clock;
    assert.deepEqual(await server.quiesceAccountWrites(), { status: 'held', reason: 'room-durability-unverified',
      checkedRooms: 1, heldRooms: 1, unprovenDiscards: 0 });
    assert.equal(draft.get(projectId), undefined);
    assert.equal(watching.source().toString(), pendingText + savedText);
    assert.equal(await refusal(ws, editor, t.signal), 503);
    const denied = await fetch(http + snapshotPath, { headers: { Cookie: owner.cookie }, signal: t.signal });
    assert.equal(denied.status, 503);
    editing.doc.getMap('files').get('main.tex').insert(0, '% Absent from durable state.\n');

    observer.exec('DROP TRIGGER rehearsal_unavailable; BEGIN IMMEDIATE');
    try {
      const signal = AbortSignal.timeout(100);
      assert.deepEqual(await server.quiesceAccountWrites({ signal }),
        { status: 'held', reason: 'account-drain-interrupted' });
      assert.equal(draft.get(projectId), undefined);
    } finally { observer.exec('ROLLBACK'); }

    observer.exec('BEGIN IMMEDIATE');
    const unlock = wait(50).then(() => observer.exec('ROLLBACK'));
    let resumed;
    try { resumed = await server.quiesceAccountWrites({ signal: t.signal }); }
    finally { await unlock; }
    assert.deepEqual(resumed, { status: 'quiescent', checkedRooms: 1, heldRooms: 0, unprovenDiscards: 0 });
    const { payload, digest } = draft.get(projectId);
    assert.equal(createHash('sha256').update(payload).digest('hex'), digest);
    assert.equal(sourceFrom(payload).files['main.tex'], pendingText + savedText);
    assert.equal(await refusal(ws, owner, t.signal), 503);
  });

test('signed recovery closes collaboration after the cutoff, drains the accepted room edit and retains the saved export', { timeout: 12_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'latex-room-quota-'));
  const databasePath = join(directory, 'account.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let time = clock - 1;
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  let owner, editor, viewer;
  try {
    owner = seedAccount(sessions, 'Owner');
    editor = seedAccount(sessions, 'Editor');
    viewer = seedAccount(sessions, 'Viewer');
  } finally { sessions.close(); }
  const quotaUsagePilot = { accountIds: [owner.accountId], enforce: true };
  const seed = new Y.Doc();
  const initial = openLatexCloudStore(databasePath, { now, quotaUsagePilot,
    mcpOAuthGrants: { resource, clientIds: [app.clientId], clientRedirects: [app] } });
  let mcpToken;
  try {
    putProject(seed, { title: 'Recovery fixture', engine: 'pdflatex', main: 'main.tex', files: { 'main.tex': savedText } });
    initial.provisionProject({ projectId, title: 'Recovery fixture', ownerId: owner.accountId,
      members: [{ accountId: editor.accountId, role: 'editor' }, { accountId: viewer.accountId, role: 'viewer' }], payload: Y.encodeStateAsUpdate(seed) });
    mcpToken = approveReviewClient(initial, owner);
  } finally { initial.close(); seed.destroy(); }

  const db = new DatabaseSync(databasePath);
  t.after(() => db.close());
  // Start immediately before an existing temporary project's scheduled date, without synthetic large binaries.
  const mark = db.prepare(`UPDATE latex_project_lifecycle_projects SET state='temporary', temporary_since=?, recovery_days=7
    WHERE owner_id=? AND project_id=?`);
  assert.equal(mark.run(clock - 30 * dayMs, owner.accountId, projectId).changes, 1);
  const phase = db.prepare('SELECT state, generation FROM latex_project_lifecycle_projects WHERE owner_id=? AND project_id=?');
  const storedDraft = db.prepare('SELECT payload FROM latex_working_drafts WHERE project_id=?');
  const server = createLatexAccountServer({ siteOrigin: origin, apiOrigin: api, databasePath, now,
    quotaUsagePilot, enablePublicAccount: true, enableMcp: true, mcpOAuthClients: [app], workingDraftMs: 1_500, maxClientsPerRoom: 2,
    identity: { authorizationUrl: () => 'https://identity.example.test/', exchangeCode() { throw new Error('Use fixture sessions.'); } },
  });
  t.after(async () => {
    server.closeRooms();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const http = `http://127.0.0.1:${server.address().port}`;
  const sdk = new Client({ name: 'Recovery test', version: '1.0.0' });
  t.after(() => sdk.close());
  await sdk.connect(new StreamableHTTPClientTransport(new URL('/mcp', http),
    { requestInit: { headers: { Authorization: 'Bearer ' + mcpToken } } }));
  async function mcp(name, input, error) {
    const result = await sdk.callTool({ name, arguments: { projectId, ...input } });
    assert.equal(Boolean(result.isError), Boolean(error), result.content?.[0]?.text);
    if (error) assert.equal(result.structuredContent.error, error);
    return result.structuredContent;
  }
  const ws = http.replace('http:', 'ws:');
  const membership = `/api/latex/projects/${projectId}/membership`;
  const review = `/api/latex/projects/${projectId}/review`;
  const tasks = `/api/latex/projects/${projectId}/ai-tasks`;
  const signed = actor => ({ Origin: origin, Cookie: actor.cookie, 'X-Strata-Checkpoint-Owner': actor.checkpointOwner });
  async function signedPost(path, actor, action, operationId, status) {
    const response = await fetch(http + path, { method: 'POST', headers: {
      ...signed(actor), 'Content-Type': 'application/json', 'Idempotency-Key': operationId,
    }, body: JSON.stringify(action), signal: t.signal });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  const quote = 'Saved manuscript.';
  const from = savedText.indexOf(quote);
  const comment = { type: 'thread', revision: 1, body: 'Before the cutoff',
    anchor: { path: 'main.tex', from, to: from + quote.length, quote }, aiAccess: true };
  const original = await signedPost(review, editor, comment, 'initial-review', 201);
  const taskAction = { type: 'create', revision: 1, threadIds: [original.id], instructions: 'Review this passage' };
  const queued = await signedPost(tasks, owner, taskAction, 'initial-task', 201);
  // A task can retain its former charging owner when project ownership changes.
  assert.equal(db.prepare('UPDATE latex_ai_tasks SET owner_id = ? WHERE project_id = ? AND task_id = ?')
    .run(viewer.accountId, projectId, queued.task.id).changes, 1);
  const mcpComment = { operationId: 'initial-mcp-comment', revision: 1, path: 'main.tex', quote, body: 'AI discussion before the cutoff' };
  const initialMcpComment = await mcp('create_comment', mcpComment);
  const proposal = { taskId: queued.task.id, baseRevision: 1, changes: [{ threadId: original.id, before: quote, after: 'Recovered manuscript.' }],
    rationale: 'Review a replacement', operationId: 'initial-mcp-proposal' };
  const originalProposal = await mcp('submit_review_proposal', proposal);
  const evidence = { taskId: queued.task.id, threadId: original.id, expectedRevision: 1, operationId: 'pending-evidence',
    title: 'Source note', why: 'To support the manuscript review.', kind: 'note', data: { text: 'A synthetic evidence note.' } };
  const approvedInput = { ...evidence, operationId: 'approved-evidence' };
  const stagedEvidence = await mcp('attach_evidence', evidence);
  const toApprove = await mcp('attach_evidence', approvedInput);
  assert.equal(stagedEvidence.state, 'pending');
  const evidencePath = (attachment) => tasks + '/' + attachment.taskId + '/evidence-proposals/' + attachment.id;
  const approveEvidence = { decision: 'approve', expectedRevision: 1 };
  const approvedEvidence = await signedPost(evidencePath(toApprove), owner, approveEvidence, 'approve-before-cutoff', 200);
  assert.equal(approvedEvidence.receipt.state, 'approved');
  const evidenceRows = db.prepare(`SELECT id, state, payload IS NOT NULL AS hasPayload FROM latex_cloud_evidence_proposals
    WHERE project_id = ? AND task_id = ? ORDER BY rowid`);
  async function membershipView(include, actor, status, body, marker = actor?.checkpointOwner) {
    const response = await fetch(http + membership + '?include=' + include, { signal: t.signal,
      headers: { Origin: origin, ...(actor && { Cookie: actor.cookie }), ...(marker && { 'X-Strata-Checkpoint-Owner': marker }) } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), body);
  }
  const admission = (...args) => membershipView('room-admission', ...args);
  const roomAccess = (...args) => membershipView('room-access', ...args);
  const first = joinRoom(t, ws, owner);
  const second = joinRoom(t, ws, editor);
  await Promise.all([first.ready, second.ready]);
  await admission(editor, 200, { version: 1, roomAdmission: 'full' });
  await roomAccess(editor, 200, { version: 1, recoveryReadOnly: false });
  assert.equal(first.source().toString(), savedText);
  second.source().insert(0, pendingText);
  await until(() => first.source().toString() === pendingText + savedText, t.signal);
  assert.equal(storedDraft.get(projectId), undefined);
  const ordinarySave = Y.encodeStateAsUpdate(second.doc);
  const closed = Promise.all([first, second].map(peer => {
    peer.provider.shouldConnect = false;
    return once(peer.provider.ws, 'close', { signal: t.signal });
  }));
  void closed.catch(() => {});
  const before = phase.get(owner.accountId, projectId);
  time = clock;
  await admission(null, 401, { error: 'sign-in-required' });
  await admission(viewer, 403, { error: 'edit-access-required' });
  await admission(editor, 409, { error: 'review-session-changed' }, owner.checkpointOwner);
  await roomAccess(null, 401, { error: 'sign-in-required' });
  await roomAccess(viewer, 403, { error: 'edit-access-required' });
  await roomAccess(editor, 409, { error: 'review-session-changed' }, owner.checkpointOwner);
  assert.deepEqual(phase.get(owner.accountId, projectId), before);
  const readOnly = { error: 'project-recovery-read-only' };
  // An ordinary rejected review write observes the cutoff while the prior room still occupies both seats.
  assert.deepEqual(await signedPost(review, editor, { ...comment, aiAccess: false }, 'fresh-comment-in-recovery', 423), readOnly);
  await admission(editor, 200, { version: 1, roomAdmission: 'recovery-read-only' });
  await roomAccess(editor, 200, { version: 1, recoveryReadOnly: true });
  assert.deepEqual({ ...phase.get(owner.accountId, projectId) }, { state: 'recovery', generation: before.generation + 1 });
  const plain = await fetch(http + membership, { headers: { Cookie: editor.cookie }, signal: t.signal });
  assert.equal((await plain.json()).role, 'editor');
  const save = await fetch(http + snapshotPath, { method: 'PUT', headers: { Origin: origin, Cookie: owner.cookie,
    'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'boundary-save', 'X-Strata-Expected-Revision': '1',
  }, body: ordinarySave, signal: t.signal });
  assert.equal(save.status, 423);
  assert.equal((await save.json()).error, 'project-recovery-read-only');
  assert.deepEqual(await signedPost(review, editor, comment, 'initial-review', 200), original);
  const retainedTask = await signedPost(tasks, owner, taskAction, 'initial-task', 200);
  assert.deepEqual(retainedTask.task, queued.task);
  assert.deepEqual(await mcp('create_comment', mcpComment), { ...initialMcpComment, replayed: true });
  assert.deepEqual(await mcp('submit_review_proposal', proposal), originalProposal);
  await mcp('create_comment', { ...mcpComment, operationId: 'fresh-mcp-comment' }, readOnly.error);
  await mcp('suggest', { expectedRevision: 1, path: 'main.tex', quote, replacement: 'Recovered manuscript.',
    rationale: 'Review this change', operationId: 'fresh-mcp-suggestion' }, readOnly.error);
  await mcp('post_review_reply', { taskId: queued.task.id, threadId: original.id, expectedRevision: 1,
    body: 'A fresh AI reply', operationId: 'fresh-mcp-reply' }, readOnly.error);
  await mcp('submit_review_proposal', { ...proposal, operationId: 'fresh-mcp-proposal' }, readOnly.error);
  assert.equal((await mcp('get_comment', { id: initialMcpComment.commentId, expectedRevision: 1 })).discussion[0].body, mcpComment.body);

  assert.deepEqual(await mcp('attach_evidence', evidence), stagedEvidence);
  assert.deepEqual(await mcp('attach_evidence', approvedInput), approvedEvidence.receipt);
  assert.deepEqual(await signedPost(evidencePath(toApprove), owner, approveEvidence, 'approve-before-cutoff', 200), approvedEvidence);
  await mcp('attach_evidence', { ...evidence, operationId: 'fresh-evidence-in-recovery' }, readOnly.error);
  assert.deepEqual(await signedPost(evidencePath(stagedEvidence), owner, approveEvidence, 'approve-in-recovery', 423), readOnly);
  assert.deepEqual(evidenceRows.all(projectId, queued.task.id).map(row => ({ ...row })), [
    { id: stagedEvidence.id, state: 'pending', hasPayload: 1 },
    { id: toApprove.id, state: 'approved', hasPayload: 1 },
  ]);
  const declined = await signedPost(evidencePath(stagedEvidence), owner, { decision: 'decline' }, 'decline-in-recovery', 200);
  assert.equal(declined.receipt.state, 'declined');
  const revoked = await signedPost(evidencePath(toApprove), owner, { decision: 'revoke' }, 'revoke-in-recovery', 200);
  assert.equal(revoked.receipt.state, 'revoked');
  assert.deepEqual(revoked.receipt.decision, approvedEvidence.receipt.decision);
  assert.deepEqual(evidenceRows.all(projectId, queued.task.id).map(row => ({ ...row })), [
    { id: stagedEvidence.id, state: 'declined', hasPayload: 0 },
    { id: toApprove.id, state: 'revoked', hasPayload: 0 },
  ]);

  assert.deepEqual(await signedPost(review, owner,
    { type: 'reply', threadId: original.id, expectedAiAccessEventId: original.id, body: 'A new reply' },
    'fresh-reply-in-recovery', 423), readOnly);
  assert.deepEqual(await signedPost(review, owner, { type: 'resolve', threadId: original.id }, 'resolve-in-recovery', 423), readOnly);
  assert.deepEqual(await signedPost(tasks, owner, taskAction, 'fresh-task-in-recovery', 423), readOnly);
  const withdrawal = await signedPost(review, editor,
    { type: 'ai-access', threadId: original.id, expectedAiAccessEventId: original.id, aiAccess: false }, 'withdraw-ai-in-recovery', 201);
  assert.equal(withdrawal.aiAccess, false);
  assert.deepEqual(await signedPost(review, owner,
    { type: 'ai-access', threadId: original.id, expectedAiAccessEventId: withdrawal.id, aiAccess: true }, 'expand-ai-in-recovery', 423), readOnly);
  const canceled = await signedPost(tasks, owner, { type: 'cancel', taskId: queued.task.id }, 'cancel-task-in-recovery', 200);
  assert.equal(canceled.task.status, 'canceled');
  const retained = await fetch(http + review + '?after=0', { headers: signed(editor), signal: t.signal });
  assert.equal(retained.status, 200);
  assert.deepEqual((await retained.json()).events.map(({ id }) => id), [original.id, initialMcpComment.commentId, withdrawal.id]);
  assert.deepEqual({ ...phase.get(owner.accountId, projectId) }, { state: 'recovery', generation: before.generation + 1 });
  time = clock - 1;
  await admission(owner, 200, { version: 1, roomAdmission: 'recovery-read-only' });
  assert.deepEqual(await Promise.all([refusal(ws, owner, t.signal), refusal(ws, editor, t.signal)]), [403, 403]);
  await closed;
  await until(() => storedDraft.get(projectId)?.payload, t.signal);
  assert.equal(sourceFrom(storedDraft.get(projectId).payload).files['main.tex'], pendingText + savedText);
  assert.equal(phase.get(owner.accountId, projectId).state, 'recovery');

  const read = await fetch(http + snapshotPath, { headers: { Cookie: owner.cookie }, signal: t.signal });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('x-strata-project-revision'), '1');
  const current = sourceFrom(new Uint8Array(await read.arrayBuffer()));
  assert.equal(current.files['main.tex'], savedText);
  const zip = await exportProject(current);
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.equal(strFromU8(files['main.tex']), savedText);

  time = clock + 1;
  const restore = { type: 'restore', projectId, priority: 0 };
  const quota = '/api/latex/project-quota';
  const preview = await signedPost(quota, owner, { intent: 'preview', action: restore }, 'restore-preview', 200);
  assert.equal(preview.kind, 'preview');
  const applied = await signedPost(quota, owner, {
    intent: 'confirm', action: restore, expectedGeneration: preview.generation, previewToken: preview.token, operationId: 'restore-review-project',
  }, 'restore-confirm', 200);
  assert.equal(applied.kind, 'applied');
  assert.equal(phase.get(owner.accountId, projectId).state, 'kept');
  await roomAccess(owner, 200, { version: 1, recoveryReadOnly: false });
  await roomAccess(editor, 200, { version: 1, recoveryReadOnly: false });
  const reopened = await signedPost(review, editor, { ...comment, body: 'After explicit restore' }, 'restored-human-comment', 201);
  const resumed = await mcp('create_comment', { ...mcpComment, operationId: 'restored-mcp-comment' });
  assert.ok(resumed.commentId > reopened.id);
  const restoredTask = await signedPost(tasks, owner, { ...taskAction, threadIds: [reopened.id] }, 'restored-task', 201);
  const restoredEvidence = await mcp('attach_evidence', { ...evidence, taskId: restoredTask.task.id,
    threadId: reopened.id, operationId: 'restored-evidence' });
  assert.equal(restoredEvidence.state, 'pending');
  assert.equal((await signedPost(evidencePath(restoredEvidence), owner, approveEvidence, 'approve-after-restore', 200)).receipt.state, 'approved');
});
