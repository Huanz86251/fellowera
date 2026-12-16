import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { createLatexAccountBackup, inspectVerifiedLatexAccountBackup, verifyLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { inspectExpiredConfirmedAttachment, inspectExpiredPrivateStage, inspectExpiredPrivateUpload,
  inspectPrivateReclamationItem } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { preparePrivateRetirementSettlement } from '../../scripts/latex-account-private-retirement-settlement.mjs';
import { preparePrivateStageBalance } from '../../scripts/latex-account-private-stage-balance.mjs';
import { preparePrivateStageMaintenance } from '../../scripts/latex-account-private-stage-maintenance.mjs';
import { prepareConfirmedPrivateAttachmentClosure, preparePrivateUploadClosure } from '../../scripts/latex-account-private-upload-closure.mjs';
import { privateRetirementRestoreCatalogDigest, verifyPrivateRetirementRestoreCatalog } from '../../scripts/latex-account-private-retirement-catalog.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { preparePrivateStageClosure, preparePrivateStagePartClaim } from '../../scripts/latex-account-private-stage-closure.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { observePrivateRetirementOriginal, writePrivateRetirementMarker, writePrivateStagePartMarker } from '../../tools/latex-private-retirement-marker.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const namespaceSha256 = hash('synthetic recovery fixture bucket');
const lineageSha256 = hash('synthetic recovery fixture database lineage');
const now = () => Date.UTC(2027, 0, 1);
const target = 'spectroscopy';
const other = 'other-manuscript';
const path = 'spectrum.png';
const sourceBytes = Buffer.from('isolated image bytes');

function updated(payload, change) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, payload);
    change(doc.getMap('files'));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

