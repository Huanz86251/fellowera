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
import { manuscriptOutline } from '../../scripts/latex-account-mcp-file-context.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { maxRoomUpdateBytes } from '../../src/latex/accountRoomLimits.js';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { fileType, projectMaps, putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://site.version-history.example.test';
const apiOrigin = 'https://api.version-history.example.test';
const resource = apiOrigin + '/mcp';
const clientId = 'history-fixture';
const redirectUri = 'https://model.version-history.example.test/callback';
const projectId = 'shoreline';
const otherProject = 'catalog';
const main = 'main.tex';
const tool = 'list_versions';
const privateMarker = 'HISTORICAL-SOURCE-ONLY-SYNTHETIC';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-version-history-'));
  const databasePath = join(directory, 'history.sqlite');
  let timestamp = Date.parse('2026-12-04T19:00:00Z');
  const now = () => timestamp;
  const sessions = openLatexAccountSessions(databasePath, now);
  const cloud = openLatexCloudStore(databasePath, { now, maxAutoSaves: 40, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } });
  const doc = new Y.Doc();
  const clients = [];
  const unexpected = () => assert.fail('The loopback history fixture must not call an external service.');
  let server;
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    server?.closeRooms();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    doc.destroy();
    cloud.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });
  server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath, now, enableMcp: true,
    mcpOAuthClients: [{ clientId, name: 'History fixture', redirectUris: [redirectUri] }],
    identity: { authorizationUrl: unexpected, exchangeCode: unexpected } });
  function account(subject) {
    const registration = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(registration.token, registration.state));
    const session = sessions.completeLogin(registration.token, { issuer: 'https://identity.version-history.example.test', subject });
    return { session, principal: sessions.principal(session) };
  }
  const owner = account('owner');
  const editor = account('editor');
  putProject(doc, { title: 'Shoreline manuscript', main, files: { [main]: 'Earlier source.\n', 'older.tex': privateMarker } });
  const first = cloud.provisionProject({ projectId, ownerId: owner.principal.accountId,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }],
    title: 'Shoreline manuscript', payload: Y.encodeStateAsUpdate(doc) }).receipt;
  const { files } = projectMaps(doc);
  files.delete('older.tex');
  function save(expectedRevision, actor = owner) {
    timestamp += 60_000;
    const text = files.get(main);
    text.insert(text.length, 'Saved manuscript update ' + (expectedRevision + 1) + '.\n');
    return cloud.commitSnapshot(actor.principal, { projectId, operationId: 'save-' + expectedRevision,
      expectedRevision, payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  }
  const second = save(1, editor);
  const third = save(2);
  writeFixture('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)', otherProject, owner.principal.accountId);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  async function connect(token) {
    const client = new Client({ name: 'History SDK fixture', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + server.address().port + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    return client;
  }
  function request(actor, path, method = 'GET') {
    return fetch(new URL(path, 'http://127.0.0.1:' + server.address().port), { method,
      headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + actor.session,
        'X-Strata-Checkpoint-Owner': accountCheckpointOwner(actor.session, actor.principal) } });
  }
  function personal(actor, projectIds, history = false) {
    return cloud.mcpPersonalTokens.create(actor.principal, { name: 'Version review', projectIds, days: 7,
      permissions: ['source', 'review', ...(history ? ['history:read'] : [])] });
  }
  function oauth(actor, selection) {
    const verifier = 'v'.repeat(48);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const auth = cloud.mcpOAuthGrants.authorization;
    const scope = selection.allowProposals ? 'review:read review:propose' : 'review:read';
    const { requestId } = auth.start({ clientId, resource, redirectUri, responseType: 'code', scope,
      codeChallenge: challenge, codeChallengeMethod: 'S256' });
    const { confirmation } = auth.open(requestId, actor.session, selection);
    const { code } = auth.decide(requestId, actor.session, { ...selection, confirmation, decision: 'approve' });
    return auth.exchange({ clientId, resource, redirectUri, code, codeVerifier: verifier }).access_token;
  }
  function writeFixture(sql, ...params) {
    const db = new DatabaseSync(databasePath);
    try { db.prepare(sql).run(...params); }
    finally { db.close(); }
  }
  function readFixture(sql, ...params) {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try { return db.prepare(sql).all(...params); }
    finally { db.close(); }
  }
  function transfer(actor) {
    writeFixture('UPDATE latex_projects SET owner_id = ? WHERE id = ?', actor.principal.accountId, projectId);
  }
  function oldOwnerRemainsEditor() {
    writeFixture('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)',
      projectId, owner.principal.accountId, 'editor');
  }
  return { owner, editor, cloud, doc, first, second, third, save, now, personal, oauth, connect, transfer, oldOwnerRemainsEditor,
    readFixture, writeFixture, request, tick: () => { timestamp += 1_000; }, account,
    rewind(revision, snapshotId) {
      writeFixture('UPDATE latex_projects SET revision = ?, history_revision = ?, head_snapshot_id = ? WHERE id = ?',
        revision, revision, snapshotId, projectId);
    } };
}

const history = (client, args = {}) => client.callTool({ name: tool, arguments: args });
const tools = async client => (await client.listTools()).tools.map(({ name }) => name);
function version(receipt, isHead = false) {
  return { revision: receipt.snapshotRevision, committedAt: receipt.committedAt, isHead };
}

test('lists only approved version metadata through OAuth and PAT with bounded, revision-pinned continuation', async t => {
  const { owner, editor, cloud, first, second, third, save, now, personal, oauth, connect, rewind } = await fixture(t);
  const regular = await connect(oauth(owner, { projectIds: [projectId] }));
  const editorPat = await connect(personal(editor, [projectId]).token);
  for (const client of [regular, editorPat]) {
    assert.ok(!(await tools(client)).includes(tool));
    assert.equal((await history(client, { projectId })).isError, true);
  }

  const oauthHistory = await connect(oauth(owner, { projectIds: [projectId], allowHistory: true }));
  const patHistory = await connect(personal(owner, [projectId, otherProject], true).token);
  assert.equal((await history(patHistory)).structuredContent.error, 'mcp-project-required');
  assert.deepEqual((await history(patHistory, { projectId: otherProject })).structuredContent,
    { projectId: otherProject, headRevision: 0, versions: [], nextCursor: null });

  for (const client of [oauthHistory, patHistory]) {
    assert.ok((await tools(client)).includes(tool));
    const result = await history(client, { projectId, limit: 2 });
    assert.equal(result.isError, undefined);
    const info = result.structuredContent;
    assert.deepEqual(info, { projectId, headRevision: 3, versions: [version(third, true), version(second)], nextCursor: info.nextCursor });
    assert.match(info.nextCursor, /^[a-f0-9]{64}\.2$/u);
    assert.deepEqual(JSON.parse(result.content[0].text), info);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(privateMarker + '|older\\.tex|' + first.snapshotId));
    assert.deepEqual((await history(client, { projectId, cursor: info.nextCursor })).structuredContent,
      { projectId, headRevision: 3, versions: [version(first)], nextCursor: null });
    assert.equal((await history(client, { projectId, limit: 21 })).isError, true);
  }

  const firstPage = (await history(patHistory, { projectId, limit: 1 })).structuredContent;
  assert.equal((await history(patHistory, { projectId: otherProject, cursor: firstPage.nextCursor })).structuredContent.error, 'version-history-cursor');
  const secondPage = (await history(patHistory, { projectId, limit: 1, cursor: firstPage.nextCursor })).structuredContent;
  cloud.releaseHistoricalSnapshot(owner.principal, { projectId, snapshotId: second.snapshotId });
  assert.deepEqual((await history(patHistory, { projectId, cursor: secondPage.nextCursor })).structuredContent,
    { projectId, headRevision: 3, versions: [version(first)], nextCursor: null });
  assert.deepEqual((await history(patHistory, { projectId })).structuredContent.versions.map(item => item.revision), [3, 1]);

  const olderSource = await oauthHistory.callTool({ name: 'read', arguments: { projectId, path: 'main.tex', expectedRevision: 1 } });
  assert.deepEqual(olderSource.structuredContent, { error: 'revision-conflict', currentRevision: 3 });
  const fourth = save(3);
  assert.equal((await history(patHistory, { projectId, cursor: firstPage.nextCursor })).structuredContent.error, 'version-history-cursor');
  rewind(5, first.snapshotId);
  const restored = (await history(oauthHistory)).structuredContent;
  assert.deepEqual(restored, { projectId, headRevision: 5,
    versions: [version(fourth), version(third), version(first, true)], nextCursor: null });
  const restoredSource = await oauthHistory.callTool({ name: 'read', arguments: { projectId, path: main, expectedRevision: 5, fromLine: 1 } });
  assert.equal(restoredSource.isError, undefined);
  assert.equal(restoredSource.structuredContent.revision, 5);
  assert.equal(restoredSource.content[0].text, '1 Earlier source.\n');
  const opaque = cloud.commitSnapshot(owner.principal, { projectId: otherProject, operationId: 'opaque-save',
    expectedRevision: 0, payload: Buffer.from(privateMarker) });
  assert.equal(opaque.committedAt, new Date(now()).toISOString());
  assert.deepEqual((await history(patHistory, { projectId: otherProject })).structuredContent,
    { projectId: otherProject, headRevision: 1, versions: [version(opaque, true)], nextCursor: null });
  for (let revision = 5; revision < 25; revision++) save(revision);
  const capped = (await history(patHistory, { projectId })).structuredContent;
  assert.equal(capped.versions.length, 20);
  assert.equal(capped.versions[0].revision, 25);
  assert.deepEqual((await history(patHistory, { projectId, cursor: capped.nextCursor })).structuredContent.versions.map(item => item.revision),
    [4, 3, 1]);
});

test('does not restore an older history approval when ownership returns', async t => {
  const { owner, editor, oauth, personal, connect, oldOwnerRemainsEditor, transfer } = await fixture(t);
  const ownerPat = await connect(personal(owner, [projectId, otherProject], true).token);
  const ownerOauth = await connect(oauth(owner, { projectIds: [projectId, otherProject], allowHistory: true }));
  assert.equal((await history(ownerPat, { projectId })).structuredContent.versions.length, 3);
  assert.equal((await history(ownerOauth, { projectId })).structuredContent.versions.length, 3);

  oldOwnerRemainsEditor();
  for (const current of [editor, owner]) {
    transfer(current);
    assert.equal((await history(ownerPat, { projectId })).isError, true);
    assert.equal((await history(ownerOauth, { projectId })).isError, true);
    assert.equal((await history(ownerPat, { projectId: otherProject })).structuredContent.headRevision, 0);
    for (const client of [ownerPat, ownerOauth]) {
      const overview = await client.callTool({ name: 'get_overview', arguments: { projectId } });
      assert.equal(overview.structuredContent.revision, 3);
    }
  }
});

test('MCP text projections follow the authorized saved head across inline figures, replacement and restore', async t => {
  const { owner, editor, doc, save, rewind, personal, oauth, connect, cloud, readFixture } = await fixture(t);
  const { files } = projectMaps(doc);
  const figure = 'figures/photo.bin';
  const supplement = 'sections/summary.tex';
  files.set(figure, new Uint8Array(1_600_000).fill(173));
  files.set(supplement, fileType('\\section{Results}\nFirst result.\n'));
  const fourth = save(3);
  const readPayload = () => readFixture('SELECT payload FROM latex_snapshots WHERE project_id = ? AND id = ?',
    projectId, fourth.snapshotId)[0].payload;
  const before = readPayload();
  const app = await connect(oauth(owner, { projectIds: [projectId] }));
  const grant = personal(editor, [projectId]);
  const peer = await connect(grant.token);
  const page = (client, expectedRevision) => client.callTool({ name: 'read',
    arguments: { projectId, path: supplement, expectedRevision } });
  for (const client of [app, peer]) {
    const overview = await client.callTool({ name: 'get_overview', arguments: { projectId } });
    assert.deepEqual(overview.structuredContent.files, [main, supplement]);
    const outline = await client.callTool({ name: 'get_outline', arguments: { projectId, path: supplement, expectedRevision: 4 } });
    assert.deepEqual(outline.structuredContent.headings.map(item => item.title), ['Results']);
    const first = await page(client, 4);
    assert.equal(first.content[0].text, '1 \\section{Results}\n2 First result.\n');
    assert.ok(!JSON.stringify([overview, outline, first]).includes(figure));
  }
  assert.deepEqual(readPayload(), before);
  files.set(figure, new Uint8Array(32_768).fill(37));
  files.set(supplement, fileType('Revised result.'));
  save(4);
  assert.deepEqual((await page(peer, 4)).structuredContent, { error: 'revision-conflict', currentRevision: 5 });
  assert.equal((await page(app, 5)).content[0].text, '1 Revised result.');
  rewind(6, fourth.snapshotId);
  assert.equal((await page(peer, 6)).content[0].text, '1 \\section{Results}\n2 First result.\n');
  assert.equal(cloud.mcpPersonalTokens.revoke(editor.principal, grant.id), true);
  await assert.rejects(page(peer, 6), { code: 401 });
  assert.equal((await page(app, 6)).structuredContent.revision, 6);
  assert.deepEqual(readPayload(), before);
});

test('prints the exact saved outline continuation for an approved project', async t => {
  const { owner, doc, save, oauth, connect } = await fixture(t);
  const text = projectMaps(doc).files.get(main);
  text.insert(text.length, Array.from({ length: 66 }, (_, index) => '\\section{Heading ' + (index + 1) + '}\n').join(''));
  assert.equal(save(3).headRevision, 4);
  const client = await connect(oauth(owner, { projectIds: [projectId, otherProject] }));
  const { tools } = await client.listTools();
  for (const name of ['get_overview', 'get_outline', 'read']) {
    const { inputSchema } = tools.find(tool => tool.name === name);
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal(inputSchema.properties.projectId.type, 'string');
    assert.ok(!inputSchema.required?.includes('projectId'));
  }
  const conflictingRead = await client.callTool({ name: 'read', arguments: { projectId, path: main, offset: 0, fromLine: 1 } });
  assert.equal(conflictingRead.isError, true);
  assert.match(conflictingRead.content[0].text, /Specify either offset or fromLine/u);
  const outline = args => client.callTool({ name: 'get_outline', arguments: args });
  const first = await outline({ projectId, path: main });
  const { headings, nextOffset, revision } = first.structuredContent;
  assert.equal(first.isError, undefined);
  assert.equal(headings.length, 64);
  assert.equal(revision, 4);
  assert.ok(Number.isSafeInteger(nextOffset));
  const next = { projectId, path: main, expectedRevision: revision, offset: nextOffset };
  assert.ok(first.content[0].text.endsWith('[More saved outline. Continue with get_outline: ' + JSON.stringify(next) + ']'));
  const tail = await outline(next);
  assert.equal(tail.isError, undefined);
  assert.deepEqual(tail.structuredContent.headings.map(({ title }) => title), ['Heading 65', 'Heading 66']);
  assert.equal(tail.structuredContent.nextOffset, null);
  assert.doesNotMatch(tail.content[0].text, /Continue with get_outline/u);
});

test('keeps Unicode and page boundaries across dense comments, escaped percent signs and a final hidden section', () => {
  const visible = Array.from({ length: 65 }, (_, i) => '\\section{潮汐 🌊 ' + i + '}');
  const notes = '% margin \\section{Hidden}\r\n'.repeat(511);
  const lines = [notes, String.raw`x\%y\%z\% \section{A} %\section{Hidden}`,
    String.raw`\\%\section{Hidden}`, '%🙂' + '長'.repeat(512)];
  const left = [...lines, ...visible.slice(0, 63)].join('\n') + '\n';
  const text = left + visible.slice(63).join('\n') + '\n%\\section{Hidden}';
  const first = manuscriptOutline(text, 0);
  assert.equal(first.nextOffset, left.length);
  assert.deepEqual(first.headings.map(h => h.title), ['A', ...visible.slice(0, 63).map((_, i) => '潮汐 🌊 ' + i)]);
  const last = manuscriptOutline(text, first.nextOffset);
  assert.equal(last.nextOffset, null);
  assert.deepEqual(last.headings.map(h => h.title), ['潮汐 🌊 63', '潮汐 🌊 64']);
  assert.equal(last.headings[0].line, left.split('\n').length);
});

test('reads the current saved outline across comments, literal text and different project grants', async t => {
  const { owner, doc, save, personal, connect } = await fixture(t);
  const text = projectMaps(doc).files.get(main);
  text.delete(0, text.length);
  const comments = '% Synthetic margin note. \\section{Hidden}\r\n'.repeat(4_096);
  const titleComment = String.raw`% hidden } and \section{Hidden}`;
  text.insert(0, comments + [String.raw`\section{First}`, String.raw`A rate of 5\%: \subsection{Rates}`,
    String.raw`Even slashes \\% \section{Hidden}`, String.raw`Odd slashes \\\% \subsection{Observed}`,
    String.raw`\section{Multi` + titleComment + '\rline}', ''].join('\r\n'));
  assert.equal(save(3).headRevision, 4);
  const client = await connect(personal(owner, [projectId]).token);
  const other = await connect(personal(owner, [otherProject]).token);
  const outline = (caller, revision) => caller.callTool({ name: 'get_outline', arguments: { projectId, path: main, expectedRevision: revision } });
  const expected = [[4_097, 'First'], [4_098, 'Rates'], [4_100, 'Observed'], [4_101, 'Multi' + ' '.repeat(titleComment.length) + '\nline']];
  const positions = result => result.structuredContent.headings.map(({ line, title }) => [line, title]);
  assert.deepEqual(positions(await outline(client, 4)), expected);
  const denied = await outline(other, 4);
  assert.equal(denied.isError, true);
  assert.doesNotMatch(JSON.stringify(denied), /Observed/u);

  const after = [String.raw`\verb|\section{Hidden}|`, String.raw`\verb*+\section{Hidden}+`,
    ...['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment'].flatMap(name =>
      [`\\begin{${name}}`, String.raw`\section{Hidden}`, `\\end{${name}}`]), String.raw`\section{Second draft}`];
  text.insert(text.length, after.join('\n') + '\n');
  assert.equal(save(4).headRevision, 5);
  assert.deepEqual((await outline(client, 4)).structuredContent, { error: 'revision-conflict', currentRevision: 5 });
  assert.deepEqual(positions(await outline(client, 5)), [...expected, [4_121, 'Second draft']]);
});

async function citationFixture(t) {
  const f = await fixture(t);
  const { owner, cloud, doc, save, oauth, connect } = f;
  const quote = 'Compare \\cite{pinned}.';
  const source = ['\\documentclass{article}', '\\begin{document}', quote, '\\bibliography{references}', '\\end{document}', ''].join('\n');
  const { files } = projectMaps(doc);
  const text = files.get(main);
  text.delete(0, text.length);
  text.insert(0, source);
  const entry = '@article{pinned, title={Restored reference 🌊}, year={2026}}';
  files.set('references.bib', fileType('% Earlier line\r\n' + entry + '\r\n'));
  const retained = save(3);
  const from = source.indexOf(quote);
  const { event } = cloud.commitReviewAction(owner.principal, projectId, 'citation-thread', {
    type: 'thread', aiAccess: true, revision: 4, anchor: { path: main, quote, from, to: from + quote.length }, body: 'Check the citation.',
  }, 'Fixture owner');
  const { task } = cloud.commitAiTask(owner.principal, projectId, 'citation-task', {
    type: 'create', revision: 4, threadIds: [event.id], instructions: 'Read the pinned citation.',
  }, 'Fixture owner');
  const credential = oauth(owner, { projectIds: [projectId], allowProposals: true });
  const client = await connect(credential);
  const designation = { projectId, taskId: task.id, threadId: event.id, key: 'pinned' };
  const citation = (expectedRevision, caller = client, changes = {}) => caller.callTool({ name: 'read_review_citation',
    arguments: { ...designation, expectedRevision, ...changes } });
  const existing = await citation(4);
  assert.equal(existing.content[0].text, entry);
  assert.equal(existing.structuredContent.revision, 4);
  const latest = save(4);
  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: latest.snapshotId }), true);
  assert.equal(cloud.readHead(owner.principal, { projectId }, { expectedRevision: 6 }).snapshot.snapshotRevision, 4);
  return { ...f, retained, entry, event, task, client, credential, citation, existing };
}

