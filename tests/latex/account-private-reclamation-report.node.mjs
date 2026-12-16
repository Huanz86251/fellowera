import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { expiredReservationFingerprint, latexAccountPrivateReclamationReport } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { preparePrivateStageBalance } from '../../scripts/latex-account-private-stage-balance.mjs';
import { prepareConfirmedPrivateAttachmentSettlement, prepareOrdinaryPrivateRetirementSettlement, preparePrivateRetirementSettlement } from
  '../../scripts/latex-account-private-retirement-settlement.mjs';
import { preparePrivateStageClosure, preparePrivateStagePartClaim, preparePrivateStagePartSettlement } from
  '../../scripts/latex-account-private-stage-closure.mjs';
import { prepareConfirmedPrivateAttachmentClosure, preparePrivateUploadClosure } from '../../scripts/latex-account-private-upload-closure.mjs';
import { accountQuotaBytes } from '../../scripts/latex-account-quota-allocation.mjs';
import { prepareLatexQuotaObjects } from '../../scripts/latex-account-quota-objects.mjs';
import { privateRetirementMarkerDigest, privateStagePartMarkerDigest, writePrivateRetirementMarker, writePrivateStagePartMarker } from
  '../../tools/latex-private-retirement-marker.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { readLatexAccountReportDatabase } from '../../scripts/latex-account-storage-report.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { addFiles } from '../../src/latex/project.js';

const cli = fileURLToPath(new URL('../../scripts/latex-account-private-reclamation-report.mjs', import.meta.url));
const ordinary = 'private-deleted-project';
const deletion = 'retire-synthetic-paper';
const path = 'figures/exact-stage-secret.png';
const now = () => 1_800_000_000_000;
const hash = text => createHash('sha256').update(text).digest('hex');
const sha256 = hash('one synthetic private image');
const photo = { path, bytes: 2048, sha256 };
const provider = id => ({ key: 'staged/' + id, bytes: photo.bytes, sha256, r2Version: 'fixture:provider-version', etag: sha256.slice(0, 32) });

function withDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'strata-private-reclamation-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'account.sqlite');
}

function fixture(t, { trackWrites = false, retirementReceiptNamespace, detachedStageBalance, secondCreator = false,
  maxPendingBytes = 100_000_000, clock = now } = {}) {
  const database = withDirectory(t);
  const sessions = openLatexAccountSessions(database, clock);
  function session(subject, displayName) {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, {
      issuer: 'https://reclamation-fixture.example.test', subject, displayName,
    });
    const principal = sessions.principal(token);
    return { principal, sessionDigest: accountSessionDigest(token),
      credential: { kind: 'browser', sessionToken: token, checkpointOwner: accountCheckpointOwner(token, principal) } };
  }
  const actor = session('synthetic owner', 'Synthetic owner');
  const otherCreator = secondCreator ? session('synthetic second creator', 'Synthetic second creator') : undefined;
  const ownerId = actor.principal.accountId;
  const privateAssetAuthority = createPrivateAssetAuthority({
    controlKey: Buffer.alloc(32, 1), intentKey: Buffer.alloc(32, 2), projectIds: [ordinary], trackWrites,
  }, { now: clock, audience: 'https://reclamation-account.example.test' });
  const store = openLatexCloudStore(database, { now: clock, privateAssetAuthority, privateCreationPilot: {
    accountIds: otherCreator ? [ownerId, otherCreator.principal.accountId] : [ownerId],
    maxPendingOwnerBytes: maxPendingBytes, maxPendingServiceBytes: maxPendingBytes,
  }, ...(retirementReceiptNamespace && { quotaUsagePilot: {
    accountIds: [ownerId], enforce: true, retirementReceiptNamespace, detachedStageBalance,
  } }) });
  const db = new DatabaseSync(database);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    db.close(); store.close(); sessions.close();
  };
  t.after(close);
  const report = options => latexAccountPrivateReclamationReport(database, { now: clock, ...options });
  return { database, store, db, ownerId, actor, otherCreator, privateAssetAuthority, report, close };
}

function indexExpiredReservations(db) {
  db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
}

function provision(f, id = ordinary) {
  const title = 'Private reclamation fixture';
  const { receipt } = f.store.provisionProject({ projectId: id, ownerId: f.ownerId, title, members: [],
    payload: blankLatexAccountStarter(title) });
  return { projectId: id, revision: receipt.headRevision, snapshotId: receipt.snapshotId };
}

function confirm(send, uploadId) {
  const observed = provider(uploadId);
  const { intent } = send({ action: 'authorize-confirm', uploadId });
  assert.deepEqual(send({ action: 'commit-upload', uploadId, intent, observed }), { ...observed, assetId: uploadId });
  return observed;
}

function ordinaryObject(f, head, operationId, { confirmed = true } = {}) {
  const { principal, sessionDigest } = f.actor;
  const result = f.store.privateAssets.reserveUpload(principal, sessionDigest, head.projectId, head.revision, operationId,
    { path, byteLength: photo.bytes, sha256, snapshotId: head.snapshotId });
  if (confirmed) confirm(input => f.store.privateAssets.uploadDecision(principal, sessionDigest, input), result.uploadId);
  return result.uploadId;
}

function importStage(f, operationId, promote = true) {
  const { privateProjectCreation: stage } = f.store;
  const { credential } = f.actor;
  const text = '\\documentclass{article}\n\\begin{document}\nSynthetic source.\n\\end{document}\n';
  const reservation = stage.reserve(credential, { operationId, manifest: { title: 'Private imported source', main: 'main.tex', engine: 'pdflatex',
    files: [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: hash(text) }, { kind: 'asset', ...photo }] } });
  const [{ uploadId }] = reservation.uploads;
  confirm(input => stage.uploadDecision(credential, input), uploadId);
  const saved = promote ? stage.commit(credential, { stageId: reservation.stageId, operationId, texts: [{ path: 'main.tex', text }] }) : null;
  return { reservation, uploadId, projectId: saved?.projectId };
}

function retire(f, projectId = ordinary, expectedRevision = 1, operationId = deletion) {
  f.store.deleteProject(f.actor.principal, { projectId, operationId, expectedRevision });
}

function saveEditedProject(f, { projectId, snapshotId, revision }, operationId, edit) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, f.store.readSnapshot(f.actor.principal, { projectId, snapshotId }).payload);
    edit(doc.getMap('files'));
    const saved = f.store.commitSnapshot(f.actor.principal, { projectId, operationId, expectedRevision: revision,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    return { projectId, snapshotId: saved.snapshotId, revision: saved.snapshotRevision };
  } finally { doc.destroy(); }
}

function confirmedAttachmentRequest(f, { projectId, snapshotId, revision }, objectId, operationId) {
  const { baseHistoryId, expiresAt } = f.db.prepare(`SELECT base_history_id AS baseHistoryId, expires_at AS expiresAt
    FROM latex_private_assets WHERE id=?`).get(objectId);
  const source = { kind: 'obsolete-project-attachment', projectId, ownerId: f.ownerId, actorId: f.ownerId, operationId,
    baseRevision: revision, baseSnapshotId: snapshotId, baseHistoryId, expiresAt };
  const { key, bytes, sha256, r2Version, etag } = provider(objectId);
  return { objectId, identitySha256: expiredReservationFingerprint(source, [{ objectId, key, path, bytes, sha256, r2Version, etag }]) };
}

function seedOrdinaryRetirement(f) {
  const head = provision(f);
  const observed = ordinaryObject(f, head, 'observed-upload');
  const unobserved = ordinaryObject(f, head, 'unobserved-upload', { confirmed: false });
  retire(f);
  return { observed, unobserved };
}

test('reports matching write registrations and unresolved attempts without clearing retirement holds', t => {
  const f = fixture(t, { trackWrites: true });
  const head = provision(f);
  ordinaryObject(f, head, 'tracked-complete');
  const pending = ordinaryObject(f, head, 'tracked-pending', { confirmed: false });
  const decision = f.store.privateAssets.uploadDecision(f.actor.principal, f.actor.sessionDigest,
    { action: 'begin-upload', uploadId: pending, bytes: photo.bytes });
  assert.match(decision.writeReceipt, /^[A-Za-z0-9_-]{43}$/u);
  retire(f);
  const aggregate = f.report();
  assert.deepEqual(aggregate.writerObservations, { state: 'read', matchingRegistration: 2, conflictingRegistration: 0,
    unknownRegistration: 0, objectsWithUnresolvedAttempts: 1, unresolvedAttemptsAtLeast: 1 });
  assert.ok(!JSON.stringify(aggregate).includes(decision.writeReceipt));
  assert.deepEqual(aggregate.held.awaitingEvidence, { objects: 2, declaredBytes: 4096, unknownBytes: 0 });
  const { items } = f.report({ includeMetadata: true });
  assert.equal(items.length, 2);
  assert.ok(items.every(item => item.disposition === 'held'));
  f.store.finishPrivateAssetWrite({ uploadId: pending, writeReceipt: decision.writeReceipt, outcome: 'not-started' });
  assert.equal(f.report().writerObservations.unresolvedAttemptsAtLeast, 0);
  assert.deepEqual(f.report().held.awaitingEvidence, aggregate.held.awaitingEvidence);
});

