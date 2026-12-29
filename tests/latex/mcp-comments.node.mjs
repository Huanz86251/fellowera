import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://workbench.comments.example.test';
const apiOrigin = 'https://api.comments.example.test';
const resource = apiOrigin + '/mcp';
const legacyResource = apiOrigin + '/api/latex/mcp';
const clientId = 'comments-test-client';
const redirectUri = 'https://client.comments.example.test/callback';
const clients = [{ clientId, name: 'Comment test client', redirectUris: [redirectUri] }];
const clock = () => Date.parse('2026-12-04T19:10:00.000Z');
const projectId = 'project-discussion';
const otherProjectId = 'neighbor-discussion';
const path = 'paper.tex';
const otherPath = 'observations.tex';
const sourcePrefix = 'Saved source sentinel stays private.\r\n';
const quote = '波浪 🌊\r\nReading 19 units.';
const independentQuote = 'An independent reading.';
const suggestionQuote = 'The mean is 21.';
const manuscript = [sourcePrefix + quote, suggestionQuote, 'Another line.'].join('\r\n');
const ownerBody = 'Human comment on a selected passage 🌊\r\n' + '波'.repeat(86);
const humanReply = 'I verified the count 🌊\r\nPlease use whole units.';
const assistantDraft = 'Unshared previous task draft sentinel.';

async function fixture(t, { enableLegacyMcp = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-comments-'));
  const databasePath = join(directory, 'comments.sqlite3');
  const identity = { authorizationUrl() { throw new Error('Unexpected provider request'); },
    exchangeCode() { throw new Error('Unexpected provider exchange'); } };
  const server = createLatexAccountServer({ siteOrigin, apiOrigin, databasePath, now: clock, identity, enableMcp: true, enableLegacyMcp, mcpOAuthClients: clients });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const sessions = openLatexAccountSessions(databasePath, clock);
  const store = openLatexCloudStore(databasePath, { now: clock, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] } });
  const doc = new Y.Doc(), neighborDoc = new Y.Doc();
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  const sdks = [];
  t.after(async () => {
    for (const sdk of sdks) await sdk.close();
    db.close();
    store.close();
    sessions.close();
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
    doc.destroy();
    neighborDoc.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  function login(subject, displayName) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.comments.example.test', subject, displayName }, { state: flow.state });
    return { token, principal: sessions.principal(token), displayName };
  }
  const owner = login('owner', 'Dana 海岸');
  const editor = login('editor', 'Rafa Observer');
  const viewer = login('viewer', 'Lee North');
  putProject(doc, { title: 'Project discussion', main: path,
    files: { [path]: manuscript, [otherPath]: independentQuote, 'attachment.xlsx': Uint8Array.from([1, 2, 3]) } });
  putProject(neighborDoc, { title: 'Neighbor project', main: path, files: { [path]: 'Neighbor project sentinel.' } });
  const members = ['editor', 'viewer'].map((role, index) => ({ accountId: [editor, viewer][index].principal.accountId, role }));
  store.provisionProject({ projectId, ownerId: owner.principal.accountId, title: 'Project discussion', members, payload: Y.encodeStateAsUpdate(doc) });
  store.provisionProject({ projectId: otherProjectId, ownerId: owner.principal.accountId, title: 'Neighbor project', members, payload: Y.encodeStateAsUpdate(neighborDoc) });

  let actionNumber = 0;
  function addReview(actor, action, selected = projectId) {
    return store.commitReviewAction(actor.principal, selected, 'review-' + ++actionNumber, action, actor.displayName).event;
  }
  function addThread(actor, text, aiAccess, savedText = manuscript, file = path, selectedQuote = quote, selected = projectId) {
    const from = savedText.indexOf(selectedQuote);
    return addReview(actor, { type: 'thread', aiAccess, revision: 1, anchor: { path: file, from, to: from + selectedQuote.length, quote: selectedQuote },
      body: text }, selected);
  }
  function addReply(actor, thread, body) {
    return addReview(actor, { type: 'reply', threadId: thread.id, expectedAiAccessEventId: thread.id, body });
  }
  const thread = addThread(owner, ownerBody, true);
  const independent = addThread(editor, 'A comment with no associated AI task.', true, independentQuote, otherPath, independentQuote);
  const outsider = addThread(owner, 'Private other project discussion.', false, 'Neighbor project sentinel.', path, 'Neighbor project sentinel.', otherProjectId);
  assert.equal(thread.id, outsider.id);
  addReply(editor, thread, humanReply);
  addReview(owner, { type: 'resolve', threadId: independent.id });
  const { task } = store.commitAiTask(owner.principal, projectId, 'old-task', { type: 'create', revision: 1, threadIds: [thread.id],
    instructions: 'Legacy task instructions private to this task.' }, owner.displayName);
  const { grant } = store.updateAiHostAccess(owner.principal, projectId, task.id, legacyResource, true);
  store.observeAiHostClient(legacyResource, grant.token, { name: 'Legacy host private sentinel', version: '1.2.3' });
  store.claimAiTask(legacyResource, grant.token);

  function oauth({ actor = viewer, allowComments = false, taskIds, files = false } = {}) {
    const authorization = store.mcpOAuthGrants.authorization;
    const verifier = 'comment-tests-code-verifier'.padEnd(43, 'x');
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const { requestId } = authorization.start({ clientId, redirectUri, resource, responseType: 'code', codeChallenge, codeChallengeMethod: 'S256',
      scope: allowComments ? 'review:read review:read-comments' : 'review:read' });
    const selection = taskIds || files ? { projectId, taskIds: taskIds ?? [] } : { projectIds: [projectId], allowComments };
    const { confirmation } = authorization.open(requestId, actor.token, selection);
    const { code } = authorization.decide(requestId, actor.token, { ...selection, confirmation, decision: 'approve',
      ...(files && { sourceFileIndexes: [0] }) });
    const { access_token } = authorization.exchange({ clientId, redirectUri, resource, code, codeVerifier: verifier });
    return access_token;
  }

  const pat = (actor, permissions) => store.mcpPersonalTokens.create(actor.principal, { name: 'Fixture token', projectIds: [projectId], days: 7, permissions }).token;
  async function client(credential, endpoint = '/mcp') {
    const sdk = new Client({ name: 'Fixture official SDK', version: '1.0.0' });
    await sdk.connect(new StreamableHTTPClientTransport(new URL(local + endpoint),
      { requestInit: { headers: { Authorization: 'Bearer ' + credential } } }));
    sdks.push(sdk);
    return { sdk, async tools() { return (await sdk.listTools()).tools; },
      async call(name, args = {}) { return await sdk.callTool({ name, arguments: args }); } };
  }
  async function save(expectedRevision) {
    return store.commitSnapshot(owner.principal, { projectId, operationId: 'snapshot-' + expectedRevision, expectedRevision,
      format: 'yjs-v1', requireHeadCoverage: true, payload: Y.encodeStateAsUpdate(doc) });
  }
  function counts() {
    return Object.fromEntries(['latex_projects', 'latex_review_events', 'latex_ai_tasks', 'latex_ai_task_proposals', 'latex_snapshots']
      .map(table => [table, db.prepare('SELECT count(*) AS n FROM ' + table).get().n]));
  }
  function privateReply() {
    return store.postAiTaskReply(legacyResource, grant.token, { operationId: 'draft-assistant-reply', threadId: thread.id, body: assistantDraft });
  }
  return { local, store, doc, db, owner, editor, viewer, thread, independent, task, legacy: grant.token, oauth, pat, client,
    addReview, addReply, save, counts, privateReply };
}

