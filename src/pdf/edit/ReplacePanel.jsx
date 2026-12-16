import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Replace, Search } from 'lucide-react';
import { sliceText } from '@embedpdf/engine-core';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, Segmented, scrollItemIntoView, useFocusRequest } from '../../shared/ui.jsx';
import { cleanScriptSpacing } from '../script-spacing.js';
import { unsupportedPdfGlyphs } from '../pdf-script-fonts.js';
import { usePdfValue } from '../usePdfValue.js';
import { linkDialogDescription } from './dialog-description.js';
import { batchReplaceTitle } from '../tool-catalog.js';
import { warmReplacementProcessor } from './replacement-preview.js';
import { ReplacementFailure } from './ReplacementFailure.jsx';
import { paragraphWording } from './paragraph-selection.js';
import { cancellable, pageKey, samePage } from './session.js';
import { matchingOriginalRanges } from './review-proposals.js';
import { replacementLines } from './replacement.js';
import { TextMatches, useEditTextSearch } from './text-search.jsx';

const draftsPerPage = 12;
const layoutDefaults = { alignment: 'source', width: 100 };

function sourceContext(snapshot, selection) {
  const start = Math.max(0, selection.start - 24);
  const end = Math.min(snapshot.charCount, selection.start + selection.count + 24);
  return sliceText(snapshot, { start, count: end - start });
}

function rangeKey(page, selection) {
  return pageKey(page.ref) + ':selection:' + (selection.ranges ?? [selection]).map(({ start, count }) => start + ':' + count).join(',');
}

// Only the confirmed selection was written. Keep edits on untouched pages and
// resolve the others against a single fresh text layout of the edited page.
export async function remainingTextDrafts({ drafts, key }, doc, pages, signal) {
  const confirmed = drafts.get(key);
  const pending = new Map();
  let pageText;
  for (const [priorKey, item] of drafts) {
    if (priorKey === key || !item.changed) continue;
    if (pages && !item.detached && item.index !== confirmed.index) {
      pending.set(priorKey, item);
      continue;
    }
    const { selection } = item;
    const applied = confirmed.selection;
    if (pages && !item.detached && !item.paragraphMode && !confirmed.paragraphMode && !selection.ranges && !applied.ranges &&
        (selection.start + selection.count <= applied.start || applied.start + applied.count <= selection.start)) {
      try {
        const page = pages[item.index];
        const { text } = doc.page(page.ref);
        pageText ??= Promise.all([cancellable(text.layout(), signal), cancellable(text.get(), signal)]);
        const [layout, snapshot] = await pageText;
        const matches = matchingOriginalRanges(layout, snapshot, selection.count, item.old, selection.segments.map(({ quad }) => quad));
        if (matches.length === 1 && replacementLines(page, matches[0])) {
          const range = matches[0];
          const nextKey = rangeKey(page, range);
          if (!pending.has(nextKey)) {
            pending.set(nextKey, { ...item, selection: range, charCount: snapshot.charCount, context: sourceContext(snapshot, range) });
            continue;
          }
        }
      } catch {
        // A failed lookup must not roll back the confirmed edit or reuse a stale offset.
        signal.throwIfAborted();
      }
    }
    pending.set('detached:' + pending.size, { ...item, detached: true, selection: null });
  }
  return pending;
}

// Keep typed values across a verified form fill, but always restart the search,
// text snapshot and preview worker when the underlying PDF revision changes.
export function ReplacePanel({ revision, pending, initialDrafts, delivery, ...props }) {
  const [drafts, setDrafts] = useState(() => initialDrafts ?? new Map());
  // A page of reminders is bounded, but typing at a new location must never evict an earlier edit.
  const changes = useMemo(() => [...drafts].filter(([, item]) => item.changed).reverse(), [drafts]);
  const hasChanges = changes.length > 0;
  useLayoutEffect(() => pending(hasChanges), [pending, hasChanges]);
  return <>
    <ReplacementSelection key={revision} {...props} drafts={drafts} setDrafts={setDrafts} changes={changes} />
    {delivery && <PendingTextDelivery delivery={delivery} changes={changes} pages={props.pages}
      canResume={props.canResume} setParagraphMode={props.setParagraphMode} seen={props.seen} />}
  </>;
}

