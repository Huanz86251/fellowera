import { createHash } from 'node:crypto';
import { privateStagePartMarkerPayload } from '../tools/latex-private-retirement-marker.mjs';
import { privateStagePartOriginalPinColumns } from './latex-account-private-creation.mjs';
import { prepareOrdinaryDebtWithVerifiedStages } from './latex-account-private-recovery-debt.mjs';
import { inspectArchivedPrivateRecoveryStages } from './latex-account-private-recovery-stage.mjs';
import { preparePrivateStageBalance, privateStageBalanceAppliedChain, privateStageBalanceReceiptFingerprint } from
  './latex-account-private-stage-balance.mjs';
import { privateStagePartFingerprint } from './latex-account-private-stage-closure.mjs';

const digest = /^[a-f0-9]{64}$/u;
const attempt = /^[A-Za-z0-9_-]{1,128}$/u;
const version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[a-f0-9]{32}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const whole = value => Number.isSafeInteger(value) && value >= 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function hold() {
  throw Object.assign(new Error('account-recovery-copy-held: unverified-credited-private-stage'), {
    code: 'account-recovery-copy-held', reason: 'unverified-credited-private-stage',
  });
}

function onlyRow(db, query) {
  const [row, extra] = db.prepare(query + ' LIMIT 2').all();
  if (!row || extra) hold();
  return row;
}

function verifyCredit(stage, namespaceSha256, capturedAt, object, claimRow, receipt, applied) {
  const { source, identitySha256, closedAt, lastSettledAt } = stage;
  const { objectId, originalVersion, originalEtag, ...claim } = claimRow;
  if (closedAt === null || !object || object.r2Version !== null || object.etag !== null || !receipt || !applied ||
      claim.stageId !== source.stageId || claim.identitySha256 !== identitySha256 ||
      claim.partSha256 !== privateStagePartFingerprint({ source, object, identitySha256, closedAt }) ||
      claim.namespaceSha256 !== namespaceSha256 || !matches(claim.attemptId, attempt) ||
      ![claim.writerSha256, claim.backupSha256, receipt.markerSha256].every(value => matches(value, digest)) ||
      !matches(originalVersion, version) || !matches(originalEtag, etag) ||
      !matches(receipt.markerVersion, version) || !matches(receipt.markerEtag, etag) || receipt.markerVersion === originalVersion ||
      !whole(claim.preparedAt) || claim.preparedAt <= source.expiresAt || claim.preparedAt < Math.max(closedAt, lastSettledAt) ||
      !whole(receipt.confirmedAt) || receipt.confirmedAt < claim.preparedAt || receipt.confirmedAt > capturedAt) hold();
  const original = { key: object.key, bytes: object.bytes, sha256: object.sha256, r2Version: originalVersion, etag: originalEtag };
  const payload = privateStagePartMarkerPayload({ stageId: source.stageId, identitySha256, partSha256: claim.partSha256,
    attemptId: claim.attemptId, object, namespaceSha256, original });
  if (hash(payload) !== receipt.markerSha256) hold();
  const fingerprint = privateStageBalanceReceiptFingerprint({ ...claim, ...receipt }, original);
  if (applied.stageId !== source.stageId || applied.fingerprint !== fingerprint) hold();
  return { ownerId: source.ownerId, objectId, fingerprint, bytes: object.bytes };
}

function readAppliedCredits(db, stages, namespaceSha256, capturedAt, maxCredits) {
  const scanLimit = maxCredits + 1;
  const claims = db.prepare(`SELECT
    object_id AS objectId, stage_id AS stageId, identity_sha256 AS identitySha256, part_sha256 AS partSha256,
    namespace_sha256 AS namespaceSha256, attempt_id AS attemptId, writer_sha256 AS writerSha256,
    backup_sha256 AS backupSha256, prepared_at AS preparedAt, original_version AS originalVersion, original_etag AS originalEtag
    FROM main.latex_private_creation_release_claims LIMIT ?`).all(scanLimit);
  const receipts = db.prepare(`SELECT object_id AS objectId, marker_sha256 AS markerSha256,
    marker_version AS markerVersion, marker_etag AS markerEtag, confirmed_at AS confirmedAt
    FROM main.latex_private_creation_release_receipts LIMIT ?`).all(scanLimit);
  const applications = db.prepare(`SELECT object_id AS objectId, stage_id AS stageId, receipt_sha256 AS fingerprint
    FROM main.latex_private_stage_balance_receipts LIMIT ?`).all(scanLimit);
  const count = claims.length;
  if (count < 1 || count > maxCredits || receipts.length !== count || applications.length !== count ||
      new Set(claims.map(claim => claim.objectId)).size !== count || new Set(claims.map(claim => claim.attemptId)).size !== count) hold();
  const objectsById = new Map();
  for (const stage of stages) {
    for (const object of stage.objects) objectsById.set(object.objectId, { stage, object });
  }
  const receiptsById = new Map(receipts.map(row => [row.objectId, row]));
  const applicationsById = new Map(applications.map(row => [row.objectId, row]));
  return claims.map(claim => {
    const receiptRow = receiptsById.get(claim.objectId);
    const entry = objectsById.get(claim.objectId);
    if (!receiptRow || !entry) hold();
    const { objectId, ...receipt } = receiptRow;
    return verifyCredit(entry.stage, namespaceSha256, capturedAt, entry.object, claim, receipt, applicationsById.get(objectId));
  });
}

