import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLatexAccountBackup, inspectVerifiedLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { inspectExpiredPrivateStage, inspectExpiredPrivateUpload } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { inspectArchivedPrivateRecoveryStages, prepareDetachedPrivateRecoveryStages } from '../../scripts/latex-account-private-recovery-stage.mjs';
import { prepareCreditedPrivateRecoveryDebt, prepareCreditedPrivateRecoveryStage } from '../../scripts/latex-account-private-recovery-stage-credit.mjs';
import { prepareOrdinaryPrivateRetirementSettlement } from '../../scripts/latex-account-private-retirement-settlement.mjs';
import { preparePrivateStageBalance, privateStageBalanceReceiptFingerprint } from '../../scripts/latex-account-private-stage-balance.mjs';
import { preparePrivateStageClosure, preparePrivateStagePartClaim, preparePrivateStagePartSettlement } from '../../scripts/latex-account-private-stage-closure.mjs';
import { prepareLatexQuotaObjects } from '../../scripts/latex-account-quota-objects.mjs';
import { preparePrivateUploadClosure } from '../../scripts/latex-account-private-upload-closure.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { privateStagePartMarkerDigest } from '../../tools/latex-private-retirement-marker.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceNamespaceSha256 = sha('synthetic original bucket');
const targetNamespaceSha256 = sha('synthetic retained-only bucket');
const held = { code: 'account-recovery-copy-held', reason: 'unverified-credited-private-stage' };
const projectId = 'stage-credit-recovery-fixture';
const retiredProjectId = projectId + '-retired';
const title = 'Synthetic credited stage';
const body = '\\documentclass{article}\\begin{document}Test\\end{document}';

function read(db, exercise) {
  db.exec('BEGIN');
  try { return exercise(); }
  finally { db.exec('ROLLBACK'); }
}