const commentTools = ['get_comment', 'list_comments'];
async function error(client, name, args, code) {
  const fault = await client.call(name, args);
  assert.equal(fault.isError, true);
  assert.equal(fault.structuredContent.error, code);
}

test('searches the original public comment path after its source is removed or the head becomes opaque', async t => {
  const f = await fixture(t);
  const permission = 'review:read-comments';
  const token = f.pat(f.viewer, ['review', permission]);
  const search = selection => f.store.mcpPersonalTokens.authenticate(token, current =>
    f.store.searchMcpProjectComments(f.store.mcpProjectContext(current, projectId, permission), selection));
  const body = 'Lead\r\n😀\u0000 Σeta [Q]\rRecord\r\nLast';
  const raw = 'Σeta [Q]\rRecord';
  const reply = f.addReply(f.editor, f.thread, body);
  const options = { query: 'ςeta [q]\nrecord', path, context: 0 };
  const maps = projectMaps(f.doc);
  maps.settings.set('main', otherPath);
  maps.files.delete(path);
  assert.equal((await f.save(1)).headRevision, 2);
  const from = body.indexOf(raw);
  const matches = [{ kind: 'comment', threadId: f.thread.id, eventId: reply.id, type: 'reply', path, from, to: from + raw.length,
    fromLine: 2, toLine: 3, excerpt: '😀\u0000 ' + raw, excerptOffset: 'Lead\r\n'.length }];
  assert.deepEqual(search({ ...options, expectedRevision: 2 }), { projectId, revision: 2, matches, nextCursor: null });
  assert.deepEqual(search({ ...options, path: otherPath }).matches, []);
  const client = await f.client(token);
  function detail() { return client.call('get_comment', { projectId, id: f.thread.id }).then(result => result.structuredContent); }
  assert.equal((await detail()).comment.anchor.location, 'unavailable');
  const opaque = f.store.commitSnapshot(f.owner.principal, { projectId, operationId: 'archive-opaque', expectedRevision: 2,
    format: 'opaque', payload: Uint8Array.of(81, 10, 215) });
  assert.equal(opaque.headRevision, 3);
  assert.deepEqual(search({ ...options, expectedRevision: 3 }), { projectId, revision: 3, matches, nextCursor: null });
  assert.equal((await detail()).discussion.find(event => event.id === reply.id).body, body);
});

test('skips the discussion phase cursor for a project with no public messages', async t => {
  const f = await fixture(t);
  const quiet = 'quiet-project-discussion';
  const quietDoc = new Y.Doc();
  t.after(() => quietDoc.destroy());
  putProject(quietDoc, { title: 'Quiet project', main: path, files: { [path]: 'No review discussion.' } });
  f.store.provisionProject({ projectId: quiet, ownerId: f.owner.principal.accountId, title: 'Quiet project',
    members: [{ accountId: f.viewer.principal.accountId, role: 'viewer' }], payload: Y.encodeStateAsUpdate(quietDoc) });
  const permission = 'review:read-comments';
  const { token } = f.store.mcpPersonalTokens.create(f.viewer.principal,
    { projectIds: [quiet], name: 'Quiet comments', permissions: ['review', permission], days: 7 });
  f.store.mcpPersonalTokens.authenticate(token, current => {
    const context = f.store.mcpProjectContext(current, quiet, permission);
    const options = { query: 'quiet', expectedRevision: 1 };
    f.store.withMcpCommentSearchStart(context, options, (start, decodedHead) => {
      assert.match(start.stamp, /^[a-f0-9]{64}$/u);
      assert.equal(start.cursor, null);
      assert.equal(decodedHead, undefined);
    });
    assert.deepEqual(f.store.searchMcpProjectComments(context, options), { projectId: quiet, revision: 1, matches: [], nextCursor: null });
  });
});