function appliedChain(previous, { objectId, fingerprint, bytes }) {
  return privateStageBalanceAppliedChain(previous, objectId, fingerprint, bytes);
}

function legacyApplicationOrder(credits, chainDigest) {
  const forwardMatches = credits.reduce(appliedChain, null) === chainDigest;
  if (credits.length === 1) {
    if (!forwardMatches) hold();
    return credits;
  }
  const backward = [credits[1], credits[0]];
  const backwardMatches = backward.reduce(appliedChain, null) === chainDigest;
  if (forwardMatches === backwardMatches) hold();
  return forwardMatches ? credits : backward;
}

function witnessedApplicationOrder(credits, chainDigest, objectIds) {
  if (objectIds.length !== credits.length) hold();
  const byId = new Map(credits.map(credit => [credit.objectId, credit]));
  const ordered = objectIds.map(objectId => {
    const credit = byId.get(objectId);
    if (!credit) hold();
    byId.delete(objectId);
    return credit;
  });
  if (ordered.reduce(appliedChain, null) !== chainDigest) hold();
  return ordered;
}

function reconstructStageBalances(stages, creditedIds, capturedAt) {
  const balances = [];
  const usage = { pending: 0, expired: 0 };
  for (const stage of stages) {
    const bytes = stage.objects.reduce((sum, part) => sum + (creditedIds.has(part.objectId) ? 0 : part.bytes), 0);
    balances.push({ id: stage.source.stageId, bytes });
    usage[stage.source.expiresAt <= capturedAt ? 'expired' : 'pending'] += bytes;
  }
  return { balances, usage };
}

function sameStageBalances(actual, expected) {
  return actual.length === expected.length && actual.every(({ id, bytes }, i) =>
    id === expected[i].id && bytes === expected[i].bytes);
}

function verifyOwnerCredits(credits, stages, order, ownerId, head, capturedAt) {
  const creditedIds = new Set(credits.map(credit => credit.objectId));
  const { balances, usage } = reconstructStageBalances(stages, creditedIds, capturedAt);
  const singleStage = stages.length === 1;
  const charged = singleStage ? stages[0].objects.filter(part => !creditedIds.has(part.objectId)) : [];
  const legacyShape = singleStage && credits.length <= 2 && charged.length <= 1 &&
    (credits.length === 2 || charged.length === 1) && charged.every(part => part.r2Version !== null);
  if (Boolean(head) !== Boolean(credits.length) || (head && !matches(head.digest, digest))) hold();
  if (order.status === 'legacy' && !legacyShape) hold();
  const ordered = order.status === 'ordered'
    ? witnessedApplicationOrder(credits, head?.digest ?? null, order.objectIdsByOwner.get(ownerId))
    : legacyApplicationOrder(credits, head.digest);
  return { balances, usage, receipts: ordered.map(credit => credit.fingerprint), head: head?.digest ?? null, singleStage, legacyShape };
}

function recoveryFingerprint(boundary, owners) {
  if (owners.size === 1) {
    const [{ balances, usage, receipts, head, singleStage, legacyShape }] = owners.values();
    const proofVersion = singleStage ? (legacyShape ? receipts.length : 3) : 4;
    const receiptProof = legacyShape && receipts.length === 1 ? receipts[0] : receipts;
    const balanceProof = singleStage ? balances[0].bytes : [balances, usage.pending, usage.expired];
    return hash(['fellowera-credited-private-stage-recovery-v' + proofVersion, ...boundary, receiptProof, head, balanceProof]);
  }
  const ownerProof = [...owners].map(([ownerId, { receipts, head, balances, usage }]) =>
    [ownerId, receipts, head, balances, usage.pending, usage.expired]);
  return hash(['fellowera-credited-private-stage-recovery-v5', ...boundary, ownerProof]);
}

