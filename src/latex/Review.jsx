import { useId, useMemo, useRef, useState } from 'react';
import { Check, CornerDownRight, MessageSquare, RotateCcw } from 'lucide-react';
import * as Y from 'yjs';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton } from '../shared/ui.jsx';
import { anchorComment, commentLocation, newId, projectMaps, reviewThreadLimit } from './project.js';
import { sourceSpanForLines } from './sourceSyntax.js';
import { liveRoomsEnabled } from './library.js';

export function Review({ dismiss, commentAnchor, ...props }) {
  const { t } = useLanguage();
  const composer = useRef(null);
  return <Dialog wide title={t('审阅批注', 'Review comments')} dismiss={dismiss} initialFocus={commentAnchor ? composer : undefined}
    description={liveRoomsEnabled
      ? t('批注会随审阅 ZIP 或协作会话传递。下载的 PDF 不含这些批注。', 'Comments travel in the review ZIP or collaboration room. They stay out of the downloaded PDF.')
      : t('批注包含在审阅 ZIP 中。', 'The review ZIP includes comments.')}>
    <LocalReview {...props} commentAnchor={commentAnchor} composer={composer} dismiss={dismiss} />
  </Dialog>;
}

// Keep these notes in the owning editor, outside the shared Y.Doc and all
// persistent storage. Moving to source or hiding the review pane unmounts the
// composer, but a different document or author must get a fresh set of notes.
export function useLocalReviewDrafts(doc, author, owner) {
  return useMemo(() => ({ doc, author, owner, notes: new Map(), reply: null }), [doc, author, owner]);
}

function currentDraft(drafts, reply = drafts.notes.has(drafts.reply) ? drafts.reply : null) {
  return { drafts, reply, body: drafts.notes.get(reply)?.body ?? '', origin: drafts.notes.get(null)?.origin };
}

function sourceLine(file, line) {
  const text = file.toString();
  const span = sourceSpanForLines(text, line, line);
  return span && text.slice(span.from, span.to);
}