function stagedLedger(t, { legacyOrder = false, subjects = ['archive-owner'], startAt = 1_790_000_000_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fellowera-credited-stage-recovery-'));
  const database = join(dir, 'account.sqlite');
  let time = startAt;
  const now = () => time;
  const sessions = openLatexAccountSessions(database, now);
  const identities = new Map(subjects.map(subject => {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, { issuer: 'https://identity.example.test', subject }, { state: login.state });
    const principal = sessions.principal(token);
    assert.ok(principal);
    return [principal.accountId, { principal,
      credential: { kind: 'browser', sessionToken: token, checkpointOwner: accountCheckpointOwner(token, principal) } }];
  }));
  sessions.close();
  const accountIds = [...identities.keys()];
  assert.equal(accountIds.length, subjects.length);
  const [ownerId] = accountIds;
  const projectIds = accountIds.map((_, index) => index === 0 ? projectId : projectId + '-' + index);
  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32),
    projectIds: [...projectIds, retiredProjectId], trackWrites: true }, { now, audience: 'https://account.example.test' });
  const store = openLatexCloudStore(database, { now, privateAssetAuthority: authority,
    quotaUsagePilot: { accountIds, enforce: true, retirementReceiptNamespace: sourceNamespaceSha256, detachedStageBalance: true },
    privateCreationPilot: { accountIds, maxPendingOwnerBytes: 10_000, maxPendingServiceBytes: 20_000 } });
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const provision = (projectId, ownerId) =>
    store.provisionProject({ projectId, title, ownerId, members: [], payload: blankLatexAccountStarter(title) }).receipt;
  const [sourceHead] = accountIds.map((ownerId, index) => provision(projectIds[index], ownerId));
  db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  const originalBalance = preparePrivateStageBalance(db, { namespaceSha256: sourceNamespaceSha256 });
  assert.deepEqual(originalBalance.enroll(), { status: 'enrolled', replayed: false });
  if (legacyOrder) db.exec(`DROP TRIGGER latex_private_stage_balance_record_application;
    DROP TABLE latex_private_stage_balance_application_order;`);
  const { enrollmentSha256 } = read(db, () => originalBalance.readEnrollment());
  const bounds = { sourceNamespaceSha256, enrollmentSha256, targetNamespaceSha256 };
  const stages = store.privateProjectCreation;
  const reserve = (operationId, files, accountId = ownerId) => stages.reserve(identities.get(accountId).credential,
    { operationId, manifest: { title, main: 'main.tex', engine: 'pdflatex', files: [
      { path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(body), sha256: sha(body) },
      ...files.map(([path, bytes, fill]) => ({ path, kind: 'asset', bytes, sha256: sha(Buffer.alloc(bytes, fill)) })),
    ] } });
  function admitWrite({ uploadId, bytes }, accountId = ownerId) {
    const { writeReceipt } = stages.uploadDecision(identities.get(accountId).credential, { action: 'begin-upload', uploadId, bytes });
    assert.ok(writeReceipt);
    return () => store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' });
  }
  function ready({ uploadId, bytes, sha256 }, accountId = ownerId) {
    const { credential } = identities.get(accountId);
    const { intent } = stages.uploadDecision(credential, { action: 'authorize-confirm', uploadId });
    assert.ok(stages.uploadDecision(credential, { action: 'commit-upload', uploadId, intent, observed: {
      key: 'staged/' + uploadId, bytes, sha256, r2Version: 'ready-source-version', etag: sha256.slice(0, 32),
    } }));
  }
  function reserveOrdinary(operationId, bytes, target = projectId) {
    const { principal, credential } = identities.get(ownerId);
    const session = accountSessionDigest(credential.sessionToken);
    const { snapshotId, snapshotRevision } = target === projectId ? sourceHead : provision(target, ownerId);
    const sha256 = sha(operationId);
    const reserved = store.privateAssets.reserveUpload(principal, session, target, snapshotRevision, operationId,
      { path: 'ordinary.png', snapshotId, byteLength: bytes, sha256 });
    assert.equal(reserved.status, 201);
    const { uploadId } = reserved;
    const { writeReceipt } = store.privateAssets.uploadDecision(principal, session, { action: 'begin-upload', uploadId, bytes });
    assert.ok(writeReceipt);
    return { ...reserved, bytes, sha256, finish: () => store.finishPrivateAssetWrite({ uploadId, writeReceipt, outcome: 'settled' }),
      remove: () => store.deleteProject(principal, { projectId: target, operationId: 'retire-' + operationId, expectedRevision: snapshotRevision }) };
  }
  function seal(stage) {
    const { stageId } = stage;
    time = Math.max(time, Date.parse(stage.expiresAt));
    const { identitySha256 } = read(db, () => inspectExpiredPrivateStage(db, stageId, now()));
    assert.equal(preparePrivateStageClosure(db, { now })({ stageId, identitySha256 }).status, 'closed');
    return { stageId, identitySha256 };
  }
  let markerWrites = 0;
  async function confirm(closure, part, index, absent = false) {
    const original = { key: 'staged/' + part.uploadId, bytes: part.bytes, sha256: part.sha256,
      r2Version: 'original-source-version-' + index, etag: part.sha256.slice(0, 32) };
    const input = { ...closure, objectId: part.uploadId, attemptId: 'applied-credit-' + index };
    const verifyBoundary = () => ({ namespaceSha256: sourceNamespaceSha256,
      writerSha256: sha('old writer fence'), backupSha256: sha('old restore catalog boundary'),
      observation: absent ? { status: 'absent', key: original.key } : { status: 'present', ...original } });
    const options = { namespaceSha256: sourceNamespaceSha256, now, verifyBoundary };
    time++;
    const prepared = preparePrivateStagePartClaim(db, options)(input);
    assert.equal(prepared.status, 'prepared');
    time++;
    const settle = preparePrivateStagePartSettlement(db, { ...options, async writeMarker(subject, namespace) {
      assert.equal(namespace, sourceNamespaceSha256);
      assert.deepEqual(subject.original, absent ? undefined : original);
      markerWrites++;
      return { status: 'verified', key: original.key, retirementSha256: await privateStagePartMarkerDigest(subject),
        marker: { bytes: 0, sha256: sha(''), r2Version: 'old-bucket-empty-marker-' + index, etag: 'd41d8cd98f00b204e9800998ecf8427e' } };
    } });
    const receipt = await settle(input);
    assert.equal(receipt.status, 'confirmed');
    return { input, original, preparedAt: prepared.preparedAt, confirmedAt: receipt.confirmedAt };
  }
  async function apply(credits) {
    for (const { input, original } of credits) {
      assert.deepEqual(await originalBalance.applyConfirmed(input), { status: 'applied', releasedBytes: original.bytes, replayed: false });
    }
  }
  function capture(capturedAt = time + 20) {
    const prepare = (policy = bounds, connection = db) => prepareCreditedPrivateRecoveryStage(connection, capturedAt, accountIds, policy);
    const quota = (stageBalance, connection = db, accountId = ownerId) => prepareLatexQuotaObjects(connection, { now: () => capturedAt,
      ...(stageBalance && { retirementReceiptNamespace: stageBalance.namespaceSha256, stageBalance }) }).read(accountId);
    return { capturedAt, prepare, quota };
  }
  return { db, database, dir, ownerId, accountIds, originalBalance, bounds, reserve, reserveOrdinary, admitWrite, ready, seal, confirm, apply,
    capture, now, advanceClock: () => { time++; }, markerWrites: () => markerWrites };
}

async function fixture(t, { absent = false, creditCount = 1, retainedSibling = true, readySibling = true, reverseApplication = false,
  legacyOrder = false } = {}) {
  const ledger = stagedLedger(t, { legacyOrder });
  const files = [
    ['original.png', 61, 5],
    ...(creditCount > 1 ? [['second.png', 37, 3]] : []),
    ...(creditCount > 2 ? [['third.png', 17, 1]] : []),
    ...(retainedSibling ? [['ready.png', 79, 7]] : []),
  ];
  const reserve = operationId => ledger.reserve(operationId, files);
  const stage = reserve('verified-credit');
  const reclaimable = stage.uploads.filter(part => part.path !== 'ready.png');
  const [debited] = reclaimable;
  const sibling = stage.uploads.find(part => part.path === 'ready.png');
  const finishOriginal = ledger.admitWrite(debited);
  for (const part of reclaimable.slice(1)) ledger.admitWrite(part)();
  if (sibling) {
    ledger.admitWrite(sibling)();
    if (readySibling) ledger.ready(sibling);
  }
  const closure = ledger.seal(stage);
  ledger.advanceClock();
  finishOriginal();
  const confirmed = [];
  for (const [index, part] of reclaimable.entries()) confirmed.push(await ledger.confirm(closure, part, index, absent));
  const applied = reverseApplication ? [...confirmed].reverse() : confirmed;
  await ledger.apply(applied);
  const [{ original, input, preparedAt }] = confirmed;
  return { ...ledger, ...ledger.capture(), stage, original, input, sibling, debited, reserve, preparedAt, applied };
}