test('reads one bounded held journal page and redacts identifiers, metadata and cursors by default', t => {
  const f = fixture(t);
  const { observed, unobserved } = seedOrdinaryRetirement(f);
  assert.throws(() => f.report({ limit: 101 }), { code: 'private-reclamation-report-input' });
  assert.throws(() => f.report({ after: 'folder/object' }), { code: 'private-reclamation-report-input' });
  const main = readFileSync(f.database);
  const wal = readFileSync(f.database + '-wal');
  const privatePage = f.report({ limit: 1, includeMetadata: true });
  assert.equal(privatePage.mode, 'wal');
  assert.equal(privatePage.hasMore, true);
  assert.equal(privatePage.items.length, 1);
  const first = privatePage.items[0];
  const second = f.report({ after: privatePage.nextAfter, limit: 1, includeMetadata: true });
  assert.equal(second.hasMore, false);
  assert.equal(second.nextAfter, null);
  assert.deepEqual([first, ...second.items].map(entry => entry.object.objectId).sort(), [observed, unobserved].sort());
  const committed = [first, ...second.items].find(entry => entry.object.state === 'pending-observed');
  const unconfirmed = [first, ...second.items].find(entry => entry.object.state === 'pending-unobserved');
  assert.deepEqual(committed.object, { objectId: observed, ...provider(observed), projectId: ordinary, ownerId: f.ownerId,
    state: 'pending-observed', uploadExpiresAt: now() + 15 * 60_000 });
  assert.equal(unconfirmed.object.r2Version, null);
  assert.equal(unconfirmed.object.etag, null);
  assert.deepEqual(committed.source, { kind: 'project-allocation' });
  assert.deepEqual(committed.deletion, { operationId: deletion, revision: 1, retiredAt: now() });
  assert.equal(first.disposition, 'held');
  assert.equal(first.reason, 'writer-and-provider-evidence-required');
  assert.match(first.identitySha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(f.report({ limit: 1, includeMetadata: true }).items, privatePage.items);
  const output = execFileSync(process.execPath, [cli, '--database', f.database, '--limit', '1'], { encoding: 'utf8' });
  const summary = JSON.parse(output);
  assert.equal(summary.scanned, 1);
  assert.deepEqual(summary.held.awaitingEvidence, { objects: 1, declaredBytes: photo.bytes, unknownBytes: 0 });
  assert.equal(summary.hasMore, true);
  assert.equal('items' in summary || 'nextAfter' in summary || 'nextAfter' in summary.deletions, false);
  for (const value of [f.database, f.ownerId, observed, unobserved, ordinary, deletion, sha256, path, provider(observed).r2Version]) {
    assert.ok(!output.includes(value), 'Aggregate output exposed private material.');
  }
  assert.deepEqual(readFileSync(f.database), main);
  assert.deepEqual(readFileSync(f.database + '-wal'), wal);
});

test('pins promoted-stage identity and stages with no or inconsistent promotion never enter the worklist', t => {
  const f = fixture(t);
  const imported = importStage(f, 'initial-private-project');
  const unpromoted = importStage(f, 'separate-private-stage', false);
  retire(f, imported.projectId);
  const report = f.report({ includeMetadata: true });
  assert.equal(report.items.length, 1);
  const row = report.items[0];
  assert.equal(row.object.objectId, imported.uploadId);
  assert.notEqual(row.object.objectId, unpromoted.uploadId);
  assert.equal(row.object.uploadExpiresAt, 0);
  const stage = f.db.prepare('SELECT manifest, manifest_digest FROM latex_private_creation_stages WHERE id = ?').get(imported.reservation.stageId);
  assert.deepEqual(row.source, { kind: 'promoted-stage', stageId: imported.reservation.stageId, creationOperationId: 'initial-private-project',
    stageExpiresAt: Date.parse(imported.reservation.expiresAt), channel: 'browser', manifestDigest: stage.manifest_digest, path });
  f.db.prepare('UPDATE latex_private_creation_stages SET manifest_digest = ? WHERE id = ?')
    .run('1'.repeat(64), imported.reservation.stageId);
  assert.deepEqual(f.report({ includeMetadata: true }).conflicts, { detachedAlias: 1 });
  const mismatchedManifest = stage.manifest.replace(path, 'figures/unrelated.png');
  f.db.prepare('UPDATE latex_private_creation_stages SET manifest = ?, manifest_digest = ? WHERE id = ?')
    .run(mismatchedManifest, hash(mismatchedManifest), imported.reservation.stageId);
  assert.deepEqual(f.report({ includeMetadata: true }).conflicts, { detachedAlias: 1 });
  f.db.prepare('UPDATE latex_private_creation_stages SET manifest = ?, manifest_digest = ?, expires_at = expires_at + 1 WHERE id = ?')
    .run(stage.manifest, stage.manifest_digest, imported.reservation.stageId);
  assert.notEqual(f.report({ includeMetadata: true }).items[0].identitySha256, row.identitySha256);
  f.db.prepare('UPDATE latex_private_creation_parts SET r2_version = ? WHERE id = ?').run('conflicting-version', imported.uploadId);
  const unknown = f.report({ includeMetadata: true });
  assert.deepEqual(unknown.items, []);
  assert.deepEqual(unknown.conflicts, { detachedAlias: 1 });
  assert.equal(unknown.held.conflicting.declaredBytes, photo.bytes);
});

test('excludes surviving live, physical, restored working and reviewed roots', t => {
  const f = fixture(t);
  const initial = provision(f);
  const id = ordinaryObject(f, initial, 'private-asset-on-restore');
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, f.store.readSnapshot(f.actor.principal, initial).payload);
  addFiles(doc, { [path]: { kind: 'private-asset-v1', assetId: id, bytes: photo.bytes, sha256 } });
  function save(expectedRevision) {
    return f.store.commitSnapshot(f.actor.principal, { projectId: ordinary, operationId: 'save-' + expectedRevision,
      expectedRevision, payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
  }
  const saved = save(1);
  doc.getMap('files').get('main.tex').insert(0, '% later version\n');
  const later = save(2);
  assert.equal(f.store.deleteSnapshot(f.actor.principal, { projectId: ordinary, snapshotId: later.snapshotId }), true);
  const restored = f.store.loadRoomState(ordinary, { includeHead: true });
  assert.equal(restored.snapshotId, saved.snapshotId);
  assert.equal(restored.headRevision, 4);
  const working = new Y.Doc();
  t.after(() => working.destroy());
  Y.applyUpdate(working, restored.update);
  working.getMap('files').get('main.tex').insert(0, '% restored working draft\n');
  f.store.saveWorkingDraft(f.actor.principal, ordinary, restored, undefined, () => Y.encodeStateAsUpdate(working));
  assert.ok(f.store.loadRoomState(ordinary, { includeHead: true, includeWorkingDraft: true }).workingDigest);
  const recovered = f.db.prepare('SELECT * FROM latex_working_drafts WHERE project_id = ?').get(ordinary);
  const project = f.db.prepare('SELECT owner_id, revision FROM latex_projects WHERE id = ?').get(ordinary);
  const { deletionToken } = f.store.previewProjectDeletion(f.actor.principal, ordinary);
  f.store.deleteProject(f.actor.principal, { projectId: ordinary, expectedRevision: restored.headRevision,
    operationId: deletion, deletionToken });
  assert.equal(f.report({ includeMetadata: true }).items.length, 1);

  // Isolated corrupt-copy fixtures verify each root independently after removing the real project.
  f.db.exec('PRAGMA foreign_keys=OFF');
  const insertProject = f.db.prepare('INSERT INTO latex_projects(id, owner_id, revision) VALUES (?,?,?)');
  assert.throws(() => insertProject.run(ordinary, project.owner_id, project.revision), /cloud project identifier retired/u);
  f.db.exec('DROP TRIGGER latex_deleted_project_id_guard');
  insertProject.run(ordinary, project.owner_id, project.revision);
  assert.deepEqual(f.report({ includeMetadata: true }).conflicts, { liveProject: 1 });
  f.db.prepare('DELETE FROM latex_projects WHERE id = ?').run(ordinary);
  f.db.prepare('INSERT INTO latex_private_asset_snapshot_refs(project_id,snapshot_id,path,asset_id) VALUES (?,?,?,?)')
    .run('different-project', saved.snapshotId, path, id);
  assert.deepEqual(f.report({ includeMetadata: true }).conflicts, { saved: 1 });
  f.db.prepare('DELETE FROM latex_private_asset_snapshot_refs WHERE asset_id = ?').run(id);
  f.db.prepare(`INSERT INTO latex_working_drafts(project_id,owner_id,base_snapshot_id,digest,byte_length,payload) VALUES (?,?,?,?,?,?)`)
    .run(ordinary, recovered.owner_id, recovered.base_snapshot_id, recovered.digest, recovered.byte_length, recovered.payload);
  const heldDraft = f.report({ includeMetadata: true });
  assert.deepEqual(heldDraft.items, []);
  assert.deepEqual(heldDraft.conflicts, { working: 1 });
  f.db.prepare('DELETE FROM latex_working_drafts WHERE project_id = ?').run(ordinary);
  f.db.prepare(`INSERT INTO latex_ai_restored_citation_saves(project_id,logical_revision,snapshot_revision,snapshot_id,snapshot_digest,history_id)
    VALUES (?,?,?,?,?,?)`).run(ordinary, 4, 2, saved.snapshotId, saved.digest, restored.historyId);
  const heldReview = f.report({ includeMetadata: true });
  assert.deepEqual(heldReview.items, []);
  assert.deepEqual(heldReview.conflicts, { review: 1 });
});

test('reports bounded fallback coverage as incomplete, separate from conflicting deletion evidence', t => {
  const f = fixture(t);
  seedOrdinaryRetirement(f);
  f.db.exec('PRAGMA foreign_keys=OFF');
  f.db.exec(`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<4097)
    INSERT INTO latex_private_asset_snapshot_refs(project_id,snapshot_id,path,asset_id)
    SELECT 'different-project','save-' || n,'a.png','other-asset-' || n FROM series`);
  const bounded = f.report({ includeMetadata: true });
  assert.deepEqual(bounded.held.incomplete, { objects: 2, declaredBytes: 4096, unknownBytes: 0 });
  assert.equal(bounded.held.conflicting.objects, 0);
  assert.deepEqual(bounded.items, []);
  f.db.exec('CREATE INDEX fixture_private_assets_reverse ON latex_private_asset_snapshot_refs(asset_id)');
  assert.equal(f.report({ includeMetadata: true }).items.length, 2);
  f.db.exec('UPDATE latex_deleted_projects SET revision=revision+1');
  const conflicting = f.report({ includeMetadata: true });
  assert.deepEqual(conflicting.items, []);
  assert.deepEqual(conflicting.conflicts, { 'deletion-or-object-identity': 2 });
  assert.equal(conflicting.held.incomplete.objects, 0);
  assert.equal(conflicting.deletions.conflicting, 1);
});

test('never includes legacy unknowns and leaves a stopped old copy and an incomplete WAL copy unchanged', t => {
  const database = withDirectory(t);
  const legacy = new DatabaseSync(database);
  legacy.exec(`CREATE TABLE latex_deleted_projects(project_id TEXT PRIMARY KEY, owner_id TEXT, revision INTEGER, operation_id TEXT);
    INSERT INTO latex_deleted_projects VALUES ('legacy-sensitive-record','old-owner',3,'old-deletion');`);
  legacy.close();
  const before = readFileSync(database);
  const report = latexAccountPrivateReclamationReport(database, { now, includeMetadata: true });
  assert.equal(report.mode, 'standalone');
  assert.equal(report.state, 'journal-unavailable');
  assert.deepEqual(report.items, []);
  assert.deepEqual(report.deletions, { state: 'journal-unavailable', scanned: 1, covered: 0, legacyUnknown: 1, conflicting: 0,
    hasMore: false, nextAfter: null });
  assert.equal(existsSync(database + '-wal'), false);
  assert.equal(existsSync(database + '-shm'), false);
  assert.deepEqual(readFileSync(database), before);
  const f = fixture(t);
  seedOrdinaryRetirement(f);
  const missingShm = f.database + '.copy';
  copyFileSync(f.database, missingShm);
  copyFileSync(f.database + '-wal', missingShm + '-wal');
  const output = spawnSync(process.execPath, ['--no-warnings', cli, '--database', missingShm], { encoding: 'utf8' });
  assert.equal(output.status, 1);
  assert.deepEqual(JSON.parse(output.stderr), { error: 'storage-report-journal-unavailable' });
  assert.equal(existsSync(missingShm + '-shm'), false);
});

test('keeps the reader pinned while a later WAL commit changes deletion provenance', t => {
  const f = fixture(t);
  seedOrdinaryRetirement(f);
  const query = `SELECT revision FROM latex_deleted_projects WHERE project_id = '${ordinary}'`;
  const view = readLatexAccountReportDatabase(f.database, reader => {
    const first = reader.prepare(query).get().revision;
    f.db.prepare('UPDATE latex_deleted_projects SET revision = 2 WHERE project_id = ?').run(ordinary);
    return { first, stillPinned: reader.prepare(query).get().revision };
  });
  assert.deepEqual(view.value, { first: 1, stillPinned: 1 });
  assert.equal(f.report({ includeMetadata: true }).items.length, 0);
});

const namespace = hash('isolated provider namespace');
const afterLease = () => now() + 86_400_000;
const verifiedOriginal = async () => ({ status: 'verified' });
const exactBoundary = ({ object }) => ({
  namespaceSha256: namespace,
  writerSha256: hash('isolated exclusive writer and restore window'),
  backupSha256: hash('isolated authenticated restore catalog'),
  original: object.state === 'pending-observed' ? provider(object.objectId) : null,
});

async function exactMarker(subject) {
  return {
    status: 'verified', key: subject.object.key, retirementSha256: await privateRetirementMarkerDigest(subject),
    marker: { bytes: 0, sha256: hash(''), r2Version: 'fixture:marker-version', etag: 'd41d8cd98f00b204e9800998ecf8427e' },
  };
}

function settlementRequest(f, objectId) {
  const { identitySha256 } = f.report({ includeMetadata: true }).items.find(item => item.object.objectId === objectId);
  return { objectId, identitySha256, attemptId: 'exact-fixture-attempt' };
}

function quotaObjects(f, retirementReceiptNamespace) {
  const reader = prepareLatexQuotaObjects(f.db, { now: afterLease, retirementReceiptNamespace });
  f.db.exec('BEGIN');
  try { return reader.read(f.ownerId); }
  finally { f.db.exec('ROLLBACK'); }
}

test('releases only proven private bytes for one namespace and preserves rollback and promoted aliases', async t => {
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace });
  const { observed, unobserved } = seedOrdinaryRetirement(f);
  const staged = importStage(f, 'delivered-by-private-import');
  retire(f, staged.projectId, 1, 'retire-promoted-import');
  const baseline = quotaObjects(f, namespace);
  assert.equal(baseline.pendingReleaseBytes, photo.bytes * 3);
  assert.equal(f.store.readProjectQuota(f.actor.principal).pendingReleaseBytes, baseline.pendingReleaseBytes);
  const markers = [];
  const settle = preparePrivateRetirementSettlement(f.db, {
    namespaceSha256: namespace, now: afterLease, verifyBoundary: exactBoundary, observeOriginal: verifiedOriginal,
    async writeMarker(subject, providerNamespace) {
      assert.equal(providerNamespace, namespace);
      assert.ok(subject.approved && subject.writerBarrierVerified && subject.backupCoverageCleared);
      markers.push(subject.object.objectId);
      return exactMarker(subject);
    },
  });
  const ordinaryRequest = settlementRequest(f, observed);
  const first = await settle(ordinaryRequest);
  assert.deepEqual(first, { status: 'settled', releasedBytes: photo.bytes, markerVersion: 'fixture:marker-version',
    confirmedAt: afterLease(), replayed: false });
  assert.deepEqual(await settle(ordinaryRequest), { ...first, replayed: true });
  assert.deepEqual(await settle({ ...ordinaryRequest, attemptId: 'another-attempt' }),
    { status: 'held', reason: 'different-retirement-receipt' });
  const otherNamespace = hash('another provider namespace');
  const other = preparePrivateRetirementSettlement(f.db, {
    namespaceSha256: otherNamespace, now: afterLease, verifyBoundary: exactBoundary,
    async writeMarker() { assert.fail('another namespace cannot replay or reuse the first marker'); },
  });
  assert.deepEqual(await other(ordinaryRequest), { status: 'held', reason: 'different-retirement-receipt' });
  assert.deepEqual(await other(settlementRequest(f, unobserved)), { status: 'held', reason: 'writer-or-backup-boundary-unverified' });
  const promotedRequest = settlementRequest(f, staged.uploadId);
  assert.equal((await settle(promotedRequest)).status, 'settled');
  const settledUsage = quotaObjects(f, namespace);
  assert.equal(settledUsage.pendingReleaseBytes, photo.bytes);
  assert.equal(settledUsage.totalBytes, baseline.totalBytes - 2 * photo.bytes);
  assert.notEqual(settledUsage.ledgerDigest, baseline.ledgerDigest);
  const historyOnlyReader = prepareLatexQuotaObjects({
    get isTransaction() { return f.db.isTransaction; },
    prepare(sql) {
      if (sql.includes('FROM latex_private_asset_retirement_receipts WHERE object_id = ?') ||
          sql.includes('FROM latex_private_upload_release_claims AS claim')) {
        return { get: () => assert.fail('Retained history should load its proofs in the owner scan.') };
      }
      return f.db.prepare(sql);
    },
  }, { now: afterLease, retirementReceiptNamespace: namespace });
  f.db.exec('BEGIN');
  try { assert.deepEqual(historyOnlyReader.read(f.ownerId), settledUsage); }
  finally { f.db.exec('ROLLBACK'); }
  assert.deepEqual(quotaObjects(f), baseline);
  assert.deepEqual(quotaObjects(f, otherNamespace), baseline);
  assert.deepEqual(markers, [observed, staged.uploadId]);
  assert.deepEqual(f.db.prepare('SELECT state FROM latex_private_asset_retirements WHERE object_id = ?').get(unobserved).state,
    'pending-unobserved');
  assert.equal(f.report().held.awaitingEvidence.objects, 3);
  assert.equal(f.store.readProjectQuota(f.actor.principal).pendingReleaseBytes, photo.bytes);
  f.close();

  const reopened = openLatexCloudStore(f.database, { now: afterLease, privateAssetAuthority: f.privateAssetAuthority,
    quotaUsagePilot: { accountIds: [f.ownerId], enforce: true, retirementReceiptNamespace: namespace } });
  t.after(() => reopened.close());
  const rollback = openLatexCloudStore(f.database, { now: afterLease, quotaUsagePilot: { accountIds: [f.ownerId] } });
  t.after(() => rollback.close());
  const dbAfterRestart = new DatabaseSync(f.database);
  t.after(() => dbAfterRestart.close());
  const settleAfterRestart = preparePrivateRetirementSettlement(dbAfterRestart, {
    namespaceSha256: namespace, now: afterLease, verifyBoundary: () => null,
    async writeMarker() { assert.fail('a durable replay cannot write another marker'); },
  });
  assert.deepEqual(await settleAfterRestart(ordinaryRequest), { ...first, replayed: true });
  assert.equal(reopened.readProjectQuota(f.actor.principal).pendingReleaseBytes, photo.bytes);
  assert.equal(rollback.readProjectQuota(f.actor.principal).pendingReleaseBytes, baseline.pendingReleaseBytes);
});

