import { verifyPrivateRetirementRestoreCatalog } from './latex-account-private-retirement-catalog.mjs';
import { preparePrivateStageBalance } from './latex-account-private-stage-balance.mjs';
import {
  preparePrivateStagePartClaim, preparePrivateStagePartReauthorization, preparePrivateStagePartSettlement, preparePrivateStageWriteCoverage,
} from './latex-account-private-stage-closure.mjs';
import { readPrivateStageMaintenancePart } from './latex-account-private-stage-maintenance-plan.mjs';
import { requireUnmanagedLatexMaintenance } from './latex-account-writer-lease.mjs';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const held = reason => ({ status: 'held', reason });

function originalObservation(item, claim) {
  const { key, bytes, sha256 } = item.object;
  return claim.originalVersion === null ? { status: 'absent', key }
    : { status: 'present', key, bytes, sha256, r2Version: claim.originalVersion, etag: claim.originalEtag };
}

// Runs one already sealed part in the enrolled namespace. The operator maintains the external
// writer and restore boundary throughout the call and across an uncertain provider result.
export function preparePrivateStageMaintenance(db, {
  namespaceSha256, lineageSha256, verifyWriterBoundary, observeOriginal, writeMarker, now = Date.now,
}) {
  if (![namespaceSha256, lineageSha256].every(value => matches(value, digestPattern)) ||
      ![verifyWriterBoundary, observeOriginal, writeMarker, now].every(value => typeof value === 'function')) {
    throw new TypeError('Stage maintenance requires a namespace, lineage and isolated operator adapters.');
  }
  const balance = preparePrivateStageBalance(db, { namespaceSha256 });
  const writerCovered = preparePrivateStageWriteCoverage(db);

  function hasStageDebt({ source, object }) {
    const stages = balance.readOwnerStages(source.ownerId)?.stages;
    return (stages?.find(stage => stage.id === source.stageId)?.bytes ?? 0) >= object.bytes;
  }

  function inspect(request) {
    if (db.isTransaction) throw new TypeError('Stage maintenance requires its own SQLite transactions.');
    db.exec('BEGIN');
    try {
      const state = readPrivateStageMaintenancePart(db, request);
      if (state.status === 'held') return state;
      const { claim } = state;
      if (claim && (claim.namespaceSha256 !== namespaceSha256 || claim.attemptId !== request.attemptId)) {
        return held('maintenance-claim-mismatch');
      }
      if (state.status === 'applied') return state;
      const at = now();
      if (!Number.isSafeInteger(at) || at <= state.item.source.expiresAt || at < state.item.closedAt) {
        return held('stage-part-claim-time-unproven');
      }
      if (!writerCovered(state.item.source)) return held('stage-writer-coverage-incomplete');
      if (!hasStageDebt(state.item)) {
        return held('maintenance-balance-unavailable');
      }
      return state;
    } finally { db.exec('ROLLBACK'); }
  }

  return async function maintain({ stageId, objectId, identitySha256, attemptId }, { catalog, catalogSha256, archiveFor }) {
    requireUnmanagedLatexMaintenance(db);
    if (![stageId, objectId, attemptId].every(value => matches(value, idPattern)) ||
        ![identitySha256, catalogSha256].every(value => matches(value, digestPattern)) || typeof archiveFor !== 'function') {
      throw new TypeError('Stage maintenance requires an exact part, attempt and approved archive catalog.');
    }
    const request = Object.freeze({ stageId, objectId, identitySha256, attemptId });
    const initial = inspect(request);
    if (initial.status === 'held') return initial;
    if (initial.status === 'applied') return { status: 'already-applied', releasedBytesThisPass: 0 };

    const scope = Object.freeze({ ...request, namespaceSha256, lineageSha256, catalogSha256 });
    function currentWriter() {
      try {
        const proof = verifyWriterBoundary(scope);
        return matches(proof, digestPattern) ? proof : null;
      } catch { return null; }
    }
    const writerSha256 = currentWriter();
    if (!writerSha256 || (initial.claim && initial.claim.writerSha256 !== writerSha256)) {
      return held('maintenance-writer-boundary-unverified');
    }
    const { closedAt, object: { bytes, sha256 } } = initial.item;
    const proof = await verifyPrivateRetirementRestoreCatalog({
      catalog, catalogSha256, namespaceSha256, lineageSha256, objectId, identitySha256, archiveFor,
      stageClosure: { stageId, closedAt, bytes, sha256 },
    });
    if (proof.status !== 'verified') return proof;

    const state = inspect(request);
    if (state.status === 'held') return state;
    if (state.status === 'applied') return { status: 'already-applied', releasedBytesThisPass: 0 };
    if (state.item.closedAt !== closedAt) return held('maintenance-stage-closure-changed');
    if (currentWriter() !== writerSha256 || (state.claim && state.claim.writerSha256 !== writerSha256)) {
      return held('maintenance-writer-boundary-unverified');
    }
    if (state.claim && state.claim.backupSha256 !== proof.backupSha256) return held('maintenance-archive-boundary-changed');

    let observation;
    if (state.claim) observation = originalObservation(state.item, state.claim);
    else {
      try { observation = await observeOriginal(Object.freeze({ ...state.item.object }), namespaceSha256); }
      catch { return held('maintenance-provider-observation-unavailable'); }
    }
    const stillAuthorized = () => currentWriter() === writerSha256;
    const options = { namespaceSha256, now, verifyBoundary: item => item.closedAt === closedAt && stillAuthorized() && hasStageDebt(item)
      ? { namespaceSha256, writerSha256, backupSha256: proof.backupSha256, observation } : null };
    const reauthorize = preparePrivateStagePartReauthorization(db, options);
    const authorized = state.claim ? reauthorize(request) : preparePrivateStagePartClaim(db, options)(request);
    if (authorized.status === 'held') return authorized;

    if (state.status !== 'confirmed') {
      const settle = preparePrivateStagePartSettlement(db, { ...options, writeMarker(subject, selectedNamespace) {
        if (currentWriter() !== writerSha256) return { status: 'held' };
        return writeMarker(subject, selectedNamespace);
      } });
      const receipt = await settle(request);
      if (receipt.status !== 'confirmed') return receipt;
    }

    // A durable marker receipt can replay without consulting the operator. Authorize credit separately.
    const finalState = inspect(request);
    if (finalState.status === 'held') return finalState;
    if (finalState.status === 'applied') return { status: 'already-applied', releasedBytesThisPass: 0 };
    const current = reauthorize(request);
    if (current.status !== 'authorized') return current;
    const result = await balance.applyConfirmed(request, stillAuthorized);
    return result.status === 'applied' ? { ...result, releasedBytesThisPass: result.replayed ? 0 : result.releasedBytes } : result;
  };
}
