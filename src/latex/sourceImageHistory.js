import { fileAssignment } from './projectFiles.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as Y from 'yjs';
import { projectPath, snapshot, validateFiles } from './project.js';

const sourceImageHistory = Symbol('source image history');

export function isSourceImageHistoryItem(item) {
  return item?.meta?.has(sourceImageHistory) === true;
}

// Yjs keeps original IDs linked to their restored items on the authoring replica.
// Compare those IDs as well as text so equal text inserted by a peer is protected.
function restoredItem(doc, id, length = 1) {
  let item = Y.getItem(doc.store, id);
  while (item instanceof Y.Item) {
    const offset = id.clock - item.id.clock;
    length = Math.min(length, item.length - offset);
    if (item.redone === null) return { item, offset, length };
    id = Y.createID(item.redone.client, item.redone.clock + offset);
    item = Y.getItem(doc.store, id);
  }
  return null;
}

function appendSpan(spans, item, offset, length) {
  const { client, clock } = item.id;
  const previous = spans.at(-1);
  if (previous?.[0] === client && previous[1] + previous[2] === clock + offset) previous[2] += length;
  else spans.push([client, clock + offset, length]);
}

function visibleSpans(text, first, length) {
  const spans = [];
  if (!length) return spans;
  const id = first.item;
  if (!id) return null;
  let item = Y.getItem(text.doc.store, id);
  let offset = id.clock - item.id.clock;
  while (item instanceof Y.Item && length > 0) {
    if (!item.deleted && item.countable) {
      const count = Math.min(item.length - offset, length);
      appendSpan(spans, item, offset, count);
      length -= count;
    }
    offset = 0;
    item = item.right;
  }
  return length === 0 ? spans : null;
}

function restoredSpans(doc, spans) {
  const current = [];
  for (const [client, clock, length] of spans) {
    let checked = 0;
    while (checked < length) {
      const found = restoredItem(doc, Y.createID(client, clock + checked), length - checked);
      if (!found || found.item.deleted || !found.item.countable) return null;
      appendSpan(current, found.item, found.offset, found.length);
      checked += found.length;
    }
  }
  return current;
}

function captureSpan(text, from, raw) {
  const start = Y.createRelativePositionFromTypeIndex(text, from, raw ? 0 : -1);
  const end = Y.createRelativePositionFromTypeIndex(text, from + raw.length, raw ? -1 : 0);
  const spans = visibleSpans(text, start, raw.length);
  return { raw, start, end, spans };
}

function matchSpan(entry, span) {
  const { files, text, path } = entry;
  if (files.get(path) !== text || !span?.spans) return null;
  const start = Y.createAbsolutePositionFromRelativePosition(span.start, text.doc);
  const end = Y.createAbsolutePositionFromRelativePosition(span.end, text.doc);
  if (start?.type !== text || end?.type !== text || end.index - start.index !== span.raw.length ||
      text.toString().slice(start.index, end.index) !== span.raw) return null;
  const first = Y.createRelativePositionFromTypeIndex(text, start.index);
  const current = visibleSpans(text, first, span.raw.length);
  const restored = restoredSpans(text.doc, span.spans);
  if (!current || !restored || current.length !== restored.length || current.some(([client, clock, length], index) =>
    client !== restored[index][0] || clock !== restored[index][1] || length !== restored[index][2])) return null;
  return { path, from: start.index, to: end.index, raw: span.raw };
}

function assetData(value) {
  return value instanceof Y.Text ? value.toString() : value;
}

function fingerprint(data) {
  return data instanceof Uint8Array ? bytesToHex(sha256(data)) : null;
}

function captureAsset(files, path, present) {
  // The Y.Map item also identifies a vacant key's latest deletion. A peer can
  // reuse and delete a key before redo even though Y.Map.has then stays false.
  const item = fileAssignment(files, path);
  if (!present) return files.has(path) ? null : { path, vacant: item?.id ?? null };
  const data = assetData(files.get(path));
  if (!item || item.deleted || !(typeof data === 'string' || data instanceof Uint8Array)) return null;
  return { path, id: item.id, data, digest: fingerprint(data) };
}

function matchAsset(files, asset) {
  const item = fileAssignment(files, asset.path);
  if (!asset.id) return !files.has(asset.path) && Y.compareIDs(item?.id ?? null, asset.vacant);
  const current = restoredItem(files.doc, asset.id);
  if (!current || current.item !== item || item.deleted) return false;
  const data = assetData(files.get(asset.path));
  return asset.digest === null ? data === asset.data : fingerprint(data) === asset.digest;
}

function captureAssets(files, paths, present) {
  return paths.map(path => captureAsset(files, path, present));
}

function matchState(entry, state) {
  const range = !entry.blocked && matchSpan(entry, state.span);
  return range && state.assets.every(asset => matchAsset(entry.files, asset)) ? range : null;
}

