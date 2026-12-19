import * as Y from 'yjs';
import { projectFilePath } from './projectFiles.js';

// Rebuild a touched source while deleted characters are still readable.
// Between surviving anchors Yjs can replace an item with identical text
// when a collaborator chose the room version. That is not a lost edit.
function previousSource(text, transaction) {
  let value = '';
  let deleted = '';
  let inserted = '';
  let offset;
  let changed = false;
  function flush() {
    if (deleted !== inserted) {
      changed = true;
      if (deleted) offset ??= value.length;
    }
    value += deleted;
    deleted = inserted = '';
  }
  for (let item = text._start; item; item = item.right) {
    const str = item.content.str;
    if (!item.countable || typeof str !== 'string') continue;
    const length = Math.max(0, (transaction.beforeState.get(item.id.client) ?? 0) - item.id.clock);
    if (item.deleted) {
      if (length && Y.isDeleted(transaction.deleteSet, item.id)) deleted += str.slice(0, length);
    } else {
      if (length) {
        flush();
        value += str.slice(0, length);
      }
      inserted += str.slice(length);
    }
  }
  flush();
  if (changed) return { value, offset };
}

// The relay sends its signed-in member notice after the Yjs update. By
// then the deleted characters may have been garbage-collected. Keep only
// the previous text of touched sources, never a project per keystroke.
export function priorRoomText(transaction) {
  if (!transaction.deleteSet.clients.size) return;
  const files = [];
  let complete = true;
  for (const [text, keys] of transaction.changed) {
    const path = projectFilePath(transaction.doc, text);
    if (!path || keys.size !== 1 || !keys.has(null)) complete = false;
    if (!path || !keys.has(null)) continue;
    const previous = previousSource(text, transaction);
    if (previous) files.push({ path, ...previous });
  }
  const first = files.find(file => file.offset !== undefined);
  if (first) return { files, complete, first };
}

export function peerReplacement(previous, save) {
  if (!previous) return;
  const { files, complete, first } = previous;
  const originals = files.map(({ path, value }) => [path, value]);
  // Report the previous line, even when the incoming draft added a heading.
  let line = 1;
  for (const _ of first.value.slice(0, first.offset).matchAll(/\r\n?|\n/gu)) line++;
  // Do not reconstruct a full version from text alone if this transaction
  // also changed a file assignment, setting, attachment or review thread.
  async function backupLocal() {
    const entries = complete && await save?.(originals);
    return entries?.[0]?.reason === 'before-room-sync' ? entries[0].id : null;
  }
  const backup = backupLocal().catch(() => null);
  const unsaved = backup.then(id => id ? [] : files.filter(file => file.offset !== undefined).map(({ path, value }) => [path, value]));
  return { path: first.path, line, backup, unsaved };
}
