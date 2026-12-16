import { createWorkerClient } from '../data/client.js';
import { maxRoomUpdateBytes } from './accountRoomLimits.js';
import { matchesCollectedRoomSnapshot, snapshotDigestHex } from './roomSnapshotDigest.js';

export async function matchesRoomSnapshot(bytes, digest, signal) {
  if (!globalThis.crypto?.subtle || bytes.byteLength > maxRoomUpdateBytes) return false;
  signal.throwIfAborted();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  signal.throwIfAborted();
  if (snapshotDigestHex(hash) === digest) return true;
  if (typeof Worker === 'undefined') {
    return typeof window === 'undefined' && matchesCollectedRoomSnapshot(bytes, digest);
  }

  const client = createWorkerClient(new Worker(new URL('./roomSnapshotProof.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await client.call('verify', { bytes, digest }, undefined, [bytes.buffer]) === true;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
