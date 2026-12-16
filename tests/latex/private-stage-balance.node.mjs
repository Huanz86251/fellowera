import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { installPrivateStagePartClaimSchema, latexPrivateCreationClosedAttemptSchema, latexPrivateStagePartClaimSchema,
  privateStagePartOriginalPinColumns } from '../../scripts/latex-account-private-creation.mjs';
import { inspectClosedPrivateStagePart, inspectExpiredPrivateStage } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { latexPrivateStageBalanceSchema, preparePrivateStageBalance } from '../../scripts/latex-account-private-stage-balance.mjs';
import { preparePrivateStageClosure, preparePrivateStagePartClaim, preparePrivateStagePartSettlement,
  privateStagePartFingerprint } from '../../scripts/latex-account-private-stage-closure.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { privateStagePartMarkerDigest } from '../../tools/latex-private-retirement-marker.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const namespaceSha256 = sha('synthetic stage balance namespace');
const otherNamespace = sha('a separate namespace');
const orderHeld = { status: 'held', reason: 'stage-balance-order-unproven' };
const main = '\\documentclass{article}\n\\begin{document}\nStage balance\n\\end{document}\n';

function read(db, action) {
  db.exec('BEGIN');
  try { return action(); }
  finally { db.exec('ROLLBACK'); }
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fellowera-stage-balance-'));
  const database = join(dir, 'main.sqlite');
  let instant = 1_800_000_000_000;
  const now = () => instant;
  const sessions = openLatexAccountSessions(database, now);
  const actor = name => {
    const { state, token } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const sessionToken = sessions.completeLogin(token, { issuer: 'https://balance.identity.invalid', subject: name }, { state });
    return { principal: sessions.principal(sessionToken), credential: { kind: 'browser', sessionToken,
      checkpointOwner: accountCheckpointOwner(sessionToken, sessions.principal(sessionToken)) } };
  };
  const owner = actor('synthetic author');
  const foreign = actor('another local author');
  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: ['known-project'],
    trackWrites: true }, { now, audience: 'https://balance.account.invalid' });
  const store = openLatexCloudStore(database, { now, privateAssetAuthority: authority,
    privateCreationPilot: { accountIds: [owner.principal.accountId, foreign.principal.accountId],
      maxPendingOwnerBytes: 100_000_000, maxPendingServiceBytes: 100_000_000 } });
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); store.close(); sessions.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec(latexPrivateStagePartClaimSchema);
  db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  const api = store.privateProjectCreation;
  function reserve(operationId, assets, account = owner) {
    const files = [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(main), sha256: sha(main) }];
    for (const [path, bytes] of assets) files.push({ path, kind: 'asset', bytes, sha256: sha(path) });
    return api.reserve(account.credential, { operationId, manifest: { title: 'Synthetic stage', main: 'main.tex', engine: 'pdflatex', files } });
  }
  function ready(part, account = owner) {
    const { intent } = api.uploadDecision(account.credential, { action: 'authorize-confirm', uploadId: part.uploadId });
    const observed = { key: 'staged/' + part.uploadId, bytes: part.bytes, sha256: part.sha256,
      r2Version: 'fixture-original', etag: part.sha256.slice(0, 32) };
    return api.uploadDecision(account.credential, { action: 'commit-upload', uploadId: part.uploadId, intent, observed });
  }
  function seal(stage) {
    const { stageId } = stage;
    instant = Math.max(instant, Date.parse(stage.expiresAt) + 1);
    const { identitySha256 } = read(db, () => inspectExpiredPrivateStage(db, stageId, now()));
    const result = preparePrivateStageClosure(db, { now })({ stageId, identitySha256 });
    assert.equal(result.status, 'closed');
    return part => ({ stageId, objectId: part.uploadId, identitySha256, attemptId: 'part-' + part.uploadId });
  }
  const markerVersion = 'fixture-marker';
  const verifyBoundary = item => ({ namespaceSha256, writerSha256: sha('synthetic write fence'), backupSha256: sha('synthetic restore fence'),
    observation: { status: 'absent', key: item.object.key } });
  const claim = preparePrivateStagePartClaim(db, { namespaceSha256, now, verifyBoundary });
  const settle = preparePrivateStagePartSettlement(db, { namespaceSha256, now, verifyBoundary, async writeMarker(subject, namespace) {
    assert.equal(namespace, namespaceSha256);
    return { status: 'verified', key: subject.object.key, retirementSha256: await privateStagePartMarkerDigest(subject),
      marker: { bytes: 0, sha256: sha(''), r2Version: markerVersion, etag: sha('').slice(0, 32) } };
  } });
  return { db, database, owner, foreign, reserve, ready, seal, claim, settle, markerVersion,
    promote: (stage, operationId, account = owner) => api.commit(account.credential,
      { stageId: stage.stageId, operationId, texts: [{ path: 'main.tex', text: main }] }),
    prototype: (connection = db, ns = namespaceSha256) => preparePrivateStageBalance(connection, { namespaceSha256: ns }) };
}