test('keeps quota charged during a live lease, unresolved write, changed backup boundary or unverified marker', async t => {
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace });
  const head = provision(f);
  const objectId = ordinaryObject(f, head, 'last-inflight-upload', { confirmed: false });
  const { writeReceipt } = f.store.privateAssets.uploadDecision(f.actor.principal, f.actor.sessionDigest,
    { action: 'begin-upload', uploadId: objectId, bytes: photo.bytes });
  retire(f);
  const request = settlementRequest(f, objectId);
  let clock = now();
  let boundary;
  let write = async () => assert.fail('provider invoked before the local barrier qualified');
  const settle = preparePrivateRetirementSettlement(f.db, {
    namespaceSha256: namespace, now: () => clock, verifyBoundary: item => boundary?.(item), observeOriginal: verifiedOriginal,
    writeMarker: subject => write(subject),
  });
  assert.deepEqual(await settle(request), { status: 'held', reason: 'reservation-still-valid' });
  clock = afterLease();
  assert.deepEqual(await settle(request), { status: 'held', reason: 'write-coverage-incomplete' });
  f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt, outcome: 'not-started' });
  assert.deepEqual(await settle(request), { status: 'held', reason: 'writer-or-backup-boundary-unverified' });
  boundary = exactBoundary;
  write = async subject => {
    const acknowledged = await exactMarker(subject);
    return { ...acknowledged, marker: { ...acknowledged.marker, bytes: 1 } };
  };
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  write = async subject => {
    const acknowledged = await exactMarker(subject);
    boundary = item => ({ ...exactBoundary(item), backupSha256: hash('different archive catalog') });
    return acknowledged;
  };
  assert.deepEqual(await settle(request), { status: 'held', reason: 'writer-or-backup-boundary-changed' });
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_asset_retirement_receipts').get().count, 0);
  write = exactMarker;
  assert.equal((await settle(request)).status, 'settled');
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, 0);
});

test('a confirmed retry can retire after its separately proven short input settles', async t => {
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace });
  const head = provision(f);
  const objectId = ordinaryObject(f, head, 'input-cut-then-confirmed', { confirmed: false });
  const pending = ordinaryObject(f, head, 'unknown-provider-result', { confirmed: false });
  const decision = input => f.store.privateAssets.uploadDecision(f.actor.principal, f.actor.sessionDigest, input);
  const begin = uploadId => decision({ action: 'begin-upload', uploadId, bytes: photo.bytes }).writeReceipt;
  const first = begin(objectId);
  const retry = begin(objectId);
  begin(pending);
  assert.equal(f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt: retry, outcome: 'settled' }), true);
  confirm(decision, objectId);
  retire(f);
  const marks = [];
  const settle = preparePrivateRetirementSettlement(f.db, {
    namespaceSha256: namespace, now: afterLease, verifyBoundary: exactBoundary, observeOriginal: verifiedOriginal,
    async writeMarker(subject) { marks.push(subject.object.objectId); return exactMarker(subject); },
  });
  const before = quotaObjects(f, namespace);
  const confirmedRequest = settlementRequest(f, objectId);
  const stillHeld = { status: 'held', reason: 'write-coverage-incomplete' };
  assert.deepEqual(await settle(confirmedRequest), stillHeld);
  assert.equal(f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt: first,
    outcome: 'input-incomplete', inputBytes: photo.bytes }), false);
  assert.deepEqual(await settle(confirmedRequest), stillHeld);

  const cut = { uploadId: objectId, writeReceipt: first, outcome: 'input-incomplete', inputBytes: photo.bytes - 1 };
  assert.equal(f.store.finishPrivateAssetWrite(cut), true);
  assert.equal(f.store.finishPrivateAssetWrite(cut), true);
  assert.equal(f.db.prepare('SELECT settled_count FROM latex_private_asset_write_tracking WHERE object_id = ?')
    .get(objectId).settled_count, 1);
  assert.deepEqual(quotaObjects(f, namespace), before);
  assert.equal((await settle(confirmedRequest)).releasedBytes, photo.bytes);
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, before.pendingReleaseBytes - photo.bytes);
  assert.deepEqual(await settle(settlementRequest(f, pending)), stillHeld);
  assert.deepEqual(marks, [objectId]);
});

test('expired reservation inventory is opt-in and withholds old schemas without changing SQLite', t => {
  const f = fixture(t);
  const head = provision(f);
  ordinaryObject(f, head, 'expired-reservation-old-schema', { confirmed: false });
  importStage(f, 'expired-stage-old-schema', false);
  const before = readFileSync(f.database);
  const wal = readFileSync(f.database + '-wal');
  assert.equal(f.report().expiredReservations, undefined);
  const options = { includeExpiredReservations: true, now: () => now() + 15 * 60_000 };
  const { uploads, detachedStages, confirmedAttachments } = f.report(options).expiredReservations;
  assert.equal(uploads.state, 'unavailable');
  assert.equal(detachedStages.state, 'unavailable');
  assert.equal(confirmedAttachments.state, 'unavailable');
  assert.equal(uploads.scanned, 0);
  assert.equal(detachedStages.scanned, 0);
  assert.equal(confirmedAttachments.scanned, 0);
  assert.deepEqual(readFileSync(f.database), before);
  assert.deepEqual(readFileSync(f.database + '-wal'), wal);
  assert.equal(f.db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name='latex_unconfirmed_asset_expiry'").get().count, 0);
  f.close();
  const stopped = readFileSync(f.database);
  assert.equal(f.report(options).mode, 'standalone');
  assert.deepEqual(readFileSync(f.database), stopped);
  assert.equal(existsSync(f.database + '-wal') || existsSync(f.database + '-shm'), false);
});

test('returns a confirmed attachment only after its last physical saved source is released and its upload base is obsolete', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  indexExpiredReservations(f.db);
  const base = provision(f);
  const objectId = ordinaryObject(f, base, 'confirmed-then-pruned');
  const reference = { kind: 'private-asset-v1', assetId: objectId, bytes: photo.bytes, sha256 };
  const withAttachment = saveEditedProject(f, base, 'save-confirmed-attachment', files => files.set(path, reference));
  const promoted = importStage(f, 'promoted-confirmed-attachment');
  const expiry = now() + 15 * 60_000;
  const options = { includeExpiredReservations: true, includeMetadata: true };
  const read = () => f.report(options).expiredReservations.confirmedAttachments;
  at = expiry - 1;
  assert.equal(read().scanned, 0);
  at = expiry;
  const currentRoot = read();
  assert.equal(currentRoot.scanned, 1);
  assert.equal(currentRoot.held.referenced, 1);
  assert.equal(currentRoot.candidateBytes, 0);
  assert.deepEqual(currentRoot.items, []);

  const withoutAttachment = saveEditedProject(f, withAttachment, 'remove-confirmed-attachment', files => files.delete(path));
  const stillAttachable = ordinaryObject(f, withoutAttachment, 'confirmed-on-current-base');
  at += 15 * 60_000;
  const historicalRoot = read();
  assert.equal(historicalRoot.scanned, 2);
  assert.equal(historicalRoot.held.referenced, 1);
  assert.equal(historicalRoot.held.attachable, 1);
  assert.equal(historicalRoot.candidateBytes, 0);
  assert.deepEqual(historicalRoot.items, []);
  f.store.releaseHistoricalSnapshot(f.actor.principal, withAttachment);
  assert.equal(f.db.prepare(`SELECT count(*) AS count FROM latex_private_asset_snapshot_refs
    WHERE snapshot_id=? AND asset_id=?`).get(withAttachment.snapshotId, objectId).count, 1);
  const report = read();
  assert.equal(report.held.attachable, 1);
  assert.equal(report.held.referenced, 0);
  assert.equal(report.held.awaitingEvidence, 1);
  assert.equal(report.declaredBytes, 2 * photo.bytes);
  assert.equal(report.candidateBytes, photo.bytes);
  assert.equal(report.items.length, 1);
  const [item] = report.items;
  assert.equal(item.source.kind, 'obsolete-project-attachment');
  assert.equal(item.source.projectId, ordinary);
  assert.equal(item.source.ownerId, f.ownerId);
  assert.equal(item.source.baseSnapshotId, base.snapshotId);
  assert.equal(item.source.baseRevision, 1);
  assert.equal(item.source.expiresAt, expiry);
  const { writer, ...object } = item.objects[0];
  assert.deepEqual(object, { objectId, ...provider(objectId), path });
  assert.equal(writer.registration, 'matching');
  assert.match(item.identitySha256, /^[a-f0-9]{64}$/u);
  assert.equal(item.disposition, 'held');
  assert.equal(item.reason, 'attachment-reclamation-evidence-required');
  for (const excluded of [stillAttachable, promoted.uploadId]) assert.ok(!report.items.some(entry => entry.objects[0].objectId === excluded));
  assert.deepEqual(read().items, report.items);
  const closeExpiredUpload = preparePrivateUploadClosure(f.db, { now: () => at });
  assert.deepEqual(closeExpiredUpload({ objectId, identitySha256: item.identitySha256 }),
    { status: 'held', reason: 'expired-upload-unproven' });
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_upload_closures WHERE object_id=?').get(objectId).count, 0);
});

test('keeps confirmed attachments rooted in a stale working draft and holds an unindexed draft as incomplete', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  indexExpiredReservations(f.db);
  const base = provision(f);
  const operationId = 'confirmed-working-root';
  const objectId = ordinaryObject(f, base, operationId);
  const saved = saveEditedProject(f, base, 'save-working-source', files => {
    files.set(path, { kind: 'private-asset-v1', assetId: objectId, bytes: photo.bytes, sha256 });
  });
  const draft = new Y.Doc();
  t.after(() => draft.destroy());
  Y.applyUpdate(draft, f.store.readSnapshot(f.actor.principal, saved).payload);
  draft.getMap('files').get('main.tex').insert(0, '% Working review source.\n');
  f.store.saveWorkingDraft(f.actor.principal, ordinary, { headRevision: saved.revision, snapshotId: saved.snapshotId },
    undefined, () => Y.encodeStateAsUpdate(draft));
  assert.equal(f.store.deleteSnapshot(f.actor.principal, saved), true);
  assert.ok(f.store.loadRoomState(ordinary, { includeHead: true, includeWorkingDraft: true }).olderWorkingDraft);
  at += 15 * 60_000;
  const read = () => f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.confirmedAttachments;
  const close = prepareConfirmedPrivateAttachmentClosure(f.db, { now: () => at });
  const request = confirmedAttachmentRequest(f, base, objectId, operationId);
  const referenced = read();
  assert.equal(referenced.held.referenced, 1);
  assert.deepEqual(referenced.items, []);
  assert.deepEqual(close(request), { status: 'held', reason: 'confirmed-attachment-unproven' });

  f.db.prepare('DELETE FROM latex_working_draft_asset_index WHERE project_id=?').run(ordinary);
  const incomplete = read();
  assert.equal(incomplete.held.incomplete, 1);
  assert.deepEqual(incomplete.items, []);
  assert.deepEqual(close(request), { status: 'held', reason: 'confirmed-attachment-unproven' });
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_upload_closures').get().count, 0);
});

test('paginates confirmed attachments at a fixed expiry cutoff and redacts their CLI metadata by default', t => {
  const expiryWindow = 15 * 60_000;
  let at = Date.now() - 86_400_000;
  const expiry = at + expiryWindow;
  const f = fixture(t, { clock: () => at });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const first = ordinaryObject(f, head, 'first-confirmed-page');
  const second = ordinaryObject(f, head, 'second-confirmed-page');
  at++;
  const later = ordinaryObject(f, head, 'later-confirmed-page');
  saveEditedProject(f, head, 'advance-past-confirmed-upload-base', files => files.get('main.tex').insert(0, '% New base.\n'));
  const options = { includeExpiredReservations: true, includeMetadata: true, limit: 1 };
  at = expiry;
  const main = readFileSync(f.database);
  const wal = readFileSync(f.database + '-wal');
  const firstPage = f.report(options).expiredReservations;
  const { confirmedAttachments: page } = firstPage;
  assert.equal(page.hasMore, true);
  assert.ok(page.nextAfter);
  const cursor = { afterConfirmedAttachment: page.nextAfter };
  at++;
  const nextPage = f.report({ ...options, ...cursor }).expiredReservations;
  const next = nextPage.confirmedAttachments;
  assert.equal(nextPage.cutoff, firstPage.cutoff);
  assert.equal(next.hasMore, false);
  assert.equal(next.nextAfter, null);
  assert.deepEqual([page, next].map(lane => lane.items[0].objects[0].objectId), [first, second].sort());
  assert.ok(f.report({ ...options, limit: 3 }).expiredReservations.confirmedAttachments.items
    .some(item => item.objects[0].objectId === later));
  assert.throws(() => f.report(cursor), { code: 'private-reclamation-report-input' });
  assert.throws(() => f.report({ ...options, afterExpiredStage: page.nextAfter }), { code: 'private-reclamation-report-input' });

  const command = [cli, '--database', f.database, '--include-expired-reservations', '--limit', '1', '--after-confirmed-attachment', page.nextAfter];
  const output = execFileSync(process.execPath, command, { encoding: 'utf8' });
  const redacted = JSON.parse(output).expiredReservations.confirmedAttachments;
  assert.equal(redacted.held.awaitingEvidence, 1);
  assert.equal(redacted.candidateBytes, photo.bytes);
  assert.equal('nextAfter' in redacted || 'items' in redacted, false);
  for (const value of [ordinary, path, sha256, f.ownerId, first, second, later, provider(first).r2Version]) assert.ok(!output.includes(value), value);
  const cliPage = JSON.parse(execFileSync(process.execPath, [...command, '--include-metadata'], { encoding: 'utf8' }))
    .expiredReservations.confirmedAttachments;
  assert.deepEqual(cliPage.items, next.items);
  assert.deepEqual(readFileSync(f.database), main);
  assert.deepEqual(readFileSync(f.database + '-wal'), wal);
  f.db.exec('DROP INDEX latex_confirmed_asset_expiry');
  const missingIndex = f.report(options).expiredReservations;
  assert.equal(missingIndex.confirmedAttachments.state, 'unavailable');
  assert.deepEqual(missingIndex.confirmedAttachments.items, []);
  assert.equal(missingIndex.uploads.state, 'read');
});

