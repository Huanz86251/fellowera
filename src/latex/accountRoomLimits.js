export const accountRoomFrameBytes = 8 * 1024 * 1024;
// A full-state sync reply adds two message tags and a four-byte length prefix.
export const maxRoomUpdateBytes = accountRoomFrameBytes - 6;
export const accountRoomControlText = 4096;
export const accountRoomPresenceLimit = 12;
export const accountRoomPresenceProbe = 'FellowEra/room-presence-v1';
export const accountUploadIdleMs = 30_000;
export const accountUploadTotalMs = 10 * 60_000;
export const accountUploadResponseMs = accountUploadTotalMs + 15_000;
export const snapshotUploadBytesPerMs = (1024 * 1024) / 10_000;

// Queued room messages use the relay's separately measured response allowance.
export function snapshotUploadWaitMs(byteLength, minimumMs = 20_000) {
  return Math.max(minimumMs, 15_000 + Math.ceil(byteLength / snapshotUploadBytesPerMs));
}

export function roomFileSizeIssue(sizes) {
  let total = 0;
  for (const [path, bytes] of sizes) {
    if (bytes > maxRoomUpdateBytes) return { kind: 'file', path };
    total += bytes;
  }
  return total > maxRoomUpdateBytes ? { kind: 'combined' } : null;
}
