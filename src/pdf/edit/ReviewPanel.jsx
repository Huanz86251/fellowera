import { previewPrefix } from '../../shared/text-segments.js';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, FileCheck2, Highlighter, MessageSquare, MessagesSquare, Plus, Replace, Search, Trash2 } from 'lucide-react';
import { annotationKey, buildCommentThreads } from '@embedpdf/engine';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Loader, number, Pagination } from '../../shared/ui.jsx';
import { reviewSearchText } from '../review-search.js';
import { usePdfValue } from '../usePdfValue.js';
import { pdfReviewExchangeTitle } from '../tool-catalog.js';
import { AnnotationTextField, RevisionCopyAction } from './Panels.jsx';
import { isReviewNote, linkedAnnotationLocked, protectedAnnotationDeletes, reviewColor, reviewLabel, reviewWritable, textMarkKinds } from './review.js';
import { canDecideReviewProposal, reviewProposal } from './review-proposals.js';
import { replacementCharacterLimit, replacementLineLimit, replacementLines } from './replacement.js';
import { replacementIssue } from './replacement-messages.js';
import { annotationDraftKey } from './annotation-draft-recovery.js';
import { pageKey, samePage } from './session.js';
import { TextMatches, useEditTextSearch } from './text-search.jsx';

const listSize = 20;
const emptyList = [];
const pageTitle = (t, index) => t('第 {page} 页', 'Page {page}', { page: number(index + 1) });
const reviewStatus = { completed: ['已解决', 'Resolved'], accepted: ['已采纳', 'Accepted'], rejected: ['已婉拒', 'Declined'] };
const completed = (thread) => Object.hasOwn(reviewStatus, thread.review.lastChange?.state);
const statusLabel = (thread, t) => t(...reviewStatus[thread.review.lastChange.state]);

// Keep composers with this editor while the user visits another thread or tool.
// A draft can only write back to the same annotation on the same physical page.
export function useReviewSession(doc, revision, pages, active) {
  const [drafts, setDrafts] = useState(() => new Map());
  const [requested, setRequested] = useState(null);
  const input = useRef(null);
  const snapshot = usePdfValue(active || drafts.size ? doc.id + ':review:' + revision : null, () => doc.annotations.list());
  const annotations = snapshot.value?.annotations ?? emptyList;
  const pageIndices = useMemo(() => new Map(pages.map((item) => [pageKey(item.ref), item.index])), [pages]);
  const threads = useMemo(() => buildCommentThreads(annotations)
    .filter((thread) => isReviewNote(thread.root) || thread.replies.length > 0)
    .sort((a, b) => pageIndices.get(pageKey(a.page)) - pageIndices.get(pageKey(b.page))), [annotations, pageIndices]);
  const deletionBlocked = useMemo(() => protectedAnnotationDeletes(annotations), [annotations]);

  const hasDrafts = drafts.size > 0;
  const targets = useMemo(() => {
    const values = new Map();
    if (!hasDrafts) return values;
    for (const thread of threads) {
      const page = pages[pageIndices.get(pageKey(thread.page))];
      if (!page) continue;
      for (const note of [thread.root, ...thread.replies]) {
        const owner = annotationDraftKey(doc, note);
        values.set(owner, values.has(owner) ? null : { page, root: thread.root, note });
      }
    }
    return values;
  }, [hasDrafts, doc, threads, pageIndices, pages]);

  const pending = new Map();
  for (const [key, entry] of drafts) {
    const current = targets.get(entry.owner);
    const target = current && (entry.reply || reviewWritable(current.note)) &&
      draftKey(current.root, current.note, entry.reply) === key ? current : null;
    pending.set(key, { ...entry, key, target });
  }

  function change(key, value, version) {
    setDrafts((previous) => {
      const next = new Map(previous);
      if (value) next.set(key, { ...value, version: Symbol() });
      else if (version) {
        // Saving pending form values can rewrite the PDF and move this reply
        // to a new annotation key while posting. Only clear the submitted draft.
        for (const [currentKey, item] of previous) {
          if (item.version === version) next.delete(currentKey);
        }
      } else next.delete(key);
      return next;
    });
  }

  function draftKey(root, note, reply, source = doc) {
    const owner = annotationDraftKey(source, note);
    // Keep a stale edit separate if the same object has since acquired different contents.
    return JSON.stringify([owner, annotationKey(root.ref), root.nm, note.nm, note.subtype, reply, reply ? null : note.contents]);
  }

  // Carry a reply only when the original root and its physical page survived a verified rewrite.
  async function retainReplies(next, match) {
    const candidates = [];
    for (const [key, entry] of pending) {
      const { target, note } = entry;
      if (!entry.reply || !target || target.root !== target.note || note.ref.page.kind !== 'objectNumber' ||
          JSON.stringify(target.note) !== JSON.stringify(note)) continue;
      candidates.push([key, { document: doc, page: target.page, note }]);
    }
    if (!candidates.length) return;
    const retained = await match(candidates);
    if (!retained.length) return;
    setDrafts((previous) => {
      const updated = new Map(previous);
      for (const { key, note } of retained) {
        const newKey = draftKey(note, note, true, next);
        if (previous.get(key) !== drafts.get(key) || updated.has(newKey)) continue;
        updated.delete(key);
        updated.set(newKey, { ...drafts.get(key), owner: annotationDraftKey(next, note), note });
      }
      return updated;
    });
  }

  function field(root, note, reply = false) {
    const key = draftKey(root, note, reply);
    const entry = pending.get(key);
    return {
      draft: entry?.target ? entry.draft : undefined,
      input: requested === key ? input : undefined,
      changeDraft: (draft) => change(key, draft ? { owner: annotationDraftKey(doc, note), note, draft, reply } : null, entry?.version),
    };
  }

  useLayoutEffect(() => {
    if (!requested || !active || !input.current) return;
    const details = input.current.closest('details');
    if (details) details.open = true;
    input.current.focus();
    setRequested(null);
  }, [active, requested]);

  return { snapshot, threads, pageIndices, deletionBlocked, field, setRequested, retainReplies,
    pending: [...pending.values()].filter((entry) => !entry.reply || entry.draft.trim()),
    discard: (key) => change(key, null) };
}

