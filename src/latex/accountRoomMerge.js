import { previewPrefix } from '../shared/text-segments.js';
import { projectFiles } from './projectFiles.js';
import * as decoding from 'lib0/decoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { coldDeletedSources, inspectRoomSources, needsColdRoomState, renameCheck, roomSourceConflicts } from './roomSourceConflict.js';
import { inspectRoomText, takeRoomApproval } from './roomTextConflict.js';
import { peerReplacement, priorRoomText } from './roomPeerRecovery.js';
import { roomDeparture } from './roomDeparture.js';
import { inspectRoomAssets, needsColdAssetState } from './roomAssetConflict.js';
import { changedVersionFiles, versionFileDiff, versionLines } from './versionRecovery.js';

const departures = new WeakMap();
const maxRows = 160;
const maxSource = 512 * 1024;

function sources(doc) {
  return Object.fromEntries([...projectFiles(doc)].filter(([, value]) => value instanceof Y.Text)
    .map(([path, text]) => [path, text.toString()]));
}

function roomSnapshot(vector, update) {
  const { structs, ds } = Y.decodeUpdate(update);
  const clocks = new Map(vector);
  for (const item of structs) {
    const { client, clock } = item.id;
    clocks.set(client, Math.max(clocks.get(client) ?? 0, clock + item.length));
  }
  return Y.createSnapshot(ds, clocks);
}

// Step 1 identifies the room's clock before the local upload. Step 2 adds the
// missing structs and carries the complete server delete set. Never infer a
// collaborator's edits from the latest saved version or the presence roster.
export function roomBeforeMerge(doc, vector, update, departure) {
  if (!vector || !update || doc.store.pendingStructs || doc.store.pendingDs) return null;
  const expected = roomSnapshot(vector, update);
  const clocks = expected.sv;
  if (Y.equalSnapshots(expected, Y.snapshot(doc))) return sources(doc);
  // An offline deletion can already have been garbage collected in the live
  // document. Prefer the untouched departure copy where one is available.
  const history = new Y.Doc({ gc: false });
  let remote;
  try {
    if (departure) {
      Y.applyUpdate(history, departure);
      Y.applyUpdate(history, update);
      if (!history.store.pendingStructs && !history.store.pendingDs && Y.equalSnapshots(expected, Y.snapshot(history))) {
        return sources(history);
      }
    }
    Y.applyUpdate(history, Y.encodeStateAsUpdate(doc));
    const available = Y.snapshot(history).sv;
    for (const [id, clock] of clocks) if (clock > (available.get(id) ?? 0)) return null;
    remote = Y.createDocFromSnapshot(history, expected);
    if (remote.store.pendingStructs || remote.store.pendingDs || !Y.equalSnapshots(expected, Y.snapshot(remote))) return null;
    return sources(remote);
  } finally {
    remote?.destroy();
    history.destroy();
  }
}

export function roomMergeSummary(local, remote, merged) {
  const rows = [];
  const files = Object.create(null);
  const paths = new Set([...changedVersionFiles(local, merged), ...(remote ? changedVersionFiles(remote, merged) : [])]
    .map(({ path }) => path));
  const deadline = performance.now() + 150;
  let incomplete = !remote;
  for (const path of paths) {
    const current = Object.hasOwn(merged, path) ? merged[path] : undefined;
    const lines = new Map();
    function collect(before, side) {
      if (before === current) return true;
      if ((before?.length ?? 0) + (current?.length ?? 0) > maxSource || performance.now() >= deadline) return false;
      const changes = versionFileDiff(before ?? '', current ?? '');
      if (!changes || !changes.length) return false;
      for (const change of changes) {
        const values = versionLines(change.current);
        if (!values.length) {
          // A deletion is a boundary, not an edit to the surviving next line.
          lines.set(side + change.newLine, { path, side, removed: true, snippet: previewPrefix(change.saved, 180) });
        }
        for (let index = 0; index < values.length; index++) {
          const line = change.newLine + index;
          const value = values[index].replace(/\r?\n$|\r$/u, '');
          lines.set(line, { path, line, side: lines.has(line) ? 'both' : side, length: value.length,
            snippet: previewPrefix(value, 180) });
        }
        if (lines.size + rows.length > maxRows) return false;
      }
      return true;
    }
    const draft = Object.hasOwn(local, path) ? local[path] : undefined;
    const room = remote && Object.hasOwn(remote, path) ? remote[path] : undefined;
    if (!collect(draft, remote ? 'room' : 'unknown') || (remote && !collect(room, 'local'))) {
      incomplete = true;
      rows.push({ path, side: 'unknown' });
    } else {
      files[path] = current;
      rows.push(...lines.values());
    }
    if (rows.length >= maxRows) {
      if (path !== [...paths].at(-1)) incomplete = true;
      break;
    }
  }
  if (!rows.length) return null;
  rows.sort((a, b) => Number(b.side === 'both') - Number(a.side === 'both') ||
    a.path.localeCompare(b.path) || (a.line ?? Infinity) - (b.line ?? Infinity));
  const count = side => rows.filter(row => row.side === side).length;
  const both = count('both');
  return { rows, files, incomplete, both, local: count('local') + both, room: count('room') + both };
}