function projectedTransition(entry, range, target) {
  const { path } = entry;
  const patch = { from: range.from, to: range.to, insert: target.span.raw };
  const project = snapshot(entry.text.doc);
  const files = new Map(Object.entries(project.files));
  const source = files.get(path);
  files.set(path, source.slice(0, patch.from) + patch.insert + source.slice(patch.to));
  const additions = new Map();
  const removals = [];
  for (const asset of target.assets) {
    if (asset.id) {
      if (asset.digest !== null && fingerprint(asset.data) !== asset.digest) return null;
      files.set(asset.path, asset.data);
      additions.set(asset.path, asset.data);
    } else {
      files.delete(asset.path);
      removals.push(asset.path);
    }
  }
  try { validateFiles(Object.fromEntries(files), project.folders); }
  catch { return null; }
  return { path, patch, additions: Object.fromEntries(additions), removals };
}

// Call prepare immediately before the isolated withSourceUndo transaction and
// record immediately afterwards. All offsets are raw UTF-16 Y.Text indices.
export function prepareSourceImageHistory(manager, files, path, patch, assetPaths) {
  const { from, to, insert } = patch;
  const { add = [], remove = [] } = Array.isArray(assetPaths) ? { add: assetPaths } : (assetPaths ?? {});
  const paths = [...add, ...remove].map(projectPath);
  const text = files.get(path);
  if (!(text instanceof Y.Text) || manager?.doc !== text.doc || !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) || from < 0 || from > to || to > text.length || typeof insert !== 'string' ||
      !paths.length || paths.includes(path) || new Set(paths).size !== paths.length) {
    throw new TypeError('Invalid source image history.');
  }
  const before = { span: captureSpan(text, from, text.toString().slice(from, to)),
    assets: [...captureAssets(files, add, false), ...captureAssets(files, remove, true)] };
  if (before.assets.some(asset => !asset)) throw new Error('The project files changed before recording source image history.');
  const position = manager.undoStack.length;
  const previous = manager.undoStack.at(-1);
  return {
    record() {
      const item = manager.undoStack[position];
      if (!item || (position && manager.undoStack[position - 1] !== previous) || isSourceImageHistoryItem(item)) return null;
      const after = { span: captureSpan(text, from, insert),
        assets: [...captureAssets(files, add, true), ...captureAssets(files, remove, false)] };
      const entry = { files, path, text, before, after, blocked: after.assets.some(asset => !asset) };
      item.meta.set(sourceImageHistory, entry);
      if (!matchState(entry, after)) entry.blocked = true;
      return entry.blocked ? null : { item, currentRange: () => matchState(entry, after) };
    },
  };
}

function perform(manager, method) {
  manager.stopCapturing();
  try { return manager[method](); }
  finally { manager.stopCapturing(); }
}

function aboveHistory(stack, retainedCount, run) {
  const retained = stack.splice(0, retainedCount);
  try { return run(); }
  finally { stack.unshift(...retained); }
}

// Null leaves ordinary history with the caller. False consumes a blocked or
// stale directed action. The optional ordinary callback retains other guards.
// An allow callback checks the validated transition before touching either stack.
export function changeSourceImageHistory(manager, method, { item, ordinary, allow } = {}) {
  const undoing = method === 'undo';
  const stack = undoing ? manager?.undoStack : manager?.redoStack;
  const top = stack?.at(-1);
  if (item && (top !== item || !isSourceImageHistoryItem(item))) return false;
  const guardedAt = stack?.findLastIndex(isSourceImageHistoryItem) ?? -1;
  if (guardedAt < 0) return null;
  if (guardedAt !== stack.length - 1) {
    // A native undo can discard no-op entries. Keep the guarded entry beyond
    // that attempt even when an ordinary entry turns out to have no changes.
    aboveHistory(stack, guardedAt + 1, ordinary ?? (() => perform(manager, method)));
    return true;
  }
  const entry = top.meta.get(sourceImageHistory);
  const current = undoing ? entry.after : entry.before;
  const target = undoing ? entry.before : entry.after;
  const range = matchState(entry, current);
  const change = range && projectedTransition(entry, range, target);
  if (!change || (allow && allow(change) !== true)) return false;
  const opposite = undoing ? manager.redoStack : manager.undoStack;
  const position = opposite.length;
  if (aboveHistory(stack, guardedAt, () => perform(manager, method)) !== top) return false;
  const counterpart = opposite[position];
  if (!counterpart) return false;
  counterpart.meta.set(sourceImageHistory, entry);
  if (!target.span.raw) target.span = captureSpan(entry.text, range.from, '');
  for (const asset of target.assets) {
    if (!asset.id) asset.vacant = fileAssignment(entry.files, asset.path)?.id ?? null;
  }
  if (!matchState(entry, target)) entry.blocked = true;
  return !entry.blocked;
}