async function fixture(t, { beforeDelete = false, quotaPilot = false, pendingUpload = false, detachedStageBalance = false,
  confirmedAttachment = false } = {}) {
  let time = now();
  const clock = () => time;
  const directory = await mkdtemp(join(tmpdir(), 'latex-restore-catalog-'));
  const database = join(directory, 'account.sqlite');
  const keyFile = join(directory, 'test.key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const sessions = openLatexAccountSessions(database, clock);
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  const token = sessions.completeLogin(login.token, { issuer: 'https://identity.test.invalid', subject: 'synthetic-author' }, { state: login.state });
  const actor = sessions.principal(token);
  const session = accountSessionDigest(token);
  const privateAssetAuthority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32),
    projectIds: [target, other], trackWrites: true }, { now: clock, audience: 'https://account.test.invalid' });
  const store = openLatexCloudStore(database, {
    now: clock, privateAssetAuthority,
    ...((pendingUpload || confirmedAttachment) && { privateCreationPilot: { accountIds: [actor.accountId],
      maxPendingOwnerBytes: 100_000_000, maxPendingServiceBytes: 100_000_000 } }),
    ...(quotaPilot && { quotaUsagePilot: {
      accountIds: [actor.accountId], enforce: true, retirementReceiptNamespace: namespaceSha256, detachedStageBalance,
    } }),
  });
  const db = new DatabaseSync(database);
  t.after(async () => {
    db.close();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  const head = projectId => store.readHead(actor, { projectId });
  function provision(projectId, title) {
    return store.provisionProject({ projectId, title, ownerId: actor.accountId, members: [],
      payload: blankLatexAccountStarter(title) }).receipt;
  }
  const beginning = provision(target, 'Spectroscopy with a private figure');
  const otherFirst = provision(other, 'Independent manuscript');
  const sha256 = hash(sourceBytes);
  const { uploadId, expiresAt } = store.privateAssets.reserveUpload(actor, session, target, 1, 'reserve-spectrum', {
    path, snapshotId: beginning.snapshotId, byteLength: sourceBytes.length, sha256,
  });
  const descriptor = { kind: 'private-asset-v1', assetId: uploadId, sha256, bytes: sourceBytes.length };
  if (pendingUpload || confirmedAttachment) {
    db.exec(await readFile(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  }
  if (pendingUpload) {
    time = Date.parse(expiresAt);
  } else {
    const { intent } = store.privateAssets.uploadDecision(actor, session, { action: 'authorize-confirm', uploadId });
    const observed = { key: 'staged/' + uploadId, bytes: sourceBytes.length, sha256, r2Version: 'example-v1', etag: sha256.slice(0, 32) };
    assert.ok(store.privateAssets.uploadDecision(actor, session, { action: 'commit-upload', uploadId, intent, observed }));
    const content = updated(head(target).snapshot.payload, files => files.set(path, descriptor));
    const attached = store.commitSnapshot(actor, { projectId: target, expectedRevision: 1, operationId: 'attach-spectrum',
      payload: content, format: 'yjs-v1', requireHeadCoverage: true });
    if (confirmedAttachment) {
      store.commitSnapshot(actor, { projectId: target, expectedRevision: 2, operationId: 'remove-spectrum',
        payload: updated(head(target).snapshot.payload, files => files.delete(path)), format: 'yjs-v1', requireHeadCoverage: true });
      store.releaseHistoricalSnapshot(actor, { projectId: target, snapshotId: attached.snapshotId });
      time = Date.parse(expiresAt);
    }
  }

  const archives = new Map();
  async function capture(id = 'capture-' + archives.size) {
    const archive = join(directory, id + '.archive');
    const result = await createLatexAccountBackup({ database, archive, keyFile });
    archives.set(id, { archive, keyFile });
    return { id, format: result.format, bytes: result.archive.bytes, sha256: result.archive.sha256 };
  }

  const earlier = beforeDelete && await capture('before-deletion');
  function retire() {
    if (confirmedAttachment) time++;
    store.deleteProject(actor, { projectId: target, expectedRevision: head(target).revision, operationId: 'retire-spectroscopy' });
  }
  if (!pendingUpload && !confirmedAttachment) retire();
  db.exec('BEGIN');
  let item;
  const inspect = confirmedAttachment ? inspectExpiredConfirmedAttachment
    : pendingUpload ? inspectExpiredPrivateUpload : inspectPrivateReclamationItem;
  try { item = inspect(db, uploadId, time); }
  finally { db.exec('ROLLBACK'); }
  assert.ok(item);
  function catalog(entries, changes) {
    return { format: 'fellowera-private-restore-catalog-v1', complete: true, namespaceSha256, lineageSha256,
      generation: 5, archives: entries, ...changes };
  }
  function verify(entries, overrides = {}, changes) {
    const value = catalog(entries, changes);
    return verifyPrivateRetirementRestoreCatalog({ catalog: value, catalogSha256: privateRetirementRestoreCatalogDigest(value),
      namespaceSha256, lineageSha256, objectId: uploadId, identitySha256: item.identitySha256,
      archiveFor: id => archives.get(id), ...overrides });
  }
  function appendOther() {
    const { snapshot, revision } = head(other);
    return store.commitSnapshot(actor, { projectId: other, expectedRevision: revision, operationId: 'newer-other',
      payload: updated(snapshot.payload, files => files.get('main.tex').insert(0, '% newer safe draft\n')),
      format: 'yjs-v1', requireHeadCoverage: true });
  }
  function reintroduceInAnotherSavedVersion(reference = descriptor) {
    const original = head(other).snapshot;
    appendOther();
    const bytes = updated(original.payload, files => files.set(path, reference));
    db.prepare('UPDATE latex_snapshots SET payload = ?, digest = ?, byte_length = ? WHERE id = ?')
      .run(bytes, hash(bytes), bytes.length, original.snapshotId);
    assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_asset_snapshot_refs WHERE snapshot_id = ? AND asset_id = ?')
      .get(original.snapshotId, reference.assetId).n, 0);
    assert.notEqual(head(other).snapshot.snapshotId, otherFirst.snapshotId);
  }

  function reintroduceInAnotherWorkingDraft(reference = descriptor) {
    const { snapshot, revision } = head(other);
    const safe = updated(snapshot.payload, files => files.get('main.tex').insert(0, '% working draft\n'));
    store.saveWorkingDraft(actor, other, { headRevision: revision, snapshotId: snapshot.snapshotId }, undefined, () => safe);
    const bytes = updated(safe, files => files.set(path, reference));
    db.prepare('UPDATE latex_working_drafts SET payload = ?, digest = ?, byte_length = ? WHERE project_id = ?')
      .run(bytes, hash(bytes), bytes.length, other);
    assert.equal(db.prepare('SELECT count(*) AS n FROM latex_working_draft_asset_refs WHERE asset_id = ?').get(reference.assetId).n, 0);
    assert.notEqual(db.prepare('SELECT digest FROM latex_working_draft_asset_index WHERE project_id = ?').get(other).digest, hash(bytes));
  }

  function reserveMixedStage({ beginPendingWrite = false } = {}) {
    const main = '\\documentclass{article}\n\\begin{document}\nTrial\n\\end{document}\n';
    const credential = { kind: 'browser', sessionToken: token, checkpointOwner: accountCheckpointOwner(token, actor) };
    const api = store.privateProjectCreation;
    const reservation = api.reserve(credential, { operationId: 'restore-stage', manifest: {
      title: 'Restore staged manuscript', main: 'main.tex', engine: 'pdflatex',
      files: [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(main), sha256: hash(main) },
        { path: 'pending.png', kind: 'asset', bytes: sourceBytes.length, sha256 },
        { path: 'ready.png', kind: 'asset', bytes: 4, sha256: hash('test') }],
    } });
    const ready = reservation.uploads.find(part => part.path === 'ready.png');
    const readyMetadata = { key: 'staged/' + ready.uploadId, bytes: ready.bytes, sha256: ready.sha256,
      r2Version: 'stage-fixture-ready-v1', etag: ready.sha256.slice(0, 32) };
    const { intent } = api.uploadDecision(credential, { action: 'authorize-confirm', uploadId: ready.uploadId });
    assert.ok(api.uploadDecision(credential, { action: 'commit-upload', uploadId: ready.uploadId, intent, observed: readyMetadata }));
    const pending = reservation.uploads.find(part => part.path === 'pending.png');
    const pendingWrite = beginPendingWrite && api.uploadDecision(credential, {
      action: 'begin-upload', uploadId: pending.uploadId, bytes: pending.bytes,
    });
    if (beginPendingWrite) assert.ok(pendingWrite.writeReceipt);
    const { stageId } = reservation;
    time = Date.parse(reservation.expiresAt);
    db.exec('BEGIN');
    let stagedItem;
    try { stagedItem = inspectExpiredPrivateStage(db, stageId, time); }
    finally { db.exec('ROLLBACK'); }
    assert.ok(stagedItem);
    const { objectId, key, bytes, sha256: objectSha256 } = stagedItem.objects.find(part => part.path === 'pending.png');
    const { identitySha256 } = stagedItem;
    const scope = { stageId, closedAt: time, bytes, sha256: objectSha256 };
    return {
      scope, objectId, key, identitySha256, readyMetadata, readyObjectId: ready.uploadId,
      reference: { kind: 'private-asset-v1', assetId: objectId, sha256: objectSha256, bytes },
      finishPendingWrite() {
        store.finishPrivateAssetWrite({ uploadId: pending.uploadId,
          writeReceipt: pendingWrite.writeReceipt, outcome: 'not-started' });
      },
      seal() {
        const sealed = preparePrivateStageClosure(db, { now: clock })({ stageId, identitySha256 });
        assert.equal(sealed.closedAt, scope.closedAt);
        time++;
      },
      claim(verifyBoundary) {
        return preparePrivateStagePartClaim(db, { namespaceSha256, verifyBoundary, now: clock })({
          stageId, objectId, identitySha256, attemptId: 'stage-archive-claim',
        });
      },
    };
  }

  return { capture, catalog, verify, archives, db, database, clock, item, directory, otherFirst, earlier, reintroduceInAnotherSavedVersion, reserveMixedStage,
    reintroduceInAnotherWorkingDraft, readQuota: () => store.readProjectQuota(actor), retire,
    closeAttachment: () => prepareConfirmedPrivateAttachmentClosure(db, { now: clock })({ objectId: uploadId, identitySha256: item.identitySha256 }),
    closeUpload: () => preparePrivateUploadClosure(db, { now: clock })({ objectId: uploadId, identitySha256: item.identitySha256 }) };
}

test('checks every exact encrypted archive and returns only its bounded restore-coverage evidence', async t => {
  const f = await fixture(t);
  const first = await f.capture('first-closed-capture');
  const second = await f.capture('second-closed-capture');
  const sources = [first, second];
  const archiveFiles = [...f.archives.values()];
  const archiveBytes = await Promise.all(archiveFiles.map(({ archive }) => readFile(archive)));
  const observed = [];
  const receipt = await f.verify(sources, { archiveFor(id) {
    observed.push(id);
    return f.archives.get(id);
  } });
  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.archivesChecked, 2);
  assert.equal(receipt.statesChecked, 2);
  assert.equal(receipt.identitySha256, f.item.identitySha256);
  assert.deepEqual(observed, [first.id, second.id]);
  assert.match(receipt.backupSha256, /^[a-f0-9]{64}$/u);
  assert.equal(receipt.backupSha256, hash(JSON.stringify(['fellowera-private-retirement-restore-coverage-v1', receipt.catalogSha256,
    namespaceSha256, lineageSha256, f.item.object.objectId, f.item.identitySha256,
    sources.map(archive => [archive.id, archive.bytes, archive.sha256, 1])])));
  assert.deepEqual(await f.verify([second, first]), receipt);
  assert.notEqual((await f.verify([first])).backupSha256, receipt.backupSha256);
  assert.notEqual((await f.verify(sources, {}, { generation: 6 })).backupSha256, receipt.backupSha256);
  assert.doesNotMatch(JSON.stringify(receipt), /test\.key|\.archive|spectroscopy/u);
  for (const [index, source] of archiveFiles.entries()) assert.deepEqual(await readFile(source.archive), archiveBytes[index]);
});

