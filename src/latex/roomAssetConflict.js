import * as Y from 'yjs';
import { projectSlotPath } from './projectFiles.js';
import { textFile } from './project.js';
import { isPrivateAssetReference } from './privateAssetReference.js';
import { renameCheck } from './roomSourceConflict.js';
import { equalFile } from './versionRecovery.js';

const asset = value => value instanceof Uint8Array || isPrivateAssetReference(value);
function reviewValue(value) {
  if (value instanceof Y.Text) return value.toString();
  if (typeof value === 'string' || asset(value)) return value;
}
const known = (doc, item) => Y.getState(doc.store, item.id.client) >= item.id.clock + item.length;

// A Y.Map assignment, unlike a Y.Text edit, replaces the whole attachment.
// Keep its history available even when Yjs has collected the old bytes.
function hasSharedAssignment(item, clock) {
  for (let current = item; current; current = current.left) {
    if (clock(current.id.client) > current.id.clock) return true;
  }
  return false;
}

export function needsColdAssetState(doc, vector) {
  const files = doc.getMap('files');
  const incoming = [...vector].some(([id, clock]) => clock > Y.getState(doc.store, id));
  for (const [path, item] of files._map) {
    if (item.deleted) {
      // A deleted value may no longer carry its type. The other side can
      // only have a replacement or independent addition if its clock grew.
      if (incoming && !textFile(path)) return true;
      continue;
    }
    if ((vector.get(item.id.client) ?? 0) > item.id.clock || !asset(files.get(path))) continue;
    // A pure room deletion advances no clock. A local replacement of a
    // shared assignment still needs the room's actual value in that case.
    if (incoming || hasSharedAssignment(item.left, client => vector.get(client) ?? 0)) return true;
  }
  return false;
}

function editedText(text, other, original, length) {
  if (!(text instanceof Y.Text)) return false;
  if (original instanceof Y.Text) return text.toString() !== original.toString();
  if (typeof length === 'number' && length !== text.length) return true;
  for (let item = text._start; item; item = item.right) {
    // Before departure markers existed, a deletion leaves no other evidence
    // of an edit when the peer replaced this text with an attachment.
    if (item.deleted ? length === undefined : !known(other, item)) return true;
  }
  return false;
}

export function inspectRoomAssets(doc, room, before, baseline, losesToRename = renameCheck(doc, room)) {
  const local = doc.getMap('files');
  const remote = room.getMap('files');
  const previous = before?.getMap('files');
  const conflicts = [];
  for (const path of new Set([...local.keys(), ...remote.keys()])) {
    const left = local.get(path);
    const right = remote.get(path);
    if (!asset(left) && !asset(right)) continue;
    if (left !== undefined && right !== undefined) {
      const localChanged = !known(room, local._map.get(path)) || editedText(left, room, previous?.get(path), baseline?.get(path));
      const roomChanged = !known(doc, remote._map.get(path)) || editedText(right, doc, previous?.get(path), baseline?.get(path));
      if (!localChanged || !roomChanged || equalFile(left, right)) continue;
    } else {
      const [present, absent] = left === undefined ? [remote, local] : [local, remote];
      const current = present._map.get(path);
      const removed = absent._map.get(path);
      if (!removed || known(absent.doc, current)) continue;
      const existed = previous?.has(path) ?? baseline?.has(path) ??
        hasSharedAssignment(current.left, client => Y.getState(absent.doc.store, client));
      if (!existed && (known(present.doc, removed) || !losesToRename(path))) continue;
    }
    conflicts.push({ path: projectSlotPath(left === undefined ? room : doc, path), local: reviewValue(left), room: reviewValue(right) });
  }
  return conflicts;
}