test('expired pages are held, exact at cutoff, redacted by default and stable across tied expiry cursors', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const first = ordinaryObject(f, head, 'first-expired-reservation', { confirmed: false });
  const second = ordinaryObject(f, head, 'second-expired-reservation', { confirmed: false });
  const confirmed = ordinaryObject(f, head, 'confirmed-same-expiry');
  const ordinaryPending = f.store.privateAssets.uploadDecision(f.actor.principal, f.actor.sessionDigest,
    { action: 'begin-upload', uploadId: first, bytes: photo.bytes });
  const one = importStage(f, 'first-expired-stage', false);
  const two = importStage(f, 'second-expired-stage', false);
  const promoted = importStage(f, 'promoted-same-expiry');
  at++;
  const later = ordinaryObject(f, head, 'later-expiring-reservation', { confirmed: false });
  const lateStage = importStage(f, 'later-expiring-stage', false);
  const expiry = now() + 15 * 60_000;
  const options = { includeExpiredReservations: true };
  at = expiry - 1;
  const premature = f.report(options).expiredReservations;
  assert.equal(premature.uploads.state, 'read');
  assert.equal(premature.detachedStages.state, 'read');
  assert.equal(premature.uploads.scanned, 0);
  assert.equal(premature.detachedStages.scanned, 0);

  at = expiry;
  const before = readFileSync(f.database);
  const wal = readFileSync(f.database + '-wal');
  const publicPage = f.report(options).expiredReservations;
  const json = JSON.stringify(publicPage);
  for (const value of [ordinary, f.ownerId, first, second, confirmed, path, sha256, promoted.projectId, one.reservation.stageId,
    two.reservation.stageId, ordinaryPending.writeReceipt, 'staged/', 'nextAfter']) assert.ok(!json.includes(value), value);
  assert.deepEqual(publicPage.uploads.held, { awaitingEvidence: 2, conflicting: 0, incomplete: 0 });
  assert.equal(publicPage.detachedStages.held.awaitingEvidence, 2);
  assert.equal(publicPage.uploads.declaredBytes, photo.bytes * 2);
  assert.equal(publicPage.uploads.writerObservations.objectsWithUnresolvedAttempts, 1);
  const firstPage = f.report({ ...options, limit: 1, includeMetadata: true }).expiredReservations;
  assert.equal(firstPage.uploads.hasMore, true);
  assert.equal(firstPage.detachedStages.hasMore, true);
  at++;
  const cursors = { afterExpiredUpload: firstPage.uploads.nextAfter, afterExpiredStage: firstPage.detachedStages.nextAfter };
  const nextPage = f.report({ ...options, ...cursors, limit: 1, includeMetadata: true }).expiredReservations;
  assert.equal(nextPage.cutoff, firstPage.cutoff);
  assert.equal(nextPage.uploads.hasMore, false);
  assert.equal(nextPage.detachedStages.hasMore, false);
  assert.deepEqual([firstPage, nextPage].map(page => page.uploads.items[0].objects[0].objectId), [first, second].sort());
  assert.deepEqual([firstPage, nextPage].map(page => page.detachedStages.items[0].source.stageId),
    [one.reservation.stageId, two.reservation.stageId].sort());
  for (const page of [firstPage, nextPage]) {
    for (const [lane, sourceKind] of [[page.uploads, 'expired-project-upload'], [page.detachedStages, 'expired-detached-stage']]) {
      const [item] = lane.items;
      assert.equal(item.disposition, 'held');
      assert.equal(item.source.kind, sourceKind);
      assert.match(item.identitySha256, /^[a-f0-9]{64}$/u);
      assert.equal(item.objects[0].writer.registration, 'matching');
      assert.ok(!JSON.stringify(item).includes(ordinaryPending.writeReceipt));
      assert.ok(!JSON.stringify(item).includes(f.actor.sessionDigest));
    }
  }
  const renewed = f.report({ ...options, includeMetadata: true }).expiredReservations;
  assert.ok(renewed.uploads.items.some(item => item.objects[0].objectId === later));
  assert.ok(renewed.detachedStages.items.some(item => item.source.stageId === lateStage.reservation.stageId));
  assert.throws(() => f.report({ ...options, afterExpiredUpload: cursors.afterExpiredStage }), { code: 'private-reclamation-report-input' });
  assert.throws(() => f.report(cursors), { code: 'private-reclamation-report-input' });
  assert.deepEqual(readFileSync(f.database), before);
  assert.deepEqual(readFileSync(f.database + '-wal'), wal);
});

test('requires a matching seek and complete stage manifests before returning held object metadata', t => {
  const f = fixture(t);
  indexExpiredReservations(f.db);
  const head = provision(f);
  const asset = ordinaryObject(f, head, 'expiring-unconfirmed-current', { confirmed: false });
  const stage = importStage(f, 'stage-manifest-hold', false);
  const options = { includeExpiredReservations: true, includeMetadata: true, now: () => now() + 15 * 60_000 };
  f.db.exec(`DROP INDEX latex_unconfirmed_asset_expiry;
    CREATE INDEX latex_unconfirmed_asset_expiry ON latex_private_assets(expires_at, id)
    WHERE r2_version IS NULL AND etag IS NULL AND bytes = 7;`);
  let result = f.report(options).expiredReservations;
  assert.equal(result.uploads.state, 'unavailable');
  assert.equal(result.detachedStages.items[0].source.stageId, stage.reservation.stageId);
  f.db.exec(`DROP INDEX latex_unconfirmed_asset_expiry;
    CREATE INDEX latex_unconfirmed_asset_expiry ON latex_private_assets(expires_at, id)
    WHERE r2_version IS NULL AND etag IS NULL;`);
  f.db.prepare('UPDATE latex_private_creation_stages SET manifest_digest=? WHERE id=?').run(hash('wrong-manifest'), stage.reservation.stageId);
  result = f.report(options).expiredReservations;
  assert.equal(result.uploads.items[0].objects[0].objectId, asset);
  assert.equal(result.uploads.writerObservations.state, 'unavailable');
  assert.equal(result.detachedStages.held.conflicting, 1);
  assert.deepEqual(result.detachedStages.items, []);
  f.db.exec('DROP INDEX latex_working_refs_by_asset');
  result = f.report(options).expiredReservations;
  assert.equal(result.uploads.state, 'unavailable');
  assert.equal(result.detachedStages.state, 'unavailable');
});

test('the expired report leaves the deleted-project page unchanged and withholds conflicting writer identity', t => {
  const clock = () => now() - 86_400_000;
  const f = fixture(t, { trackWrites: true, clock });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const asset = ordinaryObject(f, head, 'unconfirmed-conflicting-registration', { confirmed: false });
  const promoted = importStage(f, 'promoted-project-with-original-journal');
  retire(f, promoted.projectId);
  f.db.prepare('UPDATE latex_private_asset_write_tracking SET sha256 = ? WHERE object_id = ?').run(hash('different-writer-identity'), asset);
  const report = options => f.report({ ...options, now });
  const expected = report({ includeMetadata: true });
  const { expiredReservations, ...existing } = report({ includeExpiredReservations: true, includeMetadata: true });
  assert.deepEqual(existing, expected);
  assert.equal(expected.items[0].object.objectId, promoted.uploadId);
  assert.equal(expiredReservations.uploads.held.conflicting, 1);
  assert.equal(expiredReservations.uploads.writerObservations.conflictingRegistration, 1);
  assert.deepEqual(expiredReservations.uploads.items, []);
  assert.equal(expiredReservations.detachedStages.scanned, 0);
});

test('the expiry CLI opts in and redacts the object and cursor unless metadata was requested', t => {
  const startedAt = Date.now() - 86_400_000;
  const f = fixture(t, { clock: () => startedAt });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const asset = ordinaryObject(f, head, 'unconfirmed-expiring-cli', { confirmed: false });
  const stage = importStage(f, 'detached-expiring-cli', false);
  const args = [cli, '--database', f.database, '--include-expired-reservations'];
  const redacted = execFileSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(JSON.parse(redacted).expiredReservations.uploads.held.awaitingEvidence, 1);
  for (const value of [asset, stage.reservation.stageId, stage.uploadId, path, 'nextAfter']) assert.ok(!redacted.includes(value), value);
  const admin = JSON.parse(execFileSync(process.execPath, [...args, '--include-metadata'], { encoding: 'utf8' })).expiredReservations;
  assert.equal(admin.uploads.items[0].objects[0].objectId, asset);
  assert.equal(admin.detachedStages.items[0].source.stageId, stage.reservation.stageId);
});

test('closes only the exact expired ordinary reservation and keeps its in-flight write and charge', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const { principal, sessionDigest } = f.actor;
  const operationId = 'close-expired-ordinary';
  const reserve = () => f.store.privateAssets.reserveUpload(principal, sessionDigest, head.projectId, head.revision, operationId,
    { path, byteLength: photo.bytes, sha256, snapshotId: head.snapshotId });
  const { uploadId, expiresAt } = reserve();
  const expiry = Date.parse(expiresAt);
  at = expiry - 1;
  const decide = action => f.store.privateAssets.uploadDecision(principal, sessionDigest, { uploadId, ...action });
  const { writeReceipt } = decide({ action: 'begin-upload', bytes: photo.bytes });
  const { intent } = decide({ action: 'authorize-confirm' });
  const apparent = f.report({ includeExpiredReservations: true, includeMetadata: true, now: () => expiry });
  const { identitySha256 } = apparent.expiredReservations.uploads.items[0];
  const request = { objectId: uploadId, identitySha256 };
  const close = preparePrivateUploadClosure(f.db, { now: () => at });
  assert.deepEqual(close(request), { status: 'held', reason: 'expired-upload-unproven' });

  at = expiry;
  assert.deepEqual(close({ ...request, identitySha256: hash('a different report') }),
    { status: 'held', reason: 'expired-upload-unproven' });
  const beforeCharge = quotaObjects(f).totalBytes;
  const result = close(request);
  assert.deepEqual(result, { status: 'closed', ...request, closedAt: expiry, replayed: false });
  assert.equal(f.report({ includeExpiredReservations: true }).expiredReservations.uploads.writerObservations.unresolvedAttemptsAtLeast, 1);
  assert.equal(quotaObjects(f).totalBytes, beforeCharge);

  at = expiry - 1;
  assert.deepEqual(close(request), { ...result, replayed: true });
  assert.deepEqual(close({ ...request, identitySha256: hash('different closure replay') }),
    { status: 'held', reason: 'different-closure-identity' });
  assert.throws(reserve, { code: 'private-asset-conflict' });
  assert.equal(decide({ action: 'begin-upload', bytes: photo.bytes }), null);
  assert.equal(decide({ action: 'authorize-confirm' }), null);
  assert.equal(decide({ action: 'commit-upload', intent, observed: provider(uploadId) }), null);
  assert.throws(() => f.db.prepare('UPDATE latex_private_assets SET r2_version = ?, etag = ? WHERE id = ?')
    .run(provider(uploadId).r2Version, provider(uploadId).etag, uploadId), /private upload reservation closed/u);
  assert.throws(() => f.db.prepare('INSERT INTO latex_private_asset_write_attempts VALUES (?, ?, ?)')
    .run('A'.repeat(43), uploadId, at), /private upload reservation closed/u);
  assert.equal(f.db.prepare('SELECT r2_version FROM latex_private_assets WHERE id = ?').get(uploadId).r2_version, null);
  f.store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' });
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_asset_write_attempts WHERE object_id = ?').get(uploadId).count, 0);
  assert.equal(f.db.prepare('SELECT settled_count AS count FROM latex_private_asset_write_tracking WHERE object_id = ?').get(uploadId).count, 1);

  const neighboring = ordinaryObject(f, head, 'neighbor-valid-upload');
  assert.equal(f.db.prepare('SELECT r2_version FROM latex_private_assets WHERE id = ?').get(neighboring).r2_version,
    provider(neighboring).r2Version);
  const combinedCharge = quotaObjects(f).totalBytes;
  retire(f);
  assert.deepEqual(close(request), { ...result, replayed: true });
  assert.equal(f.db.prepare('SELECT state FROM latex_private_asset_retirements WHERE object_id = ?').get(uploadId).state, 'pending-unobserved');
  assert.equal(quotaObjects(f).totalBytes, combinedCharge);
});

test('requires known worklist coverage and a write registration before closing a reservation', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  const head = provision(f);
  const uploadId = ordinaryObject(f, head, 'unverified-closure', { confirmed: false });
  const close = preparePrivateUploadClosure(f.db, { now: () => at });
  at += 15 * 60_000;
  const request = { objectId: uploadId, identitySha256: hash('identity before indexing') };
  assert.deepEqual(close(request), { status: 'held', reason: 'expired-upload-unproven' });

  indexExpiredReservations(f.db);
  const report = f.report({ includeExpiredReservations: true, includeMetadata: true });
  const { identitySha256 } = report.expiredReservations.uploads.items[0];
  f.db.prepare('DELETE FROM latex_private_asset_write_tracking WHERE object_id = ?').run(uploadId);
  assert.deepEqual(close({ objectId: uploadId, identitySha256 }), { status: 'held', reason: 'write-registration-unproven' });
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_upload_closures').get().count, 0);
});

