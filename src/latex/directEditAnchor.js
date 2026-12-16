import * as Y from 'yjs';
import { currentReviewPath, resolveCloudReviewAnchorOffsets } from './project.js';

function matchesItem(file, index, assoc, position) {
  const { type, item } = Y.createRelativePositionFromTypeIndex(file, index, assoc);
  return type?.client === position.type?.client && type?.clock === position.type?.clock &&
    item?.client === position.item?.client && item?.clock === position.item?.clock;
}

// The optional source map belongs to a single synchronous pass over a document.
export function resolveDirectEditAnchor(doc, { path, after, anchor }, sources) {
  const currentPath = currentReviewPath(doc, { ...anchor, path });
  if (!currentPath) return null;
  const range = resolveCloudReviewAnchorOffsets(doc, { ...anchor, path: currentPath }, after.length);
  if (!range) return null;
  const { file, from, to } = range;
  // Deleted Yjs items can collapse onto a new, unrelated gap. Require the actual
  // two neighbors (or file boundaries) for a deletion, and both ends otherwise.
  if (!matchesItem(file, from, after ? 0 : -1, anchor.start) ||
      !matchesItem(file, to, after ? -1 : 0, anchor.end)) return null;
  const source = sources?.get(file) ?? file.toString();
  sources?.set(file, source);
  return source.slice(from, to) === after ? { ...range, path: currentPath, source } : null;
}

// CodeMirror displays CRLF as one character. A byte-exact edit can concern
// just the CR or LF. Widen only the display range, never the undo preimage.
export function directEditDisplayRange(doc, change, sources) {
  const range = resolveDirectEditAnchor(doc, change, sources);
  if (!range) return null;
  const { source } = range;
  let { from, to } = range;
  if (source[from - 1] === '\r' && source[from] === '\n') from--;
  if (source[to - 1] === '\r' && source[to] === '\n') to++;
  return { ...range, from, to };
}
