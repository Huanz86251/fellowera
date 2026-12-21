import * as Y from 'yjs';
import { captureRoomDeparture, restoreRoomDeparture, roomDepartureRecord } from './roomDeparture.js';
import { PREFERRED_TRIM_SIZE } from 'y-indexeddb';

const updatesStore = 'updates';
const customStore = 'custom';
const localRoomEdits = 'room-local-edits';
const draftStores = [updatesStore, customStore];
const compactDelay = 1000;

function transact(db, name, mode, operation, options, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const tx = db.transaction(name, mode, options);
    let request;
    function abort() {
      try { tx.abort(); } catch { /* The browser already ended the transaction. */ }
    }
    const stopWatching = () => signal?.removeEventListener('abort', abort);
    tx.oncomplete = () => {
      stopWatching();
      resolve(request?.result);
    };
    tx.onabort = () => {
      stopWatching();
      reject(tx.error ?? new DOMException('The local draft transaction was interrupted.', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    try { request = operation(tx.objectStore(Array.isArray(name) ? name[0] : name), tx); }
    catch (error) {
      abort();
      stopWatching();
      reject(error);
    }
  });
}

async function existingDraft(name) {
  if (!globalThis.indexedDB) return null;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export async function readDraftMetadata(name, key) {
  const opened = await existingDraft(name);
  if (!opened) return null;
  try { return await transact(opened, customStore, 'readonly', store => store.get(key)); }
  finally { opened.close(); }
}

// Count stored Yjs updates without materializing or modifying the document.
// Browser metadata, shared assets and addressable cloud files are excluded.
export async function estimateDraftBytes(name, signal) {
  signal.throwIfAborted();
  const opened = await existingDraft(name);
  if (!opened) return;
  try {
    let size = 0;
    await transact(opened, updatesStore, 'readonly', store => {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        size += cursor.result.value.byteLength;
        cursor.result.continue();
      };
    }, undefined, signal);
    if (Number.isSafeInteger(size)) return size;
  } finally { opened.close(); }
}

function applyUpdates(doc, updates, origin) {
  Y.transact(doc, () => {
    for (const update of updates) Y.applyUpdate(doc, update);
  }, origin, false);
}

export function createDraftStorage(name, doc, { existingOnly = false } = {}) {
  const pending = [];
  const listeners = new Set();
  const storedOrigin = {};
  let db;
  let closed = false;
  let state = 'opening';
  let storageFull = false;
  let changedWhileOpening = false;
  let roomDraft = false;
  let detached = false;
  let localOnlyPending = false;
  let storedCount = 0;
  let compactTimer;

  function setState(next, error) {
    if (state === next || state === 'deleted') return;
    state = next;
    storageFull = next === 'failed' && error?.name === 'QuotaExceededError';
    for (const listener of listeners) listener();
  }

  function openDatabase(onlyExisting) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      let missing = false;
      open.onupgradeneeded = () => {
        if (onlyExisting) {
          missing = true;
          open.transaction.abort();
          return;
        }
        open.result.createObjectStore(updatesStore, { autoIncrement: true });
        open.result.createObjectStore(customStore);
      };
      open.onerror = () => missing ? resolve(null) : reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
  }

  function loseDatabase(opened, deleted = false) {
    if (db !== opened) return;
    db = undefined;
    clearTimeout(compactTimer);
    opened.close();
    if (deleted) {
      pending.length = 0;
      setState('deleted');
    } else if (state === 'saved') setState('failed');
  }

  function useDatabase(opened) {
    db = opened;
    opened.onversionchange = ({ newVersion }) => loseDatabase(opened, newVersion === null);
    opened.onclose = () => loseDatabase(opened);
  }

  async function loadUpdates(opened) {
    let marker;
    const updates = await transact(opened, draftStores, 'readonly', (store, tx) => {
      if (state === 'opening') marker = tx.objectStore(customStore).get(localRoomEdits);
      return store.getAll();
    });
    if (closed || state === 'deleted') return false;
    if (db !== opened) throw new DOMException('The local draft database closed.', 'InvalidStateError');
    // Only an explicit open may import another tab's private edits into a room
    // replica. A storage retry keeps the committed log and appends this tab's queue.
    if (!roomDraft || state === 'opening') applyUpdates(doc, updates, storedOrigin);
    if (marker) restoreRoomDeparture(doc, marker.result);
    storedCount = updates.length;
    return true;
  }

  async function reopenDatabase() {
    const opened = await openDatabase(true);
    if (closed || state === 'deleted') {
      opened?.close();
      return false;
    }
    if (!opened?.objectStoreNames.contains(updatesStore) || !opened.objectStoreNames.contains(customStore)) {
      opened?.close();
      setState('unavailable');
      return false;
    }
    useDatabase(opened);
    try { return await loadUpdates(opened); }
    catch (error) { loseDatabase(opened); throw error; }
  }

  async function compact() {
    compactTimer = undefined;
    const opened = db;
    if (!opened || closed || state !== 'saved') return;
    let replacement;
    try {
      const updates = await transact(opened, updatesStore, 'readwrite', (store, tx) => {
        const load = store.getAll();
        load.onsuccess = () => {
          if (load.result.length < PREFERRED_TRIM_SIZE) return;
          const stored = new Y.Doc();
          try {
            applyUpdates(stored, load.result);
            replacement = Y.encodeStateAsUpdate(stored);
            store.clear();
            store.add(replacement);
          } catch { tx.abort(); }
          finally { stored.destroy(); }
        };
        return load;
      });
      if (db !== opened || closed) return;
      storedCount = replacement ? 1 : updates.length;
      // Keep every tab in the compacted log, without broadcasting its local-only
      // changes through an unrelated live connection on this document.
      if (replacement && !roomDraft) Y.applyUpdate(doc, replacement, storedOrigin);
    } catch { /* A failed compaction leaves the committed log intact. */ }
  }

  function scheduleCompaction() {
    if (!closed && state === 'saved' && storedCount >= PREFERRED_TRIM_SIZE) {
      clearTimeout(compactTimer);
      compactTimer = setTimeout(compact, compactDelay);
    }
  }

  async function flush(next) {
    setState(next);
    let writing;
    let localOnly;
    try {
      if (!db && !await reopenDatabase()) return;
      while (db && pending.length) {
        const count = pending.length;
        const delta = count === 1 ? pending[0] : Y.mergeUpdates(pending);
        writing = db;
        localOnly = localOnlyPending;
        localOnlyPending = false;
        // A reload in another tab must see the privacy choice and the edits together.
        await transact(writing, localOnly ? draftStores : updatesStore, 'readwrite', (store, tx) => {
          if (localOnly) {
            // Preserve the first baseline across reloads and edits in other tabs.
            const custom = tx.objectStore(customStore);
            const first = custom.get(localRoomEdits);
            const baseline = roomDepartureRecord(doc);
            first.onsuccess = () => {
              if (!first.result) custom.put(baseline ?? true, localRoomEdits);
            };
          }
          return store.add(delta);
        }, { durability: 'strict' });
        // Only the batch covered by this committed transaction can leave the queue.
        pending.splice(0, count);
        storedCount++;
      }
      setState(db ? 'saved' : 'failed');
    } catch (error) {
      if (localOnly) localOnlyPending = true;
      // Some browsers only report a closed handle when starting the next transaction.
      if (writing && error?.name === 'InvalidStateError') loseDatabase(writing);
      setState('failed', error);
    }
    finally {
      if (closed) db?.close();
      else scheduleCompaction();
    }
  }

  function append(update, origin, source, transaction) {
    if (origin === storedOrigin || state === 'deleted' || state === 'unavailable') return;
    if (detached && transaction.local) localOnlyPending = true;
    if (state === 'opening') {
      changedWhileOpening = true;
      return;
    }
    clearTimeout(compactTimer);
    pending.push(update);
    if (state === 'saved') void flush('saving');
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(compactTimer);
    doc.off('update', append);
    doc.off('destroy', close);
    if (state !== 'saving' && state !== 'retrying') db?.close();
  }

  const ready = openDatabase(existingOnly).then(async (opened) => {
    if (closed) { opened?.close(); return; }
    if (!opened) throw new DOMException('The local draft database is missing.', 'NotFoundError');
    useDatabase(opened);
    if (!await loadUpdates(opened)) return;
    if (changedWhileOpening) pending.push(Y.encodeStateAsUpdate(doc));
    if (pending.length) void flush('saving');
    else {
      setState('saved');
      scheduleCompaction();
    }
  }).catch((error) => {
    pending.length = 0;
    db?.close();
    db = undefined;
    setState('unavailable');
    throw error;
  });

  doc.on('update', append);
  doc.on('destroy', close);
  async function custom(mode, operation, signal) {
    await ready;
    if (closed || !db) throw new DOMException('The local draft storage is closed.', 'InvalidStateError');
    return transact(db, customStore, mode, operation, undefined, signal);
  }

  const hasLocalRoomEdits = signal => custom('readonly', store => store.count(localRoomEdits), signal).then(Boolean);

  async function confirmRoomEdits(signal) {
    const hasEdits = await hasLocalRoomEdits(signal);
    if (closed || !db) return;
    if (!hasEdits) {
      if (!detached && !localOnlyPending) restoreRoomDeparture(doc, null);
      return;
    }
    // Joining from a stale tab cannot consent to edits that only another tab saw.
    // The coverage check includes deletions and shares the marker's write transaction.
    let cleared = false;
    await transact(db, draftStores, 'readwrite', (store, tx) => {
      const load = store.getAll();
      load.onsuccess = () => {
        try {
          const current = Y.snapshot(doc);
          if (!closed && load.result.every(update => Y.snapshotContainsUpdate(current, update))) {
            tx.objectStore(customStore).delete(localRoomEdits);
            cleared = true;
          }
        } catch { tx.abort(); }
      };
    }, undefined, signal);
    if (cleared && !localOnlyPending) restoreRoomDeparture(doc, null);
  }

  return { ready, close, get db() { return db; },
    get: (key) => custom('readonly', (store) => store.get(key)),
    set: (key, value, signal) => custom('readwrite', (store) => store.put(value, key), signal),
    retainLatest: (key, value, signal) => custom('readwrite', (store) => {
      const prior = store.get(key);
      prior.onsuccess = () => {
        if (!(prior.result?.completedAt > value.completedAt)) store.put(value, key);
      };
    }, signal),
    del: (key) => custom('readwrite', (store) => store.delete(key)),
    draft: {
      isolateRoom() { roomDraft = true; },
      detachRoom() {
        captureRoomDeparture(doc);
        detached = true;
        return () => { detached = false; };
      },
      hasLocalRoomEdits, confirmRoomEdits,
      snapshot: () => state,
      // Navigation and sync still treat every uncommitted write as failed.
      noticeSnapshot: () => storageFull ? 'quota' : state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      retry() { if (!closed && state === 'failed') void flush('retrying'); },
    },
  };
}
