import * as Y from 'yjs';
import { graphemeClipper } from '../shared/text-segments.js';
import { roomDepartureSnapshot } from './roomDeparture.js';
import { projectSlotPath } from './projectFiles.js';
import { editedTexts } from './roomSourceConflict.js';

// An approval is for one exchange of these two particular replicas. Never
// persist it in the draft or send either candidate to the other editor.
const approvals = new WeakMap();

export function approveRoomText(doc, review, choices) {
  if (!review.changes.every((_, index) => ['local', 'room'].includes(choices[index]))) return false;
  approvals.set(doc, { ...review, choices: choices.slice() });
  return true;
}

export function takeRoomApproval(doc) {
  const approval = approvals.get(doc);
  approvals.delete(doc);
  return approval;
}

function boundary(text, offset, side, target) {
  if (!offset && side < 0) return 0;
  if (offset === text.length && side >= 0) return target.length;
  const anchor = Y.createRelativePositionFromTypeIndex(text, offset, side);
  const position = Y.createAbsolutePositionFromRelativePosition(anchor, target.doc);
  if (position?.type !== target) throw new Error('The shared text anchor changed.');
  return position.index;
}

function candidateReader(text, target) {
  const value = target.toString();
  const clipBefore = graphemeClipper();
  const clipAfter = graphemeClipper();
  return (from, to) => {
    const start = boundary(text, from, -1, target);
    const end = boundary(text, to, 0, target);
    return {
      text: value.slice(start, end),
      line: value.slice(0, start).split(/\r\n?|\n/u).length,
      before: value.slice(clipBefore(value, start - 64, 'right'), start).split(/\r\n?|\n/u).at(-1),
      after: value.slice(end, clipAfter(value, end + 64, 'left')).split(/\r\n?|\n/u)[0],
    };
  };
}

// The same surviving character ID is an unambiguous boundary, even with
// repeated words, shifted lines or a reloaded draft without the original bytes.
// Only edits between consecutive anchors can have interleaved their replacements.
function overlapping(text, local, remote, baseline) {
  const wordEnd = /[\p{L}\p{N}\p{M}]$/u;
  const wordStart = /^[\p{L}\p{N}\p{M}]/u;
  const spans = [];
  let offset = 0;
  let from = 0;
  let left = false;
  let right = false;
  let removed = false;
  let sharedDeletion = false;
  let previous;
  let joinedWords = false;
  function flush() {
    const collision = left && right && (removed || joinedWords && from > 0 && offset < text.length);
    if (collision || sharedDeletion && (left || right)) spans.push({ from, to: offset });
    previous = null;
    joinedWords = false;
    left = right = removed = sharedDeletion = false;
  }
  for (let item = text._start; item; item = item.right) {
    const { client, clock } = item.id;
    const shared = Math.min(local.sv.get(client) ?? 0, remote.sv.get(client) ?? 0);
    if (item.deleted) {
      if (clock < shared && (!baseline || !Y.isDeleted(baseline.ds, item.id))) {
        removed = true;
        // A deletion opposite a replacement can resurrect a deliberately
        // removed phrase. The departure clock distinguishes it from old tombstones.
        if (baseline && Y.isDeleted(local.ds, item.id) && Y.isDeleted(remote.ds, item.id)) sharedDeletion = true;
      }
      continue;
    }
    if (!item.countable) continue;
    // Yjs may coalesce a new suffix with a preceding, already shared item.
    const common = Math.max(0, Math.min(item.length, shared - clock));
    if (common) {
      flush();
      from = offset + common;
    }
    if (common < item.length) {
      const insertedLocally = clock + item.length > (remote.sv.get(client) ?? 0);
      if (insertedLocally) left = true;
      else right = true;
      // Preserve independent lines and spaced additions. Two concurrent
      // insertions in the middle of a paragraph must not fuse into a word.
      const value = item.content.str?.slice(common) ?? '';
      if (previous && previous.local !== insertedLocally && previous.word && wordStart.test(value)) joinedWords = true;
      previous = { local: insertedLocally, word: wordEnd.test(value) };
    }
    offset += item.length;
  }
  flush();
  return spans;
}