test('seals only an exact obsolete confirmed attachment after source and writer checks without releasing its charge', t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, clock: () => at });
  indexExpiredReservations(f.db);
  const base = provision(f);
  const operationId = 'seal-confirmed-ordinary';
  const objectId = ordinaryObject(f, base, operationId, { confirmed: false });
  const { principal, sessionDigest } = f.actor;
  const decide = input => f.store.privateAssets.uploadDecision(principal, sessionDigest, { uploadId: objectId, ...input });
  const { writeReceipt } = decide({ action: 'begin-upload', bytes: photo.bytes });
  assert.match(writeReceipt, /^[A-Za-z0-9_-]{43}$/u);
  confirm(decide, objectId);
  const close = prepareConfirmedPrivateAttachmentClosure(f.db, { now: () => at });
  const request = confirmedAttachmentRequest(f, base, objectId, operationId);
  at += 15 * 60_000 + 1;
  assert.deepEqual(close(request), { status: 'held', reason: 'confirmed-attachment-unproven' });

  const reference = { kind: 'private-asset-v1', assetId: objectId, bytes: photo.bytes, sha256 };
  const referenced = saveEditedProject(f, base, 'save-seal-source', files => files.set(path, reference));
  const head = saveEditedProject(f, referenced, 'remove-seal-source-reference', files => files.delete(path));
  assert.deepEqual(close(request), { status: 'held', reason: 'confirmed-attachment-unproven' });
  const read = () => f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.confirmedAttachments;
  const refRow = f.db.prepare('SELECT * FROM latex_private_asset_snapshot_refs WHERE snapshot_id=? AND asset_id=?');
  const savedRef = refRow.get(referenced.snapshotId, objectId);
  f.db.prepare('DELETE FROM latex_private_asset_snapshot_refs WHERE snapshot_id=? AND asset_id=?').run(referenced.snapshotId, objectId);
  assert.equal(read().items[0].identitySha256, request.identitySha256);
  assert.deepEqual(close(request), { status: 'held', reason: 'write-coverage-incomplete' });
  assert.equal(f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt, outcome: 'settled' }), true);
  assert.deepEqual(close(request), { status: 'held', reason: 'attachment-still-referenced' });
  f.db.prepare('INSERT INTO latex_private_asset_snapshot_refs (project_id,snapshot_id,path,asset_id) VALUES (?,?,?,?)')
    .run(savedRef.project_id, savedRef.snapshot_id, savedRef.path, savedRef.asset_id);
  f.store.releaseHistoricalSnapshot(principal, referenced);
  assert.equal(read().items[0].identitySha256, request.identitySha256);
  const setRegisteredBytes = f.db.prepare('UPDATE latex_private_asset_write_tracking SET bytes=? WHERE object_id=?');
  setRegisteredBytes.run(photo.bytes + 1, objectId);
  assert.deepEqual(close(request), { status: 'held', reason: 'write-registration-unproven' });
  setRegisteredBytes.run(photo.bytes, objectId);

  const beforeHead = f.store.readHead(principal, head);
  const setHeadDigest = f.db.prepare('UPDATE latex_snapshots SET digest=? WHERE id=?');
  setHeadDigest.run(hash('different saved bytes'), head.snapshotId);
  assert.deepEqual(close(request), { status: 'held', reason: 'attachment-source-unproven' });
  setHeadDigest.run(beforeHead.snapshot.digest, head.snapshotId);

  const setGeneration = f.db.prepare('UPDATE latex_private_assets SET r2_version=? WHERE id=?');
  setGeneration.run('fixture:different-provider-version', objectId);
  assert.notEqual(read().items[0].identitySha256, request.identitySha256);
  assert.deepEqual(close(request), { status: 'held', reason: 'confirmed-attachment-unproven' });
  setGeneration.run(provider(objectId).r2Version, objectId);

  const guard = f.db.prepare(`SELECT sql FROM sqlite_schema WHERE type='trigger'
    AND name='latex_private_upload_closed_write'`).get().sql;
  f.db.exec('DROP TRIGGER latex_private_upload_closed_write');
  assert.deepEqual(close(request), { status: 'held', reason: 'attachment-closure-guard-unverified' });
  f.db.exec(guard);
  const closures = f.db.prepare('SELECT count(*) AS count FROM latex_private_upload_closures WHERE object_id=?');
  assert.equal(closures.get(objectId).count, 0);

  const allocation = f.db.prepare('SELECT * FROM latex_private_assets WHERE id=?');
  const beforeAllocation = allocation.get(objectId);
  const beforeQuota = quotaObjects(f);
  const sealed = close(request);
  assert.deepEqual(sealed, { status: 'closed', ...request, closedAt: at, replayed: false });
  assert.equal(closures.get(objectId).count, 1);
  assert.deepEqual({ ...f.db.prepare(`SELECT object_id, project_id, owner_id, r2_version, etag
    FROM latex_private_confirmed_attachment_seals WHERE object_id=?`).get(objectId) }, {
    object_id: objectId, project_id: ordinary, owner_id: f.ownerId, r2_version: provider(objectId).r2Version, etag: provider(objectId).etag,
  });
  at++;
  assert.deepEqual(close(request), { ...sealed, replayed: true });
  assert.deepEqual(close({ ...request, identitySha256: hash('another seal') }), { status: 'held', reason: 'different-closure-identity' });
  assert.deepEqual(allocation.get(objectId), beforeAllocation);
  assert.deepEqual(quotaObjects(f), beforeQuota);
  assert.deepEqual(refRow.get(referenced.snapshotId, objectId), savedRef);
  assert.deepEqual(f.store.readHead(principal, head), beforeHead);
});

function confirmedSettlementFixture(t, { includeSibling = false } = {}) {
  let at = now();
  const clock = () => at;
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock });
  indexExpiredReservations(f.db);
  const base = provision(f);
  const objectId = ordinaryObject(f, base, 'reserve-old-confirmed-image', { confirmed: false });
  const sibling = includeSibling && ordinaryObject(f, base, 'keep-another-confirmed-image');
  const { principal, sessionDigest } = f.actor;
  const decide = input => f.store.privateAssets.uploadDecision(principal, sessionDigest, { uploadId: objectId, ...input });
  const { writeReceipt } = decide({ action: 'begin-upload', bytes: photo.bytes });
  assert.match(writeReceipt, /^[A-Za-z0-9_-]{43}$/u);
  const writer = f.db.prepare('SELECT * FROM latex_private_asset_write_attempts WHERE receipt = ?').get(writeReceipt);
  const original = confirm(decide, objectId);
  assert.equal(f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt, outcome: 'settled' }), true);
  const attached = saveEditedProject(f, base, 'show-confirmed-image', files => {
    files.set(path, { kind: 'private-asset-v1', assetId: objectId, bytes: photo.bytes, sha256 });
  });
  let head = saveEditedProject(f, attached, 'remove-confirmed-image', files => files.delete(path));
  for (let revision = 4; revision <= 5; revision++) {
    head = saveEditedProject(f, head, 'retain-successor-' + revision, files => files.get('main.tex').insert(0, '% retained source\n'));
  }
  f.store.releaseHistoricalSnapshot(principal, attached);
  const { expiry } = f.db.prepare('SELECT expires_at AS expiry FROM latex_private_assets WHERE id = ?').get(objectId);
  at = expiry + 1;
  const report = f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.confirmedAttachments;
  const item = report.items.find(({ objects }) => objects[0].objectId === objectId);
  assert.deepEqual(item.objects.map(({ writer, ...object }) => object), [{ objectId, path, ...original }]);
  assert.equal(item.objects[0].writer.registration, 'matching');
  assert.equal(item.objects[0].writer.unresolvedAttemptsAtLeast, 0);
  const request = { objectId, identitySha256: item.identitySha256, attemptId: 'stable-confirmed-provider-attempt' };
  const close = prepareConfirmedPrivateAttachmentClosure(f.db, { now: clock });
  function seal() {
    assert.deepEqual(close(request), { status: 'closed', objectId, identitySha256: item.identitySha256, closedAt: at, replayed: false });
  }
  function deleteProject() {
    at++;
    return retire(f, head.projectId, head.revision);
  }
  return { f, request, objectId, sibling, original, writer, seal, deleteProject, clock };
}

const confirmedClaims = 'latex_private_confirmed_attachment_release_claims';

test('confirmed settlement rechecks the exact original, writer coverage and boundary before recording a release', async t => {
  const { f, request, objectId, original, writer, seal, clock } = confirmedSettlementFixture(t);
  const claim = f.db.prepare(`SELECT * FROM ${confirmedClaims} WHERE object_id = ?`);
  const charged = quotaObjects(f, namespace);
  assert.equal(charged.unrootedBytes, original.bytes);
  let originalProof = original;
  let backupSha256 = hash('confirmed attachment archive catalog');
  let changeBoundaryDuringMarker = false;
  let callbacks = 0;
  const settle = prepareConfirmedPrivateAttachmentSettlement(f.db, {
    namespaceSha256: namespace, now: clock,
    verifyBoundary({ object, identitySha256 }) {
      assert.equal(identitySha256, request.identitySha256);
      assert.deepEqual(object, { objectId, path, ...original, projectId: ordinary, ownerId: f.ownerId,
        state: 'pending-observed', uploadExpiresAt: clock() - 1 });
      return { ...exactBoundary({ object }), backupSha256, original: originalProof };
    },
    async writeMarker(subject, actualNamespace) {
      assert.equal(actualNamespace, namespace);
      assert.deepEqual(subject.original, original);
      assert.equal(f.db.isTransaction, false);
      callbacks++;
      if (changeBoundaryDuringMarker) backupSha256 = hash('changed captured archive catalog');
      return exactMarker(subject);
    },
  });
  assert.deepEqual(await settle(request), { status: 'held', reason: 'confirmed-closure-unproven' });
  seal();
  for (const proof of [null, { ...original, r2Version: 'fixture:other-generation' },
    { ...original, etag: 'f'.repeat(32) }]) {
    originalProof = proof;
    assert.deepEqual(await settle(request), { status: 'held', reason: 'writer-or-backup-boundary-unverified' });
    assert.equal(claim.get(objectId), undefined);
  }
  originalProof = original;

  // A stale writer ledger can be imported along with an otherwise intact seal and guard definitions.
  const guard = f.db.prepare("SELECT sql FROM main.sqlite_schema WHERE name = 'latex_private_upload_closed_write'").get().sql;
  f.db.exec('DROP TRIGGER main.latex_private_upload_closed_write');
  f.db.prepare('INSERT INTO main.latex_private_asset_write_attempts VALUES (?, ?, ?)')
    .run(writer.receipt, writer.object_id, writer.started_at);
  f.db.exec(guard);
  assert.deepEqual(await settle(request), { status: 'held', reason: 'write-coverage-incomplete' });
  assert.equal(claim.get(objectId), undefined);
  assert.equal(callbacks, 0);
  assert.equal(f.store.finishPrivateAssetWrite({ uploadId: objectId, writeReceipt: writer.receipt, outcome: 'settled' }), true);

  changeBoundaryDuringMarker = true;
  assert.deepEqual(await settle(request), { status: 'held', reason: 'writer-or-backup-boundary-changed' });
  const prepared = claim.get(objectId);
  assert.equal(prepared.original_version, original.r2Version);
  assert.equal(prepared.original_etag, original.etag);
  assert.equal(prepared.confirmed_at, null);
  assert.equal(quotaObjects(f, namespace).unrootedBytes, charged.unrootedBytes);
  assert.equal(callbacks, 1);

  changeBoundaryDuringMarker = false;
  const result = await settle(request);
  assert.deepEqual(result, {
    status: 'settled', releasedBytes: original.bytes, markerVersion: 'fixture:marker-version', confirmedAt: clock(), replayed: false,
  });
  assert.equal(claim.get(objectId).backup_sha256, backupSha256);
  assert.equal(quotaObjects(f, namespace).unrootedBytes, 0);
  assert.equal(quotaObjects(f, hash('other confirmed namespace')).unrootedBytes, charged.unrootedBytes);
  assert.deepEqual(await settle(request), { ...result, replayed: true });
  assert.equal(callbacks, 2);
});

