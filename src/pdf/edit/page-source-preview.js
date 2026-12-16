import { AnnotationMode } from 'pdfjs-dist';
import { sourceBookmarks } from '../bookmarks.js';
import { comparisonScale } from '../comparison-preview.js';
import { pagePng } from '../engine.js';
import { cancellable, startEditor } from './session.js';

export const pageImportFileLimit = 64 * 1024 * 1024;

export async function renderImportPage(reader, index, width, signal, artworkOnly = false, optionalContent) {
  const page = await reader.page(index + 1);
  const canvas = document.createElement('canvas');
  const view = page.getViewport({ scale: 1 });
  const scale = comparisonScale(view, width * Math.min(2, window.devicePixelRatio || 1));
  try {
    return { blob: await pagePng(page, canvas, scale, signal, undefined, undefined, optionalContent, undefined,
      artworkOnly ? AnnotationMode.DISABLE : undefined) };
  }
  finally { canvas.width = canvas.height = 0; page.cleanup(); }
}

export async function readPageImportBookmarks(file, reader, signal, options) {
  const preview = await reader.outline().catch(() => null);
  if (preview?.length === 0) return { items: [], incomplete: false };
  const editor = await startEditor(file, { signal });
  try {
    const { pages } = await cancellable(editor.document.pages.list(), signal);
    const outline = await cancellable(editor.document.outline.get(), signal);
    return { items: sourceBookmarks(outline.items, pages, options), incomplete: outline.incomplete || outline.items.length < (preview?.length ?? 0) };
  } finally { await editor.close(); }
}
