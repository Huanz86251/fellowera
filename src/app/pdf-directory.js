import { pdfToolLabel } from '../pdf/tool-catalog.js';
import { prepareToolQuery } from '../shared/tool-search.js';
import { pdfWorkspaceIntent } from './search-tasks.js';
import { toolPages } from './tool-pages.js';

// Explicitly list the tools that may be opened by an incoming link. They
// select a tool or show a dialog after a file is chosen. Never dispatch a
// URL-supplied command (e.g. print, export, clipboard or save) directly.
const workspace = new Set([
  'repair', 'privacy', 'preflight', 'marks', 'verify-signatures', 'certificate-sign',
  'heading-bookmarks', 'printed-bookmarks', 'bookmark-transfer', 'add-blank-page',
  'review-exchange', 'review', 'ink', 'highlight-text', 'highlight', 'sticky-note',
  'underline', 'strikeout', 'squiggly', 'draw-line', 'draw-arrow', 'shape', 'insert-date',
  'photo-correct', 'design', 'detect-fields', 'form-data', 'form-reset', 'links', 'table',
  'page-tables', 'existing-table', 'view-bookmarks', 'view-thumbnails', 'view-layers', 'reading',
]);

export function pdfEntryAction(hash) {
  const id = hash.startsWith('#tool=') && hash.slice(6);
  if (workspace.has(id)) return id;
}

// Reuse each public workflow if one exists. A single editor command can
// have several destinations. For ambiguous formats, keep the normal search.
const destinations = new Map(Object.entries(toolPages).flatMap(([id, page]) =>
  page.group === 'pdf' && page.action ? [[page.action, id]] : []));
for (const [action, id] of Object.entries({
  'photo-pdf': 'jpg-to-pdf', 'merge-pdf': 'merge-pdf', 'batch-numbering': 'pdf-bates-numbering',
  'recognize-page': 'ocr-pdf', 'copy-text': 'pdf-to-text', select: 'pdf-editor', pages: 'organize-pdf',
})) destinations.set(action, id);
destinations.delete('attachment-add');
destinations.delete('image-export-jpg');
destinations.delete('privacy-metadata');
const ignored = new Set();
const key = text => prepareToolQuery(text, ignored).compact;

export function pdfDirectoryIndex(copy) {
  const exact = new Map();
  const labels = new Map();
  const chinese = copy.site.language === '选择语言';
  for (const action of [...destinations.keys(), ...workspace]) {
    const [zh, en] = pdfToolLabel(action, (...titles) => titles);
    const name = copy.messages?.[en] ?? (chinese ? zh : en);
    labels.set(action, name);
    for (const title of [name, zh, en]) exact.set(key(title), action);
  }
  return query => {
    const action = exact.get(query.compact) ?? pdfWorkspaceIntent(query);
    if (workspace.has(action)) return { id: 'pdf-editor', action, name: labels.get(action) };
    const id = destinations.get(action);
    if (id) return { id };
  };
}
