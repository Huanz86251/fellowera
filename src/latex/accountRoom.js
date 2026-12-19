import { accountReadRetryDelay, waitForAccountReadRetry } from '../shared/account-retry.js';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { createRoomCheckpointTransport, isCheckpointOwner } from './accountCheckpoint.js';
import { accountRoomDeliveryProtocol } from './accountRoomDelivery.js';
import { accountRoomFrameBytes, snapshotUploadWaitMs } from './accountRoomLimits.js';
import { accountApiRequest, accountApiUrl } from './accountEndpoint.js';
import { readSharedProject, validAccountProject } from './accountProjectSharing.js';
import { snapshot } from './project.js';
import { matchesRoomSnapshot } from './roomSnapshotProof.js';
import { createRoomCursors } from './accountRoomCursors.js';
import { createRoomMergeReview } from './accountRoomMerge.js';
import { changedVersionFiles } from './versionRecovery.js';

const reconnectStart = 200;
const reconnectLimit = 30_000;
const admissionReadTimeout = 15_000;
const sessionActivityInterval = 60_000;
const roomEntryRetryDelays = [2_000, 5_000];
const temporaryMembershipStatus = new Set([408, 500, 502, 503, 504]);
const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const deniedMembership = { 401: 'sign-in-required', 403: 'forbidden', 404: 'not-found' };
const signedRefusals = { ...deniedMembership, 403: 'edit-access-required', 409: 'review-session-changed' };
const idleCloseCode = 4410;
const accountFetch = (path, options) => fetch(new URL(path, location.origin), options);

function roomFailure(code) {
  const messages = {
    timeout: 'The account room did not synchronize in time.',
    'session-changed': 'The account room session changed.',
    'session-unverified': 'The account room session could not be verified.',
    'project-update-unavailable': 'The latest change was kept in this browser because the room could not accept it.',
    'history-changed': 'The cloud project history changed.',
    'room-busy': 'Live editing is temporarily busy.',
    'room-full': 'The live room is full.',
    'room-source-conflict': 'The same file changed independently in two drafts.',
    'project-recovery-read-only': 'The cloud project is read-only.',
  };
  const message = messages[code] ?? 'The account room is offline.';
  return Object.assign(new Error(message), { code });
}

export function canEditAccountRoom(role) {
  return role === 'owner' || role === 'editor';
}

async function readRoomMembership(projectId, checkpointOwner, signal, include, { retry = false, onBusy, onRefusal } = {}) {
  if (!isCheckpointOwner(checkpointOwner) || typeof projectId !== 'string' || !projectIdPattern.test(projectId) || signal.aborted) return null;
  const readSignal = AbortSignal.any([signal, AbortSignal.timeout(admissionReadTimeout)]);
  const path = '/api/latex/projects/' + projectId + '/membership?include=' + include;
  for (let attempt = 0; !readSignal.aborted; attempt++) {
    let retryAfter;
    try {
      const response = await accountApiRequest(accountFetch, path, { signal: readSignal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner } });
      if (response.status === 200) {
        const result = await response.json();
        return !readSignal.aborted && result?.version === 1 ? result : null;
      }
      if (onRefusal && signedRefusals[response.status]) {
        // A gateway page or an unfamiliar response cannot confirm a change of access.
        const reason = (await response.json())?.error;
        if (!readSignal.aborted && reason === signedRefusals[response.status]) {
          onRefusal(reason === 'review-session-changed' ? 'session-changed' : 'access-lost');
        }
        return null;
      }
      void response.body?.cancel().catch(() => {});
      if (onBusy && (temporaryMembershipStatus.has(response.status) || response.status === 429)) {
        onBusy(response);
        return null;
      }
      if (!temporaryMembershipStatus.has(response.status)) return null;
      retryAfter = response.headers.get('Retry-After');
    } catch (error) {
      if (error instanceof SyntaxError) return null;
    }
    const delay = roomEntryRetryDelays[attempt];
    if (!retry || delay === undefined || readSignal.aborted) break;
    try {
      if (!await waitForAccountReadRetry(retryAfter, readSignal, delay)) break;
    } catch (error) {
      if (!readSignal.aborted) throw error;
      break;
    }
  }
  return null;
}