test('a confirmed attachment claim survives project deletion and a lost conditional marker response', async t => {
  const { f, request, objectId, sibling, original, seal, deleteProject, clock } = confirmedSettlementFixture(t, { includeSibling: true });
  seal();
  const options = { namespaceSha256: namespace, verifyBoundary: exactBoundary, now: clock };
  const readClaim = db => db.prepare(`SELECT * FROM ${confirmedClaims} WHERE object_id = ?`).get(objectId);
  const providerOriginal = { key: original.key, size: original.bytes, version: original.r2Version, etag: original.etag,
    checksums: { sha256: Buffer.from(original.sha256, 'hex') }, customMetadata: {} };
  let current = { ...providerOriginal, version: 'same-etag-different-generation' };
  let replyLost = false;
  let writes = 0;
  let callbacks = 0;
  let competing;
  const bucket = {
    async head(key) {
      assert.equal(key, original.key);
      if (replyLost) throw new Error('Synthetic provider readback interrupted');
      return current;
    },
    async put(key, body, input) {
      assert.equal(key, original.key);
      assert.equal(body.byteLength, 0);
      assert.deepEqual(input.onlyIf, { etagMatches: original.etag });
      assert.equal(f.db.isTransaction, false);
      const before = readClaim(f.db);
      assert.equal(before.attempt_id, request.attemptId);
      assert.equal(before.original_version, original.r2Version);
      assert.equal(before.original_etag, original.etag);
      assert.equal(before.confirmed_at, null);
      writes++;
      current = { key, size: 0, version: 'fixture:confirmed-release-marker', etag: 'd41d8cd98f00b204e9800998ecf8427e',
        checksums: { sha256: Buffer.from(input.sha256, 'hex') }, customMetadata: input.customMetadata };
      deleteProject();
      const competingRequest = settlementRequest(f, objectId);
      const settleDeleted = preparePrivateRetirementSettlement(f.db, {
        ...options, observeOriginal: () => assert.fail('the old lane cannot observe a claimed object'),
        writeMarker: () => assert.fail('the old lane cannot write a marker for this object'),
      });
      competing = await settleDeleted(competingRequest);
      assert.throws(() => f.db.prepare(`INSERT INTO latex_private_asset_retirement_preparations
        (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, original_version, original_etag, prepared_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(objectId, competingRequest.identitySha256, before.charge_sha256, namespace,
        competingRequest.attemptId, original.r2Version, original.etag, clock()), /confirmed attachment release claim/u);
      replyLost = true;
      throw new Error('Synthetic response lost after conditional marker commitment');
    },
  };
  const writeMarker = subject => {
    callbacks++;
    return writePrivateRetirementMarker(bucket, subject);
  };
  const settle = prepareConfirmedPrivateAttachmentSettlement(f.db, { ...options, writeMarker });
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.equal(writes, 0);
  assert.equal(readClaim(f.db).confirmed_at, null);
  current = providerOriginal;
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.deepEqual(competing, { status: 'held', reason: 'confirmed-release-claim-owns-object' });
  assert.equal(replyLost, true);
  assert.equal(writes, 1);
  assert.equal(readClaim(f.db).confirmed_at, null);
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, original.bytes * 2);
  assert.equal(f.db.prepare('SELECT r2_version FROM latex_private_asset_retirements WHERE object_id = ?').get(sibling).r2_version,
    provider(sibling).r2Version);

  f.close();
  const reopened = new DatabaseSync(f.database);
  t.after(() => reopened.close());
  replyLost = false;
  const resume = prepareConfirmedPrivateAttachmentSettlement(reopened, { ...options, writeMarker });
  assert.deepEqual(await resume({ ...request, attemptId: 'another-confirmed-release-attempt' }),
    { status: 'held', reason: 'different-confirmed-release-claim' });
  const wrongNamespace = prepareConfirmedPrivateAttachmentSettlement(reopened, {
    ...options, namespaceSha256: hash('another provider namespace'), writeMarker,
  });
  assert.deepEqual(await wrongNamespace(request), { status: 'held', reason: 'different-confirmed-release-claim' });
  assert.equal(callbacks, 2);
  const receipt = await resume(request);
  assert.deepEqual(receipt, { status: 'settled', releasedBytes: original.bytes, markerVersion: current.version,
    confirmedAt: clock(), replayed: false });
  assert.deepEqual(await resume(request), { ...receipt, replayed: true });
  assert.equal(writes, 1);
  assert.equal(callbacks, 3);
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM latex_private_asset_retirement_receipts').get().n, 0);
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM latex_private_upload_release_claims').get().n, 0);
  assert.equal(quotaObjects({ db: reopened, ownerId: f.ownerId }, namespace).pendingReleaseBytes, original.bytes);
  assert.equal(quotaObjects({ db: reopened, ownerId: f.ownerId }, hash('other confirmed namespace')).pendingReleaseBytes, original.bytes * 2);
});

test('project deletion before a confirmed attachment claim leaves the existing deletion lane available', async t => {
  const { f, request, objectId, seal, deleteProject, clock } = confirmedSettlementFixture(t);
  seal();
  deleteProject();
  const options = { namespaceSha256: namespace, verifyBoundary: exactBoundary, now: clock };
  const confirmed = prepareConfirmedPrivateAttachmentSettlement(f.db, {
    ...options, writeMarker: () => assert.fail('confirmed claim after project deletion'),
  });
  assert.deepEqual(await confirmed(request), { status: 'held', reason: 'confirmed-release-identity-changed' });
  assert.equal(f.db.prepare(`SELECT count(*) AS n FROM ${confirmedClaims}`).get().n, 0);
  const settleDeleted = preparePrivateRetirementSettlement(f.db, { ...options, observeOriginal: verifiedOriginal, writeMarker: exactMarker });
  assert.equal((await settleDeleted(settlementRequest(f, objectId))).status, 'settled');
  assert.deepEqual(await confirmed(request), { status: 'held', reason: 'deleted-retirement-owns-object' });
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, 0);
});

test('a prepared ordinary claim survives a lost marker response and project deletion before accounting', async t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock: () => at });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const objectId = ordinaryObject(f, head, 'prepare-loss-ordinary', { confirmed: false });
  const sibling = ordinaryObject(f, head, 'ready-sibling-retained');
  at += 15 * 60_000;
  const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.uploads.items[0];
  const request = { objectId, identitySha256, attemptId: 'stable-ordinary-provider-attempt' };
  const options = { namespaceSha256: namespace, now: () => at, verifyBoundary: exactBoundary };
  assert.equal(preparePrivateUploadClosure(f.db, { now: () => at })(request).status, 'closed');
  at++;

  let writeCount = 0;
  let storedMarker = null;
  let unavailable = false;
  let callbacks = 0;
  const markerKey = 'staged/' + objectId;
  const bucket = {
    async head(key) {
      assert.equal(key, markerKey);
      if (unavailable) throw new Error('Synthetic provider reply lost');
      return storedMarker;
    },
    async put(key, body, input) {
      assert.equal(key, markerKey);
      assert.equal(body.byteLength, 0);
      assert.equal(input.onlyIf.get('if-none-match'), '*');
      writeCount++;
      storedMarker = { key, size: 0, version: 'fixture:retired-ordinary',
        etag: 'd41d8cd98f00b204e9800998ecf8427e', checksums: { sha256: Buffer.from(input.sha256, 'hex') },
        customMetadata: input.customMetadata };
      const claim = f.db.prepare('SELECT attempt_id, confirmed_at FROM latex_private_upload_release_claims WHERE object_id = ?').get(objectId);
      assert.deepEqual({ ...claim }, { attempt_id: request.attemptId, confirmed_at: null });
      retire(f);
      const deleted = settlementRequest(f, objectId);
      const settleDeleted = preparePrivateRetirementSettlement(f.db, { ...options, writeMarker: () => assert.fail('another lane took the claim') });
      assert.deepEqual(await settleDeleted(deleted), { status: 'held', reason: 'ordinary-release-claim-owns-object' });
      assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes * 2);
      unavailable = true;
      throw new Error('Synthetic response lost after durable provider change');
    },
  };
  const writeMarker = approve => {
    callbacks++;
    return writePrivateRetirementMarker(bucket, approve);
  };
  const settle = prepareOrdinaryPrivateRetirementSettlement(f.db, { ...options, writeMarker });
  f.db.exec('PRAGMA main.synchronous = NORMAL');
  assert.deepEqual(await settle(request), { status: 'held', reason: 'retirement-durability-unavailable' });
  f.db.exec('PRAGMA main.synchronous = FULL');
  f.db.exec('CREATE TEMP VIEW Latex_Private_Upload_Closures AS SELECT * FROM main.latex_private_upload_closures');
  assert.deepEqual(await settle(request), { status: 'held', reason: 'temporary-schema-shadow' });
  f.db.exec('DROP VIEW temp.Latex_Private_Upload_Closures');
  assert.equal(callbacks, 0);
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes * 2);
  assert.equal(f.db.prepare('SELECT confirmed_at FROM latex_private_upload_release_claims WHERE object_id = ?').get(objectId).confirmed_at, null);
  const siblingRow = f.db.prepare('SELECT state, bytes FROM latex_private_asset_retirements WHERE object_id = ?').get(sibling);
  assert.deepEqual({ ...siblingRow }, { state: 'pending-observed', bytes: photo.bytes });

  f.close();
  const reopened = new DatabaseSync(f.database);
  t.after(() => reopened.close());
  unavailable = false;
  const retry = prepareOrdinaryPrivateRetirementSettlement(reopened, { ...options, writeMarker });
  assert.deepEqual(await retry({ ...request, attemptId: 'unrelated-second-attempt' }),
    { status: 'held', reason: 'different-ordinary-release-claim' });
  const receipt = await retry(request);
  assert.deepEqual(receipt, { status: 'settled', releasedBytes: photo.bytes, markerVersion: storedMarker.version, confirmedAt: at, replayed: false });
  assert.deepEqual(await retry(request), { ...receipt, replayed: true });
  assert.equal(writeCount, 1);
  assert.equal(callbacks, 2);
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM latex_private_upload_release_claims').get().n, 1);
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM latex_private_asset_retirement_receipts').get().n, 0);
  assert.equal(quotaObjects({ db: reopened, ownerId: f.ownerId }).pendingReleaseBytes, photo.bytes * 2);
  assert.equal(quotaObjects({ db: reopened, ownerId: f.ownerId }, hash('another namespace')).pendingReleaseBytes, photo.bytes * 2);
  assert.equal(quotaObjects({ db: reopened, ownerId: f.ownerId }, namespace).pendingReleaseBytes, photo.bytes);
});

test('project deletion before an ordinary claim leaves the existing deletion lane available', async t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock: () => at });
  indexExpiredReservations(f.db);
  const objectId = ordinaryObject(f, provision(f), 'delete-before-claim', { confirmed: false });
  at += 15 * 60_000;
  const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.uploads.items[0];
  const request = { objectId, identitySha256, attemptId: 'not-prepared-ordinary-attempt' };
  assert.equal(preparePrivateUploadClosure(f.db, { now: () => at })(request).status, 'closed');
  at++;
  retire(f);
  const options = { namespaceSha256: namespace, verifyBoundary: exactBoundary, now: () => at };
  const ordinary = prepareOrdinaryPrivateRetirementSettlement(f.db, { ...options, writeMarker: () => assert.fail('ordinary claim is too late') });
  assert.deepEqual(await ordinary(request), { status: 'held', reason: 'ordinary-release-identity-changed' });
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_private_upload_release_claims').get().n, 0);

  const settleDeleted = preparePrivateRetirementSettlement(f.db, { ...options, observeOriginal: verifiedOriginal, writeMarker: exactMarker });
  assert.deepEqual(await preparePrivateRetirementSettlement(f.db, {
    ...options, writeMarker: () => assert.fail('marker without an observed original'),
  })(settlementRequest(f, objectId)), { status: 'held', reason: 'original-observation-unavailable' });
  assert.equal((await settleDeleted(settlementRequest(f, objectId))).status, 'settled');
  assert.deepEqual(await ordinary(request), { status: 'held', reason: 'deleted-retirement-owns-object' });
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, 0);
});

test('qualifies deleted bytes durably before a marker and fences a competing lane', async t => {
  let at = now();
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock: () => at });
  indexExpiredReservations(f.db);
  const objectId = ordinaryObject(f, provision(f), 'durable-deleted-preparation', { confirmed: false });
  at += 15 * 60_000;
  const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.uploads.items[0];
  const ordinary = { objectId, identitySha256, attemptId: 'ordinary-competitor' };
  assert.equal(preparePrivateUploadClosure(f.db, { now: () => at })(ordinary).status, 'closed');
  at++;
  retire(f);
  const request = settlementRequest(f, objectId);
  const prep = f.db.prepare('SELECT * FROM latex_private_asset_retirement_preparations WHERE object_id = ?');
  const options = { namespaceSha256: namespace, verifyBoundary: exactBoundary, now: () => at };
  const failWriter = () => assert.fail('unqualified work must not call the marker');
  const heldProvider = preparePrivateRetirementSettlement(f.db, {
    ...options, observeOriginal: async () => ({ status: 'held', reason: 'provider-conflict' }), writeMarker: failWriter,
  });
  f.db.exec('PRAGMA synchronous = NORMAL');
  assert.deepEqual(await heldProvider(request), { status: 'held', reason: 'retirement-durability-unavailable' });
  f.db.exec('PRAGMA synchronous = FULL');
  assert.deepEqual(await heldProvider(request), { status: 'held', reason: 'original-unverified' });
  assert.equal(prep.get(objectId), undefined);
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes);

  const copiedPath = withDirectory(t);
  f.db.prepare('VACUUM INTO ?').run(copiedPath);
  const copy = new DatabaseSync(copiedPath);
  t.after(() => copy.close());
  const weakJournal = preparePrivateRetirementSettlement(copy, {
    ...options, observeOriginal: () => assert.fail('a weak journal must not contact the provider'), writeMarker: failWriter,
  });
  for (const journal of ['MEMORY', 'OFF']) {
    copy.exec(`PRAGMA main.journal_mode = ${journal}; PRAGMA main.synchronous = FULL`);
    assert.deepEqual(await weakJournal(request), { status: 'held', reason: 'retirement-durability-unavailable' });
  }
  assert.equal(copy.prepare('SELECT count(*) AS count FROM latex_private_asset_retirement_preparations').get().count, 0);
  f.db.exec(`CREATE TEMP TABLE Latex_Private_Asset_Retirement_Preparations
    AS SELECT * FROM main.latex_private_asset_retirement_preparations WHERE 0`);
  assert.deepEqual(await heldProvider(request), { status: 'held', reason: 'temporary-schema-shadow' });
  f.db.exec('DROP TABLE temp.Latex_Private_Asset_Retirement_Preparations');

  const ordinarySettle = prepareOrdinaryPrivateRetirementSettlement(f.db, { ...options, writeMarker: failWriter });
  let checkedBeforeWrite = false;
  const settle = preparePrivateRetirementSettlement(f.db, {
    ...options, observeOriginal: verifiedOriginal,
    async writeMarker() {
      const prepared = prep.get(objectId);
      assert.equal(prepared.attempt_id, request.attemptId);
      assert.equal(prepared.identity_sha256, request.identitySha256);
      assert.equal(prepared.original_version, null);
      assert.equal(prepared.original_etag, null);
      assert.equal(f.db.isTransaction, false);
      assert.throws(() => f.db.prepare(`INSERT INTO latex_private_upload_release_claims
        (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, prepared_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(objectId, identitySha256, prepared.charge_sha256, namespace, ordinary.attemptId, at), /retirement preparation/u);
      assert.deepEqual(await ordinarySettle(ordinary), { status: 'held', reason: 'deleted-retirement-owns-object' });
      assert.deepEqual(await heldProvider({ ...request, attemptId: 'second-deleted-attempt' }),
        { status: 'held', reason: 'different-retirement-preparation' });
      assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes);
      checkedBeforeWrite = true;
      throw new Error('Marker response lost');
    },
  });
  const validation = await settle(request);
  assert.equal(checkedBeforeWrite, true);
  assert.deepEqual(validation, { status: 'held', reason: 'marker-unavailable' });
  assert.equal(prep.get(objectId).prepared_at, at);
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, photo.bytes);
  const resume = preparePrivateRetirementSettlement(f.db, { ...options, writeMarker: exactMarker });
  assert.equal((await resume(request)).status, 'settled');
  assert.equal(quotaObjects(f, namespace).pendingReleaseBytes, 0);
});