test('advances sparse public review pages and bounds dual copies of long raw comment excerpts', async t => {
  const f = await fixture(t);
  const permission = 'review:read-comments';
  const token = f.pat(f.viewer, ['review', permission]);
  const search = selection => f.store.mcpPersonalTokens.authenticate(token, current =>
    f.store.searchMcpProjectComments(f.store.mcpProjectContext(current, projectId, permission), selection));
  for (let index = 0; index < 27; index++) {
    f.addReply(f.editor, f.thread, 'Needle in a different source path.');
  }
  f.addReview(f.owner, { type: 'reopen', threadId: f.independent.id });
  const longBody = '\u0000'.repeat(1_997) + 'Needle' + '\u0000'.repeat(1_997);
  const ids = Array.from({ length: 6 }, () => f.addReply(f.editor, f.independent, longBody).id);
  const options = { query: 'needle', path: otherPath, limit: 100, context: 5, expectedRevision: 1 };
  const first = search(options);
  assert.deepEqual(first.matches, []);
  assert.ok(first.nextCursor);
  const results = [];
  const wireBytes = [];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = search({ ...options, cursor });
    assert.ok(page.matches.length > 0 && page.matches.length < ids.length);
    for (const match of page.matches) {
      assert.equal(match.path, otherPath);
      assert.equal(match.from, longBody.indexOf('Needle'));
      assert.equal(match.to, match.from + 'Needle'.length);
      assert.ok(match.startsMidLine && match.endsMidLine);
      assert.equal(match.excerpt, longBody.slice(match.excerptOffset, match.excerptOffset + match.excerpt.length));
    }
    const wire = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(page) }], structuredContent: page });
    wireBytes.push(Buffer.byteLength(wire));
    assert.ok(wireBytes.at(-1) < 20_000);
    assert.notEqual(page.nextCursor, cursor);
    cursor = page.nextCursor;
    results.push(...page.matches.map(({ eventId }) => eventId));
  }
  assert.deepEqual(results, ids);
  t.diagnostic(JSON.stringify({ bodyUnits: longBody.length, emptyFirstPage: true, matches: results.length, wireBytes }));
});

test('official SDK keeps project comments closed to existing, source-only, task-only and legacy connections', async t => {
  const f = await fixture(t);
  const approaches = [
    [f.oauth(), '/mcp'], [f.oauth({ actor: f.owner, taskIds: [f.task.id] }), '/mcp'], [f.oauth({ actor: f.owner, files: true }), '/mcp'],
    [f.pat(f.viewer, ['source']), '/mcp'], [f.pat(f.viewer, ['review']), '/mcp'], [f.legacy, '/api/latex/mcp'],
  ];
  for (const [credential, endpoint] of approaches) {
    const client = await f.client(credential, endpoint);
    const tools = await client.tools();
    assert.equal(tools.some(({ name }) => commentTools.includes(name)), false);
    const denied = await client.call('list_comments', { projectId });
    assert.equal(denied.isError, true);
    assert.ok(!JSON.stringify(denied).includes(ownerBody));
  }
});

test('only scans the visible comment feed for an incoming or outgoing page cursor', async t => {
  const f = await fixture(t);
  const token = f.pat(f.viewer, ['review', 'review:read-comments']);
  const read = options => f.store.mcpPersonalTokens.authenticate(token, scope => {
    const context = f.store.mcpProjectContext(scope, projectId, 'review:read-comments');
    return options.id ? f.store.readMcpProjectComment(context, options) : f.store.listMcpProjectComments(context, options);
  });
  const scans = [];
  for (const method of ['get', 'all']) {
    const original = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      if (this.sourceSQL.startsWith('SELECT message.event_id FROM')) scans.push('latest');
      if (this.sourceSQL.startsWith('SELECT group_concat(event_id) AS ids')) scans.push('roots');
      if (this.sourceSQL.startsWith('SELECT closure.thread_id AS id')) scans.push('closures');
      return original.apply(this, args);
    });
  }
  const detail = { id: f.thread.id };
  const list = { status: 'all' };
  assert.equal(read(detail).discussion.at(-1).body, humanReply);
  assert.equal(read(list).comments.length, 2);
  assert.throws(() => read({ id: 999 }), { code: 'review-comment-missing' });
  assert.deepEqual(scans, []);

  for (const selection of [detail, list]) {
    const first = read({ ...selection, limit: 1 });
    assert.equal(typeof first.nextCursor, 'string');
    assert.deepEqual(scans.splice(0).sort(), ['closures', 'latest', 'roots']);
    const rest = read({ ...selection, cursor: first.nextCursor });
    assert.equal(rest.nextCursor, undefined);
    assert.deepEqual(scans.splice(0).sort(), ['closures', 'latest', 'roots']);
    f.addReply(f.editor, f.thread, 'A newer message.');
    assert.throws(() => read({ ...selection, cursor: first.nextCursor }), { code: 'review-comments-cursor' });
    assert.deepEqual(scans.splice(0).sort(), ['closures', 'latest', 'roots']);
  }
});

test('reuses only saved line locations while public comment content and access change', async t => {
  const f = await fixture(t);
  const permissions = ['review', 'review:read-comments'];
  const author = f.pat(f.owner, permissions);
  const member = f.pat(f.editor, permissions);
  const read = (pat, options) => f.store.mcpPersonalTokens.authenticate(pat, scope => {
    const context = f.store.mcpProjectContext(scope, projectId, 'review:read-comments');
    return options ? f.store.listMcpProjectComments(context, options)
      : f.store.readMcpProjectComment(context, { id: f.thread.id });
  });
  const decoded = t.mock.method(Y.Doc.prototype, 'destroy');
  const first = read(author, { path }).comments[0];
  assert.equal(first.anchor.fromLine, 2);
  assert.equal(decoded.mock.callCount(), 1);
  first.anchor.fromLine = 99;
  const detail = read(member);
  assert.equal(detail.comment.anchor.fromLine, 2);
  assert.equal(detail.comment.anchor.toLine, 3);
  assert.equal(decoded.mock.callCount(), 1);
  const reply = f.addReply(f.editor, f.thread, 'Recheck those values.');
  assert.equal(read(author).discussion.at(-1).body, reply.body);
  assert.equal(read(member, { path }).comments[0].replyCount, first.replyCount + 1);
  f.addReview(f.owner, { type: 'resolve', threadId: f.thread.id });
  assert.deepEqual(read(member, { path }).comments, []);
  assert.equal(read(member).comment.status, 'resolved');
  assert.equal(decoded.mock.callCount(), 1);

  projectMaps(f.doc).files.get(path).insert(0, 'Earlier records.\n');
  await f.save(1);
  assert.equal(read(member).comment.anchor.fromLine, 3);
  f.store.writeProjectFileVisibility(f.owner.principal, projectId, { path, visible: false, revision: 2, epoch: 0 });
  assert.throws(() => read(member), { code: 'review-comment-missing' });
  assert.deepEqual(read(author, { status: 'all', path }).comments, []);
});