test('enrolls only with installed guards and tracks standard reserve and promotion without modifying receipts', t => {
  const f = fixture(t);
  const { db } = f;
  const owner = f.owner.principal.accountId;
  const initial = f.reserve('before-enrollment', [['original.png', 16]]);
  const balance = f.prototype();
  assert.equal(read(db, () => balance.readPending(owner)), null);
  assert.deepEqual(balance.enroll(), { status: 'held', reason: 'stage-balance-guards-unproven' });
  db.exec(latexPrivateStageBalanceSchema);
  assert.equal(read(db, () => balance.readPending(owner)), null);

  db.exec('DROP TRIGGER latex_private_creation_closed_write');
  assert.deepEqual(balance.enroll(), { status: 'held', reason: 'stage-balance-guards-unproven' });
  db.exec(latexPrivateCreationClosedAttemptSchema);
  assert.deepEqual(balance.enroll(), { status: 'enrolled', replayed: false });
  assert.deepEqual(balance.enroll(), { status: 'enrolled', replayed: true });
  assert.throws(() => balance.readPending(owner), TypeError);
  assert.throws(() => balance.readAppliedOrder(owner), TypeError);
  assert.deepEqual(read(db, () => balance.readPending(owner)), { stages: 1, bytes: 16 });
  assert.deepEqual(read(db, () => balance.readAppliedOrder(owner)), { status: 'ordered', objectIds: [] });
  const enrolled = read(db, () => balance.readOwnerStages(owner));
  assert.deepEqual(enrolled.stages, [{ id: initial.stageId, bytes: 16 }]);
  assert.match(enrolled.ledgerDigest, /^[a-f0-9]{64}$/u);

  const peer = f.reserve('future-reserve-by-other-owner', [['peer.png', 19]], f.foreign);
  assert.deepEqual(read(db, () => balance.readPending()), { stages: 2, bytes: 35 });
  assert.deepEqual(read(db, () => balance.readPending(owner)), { stages: 1, bytes: 16 });
  const ready = f.ready(peer.uploads[0], f.foreign);
  assert.ok(ready);
  const received = f.promote(peer, 'future-reserve-by-other-owner', f.foreign);
  assert.ok(received.projectId);
  assert.deepEqual(f.promote(peer, 'future-reserve-by-other-owner', f.foreign), received);
  assert.deepEqual(read(db, () => balance.readPending()), { stages: 1, bytes: 16 });
  assert.deepEqual(read(db, () => balance.readOwnerStages(owner)), enrolled);
  assert.equal(db.prepare('SELECT id FROM latex_private_creation_stages WHERE id=?').get(initial.stageId).id, initial.stageId);
  assert.equal(db.prepare('SELECT r2_version AS version FROM latex_private_creation_parts WHERE id=?')
    .get(peer.uploads[0].uploadId).version, ready.r2Version);
  const wrong = f.prototype(db, otherNamespace);
  assert.equal(read(db, () => wrong.readPending()), null);
  assert.equal(read(db, () => wrong.readOwnerStages(owner)), null);
  assert.deepEqual(wrong.enroll(), { status: 'held', reason: 'stage-balance-namespace-mismatch' });

  db.exec('DROP INDEX latex_private_creation_pending_owner');
  db.exec('CREATE INDEX latex_private_creation_pending_owner ON latex_private_creation_stages(owner_id)');
  assert.equal(read(db, () => balance.readPending()), null);
  db.exec('DROP INDEX latex_private_creation_pending_owner');
  db.exec(`CREATE INDEX latex_private_creation_pending_owner ON latex_private_creation_stages(owner_id)
    WHERE promoted_project_id IS NULL`);
  assert.deepEqual(read(db, () => balance.readOwnerStages(owner)), enrolled);

  db.exec('DROP TRIGGER latex_private_stage_balance_reserve');
  db.exec(`CREATE TRIGGER latex_private_stage_balance_reserve AFTER INSERT ON latex_private_creation_stages
    BEGIN SELECT 1; END;`);
  assert.equal(read(db, () => balance.readPending()), null);
  assert.deepEqual(balance.enroll(), { status: 'held', reason: 'stage-balance-guards-unproven' });
});

