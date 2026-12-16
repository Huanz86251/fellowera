import { projectFiles } from './projectFiles.js';
import * as Y from 'yjs';

const roots = new Set(['files', 'settings', 'folders', 'comments', 'commentReplies', 'worksheetLinks', 'folderBaselines']);

export function projectMap(doc, name) {
  const root = doc.share.get(name);
  // A root received from a peer may not have been opened locally yet.
  return roots.has(name) && (root instanceof Y.Map || root.constructor === Y.AbstractType) ? (name === 'files' ? projectFiles(doc) : doc.getMap(name)) : null;
}

export function plainText(value) {
  const delta = value.toDelta();
  if (!delta.length) return '';
  if (delta.length === 1 && !delta[0].attributes && typeof delta[0].insert === 'string') return delta[0].insert;
  return null;
}

export function anchorPosition(doc, comment) {
  if (!comment?.anchor) return null;
  const anchor = Y.createRelativePositionFromJSON(comment.anchor);
  return Y.createAbsolutePositionFromRelativePosition(anchor, doc);
}

const encoder = new TextEncoder();

// Keep missing fields, null, ordered lists and records distinct. Do not claim
// equality for unsupported Yjs types, numeric values or unresolved anchors.
function record(value) {
  if (value === undefined) return ['missing'];
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (Array.isArray(value)) return ['list', ...value.map(record)];
  // Yjs positions have ID instances locally and plain records after hydration.
  if (value instanceof Y.ID || typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return ['object', ...Object.keys(value).sort().map(key => [key, record(value[key])])];
  }
  throw new TypeError('Unsupported project content.');
}

// Presentation only. The caller provides a synchronous server hash or the
// browser's Web Crypto hash. Capture all values before waiting for any digest.
export function savedContentDigest(doc, sha256, cache = new WeakMap()) {
  if (doc.store.pendingStructs || doc.store.pendingDs) return null;
  const rows = [];
  const hashes = [];
  function file(value) {
    if (!cache.has(value)) {
      let digest;
      if (value instanceof Y.Text) {
        const text = plainText(value);
        if (text === null || !text.isWellFormed()) throw new TypeError('Unsupported text content.');
        digest = sha256(encoder.encode(text));
      } else digest = sha256(value);
      // A later unsupported field may stop projection before Promise.all.
      if (typeof digest === 'string') cache.set(value, digest);
      else {
        const pending = digest.catch(() => {
          // Retry a transient failure on the next comparison without losing a newer hash.
          if (cache.get(value) === pending) cache.delete(value);
          return null;
        });
        cache.set(value, pending);
      }
    }
    hashes.push(cache.get(value));
  }
  try {
    for (const name of [...doc.share.keys()].sort()) {
      const map = projectMap(doc, name);
      if (!map) return null;
      for (const key of [...map.keys()].sort()) {
        const value = map.get(key);
        if (value instanceof Y.Text) {
          // Use the file's stable map entry, not the IDs of its editable characters.
          const { type } = Y.createRelativePositionFromTypeIndex(value, value.length);
          if (!type) return null;
          rows.push([name, key, 'text', type.client, type.clock, record(value.getAttributes())]);
          file(value);
        } else if (value instanceof Uint8Array) {
          rows.push([name, key, 'binary']);
          file(value);
        } else {
          let index = null;
          if (name === 'comments' && value?.anchor) {
            if (!doc.share.has('files')) return null;
            const files = projectMap(doc, 'files');
            const position = anchorPosition(doc, value);
            if (!position || position.type !== files?.get(value.path)) return null;
            index = position.index;
          }
          rows.push([name, key, 'value', record(value), index]);
        }
      }
    }
    const combine = digests => digests.every(hash => typeof hash === 'string')
      ? sha256(encoder.encode(JSON.stringify(['saved-content-v1', rows, digests]))) : null;
    return hashes.every(hash => typeof hash === 'string') ? combine(hashes) : Promise.all(hashes).then(combine);
  } catch { return null; }
}
