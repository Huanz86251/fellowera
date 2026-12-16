import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { createLatexAccountBackup, restoreLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { readInlinePurgeReceipt } from '../../scripts/latex-account-inline-purge.mjs';
import { observePastRecoveryWorklist } from '../../scripts/latex-account-past-recovery-worklist.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const day = 86_400_000;
const projectId = 'inline-purge-fixture';
const identityProvider = { authorizationUrl: () => 'https://identity.example.test/', exchangeCode() { assert.fail(); } };

function signIn(sessions, subject) {
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  return sessions.principal(sessions.completeLogin(login.token,
    { issuer: 'https://identity.example.test', subject, displayName: subject }));
}

test('isolated inline purge atomically removes one covered project and replays only its matching receipt',
  { timeout: 12_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'inline-purge-rehearsal-'));
    let listener, observer, original;
    t.after(async () => {
      listener?.closeRooms();
      if (listener?.listening) await new Promise(resolve => listener.close(resolve));
      observer?.close();
      original?.close();
      await rm(directory, { recursive: true, force: true });
    });
    const source = join(directory, 'original.sqlite');
    const database = join(directory, 'disposable.sqlite');
    const keyFile = join(directory, 'archive.key');
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
    const started = Date.now();
    const sessions = openLatexAccountSessions(source, () => started);
    const owner = signIn(sessions, 'Rehearsal owner');
    const editor = signIn(sessions, 'Rehearsal editor');
    sessions.close();
    const quotaUsagePilot = { accountIds: [owner.accountId], enforce: true };
    const doc = new Y.Doc();
    const store = openLatexCloudStore(source, { quotaUsagePilot });
    try {
      putProject(doc, { title: 'Isolated purge manuscript', engine: 'pdflatex', main: 'main.tex',
        files: { 'main.tex': '\\documentclass{article}\n\\begin{document}Fixture\\end{document}\n' } });
      store.provisionProject({ projectId, title: 'Isolated purge manuscript', ownerId: owner.accountId,
        members: [{ accountId: editor.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(doc) });
      doc.getMap('settings').set('title', 'Kept manuscript');
      store.provisionProject({ projectId: 'kept-purge-fixture', title: 'Kept manuscript', ownerId: owner.accountId,
        members: [], payload: Y.encodeStateAsUpdate(doc) });
      original = new DatabaseSync(source);
      assert.equal(original.prepare(`UPDATE latex_project_lifecycle_projects SET state = 'temporary', temporary_since = ?,
        recovery_days = 7 WHERE owner_id = ? AND project_id = ?`).run(started - 38 * day, owner.accountId, projectId).changes, 1);
      assert.equal(store.readProjectQuota(owner).projects.find(project => project.id === projectId).state, 'purge-due');
    } finally { doc.destroy(); store.close(); }

    const capture = (from, name) => createLatexAccountBackup({ database: from, archive: join(directory, name + '.enc'), keyFile });
    const seed = await capture(source, 'seed');
    const restored = await restoreLatexAccountBackup({ archive: seed.archive.path, keyFile, database });
    assert.throws(() => openLatexCloudStore(database, { quotaUsagePilot,
      inlinePurgeRehearsal: { restoreReceipt: restored, expectedArchive: seed.archive, fence: () => 0 } }), /fenced/);
    const unbranded = openLatexCloudStore(database, { quotaUsagePilot,
      inlinePurgeRehearsal: { restoreReceipt: restored, expectedArchive: seed.archive, capability: {} } });
    try {
      const [candidate] = observePastRecoveryWorklist(database, { ownerId: owner.accountId }).items;
      assert.deepEqual(await unbranded.purgeInlineDueProject({ identity: candidate.identity, operationId: 'unbranded',
        archive: seed.archive.path, expectedArchive: seed.archive, keyFile, databaseByteLimit: 8 * 1024 * 1024 }),
      { status: 'held', reason: 'purge-writer-unavailable' });
    } finally { unbranded.close(); }
    const config = { databasePath: database, siteOrigin: 'https://maintenance.example.test', identity: identityProvider,
      enableWriteQuiescence: true, quotaUsagePilot };
    assert.throws(() => createLatexAccountServer({ ...config,
      inlinePurgeRehearsal: { restoreReceipt: { ...restored }, expectedArchive: seed.archive } }), /in-process restored/);
    listener = createLatexAccountServer({ ...config, inlinePurgeRehearsal: { restoreReceipt: restored, expectedArchive: seed.archive } });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening', { signal: t.signal });
    observer = new DatabaseSync(database);
    const [candidate] = observePastRecoveryWorklist(database, { ownerId: owner.accountId }).items;
    assert.equal(candidate.status, 'due-awaiting-proof');
    const { identity } = candidate;
    const operationId = 'isolated-inline-purge';
    const input = ({ archive }) => ({ identity, operationId, archive: archive.path, expectedArchive: archive, keyFile,
      databaseByteLimit: 2 ** 31 });
    const head = observer.prepare('SELECT head_snapshot_id FROM latex_projects WHERE id = ?');
    const ownerLedger = observer.prepare('SELECT * FROM latex_project_lifecycle_owners WHERE owner_id = ?');
    const tombstone = observer.prepare('SELECT 1 FROM latex_deleted_projects WHERE project_id = ?');
    const member = observer.prepare('SELECT role FROM latex_project_members WHERE project_id = ? AND account_id = ?');
    const before = ownerLedger.get(owner.accountId);
    const beforePause = await capture(database, 'before-fence');
    assert.deepEqual(await listener.purgeInlineDueProject(input(beforePause)), { status: 'held', reason: 'purge-writer-unavailable' });
    // Give the first successful fence a later physical capture time than the earlier authenticated archive.
    while (Date.now() <= Date.parse(beforePause.capture.through)) await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal((await listener.quiesceAccountWrites()).status, 'quiescent');
    assert.deepEqual(await listener.purgeInlineDueProject(input(beforePause)), { status: 'held', reason: 'purge-backup-before-fence' });

    const stale = await capture(database, 'before-membership-change');
    const setRole = observer.prepare('UPDATE latex_project_members SET role = ? WHERE project_id = ? AND account_id = ?');
    assert.equal(setRole.run('viewer', projectId, editor.accountId).changes, 1);
    assert.deepEqual(await listener.purgeInlineDueProject(input(stale)), { status: 'held', reason: 'coverage-archive-state-mismatch' });
    assert.equal(member.get(projectId, editor.accountId).role, 'viewer');
    observer.exec(`CREATE TRIGGER rehearsal_reject_receipt BEFORE INSERT ON latex_inline_purge_receipts
      WHEN EXISTS (SELECT 1 FROM latex_deleted_projects WHERE project_id = NEW.project_id)
        AND NOT EXISTS (SELECT 1 FROM latex_projects WHERE id = NEW.project_id)
        AND (SELECT generation FROM latex_project_lifecycle_owners WHERE owner_id = NEW.owner_id) > ${before.generation}
      BEGIN SELECT RAISE(ABORT, 'rehearsal receipt write refused'); END`);
    const fault = await capture(database, 'receipt-fault');
    assert.deepEqual(await listener.purgeInlineDueProject(input(fault)), { status: 'held', reason: 'purge-transaction-failed' });
    assert.equal(head.get(projectId).head_snapshot_id, identity.snapshotId);
    assert.equal(member.get(projectId, editor.accountId).role, 'viewer');
    assert.equal(tombstone.get(projectId), undefined);
    assert.deepEqual(ownerLedger.get(owner.accountId), before);
    assert.deepEqual(readInlinePurgeReceipt(database, input(fault)), { status: 'missing' });

    observer.exec('DROP TRIGGER rehearsal_reject_receipt');
    const exact = await capture(database, 'disposable-before-deletion');
    const [committed, simultaneous] = await Promise.all([
      listener.purgeInlineDueProject(input(exact)), listener.purgeInlineDueProject(input(exact)),
    ]);
    assert.equal(committed.status, 'committed', JSON.stringify(committed));
    assert.deepEqual(simultaneous, { status: 'held', reason: 'purge-writer-busy' });
    assert.ok(committed.ownerGeneration > before.generation);
    assert.equal(committed.archiveSha256, exact.archive.sha256);
    assert.equal(head.get(projectId), undefined);
    assert.equal(tombstone.get(projectId)[1], 1);
    assert.ok(head.get('kept-purge-fixture'));
    assert.deepEqual(observer.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(observePastRecoveryWorklist(database, { ownerId: owner.accountId }).items, []);
    assert.deepEqual(readInlinePurgeReceipt(database, input(exact)), committed);
    assert.deepEqual(await listener.purgeInlineDueProject(input(exact)), committed);
    assert.deepEqual(readInlinePurgeReceipt(database, input(fault)), { status: 'held', reason: 'purge-operation-conflict' });

    const recovered = join(directory, 'retained-recovery.sqlite');
    await restoreLatexAccountBackup({ archive: exact.archive.path, keyFile, database: recovered });
    const copy = new DatabaseSync(recovered, { readOnly: true });
    try {
      assert.equal(copy.prepare('SELECT head_snapshot_id FROM latex_projects WHERE id = ?').get(projectId).head_snapshot_id, identity.snapshotId);
      assert.equal(copy.prepare('SELECT role FROM latex_project_members WHERE project_id = ? AND account_id = ?')
        .get(projectId, editor.accountId).role, 'viewer');
    } finally { copy.close(); }
    const ordinary = openLatexCloudStore(recovered, { quotaUsagePilot });
    try {
      ordinary.deleteProject(owner, { projectId, operationId, expectedRevision: identity.revision });
      assert.deepEqual(readInlinePurgeReceipt(recovered, input(exact)), { status: 'missing' });
    } finally { ordinary.close(); }
    assert.equal(original.prepare('SELECT head_snapshot_id FROM latex_projects WHERE id = ?').get(projectId).head_snapshot_id, identity.snapshotId);
  });
