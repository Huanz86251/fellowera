import { isCheckpointOwner } from '../shared/account-api.js';
import { acceptRoomMessageChunk, accountRoomChunkType, accountRoomDeliveryProtocol, accountRoomStateRequest } from './accountRoomDelivery.js';
import { accountRoomControlText, accountRoomFrameBytes, accountRoomPresenceLimit, accountRoomPresenceProbe,
  snapshotUploadBytesPerMs, snapshotUploadWaitMs } from './accountRoomLimits.js';

const probe = new TextEncoder().encode('Strata/checkpoint-v1');
const receivingRoomMessage = Uint8Array.of(1, 1, 0).buffer; // Yjs awareness message with zero entries.
const namedCheckpointDiscoveryMs = 5_000;
const workingDraftProbe = new TextEncoder().encode('Strata/working-draft-v1');
const presenceProbe = new TextEncoder().encode(accountRoomPresenceProbe);
const epochPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const idleNotices = new Set(['room-idle-offer', 'room-idle-cancel', 'room-idle-paused']);

export { isCheckpointOwner };

export function isRoomHistoryId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

export function isSavedDigest(digest) {
  return typeof digest === 'string' && /^[a-f0-9]{64}$/u.test(digest);
}

function interrupted() {
  return new Error('The room save reply was interrupted.');
}

function readSavedActor(actor) {
  const { id, role, kind, displayName, mcpClient } = actor ?? {};
  if (kind !== 'ai' || (role !== 'owner' && role !== 'editor') || typeof id !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/u.test(id) ||
      (displayName !== null && (typeof displayName !== 'string' || displayName.length > 120 || !displayName.isWellFormed())) ||
      (mcpClient?.kind !== 'oauth' && mcpClient?.kind !== 'personal') ||
      typeof mcpClient.name !== 'string' || !mcpClient.name.trim() || mcpClient.name.length > 120 || !mcpClient.name.isWellFormed()) return;
  return { id, role, kind, displayName, mcpClient: { kind: mcpClient.kind, name: mcpClient.name } };
}

function readSavedBy(value) {
  const name = value?.displayName;
  if (typeof name !== 'string' || !name.length || name.length > 120 || name.trim() !== name ||
      !name.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(name) || Object.keys(value).length !== 1) return;
  return { displayName: name };
}

function readPresence({ roomEpoch, selfId, count, members }) {
  if (count === 0 && selfId === undefined && members === undefined) return null;
  if (!Number.isSafeInteger(count) || count <= 0 || !Array.isArray(members) ||
      members.length !== Math.min(count, accountRoomPresenceLimit)) return undefined;
  const ids = new Set();
  for (const member of members) {
    if (typeof member?.id !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(member.id) || ids.has(member.id) ||
        (member.role !== 'owner' && member.role !== 'editor') || (member.displayName !== null &&
          (typeof member.displayName !== 'string' || !member.displayName.length || member.displayName.length > 120))) return undefined;
    ids.add(member.id);
  }
  if (!ids.has(selfId)) return undefined;
  return { roomEpoch, selfId, count, members };
}

