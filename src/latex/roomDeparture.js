import * as Y from 'yjs';

// Keep the first departure marker until a confirmed sync. Yjs snapshots contain
// clock ranges and deletion IDs only, so a reload can distinguish an old
// tombstone from a coauthor deleting the same words that were edited offline.
const baselines = new WeakMap();
const maxClockBytes = 256 * 1024;

export function captureRoomDeparture(doc) {
  if (!baselines.has(doc)) {
    const lengths = new Map();
    for (const [path, value] of doc.getMap('files')) lengths.set(path, value instanceof Y.Text ? value.length : null);
    const clock = Y.encodeSnapshot(Y.snapshot(doc));
    baselines.set(doc, { lengths, clock: clock.length <= maxClockBytes ? clock : undefined });
  }
  return roomDeparture(doc);
}

export function restoreRoomDeparture(doc, marker) {
  if (!marker) baselines.delete(doc);
  // Earlier drafts stored either a file-length map or a boolean flag.
  else if (marker.lengths instanceof Map) baselines.set(doc, marker);
  else baselines.set(doc, { lengths: marker instanceof Map ? marker : undefined });
}

export function roomDepartureRecord(doc) {
  return baselines.get(doc);
}

export function roomDeparture(doc) {
  return baselines.get(doc)?.lengths;
}

export function roomDepartureSnapshot(doc) {
  const clock = baselines.get(doc)?.clock;
  if (clock instanceof Uint8Array && clock.length <= maxClockBytes) {
    try { return Y.decodeSnapshot(clock); }
    catch { /* An unreadable clock still leaves the original file lengths. */ }
  }
}
