import { projectFiles } from './projectFiles.js';
import * as Y from 'yjs';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { resolveCloudReviewAnchor, textReviewSourceId } from './project.js';

function crossesSelection(delta, { from, to }) {
  let offset = 0;
  for (const change of delta) {
    if (change.retain) offset += change.retain;
    if (change.delete) {
      if (offset < to && offset + change.delete > from) return true;
      offset += change.delete;
    }
    if (change.insert && offset > from && offset < to) return true;
  }
  return false;
}

function captureReviewSelection(selection, files) {
  let { path, from, to, source: displayedSource } = selection ?? {};
  if (typeof displayedSource !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to <= from || to > displayedSource.length || to - from > 2_048) return null;
  const text = files.get(path);
  if (!(text instanceof Y.Text) || !text.doc || text.doc.isDestroyed) return null;
  const source = text.toString();
  if (source !== displayedSource) {
    // Input controls can represent a line break with one code unit. The review service uses the saved source offsets.
    if (source.replace(/\r\n?/gu, '\n') !== displayedSource) return null;
    let index = 0;
    const { from: displayFrom, to: displayTo } = selection;
    for (let offset = 0; offset < displayTo; offset++) {
      if (offset === displayFrom) from = index;
      index += source.startsWith('\r\n', index) ? 2 : 1;
    }
    to = index;
  }
  const quote = source.slice(from, to);
  const sourceId = textReviewSourceId(text);
  if (!sourceId || quote.length !== to - from || !quote.length || quote.length > 2_048 || !quote.isWellFormed()) return null;
  const anchor = { path, from, to, quote, sourceId };
  const relative = { path, sourceId, quote,
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to, -1)) };
  return { text, anchor, relative };
}

// The caller supplies its verified saved snapshot and the current signed project context when confirming.
export function holdSavedReviewSelection(selection, saved) {
  const { doc, projectId, checkpointOwner, revision } = saved ?? {};
  if (!(doc instanceof Y.Doc) || doc.isDestroyed || doc.store.pendingStructs || doc.store.pendingDs ||
      typeof projectId !== 'string' || !projectId || !isCheckpointOwner(checkpointOwner) ||
      !Number.isSafeInteger(revision) || revision < 1) return null;
  const captured = captureReviewSelection(selection, projectFiles(doc));
  if (!captured) return null;
  const { anchor, relative } = captured;
  let active = true;

  function close() {
    if (!active) return;
    active = false;
    doc.off('update', close);
    doc.off('destroy', close);
  }

  doc.on('update', close);
  doc.on('destroy', close);
  return {
    close,
    confirmed(current) {
      if (!active || current?.doc !== doc || current.projectId !== projectId || current.checkpointOwner !== checkpointOwner ||
          current.revision !== revision || doc.store.pendingStructs || doc.store.pendingDs) return null;
      const range = resolveCloudReviewAnchor(doc, relative);
      return range?.from === anchor.from && range.to === anchor.to ? { revision, anchor: { ...anchor } } : null;
    },
  };
}

export function holdCloudReviewSelection(selection, files, room, compilation = null) {
  if (!selection || !room) return null;
  const { connection, project } = room;
  const { checkpoint } = connection;
  const capability = checkpoint.getCapability();
  const owner = capability?.checkpointOwner;
  if (!isCheckpointOwner(owner) || connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() ||
      compilation && compilation.capability !== capability) return null;

  const captured = captureReviewSelection(selection, files);
  if (!captured) return null;
  const { text, anchor, relative } = captured;
  const { path } = anchor;
  const doc = text.doc;
  let current = anchor;
  const listeners = new Set();

  function publish(next) {
    current = next;
    for (const listener of listeners) listener();
  }

  function close() {
    if (!current) return;
    text.unobserve(onText);
    files.unobserve(onFiles);
    publish(null);
  }

  function onText(event) {
    if (!current) return;
    // Identical replacement text can preserve the relative end points. A content edit still retires the selection.
    if (files.get(path) !== text || crossesSelection(event.delta, current)) { close(); return; }
    const range = resolveCloudReviewAnchor(doc, relative);
    if (!range) { close(); return; }
    if (range.from !== current.from || range.to !== current.to) publish({ ...current, from: range.from, to: range.to });
  }

  function onFiles(event) {
    if (event.keysChanged.has(path) && files.get(path) !== text) close();
  }

  function isCurrentRoom(projectId, candidateDoc, candidateConnection, verifiedOwner, verifiedCapability) {
    if (projectId !== project.id || candidateDoc !== doc || candidateConnection !== connection || verifiedOwner !== owner ||
        doc.isDestroyed || checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue?.() || connection.getStatus() !== 'synced') return false;
    const admitted = checkpoint.getCapability();
    return admitted === verifiedCapability && admitted?.checkpointOwner === owner &&
      (admitted === capability || Boolean(capability.historyId) && admitted.historyId === capability.historyId);
  }

  text.observe(onText);
  files.observe(onFiles);

  return {
    path,
    fromCompilation: Boolean(compilation),
    close,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAnchor: () => current,
    isCurrentRoom,
    confirmedOnSavedDocument(savedDoc, revision, verifiedOwner, verifiedCapability) {
      if (compilation || !current || files.get(path) !== text || doc.store.pendingStructs || doc.store.pendingDs ||
          !isCurrentRoom(project.id, doc, connection, verifiedOwner, verifiedCapability) ||
          !(savedDoc instanceof Y.Doc) || savedDoc === doc || savedDoc.isDestroyed || savedDoc.store.pendingStructs || savedDoc.store.pendingDs ||
          !Number.isSafeInteger(revision) || revision < 1) return null;
      const range = resolveCloudReviewAnchor(savedDoc, relative);
      return range && { revision, anchor: { ...anchor, from: range.from, to: range.to } };
    },
    confirmed(projectId, candidateDoc, candidateConnection, verifiedOwner, verifiedCapability, saver) {
      if (!current || files.get(path) !== text ||
          !isCurrentRoom(projectId, candidateDoc, candidateConnection, verifiedOwner, verifiedCapability) ||
          doc.store.pendingStructs || doc.store.pendingDs) return null;
      const saved = saver.getState();
      const digest = saver.getConfirmedSavedDigest();
      if (saved.status !== 'saved' || !isSavedDigest(digest) || !Number.isSafeInteger(saved.revision) ||
          saved.revision < 1 || checkpoint.getCapability().revision > saved.revision ||
          compilation && (compilation.capability !== verifiedCapability ||
            compilation.revision !== saved.revision || compilation.savedDigest !== digest)) return null;
      return { revision: saved.revision, anchor: current };
    },
  };
}
