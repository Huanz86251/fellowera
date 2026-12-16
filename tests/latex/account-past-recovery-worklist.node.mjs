import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import {
  observePastRecoveryWorklist, readPastRecoveryCandidate, readPastRecoveryWorklistPage, recheckPastRecoveryCandidate,
} from '../../scripts/latex-account-past-recovery-worklist.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { prepareLatexProjectLifecycle } from '../../scripts/latex-account-project-lifecycle.mjs';
import { latexMcpSavedChangesSchema } from '../../scripts/latex-account-mcp-saved-changes-store.mjs';
import { readLatexAccountReportDatabase } from '../../scripts/latex-account-storage-report.mjs';
import { putProject } from '../../src/latex/project.js';

const cli = fileURLToPath(new URL('../../scripts/latex-account-storage-report.mjs', import.meta.url));
const day = 86_400_000;
const since = Date.UTC(2026, 8, 1);
const cutoff = since + (30 + 7) * day;
const ownerId = 'owner-fixture';
const otherOwner = 'owner-other';
const secret = 'fixture-private-content-marker';
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t, names) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-past-recovery-'));
  const database = join(directory, 'worklist.sqlite');
  openLatexAccountSessions(database, () => since).close();
  const initial = new DatabaseSync(database);
  try {
    const identity = initial.prepare('INSERT INTO latex_account_identities (issuer, subject, account_id) VALUES (?, ?, ?)');
    for (const owner of [ownerId, otherOwner]) identity.run('https://fixture.invalid', owner, owner);
  } finally { initial.close(); }
  const store = openLatexCloudStore(database, { now: () => since, maxAutoSaves: 125, maxTotalAutoSaves: 250,
    quotaUsagePilot: { accountIds: [ownerId, otherOwner], enforce: true } });
  const docs = new Map();
  try {
    for (const value of names) {
      const [projectId, owner = ownerId] = Array.isArray(value) ? value : [value];
      const title = 'Tiny rehearsal ' + projectId;
      const doc = new Y.Doc();
      let payload;
      try {
        putProject(doc, { main: 'main.tex', title, engine: 'pdflatex',
          files: { 'main.tex': '\\documentclass{article}\r\n% ' + secret + '\r\n\\begin{document}' + projectId + '\\end{document}' } });
        payload = Y.encodeStateAsUpdate(doc);
      } finally { doc.destroy(); }
      store.provisionProject({ projectId, ownerId: owner, title, payload, members: [] });
      docs.set(projectId, payload);
    }
  } finally { store.close(); }

  const db = new DatabaseSync(database);
  db.exec('PRAGMA foreign_keys=OFF; PRAGMA journal_mode=WAL;');
  let closed = false;
  function close() { if (!closed) { db.close(); closed = true; } }
  t.after(() => { close(); rmSync(directory, { recursive: true, force: true }); });

  const cycle = db.prepare(`UPDATE latex_project_lifecycle_projects SET state = ?, temporary_since = ?, recovery_days = ?
    WHERE project_id = ?`);
  function phase(projectId, state, began = since) {
    const updated = cycle.run(state, state === 'kept' ? null : began, state === 'kept' ? null : 7, projectId);
    assert.equal(updated.changes, 1);
  }
  const observe = ({ observedAt = cutoff, ...query } = {}) =>
    observePastRecoveryWorklist(database, { ownerId, observedAt, ...query });
  const recheck = (identity, observedAt = cutoff) => recheckPastRecoveryCandidate(database, identity, { observedAt });
  const activeLifecycle = prepareLatexProjectLifecycle(db, { ownerEnabled: id => id === ownerId, now: () => since });
  return { database, directory, db, close, docs, phase, observe, recheck, activeLifecycle };
}

