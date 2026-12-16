import { useId, useRef, useState } from 'react';
import { Check, CornerDownRight, MessageSquare, RotateCcw } from 'lucide-react';
import * as Y from 'yjs';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton } from '../shared/ui.jsx';
import { anchorComment, commentLocation, newId, projectMaps, reviewThreadLimit } from './project.js';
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

export function LocalReview({ doc, selection, commentAnchor, composer, author, select, dismiss }) {
  const { t } = useLanguage();
  const localComposer = useRef(null);
  const input = composer ?? localComposer;
  const contextId = useId();
  const parked = useRef(new Map());
  const [body, setBody] = useState('');
  const [reply, setReply] = useState(null);
  const { comments, files, commentReplies } = projectMaps(doc);
  const threads = [...comments];
  const replyingTo = reply && comments.get(reply);
  const repliesByThread = new Map();
  for (const entry of commentReplies.values()) {
    if (!repliesByThread.has(entry.thread)) repliesByThread.set(entry.thread, []);
    repliesByThread.get(entry.thread).push(entry);
  }
  // Unsent text belongs to this open composer only. Never sync it to the
  // document or move it to a different thread when the reply target changes.
  function switchComposer(id, discardCurrent = false) {
    if (id !== reply) {
      if (!discardCurrent && body) parked.current.set(reply, body);
      setBody(parked.current.get(id) ?? '');
      parked.current.delete(id);
      setReply(id);
    }
    requestAnimationFrame(() => input.current?.focus());
  }
  const target = commentAnchor ? commentLocation(doc, commentAnchor) : selection;
  const canAdd = target && !target.sourceUnavailable && files.get(target.path) instanceof Y.Text;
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
    if (!message || (reply ? commentReplies.size >= 2000 : !canAdd || comments.size >= reviewThreadLimit)) return;
    if (reply) {
      if (!replyingTo) return;
      commentReplies.set(newId(), { thread: reply, author, body: message });
      switchComposer(null, true);
    } else {
      if (commentAnchor && commentLocation(doc, commentAnchor).sourceUnavailable) return;
      comments.set(newId(), { ...(commentAnchor ?? anchorComment(doc, target.path, target.line)), body: message, author, resolved: false });
      setBody('');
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
              : <button className="latex-link-button" onClick={() => openSource(id)}><bdi>{source}</bdi></button>}
            <IconButton icon={item.resolved ? RotateCcw : Check} label={item.resolved ? t('重新打开批注', 'Reopen comment') : t('标为已解决', 'Resolve comment')}
              onClick={() => comments.set(id, { ...item, resolved: !item.resolved })} />
          </header>
          <strong dir="auto">{item.author || t('本机作者', 'Local author')}</strong><p dir="auto">{item.body}</p>
          {replies.map((entry, index) => <div key={index} className="latex-reply"><CornerDownRight size={14} /><div><strong dir="auto">{entry.author}</strong><p dir="auto">{entry.body}</p></div></div>)}
          <button className="latex-link-button" aria-pressed={reply === id} onClick={() => switchComposer(id)}>{t('回复', 'Reply')}</button>
        </article>;
      })}
      {!threads.length && <div className="latex-empty-comments"><MessageSquare size={18} />{t('还没有批注', 'No comments yet')}</div>}
    </div>
    <form className="latex-dialog-form" onSubmit={submit}>
      <label>{reply ? t('回复批注', 'Reply to comment') : canAdd ? target.path + ':' + target.line : t('先选择一行源码', 'Select a source line')}
        {replyingTo && <span className="latex-reply-context" id={contextId}>
          <bdi>{replyingTo.author || t('本机作者', 'Local author')}</bdi>
          <bdi>{replyingTo.body}</bdi>
        </span>}
        <textarea dir="auto" ref={input} rows={2} aria-label={reply ? t('回复批注', 'Reply to comment') : undefined}
          aria-describedby={replyingTo ? contextId : undefined} value={body} maxLength={4000} onChange={(event) => setBody(event.target.value)}
          placeholder={t('写一条批注…', 'Write a comment…')} disabled={!canAdd && !reply} /></label>
      <div className="dialog-actions">
        {reply && <Button type="button" onClick={() => switchComposer(null, true)}>{t('取消回复', 'Cancel reply')}</Button>}
        <Button type="submit" variant="primary" disabled={!body.trim() || (!reply && (!canAdd || comments.size >= reviewThreadLimit)) || (reply && (!replyingTo || commentReplies.size >= 2000))}>
          {reply ? t('发送回复', 'Add reply') : t('添加批注', 'Add comment')}</Button>
      </div>
    </form>
  </>;
}