// Verify archived v2 applied credits without consulting either bucket.
function prepareCreditedStages(db, capturedAt, accountIds,
  { sourceNamespaceSha256, enrollmentSha256, targetNamespaceSha256 }) {
  if (![sourceNamespaceSha256, enrollmentSha256, targetNamespaceSha256].every(value => matches(value, digest)) ||
      sourceNamespaceSha256 === targetNamespaceSha256) hold();
  const archived = inspectArchivedPrivateRecoveryStages(db, capturedAt, accountIds);
  const { stages: archivedStages } = archived;
  if (!archivedStages.length) hold();
  const operatorBalance = preparePrivateStageBalance(db, { namespaceSha256: sourceNamespaceSha256 });
  if (privateStagePartOriginalPinColumns(db) !== 'present' || operatorBalance.readEnrollment()?.enrollmentSha256 !== enrollmentSha256) hold();
  const scope = onlyRow(db, 'SELECT singleton FROM main.latex_private_stage_balance_scope');
  if (scope.singleton !== 1) hold();

  // The authenticated census is ordered by owner and stage, with each part identity unique across owners.
  const groups = new Map();
  for (const stage of archivedStages) {
    const { ownerId } = stage.source;
    if (!groups.has(ownerId)) groups.set(ownerId, { stages: [], credits: [], partCount: 0 });
    const group = groups.get(ownerId);
    group.stages.push(stage);
    group.partCount += stage.objects.length;
  }
  const ownerLimits = new Map([...groups].map(([ownerId, group]) => [ownerId, group.partCount]));
  const order = operatorBalance.readAppliedOrders(ownerLimits);
  if (order.status !== 'legacy' && order.status !== 'ordered') hold();
  const witnessed = order.status === 'ordered';
  if (!witnessed && archivedStages.length !== 1) hold();
  const partCount = [...ownerLimits.values()].reduce((count, limit) => count + limit, 0);
  const credits = readAppliedCredits(db, archivedStages, sourceNamespaceSha256, capturedAt, witnessed ? partCount : 2);
  for (const credit of credits) groups.get(credit.ownerId).credits.push(credit);
  const heads = db.prepare(`SELECT owner_id AS owner, receipt_chain_sha256 AS digest
    FROM main.latex_private_stage_balance_owners LIMIT ?`).all(groups.size + 1);
  const headsByOwner = new Map(heads.map(row => [row.owner, row]));
  if (headsByOwner.size !== heads.length) hold();
  const owners = new Map();
  const expectedBalances = [];
  for (const [ownerId, group] of groups) {
    const proof = verifyOwnerCredits(group.credits, group.stages, order, ownerId, headsByOwner.get(ownerId), capturedAt);
    headsByOwner.delete(ownerId);
    owners.set(ownerId, proof);
    expectedBalances.push(...proof.balances.filter(balance => balance.bytes > 0).map(balance => ({ ...balance, owner: ownerId })));
  }
  if (headsByOwner.size) hold();
  const storedBalances = db.prepare(`SELECT stage_id AS id, owner_id AS owner, remaining_bytes AS bytes
    FROM main.latex_private_stage_balances ORDER BY owner_id COLLATE BINARY, stage_id COLLATE BINARY LIMIT ?`).all(archivedStages.length + 1);
  if (!sameStageBalances(storedBalances, expectedBalances) ||
      storedBalances.some((balance, i) => balance.owner !== expectedBalances[i].owner)) hold();
  const ownerStages = new Map();
  for (const accountId of accountIds) {
    const projected = operatorBalance.readOwnerStages(accountId);
    const expected = owners.get(accountId)?.balances.filter(balance => balance.bytes > 0) ?? [];
    if (!projected || !sameStageBalances(projected.stages, expected)) hold();
    ownerStages.set(accountId, Object.freeze({ ...projected,
      stages: Object.freeze(projected.stages.map(row => Object.freeze(row))) }));
  }

  const sha256 = recoveryFingerprint([capturedAt, archived.sha256, sourceNamespaceSha256, enrollmentSha256, targetNamespaceSha256], owners);
  return Object.freeze({
    sha256,
    hasTrackedPart: archived.hasTrackedPart,
    stageBalance: Object.freeze({ namespaceSha256: sourceNamespaceSha256,
      readOwnerStages: accountId => db.isTransaction ? ownerStages.get(accountId) ?? null : null }),
    verify(accountId, usage) {
      const expected = owners.get(accountId)?.usage;
      if (!db.isTransaction || !ownerStages.has(accountId) ||
          usage?.detachedPendingBytes !== (expected?.pending ?? 0) ||
          usage?.detachedExpiredBytes !== (expected?.expired ?? 0)) hold();
    },
  });
}

export function prepareCreditedPrivateRecoveryStage(db, capturedAt, accountIds, policy) {
  const stages = prepareCreditedStages(db, capturedAt, accountIds, policy);
  return Object.freeze({ ...stages, verify(accountId, usage) {
    if (usage?.unrootedBytes !== 0 || usage?.pendingReleaseBytes !== 0) hold();
    stages.verify(accountId, usage);
  } });
}

export function prepareCreditedPrivateRecoveryDebt(db, capturedAt, accountIds, policy) {
  const stages = prepareCreditedStages(db, capturedAt, accountIds, policy);
  return Object.freeze({ ...stages, verify: prepareOrdinaryDebtWithVerifiedStages(db, capturedAt, stages) });
}