test('rechecks projected comment positions when another connection replaces the same snapshot bytes', async t => {
  const f = await fixture(t);
  const permission = 'review:read-comments';
  const token = f.pat(f.viewer, ['review', permission]);
  const locate = () => f.store.mcpPersonalTokens.authenticate(token, scope =>
    f.store.readMcpProjectComment(f.store.mcpProjectContext(scope, projectId, permission), { id: f.thread.id }).comment.anchor);
  const head = f.db.prepare('SELECT head_snapshot_id AS id FROM latex_projects WHERE id = ?').get(projectId);
  const replace = f.db.prepare('UPDATE latex_snapshots SET payload = ?, digest = ?, byte_length = ? WHERE id = ?');
  const update = () => {
    const bytes = Y.encodeStateAsUpdate(f.doc);
    replace.run(bytes, createHash('sha256').update(bytes).digest('hex'), bytes.byteLength, head.id);
  };
  assert.equal(locate().fromLine, 2);
  const text = projectMaps(f.doc).files.get(path);
  text.insert(0, 'Prior observation.\n');
  update();
  assert.equal(locate().fromLine, 3);
  text.delete(text.toString().indexOf(quote), quote.length);
  update();
  assert.equal(locate().location, 'unavailable');
});

test('registers just the requested project discussion read and preserves SDK results and grant boundaries', async t => {
  const f = await fixture(t);
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const spy = t.mock.method(McpServer.prototype, 'registerTool');
  const registrations = () => spy.mock.calls.map(call => call.arguments[0]);
  const reads = [
    ['list_review_tasks', { projectId, limit: 1 }],
    ['list_review_updates', { projectId, after: 0, limit: 1 }],
    ['get_task', { projectId, taskId: f.task.id, threadId: f.thread.id, expectedRevision: 1 }],
    ['list_comments', { projectId, status: 'all', limit: 1 }],
    ['get_comment', { projectId, id: f.thread.id, expectedRevision: 1 }],
  ];
  for (const token of [f.oauth({ allowComments: true }), f.pat(f.editor, ['review', 'review:read-comments'])]) {
    const client = await f.client(token);
    const catalogue = (await client.tools()).map(tool => tool.name);
    for (const [name, args] of reads) {
      assert.ok(catalogue.includes(name));
      spy.mock.resetCalls();
      const result = await client.sdk.callTool({ name, arguments: args, _meta: { 'openai/locale': 'zh-CN' } },
        undefined, { onprogress() {} });
      assert.ok(!result.isError, result.content[0]?.text);
      assert.deepEqual(registrations(), [name]);
      spy.mock.resetCalls();
      const full = await client.sdk.callTool({ name, arguments: args, _meta: { 'example.org/extra': true } });
      assert.deepEqual(registrations(), catalogue);
      assert.deepEqual(result, full);
      spy.mock.resetCalls();
      assert.equal((await client.call(name, { ...args, limit: 0 })).isError, true);
      assert.deepEqual(registrations(), catalogue);
    }
    await error(client, 'get_comment', { projectId: otherProjectId, id: f.thread.id }, 'access-denied');
  }
  const restricted = await f.client(f.oauth({ actor: f.owner, taskIds: [f.task.id] }));
  assert.deepEqual((await restricted.call('list_review_tasks')).structuredContent.tasks.map(item => item.id), [f.task.id]);
  assert.equal((await restricted.call('list_review_tasks', { projectId, limit: 1 })).isError, true);
  assert.equal((await restricted.call('get_task', { taskId: f.task.id })).isError, true);
});