function expectedRecoveryDigest(f, remaining, proofVersion = f.applied.length) {
  const { sha256: stageSha256 } = inspectArchivedPrivateRecoveryStages(f.db, f.capturedAt, f.accountIds);
  const appliedHash = f.db.prepare('SELECT receipt_sha256 AS digest FROM latex_private_stage_balance_receipts WHERE object_id=?');
  const { digest: chain } = f.db.prepare('SELECT receipt_chain_sha256 AS digest FROM latex_private_stage_balance_owners').get();
  const receipts = f.applied.map(({ input }) => appliedHash.get(input.objectId).digest);
  const format = 'fellowera-credited-private-stage-recovery-v' + proofVersion;
  return sha(JSON.stringify([format, f.capturedAt, stageSha256, sourceNamespaceSha256, f.bounds.enrollmentSha256,
    targetNamespaceSha256, proofVersion === 1 ? receipts[0] : receipts, chain, remaining]));
}

test('restores the exact partial credit from an existing v2 source marker while retaining the ready sibling charge', async t => {
  const f = await fixture(t, { legacyOrder: true });
  const { sha256, verify } = read(f.db, () => {
    const proof = f.prepare();
    assert.equal(proof.sha256, expectedRecoveryDigest(f, 79));
    const usage = f.quota(proof.stageBalance);
    assert.deepEqual(usage, f.quota(f.originalBalance));
    assert.equal(usage.detachedExpiredBytes, 79);
    assert.equal(f.quota().detachedExpiredBytes, 140);
    assert.equal(proof.hasTrackedPart(f.debited.uploadId), true);
    assert.equal(proof.hasTrackedPart(f.sibling.uploadId), true);
    assert.equal(proof.hasTrackedPart('unknown'), false);
    assert.throws(() => prepareDetachedPrivateRecoveryStages(f.db, f.capturedAt, f.accountIds), {
      code: 'account-recovery-copy-held', reason: 'unverified-detached-private-stage-debt',
    });
    proof.verify(f.ownerId, usage);
    assert.throws(() => proof.verify(f.ownerId, { ...usage, detachedExpiredBytes: 78 }), held);
    assert.throws(() => proof.verify(f.ownerId, { ...usage, unrootedBytes: 1 }), held);
    return proof;
  });
  assert.match(sha256, /^[a-f0-9]{64}$/u);
  assert.throws(() => verify(f.ownerId, { detachedPendingBytes: 0, detachedExpiredBytes: 79, unrootedBytes: 0, pendingReleaseBytes: 0 }), held);
  f.db.exec('DROP INDEX latex_snapshot_refs_by_asset; DROP INDEX latex_working_refs_by_asset;');
  const reopened = new DatabaseSync(f.database, { readOnly: true });
  try {
    read(reopened, () => {
      const proof = f.prepare(f.bounds, reopened);
      assert.equal(proof.sha256, sha256);
      proof.verify(f.ownerId, f.quota(proof.stageBalance, reopened));
    });
  } finally { reopened.close(); }
  assert.equal(f.markerWrites(), 1);
});

