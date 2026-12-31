import * as Y from 'yjs';
import { readAccountJson } from '../shared/account-retry.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest, savedSnapshotBytesHeader } from './accountEndpoint.js';
import { canReviewNamedCommenterProject, guestCommenterProject, readGuestCommenterProject, readGuestCommenterSession,
  readSharedProject, validAccountProject } from './accountProjectSharing.js';
import { accountUploadResponseMs, maxRoomUpdateBytes as maxAccountSnapshotBytes, snapshotUploadWaitMs } from './accountRoomLimits.js';
import { accountQuotaRefusal } from './accountStorageQuota.js';
import { newId, projectMaps, snapshot, texFile, validateFiles } from './project.js';
import { snapshotDigestHex } from './roomSnapshotDigest.js';
import { sha256 } from './reviewExchange.js';
import { savedContentDigest } from './savedContentDigest.js';
import { savedProjectContent } from './savedProjectContent.js';
import { matchesRoomSnapshot } from './roomSnapshotProof.js';

export const roomSnapshotMediaType = 'application/vnd.strata.yjs-update';
export { maxAccountSnapshotBytes };
const coveredSnapshotMediaType = 'application/vnd.strata.yjs-covered-update';
const snapshotReadWaitMs = 15_000;
const maxRetryAfterSeconds = 24 * 60 * 60;
const checkpointOwnerQuery = '?include=checkpoint-owner';

function snapshotReadError(code) {
  return Object.assign(new Error(code), { code });
}

export function validateAccountDocument(doc) {
  if (doc.store.pendingStructs || doc.store.pendingDs) throw snapshotReadError('snapshot-invalid');
  const draft = snapshot(doc);
  validateFiles(draft.files);
  if (typeof draft.title !== 'string' || typeof draft.main !== 'string' ||
      !texFile(draft.main) || typeof draft.files[draft.main] !== 'string') throw snapshotReadError('snapshot-invalid');
  return draft;
}

export async function verifySavedAccountSession(id, checkpointOwner, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A valid saved review session is required.');
  signal?.throwIfAborted();
  const session = await accountApiRequest(request, '/api/latex/auth/session' + checkpointOwnerQuery + '&project=' + encodeURIComponent(id), { signal });
  if (!session.ok) {
    void session.body?.cancel().catch(() => {});
    signal?.throwIfAborted();
    throw snapshotReadError([401, 403, 404].includes(session.status) ? 'not-authorized' : 'unavailable');
  }
  const verified = await readAccountJson(session, signal).catch(() => {
    signal?.throwIfAborted();
    throw snapshotReadError('unavailable');
  });
  signal?.throwIfAborted();
  if (verified?.signedIn !== true || verified.checkpointOwner !== checkpointOwner) throw snapshotReadError('review-session-changed');
}

