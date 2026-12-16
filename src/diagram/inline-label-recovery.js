import { readDiagramRecord } from './model.js';
import { firstPageId, validDrawingPageId } from './page-links.js';

const labelRecoveryKey = 'fellowera:drawing-label:';
const maxDraftLength = 8192;
const maxRecordLength = 96_000;

const keyFor = (projectId) => labelRecoveryKey + projectId;
const validSelection = (value, length) => Number.isInteger(value) && value >= 0 && value <= length;

export function readInlineLabelDraft(browser, projectId) {
  try {
    const raw = browser.sessionStorage.getItem(keyFor(projectId));
    if (!raw || raw.length > maxRecordLength) return null;
    const draft = JSON.parse(raw);
    if (draft.version !== 1 || !validDrawingPageId(draft.pageId) || typeof draft.label !== 'string' ||
        draft.label.length > maxDraftLength || !validSelection(draft.start, draft.label.length) ||
        !validSelection(draft.end, draft.label.length) || draft.start > draft.end) return null;
    return draft;
  } catch { return null; }
}

export function resumeInlineLabelDraft(browser, projectId) {
  if (browser.history.state?.drawingLabelProject !== projectId ||
      browser.performance.getEntriesByType('navigation')[0]?.type !== 'reload') return null;
  return readInlineLabelDraft(browser, projectId);
}

export function storeInlineLabelDraft(browser, projectId, draft) {
  if (draft.label.length > maxDraftLength) return false;
  const raw = JSON.stringify({ version: 1, ...draft });
  if (raw.length > maxRecordLength) return false;
  try {
    if (browser.history.state?.drawingLabelProject !== projectId) {
      browser.history.replaceState({ ...browser.history.state, drawingLabelProject: projectId }, '');
    }
    browser.sessionStorage.setItem(keyFor(projectId), raw);
    return true;
  } catch { return false; }
}

export function removeInlineLabelDraft(browser, projectId) {
  try { browser.sessionStorage.removeItem(keyFor(projectId)); }
  catch { /* Access to browser storage can change during editing. */ }
}

// The persisted label is authoritative only after the exact page and expected item are present.
export function inlineLabelResult(draft, drawing) {
  const applied = draft?.applied;
  if (!applied) return false;
  const page = drawing.pages?.find(({ id }) => id === draft.pageId) ??
    (!drawing.pages && draft.pageId === firstPageId ? drawing : null);
  return Boolean(page?.objects.some((item) => item.id === applied.id && item.kind === applied.kind &&
    item.x === applied.x && item.y === applied.y && item.label === draft.label));
}

export function restoreInlineLabel(draft, pageId, objects, editableIds) {
  if (!draft) return null;
  const label = { value: draft.label, start: draft.start, end: draft.end };
  if (draft.pageId === pageId) {
    if (draft.item?.kind === 'text' && draft.item.label === '') {
      try {
        const [item] = readDiagramRecord({ format: 'strata-diagram', version: 1, objects: [draft.item] }).objects;
        return { item, creating: true, label };
      } catch { /* The recovered text is still available to copy. */ }
    }
    const item = objects.find(({ id }) => id === draft.targetId);
    if (item && editableIds.has(item.id) && JSON.stringify(item) === draft.original) return { item, creating: false, label };
  }
  return { item: { id: 0, label: '' }, creating: false, label, detached: true };
}