test('holds mismatched namespace, recomputed corrupt marker, changed balance and unproven capture chronology', async t => {
  const f = await fixture(t, { legacyOrder: true });
  for (const overrides of [{ sourceNamespaceSha256: sha('wrong old bucket') }, { enrollmentSha256: sha('wrong enrollment') },
    { targetNamespaceSha256: sourceNamespaceSha256 }]) {
    assert.throws(() => read(f.db, () => f.prepare({ ...f.bounds, ...overrides })), held);
  }
  function rejects(change) {
    assert.throws(() => read(f.db, () => { change(); f.prepare(); }), held);
  }
  function updateProofAfterReceiptChange() {
    const receipt = f.db.prepare(`SELECT c.stage_id AS stageId,c.identity_sha256 AS identitySha256,c.part_sha256 AS partSha256,
      c.namespace_sha256 AS namespaceSha256,c.attempt_id AS attemptId,c.writer_sha256 AS writerSha256,c.backup_sha256 AS backupSha256,
      c.prepared_at AS preparedAt,r.marker_sha256 AS markerSha256,r.marker_version AS markerVersion,r.marker_etag AS markerEtag,
      r.confirmed_at AS confirmedAt FROM latex_private_creation_release_claims c JOIN latex_private_creation_release_receipts r USING(object_id)`).get();
    const receiptSha = privateStageBalanceReceiptFingerprint(receipt, f.original);
    const chain = sha(JSON.stringify(['fellow-era/private-stage-balance-applied/v1', null, f.input.objectId, receiptSha, f.debited.bytes]));
    f.db.prepare('UPDATE latex_private_stage_balance_receipts SET receipt_sha256=?').run(receiptSha);
    f.db.prepare('UPDATE latex_private_stage_balance_owners SET receipt_chain_sha256=?').run(chain);
  }
  rejects(() => {
    f.db.prepare('UPDATE latex_private_creation_release_receipts SET marker_sha256=?').run(sha('fabricated zero marker'));
    updateProofAfterReceiptChange();
  });
  rejects(() => {
    f.db.prepare('UPDATE latex_private_creation_release_receipts SET confirmed_at=?').run(f.capturedAt + 1);
    updateProofAfterReceiptChange();
  });
  rejects(() => f.db.prepare('UPDATE latex_private_asset_write_tracking SET last_settled_at=? WHERE object_id=?')
    .run(f.preparedAt + 1, f.debited.uploadId));
  rejects(() => f.db.exec('UPDATE latex_private_stage_balances SET remaining_bytes=remaining_bytes+1'));
  rejects(() => f.db.prepare('UPDATE latex_private_stage_balance_owners SET receipt_chain_sha256=?').run(sha('different chain')));
  rejects(() => f.db.exec('DELETE FROM latex_private_stage_balance_receipts'));
  read(f.db, () => f.prepare());
  f.reserve('extra-stage');
  assert.throws(() => read(f.db, () => f.prepare()), held);
});

test('holds a genuine applied absence-marker v1 credit in the original-present profile', async t => {
  const f = await fixture(t, { absent: true });
  assert.equal(read(f.db, () => f.quota(f.originalBalance).detachedExpiredBytes), 79);
  assert.throws(() => read(f.db, () => f.prepare()), held);
  assert.equal(f.markerWrites(), 1);
});

test('restores two v2 credits applied in reverse confirmation order and preserves a ready sibling', async t => {
  const f = await fixture(t, { creditCount: 2, reverseApplication: true, legacyOrder: true });
  const [earlierApplication, laterApplication] = f.applied;
  assert.ok(earlierApplication.confirmedAt > laterApplication.confirmedAt);
  read(f.db, () => {
    const { sha256, stageBalance, verify } = f.prepare();
    const usage = f.quota(stageBalance);
    assert.equal(sha256, expectedRecoveryDigest(f, 79));
    assert.equal(usage.detachedExpiredBytes, 79);
    assert.equal(f.quota().detachedExpiredBytes, 177);
    assert.deepEqual(usage, f.quota(f.originalBalance));
    assert.deepEqual(stageBalance.readOwnerStages(f.ownerId).stages, [{ id: f.stage.stageId, bytes: 79 }]);
    verify(f.ownerId, usage);
  });
  assert.throws(() => read(f.db, () => {
    f.db.prepare('UPDATE latex_private_stage_balance_owners SET receipt_chain_sha256=?').run(sha('neither application order'));
    f.prepare();
  }), held);
  assert.throws(() => read(f.db, () => {
    f.db.prepare('DELETE FROM latex_private_stage_balance_receipts WHERE object_id=?').run(earlierApplication.input.objectId);
    f.prepare();
  }), held);
  assert.throws(() => read(f.db, () => {
    f.db.prepare('UPDATE latex_private_creation_release_claims SET namespace_sha256=? WHERE object_id=?')
      .run(sha('unknown original provider'), laterApplication.input.objectId);
    f.prepare();
  }), held);
  assert.equal(f.markerWrites(), 2);
});

test('restores two credited parts at zero only when no stage balance row survives', async t => {
  const f = await fixture(t, { creditCount: 2, retainedSibling: false });
  read(f.db, () => {
    const proof = f.prepare();
    const quota = f.quota(proof.stageBalance);
    assert.equal(proof.sha256, expectedRecoveryDigest(f, 0));
    assert.equal(quota.detachedExpiredBytes, 0);
    assert.equal(f.quota().detachedExpiredBytes, 98);
    assert.deepEqual(quota, f.quota(f.originalBalance));
    assert.deepEqual(proof.stageBalance.readOwnerStages(f.ownerId).stages, []);
    proof.verify(f.ownerId, quota);
    for (const { uploadId } of f.stage.uploads) assert.equal(proof.hasTrackedPart(uploadId), true);
  });
  assert.throws(() => read(f.db, () => {
    f.db.prepare('INSERT INTO latex_private_stage_balances VALUES (?,?,?)').run(f.stage.stageId, f.ownerId, 1);
    f.prepare();
  }), held);
});