test('applies only exact durable confirmations once and leaves mixed stages and their original data intact', async t => {
  const f = fixture(t);
  const { db } = f;
  db.exec(latexPrivateStageBalanceSchema);
  const mixed = f.reserve('mixed-stage', [['a.png', 23], ['b.png', 42]]);
  const awaiting = f.reserve('all-unconfirmed', [['c.png', 5], ['d.png', 6]]);
  const [first, sibling] = mixed.uploads;
  const [earlier, later] = awaiting.uploads;
  const ready = f.ready(sibling);
  const mixedRequest = f.seal(mixed);
  const pendingRequest = f.seal(awaiting);
  const firstInput = mixedRequest(first);
  const earlierInput = pendingRequest(earlier);
  const laterInput = pendingRequest(later);
  assert.equal(f.claim(firstInput).status, 'prepared');
  assert.equal((await f.settle(firstInput)).status, 'confirmed');
  const balance = f.prototype();
  assert.deepEqual(balance.enroll(), { status: 'enrolled', replayed: false });
  const totals = () => read(db, () => balance.readPending(f.owner.principal.accountId));
  const ownerLedger = () => read(db, () => balance.readOwnerStages(f.owner.principal.accountId));
  const ownerOrder = () => read(db, () => balance.readAppliedOrder(f.owner.principal.accountId));
  const beforeApplied = ownerLedger();
  assert.deepEqual(totals(), { stages: 2, bytes: 76 });
  assert.equal(f.claim(earlierInput).status, 'prepared');
  assert.deepEqual(await balance.applyConfirmed(earlierInput), { status: 'held', reason: 'stage-balance-receipt-unproven' });
  assert.deepEqual(await balance.applyConfirmed(mixedRequest(sibling)), { status: 'held', reason: 'stage-balance-part-unproven' });
  assert.deepEqual(await balance.applyConfirmed({ ...firstInput, attemptId: 'not-this-attempt' }),
    { status: 'held', reason: 'stage-balance-receipt-unproven' });
  assert.deepEqual(await f.prototype(db, otherNamespace).applyConfirmed(firstInput),
    { status: 'held', reason: 'stage-balance-namespace-mismatch' });
  assert.deepEqual(totals(), { stages: 2, bytes: 76 });

  const marker = db.prepare('SELECT marker_sha256 AS digest FROM latex_private_creation_release_receipts WHERE object_id = ?')
    .get(firstInput.objectId).digest;
  const setDigest = db.prepare('UPDATE latex_private_creation_release_receipts SET marker_sha256 = ? WHERE object_id = ?');
  setDigest.run(sha('different marker'), firstInput.objectId);
  assert.deepEqual(await balance.applyConfirmed(firstInput), { status: 'held', reason: 'stage-balance-receipt-unproven' });
  setDigest.run(marker, firstInput.objectId);

  const parallel = new DatabaseSync(f.database);
  try {
    const applying = balance.applyConfirmed(firstInput);
    const setVersion = parallel.prepare('UPDATE latex_private_creation_release_receipts SET marker_version = ? WHERE object_id = ?');
    setVersion.run('changed-during-read', firstInput.objectId);
    assert.deepEqual(await applying, { status: 'held', reason: 'stage-balance-receipt-changed' });
    setVersion.run(f.markerVersion, firstInput.objectId);
    assert.deepEqual(totals(), { stages: 2, bytes: 76 });

    db.exec(`CREATE TRIGGER simulated_write_failure BEFORE UPDATE ON latex_private_stage_balances
      BEGIN
        SELECT CASE WHEN (SELECT count(*) FROM latex_private_stage_balance_application_order) <> 1
          THEN RAISE(ABORT, 'application witness missing before interruption') END;
        SELECT RAISE(ABORT, 'synthetic interrupted update');
      END;`);
    await assert.rejects(() => balance.applyConfirmed(firstInput), /synthetic interrupted update/u);
    assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_stage_balance_receipts').get().n, 0);
    assert.deepEqual(totals(), { stages: 2, bytes: 76 });
    assert.deepEqual(ownerLedger(), beforeApplied);
    assert.deepEqual(ownerOrder(), { status: 'ordered', objectIds: [] });
    db.exec('DROP TRIGGER simulated_write_failure');

    assert.deepEqual(await balance.applyConfirmed(firstInput), { status: 'applied', releasedBytes: 23, replayed: false });
    const applied = ownerLedger();
    assert.notEqual(applied.ledgerDigest, beforeApplied.ledgerDigest);
    assert.deepEqual(await f.prototype(parallel).applyConfirmed(firstInput), { status: 'applied', releasedBytes: 23, replayed: true });
    assert.deepEqual(ownerLedger(), applied);
    assert.deepEqual(ownerOrder(), { status: 'ordered', objectIds: [firstInput.objectId] });
    assert.deepEqual(totals(), { stages: 2, bytes: 53 });
    assert.equal((await f.settle(earlierInput)).status, 'confirmed');
    assert.deepEqual(totals(), { stages: 2, bytes: 53 });
    assert.equal(f.claim(laterInput).status, 'prepared');
    assert.equal((await f.settle(laterInput)).status, 'confirmed');
    assert.deepEqual(await f.prototype(parallel).applyConfirmed(laterInput), { status: 'applied', releasedBytes: 6, replayed: false });
    assert.deepEqual(totals(), { stages: 2, bytes: 47 });
    assert.deepEqual(await balance.applyConfirmed(earlierInput), { status: 'applied', releasedBytes: 5, replayed: false });
    assert.deepEqual(totals(), { stages: 1, bytes: 42 });
    const final = ownerLedger();
    assert.deepEqual(final.stages, [{ id: mixed.stageId, bytes: 42 }]);
    assert.notEqual(final.ledgerDigest, applied.ledgerDigest);
    const order = { status: 'ordered', objectIds: [firstInput.objectId, laterInput.objectId, earlierInput.objectId] };
    assert.deepEqual(ownerOrder(), order);
    assert.deepEqual(read(parallel, () => f.prototype(parallel).readAppliedOrder(f.owner.principal.accountId, 3)), order);
    assert.deepEqual(read(parallel, () => f.prototype(parallel).readAppliedOrder(f.owner.principal.accountId, 2)), orderHeld);
    assert.deepEqual(read(parallel, () => f.prototype(parallel).readPending()), { stages: 1, bytes: 42 });
    assert.deepEqual(read(parallel, () => f.prototype(parallel).readOwnerStages(f.owner.principal.accountId)), final);
  } finally { parallel.close(); }

  const untouched = db.prepare('SELECT r2_version AS version, etag FROM latex_private_creation_parts WHERE id = ?').get(sibling.uploadId);
  assert.equal(untouched.version, ready.r2Version);
  assert.equal(untouched.etag, ready.etag);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_creation_stages').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_creation_parts').get().n, 4);
});