test('an active pre-deletion archive causes a hold even when all later captures are clear', async t => {
  const f = await fixture(t, { beforeDelete: true });
  const later = await f.capture('after-deletion');
  assert.equal((await f.verify([later])).status, 'verified');
  assert.deepEqual(await f.verify([later, f.earlier]), { status: 'held', reason: 'restore-archive-retirement-unproven' });
});

test('holds an older archive without the required working reference schema', async t => {
  const f = await fixture(t);
  f.db.exec('DROP TABLE latex_working_draft_asset_refs');
  const older = await f.capture('missing-legacy-table');
  assert.equal((await verifyLatexAccountBackup(f.archives.get(older.id))).command, 'verify');
  assert.deepEqual(await f.verify([older]), { status: 'held', reason: 'restore-archive-retirement-unproven' });
});

test('independently decodes retained and working payloads when an index missed their exact object', async t => {
  const retained = await fixture(t);
  retained.reintroduceInAnotherSavedVersion();
  const saved = await retained.capture();
  assert.deepEqual(await retained.verify([saved]), { status: 'held', reason: 'restore-archive-private-root' });
  const working = await fixture(t);
  working.reintroduceInAnotherWorkingDraft();
  const draft = await working.capture();
  assert.deepEqual(await working.verify([draft]), { status: 'held', reason: 'restore-archive-private-root' });
});

test('rejects authenticated opaque source that the retirement verifier cannot interpret', async t => {
  const f = await fixture(t);
  f.db.prepare("UPDATE latex_snapshots SET format = 'opaque' WHERE id = ?").run(f.otherFirst.snapshotId);
  const archive = await f.capture();
  assert.equal((await verifyLatexAccountBackup(f.archives.get(archive.id))).command, 'verify');
  assert.deepEqual(await f.verify([archive]), { status: 'held', reason: 'restore-archive-source-unsupported' });
});

