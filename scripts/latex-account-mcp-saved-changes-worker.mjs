import { createHash } from 'node:crypto';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as Y from 'yjs';
import { projectFileLimit } from '../src/latex/project.js';
import { openGrantedManuscriptFile, openProjectManuscriptFile, savedManuscriptFileEntries } from './latex-account-mcp-file-context.mjs';
import { projectSavedLineChanges, projectSavedUnifiedDiff } from './latex-account-mcp-saved-changes.mjs';

export const maxSavedChangeSnapshotBytes = 4 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function savedChangeProof(nonce, path, from, to, head) {
  return digest(JSON.stringify([nonce, path, from.id, from.digest, to.id, to.digest, head.id, head.digest]));
}

function reusableSnapshot(saved) {
  return saved.payload instanceof Uint8Array && saved.payload.byteLength === saved.bytes &&
    saved.bytes > 0 && saved.bytes <= maxSavedChangeSnapshotBytes && digest(saved.payload) === saved.digest;
}

function withDocument(saved, read) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, saved.payload);
    return doc.store.pendingStructs || doc.store.pendingDs ? null : read(doc);
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

function savedChangeFileChoices(saved, visibility) {
  if (!reusableSnapshot(saved)) return null;
  return withDocument(saved, doc => savedManuscriptFileEntries(doc, visibility)
    .slice(0, projectFileLimit).map(({ path }) => path));
}

function savedChangeSources({ path, from, to, head, visibility }) {
  for (const saved of new Set([head, from, to])) {
    if (!reusableSnapshot(saved)) return null;
  }
  const current = withDocument(head, doc => {
    const file = openProjectManuscriptFile(doc, path, visibility);
    if (!file) return null;
    const { type } = Y.createRelativePositionFromTypeIndex(file, 0);
    return { identity: `${type.client}:${type.clock}`, text: from.id === head.id || to.id === head.id ? file.toString() : null };
  });
  if (!current) return null;
  const { identity } = current;
  function textAt(saved) {
    if (saved.id === head.id) return current.text;
    return withDocument(saved, doc => openGrantedManuscriptFile(doc, { path, identity }, visibility)?.toString());
  }
  const before = textAt(from);
  const after = textAt(to);
  if (typeof before !== 'string' || typeof after !== 'string') return null;
  return { identity, before, after };
}

function projectSavedChange(work) {
  const sources = savedChangeSources(work);
  if (!sources) return null;
  const { identity, before, after } = sources;
  const { kind, nonce, path, from, to, head, changes, start, limit } = work;
  const projection = kind === 'diff' ? projectSavedUnifiedDiff({ path, before, after, changes, start, limit })
    : projectSavedLineChanges(before, after, { workerDeadline: true });
  return projection ? { identity, proof: savedChangeProof(nonce, path, from, to, head), ...projection } : null;
}

if (!isMainThread && workerData?.type === 'latex-saved-changes') {
  try {
    const { kind, head, visibility } = workerData;
    parentPort.postMessage(kind === 'files' ? savedChangeFileChoices(head, visibility)
      : kind === 'compare' || kind === 'diff' ? projectSavedChange(workerData) : null);
  }
  catch { parentPort.postMessage(null); }
}