function snapshotConfirmationSignal(signal) {
  const deadline = AbortSignal.timeout(snapshotReadWaitMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function readSavedSnapshot(id, revision, signal, request, onProgress, guestCheckpoint) {
  const stalled = new AbortController();
  const transfer = signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal;
  let deadline;
  let response;
  let reader;
  const cancel = () => { void reader.cancel(transfer.reason).catch(() => {}); };
  const waitForBytes = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => stalled.abort(snapshotReadError('snapshot-read-timeout')), snapshotReadWaitMs);
  };

  try {
    transfer.throwIfAborted();
    waitForBytes();
    const path = '/api/latex/projects/' + id + '/snapshot' + (guestCheckpoint ? '?guest=commenter' : '');
    response = await accountApiRequest(request, path, {
      method: 'GET', signal: transfer, headers: { 'X-Strata-Expected-Revision': revision,
        ...(guestCheckpoint && { 'X-Strata-Checkpoint-Owner': guestCheckpoint }) },
    });
    transfer.throwIfAborted();
    if ([401, 403, 404].includes(response.status)) throw snapshotReadError('not-authorized');
    if (guestCheckpoint && response.status === 409 && (await response.json().catch(() => null))?.error === 'review-session-changed') {
      throw snapshotReadError('review-session-changed');
    }
    if (response.status === 409) throw snapshotReadError('revision-changed');
    if (!response.ok) throw snapshotReadError('unavailable');
    if (response.status === 204 || response.headers.get('x-strata-project-revision') !== revision) throw snapshotReadError('revision-changed');
    if (!response.body || response.headers.get('content-type') !== roomSnapshotMediaType ||
        Number(response.headers.get('content-length')) > maxAccountSnapshotBytes) throw snapshotReadError('snapshot-invalid');

    reader = response.body.getReader();
    transfer.addEventListener('abort', cancel, { once: true });
    waitForBytes();
    const declared = Number(response.headers.get(savedSnapshotBytesHeader));
    const max = Number.isSafeInteger(declared) && declared > 0 && declared <= maxAccountSnapshotBytes ? declared : undefined;
    onProgress?.({ phase: 'download', value: 0, max });
    let bytes = new Uint8Array();
    let total = 0;
    let reportedAt = -Infinity;
    for (;;) {
      const { value, done } = await reader.read();
      transfer.throwIfAborted();
      if (done) break;
      if (!value.byteLength) continue;
      const next = total + value.byteLength;
      if (next > maxAccountSnapshotBytes) throw snapshotReadError('snapshot-invalid');
      if (next > bytes.byteLength) {
        const capacity = Math.min(maxAccountSnapshotBytes, Math.max(next, bytes.byteLength * 2));
        const expanded = new Uint8Array(capacity);
        expanded.set(bytes.subarray(0, total));
        bytes = expanded;
      }
      bytes.set(value, total);
      total = next;
      waitForBytes();
      if (onProgress) {
        const now = performance.now();
        if (total === max || now - reportedAt >= 100) {
          reportedAt = now;
          onProgress({ phase: 'download', value: total, max: total <= max ? max : undefined });
        }
      }
    }
    return bytes.subarray(0, total);
  } catch (error) {
    transfer.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(deadline);
    if (reader) {
      transfer.removeEventListener('abort', cancel);
      cancel();
      reader.releaseLock();
    } else {
      void response?.body?.cancel().catch(() => {});
    }
  }
}

export async function readSavedAccountDocument(project, { signal, checkpointOwner, expectedDigest, includeDigest = false, onProgress, request = fetch } = {}, confirmProject) {
  if (checkpointOwner !== undefined && !isCheckpointOwner(checkpointOwner)) throw new TypeError('A valid saved review session is required.');
  if (expectedDigest !== undefined && !isSavedDigest(expectedDigest)) throw snapshotReadError('snapshot-invalid');
  const id = encodeURIComponent(project.id);
  const revision = String(project.revision);
  const guest = guestCommenterProject(project);
  if (project.role === 'commenter' && project.sharedAccess === true && (!guest || !checkpointOwner)) {
    throw snapshotReadError('not-authorized');
  }
  const data = await readSavedSnapshot(id, revision, signal, request, onProgress, guest && checkpointOwner);
  signal?.throwIfAborted();
  onProgress?.({ phase: 'verify' });
  let digest;
  if (expectedDigest !== undefined || includeDigest) {
    if (!crypto.subtle) throw snapshotReadError('snapshot-invalid');
    digest = snapshotDigestHex(await crypto.subtle.digest('SHA-256', data));
    if (expectedDigest !== undefined && digest !== expectedDigest) throw snapshotReadError('snapshot-invalid');
    signal?.throwIfAborted();
  }
  if (confirmProject) {
    const confirming = snapshotConfirmationSignal(signal);
    await confirmProject(confirming);
    confirming.throwIfAborted();
  }
  if (guest) {
    await readGuestCommenterSession(project.id, { signal: snapshotConfirmationSignal(signal), request, checkpointOwner });
  } else if (checkpointOwner) {
    await verifySavedAccountSession(project.id, checkpointOwner, { signal: snapshotConfirmationSignal(signal), request });
  }
  signal?.throwIfAborted();
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, data);
    return { doc, draft: validateAccountDocument(doc), ...(includeDigest && { digest }) };
  } catch {
    doc.destroy();
    throw snapshotReadError('snapshot-invalid');
  }
}