test('holds a third legacy credit without application order and an unsupported legacy sibling', async t => {
  const three = await fixture(t, { creditCount: 3, retainedSibling: false, legacyOrder: true });
  assert.equal(three.markerWrites(), 3);
  assert.equal(read(three.db, () => three.quota(three.originalBalance).detachedExpiredBytes), 0);
  assert.throws(() => read(three.db, () => three.prepare()), held);
  const unfinishedSibling = await fixture(t, { creditCount: 2, readySibling: false, legacyOrder: true });
  assert.equal(read(unfinishedSibling.db, () => unfinishedSibling.quota(unfinishedSibling.originalBalance).detachedExpiredBytes), 79);
  assert.throws(() => read(unfinishedSibling.db, () => unfinishedSibling.prepare()), held);
});

test('restores three witnessed credits in application order with a charged sibling and rejects an altered witness', async t => {
  const f = await fixture(t, { creditCount: 3, reverseApplication: true, readySibling: false });
  const appliedIds = f.applied.map(({ input }) => input.objectId);
  assert.ok(f.applied[0].confirmedAt > f.applied[2].confirmedAt);
  read(f.db, () => {
    assert.deepEqual(f.originalBalance.readAppliedOrder(f.ownerId), { status: 'ordered', objectIds: appliedIds });
    const proof = f.prepare();
    assert.equal(proof.sha256, expectedRecoveryDigest(f, 79, 3));
    const usage = f.quota(proof.stageBalance);
    assert.equal(usage.detachedExpiredBytes, 79);
    assert.equal(f.quota().detachedExpiredBytes, 194);
    assert.deepEqual(usage, f.quota(f.originalBalance));
    proof.verify(f.ownerId, usage);
  });
  const tamper = (action, mutate) => read(f.db, () => {
    const name = 'latex_private_stage_balance_order_' + action;
    const { sql } = f.db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name);
    f.db.exec('DROP TRIGGER ' + name);
    mutate();
    f.db.exec(sql);
    return f.prepare();
  });
  assert.throws(() => tamper('update', () => {
    const move = f.db.prepare('UPDATE latex_private_stage_balance_application_order SET ordinal=? WHERE object_id=?');
    move.run(10, appliedIds[0]);
    move.run(1, appliedIds[1]);
    move.run(2, appliedIds[0]);
  }), held);
  assert.throws(() => tamper('delete', () => {
    f.db.prepare('DELETE FROM latex_private_stage_balance_application_order WHERE object_id=?').run(appliedIds[1]);
  }), held);
  assert.equal(f.markerWrites(), 3);
});

test('restores a fully released witnessed stage and preserves its applied order on reopening', async t => {
  const f = await fixture(t, { creditCount: 3, retainedSibling: false });
  const check = db => read(db, () => {
    const proof = f.prepare(f.bounds, db);
    assert.equal(proof.sha256, expectedRecoveryDigest({ ...f, db }, 0, 3));
    assert.deepEqual(proof.stageBalance.readOwnerStages(f.ownerId).stages, []);
    assert.equal(f.quota(proof.stageBalance, db).detachedExpiredBytes, 0);
    assert.equal(f.quota(undefined, db).detachedExpiredBytes, 115);
    proof.verify(f.ownerId, f.quota(proof.stageBalance, db));
  });
  check(f.db);
  const reopened = new DatabaseSync(f.database, { readOnly: true });
  try { check(reopened); }
  finally { reopened.close(); }
  assert.equal(f.markerWrites(), 3);
});

