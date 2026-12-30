import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PDFDocument } from 'pdf-lib';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { utils as xlsx, write as writeWorkbook } from 'xlsx';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';
import {
  maxSavedImageEvidenceBytes, savedImageEvidenceAccept, savedImageEvidenceMediaType,
} from '../../src/latex/savedImageEvidence.js';
import { savedWorksheetProjectEditors, savedWorksheetTeamEvidenceMediaType, savedWorksheetVisibilityAccept } from '../../src/latex/savedWorksheetEvidence.js';
import { savedPdfVisibilityAccept } from '../../src/latex/savedPdfEvidence.js';

const siteOrigin = 'https://workbench.file-evidence.example.test';
const apiOrigin = 'https://api.file-evidence.example.test';
const resource = apiOrigin + '/mcp';
const legacyResource = apiOrigin + '/api/latex/mcp';
const clientId = 'file-evidence-fixture';
const redirectUri = 'https://client.file-evidence.example.test/callback';
const now = () => Date.parse('2026-12-04T16:00:00Z');
const projectId = 'file-evidence-paper';
const otherProjectId = 'other-paper';
const main = 'main.tex';
const filePath = 'data/observations.txt';
const fileText = '\uFEFFWeather 🌊\r\nNorth\t34\nSouth 31\r\n';
const replacementText = 'The replaced file is private.\n';
const nearbyPath = 'data/unshared.txt';
const nearbyText = 'This neighboring document remains private.';
const quote = 'The weather observations support this reading.';
const hash = value => createHash('sha256').update(value).digest('hex');

async function fixture(t, { extraFiles = {}, textFiles = {}, manuscript = quote + '\n', threadQuote = quote, quotaClock } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-file-evidence-'));
  const databasePath = join(directory, 'cloud.sqlite');
  const fixtureNow = quotaClock ?? now;
  const sessions = openLatexAccountSessions(databasePath, fixtureNow);
  let cloud;
  const connections = [];
  const doc = new Y.Doc();
  let server;
  let local;
  async function stop() {
    await Promise.all(connections.splice(0).map(client => client.close()));
    server?.closeRooms();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  async function restart(create = createLatexAccountServer) {
    await stop();
    server = create(options);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    local = 'http://127.0.0.1:' + server.address().port;
  }
  t.after(async () => {
    await stop();
    doc.destroy();
    cloud?.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  function account(subject) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.example.test', subject }, { state: flow.state });
    const principal = sessions.principal(token);
    return { token, principal, headers: { Cookie: '__Host-strata-latex-session=' + token,
      'X-Strata-Checkpoint-Owner': accountCheckpointOwner(token, principal) } };
  }
  const owner = account('owner');
  const editor = account('editor');
  const viewer = account('viewer');
  const outsider = account('outsider');
  const quotaUsagePilot = quotaClock && { accountIds: [owner.principal.accountId], enforce: true };
  cloud = openLatexCloudStore(databasePath, { now: fixtureNow, quotaUsagePilot, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } });
  const unexpected = () => assert.fail('This evidence test does not call an identity provider or object store.');
  const options = { siteOrigin, apiOrigin, databasePath, now: fixtureNow, quotaUsagePilot, enableMcp: true,
    mcpOAuthClients: [{ clientId, name: 'Evidence fixture', redirectUris: [redirectUri] }],
    identity: { authorizationUrl: unexpected, exchangeCode: unexpected },
    snapshotObjects: { locate: unexpected, open: unexpected } };
  const members = [{ accountId: editor.principal.accountId, role: 'editor' }, { accountId: viewer.principal.accountId, role: 'viewer' }];
  const assets = Object.fromEntries(Object.entries(extraFiles).map(([path, value]) => [path, new Uint8Array(value)]));
  putProject(doc, { title: 'Shared field evidence', main, files: { [main]: manuscript, [filePath]: fileText,
    [nearbyPath]: nearbyText, 'data/too-large.txt': '波'.repeat(1366), 'data/at-limit.txt': 'x'.repeat(4096),
    'data/metadata.txt': new Uint8Array([80, 68, 70]), 'data/figure.png': new Uint8Array([137, 80, 78, 71]), ...textFiles, ...assets } });
  const payload = Y.encodeStateAsUpdate(doc);
  const head = cloud.provisionProject({ projectId, ownerId: owner.principal.accountId, title: 'Shared field evidence', members, payload }).receipt;
  const other = new Y.Doc();
  try {
    putProject(other, { title: 'Separate manuscript', main, files: { [main]: 'A neighboring project.' } });
    cloud.provisionProject({ projectId: otherProjectId, ownerId: owner.principal.accountId, title: 'Separate manuscript', members,
      payload: Y.encodeStateAsUpdate(other) });
  } finally { other.destroy(); }
  const from = manuscript.indexOf(threadQuote);
  assert.ok(from >= 0);
  const { event: { threadId } } = cloud.commitReviewAction(owner.principal, projectId, 'review-thread', {
    type: 'thread', aiAccess: true, revision: 1, anchor: { path: main, from, to: from + threadQuote.length, quote: threadQuote },
    body: 'Check the saved measurements.',
  }, 'Owner');
  function createTask(operationId, actor = owner) {
    return cloud.commitAiTask(actor.principal, projectId, operationId, {
      type: 'create', revision: 1, threadIds: [threadId], instructions: 'Read only the explicitly shared evidence.',
    }, sessions.displayName(actor.principal)).task;
  }
  const task = createTask('evidence-task');
  const otherTask = createTask('other-evidence-task', editor);
  const { grant } = cloud.updateAiHostAccess(owner.principal, projectId, task.id, legacyResource, true);
  cloud.claimAiTask(legacyResource, grant.token);

  await restart();
  const projectApi = '/api/latex/projects/' + projectId;
  const taskApi = projectApi + '/ai-tasks/' + task.id;
  const endpoint = taskApi + '/shared-file-evidence';
  function request(actor, method, path = endpoint, body, operationId) {
    return fetch(local + path, { method, headers: { ...actor?.headers, Origin: siteOrigin,
      ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': operationId }) },
    ...(body && { body: JSON.stringify(body) }) });
  }

  return {
    owner, editor, viewer, outsider, head, cloud, endpoint, taskApi, doc, task, otherTask, databasePath, request, restart,
    room(actor) {
      const url = new URL('/api/latex/rooms/' + projectId, local);
      url.protocol = 'ws:';
      const socket = new WebSocket(url, { headers: { ...actor.headers, Origin: siteOrigin } });
      t.after(() => socket.terminate());
      return socket;
    },
    input: { threadId, revision: head.headRevision, snapshotId: head.snapshotId, path: filePath, sha256: hash(fileText) },
    legacy: grant.token,
    pat(actor, permissions = ['review', 'evidence']) {
      return cloud.mcpPersonalTokens.create(actor.principal, { name: 'File evidence test token', projectIds: [projectId], permissions, days: 7 });
    },
    oauth(actor, scope, files = []) {
      const authorization = cloud.mcpOAuthGrants.authorization;
      const codeVerifier = 'v'.repeat(48);
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      const { requestId } = authorization.start({ clientId, redirectUri, resource, scope: 'review:read', responseType: 'code',
        codeChallenge, codeChallengeMethod: 'S256' });
      const { confirmation, sourceFiles } = authorization.open(requestId, actor.token, scope);
      const sourceFileIndexes = files.map(path => {
        const index = sourceFiles.indexOf(path);
        assert.ok(index >= 0);
        return index;
      });
      const { code } = authorization.decide(requestId, actor.token, { ...scope, sourceFileIndexes, confirmation, decision: 'approve' });
      return authorization.exchange({ clientId, redirectUri, resource, code, codeVerifier }).access_token;
    },
    async client(token, path = '/mcp') {
      const client = new Client({ name: 'File evidence SDK fixture', version: '1.0.0' });
      connections.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(local + path), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }));
      return client;
    },
    async removeViewer() {
      const member = accountProjectMemberId(projectId, viewer.principal.accountId);
      const { members } = await responseOf(await request(owner, 'GET', projectApi + '/sharing'), 200);
      const removalId = members.find(item => item.id === member)?.removalId;
      assert.match(removalId, /^[A-Za-z0-9_-]{43}$/u);
      return request(owner, 'DELETE', projectApi + '/sharing/members/' + removalId);
    },
  };
}

async function responseOf(response, status) {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return body ? JSON.parse(body) : undefined;
}

const tools = async client => (await client.listTools()).tools.map(({ name }) => name);
const evidence = (client, taskId, extra) => client.callTool({ name: 'get_evidence', arguments: { projectId, taskId, ...extra } });

test('shares only the reviewed physical page quote with current modern evidence access', async t => {
  const path = 'assets/source-notes.pdf';
  const unrelated = 'chapters/unshared.tex';
  const quote = 'The calibration line was measured at noon.';
  const repeated = 'Duplicate reference.';
  const sentinel = 'PRIVATE_CALIBRATION_4271';
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([400, 300]);
  const second = pdf.addPage([400, 300]);
  first.drawText(quote, { x: 30, y: 250, size: 12 });
  first.drawText(sentinel, { x: 30, y: 220, size: 12 });
  second.drawText(quote, { x: 30, y: 250, size: 12 });
  second.drawText(repeated, { x: 30, y: 220, size: 12 });
  second.drawText(repeated, { x: 30, y: 200, size: 12 });
  const bytes = await pdf.save();
  const space = await fixture(t, { extraFiles: { [path]: bytes }, textFiles: { [unrelated]: 'A separate file.' } });
  const { owner, editor, viewer, outsider, head, cloud, doc, task, otherTask, taskApi, input, request, restart, databasePath } = space;
  const endpoint = taskApi + '/shared-pdf-evidence';
  const visibility = '/api/latex/projects/' + projectId + '/mcp-file-visibility';
  const withProfile = (accept) => ({ ...owner, headers: { ...owner.headers, Accept: accept } });
  const pdfOwner = withProfile(savedPdfVisibilityAccept);
  const worksheetOwner = withProfile(savedWorksheetVisibilityAccept);
  await responseOf(await request(owner, 'GET', endpoint), 404);
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  await responseOf(await request(null, 'GET', endpoint), 401);
  await responseOf(await request(editor, 'GET', endpoint), 404);
  await responseOf(await request({ headers: { Cookie: owner.headers.Cookie } }, 'GET', endpoint), 409);
  const oldProfile = await responseOf(await request(worksheetOwner, 'GET', visibility), 200);
  assert.ok(!oldProfile.files.some(file => file.path === path));
  const profile = await responseOf(await request(pdfOwner, 'GET', visibility), 200);
  assert.ok(profile.files.some(file => file.path === path && file.visible));
  const state = await responseOf(await request(owner, 'GET', endpoint), 200);
  assert.deepEqual(state, { projectId, taskId: task.id, savedHead: { snapshotId: head.snapshotId, revision: 1 }, epoch: 0, attachments: [] });
  const selection = { ...state.savedHead, threadId: input.threadId, path, epoch: state.epoch, page: 1, quote };
  const preview = (data, actor = owner) => request(actor, 'POST', endpoint + '/preview', data);
  const share = (data, operation) => request(owner, 'POST', endpoint, data, operation);
  await responseOf(await preview(selection, editor), 404);
  await responseOf(await preview({ ...selection, quote: repeated, page: 2 }), 422);
  await responseOf(await preview({ ...selection, quote: 'A sentence absent from the file.' }), 422);
  await responseOf(await preview({ ...selection, page: 0 }), 400);
  const matched = await responseOf(await preview(selection), 200);
  const { projectionSha256 } = matched;
  assert.match(projectionSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(matched, { ...selection, sha256: hash(bytes), source: 'pdf-text-layer', projectionSha256 });
  const confirmation = { ...selection, sha256: matched.sha256, projectionSha256 };
  assert.equal((await responseOf(await share({ ...confirmation, page: 2 }, 'wrong-page-proof'), 409)).error,
    'cloud-evidence-source-changed');
  const { receipt } = await responseOf(await share(confirmation, 'share-excerpt'), 201);
  assert.equal(receipt.kind, 'pdf_excerpt');
  assert.equal(receipt.page, 1);
  assert.equal(receipt.source, 'pdf-text-layer');
  assert.equal(receipt.quote, undefined);
  assert.deepEqual(await responseOf(await share(confirmation, 'share-excerpt'), 200), { receipt });

  const detail = endpoint + '/' + receipt.id;
  const exactDetail = async () => {
    const response = await request(owner, 'GET', detail);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await responseOf(response, 200), { receipt, quote });
  };
  const missingDetail = async (path = detail) => {
    assert.deepEqual(await responseOf(await request(owner, 'GET', path), 404), { error: 'cloud-evidence-missing' });
  };
  await exactDetail();
  assert.deepEqual((await responseOf(await request(owner, 'GET', endpoint), 200)).attachments, [receipt]);
  assert.deepEqual(await responseOf(await request(null, 'GET', detail), 401), { error: 'sign-in-required' });
  for (const actor of [editor, viewer, outsider]) {
    assert.deepEqual(await responseOf(await request(actor, 'GET', detail), 404), { error: 'not-found' });
  }
  assert.throws(() => cloud.readCloudPdfExcerptEvidence(editor.principal, projectId, task.id, receipt.id), { code: 'access-denied' });
  const stale = { headers: { ...owner.headers, 'X-Strata-Checkpoint-Owner': editor.headers['X-Strata-Checkpoint-Owner'] } };
  assert.deepEqual(await responseOf(await request(stale, 'GET', detail), 409), { error: 'review-session-changed' });
  assert.deepEqual(await responseOf(await request(owner, 'GET', detail + '?preview=1'), 400), { error: 'cloud-evidence-input' });
  const preflight = await request({ headers: { 'Access-Control-Request-Method': 'GET',
    'Access-Control-Request-Headers': 'x-strata-checkpoint-owner' } }, 'OPTIONS', detail);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, DELETE');
  await missingDetail(detail.replace('/ai-tasks/' + task.id + '/', '/ai-tasks/' + otherTask.id + '/'));
  const anotherProject = detail.replace('/projects/' + projectId + '/', '/projects/' + otherProjectId + '/');
  assert.deepEqual(await responseOf(await request(owner, 'GET', anotherProject), 404), { error: 'not-found' });

  const sqlite = new DatabaseSync(databasePath);
  try {
    const payload = sqlite.prepare('SELECT payload FROM latex_cloud_pdf_excerpt_evidence WHERE id = ?').get(receipt.id).payload;
    const update = sqlite.prepare('UPDATE latex_cloud_pdf_excerpt_evidence SET payload = ? WHERE id = ?');
    update.run(JSON.stringify({ ...JSON.parse(payload), quote: 'Altered stored quote.' }), receipt.id);
    try { await missingDetail(); }
    finally { update.run(payload, receipt.id); }
  } finally { sqlite.close(); }
  await exactDetail();

  const pat = space.pat(editor, ['source', 'review', 'evidence']).token;
  const oauth = space.oauth(viewer, { projectIds: [projectId], allowEvidence: true });
  const reconnect = () => Promise.all([space.client(pat), space.client(oauth)]);
  let modern = await reconnect();
  const oldClient = await space.client(space.legacy, '/api/latex/mcp');
  const attachment = { attachmentId: receipt.id };
  assert.deepEqual((await oldClient.callTool({ name: 'list_review_evidence', arguments: {} })).structuredContent.evidence, []);
  assert.equal((await modern[0].callTool({ name: 'read', arguments: { projectId, path } })).structuredContent.error,
    'manuscript-file-unavailable');
  const read = (client, id = receipt.id) => evidence(client, task.id, { attachmentId: id });
  const visible = async (client) => {
    assert.deepEqual((await evidence(client, task.id)).structuredContent.attachments, [receipt]);
    const selected = await read(client);
    assert.deepEqual(selected.structuredContent, { ...receipt, quote });
    assert.doesNotMatch(JSON.stringify(selected), /PRIVATE_CALIBRATION|Duplicate reference/u);
    assert.equal((await evidence(client, otherTask.id, attachment)).structuredContent.error, 'cloud-evidence-missing');
  };
  for (const client of modern) await visible(client);
  const change = (target, visible, revision, epoch, actor = pdfOwner) =>
    request(actor, 'POST', visibility, { path: target, visible, revision, epoch });
  await responseOf(await change(path, false, 1, 0, worksheetOwner), 400);
  await responseOf(await change(unrelated, false, 1, 0), 200);
  assert.equal((await responseOf(await share(confirmation, 'stale-projection'), 409)).error, 'mcp-file-visibility-conflict');
  for (const client of modern) await visible(client);
  await restart();
  await responseOf(await request(owner, 'GET', endpoint), 404);
  await responseOf(await request(owner, 'GET', detail), 404);
  modern = await reconnect();
  for (const client of modern) await visible(client);
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  modern = await reconnect();
  await exactDetail();
  const missing = async client => {
    const result = await read(client);
    assert.equal(result.structuredContent.error, 'cloud-evidence-missing');
    assert.doesNotMatch(JSON.stringify(result), /source-notes\.pdf|calibration line/u);
  };
  await responseOf(await change(path, false, 1, 1), 200);
  await missingDetail();
  assert.deepEqual((await responseOf(await request(owner, 'GET', endpoint), 200)).attachments, [receipt]);
  for (const client of modern) await missing(client);
  await responseOf(await change(path, true, 1, 2), 200);
  await exactDetail();
  for (const client of modern) await visible(client);
  projectMaps(doc).files.set(path, new Uint8Array(bytes));
  cloud.commitSnapshot(owner.principal, { projectId, operationId: 'same-bytes-new-pdf', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat });
  await responseOf(await change(path, true, 2, 3), 200);
  await missingDetail();
  for (const client of modern) await missing(client);
  assert.deepEqual(Buffer.from(projectMaps(doc).files.get(path)), Buffer.from(bytes));
  const revoked = await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 200);
  assert.deepEqual(await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 200), revoked);
  assert.deepEqual((await responseOf(await share(confirmation, 'share-excerpt'), 200)).receipt, { ...receipt, revokedAt: revoked.revokedAt });
  const reopened = await responseOf(await request(owner, 'GET', endpoint), 200);
  const nextSelection = { ...selection, ...reopened.savedHead, epoch: reopened.epoch };
  const nextPreview = await responseOf(await preview(nextSelection), 200);
  const { receipt: replacement } = await responseOf(await share({ ...nextSelection, sha256: nextPreview.sha256,
    projectionSha256: nextPreview.projectionSha256 }, 'share-current-pdf'), 201);
  const replacementDetail = endpoint + '/' + replacement.id;
  assert.deepEqual(await responseOf(await request(owner, 'GET', replacementDetail), 200), { receipt: replacement, quote });
  await responseOf(await request(owner, 'DELETE', replacementDetail), 200);
  await missingDetail(replacementDetail);
});

