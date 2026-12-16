import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountBackup, inspectVerifiedLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { compactClosedReviewHistory, readClosedReviewHistory, rehydrateReviewArchives } from '../../scripts/latex-account-review-archive.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { runWithLatexAccountWriter } from '../../scripts/latex-account-writer-lease.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { commenterReviewAccept } from '../../src/latex/accountEndpoint.js';
import { reviewCapacityResolutionAccept, reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://workbench.review-archive.example.test';
const apiOrigin = 'https://api.review-archive.example.test';
const resource = apiOrigin + '/mcp';
const now = () => Date.UTC(2026, 11, 10, 18);
const profile = commenterReviewAccept + ', ' + reviewCapacityResolutionAccept;
const projectId = 'archivable-short';
const fullProject = 'archivable-full';
const probeProject = 'shared-cap-probe';
const manuscript = 'An original source selection. 波';
const hiddenSource = 'A different saved file.';
const longBody = 'Original archive needle 📝\r\nContains "quote", backslash \\ and an interior \u0000. ' + '測'.repeat(3700);
const resolve = { type: 'resolve', threadId: 1 };
const reopen = { type: 'reopen', threadId: 1 };
const reply = { type: 'reply', threadId: 1, expectedAiAccessEventId: 1, body: longBody };
const identity = { authorizationUrl() { throw new Error('No external provider.'); }, exchangeCode() { throw new Error('No external provider.'); } };
const thread = (path, quote, body, aiAccess = true) => ({ type: 'thread', revision: 1, aiAccess, body,
  anchor: { path, quote, from: 0, to: quote.length } });

function signIn(sessions, name) {
  const email = name + '@review-archive.example.test';
  const login = sessions.createLogin();
  assert.ok(sessions.claimLogin(login.token, login.state));
  const token = sessions.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject: 'archive-storage-' + name,
    displayName: name, verifiedEmail: email, authoritativeEmail: true });
  return { email, token, principal: sessions.principal(token) };
}

function archiveCommand(database, args) {
  const cli = fileURLToPath(new URL('../../scripts/latex-account-review-archive.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--database', database, ...args], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

const projectPath = id => '/api/latex/projects/' + id;
async function call(base, path, actor, { status = 200, accept = profile, proof = true, method = 'GET', operation, action } = {}) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(5000),
    headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + actor.token,
      ...(proof && actor.checkpoint && { 'X-Strata-Checkpoint-Owner': actor.checkpoint }), Accept: accept,
      ...(operation && { 'Idempotency-Key': operation }), ...(action && { 'Content-Type': 'application/json' }) },
    ...(action && { body: JSON.stringify(action) }) });
  const wire = await response.text();
  assert.equal(response.status, status, wire);
  return { wire, data: wire ? JSON.parse(wire) : null };
}
const write = (base, actor, operation, action, status = 201, id = projectId) =>
  call(base, projectPath(id) + '/review', actor, { method: 'POST', status, operation, action });
const feed = (base, actor, after = 0, options, id = projectId) => call(base, projectPath(id) + '/review?after=' + after, actor, options);