test('restores interleaved credits for two stages and keeps every credited and uncredited stage charge exact', async t => {
  const f = stagedLedger(t);
  const fullyReleased = f.reserve('fully-released', [['one.png', 31, 1], ['two.png', 37, 2]]);
  const partlyReleased = f.reserve('partly-released',
    [['credited.png', 43, 3], ['retained-ready.png', 47, 4], ['retained-pending.png', 53, 5]]);
  for (const part of [...fullyReleased.uploads, ...partlyReleased.uploads]) f.admitWrite(part)();
  f.ready(partlyReleased.uploads.find(part => part.path === 'retained-ready.png'));
  const closureA = f.seal(fullyReleased);
  const closureB = f.seal(partlyReleased);
  const firstA = await f.confirm(closureA, fullyReleased.uploads[0], 0);
  const secondA = await f.confirm(closureA, fullyReleased.uploads[1], 1);
  const creditB = await f.confirm(closureB, partlyReleased.uploads.find(part => part.path === 'credited.png'), 2);
  const applied = [secondA, creditB, firstA];
  await f.apply(applied);
  const live = f.reserve('untouched-live-stage', [['pending.png', 29, 6]]);

  const balances = [{ id: partlyReleased.stageId, bytes: 100 }, { id: live.stageId, bytes: 29 }]
    .sort((left, right) => left.id < right.id ? -1 : 1);
  const activeCapture = f.capture();
  const digest = read(f.db, () => {
    assert.ok(activeCapture.capturedAt < Date.parse(live.expiresAt));
    assert.deepEqual(f.originalBalance.readAppliedOrder(f.ownerId), {
      status: 'ordered', objectIds: applied.map(({ input }) => input.objectId),
    });
    const original = activeCapture.quota(f.originalBalance);
    assert.deepEqual([original.detachedPendingBytes, original.detachedExpiredBytes, original.totalBytes], [29, 100, 129]);
    assert.deepEqual(f.originalBalance.readOwnerStages(f.ownerId).stages, balances);
    const raw = activeCapture.quota();
    assert.deepEqual([raw.detachedPendingBytes, raw.detachedExpiredBytes, raw.totalBytes], [29, 211, 240]);
    const foreign = preparePrivateStageBalance(f.db, { namespaceSha256: sha('unrelated provider') });
    assert.deepEqual(activeCapture.quota(foreign), raw);
    assert.throws(() => activeCapture.prepare({ ...f.bounds, sourceNamespaceSha256: foreign.namespaceSha256 }), held);
    const proof = activeCapture.prepare();
    const usage = activeCapture.quota(proof.stageBalance);
    assert.deepEqual(usage, original);
    assert.deepEqual(proof.stageBalance.readOwnerStages(f.ownerId).stages, balances);
    for (const { uploadId } of [...fullyReleased.uploads, ...partlyReleased.uploads, ...live.uploads]) {
      assert.equal(proof.hasTrackedPart(uploadId), true);
    }
    proof.verify(f.ownerId, usage);
    return proof.sha256;
  });
  const reopened = new DatabaseSync(f.database, { readOnly: true });
  try {
    read(reopened, () => {
      const proof = activeCapture.prepare(f.bounds, reopened);
      assert.equal(proof.sha256, digest);
      proof.verify(f.ownerId, activeCapture.quota(proof.stageBalance, reopened));
    });
  } finally { reopened.close(); }

  function shiftByte(fromStage, toStage) {
    const adjust = f.db.prepare('UPDATE latex_private_stage_balances SET remaining_bytes=remaining_bytes+? WHERE stage_id=?');
    assert.equal(adjust.run(-1, fromStage.stageId).changes, 1);
    assert.equal(adjust.run(1, toStage.stageId).changes, 1);
  }
  read(f.db, () => {
    f.db.prepare('INSERT INTO latex_private_stage_balances VALUES (?,?,1)').run(fullyReleased.stageId, f.ownerId);
    assert.equal(f.db.prepare('UPDATE latex_private_stage_balances SET remaining_bytes=remaining_bytes-1 WHERE stage_id=?')
      .run(partlyReleased.stageId).changes, 1);
    const projected = activeCapture.quota(f.originalBalance);
    assert.deepEqual([projected.detachedPendingBytes, projected.detachedExpiredBytes, projected.totalBytes], [29, 100, 129]);
    assert.throws(() => activeCapture.prepare(), held);
  });
  const expiredCapture = f.capture(Date.parse(live.expiresAt));
  read(f.db, () => {
    const proof = expiredCapture.prepare();
    const usage = expiredCapture.quota(proof.stageBalance);
    assert.deepEqual([usage.detachedPendingBytes, usage.detachedExpiredBytes, usage.totalBytes], [0, 129, 129]);
    proof.verify(f.ownerId, usage);
    shiftByte(live, partlyReleased);
    const projected = expiredCapture.quota(f.originalBalance);
    assert.deepEqual([projected.detachedPendingBytes, projected.detachedExpiredBytes, projected.totalBytes], [0, 129, 129]);
    assert.throws(() => expiredCapture.prepare(), held);
  });
  read(f.db, () => {
    assert.equal(f.db.prepare('UPDATE latex_private_stage_balance_receipts SET stage_id=? WHERE object_id=?')
      .run(partlyReleased.stageId, firstA.input.objectId).changes, 1);
    assert.throws(() => activeCapture.prepare(), held);
  });
  assert.equal(f.markerWrites(), 3);
});

