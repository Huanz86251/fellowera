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
  'image-export': 'pdf-to-jpg', 'save-local-file': 'pdf-editor',
  'recognize-page': 'ocr-pdf', 'copy-text': 'pdf-to-text', select: 'pdf-editor', pages: 'organize-pdf',
})) destinations.set(action, id);
// These commands need a user gesture or an existing document state. Offer
// the reader where the controls live without putting a command in the URL.
for (const action of ['print', 'download', 'share', 'view-pages', 'previous-view', 'next-view',
  'expand-reading-space', 'exit-reading-space']) destinations.set(action, 'pdf-viewer');
destinations.delete('attachment-add');
destinations.delete('image-export-jpg');
destinations.delete('privacy-metadata');
const ignored = new Set();
const key = text => prepareToolQuery(text, ignored).compact;

export function pdfDirectoryIndex(copy) {
  const exact = new Map();
  for (const [action, phrases] of Object.entries({
    print: 'print|pdf print|print a PDF|print PDF file|print PDF online|print preview|打印|PDF 打印|列印 PDF|PDF 列印|PDF 印刷|PDF を印刷|PDF drucken|imprimir PDF|imprimer PDF|stampa PDF|PDF afdrukken|طباعة PDF',
    download: 'PDF download|save PDF|download a PDF|PDF 下载|下载 PDF 文件',
    share: 'PDF share|share a PDF|send PDF|PDF 分享',
    'save-local-file': 'save PDF as|save as PDF|save PDF to file',
    'view-pages': 'preview PDF|PDF preview',
    review: 'review PDF|PDF review|review and comment PDF|PDF review and comment|comment on PDF|comment PDF|PDF comments',
    'review-copy': 'review copy|PDF review copy|create PDF review copy|create review copy PDF|审阅副本',
  })) for (const term of phrases.split('|')) exact.set(key(term), action);
  const labels = new Map();
  const chinese = copy.site.language === '选择语言';
  for (const action of [...destinations.keys(), ...workspace]) {
    const [zh, en] = pdfToolLabel(action, (...titles) => titles);
    const name = copy.messages?.[en] ?? (chinese ? zh : en);
    labels.set(action, name);
    for (const title of [name, zh, en]) exact.set(key(title), action);
  }
  return (query, exactOnly = false) => {
    const action = exact.get(query.compact) ?? (exactOnly ? undefined : pdfWorkspaceIntent(query));
    if (workspace.has(action)) return { id: 'pdf-editor', action, name: labels.get(action) };
    const id = destinations.get(action);
    if (id) return { id };
  };
}