async function mcp(base, token, run) {
  const sdk = new Client({ name: 'Archive fixture SDK', version: '1.0.0' });
  await sdk.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'),
    { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
  try {
    return await run(async (name, args, error) => {
      const result = await sdk.callTool({ name, arguments: { projectId, ...args } });
      assert.equal(Boolean(result.isError), Boolean(error), JSON.stringify(result));
      if (error) assert.equal(result.structuredContent.error, error);
      return result.structuredContent;
    });
  } finally { await sdk.close(); }
}

function sqliteUsage(database, target, active) {
  const db = new DatabaseSync(database);
  try {
    const quota = db.prepare(`SELECT count(*) total, count(*) FILTER (WHERE ${active ? 'archive_event_sha256 IS NULL' : '1'}) hot
      FROM latex_review_events`).get();
    const { freelist_count: reusablePages } = db.prepare('PRAGMA freelist_count').get();
    db.prepare('VACUUM INTO ?').run(target);
    return { ...quota, reusablePages, compactFileBytes: statSync(target).size };
  } finally { db.close(); }
}

test('archives closed SQLite review bodies at the live caps and rehydrates the original ledger', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-review-archive-storage-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'account.sqlite');
  const keyFile = join(directory, 'backup.key');
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  async function capture(name, id = projectId) {
    const archive = join(directory, name + '.backup');
    const { archive: expectedArchive } = await createLatexAccountBackup({ database, archive, keyFile });
    return { database, projectId: id, archive, keyFile, expectedArchive, databaseByteLimit: 32 * 1024 * 1024 };
  }
  function withAccount(run) {
    return runWithLatexAccountWriter(database, async (databasePath, writerLease) => {
      const server = createLatexAccountServer({ databasePath, writerLease, siteOrigin, apiOrigin, identity, now, enableMcp: true,
        enableMcpFileVisibility: true, mcpOAuthClients: [{ clientId: 'review-archive-client', name: 'Archive test client',
          redirectUris: ['https://client.review-archive.example.test/callback'] }] });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try { await run('http://127.0.0.1:' + server.address().port); }
      finally {
        server.closeRooms();
        await new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
      }
    });
  }

  const ownerCounts = [1500, 1500, 894];
  const neighborCounts = [...Array(17).fill(1500), 498];
  let owner, editor, neighbor, pat;
  const filled = [];
  await runWithLatexAccountWriter(database, (path, writerLease) => {
    const sessions = openLatexAccountSessions(path, now, { writerLease });
    const store = openLatexCloudStore(path, { now, writerLease, mcpPersonalResource: resource });
    const source = new Y.Doc();
    try {
      owner = signIn(sessions, 'owner');
      editor = signIn(sessions, 'editor');
      neighbor = signIn(sessions, 'neighbor');
      putProject(source, { title: 'Review archive fixture', main: 'paper.tex', files: { 'paper.tex': manuscript, 'private.tex': hiddenSource } });
      const payload = Y.encodeStateAsUpdate(source);
      function provision(id, account, members = []) {
        store.provisionProject({ projectId: id, ownerId: account.principal.accountId, title: 'Review archive fixture', payload, members });
      }
      const members = [{ accountId: editor.principal.accountId, role: 'editor' }];
      provision(projectId, owner, members);
      provision(probeProject, neighbor);
      pat = store.mcpPersonalTokens.create(editor.principal, { name: 'Archive fixture', projectIds: [projectId],
        permissions: ['review', 'review:read-comments'], days: 7 }).token;
      ownerCounts.forEach((count, i) => {
        const id = i === 0 ? fullProject : 'owner-quota-' + i;
        provision(id, owner);
        filled.push({ id, count, ownerId: owner.principal.accountId });
      });
      neighborCounts.forEach((count, i) => {
        const id = 'neighbor-quota-' + i;
        const account = signIn(sessions, id);
        provision(id, account);
        filled.push({ id, count, ownerId: account.principal.accountId });
      });
    } finally { source.destroy(); store.close(); sessions.close(); }
  });

  let first, originalReply, closed, originalPages, originalLegacy, fullTail, fullClosure, originalMcp;
  const timings = {};
  const search = { in: 'comments', query: 'archive needle', expectedRevision: 1 };
  const measureMcp = base => mcp(base, pat, async tool => ({
    list: await tool('list_comments', { status: 'all' }),
    detail: await tool('get_comment', { id: 1, limit: 2 }),
    search: await tool('search', search),
    hiddenFile: await tool('search', { ...search, query: 'file-only marker' }),
    peopleOnly: await tool('search', { ...search, query: 'people-only marker' }),
  }));
  await withAccount(async base => {
    for (const account of [owner, editor, neighbor]) {
      account.checkpoint = (await call(base, '/api/latex/auth/session?include=checkpoint-owner', account, { proof: false })).data.checkpointOwner;
      assert.match(account.checkpoint, /^[a-z0-9_-]{43}$/iu);
    }
    const firstAction = thread('paper.tex', manuscript, 'The archive needle starts in the public comment.');
    first = await write(base, owner, 'public-thread', firstAction);
    originalReply = await write(base, editor, 'original-reply', reply);
    for (let id = 3; id <= 101; id++) {
      const response = await write(base, editor, 'fill-' + id, { ...reply, body: 'Repeated discussion ' + id + ' ' + '测'.repeat(3700) });
      assert.equal(response.data.id, id);
    }
    closed = await write(base, owner, 'public-close', resolve);
    assert.equal(closed.data.id, 102);
    await write(base, owner, 'hidden-file', thread('private.tex', hiddenSource, 'file-only marker'));
    await write(base, owner, 'hidden-file-close', { ...resolve, threadId: 103 });
    await write(base, owner, 'people-only', thread('paper.tex', manuscript, 'people-only marker', false));
    await write(base, owner, 'people-only-close', { ...resolve, threadId: 105 });
    await call(base, projectPath(projectId) + '/mcp-file-visibility', owner, { method: 'POST',
      action: { path: 'private.tex', visible: false, revision: 1, epoch: 0 } });
    await write(base, neighbor, 'probe-thread', firstAction, 201, probeProject);
    await write(base, neighbor, 'probe-close', resolve, 201, probeProject);

    const db = new DatabaseSync(database, { enableForeignKeyConstraints: true });
    try {
      db.exec('BEGIN IMMEDIATE');
      const insert = db.prepare('INSERT INTO latex_review_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const { id, count, ownerId } of filled) {
        for (let eventId = 1; eventId <= count; eventId++) {
          const event = JSON.stringify(eventId === 1 ? first.data : { id: eventId, threadId: 1,
            type: 'reply', revision: 1, actor: first.data.actor, committedAt: first.data.committedAt, body: 'Historical quota fixture.' },
          null, id === fullProject && eventId === count - 1 ? 2 : 0);
          const digest = createHash('sha256').update(event).digest('hex');
          insert.run(id, eventId, ownerId, ownerId, 'fixture-' + eventId, digest, 1, eventId === 1 ? 'thread' : 'reply',
            Buffer.byteLength(event), event);
        }
      }
      assert.equal(db.prepare('SELECT count(*) n FROM latex_review_events').get().n, 30_000);
      assert.equal(db.prepare('SELECT count(*) n FROM latex_review_events WHERE owner_id=?').get(owner.principal.accountId).n, 4_000);
      db.exec('COMMIT');
    } finally { db.close(); }
    fullClosure = await write(base, owner, 'legacy-terminal', { type: 'resolve-at-capacity', threadId: 1 }, 201, fullProject);
    fullTail = (await feed(base, owner, reviewEventLimit - 2, {}, fullProject)).wire;
    assert.equal((await write(base, owner, 'reopen-after-archive', reopen, 507)).data.error, 'review-owner-limit');
    assert.equal((await write(base, neighbor, 'reopen-service-probe', reopen, 507, probeProject)).data.error, 'review-service-limit');
    const started = performance.now();
    originalPages = [(await feed(base, editor)).wire, (await feed(base, editor, 100)).wire];
    timings.hotFeedMs = performance.now() - started;
    originalLegacy = (await feed(base, editor, 0, { accept: 'application/json', proof: false })).wire;
    const startedMcp = performance.now();
    originalMcp = await measureMcp(base);
    timings.hotMcpCallsMs = performance.now() - startedMcp;
    assert.deepEqual(originalMcp.list.comments.map(({ id }) => id), [1]);
    assert.equal(originalMcp.detail.discussion[1].body, longBody);
    assert.deepEqual(originalMcp.search.matches.map(({ eventId }) => eventId), [1, 2]);
    assert.deepEqual(originalMcp.hiddenFile.matches, []);
    assert.deepEqual(originalMcp.peopleOnly.matches, []);
    const live = await capture('live');
    assert.equal((await compactClosedReviewHistory(live)).reason, 'account-writer-busy');
  });

  const before = sqliteUsage(database, join(directory, 'hot-vacuum.sqlite'), false);
  const pinned = await capture('original');
  const archived = archiveCommand(database, ['--compact-closed-history', '--project', projectId, '--archive', pinned.archive,
    '--key-file', keyFile, '--archive-bytes', String(pinned.expectedArchive.bytes), '--archive-sha256', pinned.expectedArchive.sha256,
    '--database-byte-limit', String(pinned.databaseByteLimit)]);
  assert.equal(archived.status, 'archived');
  assert.equal(archived.events, 106);
  assert(archived.bodyBytesSaved > 1_000_000);
  assert.equal((await compactClosedReviewHistory(pinned)).status, 'already-archived');
  const after = sqliteUsage(database, join(directory, 'archive-vacuum.sqlite'), true);
  assert.equal(after.total, before.total);
  assert.equal(after.hot, before.hot - 106);
  assert(after.reusablePages > before.reusablePages);
  assert(before.compactFileBytes - after.compactFileBytes > 1_000_000);

  let secondReply;
  await withAccount(async base => {
    const started = performance.now();
    assert.deepEqual([(await feed(base, editor)).wire, (await feed(base, editor, 100)).wire], originalPages);
    timings.archivedFeedMs = performance.now() - started;
    assert.equal((await feed(base, editor, 0, { accept: 'application/json', proof: false })).wire, originalLegacy);
    const startedMcp = performance.now();
    assert.deepEqual(await measureMcp(base), originalMcp);
    timings.archivedMcpCallsMs = performance.now() - startedMcp;
    assert.equal((await write(base, owner, 'public-close', resolve, 200)).wire, closed.wire);
    assert.equal((await write(base, editor, 'original-reply', reply, 200)).wire, originalReply.wire);
    await write(base, editor, 'original-reply', { ...reply, body: 'Different input.' }, 409);
    const sharing = projectPath(projectId) + '/sharing';
    const { members } = (await call(base, sharing, owner)).data;
    await call(base, sharing + '/members/' + members.find(member => member.role === 'editor').removalId, owner,
      { method: 'DELETE', status: 204 });
    await feed(base, editor, 0, { status: 404 });
    await write(base, editor, 'original-reply', reply, 404);
    async function grant(role) {
      const { invitation } = (await call(base, projectPath(projectId) + '/invitations', owner,
        { method: 'POST', status: 201, operation: 'regrant-' + role, action: { email: editor.email, role } })).data;
      await call(base, '/api/latex/invitations/accept', editor, { method: 'POST', action: { token: invitation.token } });
      return (await call(base, sharing, owner)).data.members.find(member => member.role === role);
    }
    const viewer = await grant('viewer');
    assert.equal((await feed(base, editor)).wire, originalPages[0]);
    await write(base, editor, 'original-reply', reply, 403);
    await call(base, sharing + '/members/' + viewer.removalId, owner, { method: 'DELETE', status: 204 });
    await grant('editor');
    assert.equal((await write(base, editor, 'original-reply', reply, 200)).wire, originalReply.wire);

    assert.equal((await write(base, owner, 'reopen-after-archive', reopen)).data.id, 107);
    secondReply = await write(base, editor, 'reply-after-archive', { ...reply, body: 'Second batch. ' + longBody });
    assert.equal(secondReply.data.id, 108);
    assert.equal((await write(base, editor, 'resolve-after-archive', resolve)).data.id, 109);
    assert.equal((await write(base, neighbor, 'reopen-service-probe', reopen, 201, probeProject)).data.id, 3);
  });

  assert.equal((await compactClosedReviewHistory(pinned)).reason, 'archive-state-mismatch');
  const second = await compactClosedReviewHistory(await capture('second'));
  assert.equal(second.status, 'archived');
  assert.equal(second.events, 3);
  const full = await compactClosedReviewHistory(await capture('full', fullProject));
  assert.equal(full.status, 'archived');
  assert.equal(full.events, reviewEventLimit);
  const coldPin = await capture('all-archived');
  const verified = await inspectVerifiedLatexAccountBackup(coldPin, db => readClosedReviewHistory(db, { projectId }));
  assert.equal(verified.observation.historySha256, second.historySha256);

  await withAccount(async base => {
    assert.equal((await feed(base, owner, reviewEventLimit - 2, {}, fullProject)).wire, fullTail);
    assert.equal((await write(base, owner, 'legacy-terminal', { type: 'resolve-at-capacity', threadId: 1 }, 200, fullProject)).wire, fullClosure.wire);
    assert.equal((await write(base, editor, 'reply-after-archive', { ...reply, body: 'Second batch. ' + longBody }, 200)).wire, secondReply.wire);
  });

  const raw = new DatabaseSync(database);
  const archiveBody = raw.prepare('SELECT archive_body AS body FROM latex_review_events WHERE project_id = ? AND event_id = ?');
  const changeBody = raw.prepare('UPDATE latex_review_events SET archive_body = ? WHERE project_id = ? AND event_id = ?');
  try {
    assert.throws(() => raw.prepare('SELECT event FROM latex_review_events'), /no such column: event/u);
    const { body } = archiveBody.get(projectId, 2);
    changeBody.run(Buffer.concat([body, Buffer.from([0])]), projectId, 2);
    await withAccount(async base => {
      assert.equal((await feed(base, editor, 0, { status: 503 })).data.error, 'review-archive-unavailable');
      assert.equal((await write(base, editor, 'original-reply', reply, 503)).data.error, 'review-archive-unavailable');
      assert.equal((await write(base, editor, 'original-reply', { ...reply, body: 'Different input.' }, 409)).data.error, 'operation-conflict');
      assert.equal((await write(base, editor, 'resolve-after-archive', resolve, 200)).data.id, 109);
      assert.equal((await feed(base, owner, reviewEventLimit - 2, {}, fullProject)).wire, fullTail);
      assert.equal((await write(base, owner, 'full-reopen', reopen, 507, fullProject)).data.error, 'review-project-limit');
    });
    await assert.rejects(capture('damaged'), { code: 'backup-database-invalid' });
    assert.deepEqual(await rehydrateReviewArchives({ database }), { status: 'held', reason: 'review-archive-unavailable' });
    assert.throws(() => raw.prepare('SELECT event FROM latex_review_events'), /no such column: event/u);
    changeBody.run(body, projectId, 2);
  } finally { raw.close(); }
  assert.deepEqual(archiveCommand(database, ['--rehydrate-all']), { status: 'rehydrated', events: 109 + reviewEventLimit });
  await withAccount(async base => {
    assert.equal((await write(base, editor, 'original-reply', reply, 200)).wire, originalReply.wire);
    assert.equal((await feed(base, owner, reviewEventLimit - 2, {}, fullProject)).wire, fullTail);
  });
  const rehydrated = new DatabaseSync(database);
  try {
    assert.equal(rehydrated.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = 2').get(projectId).event,
      originalReply.wire);
    assert.match(rehydrated.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = ?')
      .get(fullProject, reviewEventLimit - 1).event, /^\{\n  "id": 1499,/u);
    assert.equal(rehydrated.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { rehydrated.close(); }
  t.diagnostic(JSON.stringify({ before, after, reclaimedBytes: before.compactFileBytes - after.compactFileBytes, archived, second, full, timings }));
});