export async function readLatestCommenterSavedDocument(project, { signal, checkpointOwner, request = fetch } = {}) {
  const guest = guestCommenterProject(project);
  if (!isCheckpointOwner(checkpointOwner) || !guest && (!validAccountProject(project) || !canReviewNamedCommenterProject(project))) {
    throw snapshotReadError('not-authorized');
  }

  async function readProjectHead(confirming) {
    confirming.throwIfAborted();
    const head = guest
      ? await readGuestCommenterProject(project.id, { signal: confirming, request, checkpointOwner })
      : await readSharedProject(project.id, confirming, request, checkpointOwner);
    confirming.throwIfAborted();
    if (!guest && (!validAccountProject(head) || head.id !== project.id || head.role !== 'commenter')) throw snapshotReadError('not-authorized');
    if (!guest && !canReviewNamedCommenterProject(head) || head.revision <= project.revision) throw snapshotReadError('revision-changed');
    return head;
  }

  const latest = await readProjectHead(snapshotConfirmationSignal(signal));
  // Recheck the same access and saved head after reading the snapshot, before verifying the session and decoding it.
  const document = await readSavedAccountDocument(latest, { signal, checkpointOwner, request }, async (confirming) => {
    if ((await readProjectHead(confirming)).revision !== latest.revision) throw snapshotReadError('revision-changed');
  });
  return { project: latest, ...document };
}

const rejectedStatus = {
  401: 'access', 403: 'access', 404: 'access', 413: 'too-large', 429: 'daily-limit', 507: 'storage-limit',
};
const serviceLimitStatus = { 429: 'service-daily-limit', 507: 'service-storage-limit' };

function receiptRevision(receipt, projectId, expected) {
  if (receipt?.projectId !== projectId || !Number.isSafeInteger(receipt.snapshotRevision) || receipt.snapshotRevision < 1) return null;
  // Deleting the newest snapshot can leave the current project revision pointing to an older snapshot.
  if (receipt.status === 'unchanged' && receipt.headRevision === expected && receipt.snapshotRevision <= expected) return expected;
  if (receipt.status === 'committed' && receipt.headRevision === expected + 1 &&
      receipt.snapshotRevision === receipt.headRevision) return expected + 1;
  return null;
}

