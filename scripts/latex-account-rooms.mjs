import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldToLoop, setTimeout as wait } from 'node:timers/promises';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket, WebSocketServer } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { accountRoomControlText, accountRoomFrameBytes, accountRoomPresenceLimit,
  accountRoomPresenceProbe, snapshotUploadWaitMs } from '../src/latex/accountRoomLimits.js';
import { accountRoomChunkBytes, accountRoomDeliveryProtocol, accountRoomStateRequest, splitRoomMessage } from '../src/latex/accountRoomDelivery.js';
import { isPrivateAssetReference, samePrivateAssetReference } from '../src/latex/privateAssetReference.js';
import { projectSavedLineChanges } from './latex-account-mcp-saved-changes.mjs';
import { roomRestoreHasHeadroom } from './latex-account-room-pressure.mjs';
import { copyRoomForValidation, createRoomDraftCapture, encodeRoomUpdate, roomUpdateByteLength, roomUpdateEquals } from './latex-account-room-update-size.mjs';

export { roomUpdateByteLength } from './latex-account-room-update-size.mjs';

const projectRoomPath = /^\/api\/latex\/rooms\/([A-Za-z0-9_-]{1,128})$/u;
const messageSync = 0;
const messageAwareness = 1;
const heartbeatMs = 15_000;
const uploadHeartbeatGraceMs = snapshotUploadWaitMs(accountRoomFrameBytes);
// The awareness payload is one byte with zero entries, so it does not touch the document.
const heartbeatMessage = Uint8Array.of(messageAwareness, 1, 0);
const stateRequest = Uint8Array.of(accountRoomStateRequest);
const roomSendHighWaterBytes = 4 * accountRoomChunkBytes;
const roomsPerSweepAtLowLoad = 8;
// Spread room checks over a bounded number of timer ticks, regardless of
// how many manuscripts are resident. Small explicit limits need fewer ticks.
const maxSweepSlots = 50;
// Only a short reconnect can reuse a decoded document. These bounds apply
// to speculative retention, never to document admission or active rooms.
const reconnectWindowMs = 500;
const reconnectDocuments = 8;
const reconnectBytes = 256 * 1024;
const reconnectStructs = 4096;
const draftBatchRooms = 8;
const draftBatchBytes = 2 * 1024 * 1024;
const draftTurnMs = 32;
const checkpointProbe = Buffer.from('Strata/checkpoint-v1');
const workingDraftProbe = Buffer.from('Strata/working-draft-v1');
const presenceProbe = Buffer.from(accountRoomPresenceProbe);
const cursorPrefix = Buffer.from('FellowEra/room-cursor-v1 ');
const cursorDecoder = new TextDecoder('utf-8', { fatal: true });
const cursorFrameBytes = 1024;
const cursorFramesPerSecond = 10;
const checkpointVersion = 1;
const checkpointCommandBytes = 512;
const idlePauseVersion = 1;
const idlePauseAfterMs = 4 * 60 * 60 * 1000;
const pressurePauseAfterMs = 60 * 60 * 1000;
const idlePauseOfferMs = 8_000;
const idlePauseRetryMs = 60_000;
const idlePauseBatch = 5;
const idlePauseCloseCode = 4410;
const idleCommands = new Set(['room-idle-support', 'room-idle-ready', 'room-idle-decline']);
const workingDraftRetryFactors = [2, 8];
const draftRetryDelayMs = 30_000;
const draftRetrySpacingMs = 1_000;
const drainRetryMs = 100;
const draftWriterBusy = Symbol('draft-writer-busy');
const sqliteFull = 13;
const retryableSqliteErrors = new Set([5, 6, sqliteFull]); // SQLITE_BUSY, SQLITE_LOCKED, SQLITE_FULL
const invalidWorkingState = new Set(['working-draft-incomplete', 'snapshot-too-large', 'snapshot-head-not-covered']);

function canRetryWorkingWrite(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && Number.isInteger(error.errcode) &&
    retryableSqliteErrors.has(error.errcode & 0xff);
}

export function checkpointResult(operationId, outcome) {
  return { type: 'checkpoint-result', version: checkpointVersion, operationId, ...outcome };
}

function validCheckpointCommand(command) {
  return command?.type === 'checkpoint' && command.version === checkpointVersion &&
    typeof command.operationId === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(command.operationId) &&
    typeof command.roomEpoch === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(command.roomEpoch) &&
    Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0 &&
    Number.isSafeInteger(command.clientGeneration) && command.clientGeneration >= 0;
}

function samePresenceMember(member, previous) {
  return previous !== undefined && member.id === previous.id && member.role === previous.role && member.displayName === previous.displayName;
}

function samePresenceMembers(people, previous) {
  if (people.size !== previous?.size) return false;
  for (const [id, member] of people) {
    if (!samePresenceMember(member, previous.get(id))) return false;
  }
  return true;
}

function cursorId(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'client') || !Object.hasOwn(value, 'clock')) return null;
  const { client, clock } = value;
  return Number.isSafeInteger(client) && client >= 0 && Number.isSafeInteger(clock) && clock >= 0
    ? { client, clock } : null;
}

function cursorPosition(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).some(key =>
    key !== 'type' && key !== 'item' && key !== 'assoc' && key !== 'tname') ||
    value.tname != null || value.assoc !== 0 && value.assoc !== -1) return null;
  const type = cursorId(value.type);
  const item = value.item == null ? null : cursorId(value.item);
  return type && (value.item == null || item) ? { type, item, assoc: value.assoc } : null;
}

function readRoomCursor(binary) {
  let value;
  try { value = JSON.parse(cursorDecoder.decode(binary.subarray(cursorPrefix.length))); }
  catch { return undefined; }
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'anchor') || !Object.hasOwn(value, 'head')) return undefined;
  const anchor = cursorPosition(value.anchor);
  const head = cursorPosition(value.head);
  return anchor && head ? { anchor, head } : undefined;
}

function syncMessage(write) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

function syncPayloadHeader(type, length) {
  return syncMessage((encoder) => {
    encoding.writeVarUint(encoder, type);
    encoding.writeVarUint(encoder, length);
  });
}

function syncUpdateMessage(type, update) {
  // The update already occupies a contiguous buffer. Prefix it without copying it into another encoder first.
  return Buffer.concat([syncPayloadHeader(type, update.byteLength), update]);
}