// This reminder never applies a replacement. Resume its exact selection for normal review.
function PendingTextDelivery({ delivery, changes, pages, canResume, seen, setParagraphMode }) {
  const { t, formatNumber } = useLanguage();
  const [first, focusFirst] = useFocusRequest();
  const [offset, setOffset] = useState(0);
  const descriptionId = useId();
  const leave = delivery.destination === 'read';
  const file = delivery.destination === 'file';
  const download = delivery.destination === 'download';
  const label = leave ? t('返回阅读', 'Back to reading') : file ? t('将 PDF 保存到文件', 'Save PDF to a file') : download ? t('下载 PDF', 'Download PDF') : delivery.label;
  return <Dialog title={t('原文修改待确认', 'Text edit pending')}
    description={<span ref={linkDialogDescription} id={descriptionId}>{label}</span>}
    dismiss={delivery.dismiss} initialFocus={first}>
    {changes.length > draftsPerPage && <Pagination offset={offset} total={changes.length} size={draftsPerPage}
      onChange={(start) => { setOffset(start); focusFirst(); }} />}
    {changes.slice(offset, offset + draftsPerPage).map(([key, item], index) => {
      const target = !item.detached && canResume && pages[item.index];
      const pageLabel = t('第 {page} 页', 'Page {page}', { page: formatNumber(item.index + 1) });
      return <div className="pdf-form-field" key={key}>
        <strong>{pageLabel}</strong>
        <p>{t('原文', 'Original text')} · <bdi dir="auto">{item.old.slice(0, 90)}{item.old.length > 90 && '…'}</bdi></p>
        <label className="field">{t('替换后的文字', 'Replacement text')}
          <textarea ref={!target && index === 0 ? first : undefined} dir="auto" rows={2} readOnly value={item.text} /></label>
        {target ? <Button ref={index === 0 ? first : undefined} variant={index === 0 ? 'primary' : undefined} onClick={() => {
          delivery.dismiss();
          setParagraphMode(item.paragraphMode);
          seen(target, { ...item.selection, fromToolbar: true });
        }}>{t('继续修改原文', 'Resume text edit')}{changes.length > 1 && ' · ' + pageLabel}</Button> :
          <p>{t('所选文字已改变。请重新选择。', 'The text selection changed. Select it again.')}</p>}
      </div>;
    })}
    <div className="dialog-actions">
      <Button onClick={delivery.proceed} variant={leave ? 'danger' : undefined}>{leave ?
        t('丢弃改动', 'Discard changes') + ' · ' + label : file ? t('保存不含这些改动的 PDF', 'Save without these changes') :
        download ? t('下载不含这些改动的 PDF', 'Download without these changes') :
        t('不含这些改动，继续', 'Continue without these changes')}</Button>
    </div>
  </Dialog>;
}

