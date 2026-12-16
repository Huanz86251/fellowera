import { annotationKey } from '@embedpdf/engine';
import { pageKey } from './session.js';

const maxDrafts = 16;

// Match the complete source text. Fit is checked when placing or updating the box.
function physicalAnnotation(note) {
  if (note?.subtype !== 'free-text' || note.ref.kind !== 'objectNumber' ||
      note.ref.page.kind !== 'objectNumber' || note.nm?.length > 256) return null;
  return JSON.stringify([pageKey(note.ref.page), annotationKey(note.ref), note.nm, note.contents,
    note.fontFamily, note.fontSize, note.fontColor, note.textAlign]);
}

function boundedDraft(draft) {
  const style = draft?.style;
  if (typeof draft?.value !== 'string' || !style ||
      typeof style.family !== 'string' || style.family.length > 128 || !Number.isFinite(style.size) ||
      !/^#[a-f\d]{6}$/iu.test(style.color) || !['left', 'center', 'right'].includes(style.align)) return null;
  return { value: draft.value, style: { family: style.family, size: style.size, color: style.color, align: style.align } };
}

export function checkpointAnnotationDrafts(entries, document, exclude) {
  const items = [];
  for (const [key, entry] of entries) {
    if (key === exclude) continue;
    if (items.length >= maxDrafts) break;
    const draft = boundedDraft(entry.draft);
    if (!draft) continue;
    const anchor = entry.document === document ? physicalAnnotation(entry.note) : null;
    items.push({ draft, ...(anchor && { anchor, page: pageKey(entry.note.ref.page) }) });
  }
  return { items, complete: items.length === entries.size - Number(entries.has(exclude)) };
}

export async function restoreAnnotationDrafts(items, document, pages, signal) {
  const drafts = new Map();
  const pageReads = new Map();
  const pagesByRef = new Map();
  for (const page of pages) {
    const key = pageKey(page.ref);
    pagesByRef.set(key, pagesByRef.has(key) ? null : page);
  }
  const candidates = Array.isArray(items) ? items.slice(0, maxDrafts) : [];
  for (const [index, item] of candidates.entries()) {
    const draft = boundedDraft(item?.draft);
    if (!draft) continue;
    const page = pagesByRef.get(item.page);
    if (page && typeof item.anchor === 'string') {
      if (!pageReads.has(item.page)) {
        pageReads.set(item.page, await document.page(page.ref).annotations.list().catch(() => null));
        signal.throwIfAborted();
      }
      const matches = pageReads.get(item.page)?.annotations.filter((note) => physicalAnnotation(note) === item.anchor);
      if (matches?.length === 1) {
        const note = matches[0];
        const key = annotationDraftKey(document, note);
        if (!drafts.has(key)) {
          drafts.set(key, { document, page, note, draft });
          continue;
        }
      }
    }
    drafts.set(`recovered-annotation-${index}`, { document: null, draft });
  }
  return drafts;
}

export function annotationDraftKey(document, note) {
  return JSON.stringify([document.id, pageKey(note.ref.page), annotationKey(note.ref)]);
}