test('a worksheet projection that finishes after recovery starts cannot publish new evidence', async t => {
  const path = 'data/recovery.xlsx';
  const worksheet = xlsx.book_new();
  xlsx.book_append_sheet(worksheet, xlsx.aoa_to_sheet([[7, 3]]), 'Trials');
  const bytes = writeWorkbook(worksheet, { type: 'buffer', bookType: 'xlsx' });
  const cutoff = now();
  let time = cutoff - 1;
  const { owner, head, input, task, databasePath, cloud, request, restart, taskApi } = await fixture(t, {
    extraFiles: { [path]: bytes }, quotaClock: () => time,
  });
  const db = new DatabaseSync(databasePath);
  t.after(() => db.close());
  assert.equal(db.prepare(`UPDATE latex_project_lifecycle_projects SET state = 'temporary', temporary_since = ?, recovery_days = 7
    WHERE owner_id = ? AND project_id = ?`).run(cutoff - 30 * 24 * 60 * 60 * 1000, owner.principal.accountId, projectId).changes, 1);
  const selection = { threadId: input.threadId, snapshotId: head.snapshotId, revision: 1, epoch: 0, path, sheetIndex: 0, range: 'A1:B1' };
  const preview = await cloud.previewCloudWorksheetEvidence(owner.principal, projectId, task.id, selection, () => owner.principal);
  const action = { ...selection, sha256: preview.sha256, projectionSha256: preview.projectionSha256 };
  const share = (operationId) => cloud.shareCloudWorksheetEvidence(owner.principal, projectId, task.id, operationId,
    action, 'Owner', () => owner.principal);
  const { receipt } = await share('worksheet-before-cutoff');
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  const inFlight = share('worksheet-across-cutoff');
  time = cutoff;
  await assert.rejects(inFlight, { code: 'project-recovery-read-only' });
  await assert.rejects(share('worksheet-after-cutoff'), { code: 'project-recovery-read-only' });
  assert.deepEqual(await share('worksheet-before-cutoff'), { receipt });

  const endpoint = taskApi + '/shared-worksheet-evidence';
  const afterCutoff = await responseOf(await request(owner, 'POST', endpoint, action, 'signed-worksheet-in-recovery'), 423);
  assert.deepEqual(afterCutoff, { error: 'project-recovery-read-only' });
  assert.deepEqual((await responseOf(await request(owner, 'GET', endpoint), 200)).attachments, [receipt]);
  const revoked = await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 200);
  assert.deepEqual(await share('worksheet-before-cutoff'), { receipt: { ...receipt, revokedAt: revoked.revokedAt } });
});

test('binds only an owner-reviewed saved worksheet range to existing modern evidence grants', async t => {
  const path = 'data/trials.xlsx';
  const draft = 'chapters/draft.tex';
  const sentinel = 'UNAPPROVED_CELL_182275';
  // Use a decimal marker that cannot occur in a random identifier or hexadecimal digest.
  const privateAmount = 182275.125;
  const workbook = xlsx.book_new();
  const sheet = xlsx.aoa_to_sheet([[], [sentinel, 6.375, 2.5, 3.875, privateAmount, privateAmount]]);
  sheet.B2.f = 'SUM(C2:D2)';
  sheet.E2.f = 'SUM(F2)';
  sheet.F2.f = "'Unapproved sheet'!A1";
  xlsx.book_append_sheet(workbook, sheet, 'Trials');
  xlsx.book_append_sheet(workbook, xlsx.aoa_to_sheet([[privateAmount, sentinel]]), 'Unapproved sheet');
  const bytes = Buffer.from(writeWorkbook(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const space = await fixture(t, { extraFiles: { [path]: bytes }, textFiles: { [draft]: 'Unrelated draft.' } });
  const { owner, editor, viewer, head, cloud, doc, task, otherTask, taskApi, input, request, restart } = space;
  const endpoint = taskApi + '/shared-worksheet-evidence';
  const visibility = '/api/latex/projects/' + projectId + '/mcp-file-visibility';
  const profiledOwner = { ...owner, headers: { ...owner.headers, Accept: savedWorksheetVisibilityAccept } };
  await responseOf(await request(owner, 'GET', endpoint), 404);
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  await responseOf(await request(null, 'GET', endpoint), 401);
  await responseOf(await request(editor, 'GET', endpoint), 404);
  await responseOf(await request(viewer, 'GET', endpoint), 404);
  await responseOf(await request({ headers: { Cookie: owner.headers.Cookie } }, 'GET', endpoint), 409);
  const old = await responseOf(await request(owner, 'GET', visibility), 200);
  assert.ok(!old.files.some(file => file.path === path));
  const current = await responseOf(await request(profiledOwner, 'GET', visibility), 200);
  assert.ok(current.files.some(file => file.path === path && file.visible));
  const state = await responseOf(await request(owner, 'GET', endpoint), 200);
  assert.deepEqual(state, { projectId, taskId: task.id, savedHead: { snapshotId: head.snapshotId, revision: 1 }, epoch: 0, attachments: [] });
  const selection = { ...state.savedHead, threadId: input.threadId, path, epoch: state.epoch };
  const preview = async (data, actor = owner) => responseOf(await request(actor, 'POST', endpoint + '/preview', data), 200);
  const metadata = await preview(selection);
  assert.deepEqual(metadata.sheets, [{ index: 0, name: 'Trials' }, { index: 1, name: 'Unapproved sheet' }]);
  assert.equal(metadata.cells, undefined);
  assert.equal(metadata.sha256, hash(bytes));
  await responseOf(await request(editor, 'POST', endpoint + '/preview', selection), 404);
  const range = { ...selection, sheetIndex: 0, range: 'B2:D2' };
  const approved = await preview(range);
  await assert.rejects(cloud.previewCloudWorksheetEvidence(owner.principal, projectId, task.id, range, () => null),
    { code: 'review-session-changed' });
  assert.deepEqual(approved.cells.map(({ address, value, formula, cacheStatus }) => [address, value, formula, cacheStatus]), [
    ['B2', '6.375', 'SUM(C2:D2)', 'present'], ['C2', '2.5', undefined, undefined], ['D2', '3.875', undefined, undefined],
  ]);
  const blocked = await preview({ ...range, range: 'E2:F2' });
  assert.deepEqual(blocked.cells, [{ address: 'E2', cacheStatus: 'withheld' }, { address: 'F2', cacheStatus: 'withheld' }]);
  const share = (body, operation) => request(owner, 'POST', endpoint, body, operation);
  const confirmation = { ...range, sha256: approved.sha256, projectionSha256: approved.projectionSha256 };
  assert.equal((await responseOf(await share({ ...confirmation, range: 'C2:D2' }, 'wrong-range-proof'), 409)).error,
    'cloud-evidence-source-changed');
  assert.equal((await responseOf(await share({ ...confirmation, threadId: 999 }, 'wrong-thread-proof'), 404)).error, 'not-found');
  const { receipt } = await responseOf(await share(confirmation, 'owner-reviewed-range'), 201);
  assert.equal(receipt.kind, 'worksheet_range');
  assert.equal(receipt.cellCount, 3);
  await responseOf(await request(owner, 'GET', endpoint + '/' + receipt.id), 405);
  assert.deepEqual(await responseOf(await share(confirmation, 'owner-reviewed-range'), 200), { receipt });
  assert.equal((await responseOf(await share({ ...confirmation, range: 'C2:D2' }, 'owner-reviewed-range'), 409)).error, 'operation-conflict');

  const personal = space.pat(editor, ['source', 'review', 'evidence']);
  const oauth = space.oauth(viewer, { projectIds: [projectId], allowEvidence: true });
  const reconnect = () => Promise.all([space.client(personal.token), space.client(oauth)]);
  let modern = await reconnect();
  const noEvidence = await space.client(space.pat(viewer, ['source', 'review']).token);
  const legacy = await space.client(space.legacy, '/api/latex/mcp');
  assert.ok(!(await tools(noEvidence)).includes('get_evidence'));
  const attachment = { attachmentId: receipt.id };
  async function visible(client) {
    const list = (await evidence(client, task.id)).structuredContent;
    assert.deepEqual(list.attachments, [receipt]);
    assert.equal(list.attachments[0].cells, undefined);
    const exact = (await evidence(client, task.id, attachment)).structuredContent;
    assert.deepEqual(exact, { ...receipt, cells: approved.cells });
    assert.doesNotMatch(JSON.stringify(exact), /UNAPPROVED_CELL/u);
    assert.equal(JSON.stringify(exact).includes(String(privateAmount)), false);
    const other = await evidence(client, otherTask.id, attachment);
    assert.equal(other.structuredContent.error, 'cloud-evidence-missing');
  }
  for (const client of modern) await visible(client);
  assert.deepEqual((await legacy.callTool({ name: 'list_review_evidence', arguments: {} })).structuredContent.evidence, []);
  assert.equal((await modern[0].callTool({ name: 'read', arguments: { projectId, path } })).structuredContent.error,
    'manuscript-file-unavailable');
  const change = (target, visible, revision, epoch) => request(profiledOwner, 'POST', visibility, { path: target, visible, revision, epoch });
  const stalePreview = cloud.previewCloudWorksheetEvidence(owner.principal, projectId, task.id, range, () => owner.principal);
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: draft, visible: false, revision: 1, epoch: 0 });
  await assert.rejects(stalePreview, { code: 'mcp-file-visibility-conflict' });
  assert.equal((await responseOf(await share(confirmation, 'stale-epoch'), 409)).error, 'mcp-file-visibility-conflict');
  for (const client of modern) await visible(client);
  await restart();
  await responseOf(await request(owner, 'GET', endpoint), 404);
  modern = await reconnect();
  for (const client of modern) await visible(client);
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  modern = await reconnect();
  const row = await responseOf(await request(owner, 'GET', endpoint), 200);
  assert.deepEqual(row.attachments, [receipt]);
  await responseOf(await change(path, false, 1, 1), 200);
  for (const client of modern) {
    assert.equal((await evidence(client, task.id, attachment)).structuredContent.error, 'cloud-evidence-missing');
  }
  await responseOf(await change(path, true, 1, 2), 200);
  for (const client of modern) await visible(client);
  const maps = projectMaps(doc);
  maps.files.set(path, new Uint8Array(bytes));
  cloud.commitSnapshot(owner.principal, { projectId, operationId: 'replace-same-workbook-bytes', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat });
  await responseOf(await change(path, true, 2, 3), 200);
  for (const client of modern) {
    const denied = await evidence(client, task.id, attachment);
    assert.equal(denied.structuredContent.error, 'cloud-evidence-missing');
    assert.doesNotMatch(JSON.stringify(denied), /trials\.xlsx|6\.375|B2:D2/u);
  }
  const revoked = await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 200);
  assert.deepEqual(await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 200), revoked);
  assert.deepEqual((await responseOf(await share(confirmation, 'owner-reviewed-range'), 200)).receipt, { ...receipt, revokedAt: revoked.revokedAt });
  assert.deepEqual(Buffer.from(maps.files.get(path)), bytes);
});