test('signed standard-only Account preserves approved file, task, project and personal access', async t => {
  const f = await fixture(t, { enableLegacyMcp: false });
  const headers = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + f.owner.token };
  const account = (route, options) => fetch(f.local + route, { headers, ...options });
  const { checkpointOwner } = await (await account('/api/latex/auth/session?include=checkpoint-owner')).json();
  assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
  headers['X-Strata-Checkpoint-Owner'] = checkpointOwner;
  const project = '/api/latex/projects/' + projectId;
  const task = project + '/ai-tasks/' + f.task.id;
  for (const suffix of ['', '?taskId=' + f.task.id]) {
    const response = await account(project + '/ai-tasks' + suffix);
    assert.equal(response.status, 200);
    const feed = await response.json();
    assert.deepEqual(feed.tasks.map(({ id, status }) => [id, status]), [[f.task.id, 'waiting']]);
    assert.equal(feed.taskCitationScope, 'citation-document-v1');
    for (const value of ['hostAccessEnabled', 'projectHostAccessEnabled']) assert(!Object.hasOwn(feed, value));
    for (const value of ['hostAccessExpiresAt', 'hostAccessGrantId']) assert(!Object.hasOwn(feed.tasks[0], value));
  }
  const stored = table => f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  assert.equal(f.store.aiHostCredentialState(legacyResource, f.legacy), 'active');
  const grants = [stored('latex_ai_task_hosts'), stored('latex_ai_project_hosts')];
  for (const [route, method] of [[task + '/host-access', 'POST'], [project + '/ai-host-access', 'GET'], [project + '/ai-host-access', 'POST']]) {
    const denied = await account(route, { method, ...(method === 'POST' && { body: JSON.stringify({ type: 'issue' }) }) });
    assert.equal(denied.status, 404);
  }
  const legacy = await account('/api/latex/mcp', { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + f.legacy } });
  assert.equal(legacy.status, 404);
  assert.equal(legacy.headers.has('www-authenticate'), false);
  assert.deepEqual([stored('latex_ai_task_hosts'), stored('latex_ai_project_hosts')], grants);

  const files = await f.client(f.oauth({ actor: f.owner, files: true }));
  const [approved, ...otherApproved] = (await files.call('get_overview')).structuredContent.files;
  assert([path, otherPath].includes(approved));
  assert.equal(otherApproved.length, 0);
  const permitted = await files.call('read', { path: approved, expectedRevision: 1 });
  assert.equal(Boolean(permitted.isError), false, permitted.content[0]?.text);
  assert.equal(permitted.structuredContent.path, approved);
  const hidden = approved === path ? otherPath : path;
  const blockedFile = await files.call('read', { path: hidden, expectedRevision: 1 });
  assert.equal(blockedFile.isError, true);
  const selectedTask = await f.client(f.oauth({ actor: f.owner, taskIds: [f.task.id] }));
  assert.deepEqual((await selectedTask.call('list_review_tasks')).structuredContent.tasks.map(({ id }) => id), [f.task.id]);
  const connected = await f.client(f.oauth({ allowComments: true }));
  const detail = (await connected.call('get_task', { projectId, taskId: f.task.id })).structuredContent;
  assert.equal(detail.instructions, f.task.instructions);
  assert.equal(detail.discussion[0].body, ownerBody);
  const personal = await f.client(f.pat(f.viewer, ['review', 'review:read-comments']));
  const comment = (await personal.call('get_comment', { projectId, id: f.thread.id })).structuredContent;
  assert.equal(comment.comment.anchor.quote, quote);
  assert.equal(comment.discussion[0].body, ownerBody);
});

test('reports comment-only search arguments and keeps Unicode offsets on the real review route', async t => {
  const f = await fixture(t);
  const comments = await f.client(f.pat(f.viewer, ['review', 'review:read-comments']));
  const source = await f.client(f.pat(f.viewer, ['source']));
  const schema = async client => (await client.tools()).find(tool => tool.name === 'search').inputSchema;
  const discussion = await schema(comments);
  const files = await schema(source);
  assert.ok(discussion.required.includes('in'));
  assert.deepEqual(discussion.properties.in.enum, ['comments']);
  assert.ok(!files.required.includes('in'));
  assert.deepEqual(files.properties.in.enum, ['source']);
  assert.ok(!comments.sdk.getInstructions().includes('get_overview'));
  assert.ok(source.sdk.getInstructions().includes('get_overview'));
  const query = '𝛼\n'.repeat(128);
  const original = 'Header\r\n' + '𝛼\r\n'.repeat(128) + 'Footer';
  const event = f.addReply(f.editor, f.thread, original);
  const result = await comments.call('search', { projectId, in: 'comments', query });
  assert.equal(result.structuredContent.matches.length, 1);
  const [match] = result.structuredContent.matches;
  assert.deepEqual([match.eventId, match.from, match.to], [event.id, 8, 520]);
  assert.equal(original.slice(match.from, match.to).replaceAll('\r\n', '\n'), query);
  await error(comments, 'search', { projectId, query }, 'access-denied');
  assert.equal(discussion.properties.cursor.type, 'string');
  assert.equal(files.properties.cursor.type, 'object');
});

test('searches authorized root comments and public replies with raw message offsets and scoped continuation', async t => {
  const f = await fixture(t);
  const oauth = await f.client(f.oauth({ allowComments: true }));
  const comments = await f.client(f.pat(f.viewer, ['review', 'review:read-comments']));
  const source = await f.client(f.pat(f.viewer, ['source']));
  const search = (connection, args) => connection.call('search', { projectId, in: 'comments', ...args });

  assert.ok((await comments.tools()).some(({ name }) => name === 'search'));
  assert.ok(!(await comments.tools()).some(({ name }) => name === 'read'));
  await error(source, 'search', { projectId, in: 'comments', query: 'verified' }, 'access-denied');
  await error(source, 'search', { projectId, in: 'all', query: 'verified' }, 'access-denied');
  await error(comments, 'search', { projectId, in: 'all', query: 'verified' }, 'access-denied');
  await error(comments, 'search', { projectId: otherProjectId, in: 'comments', query: 'discussion' }, 'access-denied');

  const needle = 'COUNT 🌊\nPlease';
  const literal = 'count 🌊\r\nPlease';
  const reply = (await search(oauth, { query: needle, path, expectedRevision: 1 })).structuredContent;
  assert.equal(reply.matches.length, 1);
  assert.equal(reply.nextCursor, null);
  const hit = reply.matches[0];
  assert.equal(hit.kind, 'comment');
  assert.equal(hit.type, 'reply');
  assert.equal(hit.threadId, f.thread.id);
  assert.equal(hit.path, path);
  assert.deepEqual([hit.fromLine, hit.toLine], [1, 2]);
  assert.equal(humanReply.slice(hit.from, hit.to), literal);
  assert.equal(hit.excerpt.slice(hit.from - hit.excerptOffset, hit.to - hit.excerptOffset), literal);
  const discussion = (await comments.call('get_comment', { projectId, id: hit.threadId, expectedRevision: 1 })).structuredContent;
  assert.equal(discussion.discussion.find(({ id }) => id === hit.eventId).body, humanReply);
  assert.deepEqual((await search(comments, { query: needle, path })).structuredContent, reply);
  assert.deepEqual((await search(oauth, { query: needle, case: true })).structuredContent.matches, []);
  assert.deepEqual((await search(oauth, { query: needle, path: otherPath })).structuredContent.matches, []);
  assert.deepEqual((await search(oauth, { query: 'associated AI task', path: otherPath })).structuredContent.matches
    .map(({ threadId, type }) => [threadId, type]), [[f.independent.id, 'thread']]);
  await error(oauth, 'search', { projectId, in: 'comments', query: 'count', path: '../paper.tex' }, 'review-comments-input');

  const writer = await f.client(f.pat(f.editor, ['source', 'review', 'propose']));
  const rationale = 'A new posted review suggestion with a public rationale.';
  const proposal = (await writer.call('suggest', { projectId, path, expectedRevision: 1, operationId: 'comment-search-ai-root',
    quote: suggestionQuote, replacement: 'The mean is 33.', rationale })).structuredContent;
  const fromSuggestion = (await search(comments, { query: 'public rationale' })).structuredContent.matches;
  assert.deepEqual(fromSuggestion.map(({ threadId, type }) => [threadId, type]), [[proposal.threadId, 'thread']]);
  assert.doesNotMatch(JSON.stringify(fromSuggestion), /The mean is 33|Legacy host private sentinel/u);

  f.addReply(f.editor, f.thread, 'repeat repeated review repeat');
  const first = (await search(oauth, { query: 'repeat', limit: 1 })).structuredContent;
  assert.equal(first.matches.length, 1);
  assert.equal(typeof first.nextCursor, 'string');
  f.privateReply();
  assert.deepEqual((await search(oauth, { query: assistantDraft })).structuredContent.matches, []);
  const before = f.counts();
  const remainder = (await search(oauth, { query: 'repeat', cursor: first.nextCursor, expectedRevision: 1 })).structuredContent;
  assert.equal(remainder.matches.length, 2);
  assert.equal(remainder.nextCursor, null);
  assert.ok(remainder.matches.every(({ eventId, from }) => eventId === first.matches[0].eventId && from > first.matches[0].from));
  assert.deepEqual(f.counts(), before);
  await error(oauth, 'search', { projectId, in: 'comments', query: 'different', cursor: first.nextCursor, expectedRevision: 1 }, 'review-comments-cursor');
  f.addReply(f.editor, f.thread, 'A later public review entry.');
  await error(oauth, 'search', { projectId, in: 'comments', query: 'repeat', cursor: first.nextCursor, expectedRevision: 1 }, 'review-comments-cursor');
});

