import { useEffect, useRef, useState } from 'react';
import { privateProjectAssets } from './privateAssetReference.js';
import { snapshot, texFile } from './project.js';

// Keep the room transport and its access checks live from the first render.
// Give the editor a paint before starting independent background requests.
export function useCloudEntryPainted(room) {
  const [painted, setPainted] = useState(null);
  useEffect(() => {
    if (!room) { setPainted(null); return; }
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(ready); });
    // Background tabs can suspend animation frames indefinitely.
    const timeout = setTimeout(ready, 250);
    function cancel() {
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
    }
    function ready() {
      cancel();
      setPainted(room);
    }
    return cancel;
  }, [room]);
  return Boolean(room && painted === room);
}

function verifiedSavedEntry(room, doc) {
  if (room.project.sharedAccess || room.project.format !== 'yjs-v1' ||
      !['owner', 'editor'].includes(room.project.role) || doc.isDestroyed ||
      doc.store.pendingStructs || doc.store.pendingDs) return null;
  const { connection, saver } = room;
  const { checkpoint } = connection;
  if (connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue()) return null;
  const proof = checkpoint.getCapability();
  const saved = saver.getState();
  return proof?.checkpointOwner && proof.historyId && proof.confirmedHead?.revision === proof.revision &&
    saved.status === 'saved' && saved.available !== false && saved.revision === proof.revision ? proof : null;
}

export function startCloudEntryPreview({ room, doc, attempted, runVerified, isCurrentRoom }) {
  if (!room || attempted.has(room) || !isCurrentRoom()) return false;
  const proof = verifiedSavedEntry(room, doc);
  if (!proof) return false;
  const source = snapshot(doc);
  if (!texFile(source.main) || typeof source.files[source.main] !== 'string' || privateProjectAssets(source).length) return false;
  attempted.add(room);
  void runVerified(source, () => isCurrentRoom() && verifiedSavedEntry(room, doc) === proof, { idleOnly: true });
  return true;
}

export function useCloudEntryPreview({ room, doc, runVerified, enabled }) {
  const attempted = useRef(new WeakSet());
  const currentRoom = useRef(room);
  currentRoom.current = room;
  useEffect(() => {
    if (!room || !enabled || attempted.current.has(room)) return;
    function startWhenVisible() {
      if (!document.hidden) startCloudEntryPreview({ room, doc, attempted: attempted.current, runVerified,
        isCurrentRoom: () => currentRoom.current === room });
    }
    const { connection, saver } = room;
    const unsubscribe = [connection.subscribe(startWhenVisible), connection.checkpoint.subscribe(startWhenVisible), saver.subscribe(startWhenVisible)];
    document.addEventListener('visibilitychange', startWhenVisible);
    startWhenVisible();
    return () => {
      for (const stop of unsubscribe) stop();
      document.removeEventListener('visibilitychange', startWhenVisible);
    };
  }, [room, doc, runVerified, enabled]);
}