export function inspectRoomText(doc, room, original, update, remote, approval) {
  const local = Y.snapshot(doc);
  const baseline = original ? Y.snapshot(original) : roomDepartureSnapshot(doc);
  if (baseline && (Y.equalSnapshots(local, baseline) || Y.equalSnapshots(remote, baseline))) return;
  const left = [...local.sv].some(([id, clock]) => clock > (remote.sv.get(id) ?? 0));
  const right = [...remote.sv].some(([id, clock]) => clock > (local.sv.get(id) ?? 0));
  if (!left && !right || !baseline && !(left && right)) return;
  const slots = new Set();
  function collect(replica, clocks) {
    for (const text of editedTexts(replica, clocks)) {
      const slot = text._item?.parentSub;
      if (slot && replica.getMap('files').get(slot) === text) slots.add(slot);
    }
  }
  if (left) collect(doc, remote.sv);
  const inspectRemoteDelta = baseline && right && !room;
  if (baseline && right && room) collect(room, local.sv);
  if (!slots.size && !inspectRemoteDelta) return;
  const preview = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(preview, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(preview, update);
    if (preview.store.pendingDs || preview.store.pendingStructs) throw new Error('Incomplete room exchange.');
    // An incremental handshake has no standalone remote document. Use the
    // isolated copy to find remotely edited files without opening a full sync.
    if (inspectRemoteDelta) collect(preview, local.sv);
    if (!slots.size) return;
    // Yjs can pack neighbouring deletions into a single item. Split only the
    // disposable copy at each snapshot's deletion boundaries, just as Yjs
    // does when reading a snapshot. The first ID can then describe the whole run.
    const conflicts = [];
    preview.transact(transaction => {
      if (baseline) {
        for (const snapshot of [baseline, local, remote]) Y.iterateDeletedStructs(transaction, snapshot.ds, () => {});
      }
      for (const slot of slots) {
        const text = preview.getMap('files').get(slot);
        if (!(text instanceof Y.Text)) continue;
        const spans = overlapping(text, local, remote, baseline);
        if (spans.length) conflicts.push({ slot, text, spans });
      }
    });
    const changes = [];
    const patches = [];
    for (const { slot, text, spans } of conflicts) {
      // A cold incremental reply can lack bytes that were garbage collected
      // locally. Fetch a complete copy only when we actually need both texts.
      if (!room) return { requestFull: true };
      const path = projectSlotPath(preview, slot);
      const readLocal = candidateReader(text, doc.getMap('files').get(slot));
      const readRoom = candidateReader(text, room.getMap('files').get(slot));
      for (const { from, to } of spans) {
        const draft = readLocal(from, to);
        const shared = readRoom(from, to);
        const index = draft.text === shared.text ? -1 : changes.push({ path, local: draft, room: shared }) - 1;
        patches.push({ text, from, to, index, value: draft.text });
      }
    }
    if (!patches.length) return;
    if (changes.length) {
      if (!approval || !Y.equalSnapshots(local, approval.local) || !Y.equalSnapshots(remote, approval.room) ||
          approval.changes.length !== changes.length) {
        return { review: { changes, local, room: remote } };
      }
    }
    preview.transact(() => {
      for (const { text, from, to, index, value } of patches.reverse()) {
        const chosen = index < 0 ? value : changes[index][approval.choices[index]].text;
        text.delete(from, to - from);
        if (chosen) text.insert(from, chosen);
      }
    });
    // Count accepted decisions, including multiple replacements on one line.
    // A diff of the final text alone cannot distinguish them from ordinary edits.
    const kept = approval?.choices.filter(choice => choice === 'local').length;
    return { update: Y.encodeStateAsUpdate(preview, Y.encodeStateVector(doc)),
      resolved: changes.length ? { local: kept, room: changes.length - kept } : null };
  } finally {
    preview.destroy();
  }
}