export function ReviewPanel({ active, session, markStyle, doc, revision, page, pages, mode, busy, error, layout, selection, noteDraft, notePage, selected,
  continueNote, discardNote, changeNoteText, noteInput,
  choose, chooseText, mark, addNote, open, edit, reply, resolve, remove, suggest, previewProposal, declineProposal, reviewCopy,
  downloadRevision, exchange, exchangeTrigger }) {
  const { t, locale, formatNumber } = useLanguage();
  const [term, setTerm] = useState('');
  const [kind, setKind] = useState('');
  const [scope, setScope] = useState('all');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const { snapshot, threads, pageIndices, deletionBlocked } = session;
  if (!active) return null;
  const thread = selected && threads.find(({ root }) => annotationKey(root.ref) === selected);
  const query = reviewSearchText(term, locale);
  const contains = (item) => [item.contents, item.author, item.subject].some((value) => reviewSearchText(value, locale).includes(query));
  const matches = threads.filter((thread) => (!kind || thread.root.subtype === kind) &&
    (scope === 'all' || samePage(thread.page, page.ref)) &&
    (!status || completed(thread) === (status === 'completed')) &&
    (!query || contains(thread.root) || thread.replies.some(contains) ||
      contains(reviewProposal(thread)?.mark ?? {})));
  const start = Math.min(offset, Math.max(0, Math.floor((matches.length - 1) / listSize) * listSize));
  const noteHere = samePage(notePage?.ref, page.ref);
  const composingNote = mode === 'review-note' && (!noteDraft || noteHere);
  return <section className="pdf-tool-section review-panel" aria-label={t('PDF 审阅', 'PDF review')}>
    <h3>{t('审阅', 'Review')}</h3>
    <div className="pdf-button-grid review-tools">
      <Button icon={Highlighter} aria-pressed={mode === 'review-text'} disabled={busy} onClick={() => choose('review-text')}>
        {t('标记原文', 'Mark text')}</Button>
      <Button icon={Plus} aria-label={t('添加便签', 'Add sticky note')} aria-pressed={mode === 'review-note'}
        disabled={busy} onClick={() => choose('review-note')}>{t('加便签', 'Sticky note')}</Button>
    </div>
    {reviewCopy && <Button icon={FileCheck2} disabled={busy} onClick={reviewCopy}>{t('制作审阅副本', 'Create review copy')}</Button>}
    <RevisionCopyAction busy={busy} download={downloadRevision} />
    {exchange && <Button ref={exchangeTrigger} icon={MessagesSquare} disabled={busy} onClick={exchange}>{t(...pdfReviewExchangeTitle)}</Button>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {mode === 'review-text' && <ReviewTextTools initialStyle={markStyle.kind} key={doc.id + ':' + pageKey(page.ref) + ':' + revision + ':' + markStyle.request} doc={doc} page={page} busy={busy}
      layout={layout} selection={selection} chooseText={chooseText} mark={mark} suggest={suggest} />}
    {composingNote && <div className="review-composer">
      <p>{noteDraft ? t('可点页面上的另一处来移动便签。', 'Click another spot to move the note before posting.') :
        t('点击页面，选择便签的位置。', 'Click a spot on the page for your note.')}</p>
      {noteDraft && <>
        <ReviewMessage label={t('便签内容', 'Note text')} action={t('保存便签', 'Save note')} busy={busy} submit={addNote}
          draft={noteDraft.text} changeDraft={changeNoteText} input={noteInput} focus />
        <Button disabled={busy} onClick={discardNote}>{t('丢弃便签', 'Discard note')}</Button>
      </>}
    </div>}
    {noteDraft && !composingNote && <div className="review-composer">
      <p role="status">{notePage ? t('第 {page} 页有未发布的便签。', 'Unposted sticky note on page {page}.',
        { page: formatNumber(notePage.index + 1) }) : t('便签的原始页面已不可用。', 'The original page for this note is unavailable.')}</p>
      {!notePage && noteDraft.text && <label className="field">{t('便签内容', 'Note text')}
        <textarea ref={noteInput} rows={2} value={noteDraft.text} readOnly /></label>}
      {notePage && <Button disabled={busy} onClick={continueNote}>{noteHere ? t('继续编辑', 'Keep editing') :
        t('查看第 {page} 页', 'Go to page {page}', { page: formatNumber(notePage.index + 1) })}</Button>}
      <Button disabled={busy} onClick={discardNote}>{t('丢弃便签', 'Discard note')}</Button>
    </div>}
    {mode !== 'select' && <Button icon={ChevronLeft} disabled={busy} onClick={() => choose('select')}>{t('返回批注', 'Back to comments')}</Button>}
    {thread && <ThreadDetails key={selected} session={session} thread={thread} busy={busy} edit={edit} reply={reply} resolve={resolve} remove={remove}
      deletionBlocked={deletionBlocked}
      previewProposal={previewProposal} declineProposal={declineProposal} />}
    <div className="review-index-header">
      <h4>{t('批注与文字标记', 'Comments and text marks')}</h4>
      <span aria-live="polite">{!snapshot.pending && number(matches.length)}</span>
    </div>
    <label className="field">{t('搜索批注', 'Search comments')}<input type="search" value={term} maxLength={180}
      onChange={(event) => { setTerm(event.target.value); setOffset(0); }} /></label>
    <div className="review-filters">
      <select aria-label={t('批注页码范围', 'Comment page range')} value={scope} onChange={(event) => { setScope(event.target.value); setOffset(0); }}>
        <option value="all">{t('所有页', 'All pages')}</option><option value="page">{t('本页', 'This page')}</option>
      </select>
      <select aria-label={t('批注类型', 'Comment type')} value={kind} onChange={(event) => { setKind(event.target.value); setOffset(0); }}>
        <option value="">{t('所有类型', 'All types')}</option>
        {['text', 'caret', ...textMarkKinds].map((kind) => <option key={kind} value={kind}>{reviewLabel(kind, t)}</option>)}
      </select>
      <select aria-label={t('批注状态', 'Comment status')} value={status} onChange={(event) => { setStatus(event.target.value); setOffset(0); }}>
        <option value="">{t('所有状态', 'All statuses')}</option>
        <option value="open">{t('待处理', 'Open')}</option><option value="completed">{t('已解决', 'Resolved')}</option>
      </select>
    </div>
    {snapshot.pending && <Loader>{t('正在读取批注…', 'Reading comments…')}</Loader>}
    {snapshot.error && <p className="error-text" role="alert">{snapshot.error}</p>}
    {!snapshot.pending && !snapshot.error && !matches.length && <p>{threads.length ?
      t('没有匹配的批注。', 'No comments match.') : t('还没有批注。', 'There are no comments yet.')}</p>}
    <div className="review-index" role="group" aria-label={t('批注列表', 'Comment list')}>
      {matches.slice(start, start + listSize).map((thread) => {
        const { root, replies } = thread;
        const key = annotationKey(root.ref);
        const index = pageIndices.get(pageKey(thread.page));
        if (index == null) return null;
        const label = reviewLabel(root.subtype, t);
        return <button key={key} type="button" aria-pressed={key === selected} disabled={busy}
          onClick={() => open(root, pages[index], reviewProposal(thread)?.mark.rect)}>
          <div><span className="review-color" style={{ '--review-color': root.color ?? reviewColor(root.subtype) }} />
            <strong>{pageTitle(t, index)}</strong><small>{label}</small>{completed(thread) && <Check size={14} aria-label={statusLabel(thread, t)} />}</div>
          {(root.contents || replies.length > 0) && <span>{root.contents || replies[0].contents}</span>}
        </button>;
      })}
    </div>
    {matches.length > listSize && <Pagination total={matches.length} size={listSize} offset={start} onChange={setOffset} countLabel="comments" />}
  </section>;
}

function ReviewTextTools({ initialStyle, doc, page, busy, layout, selection, chooseText, mark, suggest }) {
  const { t } = useLanguage();
  const [find, setFind] = useState('');
  const [kind, setKind] = useState(initialStyle);
  const [color, setColor] = useState(reviewColor(initialStyle));
  const [queryOpen, setQueryOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const { value, pending, error, search, clear } = useEditTextSearch(doc);
  const quote = usePdfValue(selection ? selection.start + ':' + selection.count : null, () => doc.page(page.ref).text.slice(selection));
  const matches = value?.matches.filter((match) => samePage(match.page, page.ref)) ?? emptyList;
  const original = quote.value?.trim();
  const canSuggest = Boolean(suggest && original && original.length <= replacementCharacterLimit &&
    replacementLines(page, selection, { visibleOnly: true }));
  return <div className="review-composer">
    {layout.pending && <Loader>{t('正在定位文字…', 'Locating page text…')}</Loader>}
    {layout.error && <p className="error-text" role="alert">{layout.error}</p>}
    {layout.value && <p>{layout.value.charCount ?
      t('点击一个词，或在原文上拖动。', 'Click a word or drag across the text.') :
      t('本页没有可选原文。你仍可添加便签。', 'This page has no selectable text. You can still add a note.')}</p>}
    {layout.value?.charCount > 0 && <Button icon={Search} aria-expanded={queryOpen} onClick={() => setQueryOpen(!queryOpen)}>
      {t('在本页查找文字', 'Find text on this page')}</Button>}
    {queryOpen && <form className="replace-search" onSubmit={(event) => {
      event.preventDefault(); chooseText(null);
      void search({ text: find.trim(), from: page.ref, limit: { pages: 1, matches: 40 } });
    }}>
      <label className="field">{t('原文关键词', 'Text to find')}<input autoFocus value={find}
        onChange={(event) => { setFind(event.target.value); clear(); }} /></label>
      <button className="button" type="submit" disabled={busy || pending || !find.trim()}>{t('查找', 'Find')}</button>
    </form>}
    {queryOpen && error && <p className="error-text" role="alert">{error}</p>}
    {queryOpen && value && (matches.length ? <TextMatches matches={matches} find={find} pageOf={() => page} pick={chooseText}
      enabled={(match) => match.segments.length > 0} disabled={busy} /> : <p>{t('本页没有找到这段文字。', 'No matching text on this page.')}</p>)}
    <div className="review-mark-style">
      <label className="field">{t('标记样式', 'Mark style')}<select value={kind} onChange={(event) => {
        setKind(event.target.value); setColor(reviewColor(event.target.value));
      }}>
        {textMarkKinds.map((kind) => <option key={kind} value={kind}>{reviewLabel(kind, t)}</option>)}
      </select></label>
      <label className="field">{t('颜色', 'Color')}<input type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>
    </div>
    {quote.value && <blockquote className="review-quote">{quote.value.length > 260 ? previewPrefix(quote.value, 260) + '…' : quote.value}</blockquote>}
    <Button icon={Highlighter} variant="primary" disabled={busy || !selection} onClick={() => mark(kind, color)}>
      {t('应用文字标记', 'Apply text mark')}</Button>
    {suggest && selection && <Button icon={Replace} aria-expanded={composing && canSuggest} disabled={busy || !canSuggest}
      onClick={() => setComposing(!composing)}>{t('建议替换所选文字', 'Suggest a replacement')}</Button>}
    {suggest && selection && original && !canSuggest && <p className="muted">
      {t('请选择同一段中完整可见的横排文字，最多八行。', 'Choose up to eight fully visible horizontal lines in one paragraph.')}</p>}
    {composing && canSuggest && <ReviewMessage key={selection.start + ':' + selection.count} label={t('建议文字', 'Suggested text')}
      action={t('发布建议', 'Post suggestion')} focus busy={busy} original={original}
      submit={(replacement) => suggest(selection, original, replacement)} />}
  </div>;
}

function ThreadDetails({ session, thread, busy, edit, reply, resolve, remove, deletionBlocked, previewProposal, declineProposal }) {
  const { t } = useLanguage();
  const section = useRef(null);
  const [show, setShow] = useState(10);
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const { root, replies } = thread;
  const comment = session.field(root, root);
  const response = session.field(root, root, true);
  const visible = session.pending.reduce((count, entry) => entry.target?.root === root && !entry.reply ?
    Math.max(count, replies.indexOf(entry.target.note) + 1) : count, show);
  async function save(note, value) {
    if (await edit(note, value)) {
      session.field(root, note).changeDraft(null);
      if (note === root) setEditing(false);
    }
  }
  const locked = (item) => deletionBlocked.has(annotationKey(item.ref));
  const linkedLocked = [root, ...replies].some((item) => reviewWritable(item) && locked(item));
  const done = completed(thread);
  const proposal = reviewProposal(thread);
  const decidable = canDecideReviewProposal(proposal);
  useLayoutEffect(() => {
    const pane = section.current.closest('.edit-inspector');
    if (!pane) return;
    const top = section.current.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    if (top < 0 || top > pane.clientHeight - 80) pane.scrollBy(0, top - 8);
  }, []);
  return <section className="review-thread" ref={section} aria-label={t('选中的批注', 'Selected comment')}>
    <div className="review-index-header"><h4>{reviewLabel(root.subtype, t)}</h4>
      {done && <span>{statusLabel(thread, t)}</span>}</div>
    {root.author && <small>{root.author}</small>}
    {proposal ? <div className="review-proposal">
      <div><strong>{t('所选原文', 'Selected original text')}</strong><p>{proposal.original}</p></div>
      <div><strong>{t('建议文字', 'Suggested text')}</strong><p>{proposal.replacement}</p></div>
      {decidable && previewProposal && <Button icon={Replace} variant="primary" disabled={busy}
        onClick={() => previewProposal(proposal)}>{t('预览并采纳', 'Preview and apply')}</Button>}
      {decidable && declineProposal && <Button disabled={busy} onClick={() => declineProposal(proposal)}>
        {t('婉拒建议', 'Decline suggestion')}</Button>}
    </div> : editing || comment.draft ? <><AnnotationTextField note={root} busy={busy} save={save} comment {...comment} />
      <Button disabled={busy} onClick={() => { comment.changeDraft(null); setEditing(false); }}>
        {t('取消编辑', 'Cancel editing')}
      </Button></> :
      <>{root.contents && <p>{root.contents}</p>}
        {reviewWritable(root) && <Button disabled={busy} onClick={() => setEditing(true)}>
          {root.contents ? t('编辑批注', 'Edit comment') : t('写批注', 'Write a comment')}</Button>}</>}
    {replies.slice(0, visible).map((item) => <details className="review-reply" key={annotationKey(item.ref)}>
      <summary>{item.author && <strong>{item.author} · </strong>}{item.contents}</summary>
      {reviewWritable(item) && <><AnnotationTextField note={item} busy={busy} save={save} comment {...session.field(root, item)} />
        <Button disabled={busy || locked(item)} icon={Trash2} onClick={() => remove(item)}>{t('删除回复', 'Delete reply')}</Button></>}
    </details>)}
    {replies.length > visible && <Button onClick={() => setShow(visible + 10)}>{t('显示更多回复', 'Show more replies')}</Button>}
    {replying || response.draft ? <>
      <ReviewMessage label={t('回复内容', 'Reply text')} action={t('发送回复', 'Post reply')} busy={busy} focus={replying}
        {...response} draft={response.draft ?? ''} submit={async (value) => {
          if (await reply(root, value)) { response.changeDraft(null); setReplying(false); }
        }} />
      <Button disabled={busy} onClick={() => { response.changeDraft(null); setReplying(false); }}>
        {t('取消回复', 'Cancel reply')}
      </Button>
    </> : <Button icon={MessageSquare} disabled={busy} onClick={() => setReplying(true)}>{t('回复', 'Reply')}</Button>}
    <div className="pdf-button-grid">
      {!proposal && <Button icon={Check} aria-label={done ? t('重新打开', 'Reopen thread') : t('标为已解决', 'Resolve thread')}
        disabled={busy} onClick={() => resolve(root, done ? 'none' : 'completed')}>
        {done ? t('重新打开', 'Reopen') : t('标为已解决', 'Resolve')}</Button>}
      {reviewWritable(root) && <Button icon={Trash2} aria-label={t('删除批注', 'Delete thread')}
        disabled={busy || locked(root)} onClick={() => remove(root)}>{t('删除', 'Delete')}</Button>}
    </div>
    {linkedLocked && <p className="muted">{t(...linkedAnnotationLocked)}</p>}
  </section>;
}

function ReviewMessage({ label, action, busy, submit, input, focus, original, draft, changeDraft }) {
  const { t } = useLanguage();
  const warningId = useId();
  const [local, setLocal] = useState('');
  const value = draft ?? local;
  // Only suggestions are written into a bounded region of the page.
  const suggestion = original !== undefined;
  const tooLong = suggestion && (value.length > replacementCharacterLimit || value.split('\n').length > replacementLineLimit);
  const message = suggestion ? value.trim() : value;
  const canSubmit = !busy && !tooLong && message.trim() && message !== original;
  return <form className="review-message" onSubmit={(event) => {
    event.preventDefault();
    if (canSubmit) void submit(message);
  }}>
    <label className="field">{label}<textarea ref={input} autoFocus={focus} rows={2} value={value} disabled={busy}
      aria-invalid={tooLong || undefined} aria-describedby={tooLong ? warningId : undefined}
      onChange={(event) => (changeDraft ?? setLocal)(event.target.value)} /></label>
    {tooLong && <p id={warningId} className="error-text" role="alert">
      {replacementIssue(t, 'Choose fewer lines or enter less text for one edit.')}
    </p>}
    <button type="submit" className="button primary" disabled={!canSubmit}>{action}</button>
  </form>;
}
