import { reviewText } from './reviewText.js';
import { useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { discussionChoices } from './CloudDiscussion.jsx';
import { Button } from '../shared/ui.jsx';

export function OriginalTaskComments({ threadIds, threads, Actor, summary, describedBy, openThread, discussionLabel }) {
  const { t, formatNumber } = useLanguage();
  const [open, setOpen] = useState(false);
  const available = open && discussionLabel && threadIds.length > 1 ? threadIds.map(id => threads.get(id)).filter(Boolean) : [];
  const labels = discussionChoices(available, formatNumber);
  return <details className="latex-reference-format-source latex-cloud-original-comments"
    onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
    <summary aria-describedby={describedBy}>{summary ?? t('查看原批注', 'Read original comments')}</summary>
    {open && <ul className="latex-cloud-task-threads" role="list" tabIndex={0} aria-label={t('原批注', 'Original comments')}>
      {threadIds.map((id) => {
        const thread = threads.get(id);
        const number = formatNumber(id);
        if (!thread) return <li key={id}>{t('审阅线程 {number} 暂不可用', 'Review thread {number} unavailable', { number })}</li>;
        const { actor, committedAt, body, anchor, revision } = thread;
        return <li key={id}>
          {discussionLabel && openThread
            ? <button type="button" className="latex-link-button" onClick={() => openThread(id)}
              aria-description={labels[available.indexOf(thread)] ?? t('打开审阅线程 {number}', 'Open review thread {number}', { number })}>{discussionLabel}</button>
            : <span className="muted">{t('线程 {number}', 'Thread {number}', { number })}</span>}
          <Actor actor={actor} assistantSuggestion={thread.assistantSuggestion} committedAt={committedAt} />
          <p className="latex-cloud-proposal-text" dir="auto">{reviewText(body)}</p>
          <div className="latex-cloud-review-citation">
            <span className="muted"><bdi>{anchor.path}</bdi> · {t('原选区 · 云端版本 {revision}', 'Original selection · Cloud version {revision}', {
              revision: formatNumber(revision),
            })}</span>
            <blockquote dir="ltr"><code>{anchor.quote}</code></blockquote>
            {openThread && !discussionLabel && <Button onClick={() => openThread(id)}>{t('打开审阅线程 {number}', 'Open review thread {number}', { number })}</Button>}
          </div>
        </li>;
      })}
    </ul>}
  </details>;
}