function ordinaryAdmissionFixture(t) {
  let at = now();
  const clock = () => at;
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock });
  indexExpiredReservations(f.db);
  const head = provision(f);
  const { principal, sessionDigest } = f.actor;
  const readQuota = () => f.store.readProjectQuota(principal);
  const reserve = (operationId, byteLength = photo.bytes) => f.store.privateAssets.reserveUpload(principal, sessionDigest,
    head.projectId, head.revision, operationId, { path, byteLength, sha256, snapshotId: head.snapshotId });
  const target = reserve('retiring-reservation');
  at++;
  function prepare() {
    at = Date.parse(target.expiresAt) + 1;
    const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true }).expiredReservations.uploads.items[0];
    const request = { objectId: target.uploadId, identitySha256, attemptId: 'ordinary-admission-marker' };
    assert.equal(preparePrivateUploadClosure(f.db, { now: clock })(request).status, 'closed');
    let available = false;
    const settle = prepareOrdinaryPrivateRetirementSettlement(f.db, {
      namespaceSha256: namespace, now: clock, verifyBoundary: exactBoundary,
      writeMarker: input => available ? exactMarker(input) : { status: 'held' },
    });
    return {
      prepareOnly: () => settle(request),
      finish: () => { available = true; return settle(request); },
    };
  }
  return { f, target, reserve, readQuota, prepare };
}

test('an exact settled ordinary upload frees one live project slot while preserving its expired operation', async t => {
  const { f, target, reserve, readQuota, prepare } = ordinaryAdmissionFixture(t);
  for (let index = 0; index < 383; index++) reserve('charged-project-slot-' + index);
  const original = readQuota();
  assert.equal(original.unrootedBytes, 384 * photo.bytes);
  assert.throws(() => reserve('one-more-project-slot'), { code: 'private-asset-limit' });
  const release = prepare();
  assert.equal((await release.prepareOnly()).status, 'held');
  assert.equal(readQuota().totalBytes, original.totalBytes);
  assert.throws(() => reserve('one-more-project-slot'), { code: 'private-asset-limit' });

  const receipt = await release.finish();
  assert.equal(receipt.status, 'settled');
  assert.equal(readQuota().totalBytes, original.totalBytes - photo.bytes);
  assert.equal(quotaObjects(f).unrootedBytes, original.unrootedBytes);
  assert.equal(quotaObjects(f, hash('another namespace')).unrootedBytes, original.unrootedBytes);
  assert.equal(quotaObjects(f, namespace).unrootedBytes, original.unrootedBytes - photo.bytes);
  assert.throws(() => reserve('retiring-reservation'), { code: 'private-asset-conflict' });
  assert.notEqual(reserve('one-more-project-slot').uploadId, target.uploadId);
  assert.throws(() => reserve('second-extra-project-slot'), { code: 'private-asset-limit' });
});

test('an owner filled to exactly 100 MB reuses precisely the released ordinary bytes', async t => {
  const { reserve, readQuota, prepare } = ordinaryAdmissionFixture(t);
  for (let index = 0; index < 3; index++) reserve('aggregate-quota-fixture-' + index, 30_000_000);
  reserve('balance-owner-quota', accountQuotaBytes - readQuota().totalBytes);
  const saturated = readQuota();
  assert.equal(saturated.totalBytes, accountQuotaBytes);
  assert.throws(() => reserve('fresh-over-cap', 1), { code: 'account-quota-limit' });

  const release = prepare();
  assert.equal((await release.prepareOnly()).status, 'held');
  assert.equal(readQuota().totalBytes, accountQuotaBytes);
  assert.throws(() => reserve('fresh-over-cap', 1), { code: 'account-quota-limit' });
  assert.equal((await release.finish()).status, 'settled');
  assert.equal(readQuota().totalBytes, accountQuotaBytes - photo.bytes);
  assert.throws(() => reserve('fresh-over-cap', photo.bytes + 1), { code: 'account-quota-limit' });
  assert.equal(reserve('reuse-exact-released-bytes').status, 201);
  assert.equal(readQuota().totalBytes, accountQuotaBytes);
});

test('prepares and confirms one sealed detached part once while leaving all stage bytes charged', async t => {
  let at = now();
  const clock = () => at;
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, clock });
  indexExpiredReservations(f.db);
  const { credential, principal } = f.actor;
  const api = f.store.privateProjectCreation;
  const text = '\\documentclass{article}\n\\begin{document}Detached draft\\end{document}\n';
  const assets = [photo, { ...photo, path: 'figures/pending-b.png' }, { ...photo, path: 'figures/ready.png' }];
  const manifest = { title: 'Private mixed stage fixture', main: 'main.tex', engine: 'pdflatex',
    files: [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: hash(text) },
      ...assets.map(asset => ({ kind: 'asset', ...asset }))] };
  const reserve = operationId => api.reserve(credential, { operationId, manifest });
  const stage = reserve('mixed-stage');
  const target = stage.uploads.find(part => part.path === photo.path);
  const pending = stage.uploads.find(part => part.path === 'figures/pending-b.png');
  const sibling = stage.uploads.find(part => part.path === 'figures/ready.png');
  assert.ok(target && pending && sibling);
  const upload = input => api.uploadDecision(credential, input);
  const original = confirm(upload, sibling.uploadId);
  const write = upload({ action: 'begin-upload', uploadId: pending.uploadId, bytes: pending.bytes });
  reserve('second-stage');
  reserve('third-stage');
  const storageRead = () => f.store.readProjectQuota(principal);
  const unchangedParts = f.db.prepare('SELECT id, bytes, r2_version, etag FROM latex_private_creation_parts WHERE stage_id = ? ORDER BY path');
  const partRows = unchangedParts.all(stage.stageId);

  at = Date.parse(stage.expiresAt);
  const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true })
    .expiredReservations.detachedStages.items.find(item => item.source.stageId === stage.stageId);
  const request = { stageId: stage.stageId, objectId: target.uploadId, identitySha256, attemptId: 'one-stage-part-receipt' };
  const beforeQuota = storageRead();
  let observation = 'absent';
  let writerSha256 = hash('fixture writer evidence');
  let seen = 0;
  const boundary = item => {
    seen++;
    assert.equal(item.source.stageId, stage.stageId);
    assert.ok(Object.isFrozen(item) && Object.isFrozen(item.object));
    return { namespaceSha256: namespace, writerSha256, backupSha256: hash('fixture archive evidence'),
      observation: { status: observation, key: item.object.key } };
  };
  const options = { namespaceSha256: namespace, verifyBoundary: boundary, now: clock };
  const prepare = preparePrivateStagePartClaim(f.db, options);
  const markerKey = 'staged/' + target.uploadId;
  let actualMarker = null;
  let dropResponses = false;
  let providerWrites = 0;
  let providerCalls = 0;
  const bucket = {
    async head(key) {
      assert.equal(key, markerKey);
      if (dropResponses) throw new Error('Synthetic provider receipt unavailable');
      return actualMarker;
    },
    async put(key, body, input) {
      assert.equal(key, markerKey);
      assert.equal(body.byteLength, 0);
      assert.equal(input.onlyIf.get('if-none-match'), '*');
      providerWrites++;
      actualMarker = { key, size: 0, version: 'fixture:sealed-part-marker', etag: 'd41d8cd98f00b204e9800998ecf8427e',
        checksums: { sha256: Buffer.from(input.sha256, 'hex') }, customMetadata: input.customMetadata };
      dropResponses = true;
      throw new Error('Synthetic lost response after committing');
    },
  };
  const settlementOptions = { ...options, writeMarker: (subject, markerNamespace) => {
    assert.equal(markerNamespace, namespace);
    providerCalls++;
    return writePrivateStagePartMarker(bucket, subject);
  } };
  const settle = preparePrivateStagePartSettlement(f.db, settlementOptions);
  assert.deepEqual(prepare(request), { status: 'held', reason: 'closed-stage-part-unproven' });
  assert.equal(preparePrivateStageClosure(f.db, { now: clock })(request).status, 'closed');
  assert.deepEqual(prepare(request), { status: 'held', reason: 'stage-part-claim-time-unproven' });
  at++;
  assert.deepEqual(await settle(request), { status: 'held', reason: 'stage-part-claim-required' });
  assert.equal(providerCalls, 0);
  assert.deepEqual(prepare({ ...request, objectId: sibling.uploadId }), { status: 'held', reason: 'closed-stage-part-unproven' });
  assert.deepEqual(prepare(request), { status: 'held', reason: 'stage-writer-coverage-incomplete' });
  assert.equal(seen, 0);
  f.store.finishPrivateAssetWrite({ uploadId: pending.uploadId, writeReceipt: write.writeReceipt, outcome: 'settled' });
  observation = 'present';
  assert.deepEqual(prepare(request), { status: 'held', reason: 'stage-part-boundary-unverified' });
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_private_creation_release_claims').get().total, 0);
  observation = 'absent';
  const prepared = prepare(request);
  assert.equal(prepared.status, 'prepared');
  assert.match(prepared.partSha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual(prepare({ ...request, objectId: pending.uploadId }), { status: 'held', reason: 'different-stage-part-claim' });
  assert.deepEqual(prepare({ ...request, attemptId: 'different-ordinary-purpose' }), { status: 'held', reason: 'different-stage-part-claim' });
  const parallel = new DatabaseSync(f.database);
  t.after(() => parallel.close());
  assert.deepEqual(preparePrivateStagePartClaim(parallel, options)(request), { ...prepared, replayed: true });
  assert.equal(parallel.prepare('SELECT count(*) AS total FROM latex_private_creation_release_claims').get().total, 1);
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.equal(providerWrites, 1);
  assert.equal(providerCalls, 1);
  assert.equal(parallel.prepare('SELECT count(*) AS total FROM latex_private_creation_release_receipts').get().total, 0);
  assert.deepEqual(unchangedParts.all(stage.stageId), partRows);
  assert.equal(partRows.find(row => row.id === sibling.uploadId).r2_version, original.r2Version);
  assert.equal(storageRead().totalBytes, beforeQuota.totalBytes);
  assert.equal(storageRead().detachedExpiredBytes, beforeQuota.detachedExpiredBytes);
  assert.throws(() => reserve('no-extra-stage-slot'), { code: 'private-asset-limit' });
  f.close();

  const retry = preparePrivateStagePartClaim(parallel, options);
  writerSha256 = hash('different write fence');
  assert.deepEqual(retry(request), { status: 'held', reason: 'stage-part-boundary-unverified' });
  writerSha256 = hash('fixture writer evidence');
  assert.deepEqual(retry(request), { ...prepared, replayed: true });
  at--;
  assert.deepEqual(retry(request), { status: 'held', reason: 'stage-part-claim-time-unproven' });
  at += 2;

  const coldSettle = preparePrivateStagePartSettlement(parallel, settlementOptions);
  assert.deepEqual(await coldSettle({ ...request, attemptId: 'other-attempt-after-lost-response' }),
    { status: 'held', reason: 'different-stage-part-claim' });
  const otherNamespace = preparePrivateStagePartSettlement(parallel, { ...settlementOptions, namespaceSha256: hash('foreign storage') });
  assert.deepEqual(await otherNamespace(request), { status: 'held', reason: 'different-stage-part-claim' });
  assert.equal(providerCalls, 1);
  dropResponses = false;
  const otherConnection = new DatabaseSync(f.database);
  t.after(() => otherConnection.close());
  const receipts = await Promise.all([coldSettle(request), preparePrivateStagePartSettlement(otherConnection, settlementOptions)(request)]);
  assert.deepEqual(receipts.map(result => result.replayed).sort(), [false, true]);
  for (const receipt of receipts) {
    assert.deepEqual(receipt, { ...request, status: 'confirmed', partSha256: prepared.partSha256,
      markerVersion: actualMarker.version, confirmedAt: at, replayed: receipt.replayed });
  }
  assert.deepEqual(await coldSettle(request), { ...receipts[0], replayed: true });
  assert.equal(providerWrites, 1);
  assert.equal(providerCalls, 3);
  assert.equal(parallel.prepare('SELECT count(*) AS total FROM latex_private_creation_release_receipts').get().total, 1);
  assert.deepEqual(otherConnection.prepare('SELECT id, bytes, r2_version, etag FROM latex_private_creation_parts WHERE stage_id = ? ORDER BY path')
    .all(stage.stageId), partRows);
  const after = quotaObjects({ db: parallel, ownerId: f.ownerId }, namespace);
  assert.equal(after.totalBytes, beforeQuota.totalBytes);
  assert.equal(after.detachedExpiredBytes, beforeQuota.detachedExpiredBytes);
});