test('requires explicit team consent and a current authorized projection for saved worksheet readers', async t => {
  const path = 'data/team-measurements.xlsx';
  const draft = 'draft.tex';
  const workbook = xlsx.book_new();
  const sheet = xlsx.aoa_to_sheet([[], ['private', 9, 4, 5]]);
  sheet.B2.f = 'SUM(C2:D2)';
  xlsx.book_append_sheet(workbook, sheet, 'Measurements');
  const bytes = Buffer.from(writeWorkbook(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const space = await fixture(t, { extraFiles: { [path]: bytes }, textFiles: { [draft]: 'Another draft.' } });
  const { owner, editor, viewer, outsider, cloud, doc, task, otherTask, taskApi, request, restart } = space;
  await restart(options => createLatexAccountServer({ ...options, enableMcpFileVisibility: true }));
  const projectApi = '/api/latex/projects/' + projectId;
  const endpoint = taskApi + '/shared-worksheet-evidence';
  const audience = savedWorksheetProjectEditors;
  const accept = (actor, type) => ({ headers: { ...actor?.headers, Accept: type } });
  const team = actor => accept(actor, savedWorksheetTeamEvidenceMediaType);
  const preview = data => request(owner, 'POST', endpoint + '/preview', data);
  const share = (data, operation) => request(owner, 'POST', endpoint, data, operation);
  const { savedHead } = await responseOf(await request(owner, 'GET', endpoint), 200);
  const range = { ...savedHead, threadId: space.input.threadId, path, epoch: 0, sheetIndex: 0, range: 'B2:D2' };
  const approval = (selection, { sha256, projectionSha256 }) => ({ ...selection, sha256, projectionSha256 });
  await responseOf(await preview({ ...range, audience: 'all-project-members' }), 400);
  const appPreview = await responseOf(await preview(range), 200);
  const appApproval = approval(range, appPreview);
  const { receipt: appReceipt } = await responseOf(await share(appApproval, 'app-only'), 201);
  assert.deepEqual(await responseOf(await request(team(editor), 'GET', endpoint), 200), { attachments: [] });
  await responseOf(await request(team(editor), 'GET', endpoint + '/' + appReceipt.id), 404);
  await responseOf(await share({ ...appApproval, audience }, 'expanded-audience'), 409);

  const selection = { ...range, audience };
  const teamPreview = await responseOf(await preview(selection), 200);
  assert.equal(teamPreview.audience, audience);
  assert.deepEqual(teamPreview.cells, appPreview.cells);
  assert.notEqual(teamPreview.projectionSha256, appPreview.projectionSha256);
  await responseOf(await share(approval(range, teamPreview), 'reduced-audience'), 409);
  const teamApproval = approval(selection, teamPreview);
  const { receipt } = await responseOf(await share(teamApproval, 'team-consent'), 201);
  assert.equal(receipt.audience, audience);
  assert.equal(receipt.snapshotId, undefined);
  assert.deepEqual(await responseOf(await share(teamApproval, 'team-consent'), 200), { receipt });
  assert.deepEqual((await responseOf(await request(owner, 'GET', endpoint), 200)).attachments, [appReceipt, receipt]);
  const item = endpoint + '/' + receipt.id;
  const teamReceipt = { ...receipt, snapshotId: savedHead.snapshotId };
  const teamDetail = { receipt: teamReceipt, cells: teamPreview.cells, savedHead };
  const readTeam = () => request(team(editor), 'GET', item);
  assert.deepEqual(await responseOf(await request(team(editor), 'GET', endpoint), 200), { attachments: [teamReceipt] });
  assert.deepEqual(await responseOf(await readTeam(), 200), teamDetail);
  assert.deepEqual(await responseOf(await request(team(owner), 'GET', item), 200), teamDetail);
  await responseOf(await request(editor, 'GET', endpoint), 404);
  await responseOf(await request(editor, 'GET', item), 405);
  await responseOf(await request(accept(editor, savedWorksheetTeamEvidenceMediaType + ', */*'), 'GET', item), 405);
  await responseOf(await request(team(owner), 'DELETE', item), 405);
  await responseOf(await request(team(null), 'GET', item), 401);
  await responseOf(await request(team({ headers: { Cookie: editor.headers.Cookie } }), 'GET', item), 409);
  for (const denied of [viewer, outsider]) await responseOf(await request(team(denied), 'GET', item), 404);
  await responseOf(await request(team(editor), 'GET', item.replace('/ai-tasks/' + task.id, '/ai-tasks/' + otherTask.id)), 404);
  await responseOf(await request(team(editor), 'GET', item.replace(projectId, otherProjectId)), 404);
  const { link } = await responseOf(await request(owner, 'POST', projectApi + '/sharing', {
    role: 'editor', duration: '1h', password: '',
  }, 'editor-link'), 201);
  const admission = await request(null, 'POST', '/api/latex/project-access/redeem', { token: link.token, password: '' }, 'redeem-editor-link');
  await responseOf(admission, 200);
  const linkHeaders = { Cookie: admission.headers.get('set-cookie').split(';', 1)[0] };
  const linkSession = await responseOf(await request({ headers: linkHeaders }, 'GET',
    '/api/latex/auth/session?include=checkpoint-owner&project=' + projectId), 200);
  assert.equal(linkSession.signedIn, true);
  const linkReader = team({ headers: { ...linkHeaders, 'X-Strata-Checkpoint-Owner': linkSession.checkpointOwner } });
  await responseOf(await request(linkReader, 'GET', item), 401);
  const preflight = await request({ headers: { 'Access-Control-Request-Method': 'GET',
    'Access-Control-Request-Headers': 'x-strata-checkpoint-owner' } }, 'OPTIONS', item);
  await responseOf(preflight, 204);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET');
  const signed = await readTeam();
  assert.equal(signed.headers.get('cache-control'), 'private, no-store');
  assert.match(signed.headers.get('vary'), /\bAccept\b/u);
  assert.doesNotMatch(await signed.text(), /private/);

  const modern = await space.client(space.pat(editor).token);
  const { audience: omitted, ...mcpReceipt } = receipt;
  assert.deepEqual((await evidence(modern, task.id, { attachmentId: receipt.id })).structuredContent,
    { ...mcpReceipt, cells: teamPreview.cells });
  const db = new DatabaseSync(space.databasePath);
  try {
    const { payload, receipt: stored } = db.prepare('SELECT payload, receipt FROM latex_cloud_worksheet_evidence WHERE id = ?').get(receipt.id);
    assert.deepEqual(JSON.parse(stored), mcpReceipt);
    const update = db.prepare('UPDATE latex_cloud_worksheet_evidence SET payload = ? WHERE id = ?');
    const projected = JSON.parse(payload);
    projected.cells[0].value = '99';
    update.run(JSON.stringify(projected), receipt.id);
    assert.deepEqual(await responseOf(await request(team(editor), 'GET', endpoint), 200), { attachments: [] });
    await responseOf(await readTeam(), 404);
    update.run(payload, receipt.id);
  } finally { db.close(); }

  const visibility = projectApi + '/mcp-file-visibility';
  const visibilityOwner = accept(owner, savedWorksheetVisibilityAccept);
  const change = (target, visible, revision, epoch) => request(visibilityOwner, 'POST', visibility, { path: target, visible, revision, epoch });
  await responseOf(await change(draft, false, 1, 0), 200);
  assert.deepEqual(await responseOf(await readTeam(), 200), teamDetail);
  const socket = space.room(editor);
  await once(socket, 'open', { signal: AbortSignal.timeout(4000) });
  async function nextRoomMessage(type) {
    for await (const [data, binary] of on(socket, 'message', { signal: AbortSignal.timeout(4000) })) {
      if (binary) continue;
      const message = JSON.parse(data);
      if (message.type === type) return message;
    }
  }
  const ready = nextRoomMessage('checkpoint-ready');
  socket.send(Buffer.from('Strata/checkpoint-v1'));
  const { roomEpoch } = await ready;
  const [notice, hidden] = await Promise.all([nextRoomMessage('ai-task-updated'), change(path, false, 1, 1)]);
  await responseOf(hidden, 200);
  assert.deepEqual(notice, { type: 'ai-task-updated', version: 1, roomEpoch, taskId: task.id });
  assert.deepEqual(await responseOf(await request(team(editor), 'GET', endpoint), 200), { attachments: [] });
  await responseOf(await readTeam(), 404);
  await responseOf(await change(path, true, 1, 2), 200);
  assert.deepEqual(await responseOf(await readTeam(), 200), teamDetail);

  projectMaps(doc).files.get(main).insert(0, '% Later confirmed save.\n');
  const updatedHead = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'same-workbook-next-head', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  assert.deepEqual(await responseOf(await readTeam(), 200), { ...teamDetail,
    savedHead: { snapshotId: updatedHead.snapshotId, revision: 2 } });
  socket.terminate();
  projectMaps(doc).files.set(path, new Uint8Array(bytes));
  const replaced = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'same-bytes-new-workbook', expectedRevision: 2,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  const { epoch } = await responseOf(await change(path, true, 3, 3), 200);
  await responseOf(await readTeam(), 404);
  await responseOf(await request(owner, 'DELETE', item), 200);
  await responseOf(await readTeam(), 404);
  assert.deepEqual(await responseOf(await request(team(editor), 'GET', endpoint), 200), { attachments: [] });

  const replacement = { ...selection, revision: 3, epoch, snapshotId: replaced.snapshotId };
  const replacementPreview = await responseOf(await preview(replacement), 200);
  const { receipt: newReceipt } = await responseOf(await share(approval(replacement, replacementPreview), 'reapproved-replacement'), 201);
  const newItem = endpoint + '/' + newReceipt.id;
  await responseOf(await request(team(editor), 'GET', newItem), 200);
  const { members } = await responseOf(await request(owner, 'GET', projectApi + '/sharing'), 200);
  const member = accountProjectMemberId(projectId, editor.principal.accountId);
  const { removalId } = members.find(({ id }) => id === member);
  await responseOf(await request(owner, 'DELETE', projectApi + '/sharing/members/' + removalId), 204);
  await responseOf(await request(team(editor), 'GET', newItem), 404);
  await responseOf(await request(team(owner), 'GET', newItem), 200);
  await responseOf(await request(owner, 'POST', projectApi + '/ai-tasks', { type: 'cancel', taskId: task.id }, 'cancel-reviewed-task'), 200);
  await responseOf(await request(team(owner), 'GET', newItem), 404);
});

test('searches the saved manuscript by literal text and pins exact UTF-16 matches to the authorized head', async t => {
  const chapter = 'chapters/measurements.tex';
  const bib = 'bibliography/tide.BIB';
  const manuscript = quote + '\r\nA 🧪 at İ. NEEDLE [Σ]\r\nresult.\r\nSeparate outcome.\r\n';
  const companion = 'Earlier line.\nneedle [σ]\nresult.\n';
  const { owner, viewer, cloud, doc, oauth, pat, client } = await fixture(t, {
    manuscript,
    textFiles: { [chapter]: companion, [bib]: '@misc{Harbor, title={Tidal gauge}}', 'data/scope.txt': companion },
    extraFiles: { 'data/binary.tex': Buffer.from(companion) },
  });
  const oauthSource = await client(oauth(viewer, { projectIds: [projectId] }));
  const sourceToken = await client(pat(owner, ['source']).token);
  const reviewToken = await client(pat(viewer, ['review']).token);
  const query = 'needle [σ]\nresult';
  const search = (connection, options = {}) => connection.callTool({ name: 'search', arguments: {
    projectId, query, in: 'source', regex: false, ...options,
  } });
  assert.ok((await tools(oauthSource)).includes('search'));
  assert.ok((await tools(sourceToken)).includes('search'));
  assert.ok(!(await tools(reviewToken)).includes('search'));
  assert.equal((await search(reviewToken)).isError, true);

  const first = (await search(oauthSource, { limit: 1 })).structuredContent;
  assert.equal(first.revision, 1);
  assert.deepEqual(first.matches.map(({ path }) => path), [chapter]);
  assert.ok(first.nextCursor);
  const rest = (await search(oauthSource, { cursor: first.nextCursor, expectedRevision: first.revision })).structuredContent;
  assert.deepEqual(rest.matches.map(({ path }) => path), [main]);
  assert.equal(rest.nextCursor, null);
  assert.deepEqual((await search(sourceToken)).structuredContent.matches, [...first.matches, ...rest.matches]);
  for (const [match, saved] of [[first.matches[0], companion], [rest.matches[0], manuscript]]) {
    assert.equal(match.fromLine, 2);
    assert.equal(match.toLine, 3);
    const { from, to, excerpt, excerptOffset } = match;
    assert.equal(excerpt, saved.slice(excerptOffset, excerptOffset + excerpt.length));
    assert.equal(excerpt.slice(from - excerptOffset, to - excerptOffset), saved.slice(from, to));
    const read = await oauthSource.callTool({ name: 'read', arguments: { projectId, path: match.path, expectedRevision: 1, offset: from } });
    assert.equal(read.structuredContent.offset, from);
    assert.match(read.content[0].text, /^2 (?:needle \[σ\]|NEEDLE \[Σ\])\r?\n3 result/u);
  }
  assert.deepEqual((await search(oauthSource, { case: true })).structuredContent.matches.map(({ path }) => path), [chapter]);
  assert.deepEqual((await search(oauthSource, { query: 'Tidal gauge', path: bib })).structuredContent.matches.map(({ path }) => path), [bib]);

  for (const path of ['data/scope.txt', 'data/binary.tex', '../main.tex']) {
    assert.equal((await search(oauthSource, { path })).structuredContent.error, 'manuscript-file-unavailable');
  }
  assert.equal((await search(oauthSource, { projectId: otherProjectId })).structuredContent.error, 'access-denied');
  assert.equal((await search(oauthSource, { cursor: first.nextCursor })).isError, true);
  assert.equal((await search(oauthSource, { regex: true })).isError, true);
  assert.equal((await search(oauthSource, { in: 'comments' })).isError, true);
  for (const options of [{ query: 'different literal' }, { context: 0 }, { case: true },
    { cursor: { ...first.nextCursor, offset: first.nextCursor.offset + 1 } }]) {
    const refused = await search(oauthSource, { cursor: first.nextCursor, expectedRevision: 1, ...options });
    assert.equal(refused.structuredContent.error, 'manuscript-search-cursor');
  }

  const before = cloud.readHead(owner.principal, { projectId }).snapshot.payload;
  assert.deepEqual((await search(oauthSource, { cursor: first.nextCursor, expectedRevision: 1 })).structuredContent, rest);
  assert.deepEqual(cloud.readHead(owner.principal, { projectId }).snapshot.payload, before);
  projectMaps(doc).files.get(main).insert(0, '% New confirmed revision.\n');
  assert.equal(cloud.commitSnapshot(owner.principal, { projectId, operationId: 'new-search-head', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true }).headRevision, 2);
  assert.deepEqual((await search(oauthSource, { cursor: first.nextCursor, expectedRevision: 1 })).structuredContent,
    { error: 'revision-conflict', currentRevision: 2 });
  const refreshed = (await search(oauthSource, { expectedRevision: 2 })).structuredContent;
  assert.deepEqual(refreshed.matches.map(({ fromLine }) => fromLine), [2, 3]);
});

test('negotiates project access and opens a saved file list without building unrelated MCP tools', async t => {
  const { owner, viewer, oauth, pat, client } = await fixture(t, { textFiles: { 'appendix.tex': 'Appendix' } });
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const spy = t.mock.method(McpServer.prototype, 'registerTool');
  const registrations = () => spy.mock.calls.map(call => call.arguments[0]);
  for (const token of [oauth(viewer, { projectIds: [projectId] }), pat(owner, ['source']).token]) {
    spy.mock.resetCalls();
    const host = await client(token);
    assert.deepEqual(registrations(), []);
    assert.equal(host.getServerCapabilities().tools.listChanged, true);
    const catalogue = await tools(host);
    assert.deepEqual(registrations(), catalogue);
    for (const [name, args] of [
      ['list_projects', {}], ['get_connection_info', {}], ['get_connection_info', { projectId }],
      ['list_files', { projectId, limit: 1, expectedRevision: 1 }],
    ]) {
      assert.ok(catalogue.includes(name));
      spy.mock.resetCalls();
      const call = { name, arguments: args };
      const result = await host.callTool({ ...call, _meta: { locale: 'en' } }, undefined, { onprogress() {} });
      assert.ok(!result.isError);
      assert.deepEqual(registrations(), [name]);
      spy.mock.resetCalls();
      const full = await host.callTool({ ...call, _meta: { 'example.com/extra': true } });
      assert.deepEqual(registrations(), catalogue);
      assert.deepEqual(result, full);
    }
    for (const [name, args] of [
      ['list_projects', { after: '' }], ['get_connection_info', { projectId: 123 }], ['list_files', { limit: 0 }],
    ]) {
      spy.mock.resetCalls();
      assert.equal((await host.callTool({ name, arguments: args })).isError, true);
      assert.deepEqual(registrations(), catalogue);
    }
    assert.deepEqual(await tools(host), catalogue);
  }
});

test('registers just the permitted context read for shared selections, history, search and saved manuscript requests', async t => {
  const { owner, viewer, oauth, pat, client } = await fixture(t, { manuscript: quote + '\n\\label{sec:river}\n' });
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const spy = t.mock.method(McpServer.prototype, 'registerTool');
  const registrations = () => spy.mock.calls.map(call => call.arguments[0]);
  const personal = pat(owner, ['source', 'review', 'history:read']).token;
  for (const credential of [personal, oauth(viewer, { projectIds: [projectId] })]) {
    const host = await client(credential);
    const catalogue = await tools(host);
    for (const [name, input] of [
      ['get_focus', { expectedRevision: 1 }], ['list_versions', { limit: 1 }],
      ['lookup', { kind: 'label', key: 'sec:river', expectedRevision: 1 }],
      ['search', { query: quote }], ['get_manuscript', { expectedRevision: 1 }],
    ]) {
      const call = { name, arguments: { projectId, ...input } };
      if (credential === personal) assert.ok(catalogue.includes(name), name);
      spy.mock.resetCalls();
      if (!catalogue.includes(name)) {
        assert.equal((await host.callTool(call)).isError, true);
        assert.deepEqual(registrations(), catalogue);
        continue;
      }
      const result = await host.callTool({ ...call, _meta: { 'openai/locale': 'en-GB' } }, undefined, { onprogress() {} });
      assert.ok(!result.isError, name);
      assert.deepEqual(registrations(), [name]);
      spy.mock.resetCalls();
      const full = await host.callTool({ ...call, _meta: { 'example.org/extra': true } });
      assert.deepEqual(registrations(), catalogue);
      assert.deepEqual(result, full);
      assert.equal((await host.callTool({ name, arguments: { ...call.arguments, projectId: otherProjectId } })).isError, true);
      spy.mock.resetCalls();
      assert.equal((await host.callTool({ name, arguments: { ...call.arguments, extra: true } })).isError, true);
      assert.deepEqual(registrations(), catalogue);
    }
    assert.deepEqual(await tools(host), catalogue);
  }
});

test('reuses only bounded saved directory metadata across whole-project reads and refreshes visibility and cursors', async t => {
  const chapter = 'chapters/notes.tex';
  const { cloud, owner, editor, pat } = await fixture(t, { textFiles: { [chapter]: 'one\r\ntwo\n' } });
  const author = pat(owner, ['source']).token;
  const collaborator = pat(editor, ['source']).token;
  const directory = (token, options) => cloud.mcpPersonalTokens.authenticate(token, scope => {
    const current = cloud.mcpProjectContext(scope, projectId, 'source');
    return options ? cloud.listMcpManuscriptFiles(current, options, scope.grantId) : cloud.readMcpManuscriptOverview(current);
  });
  const decoded = t.mock.method(Y.Doc.prototype, 'destroy');
  const first = directory(author, { limit: 1 });
  assert.deepEqual(first.files, [{ path: chapter, lines: 2, bytes: 9 }]);
  const overview = directory(author);
  assert.ok(overview.files.includes(chapter));
  const cold = decoded.mock.callCount();
  assert.ok(cold >= 2);
  first.files[0].lines = 500;
  overview.files.length = 0;
  const second = directory(collaborator, { limit: 1 });
  assert.equal(second.files[0].lines, 2);
  assert.notEqual(first.nextCursor.key, second.nextCursor.key);
  assert.ok(directory(collaborator).files.includes(chapter));
  assert.equal(decoded.mock.callCount(), cold);
  assert.throws(() => directory(collaborator, { cursor: first.nextCursor, expectedRevision: 1 }),
    { code: 'manuscript-files-cursor' });
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: chapter, visible: false, revision: 1, epoch: 0 });
  assert.ok(!directory(author).files.includes(chapter));
  assert.ok(!directory(collaborator, { limit: 1 }).files.some(file => file.path === chapter));
  assert.throws(() => directory(author, { cursor: first.nextCursor, expectedRevision: 1 }), { code: 'manuscript-files-cursor' });
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: chapter, visible: true, revision: 1, epoch: 1 });
  assert.equal(directory(collaborator, { limit: 1 }).files[0].path, chapter);
});