test('holds omitted, extra, substituted, oversized and unauthorized restore inputs', async t => {
  const f = await fixture(t);
  const entry = await f.capture('expected-archive');
  const value = f.catalog([entry]);
  const beforeOpen = () => assert.fail('invalid catalog must not ask for a backup');
  const catalogSha256 = privateRetirementRestoreCatalogDigest(value);
  const expected = { catalogSha256, namespaceSha256, lineageSha256, objectId: f.item.object.objectId,
    identitySha256: f.item.identitySha256, archiveFor: beforeOpen };
  for (const catalog of [
    f.catalog([], { complete: false }), f.catalog([]), f.catalog([{ ...entry, format: 'raw-sqlite' }]),
    f.catalog([entry, { ...entry, id: 'alias' }]), f.catalog([entry, { ...entry, id: 'extra', sha256: hash('unknown') }], { unofficial: true }),
  ]) assert.deepEqual(await verifyPrivateRetirementRestoreCatalog({ ...expected, catalog }), { status: 'held', reason: 'restore-catalog-incomplete' });
  const other = await f.capture('same-captured-state');
  for (const options of [
    { catalog: f.catalog([entry, other]) }, { catalog: f.catalog([other]) },
    { catalog: value, namespaceSha256: hash('wrong provider') }, { catalog: value, lineageSha256: hash('wrong lineage') },
  ]) assert.deepEqual(await verifyPrivateRetirementRestoreCatalog({ ...expected, ...options }), { status: 'held', reason: 'restore-catalog-mismatch' });
  assert.deepEqual(await f.verify([entry], { archiveFor: () => undefined }), { status: 'held', reason: 'restore-archive-missing' });
  assert.deepEqual(await f.verify([entry], { archiveFor: () => f.archives.get(other.id) }),
    { status: 'held', reason: 'restore-archive-unverified' });
  const exactSource = f.archives.get(entry.id);
  const tampered = Buffer.from(await readFile(exactSource.archive));
  tampered[tampered.length - 1] ^= 1;
  const alteredPath = join(f.directory, 'tampered-copy.archive');
  await writeFile(alteredPath, tampered, { mode: 0o600 });
  assert.equal(tampered.length, entry.bytes);
  assert.deepEqual(await f.verify([entry], { archiveFor: () => ({ ...exactSource, archive: alteredPath }) }),
    { status: 'held', reason: 'restore-archive-unverified' });
  assert.deepEqual(await f.verify([entry], { databaseByteLimit: 256 }), { status: 'held', reason: 'restore-archive-unverified' });
  await assert.rejects(inspectVerifiedLatexAccountBackup({
    ...exactSource, expectedArchive: entry, databaseByteLimit: 256,
  }, beforeOpen), { code: 'backup-database-too-large' });
  await assert.rejects(inspectVerifiedLatexAccountBackup({
    ...f.archives.get(entry.id), expectedArchive: entry, databaseByteLimit: 16 * 1024 * 1024,
  }, db => db.exec('CREATE TABLE prohibited_write (id TEXT)')), /readonly/u);
});

test('uses exact encrypted coverage evidence through marker readback and account quota settlement', async t => {
  const f = await fixture(t, { quotaPilot: true });
  const capture = await f.capture();
  const { object, identitySha256 } = f.item;
  const request = { objectId: object.objectId, identitySha256, attemptId: 'backup-catalog-fixture' };
  const original = { key: object.key, bytes: object.bytes, sha256: object.sha256, r2Version: object.r2Version, etag: object.etag };
  let proof;
  let puts = 0;
  let providerObject = {
    key: original.key, size: original.bytes, version: original.r2Version, etag: original.etag,
    checksums: { sha256: Buffer.from(original.sha256, 'hex') }, customMetadata: {},
  };
  const bucket = {
    async head(key) { assert.equal(key, original.key); return providerObject; },
    async put(key, body, options) {
      assert.equal(key, original.key);
      assert.equal(body.byteLength, 0);
      assert.deepEqual(options.onlyIf, { etagMatches: original.etag });
      puts++;
      providerObject = {
        key, size: 0, version: 'fixture-retired-v2', etag: 'd41d8cd98f00b204e9800998ecf8427e',
        checksums: { sha256: Buffer.from(options.sha256, 'hex') }, customMetadata: options.customMetadata,
      };
      throw new Error('The conditional write succeeded before its response was lost.');
    },
  };
  const settle = preparePrivateRetirementSettlement(f.db, {
    namespaceSha256,
    now: () => now() + 86_400_000,
    verifyBoundary(item) {
      if (proof?.status !== 'verified' || proof.identitySha256 !== item.identitySha256) return null;
      return { namespaceSha256: proof.namespaceSha256, backupSha256: proof.backupSha256,
        writerSha256: hash('closed fixture write and restore window'), original };
    },
    observeOriginal: input => observePrivateRetirementOriginal(bucket, input),
    writeMarker: input => writePrivateRetirementMarker(bucket, input),
  });

  assert.equal(f.readQuota().pendingReleaseBytes, sourceBytes.length);
  assert.deepEqual(await settle(request), { status: 'held', reason: 'writer-or-backup-boundary-unverified' });
  assert.equal(puts, 0);
  proof = await f.verify([capture]);
  assert.equal(proof.status, 'verified');
  const outcome = await settle(request);
  assert.equal(outcome.status, 'settled');
  assert.equal(outcome.releasedBytes, sourceBytes.length);
  assert.equal(f.readQuota().pendingReleaseBytes, 0);
  assert.deepEqual(await settle(request), { ...outcome, replayed: true });
  assert.equal(puts, 1);
  assert.equal(f.db.prepare('SELECT backup_sha256 AS digest FROM latex_private_asset_retirement_receipts').get().digest, proof.backupSha256);
});