function itemsById(page) { return Object.fromEntries(page.items.map(row => [row.projectId, row])); }
function status(page, projectId) { return itemsById(page)[projectId]?.status; }
function identity(f, projectId) {
  const found = itemsById(f.observe())[projectId];
  assert.equal(found.status, 'due-awaiting-proof');
  return found.identity;
}
function inWrite(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

test('owner keyset scans bounded pages and excludes kept, unexpired, and actually restored projects', t => {
  const f = fixture(t, ['a-kept', 'b-temporary', 'c-recovering', 'd-overdue', 'e-restored', 'f-overdue',
    ['aardvark-foreign', otherOwner]]);
  f.phase('b-temporary', 'temporary', cutoff - 3 * day);
  f.phase('c-recovering', 'recovery', since + day);
  f.phase('d-overdue', 'purge-due');
  f.phase('f-overdue', 'purge-due');
  f.phase('aardvark-foreign', 'purge-due');
  f.phase('e-restored', 'recovery');

  const heads = f.db.prepare(`SELECT project_id AS id, revision, head_bytes AS headBytes, logical_digest AS logicalDigest
    FROM latex_project_lifecycle_projects WHERE owner_id = ? ORDER BY project_id`).all(ownerId);
  const inventory = { projects: heads, unionBytes: heads.reduce((total, row) => total + row.headBytes, 0),
    ledgerDigest: digest('verified fixture inventory') };
  const action = { type: 'restore', projectId: 'e-restored' };
  const at = cutoff - 1;
  const offered = f.activeLifecycle.preview(ownerId, inventory, action, { at });
  assert.equal(offered.kind, 'preview');
  assert.equal(inWrite(f.db, () => f.activeLifecycle.apply(ownerId, () => inventory, {
    action, expectedGeneration: offered.generation, previewToken: offered.token, operationId: 'fixture-restore', at,
  })).kind, 'applied');
  assert.equal(f.activeLifecycle.projectPhase(ownerId, 'e-restored', cutoff).state, 'kept');

  const emptyFirst = f.observe({ limit: 2 });
  assert.equal(emptyFirst.mode, 'wal');
  assert.deepEqual([emptyFirst.items, emptyFirst.scanned, emptyFirst.nextAfter], [[], 2, 'b-temporary']);
  const middle = f.observe({ limit: 2, after: emptyFirst.nextAfter });
  assert.deepEqual([middle.items.map(row => row.projectId), middle.scanned, middle.nextAfter], [['d-overdue'], 2, 'd-overdue']);
  const final = f.observe({ limit: 2, after: middle.nextAfter });
  assert.deepEqual([final.items.map(row => row.projectId), final.scanned, final.nextAfter], [['f-overdue'], 2, null]);
  assert.ok(!JSON.stringify(f.observe()).includes(secret));
  assert.throws(() => f.observe({ limit: 101 }), TypeError);
  assert.throws(() => f.observe({ limit: 0 }), TypeError);
  assert.throws(() => f.observe({ after: '../unbounded' }), TypeError);
  assert.throws(() => f.observe({ observedAt: -1 }), TypeError);
  assert.throws(() => f.observe({ ownerId: '' }), TypeError);
});

test('requires durable due phase and an independently past current cutoff, including clock rollback', t => {
  const f = fixture(t, ['clock-guard', 'merely-observed']);
  f.phase('clock-guard', 'recovery');
  f.phase('merely-observed', 'temporary');
  assert.deepEqual(itemsById(f.observe())['clock-guard'], {
    projectId: 'clock-guard', status: 'held', reason: 'lifecycle-phase-not-persisted',
  });
  assert.equal(itemsById(f.observe())['merely-observed'].reason, 'lifecycle-phase-not-persisted');

  const projection = f.activeLifecycle.projectPhase(ownerId, 'clock-guard', cutoff);
  assert.deepEqual([projection.state, projection.changed], ['purge-due', true]);
  inWrite(f.db, () => f.activeLifecycle.persistProjectPhase(ownerId, 'clock-guard', projection.generation, cutoff));
  const recorded = identity(f, 'clock-guard');
  const original = f.docs.get('clock-guard');
  assert.equal(recorded.snapshotBytes, original.byteLength);
  assert.equal(recorded.snapshotSha256, digest(original));
  assert.equal(recorded.recoveryUntil, cutoff);
  assert.equal(recorded.projectGeneration, projection.generation + 1);
  assert.equal(f.activeLifecycle.projectPhase(ownerId, 'clock-guard', cutoff - day).state, 'purge-due');
  assert.equal(itemsById(f.observe({ observedAt: cutoff - day }))['clock-guard'].reason, 'clock-before-recovery-cutoff');
  assert.equal(f.recheck(recorded, cutoff - 1).reason, 'clock-before-recovery-cutoff');
  assert.equal(f.recheck(recorded).status, 'due-awaiting-proof');
  assert.throws(() => readPastRecoveryCandidate(f.db, recorded, { observedAt: cutoff }), /read transaction/u);
  const exact = readLatexAccountReportDatabase(f.database, db => readPastRecoveryCandidate(db, recorded, { observedAt: cutoff }));
  assert.deepEqual(exact.value, { projectId: 'clock-guard', status: 'due-awaiting-proof', identity: recorded });
  assert.equal(f.db.prepare('SELECT state FROM latex_project_lifecycle_projects WHERE project_id = ?').get('merely-observed').state, 'temporary');
});

test('stale and missing owner, generation, head, and footprint data never yield a candidate', t => {
  const names = ['owner-moved', 'head-advanced', 'head-missing', 'logical-stale', 'physical-stale',
    'physical-revision', 'generation', 'owner-generation', 'missing-project'];
  const f = fixture(t, names);
  for (const name of names) f.phase(name, 'purge-due');
  const before = Object.fromEntries(names.map(name => [name, identity(f, name)]));

  f.db.prepare('UPDATE latex_projects SET owner_id = ? WHERE id = ?').run(otherOwner, 'owner-moved');
  f.db.prepare('UPDATE latex_projects SET revision = revision + 1, history_revision = revision + 1 WHERE id = ?').run('head-advanced');
  f.db.prepare('UPDATE latex_snapshots SET payload = NULL WHERE project_id = ?').run('head-missing');
  f.db.prepare('UPDATE latex_quota_inline_snapshots SET logical_digest = ? WHERE snapshot_id = ?')
    .run(digest('new logical'), before['logical-stale'].snapshotId);
  const changed = digest('new physical generation');
  f.db.prepare('UPDATE latex_snapshots SET digest = ? WHERE id = ?').run(changed, before['physical-stale'].snapshotId);
  f.db.prepare('UPDATE latex_quota_inline_snapshots SET digest = ? WHERE snapshot_id = ?').run(changed, before['physical-stale'].snapshotId);
  f.db.prepare('UPDATE latex_snapshots SET revision = revision - 1 WHERE project_id = ?').run('physical-revision');
  f.db.prepare('UPDATE latex_project_lifecycle_projects SET generation = generation + 1 WHERE project_id = ?').run('generation');
  f.db.prepare('DELETE FROM latex_projects WHERE id = ?').run('missing-project');

  const observed = itemsById(f.observe());
  assert.equal(observed['owner-moved'].reason, 'owner-changed');
  assert.equal(observed['head-advanced'].reason, 'saved-head-moved');
  assert.deepEqual([observed['head-missing'].status, observed['head-missing'].reason], ['missing', 'retained-head-missing']);
  assert.equal(observed['logical-stale'].reason, 'verified-head-index-mismatch');
  assert.deepEqual([observed['physical-revision'].status, observed['physical-revision'].reason],
    ['stale', 'saved-head-revision-mismatch']);
  assert.equal(observed['missing-project'].reason, 'project-missing');
  assert.deepEqual([f.recheck(before['physical-stale']).status, f.recheck(before['physical-stale']).reason],
    ['stale', 'exact-head-identity-changed']);
  assert.equal(f.recheck(before.generation).reason, 'lifecycle-generation-changed');
  assert.equal(f.recheck(before['missing-project']).status, 'missing');
  assert.equal(f.recheck(before['owner-moved']).status, 'stale');

  f.db.prepare('UPDATE latex_project_lifecycle_owners SET generation = generation + 1 WHERE owner_id = ?').run(ownerId);
  assert.equal(f.recheck(before['owner-generation']).reason, 'lifecycle-generation-changed');
  assert.throws(() => f.recheck({ ...before['owner-generation'], snapshotSha256: 'bad' }), TypeError);
});

test('reports an exact recorded deletion without masking an absent or contradictory project', t => {
  const names = ['recorded', 'before-fence', 'absent', 'wrong-owner', 'wrong-revision', 'invalid-revision', 'still-present'];
  const f = fixture(t, names);
  for (const name of names) f.phase(name, name === 'before-fence' ? 'recovery' : 'purge-due');
  const prior = identity(f, 'recorded');
  const store = openLatexCloudStore(f.database, { now: () => cutoff - 1,
    quotaUsagePilot: { accountIds: [ownerId], enforce: true } });
  try {
    for (const projectId of ['recorded', 'before-fence']) {
      const deletion = { projectId, operationId: 'normal-delete-' + projectId, expectedRevision: 1 };
      store.deleteProject({ accountId: ownerId }, deletion);
    }
  } finally { store.close(); }
  const remove = f.db.prepare('DELETE FROM latex_projects WHERE id = ?');
  for (const name of ['absent', 'wrong-owner', 'wrong-revision', 'invalid-revision']) remove.run(name);
  const receipt = f.db.prepare('INSERT INTO latex_deleted_projects (project_id, owner_id, revision, operation_id) VALUES (?, ?, ?, ?)');
  receipt.run('wrong-owner', otherOwner, 1, 'fixture-foreign');
  receipt.run('wrong-revision', ownerId, 2, 'fixture-unrelated-version');
  receipt.run('invalid-revision', ownerId, 0, 'fixture-invalid-version');
  f.db.prepare('UPDATE latex_project_lifecycle_projects SET revision = 0 WHERE project_id = ?').run('invalid-revision');
  receipt.run('still-present', ownerId, 1, 'fixture-inconsistent-live-row');

  const report = itemsById(f.observe());
  for (const projectId of ['recorded', 'before-fence']) {
    assert.deepEqual(report[projectId], { projectId, status: 'already-deleted', reason: 'project-deletion-recorded' });
  }
  assert.deepEqual(f.recheck(prior), { mode: 'wal', observedAt: cutoff, ...report.recorded });
  for (const projectId of ['absent', 'wrong-owner', 'wrong-revision']) {
    assert.deepEqual(report[projectId], { projectId, status: 'missing', reason: 'project-missing' });
  }
  assert.equal(report['invalid-revision'].reason, 'invalid-lifecycle-metadata');
  assert.notEqual(report['still-present'].status, 'already-deleted');
  assert.ok(!JSON.stringify(report).includes('normal-delete-'));

  f.db.prepare('DELETE FROM latex_project_lifecycle_projects WHERE project_id = ?').run('recorded');
  assert.deepEqual(f.recheck(prior), { mode: 'wal', observedAt: cutoff, ...report.recorded });

  // Earlier archives can have lifecycle rows without the deletion receipt table.
  f.db.exec('DROP TABLE latex_deleted_projects');
  const legacy = itemsById(f.observe());
  assert.equal(f.recheck(prior).status, 'missing');
  assert.equal(legacy['before-fence'].reason, 'lifecycle-phase-not-persisted');
  assert.equal(legacy['still-present'].status, 'due-awaiting-proof');
});

test('durable working draft, named thread, open task, and comparison each hold an exact due project', t => {
  const f = fixture(t, ['comparison', 'draft', 'task', 'thread']);
  for (const name of ['comparison', 'draft', 'task', 'thread']) f.phase(name, 'purge-due');
  const exact = Object.fromEntries(['comparison', 'draft', 'task', 'thread'].map(name => [name, identity(f, name)]));
  const work = f.docs.get('draft');
  f.db.prepare(`INSERT INTO latex_working_drafts (project_id, owner_id, base_snapshot_id, digest, byte_length, payload)
    VALUES (?, ?, ?, ?, ?, ?)`).run('draft', ownerId, exact.draft.snapshotId, digest(work), work.byteLength, work);
  f.db.prepare(`INSERT INTO latex_ai_tasks (project_id, task_id, owner_id, actor_id, create_operation, create_digest,
    byte_length, waiting_task) VALUES (?, 1, ?, ?, 'fixture-task', ?, ?, ?)`)
    .run('task', ownerId, ownerId, digest(secret), secret.length, JSON.stringify({ instructions: secret, revision: 1 }));
  const review = f.db.prepare(`INSERT INTO latex_review_events
    (project_id,event_id,owner_id,actor_id,operation_id,digest,thread_id,type,byte_length,event)
    VALUES ('thread', ?, ?, ?, ?, ?, 1, ?, ?, ?)`);
  const event = (eventId, type) => review.run(eventId, ownerId, ownerId, 'fixture-' + type, digest(secret),
    type, secret.length, JSON.stringify({ body: secret, revision: 1 }));
  event(1, 'thread');
  f.db.exec(latexMcpSavedChangesSchema);
  f.db.prepare(`INSERT INTO latex_mcp_saved_change_reports
    (project_id,grant_id,state,owner_id,nonce,session_hash,pins,expires_ms) VALUES
    ('comparison','fixture-grant','pending',?,?,?, ?, ?)`)
    .run(ownerId, 'n'.repeat(43), digest('only synthetic'), JSON.stringify({ from: { id: exact.comparison.snapshotId }, secret }), cutoff + 1);

  const pinned = itemsById(f.observe());
  for (const [name, reason] of [
    ['draft', 'working-draft'], ['task', 'review-task-open'], ['thread', 'review-thread-open'], ['comparison', 'saved-comparison-pinned'],
  ]) {
    assert.deepEqual(pinned[name], { projectId: name, status: 'held', reasons: [reason] });
    assert.deepEqual(f.recheck(exact[name]).reasons, [reason]);
  }
  assert.ok(!JSON.stringify(pinned).includes(secret));
  assert.equal(f.recheck(exact.comparison, cutoff + 1).status, 'due-awaiting-proof');
  const committedAt = new Date(cutoff).toISOString();
  const addRound = f.db.prepare(`INSERT INTO latex_ai_task_proposals
    (project_id, task_id, round, operation_id, digest, submitted_at, byte_length, proposal)
    VALUES ('task', 1, ?, ?, ?, ?, ?, ?)`);
  addRound.run(1, 'round-one', digest(secret), committedAt, secret.length, JSON.stringify({ baseRevision: 1, secret }));
  assert.deepEqual(f.recheck(exact.task).reasons, ['review-task-open']);
  f.db.prepare(`INSERT INTO latex_ai_proposal_decisions
    (project_id, task_id, round, actor_id, operation_id, digest, decided_at, decision)
    VALUES ('task', 1, 1, ?, 'fixture-decision', ?, ?, ?)`)
    .run(ownerId, digest(secret), committedAt, JSON.stringify({ revision: 1, acceptedChangeIds: [] }));
  assert.equal(f.recheck(exact.task).status, 'due-awaiting-proof');
  addRound.run(2, 'round-two', digest(secret), committedAt, secret.length, JSON.stringify({ baseRevision: 1, secret }));
  assert.deepEqual(f.recheck(exact.task).reasons, ['review-task-open']);
  f.db.prepare('UPDATE latex_ai_tasks SET canceled_at = ? WHERE project_id = ?').run(committedAt, 'task');
  assert.equal(f.recheck(exact.task).status, 'due-awaiting-proof');
  event(2, 'resolve');
  assert.equal(f.recheck(exact.thread).status, 'due-awaiting-proof');
  event(3, 'reopen');
  assert.equal(f.recheck(exact.thread).status, 'held');
});

test('queries use WAL snapshot isolation and a read-only standalone input creates no sidecars', t => {
  const f = fixture(t, ['durable', 'writable']);
  f.phase('durable', 'purge-due');
  const earlier = identity(f, 'durable');
  assert.ok(readFileSync(f.database + '-wal').length > 0);
  const before = [digest(readFileSync(f.database)), digest(readFileSync(f.database + '-wal'))];
  assert.equal(f.observe().mode, 'wal');
  assert.deepEqual([digest(readFileSync(f.database)), digest(readFileSync(f.database + '-wal'))], before);
  f.db.exec('BEGIN IMMEDIATE');
  f.phase('durable', 'kept');
  assert.equal(f.recheck(earlier).status, 'due-awaiting-proof');
  f.db.exec('COMMIT');
  assert.equal(f.recheck(earlier).reason, 'lifecycle-phase-changed');
  f.close();

  const listing = readdirSync(f.directory);
  assert.deepEqual(listing, ['worklist.sqlite']);
  const stable = digest(readFileSync(f.database));
  assert.equal(f.observe().mode, 'standalone');
  assert.deepEqual(readdirSync(f.directory), listing);
  assert.equal(digest(readFileSync(f.database)), stable);
  writeFileSync(f.database + '-wal', 'incomplete synthetic sidecar', { flag: 'wx', mode: 0o600 });
  assert.throws(() => f.observe(), { code: 'storage-report-journal-unavailable' });
});

test('only metadata is projected and partial index checks retained existence without decoding payload', t => {
  const f = fixture(t, ['first', 'second']);
  f.phase('first', 'purge-due');
  f.phase('second', 'purge-due');
  const output = readLatexAccountReportDatabase(f.database, db => {
    const content = new Set(['latex_snapshots.payload', 'latex_working_drafts.payload', 'latex_ai_tasks.waiting_task',
      'latex_ai_task_proposals.proposal', 'latex_ai_proposal_decisions.decision', 'latex_review_events.event',
      'latex_mcp_saved_change_reports.pins', 'latex_mcp_saved_change_reports.report']);
    const readPaths = [];
    const prepare = db.prepare.bind(db);
    let checkedPlan = false;
    const { rootpage } = prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'latex_snapshots'").get();
    const { cid } = prepare("SELECT cid FROM pragma_table_info('latex_snapshots') WHERE name = 'payload'").get();
    db.prepare = sql => {
      if (sql.includes('AS snapshotBytes')) {
        const opcodes = prepare('EXPLAIN ' + sql).all('first');
        const snapshotCursors = new Set(opcodes
          .filter(operation => operation.opcode === 'OpenRead' && operation.p2 === rootpage)
          .map(operation => operation.p1));
        assert.ok(snapshotCursors.size > 0);
        assert.ok(!opcodes.some(({ opcode, p1, p2 }) => opcode === 'Column' && snapshotCursors.has(p1) && p2 === cid),
          'the exact retained check must not load the snapshot payload column');
        checkedPlan = true;
      }
      return prepare(sql);
    };
    db.setAuthorizer((action, table, field) => {
      const key = table + '.' + field;
      if (action === constants.SQLITE_READ && content.has(key)) {
        readPaths.push(key);
        if (key !== 'latex_snapshots.payload') return constants.SQLITE_DENY;
      }
      return constants.SQLITE_OK;
    });
    const result = readPastRecoveryWorklistPage(db, { ownerId, observedAt: cutoff, limit: 1 });
    assert.equal(checkedPlan, true);
    assert.equal(result.scanned, 1);
    assert.deepEqual(result.items.map(row => row.projectId), ['first']);
    assert.ok(readPaths.length >= 1, 'the partial-index predicate is visible to the SQLite authorizer');
    assert.ok(readPaths.every(key => key === 'latex_snapshots.payload'));
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.throws(() => db.exec("UPDATE latex_projects SET owner_id = 'outside'"), /readonly/u);
    return result;
  });
  assert.equal(output.value.nextAfter, 'first');
  assert.equal(status(output.value, 'first'), 'due-awaiting-proof');
});

test('absent lifecycle or retention schema leaves the worklist unavailable without installing tables', t => {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-legacy-worklist-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'old.sqlite');
  const db = new DatabaseSync(database);
  db.exec('CREATE TABLE unrelated (id TEXT);');
  db.close();
  const before = digest(readFileSync(database));
  assert.deepEqual(observePastRecoveryWorklist(database, { ownerId, observedAt: cutoff }), {
    mode: 'standalone', status: 'unavailable', reason: 'required-schema-missing', observedAt: cutoff,
    items: [], scanned: 0, nextAfter: null,
  });
  assert.equal(digest(readFileSync(database)), before);

  const f = fixture(t, ['incomplete-retention']);
  f.phase('incomplete-retention', 'purge-due');
  const earlier = identity(f, 'incomplete-retention');
  f.db.exec('DROP TABLE latex_ai_proposal_decisions');
  assert.equal(f.observe().status, 'unavailable');
  assert.deepEqual(f.recheck(earlier), { mode: 'wal', observedAt: cutoff, projectId: 'incomplete-retention',
    status: 'unavailable', reason: 'required-schema-missing' });
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'latex_ai_proposal_decisions'").get(), undefined);
});