test('rechecks saved directory bytes on both SQLite connections and after a rolled back read', async t => {
  const chapter = 'chapters/notes.tex';
  const renamed = 'chapters/other.tex';
  let store;
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (sql.includes('$maxRestoredBytes')) store ??= this;
    return prepare.call(this, sql, ...args);
  });
  const { cloud, owner, pat, databasePath, head } = await fixture(t, { textFiles: { [chapter]: 'Notes.' } });
  const token = pat(owner, ['source']).token;
  const authorized = use => cloud.mcpPersonalTokens.authenticate(token, scope =>
    use(cloud.mcpProjectContext(scope, projectId, 'source')));
  const directory = scope => cloud.readMcpManuscriptOverview(scope).files;
  const other = new DatabaseSync(databasePath);
  t.after(() => other.close());
  const saved = other.prepare('SELECT payload FROM latex_snapshots WHERE id = ?').get(head.snapshotId);
  const changed = Buffer.from(saved.payload);
  const offset = changed.indexOf(chapter);
  assert.ok(offset >= 0);
  changed.write(renamed, offset);
  const replace = (db, bytes) => db.prepare('UPDATE latex_snapshots SET payload = ? WHERE id = ?').run(bytes, head.snapshotId);
  let payloadReads = 0;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, 'get', function (...args) {
    if (this.sourceSQL.includes('$maxRestoredBytes')) payloadReads++;
    return get.apply(this, args);
  });
  assert.ok(authorized(directory).includes(chapter));
  assert.ok(authorized(directory).includes(chapter));
  assert.equal(payloadReads, 1);
  // Keep the row ID, length, stored digest, revision and visibility unchanged.
  authorized(scope => {
    replace(other, changed);
    assert.ok(directory(scope).includes(chapter));
  });
  assert.ok(authorized(directory).includes(renamed));
  assert.equal(payloadReads, 2);
  replace(store, saved.payload);
  assert.ok(authorized(directory).includes(chapter));
  assert.equal(payloadReads, 3);
  assert.throws(() => authorized(scope => {
    replace(store, changed);
    assert.ok(directory(scope).includes(renamed));
    throw new Error('roll back the fixture write');
  }), /roll back the fixture write/);
  assert.ok(authorized(directory).includes(chapter));
  assert.equal(payloadReads, 5);
});

test('working draft writes do not reread saved snapshot bytes for the directory, excerpt or outline', async t => {
  const path = 'results.tex';
  const { cloud, owner, pat, head, doc } = await fixture(t, { textFiles: { [path]: '\\section{NorthBay}\n' } });
  const token = pat(owner, ['source']).token;
  const read = () => cloud.mcpPersonalTokens.authenticate(token, grant => {
    const scope = cloud.mcpProjectContext(grant, projectId, 'source');
    assert.ok(cloud.readMcpManuscriptOverview(scope).files.includes(path));
    assert.equal(cloud.readMcpManuscriptFile(scope, { path }).text, '1 \\section{NorthBay}\n');
    assert.equal(cloud.readMcpManuscriptFile(scope, { path }, true).headings[0].title, 'NorthBay');
  });
  let payloadReads = 0;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, 'get', function (...args) {
    if (this.sourceSQL.includes('$maxRestoredBytes')) payloadReads++;
    return get.apply(this, args);
  });
  read();
  const cold = payloadReads;
  assert.ok(cold > 0);
  const text = projectMaps(doc).files.get(path);
  text.insert(0, 'Unpublished observations.\n');
  cloud.saveWorkingDraft(owner.principal, projectId, { headRevision: 1, snapshotId: head.snapshotId }, undefined,
    () => Y.encodeStateAsUpdate(doc));
  const before = payloadReads;
  read();
  assert.equal(payloadReads, before);
});

test('whole-project saved pages expire without refreshing, and keep selections and readers separate', async t => {
  const path = 'sections/results.tex';
  const chapter = '\\section{海湾}\n潮汐观测\n\\section{Later}\n' + '测'.repeat(16_384);
  const { cloud, owner, editor, pat } = await fixture(t, { textFiles: { [path]: chapter } });
  const author = pat(owner, ['source']).token;
  const collaborator = pat(editor, ['source']).token;
  const page = (token, selection = {}, outline = false) => cloud.mcpPersonalTokens.authenticate(token, scope =>
    cloud.readMcpManuscriptFile(cloud.mcpProjectContext(scope, projectId, 'source'), { path, ...selection }, outline));
  const destroyed = t.mock.method(Y.Doc.prototype, 'destroy');
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const headings = page(author, {}, true);
    const original = page(author, { fromLine: 2, maxUnits: 5 });
    assert.equal(original.text, '2 潮汐观测\n');
    original.text = 'caller edit';
    headings.headings[0].title = 'caller title';
    const decoded = destroyed.mock.callCount();
    assert.equal(page(collaborator, { fromLine: 2, maxUnits: 5 }).text, '2 潮汐观测\n');
    assert.equal(page(collaborator, {}, true).headings[0].title, '海湾');
    assert.equal(destroyed.mock.callCount(), decoded);
    assert.equal(page(author, { fromLine: 2, maxUnits: 2 }).text, '2 潮汐');
    assert.equal(page(author, { offset: chapter.indexOf('观'), maxUnits: 2 }).text, '2 观测');
    assert.equal(page(author, { offset: 1 }, true).headings[0].title, 'Later');
    const large = page(author, { fromLine: 4 });
    assert.equal(large.text, '4 ' + '测'.repeat(16_384));
    const warm = destroyed.mock.callCount();
    elapsed = 29_999;
    t.mock.timers.tick(elapsed);
    assert.deepEqual(page(collaborator, { fromLine: 4 }), large);
    assert.equal(destroyed.mock.callCount(), warm);
    // An event loop stall can delay the timer. A late read still misses.
    elapsed++;
    assert.deepEqual(page(author, { fromLine: 4 }), large);
    assert.equal(destroyed.mock.callCount(), warm + 1);
    t.mock.timers.tick(1);
    assert.deepEqual(page(author, { fromLine: 4 }), large);
    assert.equal(destroyed.mock.callCount(), warm + 1);
    elapsed += 30_000;
    t.mock.timers.tick(30_000);
    assert.equal(page(collaborator, {}, true).headings[0].title, '海湾');
    assert.equal(destroyed.mock.callCount(), warm + 2);
  } finally { t.mock.timers.reset(); }
});

test('saved pages keep a compact outline through a scan of large excerpts without extending its expiry', async t => {
  const path = 'station.tex';
  const { cloud, owner, pat } = await fixture(t, { textFiles: { [path]: '\\section{Tide}\n' + '潮'.repeat(17_000) } });
  const token = pat(owner, ['source']).token;
  const decoded = t.mock.method(Y.Doc.prototype, 'destroy');
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const read = (outline, offset = 0) => cloud.mcpPersonalTokens.authenticate(token, grant =>
    cloud.readMcpManuscriptFile(cloud.mcpProjectContext(grant, projectId, 'source'), { path, offset }, outline));
  assert.equal(read(true).headings[0].title, 'Tide');

  // More than 4 MiB of distinct UTF-8 pages. The oldest large page must
  // yield space even though the much smaller outline was inserted first.
  for (let offset = 120; offset < 210; offset++) {
    assert.equal(read(false, offset).text, '2 ' + '潮'.repeat(16_384));
  }
  const afterScan = decoded.mock.callCount();
  elapsed = 29_999;
  assert.equal(read(true).headings[0].title, 'Tide');
  assert.equal(decoded.mock.callCount(), afterScan);
  assert.equal(read(false, 120).offset, 120);
  assert.equal(decoded.mock.callCount(), afterScan + 1);
  elapsed++;
  assert.equal(read(true).headings[0].title, 'Tide');
  assert.equal(decoded.mock.callCount(), afterScan + 2);
});

test('saved excerpt and outline pages recheck same-length edits across connections and after rollback', async t => {
  let store;
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (sql.includes('$maxRestoredBytes')) store ??= this;
    return prepare.call(this, sql, ...args);
  });
  const path = 'results.tex';
  const { cloud, owner, pat, databasePath, head } = await fixture(t, { textFiles: { [path]: '\\section{NorthBay}\n' } });
  const token = pat(owner, ['source']).token;
  const authorized = use => cloud.mcpPersonalTokens.authenticate(token, grant =>
    use(cloud.mcpProjectContext(grant, projectId, 'source')));
  const check = (scope, title) => {
    assert.equal(cloud.readMcpManuscriptFile(scope, { path }).text, '1 \\section{' + title + '}\n');
    assert.equal(cloud.readMcpManuscriptFile(scope, { path }, true).headings[0].title, title);
  };
  const other = new DatabaseSync(databasePath);
  t.after(() => other.close());
  const original = other.prepare('SELECT payload FROM latex_snapshots WHERE id = ?').get(head.snapshotId).payload;
  const changed = Buffer.from(original);
  const at = changed.indexOf('NorthBay');
  assert.ok(at >= 0);
  changed.write('SouthBay', at);
  const replace = (db, bytes) => db.prepare('UPDATE latex_snapshots SET payload = ? WHERE id = ?').run(bytes, head.snapshotId);
  authorized(scope => check(scope, 'NorthBay'));
  authorized(scope => {
    replace(other, changed);
    check(scope, 'NorthBay');
  });
  authorized(scope => check(scope, 'SouthBay'));
  replace(store, original);
  authorized(scope => check(scope, 'NorthBay'));
  assert.throws(() => authorized(scope => {
    replace(store, changed);
    check(scope, 'SouthBay');
    throw new Error('undo test edit');
  }), /undo test edit/u);
  authorized(scope => check(scope, 'NorthBay'));
});