test('records exact restored standard citations and reads the frozen physical source', async t => {
  const { owner, editor, cloud, doc, save, connect, personal, request, readFixture, tick, task, event, retained, entry, client,
    citation, existing, account } = await citationFixture(t);
  const taskPath = `/api/latex/projects/${projectId}/ai-tasks`;
  const proposalPath = `${taskPath}/${task.id}/proposal`;
  const metadata = async () => {
    const response = await request(editor, `${taskPath}?taskId=${task.id}`);
    assert.equal(response.status, 200);
    return (await response.json()).tasks[0];
  };
  const evidence = (actor = editor, kind = 'citation', threadId = event.id, round = 1) =>
    request(actor, `${proposalPath}/evidence?kind=${kind}&threadId=${threadId}&round=${round}`);
  const first = await citation(6);
  assert.equal(first.isError, undefined);
  assert.deepEqual(first.structuredContent, { ...existing.structuredContent, revision: 6 });
  assert.equal(first.content[0].text, entry);
  const recorded = await metadata();
  const [receipt] = recorded.citationReads;
  assert.equal(receipt.revision, 6);
  assert.deepEqual(recorded.citationReadSpans, [{ threadId: event.id, from: '% Earlier line\r\n'.length,
    to: '% Earlier line\r\n'.length + entry.length }]);
  assert.equal(recorded.evidenceOrigins[0].grants.length, 1);
  tick();
  assert.deepEqual((await citation(6)).structuredContent, first.structuredContent);
  assert.deepEqual((await metadata()).citationReads, [receipt]);
  assert.deepEqual((await metadata()).evidenceOrigins, recorded.evidenceOrigins);
  const secondGrant = personal(editor, [projectId]);
  const second = await connect(secondGrant.token);
  for (let retry = 0; retry < 2; retry++) assert.deepEqual((await citation(6, second)).structuredContent, first.structuredContent);
  const twoApprovals = await metadata();
  assert.deepEqual(twoApprovals.citationReads, [receipt]);
  assert.equal(twoApprovals.evidenceOrigins[0].grants.length, 2);
  assert.equal(cloud.mcpPersonalTokens.revoke(editor.principal, secondGrant.id), true);
  await assert.rejects(citation(6, second), { code: 401 });
  assert.deepEqual((await metadata()).evidenceOrigins, twoApprovals.evidenceOrigins);
  assert.deepEqual(readFixture('SELECT revision FROM latex_ai_task_citation_reads').map(row => row.revision), [4]);
  assert.deepEqual(readFixture('SELECT revision FROM latex_ai_task_evidence_origins').map(row => row.revision), [4]);

  const propose = changes => client.callTool({ name: 'submit_review_proposal', arguments: {
    projectId, taskId: task.id, operationId: changes.length ? 'restored-change' : 'restore-advice', baseRevision: 6,
    rationale: 'Check the bibliographic evidence.', questions: [], changes,
  } });
  assert.equal((await propose([{ threadId: event.id, before: 'Compare', after: 'Discuss' }])).structuredContent.error,
    'review-source-unavailable');
  assert.equal((await propose([])).structuredContent.baseRevision, 6);
  const proposal = await (await request(editor, proposalPath)).json();
  assert.deepEqual(proposal.proposal.preparedEvidence.citationReads, [receipt]);
  assert.deepEqual(proposal.proposal.preparedEvidence.citationReadSpans, recorded.citationReadSpans);
  assert.deepEqual(proposal.proposal.evidenceOrigins, twoApprovals.evidenceOrigins);
  assert.doesNotMatch(JSON.stringify(proposal), /snapshot_digest|snapshot_revision|history_id/u);
  assert.equal((await evidence()).status, 404);

  projectMaps(doc).files.get('references.bib').insert(0, '% New saved line\r\n');
  const newer = save(6);
  const historic = { projectId, taskId: task.id, kind: 'citation', read: receipt, text: entry };
  assert.deepEqual(await (await evidence()).json(), historic);
  for (const denied of [await evidence(account('outsider')), await evidence(editor, 'source'),
    await evidence(editor, 'citation', event.id + 1), await evidence(editor, 'citation', event.id, 2)]) {
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /Restored reference/u);
  }
  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: newer.snapshotId }), true);
  assert.equal((await citation(8)).structuredContent.revision, 8);
  assert.equal((await evidence()).status, 404);
  assert.deepEqual(readFixture('SELECT logical_revision, snapshot_revision FROM latex_ai_restored_citation_saves ORDER BY logical_revision')
    .map(({ logical_revision, snapshot_revision }) => [logical_revision, snapshot_revision]), [[6, 4], [8, 4]]);
  assert.equal((await metadata()).citationReads[0].revision, 8);
  save(8);
  assert.deepEqual(await (await evidence()).json(), historic);
  const release = await request(owner, `/api/latex/projects/${projectId}/snapshots/${retained.snapshotId}`, 'DELETE');
  assert.equal(release.status, 409);
  assert.deepEqual(await release.json(), { error: 'snapshot-protected' });
  assert.deepEqual(await (await evidence()).json(), historic);

  // A legacy writer may have released the physical source before this proposal was decided.
  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: retained.snapshotId }), true);
  assert.deepEqual(await (await evidence()).json(), { error: 'proposal-evidence-unavailable' });
  const afterRelease = await metadata();
  assert.equal(afterRelease.citationReads[0].revision, 8);
  assert.equal(afterRelease.evidenceOrigins, undefined);
  assert.deepEqual(readFixture('SELECT logical_revision, grants FROM latex_ai_restored_citations')
    .map(({ logical_revision, grants }) => [logical_revision, grants]), [[8, '[]']]);
});