function stagedBalanceFixture(t, overrides) {
  let at = now();
  const clock = () => at;
  const f = fixture(t, { trackWrites: true, retirementReceiptNamespace: namespace, detachedStageBalance: true, clock, ...overrides });
  indexExpiredReservations(f.db);
  const projection = preparePrivateStageBalance(f.db, { namespaceSha256: namespace });
  const text = '\\documentclass{article}\n\\begin{document}Quota fixture\\end{document}\n';
  const sourceBytes = Buffer.byteLength(text);
  const reserve = (operationId, sizes, actor = f.actor) => {
    return f.store.privateProjectCreation.reserve(actor.credential, { operationId, manifest: {
      title: 'Synthetic import quota', main: 'main.tex', engine: 'pdflatex',
      files: [{ path: 'main.tex', kind: 'text', bytes: sourceBytes, sha256: hash(text) },
        ...sizes.map((bytes, index) => ({ path: 'figures/synthetic-' + index + '.png', kind: 'asset', bytes, sha256 }))],
    } });
  };
  const pending = (ownerId, selectedProjection = projection) => {
    f.db.exec('BEGIN');
    try { return selectedProjection.readPending(ownerId); }
    finally { f.db.exec('ROLLBACK'); }
  };
  function close(stage) {
    at = Date.parse(stage.expiresAt) + 1;
    const { identitySha256 } = f.report({ includeExpiredReservations: true, includeMetadata: true })
      .expiredReservations.detachedStages.items.find(item => item.source.stageId === stage.stageId);
    const identity = { stageId: stage.stageId, identitySha256 };
    assert.equal(preparePrivateStageClosure(f.db, { now: clock })(identity).status, 'closed');
    return identity;
  }
  function settlePart(identity, part) {
    const request = { ...identity, objectId: part.uploadId, attemptId: part.uploadId };
    const boundary = item => ({ namespaceSha256: namespace, writerSha256: hash('synthetic stage boundary'),
      backupSha256: hash('synthetic stage backup'), observation: { status: 'absent', key: item.object.key } });
    const options = { namespaceSha256: namespace, now: clock, verifyBoundary: boundary };
    const claim = preparePrivateStagePartClaim(f.db, options)(request);
    assert.equal(claim.status, 'prepared');
    const settle = preparePrivateStagePartSettlement(f.db, { ...options, async writeMarker(subject) {
      return { status: 'verified', key: subject.object.key, retirementSha256: await privateStagePartMarkerDigest(subject),
        marker: { bytes: 0, sha256: hash(''), r2Version: 'fixture:' + part.uploadId, etag: 'd41d8cd98f00b204e9800998ecf8427e' } };
    } });
    return { request, settle: () => settle(request) };
  }
  return { f, projection, reserve, pending, close, settlePart, sourceBytes };
}

test('verified staged balance credits the account at 100 MB and releases one slot only after the final part', async t => {
  const { f, projection, reserve, pending, close, settlePart, sourceBytes } = stagedBalanceFixture(t);
  const large = reserve('mixed-before-enrollment', [1_000_000, 2_000_000]);
  reserve('second-held-slot', [1]);
  reserve('third-held-slot', [1]);
  assert.equal(pending(f.ownerId), null);
  const head = provision(f);
  const { principal, sessionDigest } = f.actor;
  const readQuota = () => f.store.readProjectQuota(principal);
  const reserveOrdinary = (operationId, byteLength) => f.store.privateAssets.reserveUpload(principal, sessionDigest,
    head.projectId, head.revision, operationId, { path, byteLength, sha256, snapshotId: head.snapshotId });
  for (let index = 0; index < 3; index++) reserveOrdinary('quota-material-' + index, 30_000_000);
  reserveOrdinary('fill-quota', accountQuotaBytes - readQuota().totalBytes);
  assert.equal(readQuota().totalBytes, accountQuotaBytes);
  assert.equal(projection.enroll().status, 'enrolled');
  assert.deepEqual(pending(f.ownerId), { stages: 3, bytes: 3_000_002 });
  assert.equal(readQuota().totalBytes, accountQuotaBytes);
  assert.throws(() => reserveOrdinary('one-ordinary-byte', 1), { code: 'account-quota-limit' });

  const identity = close(large);
  const first = settlePart(identity, large.uploads[0]);
  assert.equal((await projection.applyConfirmed(first.request)).status, 'held');
  assert.equal((await first.settle()).status, 'confirmed');
  assert.equal(readQuota().totalBytes, accountQuotaBytes);
  assert.equal((await projection.applyConfirmed(first.request)).releasedBytes, 1_000_000);
  assert.deepEqual(pending(), { stages: 3, bytes: 2_000_002 });
  assert.equal(readQuota().totalBytes, accountQuotaBytes - 1_000_000);
  assert.equal(readQuota().detachedExpiredBytes, 2_000_002);
  assert.equal((await projection.applyConfirmed(first.request)).replayed, true);
  assert.equal(readQuota().totalBytes, accountQuotaBytes - 1_000_000);
  assert.throws(() => reserve('still-three-occupied-slots', [1]), { code: 'private-asset-limit' });
  assert.throws(() => reserveOrdinary('one-too-many', 1_000_001), { code: 'account-quota-limit' });
  assert.equal(reserveOrdinary('reuse-exactly-one-credit', 1_000_000).status, 201);

  const second = settlePart(identity, large.uploads[1]);
  assert.equal((await second.settle()).status, 'confirmed');
  assert.equal((await projection.applyConfirmed(second.request)).releasedBytes, 2_000_000);
  assert.deepEqual(pending(f.ownerId), { stages: 2, bytes: 2 });
  assert.equal(readQuota().detachedExpiredBytes, 2);
  const nextAttachmentBytes = 2_000_000 - sourceBytes;
  assert.throws(() => reserve('above-the-new-room', [nextAttachmentBytes + 1]), { code: 'account-quota-limit' });
  assert.equal(reserve('within-the-new-room', [nextAttachmentBytes]).uploads.length, 1);
  assert.equal(readQuota().totalBytes, accountQuotaBytes - sourceBytes);
  assert.deepEqual(pending(), { stages: 3, bytes: nextAttachmentBytes + 2 });
  assert.equal(readQuota().detachedPendingBytes, nextAttachmentBytes);
  const conservative = quotaObjects(f, namespace);
  assert.equal(conservative.detachedExpiredBytes + conservative.detachedPendingBytes, 3_000_002 + nextAttachmentBytes);
  const foreign = preparePrivateStageBalance(f.db, { namespaceSha256: hash('foreign stage provider') });
  assert.equal(pending(f.ownerId, foreign), null);
  assert.equal((await foreign.applyConfirmed(second.request)).status, 'held');
  assert.equal(readQuota().totalBytes, accountQuotaBytes - sourceBytes);
});

test('service pending bytes include a creator outside the account quota pilot after another owner settles', async t => {
  const { f, projection, reserve, pending, close, settlePart } = stagedBalanceFixture(t, {
    secondCreator: true, maxPendingBytes: 2_000_000,
  });
  const first = reserve('first-account', [600_000, 600_000]);
  const other = f.otherCreator;
  reserve('other-account', [800_000], other);
  assert.equal(projection.enroll().status, 'enrolled');
  assert.deepEqual(pending(), { stages: 2, bytes: 2_000_000 });
  assert.throws(() => reserve('full-service-before-settlement', [1], other), { code: 'private-asset-limit' });
  const credit = settlePart(close(first), first.uploads[0]);
  assert.equal((await credit.settle()).status, 'confirmed');
  assert.throws(() => reserve('full-service-before-apply', [1], other), { code: 'private-asset-limit' });
  assert.equal((await projection.applyConfirmed(credit.request)).releasedBytes, 600_000);
  assert.deepEqual(pending(f.ownerId), { stages: 1, bytes: 600_000 });
  assert.deepEqual(pending(other.principal.accountId), { stages: 1, bytes: 800_000 });
  assert.deepEqual(pending(), { stages: 2, bytes: 1_400_000 });
  assert.throws(() => reserve('still-one-over-service', [600_001], other), { code: 'private-asset-limit' });
  assert.equal(reserve('spend-the-rest-of-service', [600_000], other).uploads.length, 1);
  assert.deepEqual(pending(), { stages: 3, bytes: 2_000_000 });
});

test('a sealed staged original generation survives a lost marker response and credits only its pinned bytes', async t => {
  const { f, projection, reserve, pending, close } = stagedBalanceFixture(t);
  const stage = reserve('observed-mixed-stage', [2048, 3009]);
  const [target, sibling] = stage.uploads;
  const upload = input => f.store.privateProjectCreation.uploadDecision(f.actor.credential, input);
  const write = upload({ action: 'begin-upload', uploadId: target.uploadId, bytes: target.bytes });
  f.store.finishPrivateAssetWrite({ uploadId: target.uploadId, writeReceipt: write.writeReceipt, outcome: 'settled' });
  const { intent } = upload({ action: 'authorize-confirm', uploadId: sibling.uploadId });
  const ready = { ...provider(sibling.uploadId), bytes: sibling.bytes };
  assert.equal(upload({ action: 'commit-upload', uploadId: sibling.uploadId, intent, observed: ready }).r2Version, ready.r2Version);
  assert.equal(projection.enroll().status, 'enrolled');
  const identity = close(stage);
  const request = { ...identity, objectId: target.uploadId, attemptId: 'retire-sealed-present' };
  const original = provider(target.uploadId);
  let proof = { ...original, status: 'present' };
  const options = {
    namespaceSha256: namespace,
    now: () => Date.parse(stage.expiresAt) + 1,
    verifyBoundary(item) {
      if (item.prepared) assert.deepEqual(item.prepared.original, original);
      return { namespaceSha256: namespace, writerSha256: hash('synthetic scoped writer coverage'),
        backupSha256: hash('synthetic scoped archive coverage'), observation: proof };
    },
  };
  const prepare = preparePrivateStagePartClaim(f.db, options);
  proof = { ...proof, sha256: hash('unidentified-synthetic-provider-object') };
  assert.deepEqual(prepare(request), { status: 'held', reason: 'stage-part-boundary-unverified' });
  proof = { ...original, status: 'present' };
  const claim = prepare(request);
  assert.equal(claim.status, 'prepared');
  const pin = f.db.prepare('SELECT original_version, original_etag FROM latex_private_creation_release_claims WHERE object_id = ?')
    .get(target.uploadId);
  assert.deepEqual({ ...pin }, { original_version: original.r2Version, original_etag: original.etag });
  assert.throws(() => f.db.prepare('UPDATE latex_private_creation_release_claims SET original_version = ? WHERE object_id = ?')
    .run('a-later-generation', target.uploadId), /original generation pinned/u);
  assert.equal((await projection.applyConfirmed(request)).status, 'held');

  const providerObject = { key: original.key, size: original.bytes, version: original.r2Version, etag: original.etag,
    checksums: { sha256: Buffer.from(original.sha256, 'hex') } };
  let current = { ...providerObject, version: 'same-checksum-later-generation' };
  let unavailable = false;
  let markerWrites = 0;
  const bucket = {
    async head(key) {
      assert.equal(key, original.key);
      if (unavailable) throw new Error('Synthetic HEAD lost after marker commitment');
      return current;
    },
    async put(key, bytes, settings) {
      assert.equal(key, original.key);
      assert.equal(bytes.byteLength, 0);
      assert.deepEqual(settings.onlyIf, { etagMatches: original.etag });
      assert.equal(current.version, original.r2Version);
      markerWrites++;
      current = { key, size: 0, version: 'fixture:present-retired', etag: 'd41d8cd98f00b204e9800998ecf8427e',
        checksums: { sha256: Buffer.from(settings.sha256, 'hex') }, customMetadata: settings.customMetadata };
      unavailable = true;
      throw new Error('Synthetic lost PUT reply');
    },
  };
  const settlementOptions = { ...options, writeMarker: input => writePrivateStagePartMarker(bucket, input) };
  const settle = preparePrivateStagePartSettlement(f.db, settlementOptions);
  const originalPinGuard = f.db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'latex_private_creation_original_pin'").get().sql;
  f.db.exec('DROP TRIGGER latex_private_creation_original_pin');
  assert.deepEqual(await settle(request), { status: 'held', reason: 'stage-original-storage-unavailable' });
  assert.equal(markerWrites, 0);
  f.db.exec(originalPinGuard);
  proof = { key: original.key, status: 'absent' };
  assert.deepEqual(await settle(request), { status: 'held', reason: 'stage-part-boundary-unverified' });
  proof = { ...original, status: 'present' };
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.equal(markerWrites, 0);
  current = providerObject;
  assert.deepEqual(await settle(request), { status: 'held', reason: 'marker-unverified' });
  assert.equal(markerWrites, 1);
  assert.deepEqual(pending(), { stages: 1, bytes: 5057 });
  f.close();

  const reopened = new DatabaseSync(f.database);
  t.after(() => reopened.close());
  const coldSettle = preparePrivateStagePartSettlement(reopened, settlementOptions);
  unavailable = false;
  const receipt = await coldSettle(request);
  assert.equal(receipt.status, 'confirmed');
  assert.equal(receipt.markerVersion, current.version);
  assert.deepEqual(await coldSettle(request), { ...receipt, replayed: true });
  assert.equal(markerWrites, 1);

  const coldProjection = preparePrivateStageBalance(reopened, { namespaceSha256: namespace });
  const applied = await coldProjection.applyConfirmed(request);
  assert.deepEqual(applied, { status: 'applied', releasedBytes: 2048, replayed: false });
  assert.deepEqual(await coldProjection.applyConfirmed(request), { ...applied, replayed: true });
  reopened.exec('BEGIN');
  try {
    assert.deepEqual(coldProjection.readPending(f.ownerId), { stages: 1, bytes: 3009 });
    const rows = reopened.prepare('SELECT id, r2_version AS version, etag FROM latex_private_creation_parts WHERE stage_id = ?')
      .all(stage.stageId).map(row => ({ ...row }));
    assert.deepEqual(rows.find(row => row.id === target.uploadId), { id: target.uploadId, version: null, etag: null });
    assert.deepEqual(rows.find(row => row.id === sibling.uploadId), { id: sibling.uploadId, version: ready.r2Version, etag: ready.etag });
  } finally { reopened.exec('ROLLBACK'); }
});