test('requires the same ordinary closure in every restorable backup before or after project deletion', async t => {
  const f = await fixture(t, { pendingUpload: true });
  const { bytes, sha256 } = f.item.object;
  const ordinaryClosure = { bytes, sha256 };
  const beforeClosure = await f.capture('before-closure');
  assert.equal((await f.closeUpload()).status, 'closed');
  const closed = await f.capture('closed-while-project-live');
  f.retire();
  const deleted = await f.capture('closed-then-project-deleted');

  const proof = await f.verify([closed, deleted], { ordinaryClosure });
  assert.equal(proof.status, 'verified');
  assert.equal(proof.archivesChecked, 2);
  assert.equal(proof.identitySha256, f.item.identitySha256);
  const liveProof = await f.verify([closed], { ordinaryClosure });
  assert.equal(liveProof.backupSha256, hash(JSON.stringify(['fellowera-private-upload-closure-restore-coverage-v1',
    liveProof.catalogSha256, namespaceSha256, lineageSha256, f.item.object.objectId, f.item.identitySha256, ordinaryClosure,
    [[closed.id, closed.bytes, closed.sha256, liveProof.statesChecked]]])));
  assert.equal((await f.verify([closed, deleted])).reason, 'restore-archive-retirement-unproven');
  assert.equal((await f.verify([beforeClosure, closed, deleted], { ordinaryClosure })).reason, 'restore-archive-closure-unproven');
  assert.equal((await f.verify([deleted], { ordinaryClosure: { ...ordinaryClosure, sha256: hash('another asset') } })).reason,
    'restore-archive-closure-unproven');
  assert.equal((await f.verify([closed], { ordinaryClosure: { ...ordinaryClosure, bytes: 0 } })).reason, 'restore-catalog-input');

  f.db.exec('DROP TRIGGER latex_private_upload_closed_write');
  const missingGuard = await f.capture('closure-without-tracked-guard');
  assert.equal((await verifyLatexAccountBackup(f.archives.get(missingGuard.id))).command, 'verify');
  assert.equal((await f.verify([missingGuard], { ordinaryClosure })).reason, 'restore-archive-closure-unproven');
  f.db.exec(`CREATE TRIGGER latex_private_upload_closed_write BEFORE INSERT ON latex_private_asset_write_attempts
    BEGIN SELECT 1; END;`);
  const changedGuard = await f.capture('closure-with-changed-tracked-guard');
  assert.equal((await verifyLatexAccountBackup(f.archives.get(changedGuard.id))).command, 'verify');
  assert.equal((await f.verify([changedGuard], { ordinaryClosure })).reason, 'restore-archive-closure-unproven');
});

function sealConfirmedAttachment(f) {
  const { object, source, identitySha256 } = f.item;
  const { bytes, sha256, r2Version, etag } = object;
  const { projectId, ownerId } = source;
  const closedAt = f.clock();
  assert.deepEqual(f.closeAttachment(), {
    status: 'closed', objectId: object.objectId, identitySha256, closedAt, replayed: false,
  });
  return { projectId, ownerId, closedAt, bytes, sha256, r2Version, etag };
}

test('requires an exact confirmed attachment seal in all restorable backups before or after project deletion', async t => {
  const f = await fixture(t, { confirmedAttachment: true });
  const preSeal = await f.capture('a-before-confirmed-closure');
  const confirmedClosure = sealConfirmedAttachment(f);
  const sealed = await f.capture('b-confirmed-while-project-live');
  f.retire();
  const deleted = await f.capture('c-confirmed-after-project-deletion');

  const proof = await f.verify([sealed, deleted], { confirmedClosure });
  assert.equal(proof.status, 'verified');
  assert.equal(proof.archivesChecked, 2);
  assert.equal(proof.statesChecked, 4);
  assert.equal(proof.backupSha256, hash(JSON.stringify(['fellowera-private-confirmed-attachment-closure-restore-coverage-v1',
    proof.catalogSha256, namespaceSha256, lineageSha256, f.item.object.objectId, f.item.identitySha256, confirmedClosure,
    [[sealed.id, sealed.bytes, sealed.sha256, 3], [deleted.id, deleted.bytes, deleted.sha256, 1]]])));
  assert.deepEqual(await f.verify([deleted, sealed], { confirmedClosure }), proof);
  assert.notEqual((await f.verify([sealed, deleted], { confirmedClosure }, { generation: 6 })).backupSha256, proof.backupSha256);
  assert.deepEqual(await f.verify([preSeal, sealed, deleted], { confirmedClosure }),
    { status: 'held', reason: 'restore-archive-confirmed-closure-unproven' });
  assert.equal((await f.verify([sealed, deleted], { ordinaryClosure: {
    bytes: confirmedClosure.bytes, sha256: confirmedClosure.sha256,
  } })).reason, 'restore-archive-closure-unproven');

  const retirements = f.db.prepare('UPDATE latex_private_asset_retirements SET r2_version = ? WHERE object_id = ?');
  retirements.run('different-verified-version', f.item.object.objectId);
  const changedGeneration = await f.capture('post-deletion-incorrect-generation');
  assert.equal((await verifyLatexAccountBackup(f.archives.get(changedGeneration.id))).command, 'verify');
  assert.equal((await f.verify([changedGeneration], { confirmedClosure })).reason, 'restore-archive-confirmed-closure-unproven');
  retirements.run(confirmedClosure.r2Version, f.item.object.objectId);
  f.db.prepare('UPDATE latex_private_asset_retirement_projects SET retired_at = ? WHERE project_id = ?')
    .run(confirmedClosure.closedAt - 1, confirmedClosure.projectId);
  const invalidTime = await f.capture('post-deletion-incorrect-time');
  assert.equal((await f.verify([invalidTime], { confirmedClosure })).reason, 'restore-archive-confirmed-closure-unproven');
});

