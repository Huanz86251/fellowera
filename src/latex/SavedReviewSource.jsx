import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { readSavedAccountDocument } from './accountSave.js';
import { locateReviewSelection } from './project.js';
import { holdSavedReviewSelection } from './reviewSelection.js';
import { splitsSurrogatePair } from './sourceSyntax.js';

function revealSourceRange(field, before, through) {
  field.focus({ preventScroll: true });
  field.setSelectionRange(before.length, through.length);
  scrollToSource(field, before, true);
  field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function scrollToSource(field, before, center) {
  if (field.scrollHeight <= field.clientHeight && field.scrollWidth <= field.clientWidth) return;
  let rowsBefore = 0;
  for (let i = before.indexOf('\n'); i >= 0; i = before.indexOf('\n', i + 1)) rowsBefore++;
  const style = getComputedStyle(field);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const top = rowsBefore * lineHeight;
  if (center || top < field.scrollTop || top + lineHeight > field.scrollTop + field.clientHeight) {
    field.scrollTop = Math.max(0, top - field.clientHeight / 3);
  }
  if (field.scrollWidth <= field.clientWidth) return;
  const measure = field.ownerDocument.createElement('canvas').getContext('2d');
  if (measure) {
    measure.font = style.fontSize + ' ' + style.fontFamily;
    const tab = Number.parseFloat(style.tabSize) * measure.measureText(' ').width;
    const prefix = before.slice(before.lastIndexOf('\n') + 1);
    let width = 0;
    for (const [index, text] of prefix.split('\t').entries()) {
      if (index && tab) width = (Math.floor(width / tab) + 1) * tab;
      width += measure.measureText(text).width;
    }
    if (center || width < field.scrollLeft || width + 12 > field.scrollLeft + field.clientWidth) {
      field.scrollLeft = Math.max(0, width - field.clientWidth / 4);
    }
  }
}

// Chromium ignores keyboard selection in read-only textareas. Let the browser resolve
// grapheme, word and line boundaries without making the saved manuscript editable.
function moveSourceSelection(event) {
  const field = event.currentTarget;
  if (event.defaultPrevented || isCompositionKey(event) || event.altKey || event.metaKey ||
      field.ownerDocument.activeElement !== field) return false;
  const { key, ctrlKey, shiftKey } = event;
  const { selectionStart, selectionEnd, selectionDirection, value } = field;
  const reverse = selectionDirection === 'backward';
  const head = reverse ? selectionStart : selectionEnd;
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const vertical = !ctrlKey && (key === 'ArrowUp' || key === 'ArrowDown');
  const boundary = key === 'Home' || key === 'End';
  if (!horizontal && !vertical && !boundary) return false;
  const backward = key === 'Home' || key === 'ArrowLeft' || key === 'ArrowUp';
  // Document boundaries and vertical moves beyond the first or last line can
  // otherwise move the document selection outside a read-only control.
  const outside = vertical && (backward
    ? head === 0 || value.lastIndexOf('\n', head - 1) < 0 : value.indexOf('\n', head) < 0);
  if ((boundary && ctrlKey) || outside) {
    const end = backward ? 0 : value.length;
    const anchor = shiftKey ? (reverse ? selectionEnd : selectionStart) : end;
    field.setSelectionRange(Math.min(anchor, end), Math.max(anchor, end), end < anchor ? 'backward' : 'forward');
  } else {
    const selection = field.ownerDocument.getSelection();
    if (!selection?.modify) return false;
    const direction = horizontal ? (backward ? 'left' : 'right') : (backward ? 'backward' : 'forward');
    const unit = horizontal ? (ctrlKey ? 'word' : 'character') : (vertical ? 'line' : 'lineboundary');
    selection.modify(shiftKey ? 'extend' : 'move', direction, unit);
    if (selectionStart === field.selectionStart && selectionEnd === field.selectionEnd) return false;
  }
  event.preventDefault();
  const next = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
  scrollToSource(field, value.slice(0, next), false);
  return true;
}

export default function SavedReviewSource({ project, checkpointOwner, onAccessLost, onSelection, onVersionChanged, stale,
  expanded, onExpandedChange, loadedVersion, summaryRef, target, onTargetHandled }) {
  const { t, formatNumber } = useLanguage();
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [locationProblem, setLocationProblem] = useState(false);
  const [selectionProblem, setSelectionProblem] = useState(false);
  const selectedDocument = useRef(null);
  const sourceField = useRef(null);
  const navigationSelection = useRef(null);
  const { id, revision } = project;

  useEffect(() => {
    if (!open || stale) return;
    function showDocument({ doc, draft }) {
      selectedDocument.current = doc;
      const sources = Object.entries(draft.files).filter(([, text]) => typeof text === 'string');
      setResult({ sources, path: draft.main });
    }
    if (loadedVersion?.project.id === id && loadedVersion.project.revision === revision) {
      showDocument(loadedVersion);
      return () => {
        if (selectedDocument.current === loadedVersion.doc) selectedDocument.current = null;
      };
    }
    const controller = new AbortController();
    const { signal } = controller;
    let savedDocument;
    void readSavedAccountDocument(project, { signal, checkpointOwner }).then(({ doc, draft }) => {
      if (controller.signal.aborted) { doc.destroy(); return; }
      showDocument({ doc, draft });
      savedDocument = doc;
    }, (error) => {
      if (controller.signal.aborted) return;
      const denied = error.code === 'not-authorized' || error.code === 'review-session-changed' || [401, 403, 404].includes(error.status);
      setResult({ error: error.code, denied });
      if (denied || error.code === 'revision-changed') onSelection?.(null);
      if (error.code === 'revision-changed') onVersionChanged?.();
      if (denied) onAccessLost?.();
    });
    return () => {
      controller.abort();
      if (selectedDocument.current === savedDocument) selectedDocument.current = null;
      savedDocument?.destroy();
    };
  }, [open, attempt, project, id, revision, checkpointOwner, onAccessLost, onSelection, onVersionChanged, stale, loadedVersion]);

  useLayoutEffect(() => {
    if (!target || target.revision !== revision || !open || stale) return;
    if (result?.denied || result?.error === 'revision-changed') {
      onTargetHandled(target);
      return;
    }
    const doc = selectedDocument.current;
    if (!result?.sources || !doc || doc.isDestroyed) return;
    const resolved = locateReviewSelection(doc, target.anchor);
    if (!resolved || [resolved.from, resolved.to].some(offset => splitsSurrogatePair(resolved.source, offset) ||
        resolved.source[offset - 1] === '\r' && resolved.source[offset] === '\n')) {
      setLocationProblem(true);
      onTargetHandled(target);
      summaryRef.current?.focus();
      return;
    }
    const { path } = resolved;
    if (result.path !== path) {
      setResult({ ...result, path });
      return;
    }
    const field = sourceField.current;
    if (!field || field.value !== resolved.source.replace(/\r\n?/gu, '\n')) return;
    const before = resolved.source.slice(0, resolved.from).replace(/\r\n?/gu, '\n');
    const through = resolved.source.slice(0, resolved.to).replace(/\r\n?/gu, '\n');
    setSelectionProblem(false);
    onSelection?.(null);
    navigationSelection.current = { path, from: before.length, to: through.length };
    setLocationProblem(false);
    revealSourceRange(field, before, through);
    onTargetHandled(target);
  }, [target, revision, open, stale, result, onTargetHandled, summaryRef, onSelection]);

  const selectSource = useEffectEvent((event) => {
    if (!onSelection || stale) return;
    const { value: source, selectionStart: from, selectionEnd: to } = event.currentTarget;
    const navigation = navigationSelection.current;
    if (navigation && navigation.path === result.path && navigation.from === from && navigation.to === to) return;
    navigationSelection.current = null;
    if (to <= from) {
      setSelectionProblem(false);
      onSelection(null);
      return;
    }
    const context = { doc: selectedDocument.current, projectId: id, checkpointOwner, revision };
    const selection = holdSavedReviewSelection({ path: result.path, source, from, to }, context);
    const confirmed = selection?.confirmed(context);
    selection?.close();
    setSelectionProblem(!confirmed);
    onSelection(confirmed ?? null);
  });

  useLayoutEffect(() => {
    const field = sourceField.current;
    if (!field || !onSelection) return;
    // React can coalesce a user's selection with the identical range just revealed by navigation.
    const navigate = (event) => {
      if (moveSourceSelection(event)) {
        navigationSelection.current = null;
        selectSource(event);
      }
    };
    field.addEventListener('select', selectSource);
    field.addEventListener('keydown', navigate);
    return () => {
      field.removeEventListener('select', selectSource);
      field.removeEventListener('keydown', navigate);
    };
  }, [open, stale, result, onSelection]);

  const changed = result?.error === 'revision-changed';
  const fileLabel = t('源文件', 'Source file');
  return <details className="latex-saved-review-source" open={expanded} onToggle={(event) => {
    const next = event.currentTarget.open;
    if (onExpandedChange) onExpandedChange(next);
    else setLocalOpen(next);
    if (!next) {
      setResult(null);
      setSelectionProblem(false);
      setLocationProblem(false);
      navigationSelection.current = null;
    }
  }}>
    <summary ref={summaryRef}>{t('查看已保存的源码', 'View saved source')}</summary>
    {open && !stale && (!result ? <Loader>{t('正在加载…', 'Loading…')}</Loader> : !result.sources ? <>
      <p role="alert">{changed ? t('保存的版本有变化。请从「在线项目」重新打开项目。',
        'The saved version changed. Reopen the project from Online projects.') :
        t('未能加载已保存的源码。', 'Could not load the saved source.')}</p>
      {!changed && !result.denied && <Button onClick={() => { setResult(null); setAttempt((value) => value + 1); }}>{t('重试', 'Retry')}</Button>}
    </> : <div className="latex-saved-review-source-content">
      <p className="muted">{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(revision) })}</p>
      {locationProblem && <p role="status">{t('原批注位置不可用', 'Original comment location unavailable')}</p>}
      <label>{fileLabel}<select dir="ltr" value={result.path}
        onChange={(event) => {
          navigationSelection.current = null;
          setLocationProblem(false);
          setSelectionProblem(false);
          onSelection?.(null);
          setResult({ ...result, path: event.target.value });
        }}>
        {result.sources.map(([path]) => <option key={path} value={path}>{path}</option>)}
      </select></label>
      <textarea key={result.path} dir="ltr" aria-label={result.path} ref={sourceField} wrap="off" readOnly spellCheck={false} rows={8}
        value={result.sources.find(([path]) => path === result.path)?.[1] ?? ''}
        onClick={({ currentTarget }) => {
          if (currentTarget.selectionStart === currentTarget.selectionEnd) {
            setSelectionProblem(false);
            onSelection?.(null);
          }
        }}
        onPointerDown={onSelection ? (event) => {
          navigationSelection.current = null;
          // A new mouse selection inside a rejected range would otherwise drag the whole range.
          if (selectionProblem && event.button === 0 && event.pointerType === 'mouse' &&
              !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const field = event.currentTarget;
            field.setSelectionRange(field.selectionStart, field.selectionStart);
          }
        } : undefined} />
      {selectionProblem && <p role="status">{t('请选择较短的文字添加批注。', 'Select a shorter passage to add a comment.')}</p>}
    </div>)}
  </details>;
}