export function LocalReview({ doc, selection, commentAnchor, composer, author, select, dismiss, drafts }) {
  const { t } = useLanguage();
  const localComposer = useRef(null);
  const input = composer ?? localComposer;
  const contextId = useId();
  const [draft, setDraft] = useState(() => currentDraft(drafts));
  if (draft.drafts !== drafts) setDraft(currentDraft(drafts));
  const { body, reply, origin } = draft;
  const { comments, files, commentReplies } = projectMaps(doc);
  const threads = [...comments];
  const replyingTo = reply && comments.get(reply);
  const repliesByThread = new Map();
  for (const entry of commentReplies.values()) {
    if (!repliesByThread.has(entry.thread)) repliesByThread.set(entry.thread, []);
    repliesByThread.get(entry.thread).push(entry);
  }
  // Follow a moved line, but do not attach the draft to replacement text or
  // a different file selected while the note was parked.
  function currentTarget() {
    const anchor = origin?.anchor ?? commentAnchor;
    const location = anchor ? commentLocation(doc, anchor) : selection;
    const file = location && !location.sourceUnavailable && files.get(location.path);
    if (!(file instanceof Y.Text) || (origin && sourceLine(file, location.line) !== origin.quote)) return null;
    return location;
  }
  const target = currentTarget();
  function changeBody(value) {
    if (!value) drafts.notes.delete(reply);
    else if (reply) drafts.notes.set(reply, { body: value });
    else drafts.notes.set(null, { body: value, origin: origin ?? {
      anchor: commentAnchor ?? anchorComment(doc, target.path, target.line),
      quote: sourceLine(files.get(target.path), target.line),
    } });
    setDraft(currentDraft(drafts, reply));
  }
  function switchComposer(id, discardCurrent = false) {
    if (discardCurrent) drafts.notes.delete(reply);
    drafts.reply = id;
    setDraft(currentDraft(drafts, id));
    requestAnimationFrame(() => input.current?.focus());
  }
  function openSource(id) {
    const item = comments.get(id);
    if (!item) return;
    const location = commentLocation(doc, item);
    if (location.sourceUnavailable) return;
    select(location);
    dismiss();
  }
  function submit(event) {
    event.preventDefault();
    const message = body.trim();
    if (!message || (reply ? commentReplies.size >= 2000 : comments.size >= reviewThreadLimit)) return;
    if (reply) {
      if (!comments.has(reply)) return;
      commentReplies.set(newId(), { thread: reply, author, body: message });
      switchComposer(null, true);
    } else {
      if (!origin || !currentTarget()) return;
      comments.set(newId(), { ...origin.anchor, body: message, author, resolved: false });
      changeBody('');
    }
  }
  return <>
    <div className="latex-comments">
      {threads.map(([id, item]) => {
        const location = commentLocation(doc, item);
        const source = location.path + ':' + location.line;
        const replies = [...(item.replies || []), ...(repliesByThread.get(id) || [])];
        return <article key={id} data-reply-target={reply === id || undefined} className={item.resolved ? 'resolved' : ''}>
          <header>
            {location.sourceUnavailable
              ? <span className="muted">{files.has(location.path) ? t('原批注位置不可用', 'Original comment location unavailable')
                : t('文件不可用', 'File unavailable')} · <bdi>{source}</bdi></span>
              : <button type="button" className="latex-link-button" onClick={() => openSource(id)}><bdi>{source}</bdi></button>}
            <IconButton icon={item.resolved ? RotateCcw : Check} label={item.resolved ? t('重新打开批注', 'Reopen comment') : t('标为已解决', 'Resolve comment')}
              onClick={() => comments.set(id, { ...item, resolved: !item.resolved })} />
          </header>
          <strong dir="auto">{item.author || t('本机作者', 'Local author')}</strong><p dir="auto">{item.body}</p>
          {replies.map((entry, index) => <div key={index} className="latex-reply"><CornerDownRight size={14} /><div><strong dir="auto">{entry.author}</strong><p dir="auto">{entry.body}</p></div></div>)}
          <button type="button" className="latex-link-button" aria-pressed={reply === id} onClick={() => switchComposer(id)}>{t('回复', 'Reply')}</button>
        </article>;
      })}
      {!threads.length && <div className="latex-empty-comments"><MessageSquare size={18} />{t('还没有批注', 'No comments yet')}</div>}
    </div>
    <form className="latex-dialog-form" onSubmit={submit}>
      <label>{reply ? t('回复批注', 'Reply to comment') : target ? target.path + ':' + target.line :
        origin ? t('原批注位置不可用', 'Original comment location unavailable') : t('先选择一行源码', 'Select a source line')}
        {replyingTo && <span className="latex-reply-context" id={contextId}>
          <bdi>{replyingTo.author || t('本机作者', 'Local author')}</bdi>
          <bdi>{replyingTo.body}</bdi>
        </span>}
        <textarea dir="auto" ref={input} rows={2} aria-label={reply ? t('回复批注', 'Reply to comment') : undefined}
          aria-describedby={replyingTo ? contextId : undefined} value={body} maxLength={4000} onChange={(event) => changeBody(event.target.value)}
          placeholder={t('写一条批注…', 'Write a comment…')} disabled={!target && !reply && !origin} /></label>
      <div className="dialog-actions">
        {!reply && origin && <Button type="button" onClick={() => switchComposer(null, true)}>{t('丢弃草稿', 'Discard draft')}</Button>}
        {reply && <Button type="button" onClick={() => switchComposer(null, true)}>{t('取消回复', 'Cancel reply')}</Button>}
        <Button type="submit" variant="primary" disabled={!body.trim() || (!reply && (!target || comments.size >= reviewThreadLimit)) || (reply && (!replyingTo || commentReplies.size >= 2000))}>
          {reply ? t('发送回复', 'Add reply') : t('添加批注', 'Add comment')}</Button>
      </div>
    </form>
  </>;
}
