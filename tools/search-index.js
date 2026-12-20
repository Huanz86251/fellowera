import localized from '../src/app/guides/localized.js';
import { defaultWebLocale } from '../src/app/web-locales.js';

// Index policy for public search only. Never use this to filter navigation,
// generate routes or gate features. The converter directory lives on each home.
const workspaces = new Set(['pdf-editor', 'diagram-editor', 'excel-viewer', 'json-viewer']);

// Publication of the public tool copy (0a8c42f). Guide revisions live with
// each article. Record later changes to the shared workflow separately so
// an English-only copy edit never refreshes every translation.
const initialCopy = '2026-12-16';
const workflowUpdated = {
  home: '2026-12-20',
  'protect-pdf': '2026-12-20',
  'unlock-pdf': '2026-12-20',
  'pdf-to-pdfa': '2026-12-20',
  'office-to-pdf': '2026-12-20',
  'pdf-editor': '2026-12-20',
  'diagram-editor': '2026-12-17',
  'excel-viewer': '2026-12-17',
  'json-viewer': '2026-12-17',
  'json-formatter': '2026-12-17',
  'jsonl-viewer': '2026-12-17',
  'latex-editor': '2026-12-20',
  'latex-word-import': '2026-12-20',
  'latex-zip-to-pdf': '2026-12-17',
  'latex-citations': '2026-12-17',
  'latex-pdf-appendix': '2026-12-17',
  'compress-pdf': '2026-12-17',
  'redact-pdf': '2026-12-17',
  'merge-pdf': '2026-12-17',
  'csv-to-excel': '2026-12-17',
};

export function toolUpdated(id, guide) {
  const shared = workflowUpdated[id || 'home'] ?? initialCopy;
  return guide?.updated > shared ? guide.updated : shared;
}

// All eight reports refer to the same compatibility run (UTC).
export const packageReportUpdated = '2026-12-14';

// Keep established entry points while local guides are being written. Route
// names only. No search queries, traffic logs or runtime analytics dependency.
const additionalLocales = {
  'batch-compress-pdf': ['pt-br', 'vi'],
  'batch-replace-pdf-text': ['zh', 'es-es'],
  'compare-pdf': ['de', 'nl'],
  'compress-pdf': ['ja', 'uk', 'fa'],
  'csv-to-excel': ['vi', 'th', 'he', 'sw', 'ta'],
  'csv-viewer': ['uk', 'ta'],
  'edit-pdf-text': ['es-es', 'es-ar', 'nl', 'he'],
  'excel-to-csv': ['pt-br', 'vi', 'ar', 'it', 'nl'],
  'fill-pdf': ['ru', 'bn'],
  'image-converter': ['ur'],
  'json-schema-generator': ['ar'],
  'jsonl-viewer': ['de'],
  'latex-citations': ['es-es', 'ar', 'de'],
  'latex-pdf-appendix': ['fr', 'de', 'nl'],
  'latex-templates': ['zh-hant', 'pt-br', 'de', 'th', 'uk', 'fa'],
  'merge-pdf': ['ar', 'de', 'it', 'th', 'pl'],
  'ocr-pdf': ['ja'],
  'pdf-to-jpg': ['id', 'pl'],
  'pdf-to-png': ['vi', 'de', 'it', 'ja', 'th', 'nl'],
  'pdf-to-word': ['es-es', 'es-ar', 'ar', 'ja', 'id', 'he'],
  'protect-pdf': ['fr'],
  'search-pdf': ['pt-pt', 'pl'],
  'sign-pdf': ['id'],
};

export function isWorkspaceEntry(id) {
  return !id || workspaces.has(id);
}

// These six guides cover distinct tasks in English. Keep other languages
// available in navigation and site search until their own guides are reviewed.
const englishConverters = new Set([
  'office-to-pdf', 'word-to-pdf', 'excel-to-pdf', 'powerpoint-to-pdf', 'pdf-to-pdfa', 'yaml-json',
]);

export function isIndexableTool(id, language) {
  if (englishConverters.has(id)) return language === defaultWebLocale;
  return isWorkspaceEntry(id) || language === defaultWebLocale ||
    Boolean(localized[language]?.[id] || additionalLocales[id]?.includes(language));
}