export function createRoomCheckpointTransport({ discoveryMs = 750, resumeDiscoveryMs = 3_000, firstResumeDiscoveryMs = resumeDiscoveryMs,
  expectedCheckpointOwner, expectedHistoryId, initialNamedCheckpointOwner, minimumRevision = 0,
  onFrameLimit, onCursor, onReviewChange, onWorkingDraft, onSocketOpen, onDownloadProgress, onStateRequest, onIdlePause, merge, onSourceConflict, applyResolution } = {}) {
  if (expectedCheckpointOwner !== undefined && !isCheckpointOwner(expectedCheckpointOwner)) {
    throw new TypeError('A valid expected checkpoint owner is required.');
  }
  if ((expectedCheckpointOwner !== undefined || expectedHistoryId !== undefined) &&
      (!isCheckpointOwner(expectedCheckpointOwner) || !isRoomHistoryId(expectedHistoryId))) {
    throw new TypeError('The expected room session and history are required together.');
  }
  let socket;
  let probed = false;
  let capability = null;
  let verifiedOwner;
  let verifiedHistoryId;
  let resumeCapability;
  let sessionChanged = false;
  let historyIssue;
  let frameLimited = false;
  let deadline;
  let pending;
  let restoreSync;
  let idleArmed = false;
  let idleSealed = false;
  let presence = null;
  let presenceRequested = false;
  const listeners = new Set();
  const savedHeadListeners = new Set();
  const aiTaskListeners = new Set();
  const projectAccessListeners = new Set();
  const projectAppListeners = new Set();
  const compilationSuccessListeners = new Set();
  const presenceListeners = new Set();

  function reportPresence(next) {
    if (presence === next) return;
    presence = next;
    for (const listener of presenceListeners) listener();
  }

  function offer(next, force = false) {
    clearTimeout(deadline);
    if (capability === next && !force) return;
    capability = next;
    const client = socket;
    for (const listener of listeners) listener();
    if (!next?.checkpointOwner || socket !== client || client?.readyState !== WebSocket.OPEN) return;
    try {
      if (onWorkingDraft) client.send(workingDraftProbe);
      // Older room services ignore this optional binary probe without changing the checkpoint reply.
      if (!presenceRequested) {
        client.send(presenceProbe);
        presenceRequested = true;
      }
    } catch { /* Optional room notices have no effect on synchronization or saving. */ }
  }

  function disconnected(current) {
    if (socket !== current) return;
    socket = null;
    probed = false;
    idleArmed = false;
    idleSealed = false;
    resumeCapability = null;
    pending?.finish(interrupted());
    restoreSync?.finish(false);
    onWorkingDraft?.(null);
    presenceRequested = false;
    reportPresence(null);
    offer(null);
  }

  function discover(client, unavailable = () => offer(null), wait = discoveryMs) {
    if (frameLimited || socket !== client || probed || client.readyState !== WebSocket.OPEN) return;
    probed = true;
    offer(undefined);
    if (socket !== client || client.readyState !== WebSocket.OPEN) return;
    deadline = setTimeout(unavailable, wait);
    try { client.send(probe); }
    catch { unavailable(); }
  }

  class RoomSocket extends WebSocket {
    #resume;
    #roomMessage;
    #pendingVector;
    #queuedUploadBytes = 0;
    #lastUploadAt = 0;

    getQueuedUploadBytes(now = performance.now()) {
      // Chromium can hand bytes to the network before they reach the relay.
      const inFlight = this.#queuedUploadBytes - (now - this.#lastUploadAt) * snapshotUploadBytesPerMs;
      return Math.min(accountRoomFrameBytes, Math.ceil(Math.max(this.bufferedAmount ?? 0, inFlight)));
    }

    send(data) {
      // A parked replica sends only the checkpoint probe until its session and history are verified.
      if (socket !== this || frameLimited || idleSealed || (this.#resume && data !== probe)) return;
      if (this.#pendingVector) {
        // Only request room state until we know that concurrent file assignments
        // cannot erase one another. The held vector will include edits made meanwhile.
        if (!(data instanceof Uint8Array) || data[0] !== 0 || data[1] !== 0) return;
        if (merge.needsRoomState()) data = Uint8Array.of(0, 0, 1, 0);
      }
      if (data instanceof Uint8Array && data.byteLength > accountRoomFrameBytes) {
        frameLimited = true;
        onFrameLimit?.();
        return;
      }
      if (this.readyState === WebSocket.OPEN && data instanceof Uint8Array) {
        const now = performance.now();
        this.#queuedUploadBytes = Math.min(accountRoomFrameBytes, this.getQueuedUploadBytes(now) + data.byteLength);
        this.#lastUploadAt = now;
      }
      super.send(data);
    }

    #releaseResume() {
      this.#pendingVector = undefined;
      if (!this.#resume) return;
      this.#resume = null;
      this.onopen = null;
      this.onmessage = null;
    }

    close(code, reason) {
      this.#roomMessage = undefined;
      this.#releaseResume();
      super.close(code, reason);
    }

    get onopen() { return super.onopen; }

    set onopen(handler) {
      super.onopen = handler && ((event) => {
        if (!this.#resume) { handler.call(this, event); return; }
        this.#resume.open = () => handler.call(this, event);
        discover(this, () => this.close(), verifiedOwner ? resumeDiscoveryMs : firstResumeDiscoveryMs);
      });
    }

    get onmessage() { return super.onmessage; }

    set onmessage(handler) {
      // The ordinary Yjs provider handles only binary synchronization frames.
      super.onmessage = handler && ((event) => {
        if (socket !== this || typeof event.data === 'string') return;
        if (this.protocol === accountRoomDeliveryProtocol && event.data instanceof ArrayBuffer) {
          const type = new Uint8Array(event.data)[0];
          if (type === accountRoomStateRequest && event.data.byteLength === 1 && !this.#roomMessage) {
            if (!this.#resume) onStateRequest?.(this);
            return;
          }
          const chunk = type === accountRoomChunkType;
          if (chunk || this.#roomMessage) {
            const next = chunk && acceptRoomMessageChunk(event.data, this.#roomMessage);
            if (!next) { this.close(4409, 'project-update-unavailable'); return; }
            onDownloadProgress?.();
            if (next.received < next.message.byteLength) {
              this.#roomMessage = next;
              // The stock provider observes real traffic while waiting for the complete Yjs message.
              if (!this.#resume) handler.call(this, new MessageEvent('message', { data: receivingRoomMessage }));
              return;
            }
            this.#roomMessage = undefined;
            event = new MessageEvent('message', { data: next.message.buffer });
          }
        }
        if (!this.#resume) {
          if (this.#pendingVector) {
            const bytes = new Uint8Array(event.data);
            // The room's reply includes all earlier updates relative to our request.
            if (bytes[0] !== 0 || bytes[1] !== 1) return;
            merge.frame(event.data);
            try {
              if (merge.intercept()) { onSourceConflict(); return; }
              if (merge.retryFull?.()) {
                this.send(Uint8Array.of(0, 0, 1, 0));
                return;
              }
              // Apply the reviewed exchange as one provider transaction while
              // the upload is still held. No peer sees the intermediate splice.
              const resolved = merge.resolution?.();
              if (resolved) applyResolution(resolved);
            } catch {
              this.close(4409, 'project-update-unavailable');
              return;
            }
            const release = this.#pendingVector;
            this.#pendingVector = undefined;
            release();
          } else if (resumeCapability) merge?.frame(event.data);
          handler.call(this, event);
          return;
        }
        if (this.#resume.vector || !(event.data instanceof ArrayBuffer) || event.data.byteLength > accountRoomFrameBytes) return;
        // Hold the server's first state vector. The fresh sync will recover other updates.
        const bytes = new Uint8Array(event.data);
        if (bytes[0] === 0 && bytes[1] === 0) {
          this.#resume.vector = () => handler.call(this, event);
          this.#resume.frame = event.data;
        }
      });
    }

    constructor(...args) {
      super(...args);
      const owner = verifiedOwner ?? expectedCheckpointOwner;
      this.#resume = owner ? { owner, historyId: verifiedHistoryId ?? expectedHistoryId } : null;
      if (socket) disconnected(socket);
      socket = this;
      this.addEventListener('open', () => onSocketOpen?.(), { once: true });
      this.addEventListener('close', () => {
        this.#roomMessage = undefined;
        this.#releaseResume();
        disconnected(this);
      }, { once: true });
      this.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        if (socket !== this || this.readyState !== WebSocket.OPEN || !probed || event.data.length > accountRoomControlText) return;
        let message;
        try { message = JSON.parse(event.data); }
        catch { return; }
        if (message?.version !== 1) return;
        const scope = capability ?? resumeCapability;
        if (message.type === 'checkpoint-ready' && typeof message.roomEpoch === 'string' &&
            epochPattern.test(message.roomEpoch) && Number.isSafeInteger(message.revision) && message.revision >= 0) {
          const { checkpointOwner, historyId, revision, savedDigest, compilationSuccess, automaticCompilation, directEdits, hasReviewThreads, browserCompileRequests,
            privateAssets, privateAssetReplacement, retainedDownloads, idlePauseVersion } = message;
          if (capability || resumeCapability || (checkpointOwner !== undefined && !isCheckpointOwner(checkpointOwner)) ||
              (historyId !== undefined && (!checkpointOwner || !isRoomHistoryId(historyId)))) return;
          const ready = { roomEpoch: message.roomEpoch, revision, ...(checkpointOwner && { checkpointOwner }), ...(historyId && { historyId }),
            ...(checkpointOwner && compilationSuccess === true && { compilationSuccess: true }),
            ...(checkpointOwner && automaticCompilation === true && { automaticCompilation: true }),
            ...(checkpointOwner && directEdits === true && { directEdits: true }),
            ...(checkpointOwner && hasReviewThreads === true && { hasReviewThreads: true }),
            ...(checkpointOwner && browserCompileRequests === true && { browserCompileRequests: true }),
            ...(checkpointOwner && retainedDownloads === true && { retainedDownloads: true }),
            ...(checkpointOwner && retainedDownloads === true && message.restoreSyncVersion === 1 && { restoreSyncVersion: 1 }),
            ...(checkpointOwner && privateAssets === true && {
              privateAssets: true, ...(privateAssetReplacement === true && { privateAssetReplacement: true,
                ...(message.privateInlineReplacement === true && { privateInlineReplacement: true }) }),
            }),
            ...(onIdlePause && checkpointOwner && historyId && idlePauseVersion === 1 && { idlePauseVersion: 1 }) };
          if (checkpointOwner && revision > 0 && isSavedDigest(savedDigest)) {
            const actor = readSavedActor(message.actor);
            ready.confirmedHead = { revision, digest: savedDigest, ...(actor && { actor }) };
          } else if (checkpointOwner && historyId && revision > 0 && savedDigest === undefined &&
              isSavedDigest(message.savedContentDigest)) {
            ready.savedContentDigest = message.savedContentDigest;
          }
          if (this.#resume) {
            if (checkpointOwner !== this.#resume.owner) {
              if (checkpointOwner) { sessionChanged = true; offer(null); }
              this.close();
              return;
            }
            if (historyId !== this.#resume.historyId) {
              historyIssue = historyId && this.#resume.historyId ? 'history-changed' : 'session-unverified';
              offer(null);
              this.close();
              return;
            }
            if (revision < minimumRevision) {
              historyIssue = 'session-unverified';
              offer(null);
              this.close();
              return;
            }
            clearTimeout(deadline);
            verifiedOwner = checkpointOwner;
            verifiedHistoryId = historyId;
            resumeCapability = ready;
            merge?.begin();
            const { open, vector, frame } = this.#resume;
            this.#resume = null;
            if (merge && vector) {
              merge.frame(frame);
              this.#pendingVector = vector;
            }
            open();
            if (!merge) vector?.();
          } else {
            if (initialNamedCheckpointOwner && checkpointOwner && checkpointOwner !== initialNamedCheckpointOwner) {
              sessionChanged = true;
              offer(null, true);
              this.close();
              return;
            }
            verifiedOwner ??= checkpointOwner;
            verifiedHistoryId ??= historyId;
            offer(ready);
          }
          if (onIdlePause && checkpointOwner && historyId) minimumRevision = Math.max(minimumRevision, revision);
        } else if (message.type === 'restore-sync-result' && restoreSync && message.roomEpoch === capability?.roomEpoch &&
            message.operationId === restoreSync.id) {
          restoreSync.finish(message.ready === true);
        } else if (onIdlePause && capability?.idlePauseVersion === 1 && message.roomEpoch === capability.roomEpoch &&
            idleNotices.has(message.type) && isRoomHistoryId(message.offerId) && Number.isSafeInteger(message.generation) && message.generation >= 0) {
          const { type, roomEpoch, offerId, generation, reason } = message;
          const offered = type === 'room-idle-offer';
          if (Object.keys(message).length !== (offered ? 6 : 5) || (offered && reason !== 'idle' && reason !== 'pressure')) return;
          onIdlePause({ type, roomEpoch, offerId, generation, ...(offered && { reason }) }, capability);
        } else if (message.type === 'review-updated' && capability && Number.isSafeInteger(message.eventId) && message.eventId > 0) {
          onReviewChange?.(message.eventId);
        } else if (message.type === 'review-ai-access-updated' && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch) {
          onReviewChange?.();
        } else if ((message.type === 'proposal-saved' || message.type === 'checkpoint-saved') &&
            scope?.checkpointOwner && message.roomEpoch === scope.roomEpoch &&
            Number.isSafeInteger(message.revision) && message.revision > 0 && isSavedDigest(message.digest)) {
          const { revision, digest } = message;
          if (onIdlePause && scope.historyId) minimumRevision = Math.max(minimumRevision, revision);
          const actor = message.type === 'proposal-saved' && readSavedActor(message.actor);
          const head = { revision, digest, ...(actor && { actor }) };
          if (message.type === 'checkpoint-saved' && scope.historyId && isSavedDigest(message.savedContentDigest)) {
            head.savedContentDigest = message.savedContentDigest;
          }
          if (capability) {
            // Human attribution is an optional live notice, separate from the saved head restored on rejoin.
            if (message.type === 'checkpoint-saved') {
              if (message.ownSave === true) head.ownSave = true;
              else {
                const savedBy = readSavedBy(message.savedBy);
                if (savedBy) head.savedBy = savedBy;
              }
            }
            for (const listener of savedHeadListeners) listener(head, capability);
          } else if (revision > scope.revision) {
            // A peer can save again before the resumed replica receives its final sync frame.
            scope.revision = revision;
            delete scope.savedContentDigest;
            scope.confirmedHead = head;
          }
        } else if (message.type === 'working-draft' && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch &&
            Number.isSafeInteger(message.baseRevision) && message.baseRevision >= capability.revision) {
          if (message.status === 'stored' && typeof message.digest === 'string' && /^[a-f0-9]{64}$/u.test(message.digest)) {
            onWorkingDraft?.({ status: message.status, digest: message.digest });
          } else if (['idle', 'pending', 'unavailable'].includes(message.status)) {
            onWorkingDraft?.({ status: message.status });
          }
        } else if (message.type === 'ai-task-updated' && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch &&
            Number.isSafeInteger(message.taskId) && message.taskId > 0) {
          for (const listener of aiTaskListeners) listener(message.taskId);
        } else if (message.type === 'project-apps-updated' && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch) {
          for (const listener of projectAppListeners) listener();
        } else if (message.type === 'project-access-updated' && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch) {
          for (const listener of projectAccessListeners) listener();
        } else if (message.type === 'compilation-success-updated' && capability?.compilationSuccess && message.roomEpoch === capability.roomEpoch &&
            Number.isSafeInteger(message.revision) && message.revision >= Math.max(1, capability.revision) && Object.keys(message).length === 4) {
          for (const listener of compilationSuccessListeners) listener(message.revision, capability);
        } else if (message.type === 'room-cursor' && presence && capability?.checkpointOwner &&
            message.roomEpoch === capability.roomEpoch && presence.roomEpoch === message.roomEpoch) {
          onCursor?.(message);
        } else if (message.type === 'room-draft-merged' && presenceRequested && capability?.checkpointOwner &&
            message.roomEpoch === capability.roomEpoch && Object.keys(message).length === 5) {
          const { displayName, lines } = message;
          if ((displayName === null || (typeof displayName === 'string' && displayName.trim() && displayName.length <= 120)) &&
              (lines === null || (Number.isSafeInteger(lines) && lines > 0 && lines <= accountRoomFrameBytes))) {
            merge?.peer({ displayName, lines });
          }
        } else if (message.type === 'room-presence' && presenceRequested && capability?.checkpointOwner && message.roomEpoch === capability.roomEpoch) {
          const next = readPresence(message);
          if (next !== undefined) reportPresence(next);
        } else if (message.type === 'checkpoint-result' && message.operationId === pending?.id) {
          const headRevision = message.receipt?.headRevision;
          if (onIdlePause && pending && capability?.historyId && message.roomEpoch === capability.roomEpoch && message.status === 200 &&
              message.clientGeneration === pending.generation && Number.isSafeInteger(headRevision) && isSavedDigest(message.receipt?.digest)) {
            minimumRevision = Math.max(minimumRevision, headRevision);
          }
          pending?.finish(null, message);
        }
      });
    }
  }

  return {
    RoomSocket,
    discover() {
      if (resumeCapability) {
        const ready = resumeCapability;
        resumeCapability = null;
        offer(ready);
      } else if (socket) discover(socket, undefined, initialNamedCheckpointOwner ? namedCheckpointDiscoveryMs : discoveryMs);
    },
    getCapability: () => capability,
    syncBeforeRestore(signal) {
      if (signal.aborted || !this.canStartSave() || !onStateRequest || capability?.restoreSyncVersion !== 1 || restoreSync) return false;
      const client = socket;
      const id = crypto.randomUUID();
      return new Promise(resolve => {
        const cancel = () => finish(false);
        const timer = setTimeout(cancel, snapshotUploadWaitMs(client.getQueuedUploadBytes()));
        function finish(complete) {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          restoreSync = null;
          resolve(complete && socket === client && client.readyState === WebSocket.OPEN);
        }
        restoreSync = { id, finish };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          // Automatic catch-up also produces sync step 2 replies. Wait for our
          // own ordered receipt rather than assuming the next delta is ours.
          onStateRequest(client);
          client.send(JSON.stringify({ type: 'restore-sync', version: 1, roomEpoch: capability.roomEpoch, operationId: id }));
        } catch { cancel(); }
      });
    },
    getQueuedUploadBytes: () => socket?.getQueuedUploadBytes() ?? 0,
    getVerifiedCheckpointOwner: () => verifiedOwner,
    getPresence: () => presence,
    sendCursor(cursor) {
      if (!presence || !this.canStartSave() || presence.roomEpoch !== capability?.roomEpoch ||
          socket.bufferedAmount > 64 * 1024) return false;
      try {
        // Older servers ignore this optional binary frame. Never put it in the saved draft.
        socket.send(new TextEncoder().encode('FellowEra/room-cursor-v1 ' + JSON.stringify(cursor)));
        return true;
      } catch { return false; }
    },
    isFrameLimited: () => frameLimited,
    canResume: () => !frameLimited && Boolean(verifiedOwner) && !sessionChanged && !historyIssue,
    canStartSave() {
      const owner = verifiedOwner ?? expectedCheckpointOwner;
      return !frameLimited && !sessionChanged && !historyIssue && !idleArmed && !idleSealed && socket?.readyState === WebSocket.OPEN && capability !== undefined &&
        (!owner || capability?.checkpointOwner === owner);
    },
    hasSessionChanged: () => sessionChanged,
    getHistoryIssue: () => historyIssue,
    getResumeRevision: () => minimumRevision,
    raiseResumeRevision(revision) {
      if (socket || !Number.isSafeInteger(revision) || revision < 1) return false;
      minimumRevision = Math.max(minimumRevision, revision);
      return true;
    },
    sendIdlePause(type, proof, offered) {
      if (!socket || socket.readyState !== WebSocket.OPEN || capability !== proof || proof?.idlePauseVersion !== 1 || idleSealed ||
          (type === 'room-idle-ready' && (pending || idleArmed))) return false;
      if (type !== 'room-idle-support' && (!offered || offered.roomEpoch !== proof.roomEpoch)) return false;
      try {
        socket.send(JSON.stringify({ type, version: 1, roomEpoch: proof.roomEpoch,
          ...(offered && { offerId: offered.offerId, generation: offered.generation }) }));
        if (type === 'room-idle-ready') idleArmed = true;
        return true;
      } catch { return false; }
    },
    resolveIdlePause(proof, paused) {
      if (capability !== proof) return;
      idleArmed = false;
      idleSealed = paused;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeSavedHead(listener) {
      savedHeadListeners.add(listener);
      return () => savedHeadListeners.delete(listener);
    },
    subscribeAiTaskChange(listener) {
      aiTaskListeners.add(listener);
      return () => aiTaskListeners.delete(listener);
    },
    subscribeProjectAppChange(listener) {
      projectAppListeners.add(listener);
      return () => projectAppListeners.delete(listener);
    },
    subscribeProjectAccessChange(listener) {
      projectAccessListeners.add(listener);
      return () => projectAccessListeners.delete(listener);
    },
    subscribeCompilationSuccess(listener) {
      compilationSuccessListeners.add(listener);
      return () => compilationSuccessListeners.delete(listener);
    },
    subscribePresence(listener) {
      presenceListeners.add(listener);
      return () => presenceListeners.delete(listener);
    },
    send(operation, signal, onSent) {
      signal.throwIfAborted();
      if (frameLimited || pending || idleArmed || idleSealed || !socket || socket.readyState !== WebSocket.OPEN || !capability || capability.roomEpoch !== operation.roomEpoch ||
          ((operation.checkpointOwner || capability.checkpointOwner) && operation.capability !== capability)) {
        return Promise.reject(interrupted());
      }
      return new Promise((resolve, reject) => {
        function finish(error, result) {
          pending = null;
          signal.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve(result);
        }
        function abort() { finish(signal.reason); }
        pending = { id: operation.id, generation: operation.generation, finish };
        signal.addEventListener('abort', abort, { once: true });
        try {
          socket.send(JSON.stringify({ type: 'checkpoint', version: 1, operationId: operation.id,
            roomEpoch: operation.roomEpoch, expectedRevision: operation.expectedRevision, clientGeneration: operation.generation }));
          onSent?.();
        } catch (error) { finish(error); }
      });
    },
    close({ changedSession = false } = {}) {
      if (changedSession && !sessionChanged) {
        // A signed reconnect check can end the old session while the socket is already gone.
        sessionChanged = true;
        offer(null, true);
      }
      verifiedOwner = undefined;
      verifiedHistoryId = undefined;
      disconnected(socket);
      listeners.clear();
      savedHeadListeners.clear();
      aiTaskListeners.clear();
      compilationSuccessListeners.clear();
      presenceListeners.clear();
    },
  };
}