test('restores separate witnessed credit chains for enrolled owners and rejects same-total cross-owner relabeling', async t => {
  const f = stagedLedger(t, { subjects: ['archive-owner-a', 'archive-owner-b', 'archive-owner-empty'] });
  const [alice, bob, empty] = f.accountIds;
  const stageA = f.reserve('owner-a-expired',
    [['a-credit.png', 31, 1], ['b-credit.png', 37, 2], ['ready.png', 67, 3]], alice);
  const stageB = f.reserve('owner-b-expired',
    [['a-credit.png', 43, 4], ['b-credit.png', 47, 5], ['unconfirmed.png', 71, 6]], bob);
  for (const part of stageA.uploads) f.admitWrite(part, alice)();
  for (const part of stageB.uploads) f.admitWrite(part, bob)();
  f.ready(stageA.uploads.find(part => part.path === 'ready.png'), alice);
  const closureA = f.seal(stageA);
  const closureB = f.seal(stageB);
  const firstA = await f.confirm(closureA, stageA.uploads[0], 0);
  const secondA = await f.confirm(closureA, stageA.uploads[1], 1);
  const firstB = await f.confirm(closureB, stageB.uploads[0], 2);
  const secondB = await f.confirm(closureB, stageB.uploads[1], 3);
  await f.apply([secondA, firstB, firstA, secondB]);
  const live = f.reserve('owner-b-live', [['pending.png', 53, 7]], bob);
  const capture = f.capture();
  const amounts = usage => [usage.detachedPendingBytes, usage.detachedExpiredBytes, usage.totalBytes];
  const stageRows = [
    [{ id: stageA.stageId, bytes: 67 }],
    [{ id: stageB.stageId, bytes: 71 }, { id: live.stageId, bytes: 53 }].sort((a, b) => a.id < b.id ? -1 : 1),
    [],
  ];
  const sourceQuota = accountId => capture.quota(f.originalBalance, f.db, accountId);
  function check(connection = f.db) {
    const source = preparePrivateStageBalance(connection, { namespaceSha256: sourceNamespaceSha256 });
    const projected = accountId => capture.quota(source, connection, accountId);
    assert.deepEqual(source.readAppliedOrder(alice), { status: 'ordered', objectIds: [secondA.input.objectId, firstA.input.objectId] });
    assert.deepEqual(source.readAppliedOrder(bob), { status: 'ordered', objectIds: [firstB.input.objectId, secondB.input.objectId] });
    assert.deepEqual(source.readAppliedOrder(empty), { status: 'ordered', objectIds: [] });
    assert.deepEqual(f.accountIds.map(accountId => amounts(projected(accountId))), [[0, 67, 67], [53, 71, 124], [0, 0, 0]]);
    assert.deepEqual(f.accountIds.map(accountId => amounts(capture.quota(undefined, connection, accountId))),
      [[0, 135, 135], [53, 161, 214], [0, 0, 0]]);
    const proof = capture.prepare(f.bounds, connection);
    for (const [index, accountId] of f.accountIds.entries()) {
      const actual = capture.quota(proof.stageBalance, connection, accountId);
      assert.deepEqual(actual, projected(accountId));
      assert.deepEqual(proof.stageBalance.readOwnerStages(accountId), source.readOwnerStages(accountId));
      assert.deepEqual(proof.stageBalance.readOwnerStages(accountId).stages, stageRows[index]);
      proof.verify(accountId, actual);
    }
    assert.notEqual(proof.stageBalance.readOwnerStages(alice).ledgerDigest, proof.stageBalance.readOwnerStages(bob).ledgerDigest);
    assert.equal(proof.stageBalance.readOwnerStages('unenrolled-owner'), null);
    assert.throws(() => proof.verify('unenrolled-owner', projected(empty)), held);
    assert.throws(() => proof.verify(alice, projected(bob)), held);
    const reversed = prepareCreditedPrivateRecoveryStage(connection, capture.capturedAt, [...f.accountIds].reverse(), f.bounds);
    assert.equal(reversed.sha256, proof.sha256);
    return proof.sha256;
  }
  const fingerprint = read(f.db, check);
  const reopened = new DatabaseSync(f.database, { readOnly: true });
  try { assert.equal(read(reopened, () => check(reopened)), fingerprint); }
  finally { reopened.close(); }

  read(f.db, () => {
    const change = f.db.prepare('UPDATE latex_private_stage_balances SET remaining_bytes=remaining_bytes+? WHERE stage_id=?');
    assert.equal(change.run(1, stageA.stageId).changes, 1);
    assert.equal(change.run(-1, stageB.stageId).changes, 1);
    const [a, b] = [alice, bob].map(accountId => amounts(sourceQuota(accountId)));
    assert.deepEqual(a.map((bytes, index) => bytes + b[index]), [53, 138, 191]);
    assert.throws(() => capture.prepare(), held);
  });
  read(f.db, () => {
    const sum = f.db.prepare('SELECT owner_id AS owner, sum(remaining_bytes) AS bytes FROM latex_private_stage_balances GROUP BY owner_id ORDER BY owner_id');
    const before = sum.all();
    const relabel = f.db.prepare('UPDATE latex_private_stage_balances SET owner_id=?, remaining_bytes=? WHERE stage_id=?');
    assert.equal(relabel.run(bob, 71, stageA.stageId).changes, 1);
    assert.equal(relabel.run(alice, 67, stageB.stageId).changes, 1);
    assert.deepEqual(sum.all(), before);
    assert.throws(() => capture.prepare(), held);
  });
  read(f.db, () => {
    const chain = f.db.prepare('SELECT receipt_chain_sha256 AS sha FROM latex_private_stage_balance_owners WHERE owner_id=?');
    const update = f.db.prepare('UPDATE latex_private_stage_balance_owners SET receipt_chain_sha256=? WHERE owner_id=?');
    const beforeA = chain.get(alice).sha;
    const beforeB = chain.get(bob).sha;
    assert.notEqual(beforeA, beforeB);
    update.run(beforeB, alice);
    update.run(beforeA, bob);
    assert.deepEqual([alice, bob].map(accountId => amounts(sourceQuota(accountId))), [[0, 67, 67], [53, 71, 124]]);
    assert.throws(() => capture.prepare(), held);
  });
  assert.equal(f.markerWrites(), 4);
});