test('never records a restored citation when its signed scope or saved binding does not match', async t => {
  const { owner, cloud, readFixture, writeFixture, connect, doc, citation, retained, client } = await citationFixture(t);
  const noRecord = () => assert.equal(readFixture('SELECT 1 FROM latex_ai_restored_citations').length, 0);
  assert.deepEqual((await citation(4)).structuredContent, { error: 'revision-conflict', currentRevision: 6 });
  assert.equal((await citation(6, client, { threadId: 999 })).structuredContent.error, 'review-thread-not-authorized');
  assert.equal((await citation(6, client, { projectId: otherProject })).structuredContent.error, 'access-denied');
  const short = cloud.mcpPersonalTokens.create(owner.principal, {
    name: 'Review only', projectIds: [projectId], days: 7, permissions: ['review'],
  });
  assert.ok(!(await tools(await connect(short.token))).includes('read_review_citation'));
  noRecord();
  assert.equal(readFixture('SELECT 1 FROM latex_ai_restored_citation_saves').length, 0);

  const foreign = cloud.commitSnapshot(owner.principal, { projectId: otherProject, operationId: 'foreign-scope', expectedRevision: 0,
    payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  const [baseline] = readFixture('SELECT history_id FROM latex_projects WHERE id = ?', projectId);
  writeFixture('UPDATE latex_projects SET head_snapshot_id = ? WHERE id = ?', foreign.snapshotId, projectId);
  assert.deepEqual((await citation(6)).structuredContent, { error: 'review-source-unavailable' });
  writeFixture('UPDATE latex_projects SET head_snapshot_id = ? WHERE id = ?', retained.snapshotId, projectId);
  writeFixture('UPDATE latex_projects SET history_id = ? WHERE id = ?', baseline.history_id, projectId);

  const [saved] = readFixture('SELECT byte_length, digest, payload FROM latex_snapshots WHERE id = ?', retained.snapshotId);
  writeFixture('UPDATE latex_snapshots SET digest = ? WHERE id = ?', '0'.repeat(64), retained.snapshotId);
  assert.deepEqual((await citation(6)).structuredContent, { error: 'review-source-unavailable' });
  const oversized = new Uint8Array(maxRoomUpdateBytes + 1);
  writeFixture('UPDATE latex_snapshots SET byte_length = ?, payload = ?, digest = ? WHERE id = ?', oversized.byteLength,
    oversized, createHash('sha256').update(oversized).digest('hex'), retained.snapshotId);
  assert.deepEqual((await citation(6)).structuredContent, { error: 'review-source-unavailable' });
  assert.equal(readFixture('SELECT 1 FROM latex_ai_restored_citation_saves').length, 0);
  noRecord();
  writeFixture('UPDATE latex_snapshots SET byte_length = ?, payload = ?, digest = ? WHERE id = ?', saved.byte_length,
    saved.payload, saved.digest, retained.snapshotId);
  assert.equal((await citation(6)).structuredContent.revision, 6);
  const old = readFixture('SELECT * FROM latex_ai_restored_citations');
  writeFixture('UPDATE latex_projects SET history_id = ? WHERE id = ?', 'another-history', projectId);
  assert.deepEqual((await citation(6)).structuredContent, { error: 'review-source-unavailable' });
  assert.deepEqual(readFixture('SELECT * FROM latex_ai_restored_citations'), old);
  assert.equal(readFixture('SELECT history_id FROM latex_ai_restored_citation_saves')[0].history_id, baseline.history_id);
});

test('lists and reads only eligible review tasks when the owner file policy follows a restored saved head', async t => {
  const { owner, cloud, doc, save, oauth, connect } = await fixture(t);
  const appendix = 'appendix.tex';
  const appendixSource = 'Synthetic unshared appendix.';
  projectMaps(doc).files.set(appendix, fileType(appendixSource));
  const retained = save(3);
  const latest = save(4);
  function thread(path, quote, operation) {
    return cloud.commitReviewAction(owner.principal, projectId, operation, {
      type: 'thread', aiAccess: true, revision: 5, anchor: { path, quote, from: 0, to: quote.length }, body: 'Review this saved passage.',
    }, 'Fixture owner').event.id;
  }
  function task(threadIds, operation) {
    return cloud.commitAiTask(owner.principal, projectId, operation, {
      type: 'create', revision: 5, threadIds, instructions: 'Review the selected saved passage.',
    }, 'Fixture owner').task.id;
  }
  const visibleThread = thread(main, 'Earlier source.', 'visible-thread');
  const hiddenThread = thread(appendix, appendixSource, 'hidden-thread');
  const visible = task([visibleThread], 'visible-task');
  const sibling = task([visibleThread], 'sibling-task');
  const hidden = task([visibleThread, hiddenThread], 'mixed-task');
  for (const [threadId, body] of [[visibleThread, 'Public field note.'], [hiddenThread, 'Private appendix note.']]) {
    cloud.commitReviewAction(owner.principal, projectId, 'reply-' + threadId, {
      type: 'reply', threadId, expectedAiAccessEventId: threadId, body,
    }, 'Fixture owner');
  }
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: appendix, visible: false, revision: 5, epoch: 0 });
  const project = await connect(oauth(owner, { projectIds: [projectId] }));
  const selected = await connect(oauth(owner, { projectId, taskIds: [visible, hidden] }));
  const reviewToken = cloud.mcpPersonalTokens.create(owner.principal, {
    name: 'Restored task review', projectIds: [projectId], days: 7, permissions: ['review'],
  });
  const reviewOnly = await connect(reviewToken.token);
  const call = (name, args = {}) => project.callTool({ name, arguments: { projectId, ...args } });
  const projectTasks = () => call('list_review_tasks');
  const selectedTasks = () => selected.callTool({ name: 'list_review_tasks', arguments: {} });
  const ids = result => result.structuredContent.tasks.map(({ id }) => id);
  assert.deepEqual(ids(await projectTasks()), [visible, sibling]);
  assert.deepEqual(ids(await selectedTasks()), [visible]);

  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: latest.snapshotId }), true);
  const { snapshot } = cloud.readHead(owner.principal, { projectId }, { expectedRevision: 6 });
  assert.equal(snapshot.snapshotRevision, 4);
  assert.equal(snapshot.digest, retained.digest);
  const listed = await projectTasks();
  assert.equal(listed.structuredContent.revision, 6);
  assert.deepEqual(ids(listed), [visible, sibling]);
  assert.deepEqual(ids(await selectedTasks()), [visible]);

  const selection = { taskId: visible, threadId: visibleThread, expectedRevision: 6 };
  async function checkDiscussion(allowed) {
    for (const client of [project, reviewOnly]) {
      const detail = await client.callTool({ name: 'get_task', arguments: { projectId, ...selection } });
      const feed = await client.callTool({ name: 'list_review_updates', arguments: { projectId } });
      assert.equal(feed.structuredContent.revision, 6);
      assert.deepEqual(feed.structuredContent.updates.map(row => row.preview), allowed ? ['Public field note.'] : []);
      if (allowed) {
        assert.equal(detail.structuredContent.revision, 6);
        assert.equal(detail.structuredContent.discussion.at(-1).body, 'Public field note.');
      } else assert.equal(detail.structuredContent.error, 'access-denied');
      assert.doesNotMatch(JSON.stringify([detail, feed]), /Private appendix note/u);
    }
  }
  await checkDiscussion(true);
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: main, visible: false, revision: 6, epoch: 1 });
  await checkDiscussion(false);
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: main, visible: true, revision: 6, epoch: 2 });
  await checkDiscussion(true);
  for (const client of [project, selected, reviewOnly]) {
    const result = await client.callTool({ name: 'read_review_source', arguments: { ...selection,
      ...(client !== selected && { projectId }) } });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.revision, 6);
    assert.equal(result.structuredContent.path, main);
    assert.match(result.content[0].text, /Earlier source\.[\s\S]*Saved manuscript update 4\./u);
    assert.doesNotMatch(result.content[0].text, /Saved manuscript update 5\.|Synthetic unshared appendix\./u);
  }
  assert.ok(!(await tools(reviewOnly)).includes('read'));
  assert.equal((await selected.callTool({ name: 'read_review_source', arguments: { ...selection, taskId: sibling } })).structuredContent.error, 'access-denied');
  assert.equal((await call('read_review_source', { ...selection, threadId: hiddenThread })).structuredContent.error, 'review-thread-not-authorized');
  assert.deepEqual((await call('read_review_source', { ...selection, taskId: hidden, expectedRevision: 4 })).structuredContent, { error: 'access-denied' });
  assert.deepEqual((await call('read_review_source', { ...selection, expectedRevision: 4 })).structuredContent, { error: 'revision-conflict', currentRevision: 6 });
  assert.equal((await call('get_task', { taskId: hidden, expectedRevision: 6 })).structuredContent.error, 'access-denied');
  const citationDenied = await call('read_review_citation', { ...selection, key: 'fixture' });
  assert.deepEqual(citationDenied.structuredContent, { error: 'access-denied' });
  assert.doesNotMatch(citationDenied.content[0].text, /restored cloud revision/u);
  assert.equal((await call('read', { path: appendix, expectedRevision: 6 })).structuredContent.error, 'manuscript-file-unavailable');
  assert.deepEqual(ids(await projectTasks()), [visible, sibling]);
});