test('combined search pins both visible feeds and preserves ordinary source continuity', async t => {
  const f = await fixture(t);
  const approval = f.oauth({ allowComments: true });
  const both = await f.client(approval);
  const source = await f.client(f.pat(f.viewer, ['source']));
  const phrase = 'Reading 19 units';
  f.addReply(f.editor, f.thread, phrase + ' matches my notes.');
  f.store.writeProjectFileVisibility(f.owner.principal, projectId, { path: 'attachment.xlsx', visible: false, revision: 1, epoch: 0 });
  const withDiscussionStart = (expectedRevision, read) =>
    f.store.mcpOAuthGrants.authorization.authenticate(approval, resource, current =>
      f.store.withMcpCommentSearchStart(f.store.mcpProjectContext(current, projectId, 'review:read-comments'),
        { query: phrase, expectedRevision }, read));
  let borrowed;
  withDiscussionStart(1, (_start, head) => {
    assert.deepEqual([head.projectId, head.revision, head.snapshotId], [projectId, 1,
      f.db.prepare('SELECT head_snapshot_id FROM latex_projects WHERE id = ?').get(projectId).head_snapshot_id]);
    borrowed = head.doc;
    assert.equal(borrowed.isDestroyed, false);
  });
  assert.equal(borrowed.isDestroyed, true);
  const search = (connection, domain, args) => connection.call('search', { projectId, in: domain, ...args });
  const before = f.counts();
  const first = (await search(both, 'all', { query: phrase })).structuredContent;
  assert.deepEqual(first.matches.map(({ kind, path }) => [kind, path]), [['source', path]]);
  assert.equal(typeof first.nextCursor, 'string');
  const phaseTwo = (await search(both, 'all', { query: phrase, cursor: first.nextCursor, expectedRevision: first.revision })).structuredContent;
  assert.deepEqual(phaseTwo.matches.map(({ kind, threadId }) => [kind, threadId]), [['comment', f.thread.id]]);
  assert.equal(phaseTwo.nextCursor, null);
  assert.deepEqual(f.counts(), before);
  await error(both, 'search', { projectId, in: 'comments', query: phrase, cursor: first.nextCursor, expectedRevision: 1 }, 'review-comments-cursor');
  await error(source, 'search', { projectId, in: 'all', query: phrase, cursor: first.nextCursor, expectedRevision: 1 }, 'access-denied');
  const sourceOptions = { query: 'e', limit: 1, expectedRevision: 1 };
  const sourceOnly = (await search(both, 'source', sourceOptions)).structuredContent;
  const combined = (await search(both, 'all', sourceOptions)).structuredContent;
  assert.equal(typeof sourceOnly.nextCursor, 'object');
  assert.equal(typeof combined.nextCursor, 'object');
  assert.notEqual(sourceOnly.nextCursor.key, combined.nextCursor.key);
  await error(both, 'search', { projectId, in: 'all', ...sourceOptions, cursor: sourceOnly.nextCursor }, 'manuscript-search-cursor');
  f.privateReply();
  const stable = (await search(both, 'all', { ...sourceOptions, cursor: combined.nextCursor })).structuredContent;
  assert.ok(stable.matches.length);
  f.addReview(f.owner, { type: 'reopen', threadId: f.independent.id });
  await error(both, 'search', { projectId, in: 'all', ...sourceOptions, cursor: combined.nextCursor }, 'manuscript-search-cursor');
  await error(both, 'search', { projectId, in: 'all', query: phrase, cursor: first.nextCursor, expectedRevision: 1 }, 'review-comments-cursor');
  const stillUsable = await search(both, 'source', { ...sourceOptions, cursor: sourceOnly.nextCursor });
  assert.equal(stillUsable.isError ?? false, false);
  assert.ok(stillUsable.structuredContent.matches.length);
  projectMaps(f.doc).files.get(path).insert(0, 'A fresh saved heading.\r\n');
  const next = await f.save(1);
  await error(both, 'search', { projectId, in: 'all', query: phrase, cursor: first.nextCursor, expectedRevision: 1 }, 'revision-conflict');

  assert.equal(f.store.deleteSnapshot(f.owner.principal, next), true);
  withDiscussionStart(3, (_start, head) => assert.equal(head, undefined));
  const restored = await search(both, 'all', { query: phrase, expectedRevision: 3 });
  assert.equal(restored.isError ?? false, false);
  assert.equal(restored.structuredContent.revision, 3);
  assert.deepEqual(restored.structuredContent.matches, first.matches);
});