test('holds confirmed attachment archives with invalid scope, original identity or guards', async t => {
  const f = await fixture(t, { confirmedAttachment: true });
  const confirmedClosure = sealConfirmedAttachment(f);
  const sealed = await f.capture('exact-confirmed-attachment');
  const archiveFor = () => assert.fail('an invalid scope must not request an archive');
  const { bytes, sha256, closedAt } = confirmedClosure;
  for (const overrides of [
    { confirmedClosure: null }, { confirmedClosure: { ...confirmedClosure, extra: true } },
    { confirmedClosure: { ...confirmedClosure, bytes: 0 } },
    { confirmedClosure: { ...confirmedClosure, closedAt: -1 } },
    { confirmedClosure: { ...confirmedClosure, projectId: 'bad/id' } },
    { confirmedClosure: { ...confirmedClosure, ownerId: '' } },
    { confirmedClosure: { ...confirmedClosure, r2Version: 'unknown generation' } },
    { confirmedClosure: { ...confirmedClosure, etag: confirmedClosure.etag.toUpperCase() } },
    { confirmedClosure, ordinaryClosure: { bytes, sha256 } },
    { confirmedClosure, stageClosure: { stageId: 'stage', closedAt, bytes, sha256 } },
  ]) assert.deepEqual(await f.verify([sealed], { ...overrides, archiveFor }), { status: 'held', reason: 'restore-catalog-input' });

  for (const changes of [
    { projectId: other }, { ownerId: 'different-owner' }, { closedAt: closedAt + 1 }, { bytes: bytes + 1 },
    { sha256: hash('a different object') }, { r2Version: 'different-version' }, { etag: 'f'.repeat(32) },
  ]) assert.equal((await f.verify([sealed], { confirmedClosure: { ...confirmedClosure, ...changes } })).reason,
    'restore-archive-confirmed-closure-unproven');
  assert.equal((await f.verify([sealed], { confirmedClosure, identitySha256: hash('different closure identity') })).reason,
    'restore-archive-confirmed-closure-unproven');
  assert.equal((await f.verify([sealed], { confirmedClosure, objectId: 'different-object' })).reason,
    'restore-archive-confirmed-closure-unproven');

  const setSealedOwner = f.db.prepare('UPDATE latex_private_confirmed_attachment_seals SET owner_id = ? WHERE object_id = ?');
  setSealedOwner.run('different-owner', f.item.object.objectId);
  const wrongOwner = await f.capture('wrong-live-project-owner');
  assert.equal((await f.verify([wrongOwner], { confirmedClosure: { ...confirmedClosure, ownerId: 'different-owner' } })).reason,
    'restore-archive-confirmed-closure-unproven');
  setSealedOwner.run(confirmedClosure.ownerId, f.item.object.objectId);

  const guard = 'latex_private_confirmed_attachment_working_update';
  f.db.exec(`DROP TRIGGER ${guard}`);
  const missing = await f.capture('missing-confirmed-attachment-guard');
  f.db.exec(`CREATE TRIGGER ${guard} BEFORE UPDATE ON latex_working_draft_asset_refs BEGIN SELECT 1; END`);
  const substituted = await f.capture('substituted-confirmed-attachment-guard');
  for (const archive of [missing, substituted]) {
    assert.equal((await verifyLatexAccountBackup(f.archives.get(archive.id))).command, 'verify');
    assert.equal((await f.verify([archive], { confirmedClosure })).reason, 'restore-archive-confirmed-closure-unproven');
  }
});

test('rejects confirmed attachment archives with hidden saved or working references and unsupported Yjs', async t => {
  for (const problem of ['saved', 'working', 'unsupported']) {
    const f = await fixture(t, { confirmedAttachment: true });
    const confirmedClosure = sealConfirmedAttachment(f);
    if (problem === 'saved') f.reintroduceInAnotherSavedVersion();
    else if (problem === 'working') f.reintroduceInAnotherWorkingDraft();
    else {
      const corrupt = Uint8Array.of(255);
      f.db.prepare('UPDATE latex_snapshots SET payload = ?, digest = ?, byte_length = ? WHERE id = ?')
        .run(corrupt, hash(corrupt), corrupt.byteLength, f.otherFirst.snapshotId);
    }
    const archive = await f.capture(problem + '-confirmed-capture');
    assert.equal((await verifyLatexAccountBackup(f.archives.get(archive.id))).command, 'verify');
    assert.deepEqual(await f.verify([archive], { confirmedClosure }), { status: 'held',
      reason: problem === 'unsupported' ? 'restore-archive-source-unsupported' : 'restore-archive-private-root' });
  }
});

