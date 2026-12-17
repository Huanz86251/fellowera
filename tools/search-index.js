import localized from '../src/app/guides/localized.js';
import { defaultWebLocale } from '../src/app/web-locales.js';

// Index policy for public search only. Never use this to filter navigation,
// generate routes or gate features. The converter directory lives on each home.
const workspaces = new Set(['pdf-editor', 'diagram-editor', 'excel-viewer', 'json-viewer']);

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

export function isIndexableTool(id, language) {
  return isWorkspaceEntry(id) || language === defaultWebLocale ||
    Boolean(localized[language]?.[id] || additionalLocales[id]?.includes(language));
}
