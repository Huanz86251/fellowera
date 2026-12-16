import * as Y from 'yjs';
import { maxRoomUpdateBytes } from './accountRoomLimits.js';

export function snapshotDigestHex(hash) {
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function matchesCollectedRoomSnapshot(bytes, expectedDigest) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxRoomUpdateBytes) return false;
  // Room documents collect deleted content. Recreate that encoding without touching the live undo history.
  const replica = new Y.Doc();
  try {
    Y.applyUpdate(replica, bytes);
    if (replica.store.pendingStructs || replica.store.pendingDs) return false;
    const collected = Y.encodeStateAsUpdate(replica);
    // Byte-identical input already failed the initial check.
    if (collected.byteLength > maxRoomUpdateBytes ||
        collected.byteLength === bytes.byteLength && collected.every((byte, index) => byte === bytes[index])) return false;
    return snapshotDigestHex(await crypto.subtle.digest('SHA-256', collected)) === expectedDigest;
  } finally { replica.destroy(); }
}
