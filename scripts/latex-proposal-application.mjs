import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { isFirstBibliographyEntryChange } from '../src/latex/bibliographyProposal.js';
import { maxPreparedSourceUnits, taskSourceContextUnits } from '../src/latex/preparedEvidence.js';
import { applySourcePatches, locateReviewSelection, projectMaps, resolveCloudReviewAnchor, resolveCloudReviewAnchorRange, textReviewSourceId } from '../src/latex/project.js';
import { sourceLineRange } from '../src/latex/sourceSyntax.js';
import { projectManuscriptFileIdentity, projectWorkspaceTextIdentity } from './latex-account-mcp-file-context.mjs';

const highestGeneratedClientId = 0xffff_ffff;
const continuationLimit = maxPreparedSourceUnits - 2 * taskSourceContextUnits;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

export function sourceAnchor(file, from, to, gap = false) {
  return {
    sourceId: textReviewSourceId(file),
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, from, gap ? -1 : 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, to, gap ? 0 : -1)),
  };
}

function continuationDigest(text) {
  return createHash('sha256').update(text).digest('base64url');
}

function continuedThreadAnchor(files, scope, changes) {
  if (!scope) return null;
  const { path, from, to } = scope;
  let start = from;
  let length = to - from;
  for (const change of changes) {
    if (change.path !== path || change.from >= to) continue;
    const delta = change.insert.length - (change.to - change.from);
    if (change.to <= from) start += delta;
    else if (change.from >= from && change.to <= to) length += delta;
    else return null;
  }
  if (length <= 0 || length > continuationLimit) return null;
  const file = files.get(path);
  const end = start + length;
  const text = file.toString().slice(start, end);
  if (text.length !== length || !text.isWellFormed()) return null;
  return { ...sourceAnchor(file, start, end), path, length, digest: continuationDigest(text) };
}

export function resolveThreadContinuation(doc, anchor) {
  if (!anchor) return null;
  const range = resolveCloudReviewAnchorRange(doc, anchor, anchor.length);
  if (!range || continuationDigest(range.source.slice(range.from, range.to)) !== anchor.digest) return null;
  return { ...range, path: anchor.path };
}

export function resolveEarlierThreadContinuation(doc, changes, anchors) {
  if (!changes.length) return null;
  const path = changes[0].path;
  const ranges = changes.map(({ id, path, after }) => after && anchors?.[id] &&
    resolveCloudReviewAnchor(doc, { ...anchors[id], path, quote: after }));
  if (changes.some((change) => change.path !== path) || ranges.some((range) => !range)) return null;
  ranges.sort((left, right) => left.from - right.from);
  const from = ranges[0].from;
  const to = ranges.at(-1).to;
  if (to - from > continuationLimit || ranges.some(({ from: start }, index) => index > 0 && ranges[index - 1].to !== start)) return null;
  return { path, source: ranges[0].source, from, to };
}

export function proposalChangeAnchors(doc, changes) {
  const { files } = projectMaps(doc);
  return changes.map(({ path, from, to, before }) => {
    const file = files.get(path);
    if (!(file instanceof Y.Text) || file.toString().slice(from, to) !== before) return null;
    return sourceAnchor(file, from, to);
  });
}

// A member deciding an existing proposal can follow the same source object.
// New submissions and task-scoped reads must still match the granted path.
export function resolveProposalChanges(doc, changes, anchors, currentRevision) {
  return resolveAnchoredChanges(doc, changes, anchors, currentRevision, resolveCloudReviewAnchor);
}

export function resolveMemberProposalChanges(doc, changes, anchors, currentRevision) {
  return resolveAnchoredChanges(doc, changes, anchors, currentRevision, locateReviewSelection);
}

function resolveAnchoredChanges(doc, changes, anchors, currentRevision, locate) {
  const conflicts = new Set();
  const resolved = [];
  for (const change of changes) {
    const anchor = anchors[change.id - 1];
    let match;
    if (isFirstBibliographyEntryChange(change)) {
      // A zero-length Yjs position also resolves at the end of a file another editor has filled.
      // Require the exact existing empty text type in each projection instead.
      const file = projectMaps(doc).files.get(change.path);
      if (anchor?.emptyFileIdentity && file instanceof Y.Text && file.length === 0 &&
          projectManuscriptFileIdentity(doc, change.path) === anchor.emptyFileIdentity) match = { from: 0, to: 0 };
    } else if (change.kind === undefined && change.before && anchor) {
      match = locate(doc, { ...anchor, path: change.path, quote: change.before });
    }
    if (!match) { conflicts.add(change.id); continue; }
    const { from, to, path = change.path } = match;
    for (const previous of resolved) {
      if (previous.path === path && previous.from < to && from < previous.to) {
        conflicts.add(previous.id);
        conflicts.add(change.id);
      }
    }
    resolved.push({ id: change.id, path, from, to, before: change.before, insert: change.after });
  }
  if (conflicts.size) fail('proposal-apply-conflict', {
    conflictingChangeIds: [...conflicts].sort((a, b) => a - b), currentRevision,
  });
  return resolved;
}

function codePointLength(text) {
  return text.codePointAt(0) > 0xffff ? 2 : 1;
}