test('preserves the applied absence chain through migration and debits an exact original generation once', async t => {
  const f = fixture(t);
  const { db } = f;
  const owner = f.owner.principal.accountId;
  const stage = f.reserve('mixed-receipt-versions', [['a-absent.bin', 17], ['b-present.bin', 23], ['c-ready.bin', 31]]);
  const [absent, present, sibling] = stage.uploads;
  const ready = f.ready(sibling);
  const request = f.seal(stage);
  const absentInput = request(absent);
  const presentInput = request(present);
  const balance = f.prototype();
  const totals = () => read(db, () => balance.readPending(owner));
  const appliedDigest = input => db.prepare('SELECT receipt_sha256 AS digest FROM latex_private_stage_balance_receipts WHERE object_id=?')
    .get(input.objectId).digest;
  const chainDigest = () => db.prepare('SELECT receipt_chain_sha256 AS digest FROM latex_private_stage_balance_owners WHERE owner_id=?')
    .get(owner).digest;
  const legacyRecord = id => {
    const claim = db.prepare('SELECT * FROM latex_private_creation_release_claims WHERE object_id=?').get(id);
    const receipt = db.prepare('SELECT * FROM latex_private_creation_release_receipts WHERE object_id=?').get(id);
    return { stageId: claim.stage_id, identitySha256: claim.identity_sha256, partSha256: claim.part_sha256,
      namespaceSha256: claim.namespace_sha256, attemptId: claim.attempt_id, writerSha256: claim.writer_sha256,
      backupSha256: claim.backup_sha256, preparedAt: claim.prepared_at, markerSha256: receipt.marker_sha256,
      markerVersion: receipt.marker_version, markerEtag: receipt.marker_etag, confirmedAt: receipt.confirmed_at };
  };
  const migrate = () => {
    db.exec('BEGIN IMMEDIATE');
    installPrivateStagePartClaimSchema(db);
    db.exec('COMMIT');
  };
  const unproven = { status: 'held', reason: 'stage-balance-receipt-unproven' };
  db.exec(latexPrivateStageBalanceSchema);
  assert.equal(balance.enroll().status, 'enrolled');
  assert.equal(privateStagePartOriginalPinColumns(db), 'legacy');
  assert.equal(f.claim(absentInput).status, 'prepared');
  assert.equal((await f.settle(absentInput)).status, 'confirmed');
  assert.deepEqual(await balance.applyConfirmed(absentInput), { status: 'applied', releasedBytes: 17, replayed: false });
  assert.deepEqual(totals(), { stages: 1, bytes: 54 });
  const legacyDigest = sha(JSON.stringify(['fellow-era/private-stage-balance-receipt/v1', legacyRecord(absentInput.objectId)]));
  const legacyChain = sha(JSON.stringify(['fellow-era/private-stage-balance-applied/v1', null, absentInput.objectId, legacyDigest, 17]));
  assert.equal(appliedDigest(absentInput), legacyDigest);
  assert.equal(chainDigest(), legacyChain);
  const legacyProjection = read(db, () => balance.readOwnerStages(owner));

  migrate();
  assert.equal(privateStagePartOriginalPinColumns(db), 'present');
  assert.deepEqual(await balance.applyConfirmed(absentInput), { status: 'applied', releasedBytes: 17, replayed: true });
  assert.deepEqual(read(db, () => balance.readOwnerStages(owner)), legacyProjection);

  // Supply one synthetic verified receipt through the durable SQL boundary.
  const item = read(db, () => inspectClosedPrivateStagePart(db, presentInput));
  const partSha256 = privateStagePartFingerprint(item);
  const original = { key: item.object.key, bytes: item.object.bytes, sha256: item.object.sha256,
    r2Version: 'fixture:observed-original', etag: sha('observed original').slice(0, 32) };
  const subject = { ...presentInput, partSha256, object: item.object };
  const marker = await privateStagePartMarkerDigest({ ...subject, original, namespaceSha256 });
  db.prepare(`INSERT INTO latex_private_creation_release_claims (object_id, stage_id, identity_sha256, part_sha256,
    namespace_sha256, attempt_id, writer_sha256, backup_sha256, prepared_at, original_version, original_etag)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(presentInput.objectId, presentInput.stageId, presentInput.identitySha256, partSha256, namespaceSha256,
      presentInput.attemptId, sha('closed writer'), sha('restore boundary'), item.closedAt, original.r2Version, original.etag);
  db.prepare('INSERT INTO latex_private_creation_release_receipts VALUES (?, ?, ?, ?, ?)')
    .run(presentInput.objectId, await privateStagePartMarkerDigest(subject), f.markerVersion, sha('').slice(0, 32), item.closedAt);
  const setDigest = db.prepare('UPDATE latex_private_creation_release_receipts SET marker_sha256=? WHERE object_id=?');
  const setVersion = db.prepare('UPDATE latex_private_creation_release_receipts SET marker_version=? WHERE object_id=?');
  assert.deepEqual(await balance.applyConfirmed(presentInput), unproven);
  setDigest.run(await privateStagePartMarkerDigest({ ...subject, original, namespaceSha256: otherNamespace }), presentInput.objectId);
  assert.deepEqual(await balance.applyConfirmed(presentInput), unproven);
  setDigest.run(marker, presentInput.objectId);
  setVersion.run(original.r2Version, presentInput.objectId);
  assert.deepEqual(await balance.applyConfirmed(presentInput), unproven);
  setVersion.run(f.markerVersion, presentInput.objectId);
  db.exec('DROP TRIGGER latex_private_creation_original_pin');
  assert.deepEqual(await balance.applyConfirmed(presentInput), unproven);
  assert.deepEqual(await balance.applyConfirmed(absentInput), { status: 'applied', releasedBytes: 17, replayed: true });
  assert.equal(totals(), null);
  migrate();
  assert.deepEqual(totals(), { stages: 1, bytes: 54 });
  assert.throws(() => db.prepare('UPDATE latex_private_creation_release_claims SET original_etag=? WHERE object_id=?')
    .run(sha('another original generation').slice(0, 32), presentInput.objectId), /original generation pinned/u);

  const observedDigest = sha(JSON.stringify(['fellow-era/private-stage-balance-receipt/v2', legacyRecord(presentInput.objectId),
    [original.key, original.bytes, original.sha256, original.r2Version, original.etag]]));
  const observedChain = sha(JSON.stringify(['fellow-era/private-stage-balance-applied/v1', legacyChain,
    presentInput.objectId, observedDigest, 23]));
  assert.deepEqual(await balance.applyConfirmed(presentInput), { status: 'applied', releasedBytes: 23, replayed: false });
  assert.deepEqual(totals(), { stages: 1, bytes: 31 });
  assert.equal(appliedDigest(absentInput), legacyDigest);
  assert.equal(appliedDigest(presentInput), observedDigest);
  assert.equal(chainDigest(), observedChain);
  const after = read(db, () => balance.readOwnerStages(owner));
  const reopened = new DatabaseSync(f.database);
  try {
    const reopenedBalance = f.prototype(reopened);
    assert.deepEqual(await reopenedBalance.applyConfirmed(absentInput), { status: 'applied', releasedBytes: 17, replayed: true });
    assert.deepEqual(await reopenedBalance.applyConfirmed(presentInput), { status: 'applied', releasedBytes: 23, replayed: true });
    assert.deepEqual(read(reopened, () => reopenedBalance.readOwnerStages(owner)), after);
    const parts = reopened.prepare('SELECT r2_version AS version, etag FROM latex_private_creation_parts WHERE stage_id=? ORDER BY path')
      .all(stage.stageId).map(row => ({ ...row }));
    assert.deepEqual(parts, [{ version: null, etag: null }, { version: null, etag: null }, { version: ready.r2Version, etag: ready.etag }]);
  } finally { reopened.close(); }
});

test('holds stage balance credit when only one original-generation column exists', async t => {
  const f = fixture(t);
  const { db } = f;
  db.exec(latexPrivateStageBalanceSchema);
  const stage = f.reserve('partial-pin-schema', [['original.png', 16]]);
  const part = f.seal(stage)(stage.uploads[0]);
  assert.equal(f.claim(part).status, 'prepared');
  assert.equal((await f.settle(part)).status, 'confirmed');
  const balance = f.prototype();
  assert.equal(balance.enroll().status, 'enrolled');
  db.exec('ALTER TABLE latex_private_creation_release_claims ADD COLUMN original_version TEXT');
  assert.equal(privateStagePartOriginalPinColumns(db), 'incomplete');
  assert.deepEqual(await balance.applyConfirmed(part), { status: 'held', reason: 'stage-balance-receipt-unproven' });
  assert.equal(read(db, () => balance.readPending()), null);
});

test('cold enrollment refuses owner and service overflow without incomplete debt', t => {
  const f = fixture(t);
  const { db } = f;
  db.exec(latexPrivateStageBalanceSchema);
  const insert = db.prepare("INSERT INTO latex_private_creation_stages VALUES (?, ?, ?, 'browser', ?, '{}', ?, 3, 1, NULL)");
  const marker = sha('seed metadata');
  for (let index = 0; index < 4; index++) insert.run('stage-' + index, 'owner', 'op-' + index, marker, marker);
  const balance = f.prototype();
  assert.deepEqual(balance.enroll(), { status: 'held', reason: 'stage-balance-cold-source-over-cap' });
  db.prepare('DELETE FROM latex_private_creation_stages WHERE owner_id=?').run('owner');
  for (let index = 0; index < 65; index++) insert.run('stage-' + index, 'owner-' + index, 'op-' + index, marker, marker);
  assert.deepEqual(balance.enroll(), { status: 'held', reason: 'stage-balance-cold-source-over-cap' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_stage_balances').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_stage_balance_scope').get().n, 0);
});

test('legacy enrolled writers keep their prior projection and can apply receipts without inventing order', async t => {
  const f = fixture(t);
  const { db } = f;
  const owner = f.owner.principal.accountId;
  db.exec(latexPrivateStageBalanceSchema);
  const stage = f.reserve('legacy-stage', [['a.png', 11], ['b.png', 13]]);
  // Reproduce the prior enrollment layout before opening the new operator.
  db.prepare('INSERT INTO latex_private_stage_balances VALUES (?,?,?)').run(stage.stageId, owner, 24);
  db.prepare('INSERT INTO latex_private_stage_balance_scope VALUES (1,?,?)').run(namespaceSha256, sha('legacy enrollment'));
  const seal = f.seal(stage);
  const [first, second] = stage.uploads.map(seal);
  const balance = f.prototype();
  for (const input of [first, second]) {
    assert.equal(f.claim(input).status, 'prepared');
    assert.equal((await f.settle(input)).status, 'confirmed');
  }
  assert.equal((await balance.applyConfirmed(second)).status, 'applied');
  assert.deepEqual(balance.enroll(), { status: 'enrolled', replayed: true });
  assert.deepEqual(read(db, () => balance.readAppliedOrder(owner)), { status: 'legacy' });
  assert.equal((await balance.applyConfirmed(first)).status, 'applied');
  assert.deepEqual(read(db, () => balance.readAppliedOrder(owner)), { status: 'legacy' });
  assert.deepEqual(read(db, () => balance.readPending(owner)), { stages: 0, bytes: 0 });
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'latex_private_stage_balance_application_order'").get(), undefined);
});

test('ordered proof holds gaps, missing receipts, foreign owner rows, and replaced guards', async t => {
  const f = fixture(t);
  const { db } = f;
  const owner = f.owner.principal.accountId;
  const foreign = f.foreign.principal.accountId;
  db.exec(latexPrivateStageBalanceSchema);
  const balance = f.prototype();
  assert.equal(balance.enroll().status, 'enrolled');
  const stage = f.reserve('ordered-stage', [['one.png', 11], ['two.png', 13]]);
  const seal = f.seal(stage);
  const [first, second] = stage.uploads.map(seal);
  for (const input of [first, second]) {
    assert.equal(f.claim(input).status, 'prepared');
    assert.equal((await f.settle(input)).status, 'confirmed');
  }
  assert.equal((await balance.applyConfirmed(first)).status, 'applied');
  assert.deepEqual(read(db, () => balance.readAppliedOrder(owner)), { status: 'ordered', objectIds: [first.objectId] });
  const trigger = db.prepare('SELECT sql FROM sqlite_schema WHERE type = ? AND name = ?');
  const updateGuard = 'latex_private_stage_balance_order_update';
  const deleteGuard = 'latex_private_stage_balance_order_delete';
  const appendGuard = 'latex_private_stage_balance_record_application';
  const alterOrdinal = db.prepare('UPDATE latex_private_stage_balance_application_order SET ordinal = 2');
  const alterOwner = db.prepare('UPDATE latex_private_stage_balance_application_order SET owner_id = ?');
  function corrupt(removedGuard, mutate) {
    read(db, () => {
      const { sql } = trigger.get('trigger', removedGuard);
      db.exec('DROP TRIGGER ' + removedGuard);
      mutate();
      db.exec(sql);
      assert.deepEqual(balance.readAppliedOrder(owner), orderHeld);
    });
  }
  assert.throws(() => alterOrdinal.run(), /application order is immutable/u);
  corrupt(updateGuard, () => alterOrdinal.run());
  corrupt(updateGuard, () => alterOwner.run(foreign));
  corrupt(deleteGuard, () => db.exec('DELETE FROM latex_private_stage_balance_application_order'));
  read(db, () => {
    db.prepare('INSERT INTO latex_private_stage_balance_owners VALUES (?,?)').run(foreign, sha('foreign chain'));
    assert.deepEqual(balance.readAppliedOrder(owner), orderHeld);
  });
  db.exec('DROP TRIGGER ' + appendGuard);
  db.exec(`CREATE TRIGGER ${appendGuard} AFTER INSERT ON latex_private_stage_balance_receipts BEGIN SELECT 1; END;`);
  assert.deepEqual(read(db, () => balance.readAppliedOrder(owner)), orderHeld);
  assert.deepEqual(await balance.applyConfirmed(second), orderHeld);
  assert.deepEqual(read(db, () => balance.readPending(owner)), { stages: 1, bytes: 13 });
});