test('operator CLI redacts identifiers by default and returns one exact page only when requested', t => {
  const f = fixture(t, ['due-older', 'due-second', ['due-foreign', otherOwner]]);
  for (const name of ['due-older', 'due-second', 'due-foreign']) f.phase(name, 'purge-due', Date.now() - 60 * day);
  const run = (...args) => spawnSync(process.execPath, [cli, '--database', f.database, ...args], { encoding: 'utf8', timeout: 5_000 });
  const before = [f.database, f.database + '-wal'].map(path => digest(readFileSync(path)));
  const command = ['--past-recovery-owner', ownerId, '--past-recovery-limit', '1'];
  const short = run(...command);
  assert.equal(short.status, 0, short.stderr);
  const result = JSON.parse(short.stdout);
  assert.deepEqual(result, { mode: 'wal', status: 'available', observedAt: result.observedAt, scanned: 1,
    counts: { 'due-awaiting-proof': 1 }, hasMore: true });
  assert.ok(Number.isSafeInteger(result.observedAt));
  for (const value of [ownerId, 'due-older', 'due-second', 'due-foreign', secret, f.database]) {
    assert.ok(!short.stdout.includes(value));
  }

  const exact = run(...command, '--include-recovery-metadata');
  assert.equal(exact.status, 0, exact.stderr);
  const page = JSON.parse(exact.stdout);
  assert.deepEqual(page, f.observe({ limit: 1, observedAt: page.observedAt }));
  assert.equal(page.items[0].identity.ownerId, ownerId);
  assert.equal(page.nextAfter, 'due-older');
  assert.ok(!exact.stdout.includes(secret));

  const next = run(...command, '--include-recovery-metadata', '--past-recovery-after', page.nextAfter);
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(JSON.parse(next.stdout).items.map(item => item.projectId), ['due-second']);
  assert.equal(JSON.parse(next.stdout).nextAfter, null);

  const rejected = run('--past-recovery-after', page.nextAfter);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.deepEqual(JSON.parse(rejected.stderr), { error: 'storage-report-input' });
  assert.deepEqual([f.database, f.database + '-wal'].map(path => digest(readFileSync(path))), before);
});