test('lists only authorized saved manuscript file metadata through the official SDK', async t => {
  const chapter = 'sections/a.tex';
  const references = 'sections/z.bib';
  const hidden = 'sections/private-note.tex';
  const binary = 'sections/binary.tex';
  const longPaths = Array.from({ length: 21 }, (_, index) => `long/${String(index).padStart(2, '0')}-${'潮'.repeat(218)}.tex`);
  const space = await fixture(t, { textFiles: { [chapter]: 'L0 🌊\r\nα\rLast\n', [references]: '',
    [hidden]: 'This synthetic manuscript source is withheld.', ...Object.fromEntries(longPaths.map(path => [path, 'sample'])) },
  extraFiles: { [binary]: [0, 1] } });
  const { owner, viewer, cloud, doc, task, oauth, pat, client } = space;
  const project = await client(oauth(viewer, { projectIds: [projectId] }));
  const all = await client(oauth(viewer, { projectIds: [], allProjects: true, allowAllProjects: true }));
  const source = await client(pat(owner, ['source']).token);
  const review = await client(pat(owner, ['review']).token);
  const narrow = await client(oauth(owner, { projectId, taskIds: [] }, [chapter, references]));
  const taskOnly = await client(oauth(owner, { projectId, taskIds: [task.id] }));
  const legacy = await client(space.legacy, '/api/latex/mcp');
  const list = (host, arguments_ = {}) => host.callTool({ name: 'list_files', arguments: arguments_ });
  for (const host of [project, all, source, narrow]) assert.ok((await tools(host)).includes('list_files'));
  for (const host of [review, taskOnly, legacy]) {
    assert.ok(!(await tools(host)).includes('list_files'));
    assert.equal((await list(host)).isError, true);
  }

  const prefix = 'sections/';
  const first = (await list(project, { prefix, limit: 1 })).structuredContent;
  assert.equal(first.revision, 1);
  const chapterMeta = { path: chapter, lines: 3, bytes: 17 };
  const referenceMeta = { path: references, lines: 1, bytes: 0 };
  assert.deepEqual(first.files, [chapterMeta]);
  assert.equal(first.nextCursor.after, chapter);
  const continuation = { prefix, cursor: first.nextCursor, expectedRevision: 1 };
  assert.deepEqual((await list(project, continuation)).structuredContent.files.map(({ path }) => path), [hidden, references]);
  const narrowed = (await list(narrow, { prefix, limit: 1 })).structuredContent;
  assert.deepEqual(narrowed.files, [chapterMeta]);
  assert.deepEqual((await list(narrow, { prefix, cursor: narrowed.nextCursor, expectedRevision: 1 })).structuredContent.files,
    [referenceMeta]);
  assert.deepEqual((await list(narrow, { prefix: 'long/' })).structuredContent.files, []);
  assert.equal((await list(narrow, { projectId: otherProjectId })).isError, true);
  assert.deepEqual((await list(project, { projectId: otherProjectId })).structuredContent, { error: 'access-denied' });
  assert.deepEqual((await list(all, { projectId: otherProjectId })).structuredContent.files.map(({ path }) => path), [main]);
  const multi = (await list(all, { projectId, prefix, limit: 1 })).structuredContent;
  for (const [host, args] of [[source, continuation], [narrow, continuation], [project, { ...continuation, prefix: 'long/' }],
    [project, { ...continuation, cursor: { ...first.nextCursor, after: hidden } }],
    [all, { ...continuation, cursor: multi.nextCursor, projectId: otherProjectId }]]) {
    assert.deepEqual((await list(host, args)).structuredContent, { error: 'manuscript-files-cursor' });
  }
  assert.equal((await list(project, { prefix, cursor: first.nextCursor })).isError, true);
  assert.equal((await list(project, { limit: 21 })).isError, true);
  for (const invalid of ['/', '../', 'sections/../', '/sections', 'sections//', 'sections\\']) {
    assert.deepEqual((await list(project, { prefix: invalid })).structuredContent, { error: 'manuscript-files-input' });
  }
  assert.deepEqual((await list(project, { prefix: 'Sections/' })).structuredContent.files, []);

  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: hidden, visible: false, revision: 1, epoch: 0 });
  assert.deepEqual((await list(project, continuation)).structuredContent, { error: 'manuscript-files-cursor' });
  const current = await list(project, { prefix, expectedRevision: 1 });
  assert.deepEqual(current.structuredContent, { projectId, revision: 1, files: [chapterMeta, referenceMeta], nextCursor: null });
  for (const withheld of [hidden, binary, 'L0 🌊', 'This synthetic manuscript source']) {
    assert.ok(!JSON.stringify(current).includes(withheld));
  }
  const withheldQuery = await list(project, { prefix: hidden });
  assert.deepEqual(withheldQuery.structuredContent, { projectId, revision: 1, files: [], nextCursor: null });
  assert.ok(!JSON.stringify(withheldQuery).includes(hidden));

  const long = [];
  let cursor;
  do {
    const response = await list(project, { prefix: 'long/', expectedRevision: 1, cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < 16_384);
    assert.ok(response.structuredContent.files.length > 0 && response.structuredContent.files.length < 20);
    long.push(...response.structuredContent.files.map(({ path }) => path));
    cursor = response.structuredContent.nextCursor;
  } while (cursor);
  assert.deepEqual(long, longPaths);
  const head = await list(project, { prefix, limit: 1 });
  const files = projectMaps(doc).files;
  const replacement = new Y.Text();
  replacement.insert(0, 'A replacement for the previously authorized source.');
  files.set(chapter, replacement);
  assert.equal(cloud.commitSnapshot(owner.principal, { projectId, operationId: 'list-files-saved-head', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true }).headRevision, 2);
  assert.deepEqual((await list(project, { prefix, cursor: head.structuredContent.nextCursor, expectedRevision: 1 })).structuredContent,
    { error: 'revision-conflict', currentRevision: 2 });
  for (const host of [project, source, narrow]) {
    assert.deepEqual((await list(host, { prefix, expectedRevision: 2 })).structuredContent.files, [referenceMeta]);
  }
  await responseOf(await space.removeViewer(), 204);
  assert.deepEqual((await list(all, { projectId })).structuredContent, { error: 'access-denied' });
});

test('looks up exact saved LaTeX labels and references through the official SDK', async t => {
  const key = 'ref';
  const second = 'sections/second.tex';
  const hidden = 'sections/hidden.tex';
  const bib = 'refs/study.bib';
  const manuscript = [quote, '% \\label{ref}', '🌊 \\label{ref}', '\\verb|\\ref{ref}|', '\\begin{verbatim}',
    '\\ref{ref}', '\\end{verbatim}', 'See \\eqref{ref} and \\cref{fig:other,ref}.\rSee \\hyperref[ref]{here}.',
    '\\label{REF}', ''].join('\r\n');
  const secondSource = '\\label{ref}';
  const space = await fixture(t, { manuscript, textFiles: { [second]: secondSource, [hidden]: '\\label{ref} \\ref{ref}',
    [bib]: '@misc{ref, title = {Bibliography fixture}}' } });
  const { owner, viewer, cloud, doc, task, oauth, pat, client } = space;
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: hidden, revision: 1, epoch: 0, visible: false });
  const project = await client(oauth(viewer, { projectIds: [projectId] }));
  const all = await client(oauth(viewer, { projectIds: [], allProjects: true, allowAllProjects: true }));
  const source = await client(pat(owner, ['source']).token);
  const review = await client(pat(owner, ['review', 'evidence']).token);
  const narrow = await client(oauth(owner, { projectId, taskIds: [] }, [main, bib]));
  const taskOnly = await client(oauth(owner, { projectId, taskIds: [task.id] }));
  const legacy = await client(space.legacy, '/api/latex/mcp');
  const lookup = (host, arguments_ = {}) => host.callTool({ name: 'lookup', arguments: {
    kind: 'label', key, expectedRevision: 1, ...arguments_,
  } });
  for (const host of [project, all, source, narrow]) assert.ok((await tools(host)).includes('lookup'));
  for (const host of [review, taskOnly, legacy]) {
    assert.ok(!(await tools(host)).includes('lookup'));
    assert.equal((await lookup(host)).isError, true);
  }

  function location(path, fixture, text, before, line) {
    const offset = fixture.indexOf(before + text);
    assert.ok(offset >= 0);
    const from = offset + before.length;
    return { path, from, to: from + text.length, fromLine: line, toLine: line };
  }
  const definition = location(main, manuscript, '\\label{ref}', '🌊 ', 3);
  const uses = [location(main, manuscript, key, '\\eqref{', 8), location(main, manuscript, key, '\\cref{fig:other,', 8),
    location(main, manuscript, key, '\\hyperref[', 9)];
  const oneFile = { projectId, revision: 1, kind: 'label', key, definitions: [definition], uses,
    scanComplete: true, resultsTruncated: false };
  const before = cloud.readHead(owner.principal, { projectId }).snapshot.payload;
  assert.deepEqual((await lookup(narrow)).structuredContent, oneFile);
  const wholeResult = await lookup(project);
  assert.deepEqual(wholeResult.structuredContent, { ...oneFile,
    definitions: [definition, location(second, secondSource, '\\label{ref}', '', 1)] });
  assert.deepEqual((await lookup(source)).structuredContent, wholeResult.structuredContent);
  assert.deepEqual((await lookup(all, { projectId, path: main })).structuredContent, oneFile);
  assert.ok(!JSON.stringify(wholeResult).includes(hidden));
  assert.ok(!JSON.stringify(wholeResult).includes(bib));
  const upper = (await lookup(project, { key: 'REF', path: main })).structuredContent;
  assert.deepEqual(upper.definitions, [location(main, manuscript, '\\label{REF}', '', 10)]);
  assert.deepEqual(upper.uses, []);
  assert.deepEqual((await lookup(project, { key: 'missing:label', path: main })).structuredContent,
    { ...oneFile, key: 'missing:label', definitions: [], uses: [] });
  for (const [host, path] of [[narrow, second], [source, hidden], [project, bib], [project, '../main.tex']]) {
    const refused = await lookup(host, { path });
    assert.deepEqual(refused.structuredContent, { error: 'manuscript-file-unavailable' });
    assert.ok(!JSON.stringify(refused).includes(path));
  }
  assert.deepEqual((await lookup(project, { projectId: otherProjectId })).structuredContent, { error: 'access-denied' });
  assert.equal((await lookup(narrow, { projectId: otherProjectId })).isError, true);
  for (const args of [{ expectedRevision: undefined }, { key: 'ref\\command' }, { kind: 'citation' }]) {
    assert.equal((await lookup(project, args)).isError, true);
  }
  assert.deepEqual(cloud.readHead(owner.principal, { projectId }).snapshot.payload, before);

  const policy = cloud.writeProjectFileVisibility(owner.principal, projectId, { path: second, revision: 1, epoch: 1, visible: false });
  assert.equal(policy.epoch, 2);
  assert.deepEqual((await lookup(project)).structuredContent, oneFile);
  const replacement = new Y.Text();
  replacement.insert(0, '\\label{ref} after same-path replacement.');
  projectMaps(doc).files.set(main, replacement);
  assert.equal(cloud.commitSnapshot(owner.principal, { projectId, operationId: 'lookup-new-head', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true }).headRevision, 2);
  assert.deepEqual((await lookup(project)).structuredContent, { error: 'revision-conflict', currentRevision: 2 });
  for (const host of [project, narrow]) {
    const refreshed = (await lookup(host, { expectedRevision: 2 })).structuredContent;
    assert.deepEqual(refreshed, { ...oneFile, revision: 2, definitions: [], uses: [] });
    assert.deepEqual((await lookup(host, { expectedRevision: 2, path: main })).structuredContent,
      { error: 'manuscript-file-unavailable' });
  }
  await responseOf(await space.removeViewer(), 204);
  assert.deepEqual((await lookup(all, { projectId, expectedRevision: 2 })).structuredContent, { error: 'access-denied' });
});

test('distinguishes scan limits from clipped results in saved LaTeX label lookup', async t => {
  const crowded = 'bulk/' + '潮'.repeat(222) + '.tex';
  const large = 'zz-large.tex';
  const last = 'zzz-last.tex';
  const filler = Object.fromEntries(Array.from({ length: 16 }, (_, index) =>
    [`sections/${String(index).padStart(2, '0')}.tex`, 'A synthetic earlier section.']));
  const space = await fixture(t, { textFiles: { [crowded]: '\\label{many:uses}\n' + '\\ref{many:uses}\n'.repeat(32),
    [large]: 'A'.repeat(256 * 1024) + '\n\\label{last:label}', [last]: '\\label{last:label}', ...filler } });
  const project = await space.client(space.pat(space.owner, ['source']).token);
  const lookup = (key, path) => project.callTool({ name: 'lookup', arguments: { kind: 'label', key, expectedRevision: 1, path } });
  const incomplete = (await lookup('last:label')).structuredContent;
  assert.deepEqual(incomplete, { projectId, revision: 1, kind: 'label', key: 'last:label', definitions: [], uses: [],
    scanComplete: false, resultsTruncated: false });
  assert.deepEqual((await lookup('last:label', large)).structuredContent, incomplete);
  const narrowed = (await lookup('last:label', last)).structuredContent;
  assert.deepEqual(narrowed, { ...incomplete, scanComplete: true,
    definitions: [{ path: last, from: 0, to: '\\label{last:label}'.length, fromLine: 1, toLine: 1 }] });
  const response = await lookup('many:uses', crowded);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 6_144);
  assert.equal(response.structuredContent.definitions.length, 1);
  assert.ok(response.structuredContent.uses.length > 0 && response.structuredContent.uses.length < 20);
  assert.equal(response.structuredContent.resultsTruncated, true);
  assert.equal(response.structuredContent.scanComplete, true);
});

test('reads one literal saved citation through project OAuth and PAT and records the exact prepared reference', async t => {
  const key = 'Rivera2024';
  const bibPath = 'references/study.bib';
  const entry = '@article{Rivera2024,\r\n  title = {Étiage 🌊},\r\n  year = {2024}\r\n}';
  const neighboring = '@misc{Fringe2024, title = {Neighboring entry}}';
  const header = '% Bibliography header\r\n';
  const bibliography = header + entry + '\r\n' + neighboring + '\r\n';
  const threadQuote = 'The survey follows \\cite{Rivera2024}.';
  const fringe = 'An unrelated result cites \\cite{Fringe2024}.';
  const manuscript = ['\\documentclass{article}', '\\begin{document}', threadQuote, fringe,
    '\\bibliography{references/study}', '\\end{document}', ''].join('\r\n');
  const space = await fixture(t, { manuscript, threadQuote, textFiles: { [bibPath]: bibliography } });
  const { owner, viewer, cloud, doc, task, input, request } = space;
  const { threadId } = input;
  const name = 'read_review_citation';
  const call = (client, overrides = {}) => client.callTool({ name, arguments: { projectId, taskId: task.id,
    threadId, key, expectedRevision: 1, ...overrides } });
  const taskList = '/api/latex/projects/' + projectId + '/ai-tasks?taskId=' + task.id;
  const readTask = async () => (await responseOf(await request(owner, 'GET', taskList), 200)).tasks[0];
  const legacy = await space.client(space.legacy, '/api/latex/mcp');
  assert.equal((await legacy.callTool({ name, arguments: { threadId, key: 'Fringe2024', expectedRevision: 1 } }))
    .structuredContent.entry, neighboring);

  const oauth = await space.client(space.oauth(viewer, { projectIds: [projectId] }));
  const pat = await space.client(space.pat(viewer, ['source', 'review']).token);
  for (const client of [oauth, pat]) {
    const result = await call(client);
    assert.ok((await tools(client)).includes(name), JSON.stringify(result));
    assert.deepEqual(result.content, [{ type: 'text', text: entry }]);
    assert.deepEqual(result.structuredContent, { projectId, taskId: task.id, threadId, revision: 1, path: bibPath, key,
      fromLine: 2, toLine: 5 });
  }

  const prepared = await readTask();
  assert.deepEqual(prepared.citationReads.map(({ recordedAt, ...read }) => read),
    [{ threadId, revision: 1, path: bibPath, key, fromLine: 2, toLine: 5 }]);
  assert.deepEqual(prepared.citationReadSpans, [{ threadId, from: header.length, to: header.length + entry.length }]);
  assert.deepEqual(prepared.evidenceOrigins.map(({ kind, grants }) => [kind, grants.map(origin => origin.kind)]),
    [['citation', ['project', 'project']]]);
  assert.equal(new Set(prepared.evidenceOrigins[0].grants.map(({ grantId }) => grantId)).size, 2);
  assert.deepEqual((await call(oauth)).content, [{ type: 'text', text: entry }]);

  const wrongThread = cloud.commitReviewAction(owner.principal, projectId, 'unlinked-citation-thread', {
    type: 'thread', revision: 1, anchor: { path: main, from: manuscript.indexOf(fringe),
      to: manuscript.indexOf(fringe) + fringe.length, quote: fringe }, body: 'A different review discussion.',
  }, 'Owner').event.threadId;
  for (const [overrides, error] of [[{ key: 'Fringe2024' }, 'citation-outside-scope'],
    [{ threadId: wrongThread }, 'review-thread-not-authorized'], [{ projectId: otherProjectId }, 'access-denied']]) {
    const refused = await call(oauth, overrides);
    assert.equal(refused.structuredContent.error, error);
    assert.doesNotMatch(JSON.stringify(refused), /Étiage|Neighboring entry/u);
  }
  const insufficient = [await space.client(space.pat(viewer, ['review']).token),
    await space.client(space.pat(viewer, ['source']).token), await space.client(space.oauth(owner, { projectId, taskIds: [task.id] }))];
  for (const client of insufficient) {
    assert.ok(!(await tools(client)).includes(name));
    assert.equal((await call(client)).isError, true);
  }
  const unchanged = await readTask();
  for (const field of ['citationReads', 'citationReadSpans', 'evidenceOrigins']) assert.deepEqual(unchanged[field], prepared[field]);

  const bib = projectMaps(doc).files.get(bibPath);
  const modified = entry.replace('2024}', '2025}');
  bib.delete(header.length, entry.length);
  bib.insert(header.length, modified);
  const saved = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'update-cited-entry', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  assert.equal(saved.headRevision, 2);
  const stale = await call(pat);
  assert.deepEqual(stale.structuredContent, { error: 'revision-conflict', currentRevision: 2 });
  assert.deepEqual((await readTask()).citationReads, prepared.citationReads);
  const current = await call(pat, { expectedRevision: 2 });
  assert.deepEqual(current.content, [{ type: 'text', text: modified }]);
  assert.equal(current.structuredContent.revision, 2);
  assert.deepEqual((await readTask()).citationReadSpans, [{ threadId, from: header.length, to: header.length + modified.length }]);
});

