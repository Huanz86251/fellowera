import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { prepareLatexProjectRetentionHolds } from '../../scripts/latex-snapshot-retention.mjs';
import { reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { projectMaps, putProject } from '../../src/latex/project.js';

const projectId = 'snapshot-retention-fixture';
const main = 'main.tex';
const attachmentPath = 'figures/source-data.bin';
const quote = 'The sample contains forty-one observations.';
const citation = 'RetentionFixture2026';
const manuscriptStart = '\\documentclass{article}\n\\begin{document}\n';
const bibliography = '\\bibliography{references}';
const anchor = { path: main, from: manuscriptStart.length, to: manuscriptStart.length + quote.length, quote };
const checkpoint = { verifiedCheckpoint: true };
const audience = 'https://retention.invalid/api/latex/mcp';

function fixture(t, { capped = false, quota = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-snapshot-retention-'));
  const databasePath = join(directory, 'snapshots.sqlite');
  const doc = new Y.Doc();
  const title = 'Snapshot retention fixture';
  const binary = new Uint8Array(48 * 1024).fill(89);
  putProject(doc, { title, main, files: {
    [main]: `${manuscriptStart}${quote} \\cite{${citation}}\n${bibliography}\n\\end{document}\n`,
    'references.bib': `@misc{${citation}, title = {An exact fixture citation}}\n`,
    [attachmentPath]: binary,
  } });
  const initialPayload = Y.encodeStateAsUpdate(doc);
  const byteLimit = initialPayload.byteLength * 3 + 4_096;
  const limits = capped ? { maxStoredBytes: byteLimit, maxTotalStoredBytes: byteLimit } : {};
  const sessions = openLatexAccountSessions(databasePath);
  const account = subject => {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const session = sessions.completeLogin(token, { issuer: 'https://identity.retention.invalid', subject });
    return sessions.principal(session);
  };
  const owner = account('owner');
  const editor = account('editor');
  const store = openLatexCloudStore(databasePath, { ...limits,
    ...(quota && { quotaUsagePilot: { accountIds: [owner.accountId], enforce: true } }) });
  t.after(() => {
    store.close();
    sessions.close();
    doc.destroy();
    rmSync(directory, { recursive: true, force: true });
  });
  store.provisionProject({ projectId, ownerId: owner.accountId, members: [{ accountId: editor.accountId, role: 'editor' }],
    title, payload: initialPayload });

  const head = () => store.readHead(owner, { projectId });
  const storage = () => store.readProjectStorage(owner, { projectId });
  const configure = (input, principal = owner) => store.setProjectSnapshotRetention(principal, { projectId, input });
  const commit = input => store.commitSnapshot(owner, input);
  const read = snapshot => store.readSnapshot(owner, snapshot);
  const retained = versions => versions.filter(read).map(snapshot => snapshot.snapshotRevision);
  const source = projectMaps(doc).files.get(main);
  const record = () => {
    const expectedRevision = head().revision;
    source.insert(source.toString().indexOf(bibliography), `Saved revision ${expectedRevision + 1}.\n`);
    return { projectId, operationId: `save-${expectedRevision + 1}`, expectedRevision,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true };
  };
  const save = () => commit(record());
  return { databasePath, store, owner, editor, binary, head, storage, configure, commit, record, save, read, retained };
}

test('confirms an exact retention preview and reclaims full old payloads while keeping the current save and original retry', t => {
  const { editor, binary, head, storage, configure, commit, record, save, read, retained } = fixture(t);
  const first = head().snapshot;
  const secondInput = record();
  const second = commit(secondInput);
  const versions = [first, second, save(), save(), save(), save()];
  const confirmed = head();
  const before = storage();
  assert.equal(confirmed.revision, 6);
  assert.deepEqual(retained(versions), [1, 2, 3, 4, 5, 6]);
  assert.equal(before.usedBytes, versions.reduce((sum, version) => sum + version.byteLength, 0));
  assert.equal(before.retention.enabled, false);
  assert.equal(before.retention.keepVersions, 3);
  assert.equal(before.retention.preview.count, 3);
  assert.equal(before.retention.preview.byteLength, versions.slice(0, 3).reduce((sum, version) => sum + version.byteLength, 0));
  assert.match(before.retention.preview.token, /^[a-f0-9]{64}$/u);
  assert.throws(() => configure({ enabled: true }), { code: 'storage-retention-conflict' });
  const enable = { enabled: true, previewToken: before.retention.preview.token };
  assert.throws(() => configure(enable, editor), { code: 'access-denied' });
  assert.deepEqual(storage(), before);

  const after = configure(enable);
  assert.deepEqual(after.retention, { enabled: true, keepVersions: 3 });
  assert.equal(after.usedBytes, before.usedBytes - before.retention.preview.byteLength);
  assert.deepEqual(retained(versions), [4, 5, 6]);
  assert.equal(read(second), null);
  assert.deepEqual(commit(secondInput), second);
  assert.deepEqual(head(), confirmed);
  assert.deepEqual(configure(enable), after);

  const reopened = new Y.Doc();
  t.after(() => reopened.destroy());
  Y.applyUpdate(reopened, confirmed.snapshot.payload);
  assert.deepEqual(projectMaps(reopened).files.get(attachmentPath), binary);
  const unchanged = commit({ ...secondInput, operationId: 'unchanged-6', expectedRevision: 6, payload: confirmed.snapshot.payload });
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(unchanged.headRevision, 6);
  assert.deepEqual(storage(), after);
});

test('uses saved space in the same transaction at quota and stops releasing old saves after opt-out', t => {
  const { head, storage, configure, record, commit, save, retained } = fixture(t, { capped: true });
  const versions = [head().snapshot, save(), save()];
  const before = storage();
  const fourth = record();
  assert.throws(() => commit(fourth), { code: 'storage-limit' });
  assert.deepEqual(storage(), before);
  assert.deepEqual(retained(versions), [1, 2, 3]);
  assert.deepEqual(configure({ enabled: true }).retention, { enabled: true, keepVersions: 3 });
  versions.push(commit(fourth), save(), save());
  assert.deepEqual(retained(versions), [4, 5, 6]);
  assert.ok(storage().usedBytes < storage().limitBytes);

  const disabled = configure({ enabled: false });
  assert.deepEqual(disabled.retention, { enabled: false, keepVersions: 3 });
  assert.throws(() => save(), { code: 'storage-limit' });
  assert.deepEqual(storage(), disabled);
  assert.equal(head().revision, 6);
  assert.deepEqual(retained(versions), [4, 5, 6]);
});

test('rechecks a preview after a new head and preserves separate active task and proposal baselines', t => {
  const { store, owner, head, storage, configure, save, retained } = fixture(t);
  const first = head().snapshot;
  const { event } = store.commitReviewAction(owner, projectId, 'pinned-thread', { type: 'thread', aiAccess: true, revision: 1,
    anchor, body: 'Verify the observation count.' }, 'Fixture owner', checkpoint);
  const second = save();
  const { task } = store.commitAiTask(owner, projectId, 'pinned-task', { type: 'create', revision: 2,
    threadIds: [event.id], instructions: 'Verify this observation count.' }, 'Fixture owner');
  const { grant } = store.updateAiHostAccess(owner, projectId, task.id, audience, true);
  store.claimAiTask(audience, grant.token);
  store.commitReviewAction(owner, projectId, 'close-pinned-discussion', { type: 'resolve', threadId: event.id }, 'Fixture owner', checkpoint);
  const versions = [first, second, save(), save(), save(), save()];
  const beforeProposal = storage().retention.preview;
  assert.equal(beforeProposal.count, 2);

  const proposal = store.submitAiTaskProposal(audience, grant.token, { operationId: 'pinned-proposal', baseRevision: 1, allowUnchangedBaseline: true,
    rationale: 'Use the recorded count.', changes: [{ threadId: event.id, before: quote, after: quote.replace('forty-one', 'forty-two') }] });
  assert.equal(proposal.receipt.baseRevision, 1);
  const initialPreview = storage().retention.preview;
  assert.equal(initialPreview.count, 1);
  assert.equal(initialPreview.byteLength, versions[2].byteLength);
  assert.throws(() => configure({ enabled: true, previewToken: beforeProposal.token }), { code: 'storage-retention-conflict' });
  assert.deepEqual(retained(versions), [1, 2, 3, 4, 5, 6]);
  versions.push(save());
  const newer = storage();
  assert.equal(newer.retention.preview.count, 2);
  assert.throws(() => configure({ enabled: true, previewToken: initialPreview.token }), { code: 'storage-retention-conflict' });
  assert.deepEqual(storage(), newer);
  assert.deepEqual(retained(versions), [1, 2, 3, 4, 5, 6, 7]);

  const enabled = configure({ enabled: true, previewToken: newer.retention.preview.token });
  assert.equal(enabled.usedBytes, newer.usedBytes - newer.retention.preview.byteLength);
  assert.deepEqual(retained(versions), [1, 2, 5, 6, 7]);
  versions.push(save());
  assert.deepEqual(retained(versions), [1, 2, 6, 7, 8]);
  store.commitAiTask(owner, projectId, 'cancel-pinned-task', { type: 'cancel', taskId: task.id }, 'Fixture owner');
  assert.deepEqual(retained(versions), [1, 2, 6, 7, 8]);
  versions.push(save());
  assert.deepEqual(retained(versions), [7, 8, 9]);
});

test('quota pilot protects an open human review source and recent saves during manual and automatic release', t => {
  const { store, owner, head, storage, configure, save, retained } = fixture(t, { quota: true });
  const first = head().snapshot;
  const { event } = store.commitReviewAction(owner, projectId, 'open-human-thread', { type: 'thread', aiAccess: false, revision: 1,
    anchor, body: 'Check the Observation section.' }, 'Fixture owner', checkpoint);
  const versions = [first, save(), save(), save(), save()];
  const release = ({ snapshotId }) => store.releaseHistoricalSnapshot(owner, { projectId, snapshotId });
  assert.equal(storage().olderVersion.revision, 2);
  assert.equal(storage().retention.preview.count, 1);
  assert.throws(() => release(first), { code: 'snapshot-protected' });
  assert.throws(() => release(versions[2]), { code: 'snapshot-protected' });
  assert.equal(configure({ enabled: true, previewToken: storage().retention.preview.token }).olderVersion, null);
  assert.deepEqual(retained(versions), [1, 3, 4, 5]);
  store.commitReviewAction(owner, projectId, 'resolve-human-thread', { type: 'resolve', threadId: event.id }, 'Fixture owner', checkpoint);
  assert.equal(storage().olderVersion.revision, 1);
  store.commitReviewAction(owner, projectId, 'reopen-human-thread', { type: 'reopen', threadId: event.id }, 'Fixture owner', checkpoint);
  assert.throws(() => release(first), { code: 'snapshot-protected' });
  versions.push(save());
  assert.deepEqual(retained(versions), [1, 4, 5, 6]);
  store.commitReviewAction(owner, projectId, 'finish-human-thread', { type: 'resolve', threadId: event.id }, 'Fixture owner', checkpoint);
  release(first);
  assert.deepEqual(retained(versions), [4, 5, 6]);
  assert.deepEqual(release(first), storage());
});

test('ordinary project storage keeps sources with open reviews or tasks and releases an unreferenced save', t => {
  const { store, owner, head, storage, configure, save, retained } = fixture(t);
  const first = head().snapshot;
  const review = (operationId, action) => store.commitReviewAction(owner, projectId, operationId, action, 'Fixture owner', checkpoint);
  const { event } = review('ordinary-review', { type: 'thread', aiAccess: true, revision: 1, anchor, body: 'Check this observation.' });
  const second = save();
  const { task } = store.commitAiTask(owner, projectId, 'ordinary-task', { type: 'create', revision: 2,
    threadIds: [event.id], instructions: 'Verify the source from revision 2.' }, 'Fixture owner');
  const third = save();
  const current = save();
  const versions = [first, second, third, current];
  const release = ({ snapshotId }) => store.releaseHistoricalSnapshot(owner, { projectId, snapshotId });

  assert.equal(storage().olderVersion.revision, 3);
  assert.equal(storage().retention.preview, undefined);
  assert.throws(() => release(first), { code: 'snapshot-protected' });
  assert.throws(() => release(second), { code: 'snapshot-protected' });
  assert.deepEqual(retained(versions), [1, 2, 3, 4]);
  release(third);
  assert.deepEqual(retained(versions), [1, 2, 4]);

  review('resolve-ordinary-review', { type: 'resolve', threadId: event.id });
  assert.throws(() => release(second), { code: 'snapshot-protected' });
  const offered = storage().olderVersion;
  assert.equal(offered.snapshotId, first.snapshotId);
  review('reopen-ordinary-review', { type: 'reopen', threadId: event.id });
  assert.throws(() => release(offered), { code: 'snapshot-protected' });

  store.commitAiTask(owner, projectId, 'cancel-ordinary-task', { type: 'cancel', taskId: task.id }, 'Fixture owner');
  assert.equal(storage().olderVersion.snapshotId, second.snapshotId);
  release(second);
  assert.deepEqual(retained(versions), [1, 4]);
  review('finish-ordinary-review', { type: 'resolve', threadId: event.id });
  release(first);
  assert.deepEqual(retained(versions), [4]);
  assert.deepEqual(release(first), storage());
  assert.deepEqual(configure({ enabled: true }).retention, { enabled: true, keepVersions: 3 });
});

test('terminal review closures release only their own saved-source protection', t => {
  const { databasePath, store, owner, head, storage, configure, save, retained } = fixture(t, { quota: true });
  const sql = new DatabaseSync(databasePath);
  t.after(() => sql.close());
  const review = (operationId, action) => store.commitReviewAction(owner, projectId, operationId, action, 'Fixture owner',
    { ...checkpoint, capacityResolutionProfile: true });
  const open = (operationId, revision) => review(operationId,
    { type: 'thread', revision, anchor, body: 'Check this saved source.', aiAccess: false }).event;
  const first = head().snapshot;
  const terminal = open('terminal-root', 1);
  const sameSource = open('same-source-root', 1);
  const second = save();
  const unfinished = open('unfinished-root', 2);
  const versions = [first, second, save(), save(), save(), save()];

  // Model the existing full journal used by the terminal close action.
  const reply = { type: 'reply', threadId: terminal.id, body: 'A previously recorded review reply.' };
  const digest = createHash('sha256').update(JSON.stringify(reply)).digest('hex');
  const addReply = sql.prepare(`INSERT INTO latex_review_events
    (project_id,event_id,owner_id,actor_id,operation_id,digest,thread_id,type,byte_length,event)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  sql.exec('BEGIN IMMEDIATE');
  for (let id = unfinished.id + 1; id <= reviewEventLimit; id++) {
    const event = JSON.stringify({ id, ...reply, revision: 1, actor: terminal.actor, committedAt: terminal.committedAt });
    addReply.run(projectId, id, owner.accountId, owner.accountId, 'existing-reply-' + id, digest,
      terminal.id, reply.type, Buffer.byteLength(event), event);
  }
  sql.exec('COMMIT');

  const holdsForProject = prepareLatexProjectRetentionHolds(sql);
  const holds = () => {
    sql.exec('BEGIN');
    try { return holdsForProject(projectId, Date.now()); }
    finally { sql.exec('ROLLBACK'); }
  };
  const close = (thread, id) => review(id, { type: 'resolve-at-capacity', threadId: thread.id });
  assert.deepEqual(holds(), ['review-thread-open']);
  const beforeClosure = storage().retention.preview.token;
  assert.equal(storage().olderVersion.revision, 3);
  assert.equal(close(terminal, 'close-terminal').event.type, 'resolve-at-capacity');
  assert.equal(storage().olderVersion.revision, 3);

  const closed = close(sameSource, 'close-same-source');
  assert.deepEqual(holds(), ['review-thread-open']);
  assert.equal(storage().olderVersion.revision, 1);
  assert.deepEqual(close(sameSource, 'close-same-source'),
    { ...closed, replayed: true });
  assert.throws(() => store.releaseHistoricalSnapshot(owner, { projectId, snapshotId: second.snapshotId }),
    { code: 'snapshot-protected' });
  assert.throws(() => configure({ enabled: true, previewToken: beforeClosure }), { code: 'storage-retention-conflict' });
  assert.deepEqual(retained(versions), [1, 2, 3, 4, 5, 6]);
  configure({ enabled: true, previewToken: storage().retention.preview.token });
  assert.deepEqual(retained(versions), [2, 4, 5, 6]);

  close(unfinished, 'close-last-source');
  assert.deepEqual(holds(), []);
  versions.push(save());
  assert.deepEqual(retained(versions), [5, 6, 7]);
});

test('reads ordinary review protection in an archived database before the terminal-closure table existed', t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE latex_working_drafts (project_id TEXT);
    CREATE TABLE latex_ai_tasks (project_id TEXT, task_id TEXT, canceled_at TEXT);
    CREATE TABLE latex_ai_task_proposals (project_id TEXT, task_id TEXT, round INTEGER);
    CREATE TABLE latex_ai_proposal_decisions (project_id TEXT, task_id TEXT, round INTEGER);
    CREATE TABLE latex_review_events (project_id TEXT, event_id INTEGER, thread_id INTEGER, type TEXT);
  `);
  const readHolds = prepareLatexProjectRetentionHolds(sql);
  const add = sql.prepare('INSERT INTO latex_review_events VALUES (?, ?, 1, ?)');
  sql.exec('BEGIN');
  add.run(projectId, 1, 'thread');
  assert.deepEqual(readHolds(projectId, 0), ['review-thread-open']);
  add.run(projectId, 2, 'resolve');
  assert.deepEqual(readHolds(projectId, 0), []);
  add.run(projectId, 3, 'reopen');
  assert.deepEqual(readHolds(projectId, 0), ['review-thread-open']);
  sql.exec('ROLLBACK');
});

test('keeps only the latest prepared source and citation of an open task beyond the recent rollback window', t => {
  const { store, owner, head, storage, configure, save, retained } = fixture(t);
  const first = head().snapshot;
  const { event } = store.commitReviewAction(owner, projectId, 'evidence-thread', { type: 'thread', aiAccess: true, revision: 1,
    anchor, body: 'Check the evidence for this observation.' }, 'Fixture owner', checkpoint);
  const threadId = event.id;
  const { task } = store.commitAiTask(owner, projectId, 'evidence-task', { type: 'create', revision: 1,
    threadIds: [threadId], instructions: 'Prepare the source and cited evidence.' }, 'Fixture owner');
  const { grant } = store.updateAiHostAccess(owner, projectId, task.id, audience, true);
  store.claimAiTask(audience, grant.token);
  const readSource = expectedRevision => store.readAiTaskSource(audience, grant.token, { threadId, expectedRevision }).result;

  const earlierSource = save();
  assert.equal(readSource(2).revision, 2);
  const latestCitation = save();
  const preparedCitation = store.readAiTaskCitation(audience, grant.token, { threadId, expectedRevision: 3, key: citation }).result;
  assert.equal(preparedCitation.revision, 3);
  assert.match(preparedCitation.entry, /An exact fixture citation/u);
  const latestSource = save();
  assert.equal(readSource(4).revision, 4);
  const versions = [first, earlierSource, latestCitation, latestSource, save(), save(), save()];
  const before = storage();
  assert.equal(before.retention.preview.count, 1);
  assert.equal(before.retention.preview.byteLength, earlierSource.byteLength);

  configure({ enabled: true, previewToken: before.retention.preview.token });
  assert.deepEqual(retained(versions), [1, 3, 4, 5, 6, 7]);
  store.submitAiTaskProposal(audience, grant.token, { operationId: 'finish-evidence-task', baseRevision: 7,
    rationale: 'The source and citation agree.', changes: [] });
  const { decision } = store.decideAiTaskProposal(owner, projectId, task.id, 'decide-evidence-task', {
    acceptedChangeIds: [], expectedRevision: 7, roomEpoch: 'fixture-review-room',
  }, 'Fixture owner', () => ({}));
  assert.equal(decision.revision, 7);
  versions.push(save());
  assert.deepEqual(retained(versions), [1, 6, 7, 8]);
  store.commitReviewAction(owner, projectId, 'resolve-evidence-discussion', { type: 'resolve', threadId }, 'Fixture owner', checkpoint);
  versions.push(save());
  assert.deepEqual(retained(versions), [7, 8, 9]);
});
