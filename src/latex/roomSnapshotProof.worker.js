import { matchesCollectedRoomSnapshot } from './roomSnapshotDigest.js';

self.onmessage = async ({ data }) => {
  if (data.action !== 'verify') return;
  try {
    const { bytes, digest } = data.payload;
    const value = await matchesCollectedRoomSnapshot(bytes, digest);
    self.postMessage({ id: data.id, value });
  } catch {
    self.postMessage({ id: data.id, error: { name: 'DataError', message: 'The room snapshot could not be compared.' } });
  }
};
