import * as Y from 'yjs';

// Pure deletions leave the Yjs state vector unchanged. File presence and text
// length before the first offline edit identify them without storing file bytes.
const baselines = new WeakMap();

export function captureRoomDeparture(doc) {
  if (!baselines.has(doc)) {
    const lengths = new Map();
    for (const [path, value] of doc.getMap('files')) lengths.set(path, value instanceof Y.Text ? value.length : null);
    baselines.set(doc, lengths);
  }
  return baselines.get(doc);
}

export function restoreRoomDeparture(doc, marker) {
  if (!marker) baselines.delete(doc);
  else baselines.set(doc, marker instanceof Map ? marker : undefined);
}

export function roomDeparture(doc) {
  return baselines.get(doc);
}
