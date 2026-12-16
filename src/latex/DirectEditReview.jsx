import { Check, ChevronLeft, ChevronRight, Undo2, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton } from '../shared/ui.jsx';
import { sourcePoint } from './authoring.js';
import { directEditDisplayRange } from './directEditAnchor.js';
import { currentReviewPath } from './project.js';
import { sourceReviewAttribution } from './reviewIdentity.js';
import './direct-edit-review.css';

export function directEditMarks(changes, t) {
  return changes.filter(change => !change.conflict).map(change => ({
    id: change.id, direct: change, attribution: sourceReviewAttribution(change.actor, null, t),
    anchor: { ...change.anchor, path: change.path, quote: change.after },
  }));
}

export function DirectEditCard({ change, doc, feed, select, close, sources, navigation }) {
  const { t, formatNumber } = useLanguage();
  const [error, setError] = useState(null);
  const card = useRef(null);
  const match = !change.conflict && directEditDisplayRange(doc, change, sources);
  const path = match?.path ?? currentReviewPath(doc, { ...change.anchor, path: change.path }) ?? change.path;
  const who = sourceReviewAttribution(change.actor, null, t);
  const location = match && sourcePoint(match.source, match.from);
  const issue = error?.change === change && error.code;
  const conflict = !match || issue === 'direct-edit-conflict';
  function goToEdit() {
    const target = directEditDisplayRange(doc, change);
    if (!target) return;
    select({ ...sourcePoint(target.source, target.from), path: target.path,
      reviewedAnchor: { path: target.path, quote: change.after, direct: change } });
  }
  async function decide(decision) {
    if (decision === 'reject' && !directEditDisplayRange(doc, change)) {
      setError({ change, code: 'direct-edit-conflict' });
      return;
    }
    setError(null);
    try {
      await feed.decide(change.id, decision);
      // The reader may already have moved to a second edit while the save was in flight.
      if (card.current && close) close(card.current.parentElement.contains(document.activeElement));
    } catch (problem) {
      if (problem.name !== 'AbortError') setError({ change, code: problem.code || 'unconfirmed' });
    }
  }
  return <article ref={card} className="latex-direct-edit" data-direct-edit={change.id}>
    <header>
      <strong style={{ '--review-tint': who.color }}><bdi>{who.label}</bdi></strong>
      {close && <IconButton icon={X} label={t('关闭', 'Close')} onClick={() => close(true)} />}
    </header>
    <div className="latex-direct-location">
      <bdi>{path}{location && ':' + formatNumber(location.line)}</bdi>
      {navigation}
      {select && location && <button type="button" className="latex-link-button" onClick={goToEdit}>
        {t('打开源码选区', 'Open source selection')}</button>}
    </div>
    <div className="latex-direct-diff" tabIndex={0}>
      {change.before && <del dir="auto" aria-label={t('修改前', 'Before edit')}>{change.before}</del>}
      {change.after && <ins dir="auto" aria-label={t('修改后', 'After edit')}>{change.after}</ins>}
    </div>
    {conflict ? <span role="status">{t('这一段已被改动。请对照当前正文后再决定。', 'This passage has changed. Compare it with the current text before deciding.')}</span>
      : <span className="muted">{t('这处修改已写入正文。', 'This edit is already in your manuscript.')}</span>}
    <div className="latex-inline-actions">
      <Button icon={Check} variant="primary" disabled={Boolean(feed.pending)} onClick={() => decide('keep')}>
        {t('保留修改', 'Keep edit')}</Button>
      <Button icon={Undo2} disabled={conflict || Boolean(feed.pending)} onClick={() => decide('reject')}>
        {t('撤回修改', 'Undo edit')}</Button>
    </div>
    {issue && issue !== 'direct-edit-conflict' && <span role="alert">{t('未能确认你的决定，请重试。', 'Could not confirm your decision. Try again.')}</span>}
  </article>;
}

export function DirectEditList({ feed, doc, select }) {
  const { t, formatNumber } = useLanguage();
  const [limit, setLimit] = useState(6);
  const sources = new Map();
  if (!feed.changes.length && !feed.error) return null;
  return <section className="latex-direct-list" aria-label={t('AI 改稿', 'AI edits')}>
    <strong>{t('AI 改稿', 'AI edits')} · {formatNumber(feed.changes.length)}</strong>
    {feed.error && !feed.changes.length && <div role="alert">{t('无法加载 AI 修改。', 'Could not load AI edits.')}
      <Button onClick={feed.refresh}>{t('重试', 'Retry')}</Button></div>}
    {feed.changes.slice(0, limit).map(change =>
      <DirectEditCard key={change.id} change={change} doc={doc} sources={sources} feed={feed} select={select} />)}
    {feed.changes.length > limit && <Button onClick={() => setLimit(n => n + 6)}>{t('显示更多改动', 'Show more changes')}</Button>}
  </section>;
}

// The popover is a sibling of the editor. It never inserts an action or a
// rejected passage into CodeMirror's editable DOM or the shared Y.Text.
export function DirectEditPopup({ rect, close, nearby, choose, change, feed, doc }) {
  const { t, formatNumber } = useLanguage();
  const ids = nearby?.filter(id => feed.changes.some(entry => entry.id === id));
  const at = ids?.indexOf(change.id);
  const navigation = ids?.length > 1 && at >= 0 && <span className="latex-direct-steps">
    <IconButton icon={ChevronLeft} label={t('上一处改动', 'Previous change')}
      onClick={() => choose(ids[(at + ids.length - 1) % ids.length])} />
    <bdi>{formatNumber(at + 1)} / {formatNumber(ids.length)}</bdi>
    <IconButton icon={ChevronRight} label={t('下一处改动', 'Next change')}
      onClick={() => choose(ids[(at + 1) % ids.length])} />
  </span>;
  const popup = useRef(null);
  useLayoutEffect(() => {
    const panel = popup.current;
    const place = () => {
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = rect.right + 10 + width <= window.innerWidth - 8 ? rect.right + 10 : rect.left - width - 10;
      panel.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + 'px';
      panel.style.top = Math.max(8, Math.min(rect.top - 6, window.innerHeight - height - 8)) + 'px';
    };
    const dismissOutside = event => {
      if (!panel.contains(event.target)) close();
    };
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    place();
    panel.focus({ preventScroll: true });
    document.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', dismissOutside, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', dismissOutside, true);
    };
  }, [rect, close]);
  return <section className="latex-direct-popup" ref={popup} tabIndex={-1} role="dialog" aria-label={t('AI 改稿', 'AI edits')}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(true); }
    }}>
    <DirectEditCard change={change} feed={feed} doc={doc} close={close} navigation={navigation} />
  </section>;
}