test('checks an exact encrypted stage backup before preparing one unconfirmed part claim', async t => {
  const f = await fixture(t, { pendingUpload: true, quotaPilot: true });
  const stage = f.reserveMixedStage();
  const inputs = { objectId: stage.objectId, identitySha256: stage.identitySha256, stageClosure: stage.scope };
  const before = await f.capture('before-stage-closure');
  stage.seal();
  const first = await f.capture('first-stage-closure');
  const second = await f.capture('second-stage-closure');

  const exact = await f.verify([first, second], inputs);
  assert.equal(exact.status, 'verified');
  assert.equal(exact.archivesChecked, 2);
  assert.equal(exact.statesChecked, 4);
  assert.equal(exact.backupSha256, hash(JSON.stringify(['fellowera-private-stage-closure-restore-coverage-v1',
    exact.catalogSha256, namespaceSha256, lineageSha256, stage.objectId, stage.identitySha256, stage.scope,
    [first, second].map(archive => [archive.id, archive.bytes, archive.sha256, 2])])));
  assert.deepEqual(await f.verify([second, first], inputs), exact);
  assert.notEqual((await f.verify([first, second], inputs, { generation: 6 })).backupSha256, exact.backupSha256);
  assert.equal((await f.verify([before, second], inputs)).reason, 'restore-archive-stage-closure-unproven');
  assert.equal((await f.verify([first], { ...inputs, stageClosure: { ...stage.scope, closedAt: stage.scope.closedAt + 1 } })).reason,
    'restore-archive-stage-closure-unproven');
  assert.equal((await f.verify([first], { ...inputs, stageClosure: { ...stage.scope, sha256: hash('wrong bytes') } })).reason,
    'restore-archive-stage-closure-unproven');
  assert.equal((await f.verify([first], { ...inputs, objectId: stage.readyObjectId,
    stageClosure: { ...stage.scope, bytes: stage.readyMetadata.bytes, sha256: stage.readyMetadata.sha256 } })).reason,
    'restore-archive-stage-closure-unproven');
  assert.equal((await f.verify([first], { ...inputs, ordinaryClosure: { bytes: stage.scope.bytes, sha256: stage.scope.sha256 },
    archiveFor: () => assert.fail('exclusive scope must be checked before archive access') })).reason, 'restore-catalog-input');

  const readReady = f.db.prepare('SELECT r2_version AS r2Version, etag FROM latex_private_creation_parts WHERE id = ?');
  const readClaim = f.db.prepare('SELECT backup_sha256 AS backupSha256 FROM latex_private_creation_release_claims WHERE object_id = ?');
  const observedReady = readReady.get(stage.readyObjectId);
  assert.equal(observedReady.r2Version, stage.readyMetadata.r2Version);
  assert.equal(observedReady.etag, stage.readyMetadata.etag);
  const beforeClaim = f.readQuota();
  const prepared = stage.claim(item => {
    assert.equal(item.identitySha256, exact.identitySha256);
    assert.equal(item.closedAt, stage.scope.closedAt);
    assert.equal(item.object.objectId, stage.objectId);
    return { namespaceSha256, writerSha256: hash('synthetic writer fence'), backupSha256: exact.backupSha256,
      observation: { status: 'absent', key: stage.key } };
  });
  assert.equal(prepared.status, 'prepared');
  assert.equal(readClaim.get(stage.objectId).backupSha256, exact.backupSha256);
  assert.deepEqual(readReady.get(stage.readyObjectId), observedReady);
  assert.deepEqual(f.readQuota(), beforeClaim);

  f.db.prepare('UPDATE latex_private_creation_stage_closures SET closed_at = closed_at + 1 WHERE stage_id = ?').run(stage.scope.stageId);
  const differentTime = await f.capture('different-stage-closure-time');
  assert.equal((await verifyLatexAccountBackup(f.archives.get(differentTime.id))).command, 'verify');
  assert.equal((await f.verify([differentTime, first], inputs)).reason, 'restore-archive-stage-closure-unproven');
});

test('holds a sealed stage backup if retained or working Yjs source references its part or is unsupported', async t => {
  for (const problem of ['saved', 'working', 'unsupported']) {
    const f = await fixture(t, { pendingUpload: true });
    const stage = f.reserveMixedStage();
    stage.seal();
    if (problem === 'saved') f.reintroduceInAnotherSavedVersion(stage.reference);
    else if (problem === 'working') f.reintroduceInAnotherWorkingDraft(stage.reference);
    else f.db.prepare("UPDATE latex_snapshots SET format = 'opaque' WHERE id = ?").run(f.otherFirst.snapshotId);
    const archive = await f.capture(problem + '-stage-capture');
    assert.equal((await verifyLatexAccountBackup(f.archives.get(archive.id))).command, 'verify');
    const held = await f.verify([archive], { objectId: stage.objectId, identitySha256: stage.identitySha256, stageClosure: stage.scope });
    assert.deepEqual(held, { status: 'held', reason: problem === 'unsupported'
      ? 'restore-archive-source-unsupported' : 'restore-archive-private-root' });
  }
});