test('keeps unusable writer labels and host metadata out of a verified comment read', async t => {
  const f = await fixture(t);
  const writer = await f.client(f.pat(f.editor, ['source', 'review', 'review:create-comment']));
  const reader = await f.client(f.oauth({ allowComments: true }));
  const created = await writer.call('create_comment', { projectId, path, quote: suggestionQuote, body: 'Verify the source.',
    operationId: 'verified-writer', revision: 1 });
  assert.equal(created.isError, undefined);
  const id = created.structuredContent.commentId;
  const standalone = (await reader.call('get_comment', { projectId, id })).structuredContent.comment;
  assert.equal(standalone.origin, undefined);
  const readActor = async () => (await reader.call('get_comment', { projectId, id })).structuredContent.comment.actor;
  const original = await readActor();
  assert.equal(original.displayName, f.editor.displayName);
  const setWriter = actor => f.db.prepare('UPDATE latex_mcp_review_comment_writers SET actor = ? WHERE project_id = ? AND event_id = ?')
    .run(JSON.stringify(actor), projectId, id);
  const stored = JSON.parse(f.db.prepare('SELECT actor FROM latex_mcp_review_comment_writers WHERE project_id = ? AND event_id = ?')
    .get(projectId, id).actor);
  assert.notEqual(stored.id, original.id);
  setWriter({ ...stored, hostConnectionNumber: 31, displayName: 'private@example.test' });
  assert.deepEqual(await readActor(), { ...original, displayName: null });
  for (const metadata of [null, { ...original, id: f.thread.actor.id },
    { ...stored, mcpClient: { kind: 'oauth', name: 'private@example.test' } }]) {
    setWriter(metadata);
    assert.deepEqual(await readActor(), { id: original.id, role: 'editor', kind: 'ai', displayName: 'FellowEra AI' });
  }
});