test('returns authorized review source and citations without preparing evidence during recovery', async t => {
  const existingKey = 'Rivera2024';
  const newKey = 'Khan2025';
  const bibPath = 'references/study.bib';
  const entries = ['@misc{Rivera2024, title={Original entry}}', '@misc{Khan2025, title={Second entry}}'];
  const threadQuote = 'Compare \\cite{Rivera2024,Khan2025}.';
  const manuscript = ['\\documentclass{article}', '\\begin{document}', threadQuote,
    '\\bibliography{references/study}', '\\end{document}', ''].join('\n');
  const cutoff = now();
  let time = cutoff - 1;
  const space = await fixture(t, { manuscript, threadQuote, textFiles: { [bibPath]: entries.join('\n') + '\n' }, quotaClock: () => time });
  const { owner, viewer, cloud, doc, task, input, request, databasePath } = space;
  const legacy = await space.client(space.legacy, '/api/latex/mcp');
  const oauth = await space.client(space.oauth(viewer, { projectIds: [projectId] }));
  const pat = await space.client(space.pat(viewer, ['source', 'review']).token);
  const { threadId } = input;
  const citation = (client, key, expectedRevision = 1) => client.callTool({ name: 'read_review_citation', arguments: {
    ...(client !== legacy && { projectId, taskId: task.id }), threadId, expectedRevision, key,
  } });
  const legacySource = () => legacy.callTool({ name: 'read_review_source', arguments: { threadId, expectedRevision: 1 } });
  const db = new DatabaseSync(databasePath);
  t.after(() => db.close());
  const mark = db.prepare(`UPDATE latex_project_lifecycle_projects SET state = 'temporary', temporary_since = ?, recovery_days = 7
    WHERE owner_id = ? AND project_id = ?`);
  const lifecycle = db.prepare('SELECT state FROM latex_project_lifecycle_projects WHERE owner_id = ? AND project_id = ?');
  const beginCycle = boundary => assert.equal(mark.run(boundary - 30 * 24 * 60 * 60 * 1000, owner.principal.accountId, projectId).changes, 1);
  const evidence = () => [
    'latex_ai_task_source_reads', 'latex_ai_task_source_read_spans', 'latex_ai_task_citation_reads', 'latex_ai_task_citation_read_spans',
    'latex_ai_task_prepared_versions', 'latex_ai_task_evidence_origins', 'latex_ai_restored_citation_saves', 'latex_ai_restored_citations',
  ].map(table => db.prepare(`SELECT * FROM ${table} WHERE project_id = ?`).all(projectId));
  const phase = () => lifecycle.get(owner.principal.accountId, projectId).state;
  beginCycle(cutoff);
  const original = await citation(oauth, existingKey);
  assert.deepEqual(original.content, [{ type: 'text', text: entries[0] }]);
  const before = evidence();
  assert.deepEqual(before.map(rows => rows.length), [0, 0, 1, 1, 0, 1, 0, 0]);

  time = cutoff;
  assert.deepEqual(await citation(pat, existingKey), original);
  const other = await citation(oauth, newKey);
  assert.deepEqual(other.content, [{ type: 'text', text: entries[1] }]);
  assert.deepEqual(other.structuredContent, { projectId, taskId: task.id, threadId, revision: 1,
    path: bibPath, key: newKey, fromLine: 2, toLine: 2 });
  assert.deepEqual((await citation(legacy, newKey)).structuredContent, { ...other.structuredContent, entry: entries[1] });
  const source = { projectId, taskId: task.id, threadId, revision: 1, path: main,
    anchor: { from: manuscript.indexOf(threadQuote), to: manuscript.indexOf(threadQuote) + threadQuote.length },
    excerpt: { from: 0, to: manuscript.length, text: manuscript } };
  assert.deepEqual((await legacySource()).structuredContent, source);
  assert.deepEqual((await citation(pat, newKey, 2)).structuredContent, { error: 'revision-conflict', currentRevision: 1 });
  assert.equal((await citation(pat, 'Absent2026')).structuredContent.error, 'citation-outside-scope');
  assert.equal(phase(), 'recovery');
  assert.deepEqual(evidence(), before);

  time = cutoff - 1;
  assert.deepEqual(await citation(pat, newKey), other);
  assert.deepEqual(evidence(), before);

  time = cutoff + 1;
  const quota = '/api/latex/project-quota';
  const action = { type: 'restore', projectId, priority: 0 };
  const preview = await responseOf(await request(owner, 'POST', quota, { intent: 'preview', action }), 200);
  await responseOf(await request(owner, 'POST', quota, { intent: 'confirm', action, expectedGeneration: preview.generation,
    previewToken: preview.token, operationId: 'restore-citation-project' }), 200);
  assert.equal(phase(), 'kept');
  assert.deepEqual(await citation(pat, newKey), other);
  assert.equal(evidence()[2][0].citation_key, newKey);
  assert.deepEqual((await legacySource()).structuredContent, source);
  assert.equal(evidence()[0].length, 1);

  const body = projectMaps(doc).files.get(main);
  body.insert(body.length, '% A later saved version.\n');
  const saved = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'later-citation-save', expectedRevision: 1,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: saved.snapshotId }), true);
  const restoredBoundary = time + 2;
  time = restoredBoundary - 1;
  beginCycle(restoredBoundary);
  const beforeRestoredRead = evidence();
  time = restoredBoundary;
  const restoredCitation = await citation(oauth, newKey, 3);
  assert.deepEqual(restoredCitation.content, other.content);
  assert.deepEqual(restoredCitation.structuredContent, { ...other.structuredContent, revision: 3 });
  assert.equal(phase(), 'recovery');
  assert.deepEqual(evidence(), beforeRestoredRead);
});

test('one explicitly approved saved text attachment reaches the official SDK under the existing live evidence permission', async t => {
  const space = await fixture(t);
  const { owner, editor, viewer, cloud, endpoint, input, request, task, otherTask } = space;
  const patGrant = space.pat(owner);
  const pat = await space.client(patGrant.token);
  const oauth = await space.client(space.oauth(viewer, { projectIds: [projectId], allowEvidence: true }));
  const proposalOnly = await space.client(space.pat(owner, ['review', 'propose-evidence']).token);
  const sourceOnly = await space.client(space.pat(owner, ['source']).token);
  const taskOnly = await space.client(space.oauth(owner, { projectId, taskIds: [task.id] }));
  const legacy = await space.client(space.legacy, '/api/latex/mcp');
  assert.deepEqual((await evidence(pat, task.id)).structuredContent, { projectId, taskId: task.id, evidence: [] });
  assert.ok((await tools(proposalOnly)).includes('attach_evidence'));
  for (const client of [proposalOnly, sourceOnly, taskOnly, legacy]) assert.ok(!(await tools(client)).includes('get_evidence'));

  assert.equal((await responseOf(await request(viewer, 'POST', endpoint, input, 'viewer-share'), 403)).error, 'edit-access-required');
  assert.equal((await responseOf(await request(editor, 'POST', endpoint, input, 'editor-share'), 403)).error, 'cloud-evidence-access');
  const wrongCheckpoint = { headers: { ...owner.headers, 'X-Strata-Checkpoint-Owner': 'b'.repeat(43) } };
  assert.equal((await responseOf(await request(wrongCheckpoint, 'POST', endpoint, input, 'wrong-checkpoint'), 409)).error, 'review-session-changed');
  assert.deepEqual(await responseOf(await request(owner, 'GET'), 200), { projectId, taskId: task.id, attachments: [],
    savedHead: { snapshotId: input.snapshotId, revision: input.revision } });
  const { receipt } = await responseOf(await request(owner, 'POST', endpoint, input, 'exact-share'), 201);
  assert.deepEqual(await responseOf(await request(owner, 'POST', endpoint, input, 'exact-share'), 200), { receipt });
  assert.equal(receipt.sha256, input.sha256);
  assert.equal(receipt.byteLength, Buffer.byteLength(fileText));
  assert.equal(receipt.path, filePath);
  assert.equal(receipt.kind, 'project_file');
  assert.equal(receipt.mediaType, 'text/plain');
  assert.equal(receipt.encoding, 'utf-8');
  assert.equal(receipt.actor.role, 'owner');
  assert.ok(!Object.hasOwn(receipt, 'snapshotId'));

  const list = await evidence(pat, task.id);
  assert.deepEqual(list.structuredContent.attachments, [receipt]);
  assert.ok(!JSON.stringify(list).includes('Weather'));
  assert.ok(!JSON.stringify(list).includes(nearbyPath));
  assert.deepEqual((await responseOf(await request(owner, 'GET'), 200)).attachments, [receipt]);
  await responseOf(await request(owner, 'GET', endpoint + '/' + receipt.id), 405);
  await responseOf(await request(owner, 'GET', space.taskApi + '/evidence-proposals/' + receipt.id), 404);
  for (const client of [pat, oauth]) {
    const detail = await evidence(client, task.id, { attachmentId: receipt.id });
    assert.deepEqual(detail.structuredContent, receipt);
    assert.deepEqual(detail.content, [{ type: 'text', text: fileText }]);
    assert.equal(hash(Buffer.from(detail.content[0].text, 'utf8')), receipt.sha256);
  }
  for (const args of [{ path: nearbyPath }, { attachmentId: receipt.id, evidenceId: 1 },
    { attachmentId: receipt.id, projectId: otherProjectId }]) {
    assert.ok((await evidence(pat, task.id, args)).isError);
  }
  assert.equal((await evidence(pat, otherTask.id, { attachmentId: receipt.id })).structuredContent.error, 'cloud-evidence-missing');
  assert.deepEqual((await legacy.callTool({ name: 'list_review_evidence', arguments: {} })).structuredContent,
    { projectId, taskId: task.id, evidence: [] });

  await responseOf(await space.removeViewer(), 204);
  assert.equal(cloud.projectRole(viewer.principal, projectId), null);
  await assert.rejects(evidence(oauth, task.id, { attachmentId: receipt.id }), { code: 401 });
  const secondPat = await space.client(space.pat(owner).token);
  cloud.mcpPersonalTokens.revoke(owner.principal, patGrant.id);
  await assert.rejects(evidence(pat, task.id, { attachmentId: receipt.id }), { code: 401 });
  assert.deepEqual((await evidence(secondPat, task.id, { attachmentId: receipt.id })).content, [{ type: 'text', text: fileText }]);
});

test('confirmation binds exact saved text, enforces a byte cap and erases content on withdrawal', async t => {
  const space = await fixture(t);
  const { owner, doc, cloud, head, endpoint, input, request, task, databasePath } = space;
  const token = space.pat(owner).token;
  let client = await space.client(token);
  for (const [operationId, action, status, error] of [
    ['wrong-sha', { ...input, sha256: '0'.repeat(64) }, 409, 'cloud-evidence-source-changed'],
    ['wrong-snapshot', { ...input, snapshotId: 'other-checkpoint' }, 409, 'revision-conflict'],
    ['wrong-thread', { ...input, threadId: input.threadId + 1 }, 404, 'not-found'],
    ['wrong-kind', { ...input, path: 'data/figure.png' }, 400, 'cloud-evidence-input'],
    ['binary-as-text', { ...input, path: 'data/metadata.txt' }, 409, 'cloud-evidence-source-changed'],
    ['heading-url', { ...input, path: 'https://files.example.test/evidence.txt' }, 400, 'cloud-evidence-input'],
    ['too-many-bytes', { ...input, path: 'data/too-large.txt' }, 413, 'cloud-evidence-size'],
    ['extra-bytes-field', { ...input, data: 'Untrusted supplied content.' }, 400, 'cloud-evidence-input'],
  ]) assert.equal((await responseOf(await request(owner, 'POST', endpoint, action, operationId), status)).error, error);
  assert.deepEqual((await evidence(client, task.id)).structuredContent.evidence, []);
  assert.ok(!Object.hasOwn((await evidence(client, task.id)).structuredContent, 'attachments'));

  const { receipt } = await responseOf(await request(owner, 'POST', endpoint, input, 'frozen-attachment'), 201);
  const atLimit = { ...input, path: 'data/at-limit.txt', sha256: hash('x'.repeat(4096)) };
  const { receipt: bounded } = await responseOf(await request(owner, 'POST', endpoint, atLimit, 'exact-cap'), 201);
  assert.equal(bounded.byteLength, 4096);
  assert.equal(Buffer.byteLength((await evidence(client, task.id, { attachmentId: bounded.id })).content[0].text), 4096);
  assert.equal((await responseOf(await request(owner, 'POST', endpoint, atLimit, 'frozen-attachment'), 409)).error, 'operation-conflict');

  projectMaps(doc).files.set(filePath, new Y.Text(replacementText));
  const saved = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'same-name-write', expectedRevision: head.headRevision,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  assert.equal(saved.headRevision, 2);
  assert.equal((await responseOf(await request(owner, 'POST', endpoint, input, 'stale-new-approval'), 409)).error, 'revision-conflict');
  assert.deepEqual((await evidence(client, task.id, { attachmentId: receipt.id })).content, [{ type: 'text', text: fileText }]);
  assert.deepEqual((await evidence(client, task.id)).structuredContent.attachments, [receipt, bounded]);
  await space.restart();
  client = await space.client(token);
  assert.deepEqual((await evidence(client, task.id, { attachmentId: receipt.id })).content, [{ type: 'text', text: fileText }]);

  await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 204);
  await responseOf(await request(owner, 'DELETE', endpoint + '/' + receipt.id), 204);
  assert.equal((await responseOf(await request(owner, 'POST', endpoint, input, 'frozen-attachment'), 200)).receipt.revokedAt,
    new Date(now()).toISOString());
  assert.equal((await evidence(client, task.id, { attachmentId: receipt.id })).structuredContent.error, 'cloud-evidence-missing');
  assert.deepEqual((await evidence(client, task.id)).structuredContent.attachments, [bounded]);
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT content, snapshot_id FROM latex_cloud_file_evidence WHERE id = ?').get(receipt.id);
    assert.equal(row.snapshot_id, head.snapshotId);
    assert.equal(row.content, null);
  } finally { database.close(); }
});