test('isolated maintenance resumes a missing provider response and reauthorizes a confirmed debit against the encrypted catalog', async t => {
  const f = await fixture(t, { pendingUpload: true, quotaPilot: true, detachedStageBalance: true });
  const stage = f.reserveMixedStage({ beginPendingWrite: true });
  const request = { stageId: stage.scope.stageId, objectId: stage.objectId, identitySha256: stage.identitySha256,
    attemptId: 'maintenance-exact-attempt' };
  const balance = preparePrivateStageBalance(f.db, { namespaceSha256 });
  assert.equal(balance.enroll().status, 'enrolled');
  const before = await f.capture('maintenance-pre-seal');
  function approved(entries, changes) {
    const catalog = f.catalog(entries, changes);
    return { catalog, catalogSha256: privateRetirementRestoreCatalogDigest(catalog), archiveFor: id => f.archives.get(id) };
  }
  const counts = () => ['latex_private_creation_release_claims', 'latex_private_creation_release_receipts',
    'latex_private_stage_balance_receipts'].map(table => f.db.prepare(`SELECT count(*) AS total FROM ${table}`).get().total);
  const originalQuota = f.readQuota().totalBytes;
  let fence = hash('synthetic current maintenance writer fence');
  let stored = null;
  let lost = true;
  let observationCalls = 0;
  let providerCalls = 0;
  let writes = 0;
  const bucket = {
    async head(key) {
      assert.equal(key, stage.key);
      if (stored && lost) throw new Error('Synthetic follow-up readback interrupted');
      return stored;
    },
    async put(key, bytes, options) {
      assert.equal(key, stage.key);
      assert.equal(bytes.byteLength, 0);
      assert.equal(options.onlyIf.get('if-none-match'), '*');
      writes++;
      stored = { key, size: 0, version: 'fixture:maintenance-marker', etag: 'd41d8cd98f00b204e9800998ecf8427e',
        checksums: { sha256: Buffer.from(options.sha256, 'hex') }, customMetadata: options.customMetadata };
      throw new Error('Synthetic response interrupted after marker commit');
    },
  };
  const options = {
    namespaceSha256, lineageSha256, now: f.clock,
    verifyWriterBoundary(scope) {
      assert.equal(scope.namespaceSha256, namespaceSha256);
      assert.equal(scope.lineageSha256, lineageSha256);
      assert.equal(scope.objectId, stage.objectId);
      assert.equal(scope.attemptId, request.attemptId);
      return fence;
    },
    async observeOriginal(object, namespace) {
      assert.equal(namespace, namespaceSha256);
      assert.equal(object.key, stage.key);
      observationCalls++;
      assert.equal(await bucket.head(object.key), null);
      return { status: 'absent', key: object.key };
    },
    writeMarker(subject, namespace) {
      assert.equal(namespace, namespaceSha256);
      providerCalls++;
      return writePrivateStagePartMarker(bucket, subject);
    },
  };
  const maintain = preparePrivateStageMaintenance(f.db, options);
  assert.equal((await maintain(request, approved([before]))).status, 'held');
  stage.seal();
  assert.deepEqual(await maintain(request, approved([before])), { status: 'held', reason: 'stage-writer-coverage-incomplete' });
  stage.finishPendingWrite();
  assert.equal((await maintain(request, approved([before]))).reason, 'restore-archive-stage-closure-unproven');
  assert.deepEqual(counts(), [0, 0, 0]);
  assert.deepEqual([observationCalls, providerCalls, writes], [0, 0, 0]);
  const after = await f.capture('maintenance-post-seal');
  const catalog = approved([after]);

  assert.deepEqual(await maintain(request, catalog), { status: 'held', reason: 'marker-unverified' });
  assert.deepEqual(counts(), [1, 0, 0]);
  assert.deepEqual([observationCalls, providerCalls, writes], [1, 1, 1]);
  assert.equal(f.readQuota().totalBytes, originalQuota);

  const reopened = new DatabaseSync(f.database);
  t.after(() => reopened.close());
  const resume = preparePrivateStageMaintenance(reopened, options);
  assert.deepEqual(await resume({ ...request, attemptId: 'another-attempt' }, catalog), { status: 'held', reason: 'maintenance-claim-mismatch' });
  assert.deepEqual(await resume(request, approved([after], { generation: 6 })), { status: 'held', reason: 'maintenance-archive-boundary-changed' });
  assert.deepEqual([observationCalls, providerCalls, writes], [1, 1, 1]);

  lost = false;
  f.db.exec(`CREATE TRIGGER fixture_interrupt_credit BEFORE INSERT ON latex_private_stage_balance_receipts
    BEGIN SELECT RAISE(ABORT, 'fixture interrupt after confirmation'); END;`);
  await assert.rejects(resume(request, catalog), /fixture interrupt after confirmation/u);
  f.db.exec('DROP TRIGGER fixture_interrupt_credit');
  assert.deepEqual(counts(), [1, 1, 0]);
  assert.deepEqual([observationCalls, providerCalls, writes], [1, 2, 1]);
  assert.equal(f.readQuota().totalBytes, originalQuota);

  const writer = fence;
  fence = hash('a different synthetic writer fence');
  assert.deepEqual(await resume(request, catalog), { status: 'held', reason: 'maintenance-writer-boundary-unverified' });
  fence = writer;
  assert.deepEqual(await resume(request, approved([after], { generation: 6 })), { status: 'held', reason: 'maintenance-archive-boundary-changed' });
  assert.deepEqual(await balance.applyConfirmed(request, () => false), { status: 'held', reason: 'stage-balance-current-boundary-unverified' });
  assert.deepEqual(counts(), [1, 1, 0]);
  assert.deepEqual(await resume(request, catalog),
    { status: 'applied', releasedBytes: sourceBytes.length, replayed: false, releasedBytesThisPass: sourceBytes.length });
  assert.equal(f.readQuota().totalBytes, originalQuota - sourceBytes.length);
  assert.deepEqual(counts(), [1, 1, 1]);
  f.db.exec('BEGIN');
  try { assert.deepEqual(balance.readPending(), { stages: 1, bytes: stage.readyMetadata.bytes }); }
  finally { f.db.exec('ROLLBACK'); }
  fence = null;
  assert.deepEqual(await resume(request, catalog), { status: 'already-applied', releasedBytesThisPass: 0 });
  assert.deepEqual([observationCalls, providerCalls, writes], [1, 2, 1]);
});