async function readRoomAdmission(projectId, checkpointOwner, signal, options) {
  const result = await readRoomMembership(projectId, checkpointOwner, signal, 'room-admission', options);
  if (result?.roomAdmission === 'recovery-read-only') return 'project-recovery-read-only';
  if (result?.roomAdmission === 'busy') return 'room-busy';
  if (result?.roomAdmission === 'full') return 'room-full';
  return result?.roomAdmission === 'unknown' ? 'unknown' : null;
}

function capacityIssue(admission) {
  return admission === 'room-full' || admission === 'room-busy';
}

export async function readAccountRoomAccess(projectId, checkpointOwner, signal) {
  const result = await readRoomMembership(projectId, checkpointOwner, signal, 'room-access', { retry: true });
  return typeof result?.recoveryReadOnly === 'boolean' ? !result.recoveryReadOnly : null;
}

export async function readAccountRoomRefusal(error, projectId, checkpointOwner, signal) {
  if (error?.code !== 'offline' || error.beforeSocketOpen !== true || error.admissionChecked) return null;
  const admission = await readRoomAdmission(projectId, checkpointOwner, signal);
  return admission === 'unknown' ? null : admission;
}

export function connectAccountRoom(doc, projectId, onStatus, {
  timeoutMs = 30_000, expectedCheckpointOwner, expectedHistoryId, minimumRevision, recovery, idlePause,
  namedAccount = false, admissionCheckpointOwner = expectedCheckpointOwner,
} = {}) {
  if (typeof projectId !== 'string' || !projectIdPattern.test(projectId)) {
    throw new TypeError('A valid account project ID is required.');
  }
  const requiresProof = expectedCheckpointOwner !== undefined;
  const initialNamedCheckpointOwner = !requiresProof && namedAccount && isCheckpointOwner(admissionCheckpointOwner)
    ? admissionCheckpointOwner : undefined;
  if (!(doc instanceof Y.Doc) || doc.isDestroyed || (!requiresProof && Y.encodeStateVector(doc).byteLength !== 1) ||
      doc.store.pendingStructs || doc.store.pendingDs) {
    throw new TypeError('An account room must start with a new, empty document.');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('An account room requires a positive sync timeout.');
  if (idlePause !== undefined && (typeof idlePause?.prepare !== 'function' || typeof idlePause?.canResume !== 'function')) {
    throw new TypeError('An idle room requires a durable local draft before parking and resuming.');
  }

  const endpoint = new URL(accountApiUrl('/api/latex/rooms'), location.origin);
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') throw new TypeError('An HTTP site is required.');
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';

  const listeners = new Set();
  const reviewListeners = new Set();
  const workingListeners = new Set();
  let status;
  let issue = null;
  let workingStatus = null;
  let workingDraftCheck;
  let stopped = false;
  let syncedOnce = false;
  let opened = false;
  let firstRetryCount = 0;
  let retryCount = 0;
  let retryNotBefore = 0;
  // UI snapshot only. Scheduling stays on the monotonic clock.
  let retryState = null;
  let checkAccess = false;
  let accessCheck;
  let sessionActivity;
  let nextSessionActivity = 0;
  let retryTimer;
  let deadline;
  let downloadDeadline;
  let interruption = recovery && requiresProof ? { pending: true } : null;
  let before;
  let idleSupported;
  let idleOffer;
  let parked;
  let waking;
  let editGeneration = 0;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // A caller can close before it starts awaiting the first synchronization.
  void ready.catch(() => {});
  const merge = namedAccount ? createRoomMergeReview(doc, originals => {
    if (stopped || !checkpoint.canStartSave() || !recovery?.savePeerDraft) return;
    const saved = recovery.savePeerDraft(originals);
    if (saved) recovery.restored?.(saved);
    return saved;
  }) : undefined;
  const checkpoint = createRoomCheckpointTransport({
    merge,
    onCursor: message => cursors?.receive(message),
    applyResolution(update) {
      // A local choice can change Yjs history without changing the visible
      // draft. Capture it before the reviewed exchange in either case.
      if (recovery?.saveDraft && interruption?.pending) {
        try {
          const saved = recovery.saveDraft();
          if (saved) {
            reportRecovery(saved);
            finishCapture();
          }
        } catch (error) { recovery.failed?.(error); }
      }
      Y.applyUpdate(doc, update, provider);
    },
    onSourceConflict: () => stop(roomFailure('room-source-conflict')),
    expectedCheckpointOwner, expectedHistoryId, initialNamedCheckpointOwner, minimumRevision, resumeDiscoveryMs: timeoutMs,
    onIdlePause: idlePause && receiveIdleNotice,
    onSocketOpen: () => { opened = true; },
    onDownloadProgress: extendSynchronizationDeadline,
    onStateRequest(socket) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      sync.writeSyncStep1(encoder, doc);
      socket.send(encoding.toUint8Array(encoder));
    },
    // Let the local Yjs update reach draft storage and save-generation listeners.
    onFrameLimit: () => queueMicrotask(() => stop(roomFailure('frame-too-large'))),
    onReviewChange(eventId) {
      for (const listener of reviewListeners) listener(eventId);
    },
    onWorkingDraft(record) {
      retireWorkingDraftCheck();
      if (record?.status !== 'stored') { reportWorking(record?.status ?? null); return; }
      const capability = checkpoint.getCapability();
      const check = new AbortController();
      workingDraftCheck = check;
      const current = () => workingDraftCheck === check && !stopped && checkpoint.getCapability() === capability &&
        !checkpoint.hasSessionChanged() && checkpoint.canStartSave() &&
        !doc.store.pendingStructs && !doc.store.pendingDs;
      reportWorking('pending');
      if (!current()) return;
      void matchesRoomSnapshot(Y.encodeStateAsUpdate(doc), record.digest, check.signal).then((matches) => {
        if (matches && current()) reportWorking('stored');
      }).catch(() => {}).finally(() => {
        if (workingDraftCheck === check) workingDraftCheck = null;
      });
    },
  });
  const cursors = namedAccount ? createRoomCursors(doc, checkpoint) : null;
  const provider = new WebsocketProvider(endpoint.href, projectId, doc, {
    connect: false,
    disableBc: true,
    protocols: [accountRoomDeliveryProtocol],
    WebSocketPolyfill: checkpoint.RoomSocket,
    // Schedule retries here so each attempt can keep the same authorization and local replica.
    shouldReconnect: () => false,
  });
  provider.awareness.setLocalState(null);
  const unsubscribeInitialAdmission = initialNamedCheckpointOwner && checkpoint.subscribe(() => {
    if (!syncedOnce && provider.synced && checkpoint.canStartSave()) finishSynchronization();
  });
  const unsubscribeIdle = idlePause && checkpoint.subscribe(offerIdleSupport);
  doc.on('update', draftChanged);
  if (recovery || merge) {
    doc.on('beforeTransaction', beforeUpdate);
    doc.on('afterTransaction', afterUpdate);
  }

  function clearRecovery() {
    interruption = null;
    before = undefined;
  }

  function finishCapture() {
    if (interruption?.awaitingPeer) clearRecovery();
    else if (interruption) interruption.pending = false;
    before = undefined;
  }

  function recoveryFailed(error) {
    finishCapture();
    recovery.failed?.(error);
  }

  function reportRecovery(saved) {
    if (!saved) return;
    merge?.backup(saved);
    if (recovery.restored) recovery.restored(saved);
    else void saved.catch((error) => recovery.failed?.(error));
  }

  function beforeUpdate(transaction) {
    if (transaction.origin !== provider || !interruption?.pending) return;
    try { before = recovery.captureDraft(interruption.base); }
    catch (error) { recoveryFailed(error); }
  }

  function afterUpdate(transaction) {
    if (merge && transaction.changed.size) {
      if (transaction.origin === provider && status === 'synced' && checkpoint.canStartSave()) merge.incoming(transaction);
      else merge.clearPrevious();
    }
    if (transaction.origin !== provider || !interruption?.pending) return;
    const capture = before;
    before = undefined;
    try {
      const saved = capture?.(transaction);
      if (!saved) return;
      finishCapture();
      reportRecovery(saved);
    } catch (error) { recoveryFailed(error); }
  }

  function currentTextFiles() {
    return Object.fromEntries(Object.entries(snapshot(doc).files).filter(([, file]) => typeof file === 'string'));
  }

  function armRecovery(files) {
    if (!recovery || stopped || !syncedOnce || doc.isDestroyed || (interruption && !interruption.awaitingPeer)) return;
    merge?.leave();
    interruption = { pending: true, base: { files: files ?? currentTextFiles() } };
  }

  function finishRecoveryOnSync() {
    if (!interruption?.pending || !interruption.base ||
        !changedVersionFiles(interruption.base.files, currentTextFiles()).length) {
      clearRecovery();
      return;
    }
    // Preserve our offline text even if another offline editor is still away.
    interruption.awaitingPeer = true;
    if (!recovery.saveDraft || interruption.savedLocal) return;
    interruption.savedLocal = true;
    try { reportRecovery(recovery.saveDraft()); }
    catch (error) { recovery.failed?.(error); }
  }

  function reportWorking(next) {
    if (workingStatus === next) return;
    workingStatus = next;
    for (const listener of workingListeners) listener();
  }

  function retireWorkingDraftCheck() {
    workingDraftCheck?.abort();
    workingDraftCheck = null;
  }

  function noteSessionActivity() {
    if (!namedAccount || status !== 'synced' || sessionActivity || performance.now() < nextSessionActivity) return;
    const owner = checkpoint.getVerifiedCheckpointOwner();
    if (!owner) return;
    const controller = new AbortController();
    sessionActivity = controller;
    nextSessionActivity = performance.now() + sessionActivityInterval;
    // Local editing and returning to the visible workbench refresh the browser credential even during a long socket connection.
    void readRoomMembership(projectId, owner, controller.signal, 'room-access').finally(() => {
      sessionActivity = undefined;
    });
  }

  function draftChanged(_update, _origin, _doc, transaction) {
    if (idleOffer) declineIdleOffer();
    if (transaction.local) {
      merge?.editing();
      noteSessionActivity();
      editGeneration++;
      if (waking?.opening) {
        finishIdleResume(false);
        provider.disconnect();
      }
    }
    if (interruption?.awaitingPeer && transaction.local) clearRecovery();
    retireWorkingDraftCheck();
    if (workingStatus) reportWorking('pending');
  }

  function report(next, nextIssue = null, nextRetry = null) {
    if (status === next && issue === nextIssue && retryState === nextRetry) return;
    retryState = nextRetry;
    const changed = status !== next;
    if (next !== 'synced') merge?.clearPrevious();
    status = next;
    issue = nextIssue;
    if (changed) onStatus?.(next);
    for (const listener of listeners) listener(next);
  }

  function offerIdleSupport() {
    const proof = checkpoint.getCapability();
    if (idlePause && status === 'synced' && proof?.idlePauseVersion === 1 && idleSupported !== proof &&
        checkpoint.sendIdlePause('room-idle-support', proof)) idleSupported = proof;
  }

  function clearIdleMarker(remove) {
    try { remove?.(); }
    catch { /* A later reload can still open the draft in parked mode. */ }
  }

  function clearIdleOffer() {
    const attempt = idleOffer;
    if (!attempt) return;
    idleOffer = undefined;
    attempt.controller.abort();
    checkpoint.resolveIdlePause(attempt.proof, false);
    clearIdleMarker(attempt.remove);
  }

  function declineIdleOffer() {
    const attempt = idleOffer;
    if (!attempt || attempt.declined) return;
    attempt.declined = true;
    checkpoint.sendIdlePause('room-idle-decline', attempt.proof, attempt.notice);
    // An already acknowledged offer may win the race against this withdrawal.
    if (!attempt.armed) clearIdleOffer();
  }

  function parkIdleOffer() {
    if (!idleOffer?.armed || parked) return;
    parked = idleOffer;
    idleOffer = undefined;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    checkpoint.resolveIdlePause(parked.proof, true);
    armRecovery(parked.recoveryBase);
    report('paused');
  }

  async function prepareIdleOffer(notice, proof) {
    if (stopped || status !== 'synced' || idleSupported !== proof || idleOffer) return;
    const controller = new AbortController();
    const attempt = { notice, proof, controller };
    idleOffer = attempt;
    try {
      const remove = await idlePause.prepare({ projectId, proof, offer: notice,
        revision: Math.max(proof.revision, checkpoint.getResumeRevision()), signal: controller.signal });
      if (idleOffer !== attempt) { clearIdleMarker(typeof remove === 'function' ? remove : undefined); return; }
      if (typeof remove !== 'function') { declineIdleOffer(); return; }
      attempt.remove = remove;
      if (recovery) attempt.recoveryBase = currentTextFiles();
      if (!checkpoint.sendIdlePause('room-idle-ready', proof, notice)) { declineIdleOffer(); return; }
      attempt.armed = true;
    } catch { if (idleOffer === attempt) declineIdleOffer(); }
  }

  function receiveIdleNotice(notice, proof) {
    if (notice.type === 'room-idle-offer') { void prepareIdleOffer(notice, proof); return; }
    if (idleOffer?.proof !== proof || idleOffer.notice.offerId !== notice.offerId || idleOffer.notice.generation !== notice.generation) return;
    if (notice.type === 'room-idle-cancel') clearIdleOffer();
    else parkIdleOffer();
  }

  function finishIdleResume(resumed, failure) {
    const attempt = waking;
    if (!attempt) return;
    waking = undefined;
    attempt.controller.abort();
    if (resumed) {
      clearIdleMarker(parked.remove);
      parked = undefined;
    } else if (!stopped) report('paused', failure);
    attempt.completion.resolve(resumed);
  }

  function resumeIdle() {
    if (waking) return waking.completion.promise;
    if (stopped || !parked?.disconnected || !checkpoint.canResume()) return Promise.resolve(false);
    const controller = new AbortController();
    let complete;
    const promise = new Promise(resolve => { complete = resolve; });
    const completion = { promise, resolve: complete };
    const attempt = { controller, completion };
    const context = { projectId, proof: parked.proof, offer: parked.notice,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]) };
    const generation = editGeneration;
    const refuse = issue => { if (waking === attempt) finishIdleResume(false, issue); };
    waking = attempt;
    report('waking');
    void (async () => {
      if (await idlePause.canResume(context) !== true) return refuse('local-draft-unavailable');
      context.signal.throwIfAborted();
      const response = await accountApiRequest(accountFetch, '/api/latex/auth/session?include=checkpoint-owner', { signal: context.signal });
      if (!response.ok) return refuse('session-unverified');
      const session = await response.json();
      if (session.signedIn !== true || session.checkpointOwner !== context.proof.checkpointOwner) {
        return refuse('session-changed');
      }
      const project = await readSharedProject(projectId, context.signal, accountFetch);
      if (!validAccountProject(project) || project.id !== projectId || project.format !== 'yjs-v1' || project.sharedAccess === true ||
          !canEditAccountRoom(project.role) || project.revision < Math.max(checkpoint.getResumeRevision(), 1)) {
        return refuse('access-lost');
      }
      if (await idlePause.canResume(context) !== true || generation !== editGeneration) return refuse('local-draft-unavailable');
      context.signal.throwIfAborted();
      if (waking !== attempt || !checkpoint.raiseResumeRevision(project.revision)) return refuse('session-unverified');
      attempt.opening = true;
      connect();
    })().catch(() => refuse('resume-unavailable'));
    return completion.promise;
  }

  function stop(error) {
    if (stopped) return;
    if (status === 'synced') merge?.leave();
    merge?.close();
    stopped = true;
    if (idleOffer?.armed) idleOffer = undefined;
    else clearIdleOffer();
    finishIdleResume(false);
    unsubscribeInitialAdmission?.();
    unsubscribeIdle?.();
    clearSynchronizationDeadline();
    clearTimeout(retryTimer);
    accessCheck?.abort();
    sessionActivity?.abort();
    retireWorkingDraftCheck();
    globalThis.window?.removeEventListener('online', retry);
    globalThis.document?.removeEventListener('visibilitychange', retryWhenVisible);
    doc.off('update', draftChanged);
    doc.off('beforeTransaction', beforeUpdate);
    doc.off('afterTransaction', afterUpdate);
    clearRecovery();
    cursors?.destroy();
    checkpoint.close({ changedSession: error.code === 'session-changed' });
    provider.destroy();
    provider.awareness.destroy();
    if (!syncedOnce) rejectReady(error);
    report('offline', typeof error.code === 'string' ? error.code : null);
    listeners.clear();
    reviewListeners.clear();
    workingListeners.clear();
  }

  function canRetry() {
    return !stopped && !parked && syncedOnce && checkpoint.canResume();
  }

  function offlineHint() {
    return globalThis.navigator?.onLine === false;
  }

  function scheduleReconnect(immediate = false) {
    if (status !== 'offline' || !canRetry() || accessCheck || retryTimer !== undefined) return;
    const remaining = retryNotBefore - performance.now();
    // navigator.onLine is only a hint. Keep a slow probe for stale signals and
    // missed online events, without postponing manual retry or a server deadline.
    const slowProbe = !immediate && remaining <= 0 && offlineHint();
    const delay = slowProbe ? reconnectLimit : Math.min(reconnectLimit, reconnectStart * 2 ** retryCount);
    if (!immediate && delay < reconnectLimit) retryCount++;
    const backoff = immediate ? 0 : delay * (0.8 + Math.random() * 0.2);
    const wait = Math.ceil(Math.max(backoff, remaining));
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!canRetry()) return;
      if (!immediate && !slowProbe && offlineHint()) return scheduleReconnect();
      if (checkAccess) void checkMembership();
      else connect();
    }, wait);
    if (remaining > 0) report('offline', null, Date.now() + wait);
    else if (retryState !== null) report('offline');
  }

  function retry() {
    // Returning online or focusing a tab may shorten local backoff, never a server's requested pause.
    if (!canRetry() || performance.now() < retryNotBefore) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    scheduleReconnect(true);
  }

  function retryWhenVisible() {
    if (document.visibilityState !== 'visible') return;
    noteSessionActivity();
    if (!offlineHint()) retry();
  }

  async function checkMembership() {
    const controller = new AbortController();
    accessCheck = controller;
    report('offline', issue, 'checking');
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let admission;
    let allowed = false;
    let refusal;
    let busy = false;
    function onBusy(response) {
      busy = true;
      // A reconnect already owns a retry loop. Do not block a fetch or open a second membership probe.
      const pause = accountReadRetryDelay(response.headers.get('Retry-After'), 2_147_483_000);
      if (pause) retryNotBefore = performance.now() + pause + Math.random() * 150;
    }
    try {
      if (namedAccount) {
        admission = await readRoomAdmission(projectId, checkpoint.getVerifiedCheckpointOwner(), controller.signal, {
          onBusy, onRefusal: issue => { refusal = issue; },
        });
      }
      // A plain role could refer to a different sign-in. Never use it to overrule a signed refusal.
      if (!admission && !busy && !refusal && !controller.signal.aborted) {
        const response = await accountApiRequest(accountFetch, '/api/latex/projects/' + projectId + '/membership', { signal: controller.signal });
        if (response.ok) {
          const role = (await response.json())?.role;
          allowed = canEditAccountRoom(role);
          if (role === 'viewer' || role === 'commenter') refusal = 'access-lost';
        } else if (temporaryMembershipStatus.has(response.status) || response.status === 429) {
          onBusy(response);
          void response.body?.cancel().catch(() => {});
        } else if (deniedMembership[response.status]) {
          // An ingress error page says nothing about the current project role.
          if ((await response.json())?.error === deniedMembership[response.status]) refusal = 'access-lost';
        }
      }
    } catch { /* A failed access check leaves the existing draft eligible for another retry. */ }
    finally { clearTimeout(timeout); accessCheck = undefined; }
    if (!canRetry()) return;
    if (admission === 'project-recovery-read-only') stop(roomFailure(admission));
    else if (refusal) stop(roomFailure(refusal));
    else if (capacityIssue(admission)) {
      // Keep the replica. Probe membership only while the project or service is at capacity.
      report('offline', admission);
      scheduleReconnect();
    } else if (allowed || admission) {
      checkAccess = false;
      connect();
    } else scheduleReconnect();
  }

  function connect() {
    try { provider.connect(); }
    catch {
      if (waking) finishIdleResume(false, 'resume-unavailable');
      else if (!syncedOnce) stop(roomFailure('offline'));
      else {
        checkAccess = true;
        report('offline');
        scheduleReconnect();
      }
    }
  }

  function failFirstConnection(error) {
    if (stopped || accessCheck || retryTimer !== undefined) return;
    error.beforeSocketOpen = !opened;
    // After opening a fresh replica may already contain part of the room's state.
    if (opened || !namedAccount || !isCheckpointOwner(admissionCheckpointOwner)) return stop(error);
    clearSynchronizationDeadline();
    const controller = new AbortController();
    accessCheck = controller;
    if (error.code === 'timeout') provider.disconnect();
    async function checkAvailability() {
      let admission = await readRoomAdmission(projectId, admissionCheckpointOwner, controller.signal, { retry: true });
      if (!capacityIssue(admission) || firstRetryCount !== 0 || controller.signal.aborted) return { admission };
      // One check for a departing peer. Allow a second, staggered check if
      // the service is still flushing idle projects. Never open a socket
      // on the strength of a timer alone.
      const initial = admission;
      await waitForAccountReadRetry(null, controller.signal, 1_000);
      admission = await readRoomAdmission(projectId, admissionCheckpointOwner, controller.signal);
      if (initial === 'room-busy' && admission === initial && !controller.signal.aborted) {
        await waitForAccountReadRetry(null, controller.signal, 2_000);
        admission = await readRoomAdmission(projectId, admissionCheckpointOwner, controller.signal);
      }
      return { admission, waited: true };
    }
    void checkAvailability().then(({ admission, waited }) => {
      if (stopped || accessCheck !== controller) return;
      accessCheck = undefined;
      const delay = roomEntryRetryDelays[firstRetryCount];
      if (admission === 'unknown' && delay !== undefined) {
        firstRetryCount++;
        if (waited) return connect();
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          if (!stopped) connect();
        }, delay);
      } else if (capacityIssue(admission) || admission === 'project-recovery-read-only') stop(roomFailure(admission));
      else stop(Object.assign(error, { admissionChecked: true }));
    }, () => {
      if (!stopped && accessCheck === controller) stop(Object.assign(error, { admissionChecked: true }));
    });
  }

  function clearSynchronizationDeadline() {
    clearTimeout(deadline);
    deadline = undefined;
  }

  function armSynchronizationDeadline(waitMs) {
    clearSynchronizationDeadline();
    deadline = setTimeout(() => {
      if (syncedOnce) provider.disconnect();
      else failFirstConnection(roomFailure('timeout'));
    }, waitMs);
  }

  function extendSynchronizationDeadline() {
    if (deadline === undefined) return;
    const remaining = downloadDeadline - performance.now();
    if (remaining > 0) armSynchronizationDeadline(Math.min(timeoutMs, remaining));
  }

  provider.on('status', ({ status: transport }) => {
    if (!stopped && transport === 'connecting') {
      opened = false;
      downloadDeadline = performance.now() + snapshotUploadWaitMs(accountRoomFrameBytes, timeoutMs);
      armSynchronizationDeadline(timeoutMs);
      if (!waking) report('connecting');
    }
  });
  function finishSynchronization() {
    if (stopped) return;
    const proof = checkpoint.getCapability();
    if (waking && (proof?.checkpointOwner !== parked.proof.checkpointOwner || proof.historyId !== parked.proof.historyId ||
        proof.revision < checkpoint.getResumeRevision())) {
      finishIdleResume(false, 'session-unverified');
      provider.disconnect();
      return;
    }
    if (requiresProof && (proof?.checkpointOwner !== expectedCheckpointOwner || proof.historyId !== expectedHistoryId)) {
      stop(roomFailure('session-unverified'));
      return;
    }
    finishRecoveryOnSync();
    merge?.finish(() => {
      if (!recovery?.saveDraft) return;
      try { reportRecovery(recovery.saveDraft()); }
      catch (error) { recovery.failed?.(error); }
    });
    syncedOnce = true;
    unsubscribeInitialAdmission?.();
    retryCount = 0;
    retryNotBefore = 0;
    clearSynchronizationDeadline();
    resolveReady();
    finishIdleResume(true);
    report('synced');
    offerIdleSupport();
  }

  provider.on('sync', (synced) => {
    if (!synced || stopped || checkpoint.isFrameLimited()) return;
    const firstNamedAdmission = initialNamedCheckpointOwner && !syncedOnce;
    checkpoint.discover();
    if (firstNamedAdmission && (syncedOnce || !checkpoint.canStartSave())) return;
    finishSynchronization();
  });
  provider.on('connection-close', (event) => {
    if (!parked && !idleOffer?.armed) armRecovery();
    // Let the provider finish disconnecting the socket before we destroy it or report the interruption.
    queueMicrotask(() => {
      if (stopped) return;
      clearSynchronizationDeadline();
      provider.disconnect();
      if (event?.code === 4409 && (event.reason === 'project-update-unavailable' || event.reason === 'frame-too-large')) {
        stop(roomFailure(event.reason));
        return;
      }
      if (waking) {
        const attempt = waking;
        const historyIssue = checkpoint.getHistoryIssue();
        if (opened || historyIssue || !parked) finishIdleResume(false, historyIssue ?? 'resume-unavailable');
        else void readRoomAdmission(projectId, parked.proof.checkpointOwner, attempt.controller.signal).then(admission => {
          if (waking === attempt) finishIdleResume(false,
            admission === 'project-recovery-read-only' || capacityIssue(admission) ? admission : 'resume-unavailable');
        });
        return;
      }
      if (idleOffer?.armed) parkIdleOffer();
      if (parked) {
        parked.disconnected = true;
        return;
      }
      // The close code does not identify an offer or authorize a pause on its own.
      const unarmedIdleClose = event?.code === idleCloseCode && event.reason === 'room-idle-paused';
      clearIdleOffer();
      if (!syncedOnce || !checkpoint.canResume()) {
        const historyIssue = checkpoint.getHistoryIssue();
        if (checkpoint.hasSessionChanged()) stop(roomFailure('session-changed'));
        else if (historyIssue) stop(roomFailure(historyIssue));
        else if (syncedOnce || (requiresProof && opened)) stop(roomFailure('session-unverified'));
        else failFirstConnection(roomFailure('offline'));
        return;
      }
      checkAccess = !opened || unarmedIdleClose;
      report('offline');
      scheduleReconnect();
    });
  });

  globalThis.window?.addEventListener('online', retry);
  globalThis.document?.addEventListener('visibilitychange', retryWhenVisible);
  connect();
  return {
    ready,
    checkpoint,
    merge,
    cursors,
    retry,
    ...(idlePause && { resumeIdle }),
    canRetry,
    close: () => stop(new DOMException('The account room was closed.', 'AbortError')),
    getStatus: () => checkpoint.isFrameLimited() ? 'offline' : status,
    getIssue: () => checkpoint.isFrameLimited() ? 'frame-too-large' : issue,
    getRetryState: () => retryState,
    getWorkingStatus: () => workingStatus,
    subscribe(listener) {
      if (!stopped) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeReviewChange(listener) {
      if (!stopped) reviewListeners.add(listener);
      return () => reviewListeners.delete(listener);
    },
    subscribeWorkingDraft(listener) {
      if (!stopped) workingListeners.add(listener);
      return () => workingListeners.delete(listener);
    },
  };
}