function ReplacementSelection({ active, doc, pages, page, busy, layout, selection, paragraph, paragraphMode, setParagraphMode,
  seen, replace, addText, openBatch, batchTrigger, findInput, previewForSave, drafts, setDrafts, canResume, changes }) {
  const { t, direction, locale, formatNumber } = useLanguage();
  const [find, setFind] = useState('');
  const [paragraphInput, focusParagraphInput] = useFocusRequest();
  const { value: result, pending: searching, error, clear, search } = useEditTextSearch(doc);
  const lines = active && (paragraphMode ? paragraph?.lines : replacementLines(page, selection));
  const selectionKey = !lines ? null : paragraphMode ?
    pageKey(page.ref) + ':' + lines.map(({ range }) => range.start + ':' + range.count).join(',') : rangeKey(page, selection);
  const snapshot = usePdfValue(selectionKey ? pageKey(page.ref) : null, () => doc.page(page.ref).text.get());
  const wording = paragraphMode && snapshot.value && lines ? paragraphWording(snapshot.value, layout.value, lines) : null;
  const logicalMatch = selection?.ranges && selection.snippet?.match;
  const old = wording?.old ?? (snapshot.value && lines ? logicalMatch || sliceText(snapshot.value, selection).trim() : '');
  useEffect(() => {
    if (!active && searching) clear();
  }, [active, searching, clear]);
  useEffect(() => {
    if (active && paragraphMode && old && window.matchMedia('(min-width: 721px) and (pointer: fine)').matches) focusParagraphInput();
  }, [active, paragraphMode, selectionKey, old, focusParagraphInput]);
  const replacementInput = useRef(null);
  const transferred = active && !paragraphMode && selection?.fromToolbar;
  useLayoutEffect(() => {
    const input = replacementInput.current;
    if (!transferred || !old || !input) return;
    const panel = input.closest('.edit-inspector');
    if (panel) scrollItemIntoView(panel, input.closest('form'));
    if (window.matchMedia('(min-width: 721px) and (pointer: fine)').matches &&
        !document.activeElement?.matches('input, textarea, [contenteditable=true]')) {
      input.focus({ preventScroll: true });
      if (input.value === old) input.select();
    }
  }, [transferred, selectionKey, old]);
  const processor = useRef(null);
  const preparing = Boolean(active && old);
  useEffect(() => {
    if (!preparing) return;
    const pending = warmReplacementProcessor();
    processor.current = pending;
    return () => {
      pending?.close();
      processor.current = null;
    };
  }, [doc, preparing]);
  const initial = wording?.draft ?? (old ? logicalMatch || cleanScriptSpacing(snapshot.value, layout.value, selection).trim() : '');
  const cached = drafts.get(selectionKey);
  const draft = cached && old && old === cached.old && initial === cached.initial &&
    snapshot.value.charCount === cached.charCount && sourceContext(snapshot.value, selection) === cached.context ? cached : null;
  const replacement = draft?.text ?? initial;
  const settings = draft?.settings ?? layoutDefaults;
  const changed = draft?.changed;
  const missing = changed ? unsupportedPdfGlyphs(replacement).filter((char) => !initial.includes(char)) : [];

  // A direct preview accounts for a single visible draft. List all changes if any would be omitted.
  useImperativeHandle(previewForSave, () => changes.length === 1 && active && old && changed && !missing.length && !busy ? review : null);
  const waiting = changes.find(([key]) => key !== selectionKey);
  const discard = (key) => setDrafts(prior => {
    const next = new Map(prior);
    next.delete(key);
    return next;
  });
  const parked = waiting?.[1];
  const pendingTitle = parked && t('原文修改待确认', 'Text edit pending') + ' · ' + t('第 {page} 页', 'Page {page}', { page: formatNumber(parked.index + 1) });
  const resume = parked?.detached ? <section className="pdf-tool-section">
    <p role="status">{t('所选文字已改变。请重新选择。', 'The text selection changed. Select it again.')}</p>
    <p>{t('原文', 'Original text')} · <bdi dir="auto">{parked.old.slice(0, 90)}{parked.old.length > 90 && '…'}</bdi></p>
    <label className="field">{pendingTitle}
      <textarea readOnly rows={2} dir="auto" value={parked.text} />
    </label>
    <Button disabled={busy} onClick={() => discard(waiting[0])}>{t('丢弃改动', 'Discard changes')}</Button>
  </section> : parked && <section className="pdf-tool-section">
    <p role="status">{pendingTitle} · <bdi dir="auto">{parked.old.slice(0, 38)}</bdi> → <bdi dir="auto">{parked.text.slice(0, 38)}</bdi></p>
    <Button icon={Replace} disabled={busy || !canResume} onClick={() => {
      setParagraphMode(parked.paragraphMode);
      seen(pages[parked.index], { ...parked.selection, fromToolbar: true });
    }}>{t('继续修改原文', 'Resume text edit')}</Button>
    <Button disabled={busy} onClick={() => discard(waiting[0])}>{t('丢弃改动', 'Discard changes')}</Button>
  </section>;
  if (!active) return resume || null;
  const unavailable = t('请选择同一段内最多八行的横排文字。', 'Choose up to eight horizontal lines in a single paragraph.');
  const canPick = (match, entry) => Boolean(entry && replacementLines(entry, match, { paragraph: paragraphMode }));
  const pageOf = (match) => pages.find((entry) => samePage(entry.ref, match.page));
  const unsupported = result?.matches.some(match => !canPick(match, pageOf(match)));
  const widthLabel = new Intl.NumberFormat(locale, { style: 'percent' }).format(settings.width / 100);

  function updateDraft(update) {
    setDrafts((prior) => {
      const next = new Map(prior);
      next.delete(selectionKey);
      const value = { text: replacement, settings, ...update };
      const reflow = paragraphMode && (value.settings.alignment !== layoutDefaults.alignment || value.settings.width !== layoutDefaults.width);
      if (value.text !== initial || reflow) {
        next.set(selectionKey, { ...value, old, initial, selection, paragraphMode, index: page.index,
          changed: value.text.trim() !== initial || reflow, charCount: snapshot.value.charCount, context: sourceContext(snapshot.value, selection) });
      }
      return next;
    });
  }
  function review(saveTo) {
    replace({ index: page.index, unit: page.userUnit, start: selection.start, count: selection.count,
      charCount: snapshot.value.charCount, lines, old, replacement, protectDetachedAccents: true,
      ...(!paragraphMode && selection.ranges && { ranges: selection.ranges }),
      ...(!paragraphMode && old !== initial && { rawOld: old, old: initial }),
      ...(paragraphMode && { paragraph: settings }) }, processor.current?.take, saveTo,
      drafts.size > 1 ? { drafts, key: selectionKey } : undefined, () => discard(selectionKey));
  }
  function preview(event) {
    event.preventDefault();
    if (!busy && changed && !missing.length) review();
  }
  function findBatch(continuation = false) {
    seen(null);
    void search({ text: find.trim(), matchDiacritics: true, from: page.ref, cursor: continuation ? result.nextCursor : undefined,
      limit: { pages: 160, matches: 28 } });
  }
  const entry = old && <form className="replacement-entry" onSubmit={preview}>
    <label className="field">{paragraphMode ? t('段落文字', 'Paragraph text') : t('替换后的文字', 'Replacement text')}
      <textarea dir="auto" rows={Math.min(6, Math.max(paragraphMode ? 4 : 2, lines.length + 1))}
        ref={paragraphMode ? paragraphInput : replacementInput}
        value={replacement} onChange={(event) => updateDraft({ text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) preview(event);
        }} /></label>
    {paragraphMode && <div className="paragraph-layout">
      <label className="field">{t('对齐', 'Alignment')}
        <select value={settings.alignment} onChange={(event) => updateDraft({ settings: { ...settings, alignment: event.target.value } })}>
          <option value="source">{t('沿用原文', 'Match original')}</option>
          <option value="left">{t('左对齐', 'Left')}</option>
          <option value="center">{t('居中', 'Center')}</option>
          <option value="right">{t('右对齐', 'Right')}</option>
        </select></label>
      <label className="field"><span>{t('原段落宽度', 'Original paragraph width')} <output><bdi>{widthLabel}</bdi></output></span>
        <input type="range" min="55" max="100" step="5" value={settings.width} aria-label={t('原段落宽度', 'Original paragraph width')}
          onChange={(event) => updateDraft({ settings: { ...settings, width: Number(event.target.value) } })} /></label>
    </div>}
    {missing.length > 0 && <p className="error-text" role="status">
      {t('当前 PDF 字体无法显示「{characters}」。', 'The PDF font cannot draw “{characters}”.', { characters: missing.slice(0, 8).join(' ') })}
    </p>}
    <Button type="submit" icon={Replace} variant="primary" disabled={busy || !changed || Boolean(missing.length)}>
      {replacement.trim() ? paragraphMode ? t('预览段落', 'Preview paragraph') : t('替换这一处', 'Replace this match') :
        t('预览删除', 'Preview text removal')}
    </Button>
  </form>;
  return <section className="pdf-tool-section replace-panel" dir={direction} aria-label={t('替换页面上的文字', 'Replace text on the page')}>
    <h3>{t('替换原有文字', 'Replace existing text')}</h3>
    {resume}
    {openBatch && <Button ref={batchTrigger} disabled={busy} onClick={openBatch}>{t(...batchReplaceTitle)}</Button>}
    <div className="replace-modes"><Segmented label={t('文字选择方式', 'Text selection mode')}
      value={paragraphMode ? 'paragraph' : 'selection'} onChange={(mode) => {
        if ((mode === 'paragraph') !== paragraphMode) setParagraphMode(mode === 'paragraph');
      }} items={[
        { id: 'selection', label: t('选中文字', 'Text selection'), disabled: busy },
        { id: 'paragraph', label: t('整段编辑', 'Whole paragraph'), disabled: busy },
      ]} /></div>
    {layout.pending ? <Loader>{t('正在读取本页文字…', 'Reading text on this page…')}</Loader> :
      <p>{layout.value?.charCount ? paragraphMode ?
        t('点选或搜索正文。拖动可指定起止行。新内容在本栏使用原字号换行。',
          'Select or find a paragraph. Drag to choose its first and last lines. New wording wraps in the column at the original size.') :
        t('点正文选中一行，或拖动选择同一段中的多行。也可以按文字查找。',
          'Click a line, drag across lines in one paragraph, or find the text you want to change.') :
        t('本页没有可选正文。可以查找其他页。', 'This page has no selectable text. You can search the other pages.')}</p>}
    {(paragraphMode || transferred) && entry}
    <form className="replace-search" onSubmit={(event) => { event.preventDefault(); findBatch(); }}>
      <label className="field">{t('查找原有文字', 'Find original text')}
        <input ref={findInput} dir="auto" value={find} disabled={busy} onChange={(event) => {
          clear(); setFind(event.target.value); seen(null);
        }} /></label>
      <button type="submit" className="button" disabled={!find.trim() || searching || busy}><Search size={15} />{t('查找', 'Find')}</button>
    </form>
    {searching && <Loader>{t('正在查找匹配…', 'Finding text…')}</Loader>}
    <ReplacementFailure error={error || snapshot.error || layout.error} />
    {result && <>
      <p>{result.matches.length ? t('选择要替换的一处。', 'Choose one match to replace.') :
        t('这一批页面没有匹配。', 'This group of pages had no matches.')}</p>
      <TextMatches matches={result.matches} find={find.trim()} pageOf={pageOf}
        pick={(match, entry) => seen(entry, match)}
        enabled={canPick} unavailableTitle={unavailable} disabled={busy} />
      {result.nextCursor && <Button disabled={busy || searching} onClick={() => findBatch(true)}>{t('继续查找', 'Continue search')}</Button>}
    </>}
    {(unsupported || selection && !lines && !layout.pending) && <>
      <p role="status" className="muted">{paragraphMode ?
      t('无法确认段落边界。请点选同一栏中的一句，或用「选中文字」修改局部。',
        'Choose a line in the paragraph, or use Text selection for a smaller edit.') :
      unavailable}</p>
      {addText && <Button disabled={busy} onClick={addText}>{t('加文字', 'Add text')}</Button>}
    </>}
    {!paragraphMode && !transferred && entry}
  </section>;
}