test('only the owner and creating editor see the exact retained saved-head metadata for an open task', async t => {
  const { owner, editor, viewer, outsider, cloud, head, endpoint, request, task, otherTask, databasePath } = await fixture(t);
  const editorEndpoint = endpoint.replace('/ai-tasks/' + task.id + '/', '/ai-tasks/' + otherTask.id + '/');
  const metadata = { snapshotId: head.snapshotId, revision: head.headRevision };
  const empty = { projectId, taskId: otherTask.id, attachments: [] };
  for (const actor of [owner, editor]) {
    assert.deepEqual(await responseOf(await request(actor, 'GET', editorEndpoint), 200), { ...empty, savedHead: metadata });
  }
  assert.deepEqual(await responseOf(await request(editor, 'GET'), 403), { error: 'cloud-evidence-access' });
  for (const actor of [viewer, outsider]) {
    assert.deepEqual(await responseOf(await request(actor, 'GET', editorEndpoint), 404), { error: 'not-found' });
  }
  const foreignCheckpoint = { headers: { ...owner.headers, 'X-Strata-Checkpoint-Owner': outsider.headers['X-Strata-Checkpoint-Owner'] } };
  assert.deepEqual(await responseOf(await request(foreignCheckpoint, 'GET', editorEndpoint), 409), { error: 'review-session-changed' });

  const db = new DatabaseSync(databasePath);
  try {
    const project = db.prepare('SELECT head_snapshot_id, revision FROM latex_projects WHERE id = ?').get(projectId);
    const other = db.prepare('SELECT head_snapshot_id FROM latex_projects WHERE id = ?').get(otherProjectId);
    const saved = db.prepare('SELECT format, payload FROM latex_snapshots WHERE id = ?').get(project.head_snapshot_id);
    const setProject = db.prepare('UPDATE latex_projects SET head_snapshot_id = ?, revision = ? WHERE id = ?');
    const setSaved = db.prepare('UPDATE latex_snapshots SET format = ?, payload = ? WHERE id = ?');

    setProject.run(other.head_snapshot_id, project.revision, projectId);
    assert.deepEqual(await responseOf(await request(owner, 'GET', editorEndpoint), 200), empty);
    setProject.run(project.head_snapshot_id, project.revision + 1, projectId);
    assert.deepEqual(await responseOf(await request(owner, 'GET', editorEndpoint), 200), empty);
    setProject.run(project.head_snapshot_id, project.revision, projectId);
    setSaved.run('opaque', saved.payload, project.head_snapshot_id);
    assert.deepEqual(await responseOf(await request(owner, 'GET', editorEndpoint), 200), empty);
    setSaved.run(saved.format, null, project.head_snapshot_id);
    assert.deepEqual(await responseOf(await request(owner, 'GET', editorEndpoint), 200), empty);
    setSaved.run(saved.format, saved.payload, project.head_snapshot_id);
  } finally { db.close(); }

  assert.deepEqual(await responseOf(await request(editor, 'GET', editorEndpoint), 200), { ...empty, savedHead: metadata });
  cloud.commitAiTask(editor.principal, projectId, 'cancel-creating-editor', { type: 'cancel', taskId: otherTask.id }, 'Editor');
  assert.deepEqual(await responseOf(await request(editor, 'GET', editorEndpoint), 200), empty);
});

function pngChunk(type, content) {
  const chunk = Buffer.alloc(content.length + 12);
  chunk.writeUInt32BE(content.length);
  chunk.write(type, 4, 4, 'ascii');
  content.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function pngFixture(width, height, { level = 0, raster, extra = [] } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  if (!raster) {
    const rowBytes = 1 + width * 4;
    raster = Buffer.alloc(height * rowBytes);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        raster.set([(x * 5) % 256, (y * 3) % 256, (x + y) % 256, 255], y * rowBytes + 1 + x * 4);
      }
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raster, { level })), ...extra, pngChunk('IEND', Buffer.alloc(0))]);
}

function imageProfile(actor) {
  return { ...actor, headers: { ...actor.headers, Accept: savedImageEvidenceAccept } };
}

test('a selected saved PNG reaches the official SDK as one exact image and leaves text clients compatible', async t => {
  const path = 'data/figure.png';
  const nearbyImage = 'data/unshared-figure.png';
  const png = pngFixture(170, 126);
  assert.ok(png.byteLength >= 85_000 && png.byteLength < 87_000);
  const threadQuote = '\\includegraphics{data/figure.png}';
  const manuscript = ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}',
    threadQuote, '\\end{document}', ''].join('\n');
  const space = await fixture(t, { manuscript, threadQuote, extraFiles: { [path]: png, [nearbyImage]: pngFixture(12, 10) } });
  const { owner, editor, viewer, cloud, endpoint, input, request, task, otherTask, doc, head, databasePath } = space;
  const acting = imageProfile(owner);
  const image = { ...input, path, sha256: hash(png), mediaType: savedImageEvidenceMediaType, why: '  Shows the saved measurement figure.  ' };
  const patGrant = space.pat(owner);
  let pat = await space.client(patGrant.token);
  const oauth = await space.client(space.oauth(viewer, { projectIds: [projectId], allowEvidence: true }));
  const sourceOnly = await space.client(space.pat(owner, ['source']).token);
  const proposalOnly = await space.client(space.pat(owner, ['review', 'propose-evidence']).token);
  const legacy = await space.client(space.legacy, '/api/latex/mcp');
  for (const client of [sourceOnly, proposalOnly, legacy]) assert.ok(!(await tools(client)).includes('get_evidence'));
  const listedFiles = await sourceOnly.callTool({ name: 'get_overview', arguments: { projectId } });
  assert.equal(JSON.stringify(listedFiles).includes(path), false);
  assert.deepEqual((await evidence(pat, task.id)).structuredContent, { projectId, taskId: task.id, evidence: [] });

  const defaultListing = await responseOf(await request(owner, 'GET'), 200);
  assert.equal(defaultListing.imageAttachments, undefined);
  const profiledListing = await responseOf(await request(acting, 'GET'), 200);
  assert.deepEqual(profiledListing, { ...defaultListing, imageAttachments: [] });
  assert.equal(profiledListing.savedHead.snapshotId, image.snapshotId);

  assert.equal((await responseOf(await request(owner, 'POST', endpoint, image, 'plain-image'), 400)).error, 'cloud-evidence-input');
  assert.equal((await responseOf(await request(imageProfile(viewer), 'POST', endpoint, image, 'viewer-image'), 403)).error, 'edit-access-required');
  assert.equal((await responseOf(await request(imageProfile(editor), 'POST', endpoint, image, 'other-editor-image'), 403)).error, 'cloud-evidence-access');
  const wrongCheckpoint = { headers: { ...acting.headers, 'X-Strata-Checkpoint-Owner': 'c'.repeat(43) } };
  assert.equal((await responseOf(await request(wrongCheckpoint, 'POST', endpoint, image, 'wrong-image-checkpoint'), 409)).error,
    'review-session-changed');
  for (const [operation, overrides, status, error] of [
    ['blank-why', { why: ' ' }, 400, 'cloud-evidence-input'],
    ['overlong-why', { why: 'x'.repeat(301) }, 400, 'cloud-evidence-input'],
    ['wrong-thread', { threadId: input.threadId + 1 }, 404, 'not-found'],
    ['wrong-image-sha', { sha256: '0'.repeat(64) }, 409, 'cloud-evidence-source-changed'],
    ['wrong-image-snapshot', { snapshotId: 'image-other-head' }, 409, 'revision-conflict'],
    ['request-content-not-source', { data: png.toString('base64') }, 413, 'review-payload-too-large'],
    ['additional-field', { data: 'supplied bytes' }, 400, 'cloud-evidence-input'],
  ]) {
    const result = await responseOf(await request(acting, 'POST', endpoint, { ...image, ...overrides }, operation), status);
    assert.equal(result.error, error);
  }
  assert.deepEqual((await responseOf(await request(acting, 'GET'), 200)).imageAttachments, []);
  const { receipt: text } = await responseOf(await request(acting, 'POST', endpoint, input, 'keep-text'), 201);
  const { receipt } = await responseOf(await request(acting, 'POST', endpoint, image, 'share-image'), 201);
  const { id, sharedAt, actor } = receipt;
  assert.match(id, /^[a-f0-9-]{36}$/u);
  assert.deepEqual(receipt, {
    actor, id, projectId, taskId: task.id, threadId: input.threadId, revision: 1, path, sha256: hash(png),
    byteLength: png.byteLength, kind: 'project_file', mediaType: 'image/png', width: 170, height: 126,
    why: image.why.trim(), sharedAt,
  });
  assert.equal(actor.role, 'owner');
  assert.deepEqual(await responseOf(await request(acting, 'POST', endpoint, image, 'share-image'), 200), { receipt });
  assert.equal((await responseOf(await request(acting, 'POST', endpoint, { ...image, why: 'Different research reason.' }, 'share-image'), 409)).error,
    'operation-conflict');
  assert.equal((await responseOf(await request(acting, 'POST', endpoint, image, 'keep-text'), 409)).error, 'operation-conflict');
  assert.deepEqual(await responseOf(await request(owner, 'GET'), 200), { ...defaultListing, attachments: [text] });
  assert.deepEqual(await responseOf(await request(acting, 'GET'), 200), { ...profiledListing, attachments: [text], imageAttachments: [receipt] });

  async function expectImage(client) {
    const detail = await evidence(client, task.id, { attachmentId: id });
    assert.deepEqual(detail.structuredContent, receipt);
    assert.deepEqual(detail.content, [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }]);
    assert.equal(hash(Buffer.from(detail.content[0].data, 'base64')), receipt.sha256);
  }
  const source = await oauth.callTool({ name: 'read_review_source',
    arguments: { projectId, taskId: task.id, threadId: input.threadId, expectedRevision: 1 } });
  assert.equal(source.structuredContent.path, main);
  assert.ok(source.content[0].text.includes(threadQuote));
  for (const client of [pat, oauth]) await expectImage(client);
  const mcpList = await evidence(pat, task.id);
  assert.deepEqual(mcpList.structuredContent.attachments, [text, receipt]);
  assert.equal(JSON.stringify(mcpList).includes(png.toString('base64').slice(0, 120)), false);
  assert.equal(JSON.stringify(mcpList).includes(nearbyImage), false);
  assert.equal((await evidence(pat, otherTask.id, { attachmentId: id })).structuredContent.error, 'cloud-evidence-missing');
  assert.equal((await evidence(pat, task.id, { attachmentId: id, projectId: otherProjectId })).structuredContent.error, 'access-denied');

  // The text-only revocation contract cannot revoke an image.
  await responseOf(await request(owner, 'DELETE', endpoint + '/' + id), 204);
  await expectImage(pat);
  await responseOf(await request(acting, 'DELETE', endpoint + '/' + text.id), 404);
  assert.deepEqual((await evidence(pat, task.id, { attachmentId: text.id })).content, [{ type: 'text', text: fileText }]);

  await responseOf(await space.removeViewer(), 204);
  await assert.rejects(evidence(oauth, task.id, { attachmentId: id }), { code: 401 });
  projectMaps(doc).files.set(path, new Uint8Array(pngFixture(20, 16)));
  assert.equal(cloud.commitSnapshot(owner.principal, { projectId, operationId: 'same-image-path-new-version',
    expectedRevision: head.headRevision, payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true }).headRevision, 2);
  assert.equal((await responseOf(await request(acting, 'POST', endpoint, image, 'expired-image-preview'), 409)).error, 'revision-conflict');
  await space.restart();
  pat = await space.client(patGrant.token);
  await expectImage(pat);
  assert.deepEqual(await responseOf(await request(acting, 'POST', endpoint, image, 'share-image'), 200), { receipt });
  const revocation = { id, revokedAt: new Date(now()).toISOString() };
  assert.deepEqual(await responseOf(await request(acting, 'DELETE', endpoint + '/' + id), 200), revocation);
  assert.deepEqual(await responseOf(await request(acting, 'DELETE', endpoint + '/' + id), 200), revocation);
  assert.equal((await evidence(pat, task.id, { attachmentId: id })).structuredContent.error, 'cloud-evidence-missing');
  assert.deepEqual((await evidence(pat, task.id)).structuredContent.attachments, [text]);
  assert.deepEqual(await responseOf(await request(acting, 'POST', endpoint, image, 'share-image'), 200),
    { receipt: { ...receipt, revokedAt: revocation.revokedAt } });
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const stored = database.prepare('SELECT content, snapshot_id FROM latex_cloud_image_evidence WHERE id = ?').get(id);
    assert.equal(stored.content, null);
    assert.equal(stored.snapshot_id, head.snapshotId);
  } finally { database.close(); }
  t.diagnostic(JSON.stringify({ imageBytes: png.byteLength, sha256: receipt.sha256, realImageBlock: true,
    literalSavedSource: true, oldTextProjection: true, samePathFrozen: true, memberRevoked: true, erasedAndReplayRetired: true }));
});

test('saved PNG evidence rejects malformed rasters and enforces shared content quotas', async t => {
  const signature = pngFixture(2, 2);
  const badCrc = Buffer.from(signature);
  badCrc[badCrc.length - 7] ^= 1;
  const filter = Buffer.alloc(18);
  filter[0] = 5;
  const padded = length => {
    const plain = pngFixture(2, 2);
    const comment = Buffer.concat([Buffer.from('Comment\0'), Buffer.alloc(length - plain.length - 20, 65)]);
    return pngFixture(2, 2, { extra: [pngChunk('tEXt', comment)] });
  };
  const max = padded(maxSavedImageEvidenceBytes);
  assert.equal(max.byteLength, maxSavedImageEvidenceBytes);
  const rejected = [
    ['signature', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 400, 'cloud-evidence-input'],
    ['crc', badCrc, 400, 'cloud-evidence-input'],
    ['trailing', Buffer.concat([signature, Buffer.from('trailing')]), 400, 'cloud-evidence-input'],
    ['truncated', signature.subarray(0, -12), 400, 'cloud-evidence-input'],
    ['invalid-filter', pngFixture(2, 2, { raster: filter }), 400, 'cloud-evidence-input'],
    ['inflate-overrun', pngFixture(2, 2, { raster: Buffer.alloc(1024 * 1024), level: 9 }), 400, 'cloud-evidence-input'],
    ['oversize-dimension', pngFixture(2049, 2, { raster: Buffer.alloc(2) }), 413, 'cloud-evidence-size'],
    ['oversize-area', pngFixture(2048, 2048, { raster: Buffer.alloc(2) }), 413, 'cloud-evidence-size'],
    ['apng', pngFixture(2, 2, { extra: [pngChunk('acTL', Buffer.alloc(8))] }), 400, 'cloud-evidence-input'],
    ['compressed-metadata', pngFixture(2, 2, { extra: [pngChunk('zTXt', Buffer.from('metadata\0'))] }), 400, 'cloud-evidence-input'],
    ['over-packed-limit', padded(maxSavedImageEvidenceBytes + 1), 413, 'cloud-evidence-size'],
  ];
  const imagePath = name => 'images/' + name + '.png';
  const extraFiles = {
    [imagePath('max')]: max, [imagePath('small')]: signature,
    ...Object.fromEntries(rejected.map(([name, bytes]) => [imagePath(name), bytes])),
  };
  const { owner, input, request, endpoint, task, client, pat } = await fixture(t, { extraFiles });
  const acting = imageProfile(owner);
  const share = (name, operationId = name) => request(acting, 'POST', endpoint, {
    ...input, path: imagePath(name), sha256: hash(extraFiles[imagePath(name)]), mediaType: 'image/png', why: 'Confirmed saved source.',
  }, operationId);
  for (const [name, _bytes, status, error] of rejected) {
    assert.equal((await responseOf(await share(name), status)).error, error, name);
  }
  assert.deepEqual((await responseOf(await request(acting, 'GET'), 200)).imageAttachments, []);
  const { receipt } = await responseOf(await share('max'), 201);
  assert.equal(receipt.byteLength, maxSavedImageEvidenceBytes);
  const sdk = await client(pat(owner).token);
  const capDetail = await evidence(sdk, task.id, { attachmentId: receipt.id });
  assert.deepEqual(capDetail.structuredContent, receipt);
  assert.equal(capDetail.content[0].data.length, 400_000);
  assert.deepEqual(Buffer.from(capDetail.content[0].data, 'base64'), max);
  assert.equal((await responseOf(await share('max', 'owner-quota'), 507)).error, 'cloud-evidence-limit');
  await responseOf(await request(acting, 'DELETE', endpoint + '/' + receipt.id), 200);
  await responseOf(await request(owner, 'POST', endpoint, input, 'count-text'), 201);
  for (let index = 0; index < 7; index++) await responseOf(await share('small', 'count-small-' + index), 201);
  assert.equal((await responseOf(await share('small', 'mixed-task-quota'), 507)).error, 'cloud-evidence-limit');
  const listed = await responseOf(await request(acting, 'GET'), 200);
  assert.equal(listed.attachments.length, 1);
  assert.equal(listed.imageAttachments.length, 7);
});

