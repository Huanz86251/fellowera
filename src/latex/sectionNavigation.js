import { readPrintedPage } from '../pdf/text-accents.js';
import { printedTextBox, printedTextKey, printedTextRuns } from './printedText.js';
import { sourcePoint } from './authoring.js';
import { anchorSourceRange, resolveSourceRange } from './project.js';
import { sourceCandidates } from './synctex.js';

export const sectionUndo = Symbol('inserted section');

export function anchorSection(files, { path, from, raw, title }) {
  const range = anchorSourceRange(files, { path, from, raw });
  return range && { ...range, title };
}

export function sectionSource(doc, files, anchor) {
  const range = resolveSourceRange(doc, files, anchor);
  if (!range) return null;
  const { path, from, to, raw } = range;
  const source = files.get(path).toString();
  // Match the line endings counted by sourcePoint without normalizing the anchored document.
  const lineEnd = /\r\n?|\n/u.exec(source.slice(to));
  const bodyFrom = lineEnd ? to + lineEnd.index + lineEnd[0].length : to;
  return { path, from, title: anchor.title, raw, ...sourcePoint(source, from),
    body: { path, ...sourcePoint(source, bodyFrom) } };
}

export function sectionHistoryEntry(manager, method) {
  return (method === 'undo' ? manager?.undoStack : manager?.redoStack)?.at(-1)?.meta.get(sectionUndo);
}

export function sectionUndoBlocked(files, entry) {
  if (entry?.linkedSource === undefined) return false;
  const live = files.get(entry.anchor.path);
  return live !== undefined && live.toString() !== entry.linkedSource;
}

export function undoBeforeChangedSection(files, manager) {
  const stack = manager?.undoStack;
  const blocked = stack?.findLastIndex((item) => sectionUndoBlocked(files, item.meta.get(sectionUndo)));
  if (blocked === undefined || blocked < 0) return null;
  if (blocked === stack.length - 1) return false;
  // Yjs may skip an undo item whose changes a peer has already removed.
  // Keep protected history out of reach for this one undo attempt.
  const retained = stack.splice(0, blocked + 1);
  try { return Boolean(manager.undo()); }
  finally { stack.unshift(...retained); }
}

function belongsToHeading(map, page, box, heading) {
  const y = (box.top + box.bottom) / 2;
  return [0.2, 0.5, 0.8].some((fraction) => {
    const x = box.left + (box.right - box.left) * fraction;
    const match = sourceCandidates(map, page, x, y).find(({ vertical, horizontal }) => vertical <= 6 && horizontal <= 18);
    return match?.path === heading.path && match.line === heading.line;
  });
}

// A matching glyph run must also belong to this physical source line. The same
// title may occur in another section, in the prose, or in a running header.
export async function printedSection(build, heading, reader, signal) {
  const title = printedTextKey(heading.title);
  const source = build.project.files[heading.path];
  if (!title || source?.slice(heading.from, heading.from + heading.raw.length) !== heading.raw) return null;
  const records = build.map?.lines.get(heading.path)?.get(heading.line) ?? [];
  const pages = [...new Set(records.map(({ page }) => page))];
  if (!pages.length || pages.length > 16) return null;
  let found = null;
  for (const page of pages) {
    signal.throwIfAborted();
    const document = await reader.page(page);
    const { items, styles } = await readPrintedPage(document);
    signal.throwIfAborted();
    const matches = printedTextRuns(items, title);
    if (!matches) return null;
    const view = document.getViewport({ scale: 1 });
    for (const runs of matches) {
      const boxes = runs.map((item) => printedTextBox(item, view, styles[item.fontName]));
      if (!boxes.every((box) => box && belongsToHeading(build.map, page, box, heading))) continue;
      if (found) return null;
      found = { page, left: Math.min(...boxes.map(({ left }) => left)), top: Math.min(...boxes.map(({ top }) => top)),
        right: Math.max(...boxes.map(({ right }) => right)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) };
    }
  }
  return found;
}