function orderSingleCharacterReplacements(saved, projected) {
  let highest = highestGeneratedClientId;
  for (const id of Y.decodeStateVector(Y.encodeStateVector(projected)).keys()) highest = Math.max(highest, id);
  const available = Number.MAX_SAFE_INTEGER - highest;
  if (available <= 0) return false;
  // Ordinary Yjs authors use uint32 IDs. A fresh higher ID follows their left-boundary inserts,
  // even if those inserts arrive after the proposal. Keep the new struct independent of draft-only edits.
  saved.clientID = highest + 1 + saved.clientID % available;
  return true;
}

export function prepareProposalApplication({ changes, anchors, savedPayload, liveDoc, currentRevision, reviewScopes = [], validateProjection,
  maxSavedLocations = 0, resolveChanges = resolveProposalChanges, referenceChange = false }) {
  const saved = new Y.Doc();
  const projected = new Y.Doc();
  try {
    if (liveDoc.store.pendingStructs || liveDoc.store.pendingDs) fail('proposal-room-changed');
    Y.applyUpdate(saved, savedPayload);
    Y.applyUpdate(projected, Y.encodeStateAsUpdate(liveDoc));
    Y.applyUpdate(projected, savedPayload);
    if (projected.store.pendingStructs || projected.store.pendingDs) fail('proposal-room-changed');
    const savedChanges = resolveChanges(saved, changes, anchors, currentRevision);
    const liveChanges = resolveChanges(projected, changes, anchors, currentRevision);
    const files = projectMaps(projected).files;
    const originals = Object.create(null);
    const patches = Object.create(null);
    for (const change of liveChanges) {
      originals[change.path] ??= files.get(change.path).toString();
      (patches[change.path] ??= []).push(change);
    }
    const expected = applySourcePatches(originals, patches);

    const savedFiles = projectMaps(saved).files;
    const insertedRanges = new Map();
    const ordered = savedChanges.some(({ before, insert }) => insert && before.length === codePointLength(before)) &&
      orderSingleCharacterReplacements(saved, projected);
    saved.transact(() => {
      for (const { id, path, from, to, before, insert } of savedChanges.sort((a, b) => b.from - a.from)) {
        const file = savedFiles.get(path);
        const prefix = codePointLength(before);
        const inside = from + prefix;
        // Keep the replacement structurally inside the old range so concurrent boundary inserts stay on their original sides.
        if (referenceChange && insert.startsWith(before)) {
          // Sibling references may share this exact insertion point. Preserve the existing
          // Yjs text so their saved anchors survive, while checking both projections below.
          file.insert(to, insert.slice(before.length));
        } else if (referenceChange && before.startsWith(insert)) {
          file.delete(from + insert.length, before.length - insert.length);
        } else if (from === to) {
          file.insert(from, insert);
        } else if (insert && inside < to) {
          file.insert(inside, insert);
          file.delete(inside + insert.length, to - inside);
          file.delete(from, prefix);
        } else if (insert && ordered) {
          // The original item separates the replacement from inserts on its right until we remove it.
          file.insert(from, insert);
          file.delete(from + insert.length, to - from);
        } else {
          file.delete(from, to - from);
          if (insert) file.insert(from, insert);
        }
        if (insert) insertedRanges.set(id, sourceAnchor(file, from, from + insert.length));
      }
    });
    const payload = Y.encodeStateAsUpdate(saved);
    const update = Y.encodeStateAsUpdate(saved, Y.encodeStateVector(liveDoc));
    Y.applyUpdate(projected, update);
    if (projected.store.pendingStructs || projected.store.pendingDs) fail('proposal-room-changed');
    const conflicts = liveChanges.filter(({ path }) => files.get(path)?.toString() !== expected[path]);
    if (conflicts.length) fail('proposal-apply-conflict', { conflictingChangeIds: conflicts.map(({ id }) => id), currentRevision });
    validateProjection?.(saved, projected);
    const appliedAnchors = {};
    const savedLocations = maxSavedLocations ? [] : null;
    // A rename can still be unsaved. Verify each projection by its own path
    // without folding anyone else's live file operations into the checkpoint.
    const savedPaths = new Map(savedChanges.map(({ id, path }) => [id, path]));
    for (const { id, path: livePath, insert: quote } of liveChanges) {
      const path = savedPaths.get(id);
      const anchor = insertedRanges.get(id);
      if (!anchor?.sourceId) continue;
      const target = { ...anchor, path, quote };
      const range = resolveCloudReviewAnchor(saved, target);
      if (!range) continue;
      if (resolveCloudReviewAnchor(projected, { ...target, path: livePath })) appliedAnchors[id] = anchor;
      if (savedLocations && savedLocations.length < maxSavedLocations && quote.trim() && range.source.isWellFormed()) {
        const identity = projectWorkspaceTextIdentity(saved, path);
        if (identity) savedLocations.push({ path, identity, ...sourceLineRange(range.source, range.from, range.to) });
      }
    }
    const threadContinuations = Object.fromEntries(reviewScopes.map(([threadId, scope]) =>
      [threadId, continuedThreadAnchor(savedFiles, scope, savedChanges)]));
    const merged = Y.encodeStateAsUpdate(projected);
    if (merged.byteLength > maxRoomUpdateBytes) fail('snapshot-too-large');
    return { payload, update, merged, appliedAnchors, threadContinuations, roomMatchesSaved: Buffer.compare(payload, merged) === 0,
      ...(savedLocations && { savedLocations }) };
  } finally {
    saved.destroy();
    projected.destroy();
  }
}