test('recognizes only unambiguous full-commit GitHub file line locations', async () => {
  const { gitHubRepositorySource } = await import('../../src/latex/repositoryEvidence.js');
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const github = 'https://github.com';
  const url = github + '/tide-lab/analysis.tools/blob/' + commit;
  const valid = gitHubRepositorySource(url + '/scripts/m%C3%A9thode%20A.py?plain=1#L40-L58');
  const base = { host: 'github.com', owner: 'tide-lab', repository: 'analysis.tools', commit };
  assert.deepEqual(valid, { ...base, path: 'scripts/méthode A.py', fromLine: 40, toLine: 58 });
  assert.deepEqual(gitHubRepositorySource(url + '/results%23final.txt#L71'),
    { ...base, path: 'results#final.txt', fromLine: 71, toLine: 71 });
  assert.deepEqual(gitHubRepositorySource(url.replace(commit, commit.toUpperCase()).replace(github, github + ':443') + '/abc.py#L1'),
    { ...base, path: 'abc.py', fromLine: 1, toLine: 1 });
  for (const candidate of [
    url.replace(commit, 'main') + '/stats.py#L40-L58',
    url.replace(commit, commit.slice(0, 7)) + '/stats.py#L40-L58',
    url.replace(commit, commit + '0') + '/stats.py#L40-L58',
    url.replace('/blob/', '/tree/') + '/stats.py#L40-L58',
    url.replace(github, 'http://github.com') + '/stats.py#L40',
    url.replace(github, github + ':444') + '/stats.py#L40',
    url.replace(github, 'https://github.com.example.test') + '/stats.py#L40',
    url.replace(github, 'https://forged:credential@github.com') + '/stats.py#L40',
    url.replace(github, 'https://@github.com') + '/stats.py#L40',
    url.replace(github, 'https://raw.githubusercontent.com') + '/stats.py#L40',
    url.replace(github, 'https://github.com.') + '/stats.py#L40',
    url + '/folder%2Ffile.py#L40',
    url + '/folder%5cfile.py#L40',
    url + '/folder%252Ffile.py#L40',
    url + '/bad%00name.py#L40',
    url + '/bad%E2%80%ABname.py#L40',
    url + '/bad%ZZname.py#L40',
    url + '/a/%2e%2e/stats.py#L40',
    url + '/a//stats.py#L40',
    url + '/stats.py',
    url + '/stats.py?ref=main#L40',
    url + '/stats.py#L40-L2',
    url + '/stats.py#L040',
    url + '/stats.py#L9007199254740992',
    url + '/stats.py#L40-L58-L60',
    url + '/stats.py#L40%2DL58',
    url + '/stats.py#L40\t-L58',
    url + '/stats.py#L0',
  ]) assert.equal(gitHubRepositorySource(candidate), null, candidate);
});

test('attach_evidence accepts its calculation example and reports the first incorrect field without echoing data', async t => {
  const space = await fixture(t);
  const { owner, task } = space;
  const client = await space.client(space.pat(owner, ['review', 'propose-evidence']).token);
  const definition = (await client.listTools()).tools.find(tool => tool.name === 'attach_evidence');
  const example = JSON.parse(definition.inputSchema.properties.data.description.split('Calculation data example ')[1]);
  const attach = (data, kind = 'calculation') => client.callTool({ name: 'attach_evidence', arguments: {
    projectId, taskId: task.id, threadId: task.threadIds[0], expectedRevision: 1,
    operationId: 'check-mean-difference', title: 'Mean difference', why: 'Verify two reported averages.', kind, data,
  } });
  for (const [data, field, kind] of [
    [{ ...example, key: 'diff', inputs: { A: '0.412' } }, 'data.key'],
    [{ ...example, result: '0.025' }, 'data.result'],
    [{ ...example, inputs: { A: '0.412' } }, 'data.inputs'],
    [{ ...example, steps: ['private-text'] }, 'data.steps[0].id'],
    [{ ...example, result: { ...example.result, fraction: ['2', '0'] } }, 'data.result.fraction[1]'],
    [{ ...example, inputs: [{ ...example.inputs[0], location: { name: 'private-text' } }] }, 'data.inputs[0].location'],
    [{ ...example, inputs: [{ ...example.inputs[0], location: {
      name: 'measurements.xlsx', sheet: 'Data', range: 'private-text', revision: 'sha256:' + 'b'.repeat(64),
    } }] }, 'data.inputs[0].location.range'],
    [{ url: 'private-text' }, 'data.url', 'link'],
    [{ path: 'private-text', sha256: 'private-text', bytes: 1 }, 'data.sha256', 'local_file'],
  ]) {
    const response = await attach(data, kind);
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent.error, 'cloud-evidence-input');
    assert.equal(response.structuredContent.field, field);
    assert.ok(JSON.parse(response.content[0].text).message.includes(field));
    assert.doesNotMatch(JSON.stringify(response), /private-text/u);
  }
  const { structuredContent: proposal } = await attach(example);
  assert.equal(proposal.state, 'pending');
  assert.equal(proposal.verification, 'unverified');
  assert.equal((await attach(example)).structuredContent.id, proposal.id);
});

test('approved local file evidence returns a precise reference only and binds retries to its location', async t => {
  const space = await fixture(t);
  const { owner, viewer, request, task, taskApi } = space;
  const submitter = await space.client(space.pat(owner, ['review', 'propose-evidence']).token);
  const reader = await space.client(space.oauth(viewer, { projectIds: [projectId], allowEvidence: true }));
  const original = 'plant,height\n1,12\n2,15\n';
  const data = { path: 'study/height.csv', bytes: Buffer.byteLength(original),
    sha256: createHash('sha256').update(original).digest('hex'), location: { range: 'B2:B3' } };
  const record = { projectId, taskId: task.id, threadId: task.threadIds[0], expectedRevision: 1,
    operationId: 'height-source', title: 'Observed heights', why: 'Heights used to compute the mean.', kind: 'local_file', data };
  const attach = input => submitter.callTool({ name: 'attach_evidence', arguments: input });
  const { structuredContent: created } = await attach(record);
  assert.equal(created.state, 'pending');
  assert.equal((await attach(record)).structuredContent.id, created.id);
  assert.equal((await attach({ ...record, data: { ...data, location: { range: 'C2:C3' } } })).isError, true);
  const select = () => evidence(reader, task.id, { attachmentId: created.id }).then(result => result.structuredContent);
  assert.equal((await select()).error, 'cloud-evidence-missing');
  const path = taskApi + '/evidence-proposals/' + created.id;
  await responseOf(await request(owner, 'POST', path, { decision: 'approve', expectedRevision: 1 }, 'share-heights'), 200);
  const shared = await select();
  assert.deepEqual(shared.data, { ...data, name: 'height.csv' });
  assert.equal(shared.verification, 'unverified');
  await responseOf(await request(owner, 'POST', path, { decision: 'revoke' }, 'unshare-heights'), 200);
  assert.equal((await select()).error, 'cloud-evidence-missing');
});

test('approved GitHub links expose a pinned unverified locator without changing stored link evidence', async t => {
  const space = await fixture(t);
  const { owner, viewer, request, task, taskApi, databasePath } = space;
  const submitter = await space.client(space.pat(owner, ['review', 'propose-evidence']).token);
  const reader = await space.client(space.oauth(viewer, { projectIds: [projectId], allowEvidence: true }));
  assert.ok((await tools(submitter)).includes('attach_evidence'));
  assert.ok(!(await tools(submitter)).includes('get_evidence'));
  assert.ok(!(await tools(reader)).includes('attach_evidence'));
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const record = {
    projectId, taskId: task.id, threadId: task.threadIds[0], expectedRevision: 1,
    operationId: 'reported-source', title: 'Analysis source', why: 'The calculation is described here.',
    kind: 'link', data: { url: 'https://github.com/tide-lab/analysis/blob/' + commit + '/scripts/model%20fit.py#L40-L58',
      quote: 'mean_change = samples.mean()', title: 'Original calculation' },
  };
  const repo = { host: 'github.com', owner: 'tide-lab', repository: 'analysis', commit,
    path: 'scripts/model fit.py', fromLine: 40, toLine: 58 };
  const { structuredContent: created } = await submitter.callTool({ name: 'attach_evidence', arguments: record });
  assert.equal(created.state, 'pending');
  assert.equal(created.verification, 'unverified');
  assert.equal(created.repositorySource, undefined);
  const { id } = created;
  const path = taskApi + '/evidence-proposals/' + id;
  const pending = await responseOf(await request(owner, 'GET', path), 200);
  assert.deepEqual(pending.repositorySource, repo);
  assert.deepEqual(pending.data, record.data);
  assert.equal((await evidence(reader, task.id, { attachmentId: id })).structuredContent.error, 'cloud-evidence-missing');

  const approve = await responseOf(await request(owner, 'POST', path, { decision: 'approve', expectedRevision: 1 }, 'approve-repository'), 200);
  assert.equal(approve.receipt.state, 'approved');
  assert.equal(approve.receipt.verification, 'unverified');
  const detail = await evidence(reader, task.id, { attachmentId: id });
  assert.deepEqual(detail.structuredContent.repositorySource, repo);
  assert.deepEqual(detail.structuredContent.data, record.data);
  assert.equal(detail.structuredContent.verification, 'unverified');
  const listing = await evidence(reader, task.id);
  assert.equal(listing.structuredContent.attachments[0].repositorySource, undefined);
  assert.equal(listing.structuredContent.attachments[0].verification, 'unverified');

  const branch = { ...record, operationId: 'ordinary-moving-link',
    data: { ...record.data, url: record.data.url.replace(commit, 'main') } };
  const { structuredContent: moving } = await submitter.callTool({ name: 'attach_evidence', arguments: branch });
  const movingRead = await responseOf(await request(owner, 'GET', taskApi + '/evidence-proposals/' + moving.id), 200);
  assert.equal(movingRead.repositorySource, undefined);
  assert.deepEqual(movingRead.data, branch.data);

  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const stored = db.prepare('SELECT payload, receipt FROM latex_cloud_evidence_proposals WHERE id = ?').get(id);
    const payload = JSON.parse(stored.payload);
    assert.deepEqual(payload.data, record.data);
    assert.ok(!Object.hasOwn(payload, 'repositorySource'));
    assert.ok(!Object.hasOwn(JSON.parse(stored.receipt), 'repositorySource'));
  } finally { db.close(); }
  await responseOf(await request(owner, 'POST', path, { decision: 'revoke' }, 'withdraw-repository'), 200);
  assert.equal((await evidence(reader, task.id, { attachmentId: id })).structuredContent.error, 'cloud-evidence-missing');
  t.diagnostic(JSON.stringify({ officialPatAndOAuthSdk: true, pinnedShaAndLines: true, noVerificationUpgrade: true,
    oldStoredLinkShape: true, ordinaryBranchStillLink: true, noPendingOrWithdrawnPayload: true }));
});

test('retains exact evidence only when both origin and the currently approved saved file can be proved', async t => {
  const hidden = 'chapters/unshared.tex';
  const imagePath = 'images/hydrograph.png';
  const image = pngFixture(9, 7);
  const space = await fixture(t, { textFiles: { [hidden]: 'Synthetic withheld draft.' }, extraFiles: { [imagePath]: image } });
  const { owner, editor, head, cloud, doc, databasePath, task, endpoint, input, request } = space;
  const client = await space.client(space.pat(editor, ['source', 'review', 'evidence']).token);
  const share = async (actor, path, payload, op) => (await responseOf(await request(actor, 'POST', endpoint,
    { ...input, path, ...payload }, op), 201)).receipt;
  const text = await share(owner, filePath, { sha256: hash(fileText) }, 'original-text-receipt');
  const png = await share(imageProfile(owner), imagePath, {
    sha256: hash(image), mediaType: 'image/png', why: 'A saved source with exact byte-level provenance.',
  }, 'original-png-receipt');

  const sqlite = new DatabaseSync(databasePath);
  try {
    assert.equal(sqlite.prepare('SELECT count(*) AS count FROM latex_cloud_file_evidence_source_identity').get().count, 2);
    sqlite.prepare('DELETE FROM latex_cloud_file_evidence_source_identity WHERE id = ?').run(text.id);
  } finally { sqlite.close(); }
  const first = cloud.writeProjectFileVisibility(owner.principal, projectId,
    { path: hidden, visible: false, revision: head.headRevision, epoch: 0 });
  assert.deepEqual(first.files.filter(({ path }) => [hidden, filePath, imagePath].includes(path)),
    [{ path: hidden, visible: false }, { path: filePath, visible: true }, { path: imagePath, visible: true }]);
  const list = async () => (await evidence(client, task.id)).structuredContent;
  const record = id => evidence(client, task.id, { attachmentId: id });
  assert.deepEqual((await list()).attachments.map(row => row.id), [text.id, png.id]);
  assert.equal((await record(text.id)).content[0].text, fileText);
  assert.deepEqual(Buffer.from((await record(png.id)).content[0].data, 'base64'), image);
  const normalRead = await client.callTool({ name: 'read', arguments: { projectId, path: filePath } });
  assert.equal(normalRead.structuredContent.error, 'manuscript-file-unavailable');

  const maps = projectMaps(doc);
  maps.files.get(main).insert(maps.files.get(main).length, 'An unrelated saved paragraph.\n');
  const next = cloud.commitSnapshot(owner.principal, { projectId, operationId: 'unrelated-save',
    expectedRevision: head.headRevision, payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat });
  assert.equal(next.headRevision, 2);
  assert.deepEqual((await list()).attachments.map(row => row.id), [text.id, png.id]);
  const original = { projectId, snapshotId: head.snapshotId };
  assert.throws(() => cloud.releaseHistoricalSnapshot(owner.principal, original), { code: 'snapshot-protected' });
  assert.deepEqual((await list()).attachments.map(row => row.id), [text.id, png.id]);
  // Exercise evidence recovery with a payload that an earlier writer already removed.
  assert.equal(cloud.deleteSnapshot(owner.principal, original), true);
  assert.deepEqual((await list()).attachments.map(row => row.id), [png.id]);
  const missing = await record(text.id);
  assert.equal(missing.structuredContent.error, 'cloud-evidence-missing');
  assert.ok(!JSON.stringify(missing).includes(filePath));
  assert.deepEqual(Buffer.from((await record(png.id)).content[0].data, 'base64'), image);
  const human = await responseOf(await request(imageProfile(owner), 'GET'), 200);
  assert.deepEqual(human.attachments.map(row => row.id), [text.id]);
  assert.deepEqual(human.imageAttachments.map(row => row.id), [png.id]);

  await responseOf(await request(imageProfile(owner), 'DELETE', endpoint + '/' + png.id), 200);
  assert.equal((await record(png.id)).structuredContent.error, 'cloud-evidence-missing');
  t.diagnostic(JSON.stringify({ oldProofResolvedBeforeRetention: true, prunedUnprovedAttachmentDenied: true,
    newlyBoundSiblingReadableWithOriginalBytes: true, normalSourceReadRefused: true, archivedHumanReceiptsPreserved: true,
    explicitEvidenceWithdrawalRefused: true }));
});
