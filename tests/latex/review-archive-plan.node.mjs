import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import { createLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { matchClosedReviewHistoryArchive, readClosedReviewHistory, readReviewArchivePlan, verifyReviewArchivePlan }
  from '../../scripts/latex-account-review-archive.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { readLatexAccountReportDatabase } from '../../scripts/latex-account-storage-report.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { installArchivedComparisonProtection } from '../../scripts/latex-snapshot-retention.mjs';
import { reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { putProject } from '../../src/latex/project.js';

const projectId = 'review-archive-fixture';
const issuer = 'https://identity.review-archive.example.test';
const resource = 'https://account.review-archive.example.test/mcp';
const now = () => 1_800_000_000_000;
const manuscript = 'Private manuscript fixture Ω🧪';
const body = 'Original private review text. Δ';
const capacityProfile = { verifiedCheckpoint: true, capacityResolutionProfile: true };
const digest = value => createHash('sha256').update(value).digest('hex');

function account(sessions, subject) {
  const flow = sessions.createLogin();
  assert.ok(sessions.claimLogin(flow.token, flow.state));
  const token = sessions.completeLogin(flow.token, { issuer, subject, displayName: 'Fixture ' + subject });
  const principal = sessions.principal(token);
  assert.ok(principal);
  return { token, principal };
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-review-archive-plan-'));
  const database = join(directory, 'live.sqlite');
  const keyFile = join(directory, 'fixture.key');
  const archive = join(directory, 'review.backup');
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  const sessions = openLatexAccountSessions(database, now);
  const owner = account(sessions, 'owner');
  const editor = account(sessions, 'editor');
  const outsider = account(sessions, 'outsider');
  const store = openLatexCloudStore(database, { now, mcpPersonalResource: resource });
  const sql = new DatabaseSync(database);
  const doc = new Y.Doc();
  t.after(() => {
    doc.destroy();
    sql.close();
    store.close();
    sessions.close();
    rmSync(directory, { recursive: true, force: true });
  });
  putProject(doc, { title: 'Review archive fixture', main: 'paper.tex', files: { 'paper.tex': manuscript } });
  store.provisionProject({
    projectId, ownerId: owner.principal.accountId, title: 'Review archive fixture', payload: Y.encodeStateAsUpdate(doc),
    members: [{ accountId: editor.principal.accountId, role: 'editor' }],
  });
  const review = (operationId, action) => store.commitReviewAction(owner.principal, projectId, operationId,
    action, 'Fixture owner', capacityProfile);
  const anchor = { path: 'paper.tex', from: 0, to: manuscript.length, quote: manuscript };
  const { event: first } = review('original-root', { type: 'thread', revision: 1, anchor, body, aiAccess: true });
  const { event: second } = review('second-root', { type: 'thread', revision: 1, anchor, body: 'A second discussion.', aiAccess: true });
  review('ordinary-close', { type: 'resolve', threadId: first.id });
  const { token: pat } = store.mcpPersonalTokens.create(owner.principal, {
    name: 'Fixture AI reader', projectIds: [projectId], days: 7, permissions: ['source', 'review', 'review:read-comments'],
  });

  function fill(start = 4) {
    const insert = sql.prepare(`INSERT INTO latex_review_events
      (project_id,event_id,owner_id,actor_id,operation_id,digest,thread_id,type,byte_length,event)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const action = { type: 'reply', threadId: first.id, body: 'A legacy reply preserved exactly. Ω' };
    const actionDigest = digest(JSON.stringify(action));
    const author = owner.principal.accountId;
    sql.exec('BEGIN IMMEDIATE');
    try {
      // Model a full journal written before the ordinary closure reservation.
      for (let id = start; id <= reviewEventLimit; id++) {
        const payload = JSON.stringify({ id, ...action, revision: 1, actor: first.actor, committedAt: first.committedAt });
        insert.run(projectId, id, author, author, 'legacy-' + id, actionDigest, action.threadId,
          action.type, Buffer.byteLength(payload), payload);
      }
      sql.exec('COMMIT');
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }
  const closeAtCapacity = () => review('terminal-close', { type: 'resolve-at-capacity', threadId: second.id });
  const withdraw = thread => review('withdraw-' + thread.id,
    { type: 'ai-access', threadId: thread.id, aiAccess: false, expectedAiAccessEventId: thread.id });
  const plan = (id = projectId, observedAt) => readLatexAccountReportDatabase(database,
    db => readReviewArchivePlan(db, { projectId: id, observedAt })).value;
  async function backupOptions(source = database, destination = archive) {
    const { archive: { bytes, sha256 } } = await createLatexAccountBackup({ database: source, archive: destination, keyFile });
    return { database, archive: destination, keyFile, projectId, expectedArchive: { bytes, sha256 }, databaseByteLimit: 8 * 1024 * 1024 };
  }
  function readComment(thread) {
    return store.mcpPersonalTokens.authenticate(pat, scope =>
      store.readMcpProjectComment(store.mcpProjectContext(scope, projectId, 'review:read-comments'), { id: thread.id }));
  }
  const feed = ({ principal }, after = 0) => store.readReviewEvents(principal, projectId, after, capacityProfile);
  const sqliteFiles = () => Object.fromEntries([database, database + '-wal'].map(path => [path, digest(readFileSync(path))]));
  return { database, sql, store, sessions, owner, editor, outsider, first, second, fill, closeAtCapacity,
    withdraw, plan, backupOptions, readComment, feed, sqliteFiles };
}

function assertHeld(value, reason, id = projectId) {
  assert.deepEqual(value, { status: 'held', reason, projectId: id });
}

test('observes and matches a short closed journal using the read-only CLI profile', async t => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('../../scripts/latex-account-review-archive.mjs', import.meta.url));
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, '--database', f.database, '--project', projectId,
      '--observe-closed-history', ...args], { encoding: 'utf8', timeout: 5_000 });
    assert.equal(result.stderr, '', result.error?.message);
    return { exit: result.status, observation: JSON.parse(result.stdout) };
  }
  assertHeld(run().observation, 'review-thread-open');
  f.store.commitReviewAction(f.owner.principal, projectId, 'short-close',
    { type: 'resolve', threadId: f.second.id }, 'Fixture owner', capacityProfile);
  assertHeld(f.plan(), 'journal-not-full');
  const preview = run();
  assert.equal(preview.exit, 0);
  assert.equal(preview.observation.status, 'observed');
  assert.equal(preview.observation.eventCount, 4);
  assert.equal(preview.observation.threadCount, 2);
  const options = await f.backupOptions();
  const args = ['--archive', options.archive, '--key-file', options.keyFile, '--archive-bytes', String(options.expectedArchive.bytes),
    '--archive-sha256', options.expectedArchive.sha256, '--database-byte-limit', String(options.databaseByteLimit)];
  const before = f.sqliteFiles();
  assert.deepEqual(run(...args), { exit: 0, observation: { ...preview.observation, status: 'matched', archive: options.expectedArchive } });
  assert.deepEqual(f.sqliteFiles(), before);
  assertHeld(await verifyReviewArchivePlan(options), 'journal-not-full');

  f.sql.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?")
    .run(projectId, f.editor.principal.accountId);
  const changed = run(...args);
  assert.equal(changed.exit, 2);
  assertHeld(changed.observation, 'archive-state-mismatch');
});

test('loses a short archive match if a real review reopens after the first observation', async t => {
  const f = fixture(t);
  const action = (type) => f.store.commitReviewAction(f.owner.principal, projectId, 'short-' + type,
    { type, threadId: f.second.id }, 'Fixture owner', capacityProfile);
  action('resolve');
  const options = await f.backupOptions();
  const close = DatabaseSync.prototype.close;
  let reopened;
  const intercept = t.mock.method(DatabaseSync.prototype, 'close', function (...args) {
    const live = this.location() === f.database;
    const result = close.apply(this, args);
    if (live && !reopened) reopened = action('reopen').event;
    return result;
  });
  try {
    assertHeld(await matchClosedReviewHistoryArchive(options), 'live-state-changed');
  } finally { intercept.mock.restore(); }
  assert.equal(reopened?.type, 'reopen');
  assertHeld(await matchClosedReviewHistoryArchive(options), 'review-thread-open');
  assert.equal(f.feed(f.editor).events.at(-1).id, reopened.id);
});

test('a short journal cannot use a full-journal terminal receipt to appear closed', t => {
  const f = fixture(t);
  const read = () => readLatexAccountReportDatabase(f.database, db => readClosedReviewHistory(db, { projectId })).value;
  assertHeld(read(), 'review-thread-open');
  const receipt = { type: 'resolve-at-capacity', threadId: f.second.id, revision: 1,
    actor: f.first.actor, committedAt: f.first.committedAt };
  f.sql.prepare(`INSERT INTO latex_review_capacity_resolutions
    (project_id, thread_id, actor_id, operation_id, digest, event) VALUES (?,?,?,?,?,?)`)
    .run(projectId, f.second.id, f.owner.principal.accountId, 'fixture-capacity-record', digest('fixture'), JSON.stringify(receipt));
  assertHeld(read(), 'journal-event-invalid');
});

test('the review archive plan holds sparse, open and historically task-linked journals', t => {
  const f = fixture(t);
  assertHeld(f.plan('missing-project'), 'project-missing', 'missing-project');
  assertHeld(f.plan(), 'journal-not-full');
  f.fill();
  const reassign = f.sql.prepare('UPDATE latex_review_events SET event_id = ? WHERE project_id = ? AND event_id = ?');
  reassign.run(reviewEventLimit + 1, projectId, reviewEventLimit);
  assertHeld(f.plan(), 'journal-sequence-invalid');
  reassign.run(reviewEventLimit, projectId, reviewEventLimit + 1);
  assertHeld(f.plan(), 'review-thread-open');
  const { task } = f.store.commitAiTask(f.owner.principal, projectId, 'task', {
    type: 'create', revision: 1, threadIds: [f.second.id], instructions: 'Check this fixture.',
  }, 'Fixture owner');
  f.store.commitAiTask(f.owner.principal, projectId, 'cancel-task', { type: 'cancel', taskId: task.id }, 'Fixture owner');
  f.closeAtCapacity();
  assertHeld(f.plan(), 'review-task-linked');
});

test('a complete review archive plan is deterministic, bounded and sensitive to an exact operation digest', t => {
  const f = fixture(t);
  f.fill();
  f.closeAtCapacity();
  f.withdraw(f.second);
  const full = f.plan();
  assert.equal(full.status, 'ready');
  assert.equal(full.projectId, projectId);
  assert.equal(full.eventCount, reviewEventLimit);
  assert.equal(full.threadCount, 2);
  assert.equal(full.eventBytes, f.sql.prepare('SELECT sum(byte_length) AS bytes FROM latex_review_events WHERE project_id = ?')
    .get(projectId).bytes);
  assert.ok(Number.isSafeInteger(full.encodedHistoryBytes) && full.encodedHistoryBytes >= full.eventBytes);
  assert.match(full.historySha256, /^[a-f0-9]{64}$/u);
  assert.match(full.stateSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(Object.keys(full).sort(), [
    'encodedHistoryBytes', 'eventBytes', 'eventCount', 'historySha256', 'projectId', 'stateSha256', 'status', 'threadCount',
  ]);
  for (const privateValue of [manuscript, body, f.owner.principal.accountId, f.editor.principal.accountId, 'original-root']) {
    assert.ok(!JSON.stringify(full).includes(privateValue));
  }
  assert.deepEqual(f.plan(), full);
  f.sql.prepare('UPDATE latex_review_events SET digest = ? WHERE project_id = ? AND event_id = ?')
    .run('f'.repeat(64), projectId, reviewEventLimit);
  const changed = f.plan();
  assert.equal(changed.status, 'ready');
  assert.equal(changed.eventBytes, full.eventBytes);
  assert.equal(changed.threadCount, full.threadCount);
  assert.notEqual(changed.historySha256, full.historySha256);
});

test('holds a pinned archived comparison until its exact expiry', t => {
  const f = fixture(t);
  f.fill();
  f.closeAtCapacity();
  const before = f.plan();
  assert.equal(before.status, 'ready');
  const { snapshotId } = f.store.readHead(f.owner.principal, { projectId }).snapshot;
  const expiresAt = Date.now() + 60_000;
  f.sql.exec('BEGIN IMMEDIATE');
  try {
    installArchivedComparisonProtection(f.sql, [{ snapshotId, expiresAt }]);
    f.sql.exec('COMMIT');
  } finally {
    if (f.sql.isTransaction) f.sql.exec('ROLLBACK');
  }
  assertHeld(f.plan(projectId, expiresAt - 1), 'review-comparison-linked');
  assert.deepEqual(f.plan(projectId, expiresAt), before);
});

test('verifies the same encrypted backup and holds changed access without writing review or account data', async t => {
  const f = fixture(t);
  f.fill();
  const closure = f.closeAtCapacity();
  const withdrawal = f.withdraw(f.second);
  const options = await f.backupOptions();
  const before = f.plan();
  const editorPage = f.feed(f.editor, reviewEventLimit);
  assert.deepEqual(editorPage.capacityResolutions, [closure.event]);
  assert.throws(() => f.feed(f.outsider), { code: 'access-denied' });
  assert.throws(() => f.readComment(f.second), { code: 'review-comment-missing' });
  assert.equal(f.readComment(f.first).comment.status, 'resolved');

  const originalFiles = f.sqliteFiles();
  assert.deepEqual(await verifyReviewArchivePlan(options),
    { ...before, status: 'verified', archive: options.expectedArchive });
  const wrongPin = { ...options.expectedArchive, sha256: digest('different encrypted archive') };
  assertHeld(await verifyReviewArchivePlan({ ...options, expectedArchive: wrongPin }), 'archive-unverified');
  assertHeld(await verifyReviewArchivePlan({ ...options, databaseByteLimit: 128 }), 'archive-unverified');
  const cli = fileURLToPath(new URL('../../scripts/latex-account-review-archive.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--database', options.database, '--project', projectId,
    '--archive', options.archive, '--key-file', options.keyFile, '--archive-bytes', String(wrongPin.bytes),
    '--archive-sha256', wrongPin.sha256, '--database-byte-limit', String(options.databaseByteLimit)],
  { encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 2, result.stderr ?? result.error?.message);
  assert.equal(result.stderr, '');
  assertHeld(JSON.parse(result.stdout), 'archive-unverified');
  assert.deepEqual(f.sqliteFiles(), originalFiles);
  assert.deepEqual(f.feed(f.editor, reviewEventLimit), editorPage);
  assert.deepEqual(f.sessions.principal(f.editor.token), f.editor.principal);
  assert.throws(() => f.feed(f.outsider), { code: 'access-denied' });
  assert.deepEqual(f.closeAtCapacity(), { ...closure, replayed: true });
  assert.deepEqual(f.withdraw(f.second), { ...withdrawal, replayed: true });

  f.sql.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?")
    .run(projectId, f.editor.principal.accountId);
  const drift = f.plan();
  assert.equal(drift.status, 'ready');
  assert.equal(drift.historySha256, before.historySha256);
  assert.notEqual(drift.stateSha256, before.stateSha256);
  assertHeld(await verifyReviewArchivePlan(options), 'archive-state-mismatch');
  assert.equal(f.store.projectRole(f.editor.principal, projectId), 'viewer');
});

test('holds an archive verification when a signed withdrawal changes the live plan during inspection', async t => {
  const f = fixture(t);
  f.fill();
  f.closeAtCapacity();
  const options = await f.backupOptions();
  const before = f.plan();
  const close = DatabaseSync.prototype.close;
  let withdrawal;
  // Change the exact fixture after the first live read transaction closes, before backup inspection.
  const intercept = t.mock.method(DatabaseSync.prototype, 'close', function (...args) {
    const live = this.location() === f.database;
    const result = close.apply(this, args);
    if (live && !withdrawal) withdrawal = f.withdraw(f.first);
    return result;
  });
  let result;
  try { result = await verifyReviewArchivePlan(options); }
  finally { intercept.mock.restore(); }
  assert.ok(withdrawal);
  assertHeld(result, 'live-state-changed');
  assert.notEqual(f.plan().historySha256, before.historySha256);
  assert.throws(() => f.readComment(f.first), { code: 'review-comment-missing' });
  assert.deepEqual(f.withdraw(f.first), { ...withdrawal, replayed: true });
});

test('holds an authenticated capture when a review receipt disagrees with its ledger', async t => {
  const f = fixture(t);
  f.fill();
  f.closeAtCapacity();
  const original = f.feed(f.editor).events.find(event => event.id === 3);
  assert.equal(original.type, 'resolve');
  const changed = JSON.stringify({ ...original, type: 'reopen' });
  assert.equal(f.sql.prepare('UPDATE latex_review_events SET event = ? WHERE project_id = ? AND event_id = 3')
    .run(changed, projectId).changes, 1);
  assert.equal(f.feed(f.editor).events.find(event => event.id === 3).type, 'reopen');
  const options = await f.backupOptions();
  const before = f.sqliteFiles();
  assertHeld(await verifyReviewArchivePlan(options), 'journal-event-invalid');
  assert.deepEqual(f.sqliteFiles(), before);
});

test('holds malformed event JSON and mismatched closure and withdrawal receipts', t => {
  const f = fixture(t);
  f.fill();
  const closure = f.closeAtCapacity().event;
  const withdrawal = f.withdraw(f.second).event;
  const original = f.plan();
  assert.equal(original.status, 'ready');
  const stored = f.sql.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = 3').get(projectId).event;
  const writeEvent = f.sql.prepare('UPDATE latex_review_events SET event = ? WHERE project_id = ? AND event_id = 3');
  const writeClosure = f.sql.prepare('UPDATE latex_review_capacity_resolutions SET event = ? WHERE project_id = ? AND thread_id = ?');
  const writeWithdrawal = f.sql.prepare('UPDATE latex_review_ai_withdrawals SET event = ? WHERE project_id = ? AND thread_id = ?');

  writeEvent.run('{', projectId);
  assertHeld(f.plan(), 'journal-event-invalid');
  // Older readers may disagree on repeated JSON properties. Ordinary noncanonical whitespace still parses.
  writeEvent.run(stored.slice(0, -1) + ',"legacy":{"line":1,"line":2}}', projectId);
  assertHeld(f.plan(), 'journal-event-invalid');
  writeEvent.run(' ' + stored, projectId);
  assert.equal(f.plan().status, 'ready');
  writeEvent.run(stored, projectId);
  writeClosure.run(JSON.stringify({ ...closure, threadId: f.first.id }), projectId, f.second.id);
  assertHeld(f.plan(), 'journal-event-invalid');
  writeClosure.run(JSON.stringify(closure), projectId, f.second.id);
  writeWithdrawal.run(JSON.stringify({ ...withdrawal, id: withdrawal.id - 1 }), projectId, f.second.id);
  assertHeld(f.plan(), 'journal-event-invalid');
  writeWithdrawal.run(JSON.stringify(withdrawal), projectId, f.second.id);
  assert.deepEqual(f.plan(), original);
});

test('rechecks the saved source bytes after authenticating the archive', async t => {
  const f = fixture(t);
  f.fill();
  f.closeAtCapacity();
  const options = await f.backupOptions();
  const { id, payload } = f.sql.prepare(`SELECT s.id, s.payload FROM latex_projects AS p
    JOIN latex_snapshots AS s ON s.id = p.head_snapshot_id WHERE p.id = ?`).get(projectId);
  const damaged = Buffer.from(payload);
  damaged[0] ^= 1;
  const updateSnapshot = f.sql.prepare('UPDATE latex_snapshots SET payload = ? WHERE id = ?');
  const close = DatabaseSync.prototype.close;
  let altered = false;
  const intercept = t.mock.method(DatabaseSync.prototype, 'close', function (...args) {
    const live = this.location() === f.database;
    const result = close.apply(this, args);
    if (live && !altered) {
      altered = true;
      assert.equal(updateSnapshot.run(damaged, id).changes, 1);
    }
    return result;
  });
  try {
    assertHeld(await verifyReviewArchivePlan(options), 'live-state-changed');
  } finally { intercept.mock.restore(); }
  assert.ok(altered);
});

test('holds an archive missing the retained source of a review created on a restored head', async t => {
  const f = fixture(t);
  const principal = f.owner.principal;
  const source = new Y.Doc();
  const restored = new Y.Doc();
  t.after(() => { source.destroy(); restored.destroy(); });
  Y.applyUpdate(source, f.store.loadRoomState(projectId));
  const save = (doc, revision) => f.store.commitSnapshot(principal, {
    projectId, operationId: `fixture-save-${revision}`, expectedRevision: revision,
    payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true,
  });
  const append = (doc, lines) => doc.getMap('files').get('paper.tex').insert(manuscript.length, lines);
  const quote = '\nRestored wording.';
  append(source, quote);
  const second = save(source, 1);
  append(source, '\nVersion removed by the owner.');
  const third = save(source, 2);
  assert.ok(f.store.deleteSnapshot(principal, third));
  const head = f.store.loadRoomState(projectId, { includeHead: true });
  assert.equal(head.headRevision, 4);
  assert.equal(head.snapshotId, second.snapshotId);
  Y.applyUpdate(restored, head.update);

  const action = { type: 'thread', revision: 4,
    anchor: { path: 'paper.tex', from: manuscript.length, to: manuscript.length + quote.length, quote },
    body: 'A note about the restored wording.', aiAccess: false };
  const review = (id, input) => f.store.commitReviewAction(principal, projectId, id, input, 'Fixture owner', capacityProfile);
  const { event } = review('restored-root', action);
  const { event: closed } = review('restored-close', { type: 'resolve', threadId: event.id });
  f.fill(closed.id + 1);
  f.closeAtCapacity();
  for (const revision of [4, 5, 6]) {
    append(restored, `\nLater version ${revision + 1}.`);
    save(restored, revision);
  }

  const complete = await f.backupOptions();
  const plan = f.plan();
  assert.deepEqual(await verifyReviewArchivePlan(complete), { ...plan, status: 'verified', archive: complete.expectedArchive });
  const { payload } = f.sql.prepare('SELECT payload FROM latex_snapshots WHERE id = ?').get(second.snapshotId);
  const damaged = Buffer.from(payload);
  damaged[0] ^= 1;
  const updateSnapshot = f.sql.prepare('UPDATE latex_snapshots SET payload = ? WHERE id = ?');
  assert.equal(updateSnapshot.run(damaged, second.snapshotId).changes, 1);
  assert.deepEqual(f.plan(), plan);
  assertHeld(await verifyReviewArchivePlan(complete), 'live-source-invalid');
  assert.equal(updateSnapshot.run(payload, second.snapshotId).changes, 1);
  assert.deepEqual(await verifyReviewArchivePlan(complete), { ...plan, status: 'verified', archive: complete.expectedArchive });

  const clone = join(dirname(f.database), 'missing-source.sqlite');
  await backup(f.sql, clone);
  const cloneStore = openLatexCloudStore(clone, { now });
  try { cloneStore.releaseHistoricalSnapshot(principal, second); }
  finally { cloneStore.close(); }
  const incomplete = await f.backupOptions(clone, join(dirname(clone), 'missing-source.backup'));
  assertHeld(await verifyReviewArchivePlan(incomplete), 'archive-state-mismatch');
  assert.deepEqual(f.plan(), plan);
  assert.equal(review('restored-root', action).replayed, true);
});
