import * as Y from 'yjs';
import { projectSlotPath } from './projectFiles.js';

const notices = new WeakMap();

export function roomSourceConflicts(doc) {
  if (!notices.has(doc)) {
    let conflict = null;
    const listeners = new Set();
    const publish = next => {
      conflict = next;
      for (const listener of listeners) listener();
    };
    notices.set(doc, {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      getSnapshot: () => conflict,
      publish,
      dismiss() { if (conflict) publish(null); },
    });
  }
  return notices.get(doc);
}

function known(vector, text) {
  const { client, clock } = Y.createRelativePositionFromTypeIndex(text, 0).type;
  return (vector.get(client) ?? 0) > clock;
}

// Text and attachment conflicts share one disposable preview per exchange.
export function renameCheck(doc, room) {
  let preview;
  return path => {
    // Creating and then renaming a file leaves a deleted map assignment.
    // It can win against an independent file even though this side has no entry.
    if (!preview) {
      const copy = new Y.Doc();
      try {
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(room));
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(room)));
        preview = new Set(copy.getMap('files').keys());
      } finally { copy.destroy(); }
    }
    return !preview.has(path);
  };
}

export function inspectRoomSources(doc, room, before, baseline, erasedByRename = renameCheck(doc, room)) {
  const local = doc.getMap('files');
  const remote = room.getMap('files');
  const previous = before?.getMap('files');
  const localVector = Y.snapshot(doc).sv;
  const roomVector = Y.snapshot(room).sv;
  const conflicts = [];
  let edits;
  function edited(path, text) {
    if (baseline?.has(path) && baseline.get(path) !== text.length) return true;
    // A pre-migration draft has no baseline. Only treat a surviving text
    // with deletion history as ambiguous when the other side erased it.
    if (!baseline && !before && containsDeletions(text)) return true;
    edits ??= new Set([...editedTexts(doc, roomVector), ...editedTexts(room, localVector)]);
    return edits.has(text);
  }
  function erased(path, text, other) {
    if (known(other, text)) return edited(path, text);
    if (previous?.has(path) || baseline?.has(path)) return true;
    const absent = local.has(path) ? remote : local;
    return absent._map.has(path) && erasedByRename(path);
  }
  for (const path of new Set([...local.keys(), ...remote.keys()])) {
    const left = local.get(path);
    const right = remote.get(path);
    const original = previous?.get(path);
    if ((left && !(left instanceof Y.Text)) || (right && !(right instanceof Y.Text))) continue;
    const independent = left && right && !known(roomVector, left) && !known(localVector, right);
    const removed = (!left || !right) && (original instanceof Y.Text
      ? original.toString() !== (left ?? right).toString()
      : erased(path, left ?? right, left ? roomVector : localVector));
    const replaced = left && right && (!known(roomVector, left) || !known(localVector, right)) &&
      (original instanceof Y.Text
        ? original.toString() !== left.toString() && original.toString() !== right.toString()
        : edited(path, known(roomVector, left) ? left : right));
    if (!independent && !removed && !replaced) continue;
    const draft = left?.toString();
    const shared = right?.toString();
    if (draft !== shared) conflicts.push({ path: projectSlotPath(left === undefined ? room : doc, path), local: draft, room: shared });
  }
  return conflicts;
}

// A vector alone does not say which file changed. Look at just the updates
// absent from the other replica, while the text is still live on this one.
export function editedTexts(doc, vector) {
  const changes = new Set();
  for (const [client, items] of doc.store.clients) {
    const clock = vector.get(client) ?? 0;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.id.clock + item.length <= clock) break;
      if (!item.deleted && item.parent instanceof Y.Text) changes.add(item.parent);
    }
  }
  return changes;
}

function containsDeletions(text) {
  for (let item = text._start; item; item = item.right) if (item.deleted) return true;
  return false;
}

export function needsColdRoomState(doc, vector, local, baseline) {
  const files = doc.getMap('files');
  // A peer can delete a word while this browser removes the file. Neither
  // deletion adds a clock. Only a full peer copy can recover the surviving text.
  if (baseline) {
    for (const [path, length] of baseline) {
      const current = files.get(path);
      if (!current || (typeof length === 'number' && current instanceof Y.Text && current.length < length)) return true;
    }
  } else {
    for (const item of files._map.values()) if (item.deleted) return true;
  }
  for (const value of files.values()) {
    if (value instanceof Y.Text && !known(vector, value)) return true;
  }
  // A local deletion can garbage-collect the original text, so an incoming
  // increment may no longer contain enough data to offer a room download.
  if (![...vector].some(([id, clock]) => clock > (local.get(id) ?? 0))) return false;
  for (const item of files._map.values()) if (item.deleted) return true;
  return false;
}

export function coldDeletedSources(doc, room, vector, update, baseline) {
  const { ds } = Y.decodeUpdate(update);
  if (!ds.clients.size) return [];
  const changes = editedTexts(doc, vector);
  const affected = [...doc.getMap('files')].filter(([path, value]) => value instanceof Y.Text &&
    Y.isDeleted(ds, Y.createRelativePositionFromTypeIndex(value, 0).type) &&
    (changes.has(value) || (baseline ? baseline.has(path) && baseline.get(path) !== value.length : containsDeletions(value))));
  if (!affected.length) return [];
  // The assignments here were present in the room and removed or replaced.
  // Replay only on a disposable copy to extract any replacement text.
  Y.applyUpdate(room, Y.encodeStateAsUpdate(doc));
  Y.applyUpdate(room, update);
  return affected.map(([path, value]) => {
    const other = room.getMap('files').get(path);
    return { path: projectSlotPath(doc, path), local: value.toString(), room: other instanceof Y.Text ? other.toString() : other };
  });
}