function refuseUpgrade(socket, status) {
  socket.once('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// The first refusal is useful even if the process exits. Coalesce a burst by
// internal cause, without recording a request, manuscript, error or identity.
export function roomUnavailableReporter(write) {
  const counts = new Map();
  function report(reason, count) {
    write({ event: 'latex-room-unavailable', reason, count });
  }
  return reason => {
    if (!counts.size) {
      setTimeout(() => {
        for (const [key, count] of counts) if (count) report(key, count);
        counts.clear();
      }, 60_000).unref();
    }
    if (counts.has(reason)) counts.set(reason, counts.get(reason) + 1);
    else {
      counts.set(reason, 0);
      report(reason, 1);
    }
  };
}

// The account server owns the session and editor lookup. A restored update can carry its exact durable head identity.
export function attachLatexAccountRooms(server, {
  siteOrigin, authorize, canManageSharing, presenceMember, loadRoom = () => null, historyIsCurrent, checkpoint, workingDraft, workingDraftBatch, workingDraftMs: configuredDraftMs,
  validateProjectUpdate, shouldValidateProjectUpdate, authoritativePrivateReplacements = false, idlePause, quotaRoomAccess,
  maintenanceQuiescence = false, writerSessionKey,
  maxRooms, maxClientsPerRoom = 8,
  maxMessageBytes = accountRoomFrameBytes, recheckMs = 1000,
}) {
  const workingDraftMs = configuredDraftMs === undefined ? 1_500 : configuredDraftMs;
  const site = typeof siteOrigin === 'string' && URL.parse(siteOrigin);
  const describesCheckpoint = typeof checkpoint?.describe === 'function';
  if (!site || site.protocol !== 'https:' || site.href !== site.origin + '/' || typeof authorize !== 'function' ||
      typeof loadRoom !== 'function' || (canManageSharing !== undefined && typeof canManageSharing !== 'function') ||
      (presenceMember !== undefined && typeof presenceMember !== 'function') ||
      (historyIsCurrent !== undefined && typeof historyIsCurrent !== 'function') ||
      (quotaRoomAccess !== undefined && typeof quotaRoomAccess !== 'function') ||
      (validateProjectUpdate !== undefined && typeof validateProjectUpdate !== 'function') ||
      (shouldValidateProjectUpdate !== undefined && (typeof shouldValidateProjectUpdate !== 'function' || !validateProjectUpdate)) ||
      (authoritativePrivateReplacements && !validateProjectUpdate) ||
      (idlePause !== undefined && (!idlePause || typeof idlePause !== 'object' || !describesCheckpoint || !historyIsCurrent ||
        !workingDraft || !presenceMember || typeof idlePause.projectEnabled !== 'function' ||
        (idlePause.idleAfterMs !== undefined && typeof idlePause.idleAfterMs !== 'function') ||
        (idlePause.now !== undefined && typeof idlePause.now !== 'function') ||
        (idlePause.underPressure !== undefined && typeof idlePause.underPressure !== 'function'))) ||
      (typeof maintenanceQuiescence !== 'boolean' || maintenanceQuiescence && (!historyIsCurrent || !workingDraft)) ||
      (checkpoint !== undefined && ((!describesCheckpoint && typeof checkpoint?.revision !== 'function') ||
        typeof checkpoint?.save !== 'function')) ||
      (workingDraftBatch !== undefined && (!workingDraft || typeof workingDraftBatch !== 'function')) ||
      (workingDraft !== undefined && typeof workingDraft !== 'function') ||
      (maxRooms !== undefined && (!Number.isSafeInteger(maxRooms) || maxRooms < 1)) ||
      ![maxClientsPerRoom, maxMessageBytes, recheckMs, workingDraftMs].every((limit) => Number.isSafeInteger(limit) && limit > 0)) {
    throw new TypeError('Account rooms require a site origin, synchronous room callbacks and positive limits.');
  }

  const relay = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes });
  const rooms = new Map();
  const detached = new Map();
  const draftRetries = new Map();
  const scheduledDrafts = new Set();
  const readyDrafts = new Set();
  let draftTurn;
  const sweepSlotCount = Math.min(maxSweepSlots, recheckMs, maxRooms === undefined ? maxSweepSlots : Math.ceil(maxRooms / roomsPerSweepAtLowLoad));
  const sweepSlots = Array.from({ length: sweepSlotCount }, () => new Set());
  let closed = false;
  let maintenancePaused = false;
  let unprovenDiscards = 0;
  let nextDraftRetryAt = 0;
  let roomDemand = false;
  let vacancyEpoch = 0;

  function idleNow() {
    try { return idlePause?.now ? idlePause.now() : performance.now(); }
    catch { return NaN; }
  }

  function readAdmission(request, projectId, roster) {
    if (request.headers.origin !== site.origin) return null;
    const scope = authorize(request, projectId, roster);
    if (scope === true) return true;
    const owner = scope?.checkpointOwner;
    if (typeof owner === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(owner)) return owner;
    return null;
  }

  function admission(request, projectId, roster) {
    try { return readAdmission(request, projectId, roster); }
    catch { return null; } // An unavailable access check denies the connection.
  }

  function forget(projectId) {
    const entry = detached.get(projectId);
    if (!entry) return;
    clearTimeout(entry.timer);
    detached.delete(projectId);
    entry.doc.destroy();
  }

  function forgetAll() {
    for (const projectId of detached.keys()) forget(projectId);
  }

  function remember(room) {
    const { projectId, doc, restore } = room;
    if (!restore || room.generation || room.workingWrite || room.workingTimer || room.peers.size ||
        closed || maintenancePaused || hasPendingDependencies(doc)) return false;
    if (!roomRestoreHasHeadroom()) { forgetAll(); return false; }
    let count = 0;
    for (const structs of doc.store.clients.values()) {
      count += structs.length;
      if (count > reconnectStructs) return false;
    }
    // The cache owns only a document and the metadata of its verified read.
    // Release the socket callbacks and the entire previous room immediately.
    doc.off('update', room.onUpdate);
    if (detached.size >= reconnectDocuments) forget(detached.keys().next().value);
    const timer = setTimeout(forget, reconnectWindowMs, projectId);
    timer.unref();
    detached.set(projectId, { doc, restore, expires: performance.now() + reconnectWindowMs, timer });
    return true;
  }

  function takeDocument(projectId) {
    const entry = detached.get(projectId);
    if (!entry) return;
    let current = false;
    try { current = performance.now() < entry.expires && entry.restore.stillStored() === true; }
    catch { /* The ordinary verified read determines availability. */ }
    if (!current) { forget(projectId); return; }
    clearTimeout(entry.timer);
    detached.delete(projectId);
    return entry;
  }

  function discard(room, reconnect = false) {
    if (rooms.get(room.projectId) !== room) return;
    if (maintenanceQuiescence && (hasPendingDependencies(room.doc) ||
        room.generation > 0 && room.maintenanceDurableGeneration !== room.generation)) unprovenDiscards++;
    rooms.delete(room.projectId);
    roomDemand = false;
    vacancyEpoch++;
    draftRetries.delete(room);
    readyDrafts.delete(room);
    scheduledDrafts.delete(room);
    room.sweepSlot.delete(room);
    if (!reconnect || !remember(room)) room.doc.destroy();
  }

  function retire(room) {
    takeWorkingWrite(room);
    for (const peer of room.peers) peer.client.terminate();
    room.peers.clear();
    discard(room);
  }

  function currentHistory(room, onUnavailable, keepRoom = false) {
    if (rooms.get(room.projectId) !== room) return false;
    if (!historyIsCurrent) return true;
    try {
      if (historyIsCurrent(room.projectId, room.historyId) === true) return true;
    } catch (error) {
      // Refuse new traffic until history is known, but keep edits while the check is unavailable.
      if (room.workingWrite) {
        onUnavailable?.(error ?? new Error('Room history is unavailable.'));
        return false;
      }
    }
    if (!maintenancePaused && !keepRoom) retire(room);
    return false;
  }

  function remove(room, peer, reconnect = false) {
    if (!room.peers.delete(peer)) return;
    if (room.cursorSources?.get(peer.cursorMemberId) === peer) room.cursorSources.delete(peer.cursorMemberId);
    cancelIdleOffer(room);
    const write = room.workingWrite;
    if (room.peers.size) {
      schedulePresence(room);
      // A disconnect ends a burst only for the socket that made the latest edit.
      // Another tab can share its account and session while typing continues.
      if (write?.request !== peer.request) return;
    }
    if (!maintenancePaused && !write) discard(room, reconnect);
    else if (room.workingTimer && write?.quietDeadline !== undefined && !maintenancePaused && !closed) {
      // Defer SQLite until the next turn. Occupied rooms can still batch together.
      cancelWorkingTimer(room);
      write.quietDeadline = room.peers.size ? performance.now() : undefined;
      write.saveBy = undefined;
      armWorkingWrite(room, 0);
    } else queueDraftRetry(room);
  }

  function drop(room, peer) {
    remove(room, peer);
    // Drop queued updates when access ends, and release the room immediately.
    peer.client.terminate();
  }

  function readQuotaRoomAccess(projectId) {
    if (!quotaRoomAccess) return true;
    try {
      const access = quotaRoomAccess(projectId);
      if (access === true || Number.isSafeInteger(access) && access >= 0) return access;
    } catch { /* An unavailable lifecycle check grants no access. */ }
    return false;
  }

  function current(room, peer, quotaAccess, roster) {
    if (!room.peers.has(peer)) return false;
    if (!currentHistory(room)) {
      // The client must reconnect and resync if proof was unavailable while processing its frames.
      if (room.peers.has(peer)) drop(room, peer);
      return false;
    }
    // A socket keeps the session and principal that admitted it, even when another cookie now qualifies.
    if (peer.client.readyState === WebSocket.OPEN && admission(peer.request, room.projectId, roster) === peer.admitted &&
        (quotaAccess ?? readQuotaRoomAccess(room.projectId)) !== false) return true;
    drop(room, peer);
    return false;
  }

  function send(room, peer, message) {
    if (maintenancePaused || !current(room, peer)) return;
    const isBinary = typeof message !== 'string';
    const length = isBinary ? message.byteLength : Buffer.byteLength(message);
    const chunked = peer.client.protocol === accountRoomDeliveryProtocol;
    const buffered = peer.client.bufferedAmount;
    const syncType = isBinary && message[0] === messageSync ? message[1] : undefined;
    if (chunked && syncType === sync.messageYjsUpdate &&
        (peer.needsStateVector || peer.requestedStateVectorAt !== undefined || buffered >= roomSendHighWaterBytes || buffered + length > maxMessageBytes)) {
      // Keep one pending state check instead of retaining each edit for a slow recipient.
      peer.needsStateVector = true;
      return;
    }
    if (buffered + length > maxMessageBytes) {
      if (chunked && syncType === sync.messageYjsSyncStep2 && length <= maxMessageBytes) {
        // Ask for the latest state vector after the queue drains, without saving a second full reply.
        peer.needsStateVector = true;
        return;
      }
      drop(room, peer);
      return;
    }
    const sent = (error) => { if (error) drop(room, peer); };
    try {
      if (!chunked || !isBinary || length <= accountRoomChunkBytes) {
        peer.client.send(message, sent);
        return;
      }
      let index = 0;
      for (const chunk of splitRoomMessage(message)) {
        peer.client.send(chunk, sent);
        // Put native heartbeat probes within the transfer queue so a draining socket can answer them.
        if (index++ % 4 === 0) peer.client.ping();
      }
    } catch { drop(room, peer); }
  }

  function namedMember(room, request, checkpointOwner) {
    if (!checkpointOwner) return null;
    try { return presenceMember?.(request, room.projectId, checkpointOwner) ?? null; }
    catch { return null; }
  }

  function memberInRoom(room, peer) {
    return peer.client.readyState === WebSocket.OPEN ? namedMember(room, peer.request, peer.checkpointOwner) : null;
  }

  function cursorMember(room, peer) {
    if (!peer.wantsPresence || typeof peer.admitted !== 'string' || peer.checkpointOwner !== peer.admitted ||
        !room.peers.has(peer)) return null;
    const member = memberInRoom(room, peer);
    return typeof member?.id === 'string' && (member.role === 'owner' || member.role === 'editor') ? member : null;
  }

  function receiveCursor(room, peer, binary) {
    if (!peer.wantsPresence || !presenceMember) return;
    const now = performance.now();
    const recent = peer.cursorFrames ??= [];
    while (recent.length && now - recent[0] >= 1000) recent.shift();
    if (recent.length >= cursorFramesPerSecond) return;
    recent.push(now);
    if (binary.byteLength > cursorFrameBytes) return;
    const cursor = readRoomCursor(binary);
    if (cursor === undefined || !currentHistory(room) || readQuotaRoomAccess(room.projectId) === false) return;
    const member = cursorMember(room, peer);
    if (!member) return;

    const sources = room.cursorSources ??= new Map();
    if (cursor === null) {
      // The member may still have an active selection in a different tab.
      if (sources.get(member.id) !== peer) return;
      sources.delete(member.id);
    } else {
      peer.cursorMemberId = member.id;
      sources.set(member.id, peer);
    }
    const message = JSON.stringify({ type: 'room-cursor', version: checkpointVersion,
      roomEpoch: room.epoch, memberId: member.id, cursor });
    if (Buffer.byteLength(message) > maxMessageBytes) return;
    for (const receiver of room.peers) {
      if (receiver === peer || receiver.client.bufferedAmount || receiver.needsStateVector ||
          receiver.requestedStateVectorAt !== undefined) continue;
      // The named check verifies the seat and current role in one read. History
      // and quota already apply to this room. Cursor traffic never queues sync.
      const recipient = cursorMember(room, receiver);
      if (!recipient || recipient.id === member.id) continue;
      try { receiver.client.send(message, error => { if (error) drop(room, receiver); }); }
      catch { drop(room, receiver); }
    }
  }

  function idleControl(room, type, offer, extra) {
    return JSON.stringify({ type, version: idlePauseVersion, roomEpoch: room.epoch,
      offerId: offer.id, generation: offer.generation, ...extra });
  }

  function cancelIdleOffer(room, now) {
    const offer = room.idle?.offer;
    if (!offer) return;
    room.idle.offer = undefined;
    const stoppedAt = Number.isFinite(now) ? now : idleNow();
    room.idle.retryAt = Number.isFinite(stoppedAt) ? stoppedAt + idlePauseRetryMs : 0;
    const message = idleControl(room, 'room-idle-cancel', offer);
    for (const peer of offer.peers) if (room.peers.has(peer)) send(room, peer, message);
  }

  function noteRoomActivity(room) {
    if (!room.idle) return;
    room.idle.lastActivity = idleNow();
    cancelIdleOffer(room, room.idle.lastActivity);
  }

  function noteDurableGeneration(room, digest) {
    if (!room.idle && !maintenanceQuiescence) return;
    const durable = room.workingBase && typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest)
      ? { generation: room.generation, base: room.workingBase, digest } : undefined;
    if (room.idle) room.idle.durable = durable;
    if (maintenanceQuiescence) room.maintenanceDurableGeneration = durable?.generation;
  }

  function hasPendingDependencies(doc) {
    return Boolean(doc.store.pendingStructs || doc.store.pendingDs);
  }

  function verifiedRoomReadback(restored, digest) {
    return restored?.update instanceof Uint8Array && restored.update.byteLength <= maxMessageBytes &&
      !restored.olderWorkingDraft && typeof digest === 'string' &&
      createHash('sha256').update(restored.update).digest('hex') === digest;
  }

  function canPause(room) {
    return room.idle?.durable?.generation === room.generation && room.idle.durable.base === room.workingBase &&
      !room.workingWrite && !room.workingTimer && room.workingStatus !== 'pending' && room.workingStatus !== 'unavailable' &&
      !room.doc.store.pendingStructs && !room.doc.store.pendingDs && room.peers.size > 0 &&
      [...room.peers].every(peer => peer.idlePauseSupported);
  }

  function storedDraftMatches(room, base, digest, { retryStorage = false } = {}) {
    try {
      // Verify the same state used by a future cold join, including which working draft wins over the saved head.
      const restored = loadRoom(room.projectId);
      return restored?.historyId === room.historyId && restored?.headRevision === base.headRevision &&
        restored.snapshotId === base.snapshotId && (restored.workingDigest ?? restored.digest) === digest &&
        verifiedRoomReadback(restored, digest);
    } catch (error) {
      if (retryStorage && canRetryWorkingWrite(error)) throw error;
      return false;
    }
  }

  function stillDurable(room) {
    const { base, digest } = room.idle.durable;
    return storedDraftMatches(room, base, digest);
  }

  function measuredPressure() {
    try { return idlePause.underPressure?.() === true; }
    catch { return false; }
  }

  function idleWindow(confirm = false) {
    if (!idlePause.idleAfterMs) return idlePauseAfterMs;
    try {
      const delay = idlePause.idleAfterMs({ confirm });
      if (Number.isFinite(delay) && delay > 0) return delay;
    } catch { /* An unavailable sample cannot justify a shorter window. */ }
    return Infinity;
  }

  function pauseReason(room, now, pressure, windowMs) {
    const elapsed = now - room.idle.lastActivity;
    if (elapsed >= windowMs) return windowMs < idlePauseAfterMs ? 'pressure' : 'idle';
    if (elapsed >= pressurePauseAfterMs && pressure) return 'pressure';
    return undefined;
  }

  // Admission pressure may justify one early pause, but not a sweep of the
  // whole service. Any intervening vacancy satisfies that request.
  function stillNeeded(offer) {
    return offer.vacancyEpoch !== undefined && offer.vacancyEpoch === vacancyEpoch && residentBlocker() !== null;
  }

  function offerIdleRooms() {
    if (maintenancePaused) return;
    const now = idleNow();
    if (!Number.isFinite(now)) return;
    const windowMs = idleWindow();
    const pressure = measuredPressure();
    const demand = roomDemand && !pressure && residentBlocker() !== null;
    roomDemand = false;
    const candidates = [];
    let existingOffer = false;
    for (const room of rooms.values()) {
      const idle = room.idle;
      if (!idle) continue;
      if (!Number.isFinite(idle.lastActivity)) idle.lastActivity = now;
      if (idle.offer) {
        existingOffer = true;
        if (now >= idle.offer.expiresAt || !canPause(room) ||
            !pauseReason(room, now, pressure || stillNeeded(idle.offer), windowMs)) cancelIdleOffer(room, now);
        continue;
      }
      const reason = pauseReason(room, now, pressure || demand, windowMs);
      if (now >= idle.retryAt && reason && canPause(room)) candidates.push({ room, reason });
    }
    candidates.sort((a, b) => a.room.idle.lastActivity - b.room.idle.lastActivity);
    for (const { room, reason } of candidates.slice(0, idlePauseBatch)) {
      const forCapacity = demand && reason === 'pressure';
      if (forCapacity && existingOffer) break;
      if (rooms.get(room.projectId) !== room || !stillDurable(room)) {
        room.idle.retryAt = now + idlePauseRetryMs;
        continue;
      }
      const offer = { id: randomUUID(), generation: room.generation, expiresAt: now + idlePauseOfferMs,
        peers: new Set(room.peers), ready: new Set() };
      if (forCapacity) offer.vacancyEpoch = vacancyEpoch;
      existingOffer = true;
      room.idle.offer = offer;
      const message = idleControl(room, 'room-idle-offer', offer, { reason });
      for (const peer of offer.peers) {
        if (room.idle.offer !== offer) break;
        send(room, peer, message);
      }
    }
  }

  function finishIdleOffer(room, offer) {
    const now = idleNow();
    const message = idleControl(room, 'room-idle-paused', offer);
    if (!Number.isFinite(now) || now >= offer.expiresAt || !pauseReason(room, now, measuredPressure() || stillNeeded(offer), idleWindow(true)) ||
        offer.generation !== room.generation || room.peers.size !== offer.peers.size || !canPause(room) ||
        ![...offer.peers].every(peer => current(room, peer) && memberInRoom(room, peer) &&
          peer.client.bufferedAmount + Buffer.byteLength(message) <= maxMessageBytes) || !stillDurable(room)) {
      cancelIdleOffer(room, now);
      return;
    }
    room.idle.offer = undefined;
    room.peers.clear();
    discard(room);
    // Every remaining peer acknowledged this generation before the room was removed from admission.
    for (const peer of offer.peers) {
      try {
        peer.client.send(message, error => { if (error) peer.client.terminate(); });
        peer.client.close(idlePauseCloseCode, 'room-idle-paused');
      } catch { peer.client.terminate(); }
    }
  }

  function receiveIdleCommand(room, peer, command) {
    if (!room.idle || !idleCommands.has(command?.type)) return false;
    if (!peer.idlePauseAvailable || command.roomEpoch !== room.epoch || command.version !== idlePauseVersion || !memberInRoom(room, peer)) return true;
    if (command.type === 'room-idle-support') {
      peer.idlePauseSupported = true;
      return true;
    }
    const offer = room.idle.offer;
    if (!offer || !offer.peers.has(peer) || command.offerId !== offer.id || command.generation !== offer.generation) return true;
    if (command.type === 'room-idle-decline') cancelIdleOffer(room);
    else {
      offer.ready.add(peer);
      if (offer.ready.size === offer.peers.size) finishIdleOffer(room, offer);
    }
    return true;
  }

  // Sweep lookups can prove that nothing changed. Never use them to build or
  // deliver a roster. Missing seats, mixed access and changes take the live path.
  function sameSweepRoster(room, roster) {
    if (room.peers.size !== roster.size) return false;
    const ids = new Set();
    for (const peer of room.peers) {
      const member = roster.get(peer.request);
      if (!member || peer.client.readyState !== WebSocket.OPEN || peer.checkpointOwner !== peer.admitted ||
          !samePresenceMember(member, room.presence.people.get(member.id))) return false;
      if (peer.wantsPresence && (!peer.lastPresence || peer.lastPresence !== room.presence.messages.get(member.id))) return false;
      ids.add(member.id);
    }
    return ids.size === room.presence.people.size;
  }

  function schedulePresence(room) {
    if (room.presenceScheduled || ![...room.peers].some((peer) => peer.wantsPresence)) return;
    room.presenceScheduled = true;
    queueMicrotask(() => {
      room.presenceScheduled = false;
      if (!closed && !maintenancePaused && currentHistory(room)) publishPresence(room);
    });
  }

  function publishPresence(room) {
    const peers = new Map();
    const people = new Map();
    for (const peer of room.peers) {
      const member = memberInRoom(room, peer);
      if (!member) continue;
      peers.set(peer, member);
      people.set(member.id, member);
    }
    // Reuse serialized views only after checking every seat and the exact current roster again.
    if (!samePresenceMembers(people, room.presence?.people)) {
      const scope = { type: 'room-presence', version: checkpointVersion, roomEpoch: room.epoch };
      const members = [...people.values()].map(member => ({ ...member })).sort((first, second) => first.id.localeCompare(second.id));
      room.presence = {
        people: new Map(members.map(member => [member.id, member])), members,
        scope, clear: JSON.stringify({ ...scope, count: 0 }), messages: new Map(),
      };
    }
    const { scope, clear, messages, members } = room.presence;
    for (const peer of room.peers) {
      if (!peer.wantsPresence) continue;
      const self = peers.get(peer);
      // A former member may retain a separate edit-link lease. Clear their roster without sharing names.
      let message = clear;
      if (self) {
        // Two seat checks can observe different profiles if another process updates the account.
        const sharedView = samePresenceMember(self, people.get(self.id));
        const cached = sharedView ? messages.get(self.id) : undefined;
        if (cached !== undefined) {
          message = cached;
        } else {
          const roster = JSON.stringify({ ...scope, selfId: self.id, count: members.length,
            members: [self, ...members.filter((member) => member.id !== self.id)].slice(0, accountRoomPresenceLimit) });
          if (roster.length <= accountRoomControlText && Buffer.byteLength(roster) <= maxMessageBytes) message = roster;
          if (sharedView) messages.set(self.id, message);
        }
      }
      if (peer.lastPresence === message) continue;
      peer.lastPresence = message;
      send(room, peer, message);
    }
  }

  function requireFullRoomFrame(payloadBytes) {
    // A restored draft or version must fit a complete Yjs sync reply.
    const header = syncPayloadHeader(sync.messageYjsSyncStep2, payloadBytes);
    if (header.byteLength + payloadBytes > maxMessageBytes) {
      throw Object.assign(new Error('The Yjs state exceeds the room message limit.'), { code: 'snapshot-too-large' });
    }
  }

  function captureDocument(doc) {
    return encodeRoomUpdate(doc, { checkByteLength: requireFullRoomFrame });
  }

  function withProspectiveDocument(room, examine) {
    const prospective = new Y.Doc({ gc: room.doc.gc });
    try {
      copyRoomForValidation(room.doc, prospective, requireFullRoomFrame);
      return examine(prospective);
    } finally { prospective.destroy(); }
  }

  function admitProjectUpdate(room, peer, update) {
    return withProspectiveDocument(room, (prospective) => {
      Y.applyUpdate(prospective, update);
      if (room.validatesProjectUpdates && hasPendingDependencies(prospective)) return false;
      // The live document and its pending updates must fit a full rejoin frame.
      requireFullRoomFrame(roomUpdateByteLength(prospective));
      if (!room.validatesProjectUpdates) return true;
      if (authoritativePrivateReplacements) {
        const next = projectFiles(prospective);
        for (const [path, value] of projectFiles(room.doc)) {
          // Adding or removing an attachment remains an ordinary project update.
          if (isPrivateAssetReference(value) && next.has(path) && !samePrivateAssetReference(value, next.get(path))) return false;
        }
      }
      // The account service checks the complete prospective state before its bytes can reach another peer.
      return validateProjectUpdate(peer.request, room.projectId, prospective) === true;
    });
  }

  function roomSources(doc) {
    return new Map([...projectFiles(doc)].filter(([, value]) => value instanceof Y.Text)
      .map(([path, text]) => [path, text.toString()]));
  }

  function notifyDraftMerge(room, sender, before) {
    const member = memberInRoom(room, sender);
    if (!member) return;
    const after = roomSources(room.doc);
    let lines = 0;
    let budget = 64 * 1024;
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const original = before.get(path);
      const merged = after.get(path);
      if (original === merged) continue;
      budget -= (original?.length ?? 0) + (merged?.length ?? 0);
      const diff = budget >= 0 && projectSavedLineChanges(original ?? '', merged ?? '');
      if (!diff?.changed) { lines = null; break; }
      for (const change of diff.changes) {
        const range = change.after ?? change.before;
        lines += range.toLine - range.fromLine + 1;
      }
    }
    if (lines === 0) return;
    const notice = JSON.stringify({ type: 'room-draft-merged', version: checkpointVersion, roomEpoch: room.epoch,
      displayName: member.displayName ?? null, lines });
    for (const peer of room.peers) {
      if (peer !== sender && peer.wantsPresence && memberInRoom(room, peer) &&
          peer.client.bufferedAmount + Buffer.byteLength(notice) <= maxMessageBytes) send(room, peer, notice);
    }
  }

  function receiveProjectUpdate(room, peer, decoder, resumed) {
    let update;
    let allowed = false;
    let temporary = false;
    let tooLarge = false;
    try {
      update = decoding.readVarUint8Array(decoder);
      if (!decoding.hasContent(decoder)) {
        // The canonical empty Yjs v1 sync response cannot change the admitted document.
        if (update.byteLength === 2 && update[0] === 0 && update[1] === 0) return;
        allowed = admitProjectUpdate(room, peer, update);
      }
    } catch (error) {
      temporary = canRetryWorkingWrite(error);
      tooLarge = error?.code === 'snapshot-too-large';
    }
    if (!allowed) {
      remove(room, peer);
      if (temporary) peer.client.close(1013, 'project-update-retry');
      else peer.client.close(4409, tooLarge ? 'frame-too-large' : 'project-update-unavailable');
      return;
    }
    const generation = room.generation;
    const before = resumed && room.peers.size > 1 && memberInRoom(room, peer) && roomSources(room.doc);
    applyPeerUpdate(room, peer, update);
    if (before && generation !== room.generation && !hasPendingDependencies(room.doc)) notifyDraftMerge(room, peer, before);
  }

  function applyPeerUpdate(room, peer, update) {
    const accepted = readQuotaRoomAccess(room.projectId);
    if (accepted === false) { drop(room, peer); return; }
    if (accepted === true) { Y.applyUpdate(room.doc, update, peer); return; }
    peer.acceptedRoomWriteAt = accepted;
    try { Y.applyUpdate(room.doc, update, peer); }
    finally { delete peer.acceptedRoomWriteAt; }
  }

  function sendWorking(room, peer) {
    if (!peer.workingDraft || !room.workingBase) return;
    send(room, peer, JSON.stringify({ type: 'working-draft', version: 1, roomEpoch: room.epoch,
      baseRevision: room.workingBase.headRevision, status: room.workingStatus ?? 'idle',
      ...(room.workingStatus === 'stored' && { digest: room.workingDigest }) }));
  }

  function reportWorking(room, status) {
    if (status === 'stored' || status === 'idle') room.unstoredContributors = undefined;
    if (room.workingStatus === status) return;
    room.workingStatus = status;
    if (maintenancePaused) return;
    for (const peer of room.peers) sendWorking(room, peer);
  }

  function cancelWorkingTimer(room) {
    readyDrafts.delete(room);
    scheduledDrafts.delete(room);
    clearTimeout(room.workingTimer);
    room.workingTimer = undefined;
  }

  function takeWorkingWrite(room) {
    draftRetries.delete(room);
    cancelWorkingTimer(room);
    const write = room.workingWrite;
    if (write) {
      write.saveBy = undefined;
      write.quietDeadline = undefined;
    }
    room.workingWrite = undefined;
    return write;
  }

  function armWorkingWrite(room, delay) {
    if (closed || maintenancePaused || room.workingTimer) return;
    draftRetries.delete(room);
    if (workingDraftBatch && workingDraftMs >= 100 && (delay === workingDraftMs || room.workingWrite?.quietDeadline !== undefined)) {
      room.workingDue = performance.now() + delay;
      scheduledDrafts.add(room);
    }
    room.workingTimer = setTimeout(() => {
      // A single batch, a retry or an empty room needs no extra turn.
      if (!scheduledDrafts.has(room) || (!draftTurn && scheduledDrafts.size <= draftBatchRooms)) return flushDueDrafts(room);
      readyDrafts.add(room);
      if (!draftTurn) draftTurn = setImmediate(flushReadyDrafts);
    }, delay);
    room.workingTimer.unref();
  }

  // A wave of departures can make hundreds of SQLite writes due in the
  // same timer phase. Give network I/O a turn between groups. Each room
  // retains its deadline, and an explicit save cancels any queued timer.
  // The store checks this same deadline between papers. Let timer
  // cancellation remove finished rooms so an unstarted tail stays in order.
  function flushReadyDrafts() {
    draftTurn = undefined;
    const until = performance.now() + draftTurnMs;
    for (const room of readyDrafts) {
      flushDueDrafts(room, until);
      if (performance.now() >= until) break;
    }
    if (readyDrafts.size) draftTurn = setImmediate(flushReadyDrafts);
  }

  function pendingDraftBytes(room) {
    // A slow batch can stop before this paper, or it may not fit alongside
    // the first one. Reuse only the size while that exact draft is pending.
    const write = room.workingWrite;
    if (write.sizedGeneration !== room.generation) {
      write.batchBytes = roomUpdateByteLength(room.doc);
      write.sizedGeneration = room.generation;
    }
    return write.batchBytes;
  }

  // Group nearby deadlines in insertion order. The oldest room never waits
  // for the next one. Explicit saves, sign-out, retries and shutdown stay separate.
  function flushDueDrafts(first, turnDeadline) {
    const now = performance.now();
    const cutoff = now + Math.min(40, workingDraftMs / 8);
    const due = first.workingWrite?.quietDeadline;
    if (due > cutoff) {
      // A single timer per room. Only check for continued typing when it fires.
      cancelWorkingTimer(first);
      armWorkingWrite(first, Math.ceil(due - now));
      return;
    }
    const single = () => flushWorking(first, { deferOnBusy: true });
    if (first.workingWrite?.retryAlone || scheduledDrafts.size < 2 || !scheduledDrafts.has(first)) return single();
    // When more than one batch of default timers is pending, let the
    // oldest write bring nearby drafts forward by at most 1/16 of the
    // normal quiet interval. Never make it wait to fill a transaction.
    const batchCutoff = configuredDraftMs === undefined && scheduledDrafts.size > draftBatchRooms
      ? now + workingDraftMs / 16 : cutoff;
    const group = [];
    const nearby = [];
    let remaining = draftBatchBytes;
    let examined = 0;
    for (const room of scheduledDrafts) {
      if (examined === draftBatchRooms) break;
      // A typing extension can expire before an earlier timer in this set.
      if (room.workingDue > batchCutoff) continue;
      const write = room.workingWrite;
      if (!write || write.retryAlone || write.quietDeadline > batchCutoff || write.verifyStored || write.retries ||
          write.committed || !room.peers.size ||
          typeof write.admitted !== 'string' || hasPendingDependencies(room.doc)) continue;
      // A typing extension can rearm the first deadline behind an
      // entire batch of future timers. Never spend its slot on one.
      if (room.workingDue > cutoff || write.quietDeadline > cutoff) {
        if (nearby.length < draftBatchRooms) nearby.push(room);
        continue;
      }
      // Keep the byte and sizing budgets even when a large draft separates
      // two small ones. Skipped rooms keep their original timer and priority.
      examined++;
      let size;
      try { size = pendingDraftBytes(room); }
      catch { return single(); }
      if (size > remaining) {
        if (room === first) return single();
        continue;
      }
      remaining -= size;
      group.push(room);
    }
    if (!group.includes(first)) return single();
    // Only use leftover sizing work for small neighbors. Count the
    // whole transaction against one room's share of the byte budget.
    let spare = draftBatchBytes / draftBatchRooms - (draftBatchBytes - remaining);
    for (const room of nearby) {
      if (spare <= 0 || examined === draftBatchRooms) break;
      examined++;
      let size;
      try { size = pendingDraftBytes(room); }
      catch { continue; }
      if (size > spare) continue;
      spare -= size;
      group.push(room);
    }
    if (group.length < 2) return single();
    let digests;
    try {
      digests = workingDraftBatch(group.map(room => {
        const { request, admitted, acceptedRoomWriteAt } = room.workingWrite;
        return { request, admitted, acceptedRoomWriteAt, projectId: room.projectId, base: room.workingBase,
          historyId: room.historyId, observedDigest: room.workingDigest,
          capture: createRoomDraftCapture(room.doc, requireFullRoomFrame) };
      }), turnDeadline);
    } catch {
      // Keep each original deadline, but do not regroup the same pending writes.
      // A single refusal could otherwise roll back every smaller batch in turn.
      // A fresh edit creates a new write and can share a transaction again.
      for (const room of group) {
        if (room.workingWrite) room.workingWrite.retryAlone = true;
      }
      return single();
    }
    // Only the returned prefix went through the FULL commit. Later rooms
    // keep their pending writes and will recheck access and capture fresh state.
    let retryFirst = false;
    for (const [index, digest] of digests.entries()) {
      const room = group[index];
      // A capacity check can skip a draft before its first write. Keep its
      // original timer and check again in case another draft freed space.
      if (digest === null) {
        room.workingWrite.retryAlone = true;
        if (room === first) retryFirst = true;
        continue;
      }
      takeWorkingWrite(room);
      room.workingDigest = digest;
      noteDurableGeneration(room, room.workingDigest);
      reportWorking(room, 'stored');
    }
    if (retryFirst) return single();
  }

  function queueDraftRetry(room) {
    const write = room.workingWrite;
    // An opted-in room needs a durable draft before it can release its connected peers.
    if (closed || maintenancePaused || rooms.get(room.projectId) !== room || room.workingTimer ||
        typeof write?.admitted !== 'string' || draftRetries.has(room) ||
        !write.retryStorage && (!write.capacity || room.peers.size && !room.idle)) return;
    draftRetries.set(room, performance.now() + draftRetryDelayMs);
  }

  function retryDraft() {
    if (!draftRetries.size) return;
    const now = performance.now();
    if (now < nextDraftRetryAt) return;
    // All entries have the same initial delay. Failed storage retries go to the tail.
    const [room, due] = draftRetries.entries().next().value;
    if (now < due) return;
    draftRetries.delete(room);
    nextDraftRetryAt = now + draftRetrySpacingMs;
    flushWorking(room, { deferOnBusy: true, backgroundRetry: true });
  }

  function flushWorking(room, { deferOnBusy = false, backgroundRetry = false, requireStored = false } = {}) {
    const vacantRetry = backgroundRetry && !room.peers.size;
    let unavailableHistory;
    if (!currentHistory(room, (error) => { unavailableHistory = error; }, vacantRetry || requireStored) && !unavailableHistory) {
      if (vacantRetry && room.workingWrite) {
        room.workingWrite.retryStorage = false;
        room.workingWrite.capacity = undefined;
      }
      return;
    }
    const write = takeWorkingWrite(room);
    let writerBusy = false;
    if (write && room.workingBase) {
      if (backgroundRetry || requireStored) write.verifyStored = true;
      try {
        if (unavailableHistory) throw unavailableHistory;
        const { workingBase: base, generation } = room;
        const committed = write.committed;
        const readbackOnly = committed?.base === base && committed.generation === generation;
        // The stored request can no longer stand for a different signed member or an edit-link fallback.
        // A readback of the same successful commit does not write on that member's behalf again.
        if (!readbackOnly && readAdmission(write.request, room.projectId) !== write.admitted) {
          throw Object.assign(new Error('The working draft author no longer has the same room access.'), { code: 'access-denied' });
        }
        if (room.doc.store.pendingStructs || room.doc.store.pendingDs) {
          throw Object.assign(new Error('Missing Yjs dependencies.'), { code: 'working-draft-incomplete' });
        }
        const capacity = write.capacity;
        // A proposal can publish a new generation and base without scheduling a new peer write.
        if (capacity && (capacity.generation !== generation || capacity.base !== base)) {
          write.capacity = undefined;
        }
        if (!readbackOnly && backgroundRetry && write.capacity && !write.capacity.available()) {
          room.workingWrite = write;
          queueDraftRetry(room);
          return;
        }
        // A transient readback failure can reuse the committed digest for this exact state.
        const digest = readbackOnly ? committed.digest :
          workingDraft(write.request, room.projectId, base, room.workingDigest,
            createRoomDraftCapture(room.doc, requireFullRoomFrame), write.acceptedRoomWriteAt, {
              deferOnBusy, ...(backgroundRetry && { expectedAdmission: write.admitted }),
            });
        if (write.verifyStored) {
          write.committed = { base, generation, digest };
          if (!storedDraftMatches(room, base, digest, { retryStorage: true })) {
            write.committed = undefined;
            throw Object.assign(new Error('The stored working draft could not be verified.'), { code: 'working-draft-unavailable' });
          }
        }
        room.workingDigest = digest;
        noteDurableGeneration(room, digest);
        reportWorking(room, 'stored');
      } catch (error) {
        if (!vacantRetry && !maintenancePaused && !requireStored && error?.code === 'working-draft-base-changed') { retire(room); return; }
        // A background retry cannot release the sole in-memory copy after a refusal.
        if (vacantRetry || maintenancePaused || requireStored || error?.code !== 'access-denied') {
          write.retryOnJoin = !invalidWorkingState.has(error?.code);
          const retryableStorage = canRetryWorkingWrite(error);
          writerBusy = retryableStorage && (error.errcode & 0xff) !== sqliteFull;
          if (error?.code === 'working-draft-limit' && typeof error.checkWorkingDraftCapacity === 'function') {
            write.capacity = { generation: room.generation, base: room.workingBase, available: error.checkWorkingDraftCapacity };
          } else if (!retryableStorage) {
            write.capacity = undefined;
          }
          write.retryStorage = retryableStorage;
          room.workingWrite = write;
          const factor = workingDraftRetryFactors[write.retries];
          if (factor !== undefined && retryableStorage && !write.capacity) {
            write.retries++;
            armWorkingWrite(room, Math.min(workingDraftMs * factor, 15_000));
          }
        }
        reportWorking(room, 'unavailable');
      }
    }
    if (!maintenancePaused && !room.peers.size && !room.workingWrite) discard(room);
    else queueDraftRetry(room);
    return writerBusy;
  }

  function scheduleWorking(room, peer) {
    if (!workingDraft || !room.workingBase || !peer?.request) return false;
    // The last writer authorizes the merged save.
    // Keep the opaque contributor keys until a verified save, even if the
    // last writer expires and the timer retires the pending write request.
    const contributors = room.unstoredContributors ??= new Set();
    const key = writerSessionKey?.(peer.request);
    if (key) contributors.add(key);
    const previous = room.workingWrite;
    const write = room.workingWrite = { request: peer.request, admitted: peer.admitted, retries: 0, contributors,
      acceptedRoomWriteAt: peer.acceptedRoomWriteAt, verifyStored: previous?.verifyStored };
    // Preserve explicit intervals and recovery timers. Continuous input can share
    // at most three ordinary windows, while a short edit saves after one quiet window.
    if (configuredDraftMs === undefined && !write.verifyStored && (!previous || previous.saveBy !== undefined)) {
      const now = performance.now();
      write.saveBy = previous?.saveBy ?? now + 3 * workingDraftMs;
      write.quietDeadline = Math.min(write.saveBy, now + workingDraftMs);
    }
    armWorkingWrite(room, workingDraftMs);
    return true;
  }

  function flushPendingWorkingDrafts(matchesSession, { deferOnBusy = false, requireStored = false, signingOut = false } = {}) {
    for (const room of rooms.values()) {
      const write = room.workingWrite;
      if (write && !matchesSession(write.request, room.projectId, write.contributors)) continue;
      if (!write || (signingOut && !write.committed && readAdmission(write.request, room.projectId) !== write.admitted)) {
        // Never replay a departed writer's request under another member. Let
        // a still-connected contributor explicitly save the merged text.
        if (signingOut && room.unstoredContributors?.size) {
          for (const peer of room.peers) {
            if (peer.client.readyState === WebSocket.OPEN && typeof peer.admitted === 'string' &&
                matchesSession(peer.request, room.projectId) && room.unstoredContributors.has(writerSessionKey(peer.request)) &&
                readAdmission(peer.request, room.projectId) === peer.admitted) {
              throw Object.assign(new Error('Save the shared edits before signing out.'), { code: 'working-draft-needs-save' });
            }
          }
        }
        continue;
      }
      if (flushWorking(room, { deferOnBusy, requireStored }) && deferOnBusy) return false;
      if (requireStored && (room.workingWrite || room.workingStatus !== 'stored')) return false;
    }
    return true;
  }

  function disconnectSessions(matchesSession) {
    for (const room of rooms.values()) {
      for (const peer of room.peers) {
        if (matchesSession(peer.request, room.projectId)) drop(room, peer);
      }
    }
  }

  function markWorkingHead(room, head) {
    if (!workingDraft) return;
    room.workingBase = head;
    room.workingDigest = undefined;
    takeWorkingWrite(room);
    noteDurableGeneration(room, room.confirmedHead?.digest);
    room.workingStatus = undefined;
    reportWorking(room, 'idle');
  }

  // Derive this display hint from the exact state committed by the room, not
  // the author's earlier view. Keep only a hash, never another copy of the draft.
  function checkpointContent(room) {
    const head = room.confirmedHead;
    if (!head || head.generation !== room.generation || head.roomEpoch !== room.epoch || !room.historyId) return;
    return head.readContent?.(room.historyId, room.doc);
  }

  function notifySavedHead(room, type, { headRevision: revision, digest, actor }, { sender, saver } = {}) {
    const head = { type, version: checkpointVersion, roomEpoch: room.epoch, revision, digest };
    const message = JSON.stringify(head);
    const attributed = actor && JSON.stringify({ ...head, actor });
    let named, own;
    for (const peer of room.peers) {
      if (peer === sender || !peer.checkpointOwner) continue;
      const member = memberInRoom(room, peer);
      // A direct link receives only the durable head. Prepare the content hint
      // lazily so guest-only rooms and proposal saves never hash the draft.
      let notice = message;
      if (member && type === 'checkpoint-saved' && peer.checkpointOwner === peer.admitted) {
        if (!named) {
          const signed = { ...head, savedContentDigest: checkpointContent(room) || undefined };
          named = JSON.stringify(saver?.displayName ? { ...signed, savedBy: { displayName: saver.displayName } } : signed);
          if (saver) own = JSON.stringify({ ...signed, ownSave: true });
        }
        notice = saver && member.id === saver.id ? own : named;
      } else if (member && attributed) notice = attributed;
      send(room, peer, notice);
    }
  }

  function receiveCheckpoint(room, peer, data) {
    if (peer.checkpointRevision === undefined || data.byteLength > checkpointCommandBytes) { drop(room, peer); return; }
    const command = JSON.parse(data.toString());
    if (receiveIdleCommand(room, peer, command)) return;
    if (command?.type === 'restore-sync' && command.version === 1 && peer.restoreSyncAvailable &&
        command.roomEpoch === room.epoch && typeof command.operationId === 'string' && /^[a-f0-9-]{36}$/u.test(command.operationId)) {
      // The preceding state-vector request and its delta travel on this socket.
      // A congested client may still need a coalesced delta. Never confirm it early.
      const ready = !peer.needsStateVector && peer.requestedStateVectorAt === undefined &&
        !hasPendingDependencies(room.doc) && memberInRoom(room, peer)?.role === 'owner';
      send(room, peer, JSON.stringify({ type: 'restore-sync-result', version: 1, roomEpoch: room.epoch,
        operationId: command.operationId, ready }));
      return;
    }
    if (!validCheckpointCommand(command)) { drop(room, peer); return; }
    const { operationId, roomEpoch, expectedRevision, clientGeneration } = command;
    const captured = { roomEpoch: room.epoch, generation: room.generation, clientGeneration };
    const fail = (error) => send(room, peer, JSON.stringify(checkpointResult(operationId, { ...captured, status: 409, error })));
    if (roomEpoch !== room.epoch) return fail('room-epoch-conflict');
    noteRoomActivity(room);

    const last = peer.lastCheckpoint;
    if (last?.operationId === operationId) {
      if (last.expectedRevision !== expectedRevision || last.clientGeneration !== clientGeneration) {
        return fail('operation-conflict');
      }
      return send(room, peer, last.message);
    }

    // Process the command synchronously after all earlier updates on this WebSocket.
    // Missing Yjs dependencies can change the encoded state without emitting an update event.
    const pendingDependencies = room.doc.store.pendingStructs || room.doc.store.pendingDs;
    const confirmed = pendingDependencies ? undefined : room.confirmedHead;
    // Share only a current head in this room's uninterrupted range of commits.
    const allowSharedReceipt = confirmed?.generation === room.generation && peer.checkpointRevision <= expectedRevision &&
      room.committedFromRevision <= expectedRevision && room.committedRevision > expectedRevision &&
      room.committedRevision === confirmed.headRevision;
    const { confirmedHead, ...outcome } = checkpoint.save(peer.request, room.projectId,
      { ...captured, operationId, expectedRevision, allowSharedReceipt }, () => captureDocument(room.doc), confirmed);
    const currentHead = Boolean(confirmedHead && !pendingDependencies);
    if (currentHead) {
      // The store keys the display baseline on this head's identity.
      confirmedHead.digest = outcome.receipt?.digest;
      room.confirmedHead = confirmedHead;
      markWorkingHead(room, confirmedHead);
      if (outcome.receipt?.status === 'committed') {
        if (room.committedRevision !== expectedRevision) room.committedFromRevision = expectedRevision;
        room.committedRevision = confirmedHead.headRevision;
        notifySavedHead(room, 'checkpoint-saved', outcome.receipt, { sender: peer, saver: memberInRoom(room, peer) });
      }
    }
    const shared = allowSharedReceipt && outcome.confirmedRoomReceipt && outcome.confirmedRoomReceipt.digest === confirmed.digest;
    if ((currentHead || shared) && peer.checkpointOwner === peer.admitted && memberInRoom(room, peer)) {
      const hint = checkpointContent(room);
      if (hint) outcome.savedContentDigest = hint;
    }
    const message = JSON.stringify(checkpointResult(operationId, { ...captured, ...outcome }));
    // A busy writer refused this before opening a transaction. A later submission can still save.
    if (outcome.status !== 503 || outcome.error !== 'snapshot-writes-busy') {
      peer.lastCheckpoint = { operationId, expectedRevision, clientGeneration, message };
    }
    send(room, peer, message);
  }

  function receive(room, peer, data, isBinary) {
    if (maintenancePaused) return;
    const binary = isBinary ? new Uint8Array(data) : undefined;
    if (binary?.[0] === cursorPrefix[0] && cursorPrefix.equals(binary.subarray(0, cursorPrefix.length))) {
      receiveCursor(room, peer, binary);
      return;
    }
    const quotaAccess = readQuotaRoomAccess(room.projectId);
    if (!current(room, peer, quotaAccess)) return;
    try {
      if (!isBinary) { receiveCheckpoint(room, peer, data); return; }
      if (checkpoint && peer.checkpointRevision === undefined && data.byteLength === checkpointProbe.byteLength &&
          Buffer.compare(Buffer.from(data), checkpointProbe) === 0) {
        const complete = !hasPendingDependencies(room.doc);
        const exactHead = complete && room.confirmedHead?.generation === room.generation ? room.confirmedHead : undefined;
        const contentHead = complete && !exactHead && room.workingStatus !== 'unavailable' ? room.workingBase : undefined;
        const { revision, checkpointOwner, historyId, savedDigest, savedContentDigest, compilationSuccess, automaticCompilation, directEdits, hasReviewThreads,
          browserCompileRequests, privateAssets, retainedDownloads, actor } = describesCheckpoint
          ? checkpoint.describe(peer.request, room.projectId, exactHead, contentHead)
          : { revision: checkpoint.revision(peer.request, room.projectId) };
        // The proof must describe both the current durable project and the Yjs state loaded here.
        if (historyIsCurrent && historyId !== room.historyId) { retire(room); return; }
        peer.checkpointRevision = revision;
        peer.checkpointOwner = checkpointOwner;
        const named = memberInRoom(room, peer);
        peer.compilationSuccess = Boolean(named && compilationSuccess === true);
        peer.restoreSyncAvailable = named?.role === 'owner' && retainedDownloads === true;
        peer.idlePauseAvailable = Boolean(room.idle && named && checkpointOwner === peer.admitted);
        send(room, peer, JSON.stringify({ type: 'checkpoint-ready', version: checkpointVersion, roomEpoch: room.epoch, revision,
          ...(typeof checkpointOwner === 'string' && {
            checkpointOwner, ...(historyId && { historyId }), ...(savedDigest && { savedDigest, ...(named && actor && { actor }) }),
            ...(named && checkpointOwner === peer.admitted && !savedDigest && contentHead && contentHead.headRevision === revision &&
              typeof savedContentDigest === 'string' && /^[0-9a-f]{64}$/u.test(savedContentDigest) && { savedContentDigest }),
            ...(peer.compilationSuccess && { compilationSuccess: true }),
            ...(named && automaticCompilation === true && { automaticCompilation: true }),
            ...(named && directEdits === true && { directEdits: true }),
            ...(named && hasReviewThreads === true && { hasReviewThreads: true }),
            ...(named && browserCompileRequests === true && { browserCompileRequests: true }),
            ...(named && retainedDownloads === true && { retainedDownloads: true }),
            ...(peer.restoreSyncAvailable && { restoreSyncVersion: 1 }),
            ...(named && room.validatesProjectUpdates && privateAssets === true && { privateAssets: true,
              ...(authoritativePrivateReplacements && { privateAssetReplacement: true, privateInlineReplacement: true }) }),
            ...(peer.idlePauseAvailable && { idlePauseVersion }),
          }) }));
        if (named) schedulePresence(room);
        return;
      }
      if (data.byteLength === presenceProbe.byteLength &&
          Buffer.compare(Buffer.from(data), presenceProbe) === 0) {
        if (!peer.wantsPresence && memberInRoom(room, peer)) {
          peer.wantsPresence = true;
          schedulePresence(room);
        }
        return;
      }
      if (workingDraft && peer.checkpointRevision !== undefined && !peer.workingDraft && data.byteLength === workingDraftProbe.byteLength &&
          Buffer.compare(Buffer.from(data), workingDraftProbe) === 0) {
        peer.workingDraft = true;
        sendWorking(room, peer);
        return;
      }
      const decoder = decoding.createDecoder(binary);
      // Standard y-websocket awareness never supplies a trusted account cursor.
      if (decoding.readVarUint(decoder) !== messageSync) return;
      const type = decoding.readVarUint(decoder);
      if (type === sync.messageYjsSyncStep1) {
        const vector = decoding.readVarUint8Array(decoder);
        peer.requestedStateVectorAt = undefined;
        if (peer.client.protocol === accountRoomDeliveryProtocol && peer.client.bufferedAmount >= roomSendHighWaterBytes) {
          peer.needsStateVector = true;
          return;
        }
        peer.needsStateVector = false;
        send(room, peer, encodeRoomUpdate(room.doc, {
          stateVector: vector,
          prefix: length => syncPayloadHeader(sync.messageYjsSyncStep2, length),
        }));
      } else if (type === sync.messageYjsSyncStep2 || type === sync.messageYjsUpdate) {
        // A bound draft proves its session before replying to the initial state vector.
        // Never attribute a regular editor update or a later transport retry as a rejoin.
        const resumed = type === sync.messageYjsSyncStep2 && !peer.receivedSyncReply && Boolean(peer.checkpointOwner);
        if (type === sync.messageYjsSyncStep2) peer.receivedSyncReply = true;
        receiveProjectUpdate(room, peer, decoder, resumed);
      } else throw new Error('Unknown Yjs sync message type.');
    } catch {
      drop(room, peer);
    }
  }

  function createRoom(projectId) {
    // Pilot membership is fixed for the lifetime of this service configuration.
    const validatesProjectUpdates = Boolean(validateProjectUpdate && shouldValidateProjectUpdate?.(projectId) !== false);
    const idleEnabled = idlePause?.projectEnabled(projectId) === true;
    const cached = takeDocument(projectId);
    const restored = cached?.restore ?? loadRoom(projectId, { verifySavedHead: true, maxRestoreBytes: reconnectBytes });
    const stored = restored instanceof Uint8Array ? null : restored;
    const update = stored ? stored.update : restored;
    const headless = stored?.update === null && stored.snapshotId === undefined && stored.headRevision === undefined &&
      typeof stored.historyId === 'string';
    const head = headless ? null : stored;
    if (!cached && restored !== null && !headless && (!(update instanceof Uint8Array) || update.byteLength > maxMessageBytes)) {
      throw new TypeError('The committed room update exceeds the room limit or is not binary.');
    }
    if (historyIsCurrent && typeof stored?.historyId !== 'string') throw new TypeError('The room history is unavailable.');
    if (head && (!Number.isSafeInteger(head.headRevision) || head.headRevision < 1 ||
        typeof head.snapshotId !== 'string' || !head.snapshotId)) {
      throw new TypeError('The committed room update requires its durable head identity.');
    }
    const doc = cached?.doc ?? new Y.Doc();
    try {
      if (!cached && update !== null) Y.applyUpdate(doc, update);
      if (head && (doc.store.pendingStructs || doc.store.pendingDs)) {
        throw new TypeError('The committed room update is missing document history.');
      }
    } catch (error) { doc.destroy(); throw error; }
    const room = { projectId, doc, peers: new Set(), epoch: randomUUID(), generation: 0, historyId: stored?.historyId, validatesProjectUpdates };
    if (idleEnabled) room.idle = { lastActivity: idleNow(), retryAt: 0 };
    if (head && workingDraft) {
      room.workingBase = { headRevision: head.headRevision, snapshotId: head.snapshotId };
      room.workingDigest = head.workingDigest;
      if (head.workingDigest) room.workingStatus = 'stored';
      else if (head.olderWorkingDraft) room.workingStatus = 'unavailable';
    }
    if (head && !head.workingDigest) {
      // Applying a stored update can change its encoding. The unchanged room still represents that head.
      room.confirmedHead = { roomEpoch: room.epoch, generation: room.generation,
        headRevision: head.headRevision, snapshotId: head.snapshotId, digest: head.digest };
    }
    if (head && !head.olderWorkingDraft) noteDurableGeneration(room, head.workingDigest ?? head.digest);
    if (cached) room.restore = cached.restore;
    else if (head && typeof head.stillStored === 'function' && !head.olderWorkingDraft && update.byteLength <= reconnectBytes) {
      room.restore = { snapshotId: head.snapshotId, headRevision: head.headRevision, historyId: head.historyId,
        digest: head.digest, workingDigest: head.workingDigest, stillStored: head.stillStored };
    }
    room.onUpdate = (update, source) => {
      room.restore = undefined;
      room.generation++;
      // This update is already in the document. Retain its write before a peer's outgoing history check can fail.
      const scheduled = rooms.get(projectId) === room && scheduleWorking(room, source);
      noteRoomActivity(room);
      const message = syncUpdateMessage(sync.messageYjsUpdate, update);
      for (const peer of room.peers) if (peer !== source) send(room, peer, message);
      if (scheduled && rooms.get(projectId) === room) reportWorking(room, 'pending');
    };
    room.doc.on('update', room.onUpdate);
    return room;
  }

  function recheckAccess(projectId) {
    const room = rooms.get(projectId);
    if (!room) return true;
    if (!currentHistory(room)) return rooms.get(projectId) !== room;
    for (const peer of room.peers) current(room, peer);
    schedulePresence(room);
    return true;
  }

  function residentBlocker(recordDemand = false) {
    const reason = maxRooms !== undefined && rooms.size >= maxRooms ? 'resident-limit'
      : roomRestoreHasHeadroom() ? null : 'memory-reserve';
    if (reason) forgetAll();
    if (reason && recordDemand && idlePause && !maintenancePaused) roomDemand = true;
    return reason;
  }

  function unavailable(socket, reason) {
    refuseUpgrade(socket, '503 Service Unavailable');
    server.emit('roomUnavailable', reason);
  }

  function roomAdmissionStatus(projectId, includeResidentLimit = true) {
    const room = rooms.get(projectId);
    if (!room) return includeResidentLimit && residentBlocker(true) !== null ? 'busy' : 'unknown';
    if (room.peers.size < maxClientsPerRoom) return 'unknown';
    return !historyIsCurrent || historyIsCurrent(projectId, room.historyId) === true ? 'full' : 'unknown';
  }

  function roomIsFull(projectId, { includeResidentLimit = false } = {}) {
    return roomAdmissionStatus(projectId, includeResidentLimit) !== 'unknown';
  }

  function upgrade(request, socket, head) {
    const projectId = projectRoomPath.exec(request.url)?.[1];
    if (!projectId) return refuseUpgrade(socket, '404 Not Found');
    if (maintenancePaused) return unavailable(socket, 'maintenance');
    const admitted = admission(request, projectId);
    if (admitted === null) return refuseUpgrade(socket, '403 Forbidden');
    if (readQuotaRoomAccess(projectId) === false) return refuseUpgrade(socket, '403 Forbidden');
    if (!recheckAccess(projectId)) return unavailable(socket, 'history-check');
    let room = rooms.get(projectId);
    const vacancy = room?.workingWrite;
    if (vacancy && !room.peers.size) {
      try {
        if (readAdmission(vacancy.request, projectId) !== vacancy.admitted) {
          retire(room);
          room = undefined;
        }
      } catch { return unavailable(socket, 'pending-writer-check'); }
    }
    const blocked = !room && residentBlocker(true);
    if (blocked) return unavailable(socket, blocked);
    if (room?.peers.size >= maxClientsPerRoom) return unavailable(socket, 'member-limit');

    let restored;
    try { if (!room) restored = createRoom(projectId); }
    catch { return unavailable(socket, 'restore'); }
    const active = room ?? restored;
    try {
      relay.handleUpgrade(request, socket, head, (client) => {
        // A restored room becomes active only after the WebSocket upgrade succeeds.
        if (restored) {
          restored.sweepSlot = sweepSlots.reduce((smallest, slot) => slot.size < smallest.size ? slot : smallest);
          restored.sweepSlot.add(restored);
          restored.nextHeartbeat = performance.now() + heartbeatMs;
          rooms.set(projectId, restored);
          restored = null;
        }
        const peer = { request, client, admitted };
        const write = active.workingWrite;
        if (!write?.retryStorage && !(write?.capacity && active.idle)) draftRetries.delete(active);
        active.peers.add(peer);
        client.binaryType = 'arraybuffer';
        client.on('message', (data, isBinary) => receive(active, peer, data, isBinary));
        client.on('pong', () => { peer.awaitingPong = null; });
        client.on('error', () => drop(active, peer));
        client.once('close', () => remove(active, peer, true));
        noteRoomActivity(active);
        if (write?.retryOnJoin && write.admitted === admitted && typeof admitted === 'string' && !active.workingTimer) {
          // An authorized return gives a blocked draft one new attempt without restarting a retry loop.
          write.retries = workingDraftRetryFactors.length;
          armWorkingWrite(active, workingDraftMs);
        }
        send(active, peer, syncMessage((encoder) => sync.writeSyncStep1(encoder, active.doc)));
      });
    } finally {
      restored?.doc.destroy();
    }
  }

  let nextSweepSlot = 0;
  const recheck = setInterval(() => {
    if (maintenancePaused) return;
    const now = performance.now();
    const slot = sweepSlots[nextSweepSlot];
    nextSweepSlot = (nextSweepSlot + 1) % sweepSlotCount;
    // Spread periodic access, heartbeat and roster work. Every slot is revisited within one recheck cycle.
    for (const room of slot) {
      const heartbeat = now >= room.nextHeartbeat;
      if (heartbeat) room.nextHeartbeat = now + heartbeatMs;
      const roster = room.presence && !room.presenceScheduled ? new Map() : null;
      let message;
      for (const peer of room.peers) {
        if (!current(room, peer, undefined, roster)) continue;
        if (peer.requestedStateVectorAt !== undefined && now - peer.requestedStateVectorAt >= uploadHeartbeatGraceMs) {
          drop(room, peer);
          continue;
        }
        if (peer.needsStateVector && peer.requestedStateVectorAt === undefined && peer.client.bufferedAmount === 0) {
          peer.requestedStateVectorAt = now;
          send(room, peer, stateRequest);
        }
        if (!heartbeat) continue;
        const bytes = peer.request.socket.bytesRead;
        const awaiting = peer.awaitingPong;
        // A ping reply can follow a partially received data frame on the same stream.
        if (awaiting && (bytes <= awaiting.bytes || now - awaiting.since >= uploadHeartbeatGraceMs)) {
          drop(room, peer);
          continue;
        }
        peer.awaitingPong = { bytes, since: awaiting?.since ?? now };
        if (!awaiting) peer.client.ping();
        // Request a state vector exchange only when the room needs missing dependencies.
        message ??= room.doc.store.pendingStructs || room.doc.store.pendingDs
          ? syncMessage((encoder) => sync.writeSyncStep1(encoder, room.doc)) : heartbeatMessage;
        send(room, peer, message);
      }
      if (!roster || !sameSweepRoster(room, roster)) schedulePresence(room);
    }
    retryDraft();
  }, Math.floor(recheckMs / sweepSlotCount));
  recheck.unref();
  const idleRecheck = idlePause && setInterval(offerIdleRooms, recheckMs);
  idleRecheck?.unref();

  function pauseForMaintenance() {
    if (closed) return false;
    maintenancePaused = true;
    forgetAll();
    for (const room of rooms.values()) {
      cancelWorkingTimer(room);
      if (room.idle) room.idle.offer = undefined;
    }
    return true;
  }

  function verifyDurableRoom(room, { deferOnBusy, requireStored = false }) {
    const { projectId, historyId, workingBase, doc } = room;
    if (hasPendingDependencies(doc)) return false;
    if (room.workingWrite && flushWorking(room, { deferOnBusy, requireStored })) return draftWriterBusy;
    if (room.workingWrite) return false;
    const restored = loadRoom(projectId);
    if (restored?.historyId !== historyId) return false;
    if (!workingBase) {
      return room.generation === 0 && restored?.update === null && restored?.snapshotId === undefined;
    }
    const digest = restored.workingDigest ?? restored.digest;
    if (restored.headRevision !== workingBase.headRevision || restored.snapshotId !== workingBase.snapshotId ||
        !verifiedRoomReadback(restored, digest)) return false;
    return roomUpdateEquals(doc, restored.update, {
      checkByteLength: requireFullRoomFrame,
      normalizeExpected() {
        const reopened = new Y.Doc({ gc: doc.gc });
        try {
          Y.applyUpdate(reopened, restored.update);
          return hasPendingDependencies(reopened) ? null : captureDocument(reopened);
        } finally { reopened.destroy(); }
      },
    });
  }

  // A busy writer is only one way a draft can be missing. A quota refusal,
  // incomplete update, or failed readback must also keep the project intact.
  function projectRoomDurablyStored(projectId) {
    const room = rooms.get(projectId);
    if (!room) return true;
    try { return verifyDurableRoom(room, { deferOnBusy: true, requireStored: true }) === true; }
    catch (error) {
      if (['working-draft-unavailable', 'room-snapshot-unavailable'].includes(error?.code)) return false;
      throw error;
    }
  }

  async function visitDrainingRooms(pending, signal, visit) {
    let heldRooms = 0;
    while (pending.length && !signal?.aborted) {
      const locked = [];
      for (const room of pending) {
        if (signal) await yieldToLoop();
        if (signal?.aborted) break;
        try {
          const outcome = visit(room);
          if (outcome === draftWriterBusy) locked.push(room);
          else if (!outcome) heldRooms++;
        } catch {
          heldRooms++;
        }
      }
      pending = locked;
      if (!pending.length || !signal || signal.aborted) break;
      // Retain blocked drafts and let the shutdown timer run while SQLite's writer is busy.
      try { await wait(drainRetryMs, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
    return heldRooms + pending.length;
  }

  // The HTTP barrier can outlive the shutdown budget. Keep the usual writer,
  // access checks and receipt verification available for accepted peer edits
  // after pausing their timers. This pass cannot certify a maintenance cut.
  async function flushWhileDraining(signal) {
    const dirty = [...rooms.values()].filter(room => room.workingWrite);
    await visitDrainingRooms(dirty, signal, room => {
      if (!room.workingWrite || rooms.get(room.projectId) !== room) return true;
      return flushWorking(room, { deferOnBusy: true, requireStored: true }) ? draftWriterBusy : !room.workingWrite;
    });
  }

  async function verifyDrainedRooms({ signal } = {}) {
    if (closed || !maintenancePaused) return { status: 'held', reason: 'room-relay-unavailable' };
    const pending = [...rooms.values()];
    const checkedRooms = pending.length;
    const heldRooms = await visitDrainingRooms(pending, signal,
      room => verifyDurableRoom(room, { deferOnBusy: Boolean(signal) }));
    if (signal?.aborted) return { status: 'held', reason: 'account-drain-interrupted' };
    const result = { checkedRooms, heldRooms, unprovenDiscards };
    return heldRooms || unprovenDiscards
      ? { status: 'held', reason: 'room-durability-unverified', ...result }
      : { status: 'quiescent', ...result };
  }

  function close() {
    if (closed) return;
    closed = true;
    forgetAll();
    clearInterval(recheck);
    clearInterval(idleRecheck);
    server.off('upgrade', upgrade);
    server.off('close', close);
    let unpersistedDrafts = 0;
    for (const room of rooms.values()) {
      if (room.workingWrite) flushWorking(room);
      if (room.workingWrite) unpersistedDrafts++;
      retire(room);
    }
    relay.close();
    if (unpersistedDrafts) process.emitWarning(`${unpersistedDrafts} LaTeX working draft(s) remained unavailable during room shutdown.`,
      { code: 'FELLOWERA_WORKING_DRAFT_SHUTDOWN' });
  }

  function notifyReview(projectId, eventId) {
    const room = rooms.get(projectId);
    if (!room) return;
    const notice = JSON.stringify(eventId === undefined ? { type: 'review-ai-access-updated', version: 1, roomEpoch: room.epoch }
      : { type: 'review-updated', version: 1, eventId });
    // Only clients that negotiate the account control protocol receive text frames.
    for (const peer of room.peers) {
      if (peer.checkpointRevision !== undefined) send(room, peer, notice);
    }
  }

  function notifyAiTask(projectId, taskId) {
    const room = rooms.get(projectId);
    if (!room) return;
    const notice = JSON.stringify({ type: 'ai-task-updated', version: 1, roomEpoch: room.epoch, taskId });
    for (const peer of room.peers) if (peer.checkpointOwner) send(room, peer, notice);
  }

  function hasVerifiedRoomMember(projectId, checkpointOwner, roomEpoch) {
    const room = rooms.get(projectId);
    if (!room || !checkpointOwner || roomEpoch !== undefined && room.epoch !== roomEpoch) return false;
    for (const peer of room.peers) {
      if (peer.compilationSuccess && peer.checkpointOwner === checkpointOwner && current(room, peer) && memberInRoom(room, peer)) return true;
    }
    return false;
  }

  function notifyCompilationSuccess(projectId, revision) {
    const room = rooms.get(projectId);
    if (!room || !Number.isSafeInteger(revision) || revision < 1) return;
    const notice = JSON.stringify({ type: 'compilation-success-updated', version: checkpointVersion, roomEpoch: room.epoch, revision });
    for (const peer of room.peers) if (peer.compilationSuccess && memberInRoom(room, peer)) send(room, peer, notice);
  }

  function notifyProjectApps(projectId, memberId) {
    const room = rooms.get(projectId);
    if (!room || !memberId) return;
    // Send an invalidation only. Each signed participant reads their own listing.
    const notice = JSON.stringify({ type: 'project-apps-updated', version: checkpointVersion, roomEpoch: room.epoch });
    for (const peer of room.peers) {
      const member = memberInRoom(room, peer);
      if (member?.role === 'owner' || member?.id === memberId) send(room, peer, notice);
    }
  }

  function notifyProjectAccess(projectId) {
    const room = rooms.get(projectId);
    if (!room || !canManageSharing) return;
    const notice = JSON.stringify({ type: 'project-access-updated', version: checkpointVersion, roomEpoch: room.epoch });
    for (const peer of room.peers) {
      if (!peer.checkpointOwner) continue;
      let managesSharing = false;
      try { managesSharing = canManageSharing(peer.request, projectId) === true; }
      catch { /* The room can only notify an owner with current access. */ }
      if (managesSharing) send(room, peer, notice);
    }
  }

  // Even an untouched room needs the new base before its next keystroke.
  // The synchronous transaction asks for coverage only after checking the
  // author and revision. Replayed receipts never publish an old submission.
  function commitRoomSave(projectId, update, commit, request, checkpointOwner) {
    const room = rooms.get(projectId);
    if (!room) return commit();
    let publish = false;
    const receipt = commit((historyId, snapshotId, replacesHistory) => {
      if (room.historyId !== historyId) return;
      const head = room.confirmedHead;
      const unchanged = snapshotId === null ? !room.workingBase && room.generation === 0 :
        head?.snapshotId === snapshotId && head.roomEpoch === room.epoch && head.generation === room.generation;
      // A replacement cannot carry edits from the old history. Give the
      // authors a chance to save first, even before the first autosave.
      if (hasPendingDependencies(room.doc) || (replacesHistory && !unchanged)) {
        throw Object.assign(new Error('The submitted version cannot preserve the live draft.'), { code: 'snapshot-head-not-covered' });
      }
      publish = !replacesHistory;
      // The transaction already checked the saved head. Encode the room
      // only if its state still needs a separate coverage check.
      if (!unchanged) return captureDocument(room.doc);
    });
    if (publish) {
      // An HTTP save has no socket to skip. All tabs need the head, but
      // tabs belonging to the same author should not announce a peer save.
      const saver = room.peers.size ? namedMember(room, request, checkpointOwner) : null;
      savedRoom(room, saver).publish({ update, roomMatchesSaved: true }, receipt, 'checkpoint-saved');
    }
    return receipt;
  }

  function savedRoom(room, saver) {
    const roomEpoch = room.epoch;
    return {
      doc: room.doc,
      publish({ update, roomMatchesSaved }, snapshot, notice = 'proposal-saved') {
        if (!currentHistory(room)) return;
        Y.applyUpdate(room.doc, update);
        // The approved patch saves the durable head. Other live edits keep their own save state.
        room.confirmedHead = roomMatchesSaved ? { roomEpoch, generation: room.generation,
          headRevision: snapshot.headRevision, snapshotId: snapshot.snapshotId, digest: snapshot.digest,
          readContent: snapshot.readContent } : undefined;
        if (!room.peers.size && room.workingWrite && (roomMatchesSaved || snapshot.workingCaughtUp)) {
          // The last author left before autosave. Verify the exact committed
          // generation through the cold-open path, reusing its storage retry.
          room.workingBase = snapshot;
          room.workingWrite.committed = { base: snapshot, generation: room.generation,
            digest: roomMatchesSaved ? snapshot.digest : snapshot.workingDigest };
          room.workingWrite.verifyStored = true;
          flushWorking(room, { deferOnBusy: true });
          return;
        }
        if (roomMatchesSaved) markWorkingHead(room, snapshot);
        else if (workingDraft) {
          room.workingBase = snapshot;
          room.workingDigest = snapshot.workingDigest;
          if (snapshot.workingCaughtUp) {
            takeWorkingWrite(room);
            noteDurableGeneration(room, snapshot.workingDigest);
            room.workingStatus = undefined;
            reportWorking(room, 'stored');
          } else if (!room.workingTimer) reportWorking(room, 'unavailable');
        }
        room.committedRevision = room.committedFromRevision = undefined;
        notifySavedHead(room, notice, snapshot, { saver });
      },
    };
  }

  function checkpointPeer(projectId, roomEpoch, checkpointOwner) {
    const room = rooms.get(projectId);
    if (room?.epoch !== roomEpoch || !checkpointOwner) return null;
    const peer = [...room.peers].find((peer) => peer.checkpointOwner === checkpointOwner && current(room, peer));
    return peer ? { room, peer } : null;
  }

  function proposalRoom(projectId, roomEpoch, checkpointOwner) {
    const active = checkpointPeer(projectId, roomEpoch, checkpointOwner);
    if (!active) return null;
    noteRoomActivity(active.room);
    // The proposal caller receives a mutable document reference.
    active.room.restore = undefined;
    return savedRoom(active.room);
  }

  function replacePrivateAsset(projectId, checkpointOwner, { path, roomEpoch, snapshotId, expectedRevision, previous, replacement }, verify) {
    const refuse = (code) => { throw Object.assign(new Error('The private attachment could not be replaced.'), { code }); };
    const active = checkpointPeer(projectId, roomEpoch, checkpointOwner);
    if (!active || !authoritativePrivateReplacements || !active.room.validatesProjectUpdates ||
        !memberInRoom(active.room, active.peer)) return refuse('private-asset-conflict');
    const { room, peer } = active;
    if (room.workingBase?.snapshotId !== snapshotId || room.workingBase.headRevision !== expectedRevision ||
        room.doc.store.pendingStructs || room.doc.store.pendingDs) return refuse('private-asset-conflict');

    verify();
    const value = projectFiles(room.doc).get(path);
    const applied = room.privateReplacements?.get(replacement.assetId);
    const inline = previous.kind === 'inline-binary-v1';
    if (applied) {
      const sameBase = inline ? applied.kind === previous.kind && applied.bytes === previous.bytes && applied.sha256 === previous.sha256
        : samePrivateAssetReference(applied, previous);
      if (sameBase && samePrivateAssetReference(value, replacement)) return replacement;
      return refuse('private-asset-replacement-changed');
    }
    const matches = inline
      ? value instanceof Uint8Array && value.byteLength === previous.bytes && createHash('sha256').update(value).digest('hex') === previous.sha256
      : samePrivateAssetReference(value, previous);
    if (!matches) return refuse('private-asset-replacement-changed');

    // No request or peer update interleaves with the compare, validation and publish.
    const state = Y.encodeStateVector(room.doc);
    const update = withProspectiveDocument(room, (prospective) => {
      projectFiles(prospective).set(path, replacement);
      captureDocument(prospective);
      if (validateProjectUpdate(peer.request, projectId, prospective) !== true) return refuse('private-asset-unavailable');
      return Y.encodeStateAsUpdate(prospective, state);
    });
    // Attribute the working draft to this member and publish to every socket, including the initiating peer.
    const accepted = readQuotaRoomAccess(projectId);
    if (accepted === false) return refuse('project-recovery-read-only');
    Y.applyUpdate(room.doc, update, { request: peer.request, admitted: peer.admitted,
      acceptedRoomWriteAt: accepted === true ? undefined : accepted });
    (room.privateReplacements ??= new Map()).set(replacement.assetId, previous);
    return replacement;
  }

  // Called only after a standard MCP connection has proved current editor access.
  function mcpWorkspaceRoom(projectId) {
    const room = rooms.get(projectId);
    if (!room || !currentHistory(room) || readQuotaRoomAccess(projectId) === false) return null;
    const { publish } = savedRoom(room);
    return {
      capture() {
        if (room.doc.store.pendingStructs || room.doc.store.pendingDs) {
          throw Object.assign(new Error('The live draft contains incomplete edits.'), { code: 'project-file-edit-working-draft' });
        }
        noteRoomActivity(room);
        return captureDocument(room.doc);
      },
      publish,
    };
  }

  server.on('upgrade', upgrade);
  server.once('close', close);
  return { close, notifyReview, notifyAiTask, notifyProjectAccess, notifyProjectApps, notifyCompilationSuccess, hasVerifiedRoomMember,
    proposalRoom, replacePrivateAsset, mcpWorkspaceRoom, commitRoomSave, projectRoomDurablyStored, flushPendingWorkingDrafts, disconnectSessions, recheckAccess, roomIsFull, roomAdmissionStatus,
    ...(maintenanceQuiescence && { pauseForMaintenance, flushWhileDraining, verifyDrainedRooms }) };
}