export function createRoomMergeReview(doc, savePeerDraft) {
  const listeners = new Set();
  let state = {};
  let pending;
  let previous, timer;
  function clearPrevious() {
    clearTimeout(timer);
    previous = undefined;
  }
  function publish(next) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => state,
    dismiss: () => publish({ ...state, summary: null }),
    dismissPeer: () => publish({ ...state, peer: null }),
    clearNotices() {
      clearPrevious();
      if (state.peer || state.summary) publish({});
    },
    clearPrevious,
    incoming(transaction) {
      clearPrevious();
      try { previous = priorRoomText(transaction); }
      catch { return; } // Recovery is optional. Never interrupt synchronization.
      if (previous) timer = setTimeout(clearPrevious, 2000);
    },
    peer(peer) {
      let replacement;
      try { replacement = peerReplacement(previous, savePeerDraft); }
      finally { clearPrevious(); }
      if (!replacement && state.peer?.replacement) return;
      publish({ ...state, peer: { ...peer, replacement } });
    },
    leave() {
      if (doc.isDestroyed) return;
      try { departures.set(doc, Y.encodeStateAsUpdate(doc)); }
      catch { departures.delete(doc); }
    },
    begin() {
      roomSourceConflicts(doc).dismiss();
      clearPrevious();
      pending = { approval: takeRoomApproval(doc), local: sources(doc), before: Y.snapshot(doc), baseline: roomDeparture(doc) };
    },
    needsRoomState() {
      if (!pending?.vector) return false;
      if (pending.retryFull) return true;
      if (departures.has(doc)) return false;
      return pending.full ??= needsColdRoomState(doc, pending.vector, pending.before.sv, pending.baseline) ||
        needsColdAssetState(doc, pending.vector);
    },
    retryFull() { return pending?.retryFull; },
    resolution() { return pending?.resolution; },
    intercept() {
      if (!pending?.update || !pending.vector) return false;
      const departure = departures.get(doc);
      const original = departure && new Y.Doc();
      const room = new Y.Doc();
      try {
        pending.retryFull = false;
        if (departure) {
          Y.applyUpdate(original, departure);
          if (!pending.full) Y.applyUpdate(room, departure);
        }
        let conflicts;
        const coldDelta = !departure && !this.needsRoomState();
        if (coldDelta) {
          conflicts = coldDeletedSources(doc, room, pending.vector, pending.update, pending.baseline);
        } else {
          Y.applyUpdate(room, pending.update);
          if (room.store.pendingStructs || room.store.pendingDs) {
            if (pending.full) throw new Error('Incomplete room state.');
            pending.retryFull = pending.full = true;
            return false;
          }
          const erasedByRename = renameCheck(doc, room);
          conflicts = inspectRoomSources(doc, room, original, pending.baseline, erasedByRename);
          conflicts.push(...inspectRoomAssets(doc, room, original, pending.baseline, erasedByRename));
          if (!conflicts.length && pending.full) pending.remote = sources(room);
        }
        if (conflicts.length) {
          roomSourceConflicts(doc).publish(conflicts);
          return true;
        }
        const remote = coldDelta ? roomSnapshot(pending.vector, pending.update) : Y.snapshot(room);
        const result = inspectRoomText(doc, coldDelta ? null : room, original, pending.update, remote, pending.approval);
        if (result?.review) {
          roomSourceConflicts(doc).publish(result.review);
          return true;
        }
        if (result?.requestFull) pending.retryFull = pending.full = true;
        pending.resolution = result?.update;
        pending.resolved = result?.resolved;
        return false;
      } finally {
        original?.destroy();
        room.destroy();
      }
    },
    editing() { if (pending) pending.editing = true; },
    frame(buffer) {
      if (!pending) return;
      try {
        const decoder = decoding.createDecoder(new Uint8Array(buffer));
        if (decoding.readVarUint(decoder) !== 0) return;
        const type = decoding.readVarUint(decoder);
        if (type === sync.messageYjsSyncStep1) pending.vector ??= Y.decodeStateVector(decoding.readVarUint8Array(decoder));
        if (type === sync.messageYjsSyncStep2) {
          // Include typing while the room's reply was in flight, before applying it.
          if (pending.editing) pending.local = sources(doc);
          pending.update = decoding.readVarUint8Array(decoder);
        }
      } catch { /* The provider handles malformed frames. */ }
    },
    backup(saved) {
      if (!pending) return;
      pending.backup = Promise.resolve(saved).then(entries =>
        entries?.[0]?.reason === 'before-room-sync' ? entries[0].id : null, () => null);
    },
    finish(saveLocal) {
      if (!pending) return;
      const { local, vector, update } = pending;
      let remote;
      try { if (!pending.editing) remote = pending.remote ?? roomBeforeMerge(doc, vector, update, departures.get(doc)); }
      catch { /* Continue with unattributed differences if the replica is incomplete. */ }
      departures.delete(doc);
      const merged = sources(doc);
      const summary = roomMergeSummary(local, remote, merged) ?? (pending.resolved && { rows: [], files: {}, incomplete: true });
      if (summary) {
        // Saving after the exchange is safe only when the live replica is
        // exactly the original local one, including comments and settings.
        if (!pending.backup && Y.equalSnapshots(pending.before, Y.snapshot(doc))) saveLocal();
        const backup = pending.backup;
        // Keep only changed local text if the recovery transaction cannot commit.
        // Nothing here is added to the shared document or to a later saved version.
        const unsaved = Promise.resolve(backup).then(id => id ? [] :
          Object.entries(local).filter(([path, source]) => source !== merged[path]));
        publish({ ...state, summary: { ...summary, resolved: pending.resolved, backup, unsaved } });
      }
      pending = null;
    },
    close() { clearPrevious(); listeners.clear(); pending = undefined; state = {}; },
  };
}