test('authenticates a mixed credited archive and holds ordinary settlements and detached allocation aliases', async t => {
  const f = stagedLedger(t, { startAt: Date.now() - 20 * 60_000 });
  const ordinary = f.reserveOrdinary('ordinary-upload', 31);
  const retired = f.reserveOrdinary('ordinary-retirement', 37, retiredProjectId);
  retired.remove();
  f.advanceClock();
  retired.finish();
  const stage = f.reserve('credited-expired', [['credit.png', 61, 1], ['ready.png', 79, 2]]);
  const [credited, ready] = stage.uploads;
  f.admitWrite(credited)();
  f.admitWrite(ready)();
  f.ready(ready);
  const claim = await f.confirm(f.seal(stage), credited, 0);
  await f.apply([claim]);
  const pending = f.reserve('untouched-pending', [['pending.png', 29, 3]]);
  const keyFile = join(f.dir, 'backup.key');
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });

  async function archived(name, inspect) {
    const archive = join(f.dir, name + '.account');
    const { archive: expectedArchive } = await createLatexAccountBackup({ database: f.database, archive, keyFile });
    const { observation } = await inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive,
      databaseByteLimit: 8 * 1024 * 1024 }, (db, capture) => inspect(db, Date.parse(capture.through)));
    return observation;
  }
  const prepare = (db, at) => prepareCreditedPrivateRecoveryDebt(db, at, f.accountIds, f.bounds);
  const recoveryHeld = { code: 'account-recovery-copy-held' };
  await assert.rejects(archived('ordinary-write-outstanding', prepare), recoveryHeld);
  ordinary.finish();
  const amounts = usage => [usage.unrootedBytes, usage.pendingReleaseBytes, usage.detachedPendingBytes, usage.detachedExpiredBytes, usage.totalBytes];
  const restored = await archived('mixed-credit', (db, at) => {
    assert.ok(at >= Date.parse(stage.expiresAt) && at < Date.parse(pending.expiresAt));
    const liveBalance = preparePrivateStageBalance(db, { namespaceSha256: sourceNamespaceSha256 });
    const readQuota = stageBalance => prepareLatexQuotaObjects(db, { now: () => at,
      ...(stageBalance && { retirementReceiptNamespace: sourceNamespaceSha256, stageBalance }) }).read(f.ownerId);
    const source = readQuota(liveBalance);
    assert.deepEqual(amounts(source), [31, 37, 29, 79, 176]);
    assert.deepEqual(amounts(readQuota()), [31, 37, 29, 140, 237]);
    assert.throws(() => prepareCreditedPrivateRecoveryStage(db, at, f.accountIds, f.bounds).verify(f.ownerId, source), recoveryHeld);
    const proof = prepare(db, at);
    const usage = readQuota(proof.stageBalance);
    assert.deepEqual(usage, source);
    proof.verify(f.ownerId, usage);
    assert.throws(() => proof.verify(f.ownerId, { ...usage, unrootedBytes: 32, pendingReleaseBytes: 36 }), recoveryHeld);
    assert.equal(proof.hasTrackedPart(credited.uploadId), true);
    assert.equal(proof.hasTrackedPart(ordinary.uploadId), false);
    assert.equal(proof.hasTrackedPart(retired.uploadId), false);
    return { usage: amounts(usage), sha256: proof.sha256 };
  });
  assert.deepEqual(restored.usage, [31, 37, 29, 79, 176]);
  assert.match(restored.sha256, /^[a-f0-9]{64}$/u);

  assert.equal(f.db.prepare(`INSERT INTO latex_private_assets
    (project_id,id,path,actor_id,session_digest,operation_id,base_revision,base_snapshot_id,base_history_id,bytes,sha256,expires_at)
    SELECT project_id,?,path,actor_id,session_digest,'archived-detached-alias',base_revision,base_snapshot_id,base_history_id,?,?,expires_at
    FROM latex_private_assets WHERE id=?`).run(credited.uploadId, credited.bytes, credited.sha256, ordinary.uploadId).changes, 1);
  await assert.rejects(archived('ordinary-detached-alias', prepare), recoveryHeld);
  f.db.prepare('DELETE FROM latex_private_assets WHERE id=?').run(credited.uploadId);

  const { identitySha256 } = read(f.db, () => inspectExpiredPrivateUpload(f.db, ordinary.uploadId, f.now()));
  const input = { objectId: ordinary.uploadId, identitySha256, attemptId: 'unresolved-ordinary-release' };
  assert.equal(preparePrivateUploadClosure(f.db, { now: f.now })(input).status, 'closed');
  f.advanceClock();
  const settle = prepareOrdinaryPrivateRetirementSettlement(f.db, { namespaceSha256: sourceNamespaceSha256, now: f.now,
    verifyBoundary: () => ({ namespaceSha256: sourceNamespaceSha256, writerSha256: sha('ordinary source fence'),
      backupSha256: sha('ordinary archive boundary'), original: null }),
    writeMarker: () => ({ status: 'held' }) });
  assert.deepEqual(await settle(input), { status: 'held', reason: 'marker-unverified' });
  assert.deepEqual({ ...f.db.prepare('SELECT attempt_id, confirmed_at FROM latex_private_upload_release_claims WHERE object_id=?')
    .get(ordinary.uploadId) }, { attempt_id: input.attemptId, confirmed_at: null });
  await assert.rejects(archived('ordinary-release-unresolved', prepare), recoveryHeld);
  assert.equal(f.markerWrites(), 1);
});