test('owners can inspect and change AI access on the verified restored head without saving a new revision', async t => {
  const { owner, editor, cloud, third, second, connect, personal, writeFixture } = await fixture(t);
  const view = () => cloud.readProjectFileVisibility(owner.principal, projectId);
  const set = (visible, epoch, revision = 4, actor = owner) =>
    cloud.writeProjectFileVisibility(actor.principal, projectId, { path: main, visible, revision, epoch });
  const client = await connect(personal(editor, [projectId]).token);
  const listed = async () => (await client.callTool({ name: 'list_files', arguments: {
    projectId, expectedRevision: 4,
  } })).structuredContent.files.map(file => file.path);

  assert.equal(cloud.deleteSnapshot(owner.principal, { projectId, snapshotId: third.snapshotId }), true);
  const restored = { revision: 4, epoch: 0, restricted: false, files: [{ path: main, visible: true }] };
  assert.deepEqual(view(), restored);
  assert.deepEqual(await listed(), [main]);
  assert.throws(() => set(false, 0, 4, editor), { code: 'access-denied' });
  assert.throws(() => set(false, 0, 3), { code: 'mcp-file-visibility-conflict' });
  assert.deepEqual(set(false, 0), { revision: 4, epoch: 1, restricted: true, files: [{ path: main, visible: false }] });
  assert.deepEqual(await listed(), []);
  assert.throws(() => set(true, 0), { code: 'mcp-file-visibility-conflict' });
  assert.deepEqual(set(true, 1), { ...restored, epoch: 2, restricted: true });
  assert.deepEqual(await listed(), [main]);

  writeFixture('UPDATE latex_snapshots SET digest = ? WHERE id = ?', '0'.repeat(64), second.snapshotId);
  assert.deepEqual(view().files, []);
  assert.throws(() => set(false, 2), { code: 'manuscript-file-unavailable' });
  assert.equal(view().epoch, 2);
});