test('official SDK reads scoped saved comments, stable pages and original actors only with fresh consent', async t => {
  const f = await fixture(t);
  const oauth = await f.client(f.oauth({ allowComments: true }));
  const pat = await f.client(f.pat(f.viewer, ['review', 'review:read-comments']));
  const writer = await f.client(f.pat(f.editor, ['source', 'review', 'propose']));
  const suggestion = await writer.call('suggest', { projectId, path, expectedRevision: 1, operationId: 'actual-ai-thread',
    quote: suggestionQuote, replacement: 'The mean is 22.', rationale: 'A suggested manuscript correction.' });
  assert.equal(suggestion.isError ?? false, false);
  const aiId = suggestion.structuredContent.threadId;
  assert.ok(Number.isSafeInteger(aiId));

  const before = f.counts();
  for (const connection of [oauth, pat]) {
    const exposed = (await connection.tools()).filter(({ name }) => commentTools.includes(name));
    assert.equal(exposed.length, 2);
    assert.ok(exposed.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  }
  const list = args => oauth.call('list_comments', { projectId, ...args });
  const read = args => pat.call('get_comment', { projectId, ...args });
  const initial = (await list({ status: 'all', limit: 1, expectedRevision: 1 })).structuredContent;
  assert.deepEqual(initial.comments.map(({ id }) => id), [f.thread.id]);
  assert.equal(initial.comments[0].previewTruncated, true);
  assert.equal([...initial.comments[0].preview].length, 80);
  assert.equal(initial.comments[0].actor.displayName, f.owner.displayName);
  assert.equal(initial.comments[0].actor.kind, 'human');
  assert.equal(initial.comments[0].replyCount, 1);
  assert.deepEqual(initial.comments[0].anchor, { path, revision: 1, fromLine: 2, toLine: 3, location: 'verified' });
  assert.ok(initial.nextCursor);
  assert.deepEqual(f.counts(), before);

  f.privateReply();
  const memberEvents = f.store.readReviewEvents(f.viewer.principal, projectId, 0, { verifiedCheckpoint: true }).events;
  const memberDraft = memberEvents.find(({ body }) => body === assistantDraft);
  assert.equal(memberDraft.actor.kind, 'ai');
  assert.equal(memberDraft.assistantTaskId, f.task.id);
  const taskView = (await oauth.call('get_task', { projectId, taskId: f.task.id })).structuredContent;
  assert.equal(taskView.instructions, 'Legacy task instructions private to this task.');
  assert.ok(!taskView.discussion.some(({ body }) => body === assistantDraft));
  const second = (await list({ status: 'all', limit: 1, cursor: initial.nextCursor })).structuredContent;
  assert.deepEqual(second.comments.map(({ id, status }) => ({ id, status })), [{ id: f.independent.id, status: 'resolved' }]);
  const third = (await list({ status: 'all', cursor: second.nextCursor })).structuredContent;
  assert.deepEqual(third.comments.map(({ id }) => id), [aiId]);
  assert.equal(third.nextCursor, undefined);
  assert.deepEqual((await list()).structuredContent.comments.map(({ id }) => id), [f.thread.id, aiId]);
  assert.deepEqual((await list({ status: 'resolved', path: otherPath })).structuredContent.comments.map(({ id }) => id), [f.independent.id]);
  assert.deepEqual((await list({ status: 'all', author: second.comments[0].actor.id })).structuredContent.comments.map(({ id }) => id), [f.independent.id]);
  await error(oauth, 'list_comments', { projectId, status: 'open', cursor: initial.nextCursor }, 'review-comments-cursor');
  await error(oauth, 'list_comments', { projectId: otherProjectId, cursor: initial.nextCursor }, 'access-denied');
  await error(oauth, 'get_comment', { projectId: otherProjectId, id: f.thread.id }, 'access-denied');
  await error(oauth, 'get_comment', { projectId, id: 999 }, 'review-comment-missing');
  await error(oauth, 'list_comments', { projectId, path: '../paper.tex' }, 'review-comments-input');

  const first = (await read({ id: f.thread.id, limit: 1 })).structuredContent;
  assert.deepEqual(first.discussion.map(({ body }) => body), [ownerBody]);
  assert.equal(first.comment.anchor.quote, quote);
  const next = (await read({ id: f.thread.id, cursor: first.nextCursor })).structuredContent;
  assert.deepEqual(next.discussion.map(({ body, actor }) => ({ body, actor: actor.displayName })), [{ body: humanReply, actor: f.editor.displayName }]);
  assert.equal(next.nextCursor, undefined);
  await error(pat, 'get_comment', { projectId, id: f.independent.id, cursor: first.nextCursor }, 'review-comments-cursor');
  const unlinked = (await read({ id: f.independent.id })).structuredContent;
  assert.equal(unlinked.comment.status, 'resolved');
  assert.equal(unlinked.discussion[0].body, 'A comment with no associated AI task.');
  const ai = (await read({ id: aiId })).structuredContent;
  assert.equal(ai.comment.actor.kind, 'ai');
  assert.equal(ai.comment.actor.displayName, f.editor.displayName);
  assert.deepEqual(ai.comment.actor.mcpClient, { kind: 'personal', name: 'Fixture token' });
  assert.deepEqual(ai.discussion[0].actor, ai.comment.actor);
  assert.deepEqual(third.comments[0].actor, ai.comment.actor);
  assert.deepEqual((await list({ author: ai.comment.actor.id })).structuredContent.comments.map(item => item.id), [aiId]);
  assert.deepEqual(Object.keys(ai.comment.actor).sort(), ['displayName', 'id', 'kind', 'mcpClient', 'role']);
  assert.deepEqual(Object.keys(ai.discussion[0]).sort(), ['actor', 'body', 'committedAt', 'id', 'revision', 'type']);
  for (const result of [first, next, unlinked, ai]) {
    const text = JSON.stringify(result);
    assert.ok(!text.includes(f.owner.principal.accountId));
    assert.doesNotMatch(text, /Legacy host private sentinel|Unshared previous task draft|Saved source sentinel|attachment\.xlsx|sourceId|submittingGrant|hostConnectionNumber|Legacy task instructions/u);
  }

  for (let n = 0; n < 5; n++) f.addReply(f.editor, f.thread, n + '水'.repeat(3_900));
  const bounded = (await read({ id: f.thread.id })).structuredContent;
  assert.ok(bounded.nextCursor);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 40_960);
  const remainder = (await read({ id: f.thread.id, cursor: bounded.nextCursor })).structuredContent;
  assert.equal(bounded.discussion.length + remainder.discussion.length, 7);
  assert.equal(remainder.nextCursor, undefined);
  f.addReview(f.owner, { type: 'reopen', threadId: f.independent.id });
  await error(oauth, 'list_comments', { projectId, status: 'all', cursor: initial.nextCursor }, 'review-comments-cursor');
  const reopened = (await read({ id: f.independent.id })).structuredContent;
  assert.equal(reopened.comment.status, 'open');
  assert.equal(reopened.discussion.length, 1);

  const draft = projectMaps(f.doc).files.get(path);
  draft.insert(0, 'New saved preface.\r\n');
  assert.equal((await read({ id: f.thread.id })).structuredContent.comment.anchor.fromLine, 2);
  await f.save(1);
  await error(oauth, 'get_comment', { projectId, id: f.thread.id, expectedRevision: 1 }, 'revision-conflict');
  const moved = (await read({ id: f.thread.id, expectedRevision: 2 })).structuredContent;
  assert.equal(moved.comment.anchor.fromLine, 3);
  assert.equal(moved.comment.anchor.revision, 1);
  draft.delete(draft.toString().indexOf(quote), quote.length);
  await f.save(2);
  const stale = (await read({ id: f.thread.id, expectedRevision: 3 })).structuredContent;
  assert.deepEqual(stale.comment.anchor, { path, revision: 1, location: 'unavailable', quote });

  f.db.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?').run(projectId, f.viewer.principal.accountId);
  const unauthorized = { code: 401, message: /authorization-required/u };
  await assert.rejects(() => oauth.call('list_comments', { projectId }), unauthorized);
  await assert.rejects(() => pat.call('get_comment', { projectId, id: f.thread.id }), unauthorized);
});

test('SDK pings and cancellation notices skip tool registration without changing the live catalogue', async t => {
  const f = await fixture(t);
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const spy = t.mock.method(McpServer.prototype, 'registerTool');
  for (const token of [
    f.oauth({ allowComments: true }),
    f.pat(f.editor, ['review', 'review:read-comments']),
    f.oauth({ actor: f.owner, taskIds: [f.task.id] }),
  ]) {
    const { sdk, tools } = await f.client(token);
    const catalogue = await tools();
    assert.ok(catalogue.length);
    spy.mock.resetCalls();
    assert.deepEqual(await sdk.ping(), {});
    await sdk.notification({ method: 'notifications/cancelled', params: { requestId: 19, reason: 'Request timed out' } });
    assert.deepEqual(spy.mock.calls.map(call => call.arguments[0]), []);
    assert.deepEqual(await tools(), catalogue);
  }
});