export function createAccountSnapshotSaver(doc, project, { request = fetch, checkpoint, now = Date.now } = {}) {
  const projectPath = '/api/latex/projects/' + encodeURIComponent(project.id);
  const listeners = new Set();
  let expectedRevision = project.revision;
  let generation = 0;
  let pending;
  let dailyRefusal;
  let recoveredRoomReceipt;
  let savedHead;
  let savedVersionProof;
  let savedHeadCheck;
  let contentTimer;
  let active;
  let closed = false;

  function view(status, revision, retryAt) {
    const actor = savedVersionProof && savedVersionProof.revision === revision && savedVersionProof.actor;
    const contentMatches = status === 'changed' && savedVersionProof?.matches && revision === savedVersionProof.revision;
    return { status, revision, ...(contentMatches && { contentMatches }), ...(actor && { actor }), ...(!pending && status !== 'session-changed' && checkpoint &&
      checkpoint.getCapability() === undefined && { available: false }),
      ...(status === 'retry' && pending?.roomEpoch && { canRetryOffline: true }),
      ...(status === 'retry' && pending?.notFound && checkpoint.getCapability()?.checkpointOwner === pending.checkpointOwner &&
        { canSaveFresh: true }),
      ...(retryAt !== undefined && { retryAt }) };
  }
  let state = view('idle', null);

  function report(status, revision = state.revision, retryAt) {
    state = view(status, revision, retryAt);
    for (const listener of listeners) listener();
  }

  function reportSavedVersion({ revision, digest, actor, savedContentDigest: displayDigest }, capability, liveMatches) {
    // The verified saved bytes can be known even after the live draft has changed.
    // A no-op checkpoint can confirm an already attributed version without returning its actor.
    const knownActor = actor ?? [savedHead, savedVersionProof, capability?.confirmedHead].find((head) =>
      head?.actor && head.revision === revision && head.digest === digest && (!head.capability || head.capability === capability))?.actor;
    savedVersionProof = isCheckpointOwner(capability?.checkpointOwner) && isSavedDigest(digest)
      ? { revision, digest, capability, actor: knownActor } : undefined;
    if (liveMatches && savedVersionProof) {
      // An unsupported projection must never prevent reporting an authenticated receipt.
      try { savedVersionProof.content = savedProjectContent(doc); }
      catch { savedVersionProof.content = null; }
    } else if (savedVersionProof && capability.historyId && isSavedDigest(displayDigest)) {
      // Edits (including an undo) may have reached us before the receipt.
      // A content match can clear the pending indicator but never certify live bytes.
      savedVersionProof.displayDigest = displayDigest;
      savedVersionProof.hashes = new WeakMap();
      scheduleComparison(savedVersionProof);
    }
    report(liveMatches ? 'saved' : 'changed', revision);
  }

  function roomProofInvalidated(operation) {
    const current = checkpoint?.getCapability()?.checkpointOwner;
    return checkpoint?.hasSessionChanged?.() || checkpoint?.getHistoryIssue?.() ||
      operation?.checkpointOwner && current && current !== operation.checkpointOwner;
  }

  function getSavedVersionDigest(revision) {
    if (closed || !savedVersionProof?.digest || revision !== expectedRevision || savedVersionProof.revision !== revision ||
        checkpoint?.getCapability() !== savedVersionProof.capability || roomProofInvalidated()) return undefined;
    return savedVersionProof.digest;
  }

  function retireOwnership() {
    pending = null;
    dailyRefusal = null;
    recoveredRoomReceipt = null;
    savedHead = null;
    savedVersionProof = undefined;
    retireSavedHeadCheck();
    active?.abort();
    report('session-changed');
  }

  function reconcileRecoveredReceipt(receipt, capability) {
    if (capability.roomEpoch !== receipt.roomEpoch || capability.checkpointOwner !== receipt.checkpointOwner) return false;
    if (capability.revision === receipt.revision) {
      reportSavedVersion(receipt, capability, receipt.generation === generation);
      return true;
    }
    // The room and the receipt lookup can finish in either order. A newer
    // confirmed head supersedes the receipt, but only a matching draft is saved.
    const head = capability.confirmedHead;
    if (!head || head.revision !== capability.revision || head.revision <= receipt.revision) return false;
    if (!savedHead || head.revision > savedHead.revision) savedHead = { ...head, capability };
    adoptSavedHead(); // An active lookup drains this notification in its finally block.
    return true;
  }

  function syncCapability() {
    if (roomProofInvalidated(pending ?? recoveredRoomReceipt)) { retireOwnership(); return; }
    const capability = checkpoint.getCapability();
    if (savedHead && savedHead.capability !== capability) savedHead = null;
    if (savedVersionProof && savedVersionProof.capability !== capability) {
      savedVersionProof = undefined;
      retireSavedHeadCheck();
    }
    if (recoveredRoomReceipt && capability) {
      const receipt = recoveredRoomReceipt;
      recoveredRoomReceipt = null;
      if (reconcileRecoveredReceipt(receipt, capability)) return;
    }
    const confirmed = capability?.confirmedHead;
    const needsCurrentProof = state.status !== 'saved' || savedVersionProof?.capability !== capability;
    if (confirmed && !active && !pending && state.status !== 'historical' && state.status !== 'session-changed' &&
        (confirmed.revision > expectedRevision || confirmed.revision === expectedRevision && needsCurrentProof)) {
      savedHead = { ...confirmed, capability };
      adoptSavedHead(true);
      return;
    }
    // A recovered working draft can have a different edit history even after a
    // full undo. Its content reference cannot authorize a new revision or attest bytes.
    if (!confirmed && !savedVersionProof && !active && !pending && capability?.checkpointOwner && capability.historyId &&
        capability.revision === expectedRevision && isSavedDigest(capability.savedContentDigest) &&
        ['idle', 'changed', 'saved'].includes(state.status)) {
      savedVersionProof = { capability, revision: expectedRevision, displayDigest: capability.savedContentDigest,
        hashes: new WeakMap() };
      if (state.status === 'saved') {
        scheduleComparison(savedVersionProof);
        report('changed', expectedRevision);
        return;
      }
    }
    if (savedVersionProof?.displayDigest && !savedVersionProof.matches) scheduleComparison(savedVersionProof);
    const hasConfirmedVersion = state.status === 'saved' || state.status === 'changed';
    const newerUnverifiedHead = capability?.checkpointOwner && !active && !pending && hasConfirmedVersion &&
      capability.revision > state.revision;
    report(newerUnverifiedHead ? 'revision-changed' : state.status, state.revision, state.retryAt);
  }

  function retireSavedHeadCheck() {
    savedHeadCheck?.abort();
    savedHeadCheck = null;
  }

  function adoptSavedHead(allowCurrent = false) {
    if (closed || active || pending || !savedHead) return;
    const head = savedHead;
    savedHead = null;
    const { revision, digest, capability, actor } = head;
    // A racing checkpoint may have learned the revision from a conflict before adopting the peer save.
    const resolvesConflict = state.status === 'revision-changed' &&
      (actor || capability.historyId && isSavedDigest(head.savedContentDigest));
    if (checkpoint.getCapability() !== capability || revision < expectedRevision ||
        (revision === expectedRevision && !allowCurrent && !resolvesConflict)) return;
    expectedRevision = revision;
    dailyRefusal = null;
    const observed = generation;
    retireSavedHeadCheck();
    const check = new AbortController();
    savedHeadCheck = check;
    const current = () => savedHeadCheck === check && !closed && !active && !pending &&
      revision === expectedRevision && observed === generation && checkpoint.getCapability() === capability &&
      !roomProofInvalidated() && checkpoint.canStartSave?.() !== false && !doc.store.pendingStructs && !doc.store.pendingDs;
    reportSavedVersion(head, capability, false);
    if (!current()) return;
    // The authenticated digest must match the complete current update in the room's encoding.
    void matchesRoomSnapshot(Y.encodeStateAsUpdate(doc), digest, check.signal).then((matches) => {
      if (matches && current()) reportSavedVersion(head, capability, true);
    }).catch(() => {}).finally(() => {
      if (savedHeadCheck === check) savedHeadCheck = null;
    });
  }

  const unsubscribeSavedHead = checkpoint?.subscribeSavedHead?.((notice, capability) => {
    if (!savedHead || notice.revision > savedHead.revision) savedHead = { ...notice, capability };
    adoptSavedHead();
  });

  function hasTextMain() {
    const { files, settings } = projectMaps(doc);
    const main = settings.get('main');
    if (typeof main !== 'string' || !texFile(main)) return false;
    const file = files.get(main);
    return typeof file === 'string' || file instanceof Y.Text;
  }

  function changed(_update, _origin, _doc, transaction) {
    generation++;
    retireSavedHeadCheck();
    // Debounce the presentation check, never the invalidation of a live proof.
    clearTimeout(contentTimer);
    const proof = savedVersionProof;
    if (proof) {
      proof.matches = false;
      proof.content?.invalidate(transaction);
      if (proof.hashes) for (const type of transaction.changed.keys()) proof.hashes.delete(type);
    }
    if (state.status === 'saved' || state.contentMatches) report('changed');
    else if (state.status === 'snapshot-main-missing' && hasTextMain()) report('failed');
    if (proof?.content || proof?.displayDigest) scheduleComparison(proof);
  }

  function comparisonCurrent(proof) {
    return !closed && !active && !pending && savedVersionProof === proof && proof.revision === expectedRevision &&
      checkpoint.getCapability() === proof.capability && checkpoint.canStartSave?.() !== false && !roomProofInvalidated() &&
      !doc.store.pendingStructs && !doc.store.pendingDs;
  }

  function scheduleComparison(proof) {
    clearTimeout(contentTimer);
    const observed = generation;
    const current = () => observed === generation && comparisonCurrent(proof) &&
      (state.status === 'changed' || proof.displayDigest && state.status === 'idle');
    contentTimer = setTimeout(async () => {
      if (!current()) return;
      try {
        if (proof.displayDigest) {
          const hash = await savedContentDigest(doc, sha256, proof.hashes);
          if (!hash || !current()) return;
          proof.matches = hash === proof.displayDigest;
        } else {
          if (!proof.content?.matches()) return;
          proof.matches = true;
        }
      } catch { return; }
      report('changed', proof.revision);
    }, 240);
  }
  doc.on('update', changed);
  const unsubscribe = checkpoint?.subscribe(syncCapability);
  const initial = checkpoint?.getCapability();
  if (initial?.confirmedHead || initial?.savedContentDigest) syncCapability();

  async function httpSnapshot(operation, signal) {
    const response = await accountApiRequest(request, projectPath + '/snapshot', {
      method: 'PUT', signal,
      body: operation.bytes,
      headers: {
        'Content-Type': coveredSnapshotMediaType,
        'Idempotency-Key': operation.id,
        'X-Strata-Expected-Revision': String(operation.expectedRevision),
      },
    });
    if (response.ok) return { status: response.status, receipt: await response.json() };
    const busyJson = response.status === 503 &&
      /^application\/json(?:[ \t]*;|$)/iu.test(response.headers.get('Content-Type') ?? '');
    if (serviceLimitStatus[response.status] || response.status === 422 || response.status === 423 || busyJson) {
      const failure = await response.json().catch(() => null);
      const retryAfter = response.headers.get('Retry-After');
      return { status: response.status, error: failure?.error,
        retryAfterSeconds: retryAfter && /^\d+$/u.test(retryAfter) ? Number(retryAfter) : undefined };
    }
    if (response.status !== 409) return { status: response.status };
    const { error } = await response.json();
    const header = response.headers.get('X-Strata-Project-Revision');
    return { status: 409, error, currentRevision: header && /^\d+$/u.test(header) ? Number(header) : null };
  }

  async function sameSession(operation, signal) {
    signal.throwIfAborted();
    if (roomProofInvalidated(operation)) return false;
    const target = project.sharedAccess ? '&project=' + encodeURIComponent(project.id) : '';
    const response = await accountApiRequest(request, '/api/latex/auth/session' + checkpointOwnerQuery + target, {
      method: 'GET', signal,
    });
    if (!response.ok) throw new Error('Could not recheck the account session.');
    const status = await response.json();
    signal.throwIfAborted();
    if (status?.signedIn === false) return false;
    if (status?.signedIn !== true || !isCheckpointOwner(status.checkpointOwner)) {
      throw new Error('The account session could not be verified.');
    }
    return status.checkpointOwner === operation.checkpointOwner;
  }

  async function checkpointResult(operation, signal, replay) {
    let result;
    const { checkpointOwner } = operation;
    if (replay) {
      const path = projectPath + '/checkpoints/' + encodeURIComponent(operation.id);
      const response = await accountApiRequest(request, path + (checkpointOwner ? checkpointOwnerQuery : ''), {
        method: 'GET', signal,
      });
      if (!response.ok) {
        if (checkpointOwner && (response.status === 401 || response.status === 404 && !(await sameSession(operation, signal)))) {
          return { ownerChanged: true };
        }
        return { status: response.status, unconfirmed: response.status === 404 };
      }
      if (checkpointOwner) {
        const owner = response.headers.get('X-Strata-Checkpoint-Owner');
        if (response.status !== 200 || !isCheckpointOwner(owner)) throw new Error('The checkpoint receipt has no session proof.');
        if (owner !== checkpointOwner) return { ownerChanged: true };
      }
      result = await response.json();
    } else result = await checkpoint.send(operation, signal, () => { operation.sent = true; });
    const storageRefusal = result?.status === 507 && result.error === 'snapshot-storage-unavailable' ||
      result?.status === 503 && result.error === 'snapshot-writes-busy';
    if (result?.type !== 'checkpoint-result' || result.version !== 1 || result.operationId !== operation.id ||
        result.clientGeneration !== operation.generation || !Number.isInteger(result.status) ||
        ((result.status === 200 || storageRefusal) && (result.roomEpoch !== operation.roomEpoch ||
          !Number.isSafeInteger(result.generation) || result.generation < 0)) ||
        (storageRefusal && (result.receipt || result.confirmedRoomReceipt))) {
      throw new Error('The room save reply does not match this request.');
    }
    if (replay && checkpointOwner) {
      if (result.status !== 200 || receiptRevision(result.receipt, project.id, operation.expectedRevision) === null) {
        throw new Error('The checkpoint receipt does not confirm the requested version.');
      }
      if (!(await sameSession(operation, signal))) return { ownerChanged: true };
    }
    return result;
  }

  async function save() {
    if (closed || active || state.available === false || state.status === 'saved' || state.status === 'session-changed') return;
    if (!pending && checkpoint?.canStartSave?.() === false) return;
    const replay = Boolean(pending);
    const wasUnconfirmed = state.status === 'retry';
    if (!pending) {
      const capability = checkpoint?.getCapability();
      // Keep the confirmed refusal for this draft on this admitted socket until the server's retry time.
      if (dailyRefusal && dailyRefusal.capability === capability && dailyRefusal.generation === generation &&
          dailyRefusal.retryAt > now()) return;
      dailyRefusal = null;
      recoveredRoomReceipt = null;
      const roomEpoch = capability?.roomEpoch;
      const bytes = roomEpoch ? null : Y.encodeStateAsUpdate(doc);
      if (bytes && bytes.byteLength > maxAccountSnapshotBytes) { report('too-large'); return; }
      pending = { bytes, roomEpoch, generation, expectedRevision, id: newId(),
        ...(capability?.checkpointOwner && { checkpointOwner: capability.checkpointOwner, capability }) };
    }
    const operation = pending;
    retireSavedHeadCheck();
    const controller = new AbortController();
    active = controller;
    const current = () => !closed && active === controller && pending === operation;
    // A freshly queued checkpoint reaches the relay after the updates ahead of it.
    const queuedBytes = operation.roomEpoch && !replay ? checkpoint.getQueuedUploadBytes?.() : 0;
    const timeout = operation.roomEpoch ? snapshotUploadWaitMs(queuedBytes ?? 0) : accountUploadResponseMs;
    const deadline = setTimeout(() => controller.abort(), timeout);
    report('saving');
    try {
      const result = await (operation.roomEpoch ? checkpointResult(operation, controller.signal, replay) :
        httpSnapshot(operation, controller.signal));
      if (!current()) return;
      controller.signal.throwIfAborted();
      if (result.ownerChanged || roomProofInvalidated(operation)) { retireOwnership(); return; }
      const { status, receipt, error, currentRevision, unconfirmed, retryAfterSeconds, draftExceedsLimit } = result;
      const busy = status === 503 && error === 'snapshot-writes-busy';
      const retryAt = (status === 429 || busy) && Number.isSafeInteger(retryAfterSeconds) &&
        retryAfterSeconds > 0 && retryAfterSeconds <= maxRetryAfterSeconds ? now() + retryAfterSeconds * 1000 : undefined;
      let revision = status === 200 ? receiptRevision(receipt, project.id, operation.expectedRevision) : null;
      const shared = result.confirmedRoomReceipt;
      // Legacy peers still receive a revision conflict. A matching receipt confirms this socket's submitted generation.
      if (status === 409 && error === 'revision-conflict' && operation.roomEpoch && result.roomEpoch === operation.roomEpoch &&
          Number.isSafeInteger(result.generation) && result.generation >= 0 && Number.isSafeInteger(currentRevision) &&
          currentRevision > operation.expectedRevision && shared?.status === 'unchanged' && shared.snapshotRevision === currentRevision) {
        revision = receiptRevision(shared, project.id, currentRevision);
      }
      if (status === 200 || revision !== null) {
        if (revision === null) { report('retry'); return; }
        expectedRevision = revision;
        pending = null;
        const capability = checkpoint?.getCapability();
        const { roomEpoch, checkpointOwner, generation: submitted } = operation;
        const confirmedReceipt = status === 200 ? receipt : shared;
        const digest = confirmedReceipt.snapshotRevision === revision ? confirmedReceipt.digest : undefined;
        // The original socket's readiness predates this save. The resumed socket checks the head again.
        const recovered = replay && checkpointOwner && capability !== operation.capability
          ? { roomEpoch, checkpointOwner, revision, generation: submitted, digest } : null;
        if (recovered && capability && reconcileRecoveredReceipt(recovered, capability)) return;
        if (recovered && !capability) recoveredRoomReceipt = recovered;
        if (roomEpoch && (recovered || capability?.roomEpoch !== roomEpoch)) {
          savedVersionProof = undefined;
          report('historical', revision);
        } else {
          const savedContentDigest = roomEpoch && !replay ? result.savedContentDigest : undefined;
          reportSavedVersion({ revision, digest, savedContentDigest }, capability, submitted === generation);
        }
      } else if (status === 409) {
        pending = null;
        if (error === 'revision-conflict' && Number.isSafeInteger(currentRevision) && currentRevision > expectedRevision) {
          expectedRevision = currentRevision;
          report('revision-changed');
        } else report(accountQuotaRefusal(status, error) ?? (error === 'snapshot-head-not-covered' ? 'head-not-covered' : 'conflict'));
      } else if (replay && status === 404 && operation.checkpointOwner) {
        operation.notFound = true;
        report('retry');
      } else if (busy) {
        // HTTP can retry the same frozen bytes. A room can checkpoint its current generation next time.
        if (operation.roomEpoch) pending = null;
        report(wasUnconfirmed ? 'retry' : error, state.revision, retryAt);
      } else if (!operation.roomEpoch && status === 408) {
        // The HTTP timeout carries no receipt for the frozen upload.
        report('retry');
      } else if (status < 500 || status === 507) {
        pending = null;
        if (!replay && operation.capability && status === 429 && retryAt !== undefined &&
            (error === 'daily-limit' || error === 'service-daily-limit')) {
          dailyRefusal = { capability: operation.capability, generation: operation.generation, retryAt };
        }
        let outcome = unconfirmed ? 'unconfirmed' : rejectedStatus[status] ?? 'failed';
        if (error && error === serviceLimitStatus[status]) outcome = error;
        if (!unconfirmed) outcome = accountQuotaRefusal(status, error) ?? outcome;
        if (status === 507 && error === 'snapshot-storage-unavailable') outcome = error;
        if (status === 507 && error === 'storage-limit' && draftExceedsLimit === true) outcome = 'too-large';
        if (status === 422 && error === 'snapshot-main-missing' &&
            (operation.generation === generation || !hasTextMain())) outcome = error;
        report(outcome, state.revision, retryAt);
      } else report('retry');
    } catch {
      // A missing receipt can mean the server committed successfully. Keep this exact operation for retry.
      if (current()) {
        if (operation.checkpointOwner && !operation.sent) { pending = null; report('failed'); }
        else report('retry');
      }
    } finally {
      clearTimeout(deadline);
      if (active === controller) active = null;
      adoptSavedHead();
    }
  }

  return {
    save,
    saveFresh() {
      if (closed || active || !state.canSaveFresh || checkpoint?.canStartSave?.() === false) return;
      pending = null;
      adoptSavedHead();
      return save();
    },
    getState: () => state,
    getSavedVersionDigest,
    hasMatchingSavedContent(revision) {
      return Boolean(state.contentMatches && revision === state.revision && savedVersionProof?.matches &&
        comparisonCurrent(savedVersionProof));
    },
    getConfirmedSavedDigest() {
      if (state.status !== 'saved' || state.available === false || checkpoint?.canStartSave?.() === false ||
          doc.store.pendingStructs || doc.store.pendingDs) return undefined;
      return getSavedVersionDigest(state.revision);
    },
    subscribe(listener) {
      if (!closed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribeSavedHead?.();
      doc.off('update', changed);
      clearTimeout(contentTimer);
      retireSavedHeadCheck();
      active?.abort();
      active = null;
      pending = null;
      dailyRefusal = null;
      recoveredRoomReceipt = null;
      savedHead = null;
      savedVersionProof = undefined;
      report('closed');
      listeners.clear();
    },
  };
}
