import { reviewText } from './reviewText.js';
import { useMemo } from 'react';
import { MessageSquareText } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { AiCommentIdentity } from './AiReviewIdentity.jsx';

const previewLimit = 160;

export function discussionPreview(body) {
  const full = body.trim();
  const [firstLine] = full.split(/\r\n?|\n/u, 1);
  const start = Array.from(firstLine).slice(0, previewLimit).join('').trimEnd();
  return start.length < full.length ? start + '…' : start;
}

// Compare only the passages already visible in this list. A shared introduction
// can span several lines and be much longer than the two-line preview.
export function discussionChoices(threads, formatNumber) {
  const messages = threads.map(({ body }) => body.trim().replace(/\s+/gu, ' '));
  const texts = threads.map(({ anchor, assistantSuggestion }, index) => {
    const repeated = messages.indexOf(messages[index]) !== messages.lastIndexOf(messages[index]);
    const quote = (assistantSuggestion || repeated) && anchor.quote?.trim();
    return quote ? quote.replace(/\s+/gu, ' ') : messages[index];
  });
  const passages = texts.map(text => Array.from(text));
  const previews = passages.map((chars, index) => {
    let shared = 0;
    for (const [other, candidate] of passages.entries()) {
      if (texts[other] === texts[index]) continue;
      let end = 0;
      while (end < chars.length && chars[end] === candidate[end]) end++;
      shared = Math.max(shared, end);
    }
    let from = shared > 12 ? shared - 7 : 0;
    // Start on a word boundary when the distinguishing word fits in the first line.
    if (from && shared < chars.length) {
      for (let i = shared - 1; i >= from; i--) {
        if (/\s/u.test(chars[i])) { from = i + 1; break; }
      }
    }
    const excerpt = chars.slice(from, from + previewLimit).join('');
    return (from ? '…' : '') + excerpt.trim() + (from + previewLimit < chars.length ? '…' : '');
  });
  return previews.map((preview, index) => {
    const peers = threads.filter((_, i) => previews[i] === preview);
    if (peers.length === 1) return preview;
    // Identical excerpts keep their order even when the discussion is displayed newest first.
    const position = peers.filter(peer => peer.id <= threads[index].id).length;
    return formatNumber(position) + '/' + formatNumber(peers.length) + ' · ' + preview;
  });
}

function ReplyEvidence({ items, revision }) {
  const { t, formatNumber } = useLanguage();
  if (!items?.length) return null;
  return <details className="latex-cloud-reply-evidence">
    <summary>{t('证据', 'Evidence')}</summary>
    <ul>{items.map(({ path, fromLine, toLine }, index) => <li key={index}>
      <bdi>{path}</bdi> · {fromLine === toLine ? t('第 {line} 行', 'Line {line}', { line: formatNumber(fromLine) })
        : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(fromLine), to: formatNumber(toLine) })}
      {' · '}{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(revision) })}
    </li>)}</ul>
  </details>;
}

function ReplySections({ sections, revision }) {
  if (!sections?.length) return null;
  return <ul className="latex-cloud-reply-sections">{sections.map(({ title, text, evidence }, index) => <li key={index}>
    <details className="latex-cloud-reply-rationale">
      <summary><strong dir="auto">{reviewText(title)}</strong></summary>
      <div className="latex-cloud-reply-rationale-body">
        <p dir="auto">{reviewText(text)}</p>
        <ReplyEvidence items={evidence} revision={revision} />
      </div>
    </details>
  </li>)}</ul>;
}

function ReplyPosition({ position, entry }) {
  const { t, formatNumber } = useLanguage();
  const target = entry.agreesWithReplyId ?? entry.disagreesWithReplyId;
  const number = target ?? entry.threadId;
  if (!position) return null;
  const label = position === 'agree' ? t('赞同', 'Agrees')
    : position === 'partial' ? t('部分赞同', 'Partly agrees') : t('不赞同', 'Disagrees');
  return <span className="latex-cloud-reply-stance" data-stance={position}>
    {label} · {target ? t('回复', 'Reply') : t('批注', 'Comment')}{number && <> <bdi dir="ltr">#{formatNumber(number)}</bdi></>}
  </span>;
}

export function ReviewStance({ entry, endorsement }) {
  const { t, formatNumber } = useLanguage();
  if (!entry.position) return null;
  const stance = <ReplyPosition position={entry.position} entry={entry} />;
  if (entry.agreesWithReplyId === undefined && entry.disagreesWithReplyId === undefined) return stance;
  if (!endorsement) return <span className="latex-review-reference-missing">
    {stance} · {t('原结论不可用', 'Original conclusion unavailable')}
  </span>;
  const { target, earlier } = endorsement;
  const [before, after] = (entry.position === 'disagree'
    ? t('反对 {name} 的意见', 'Disagrees with {name}')
    : entry.position === 'partial'
    ? t('部分赞同 {name}', 'Partly agrees with {name}')
    : t('赞同 {name}', 'Agrees with {name}')).split('{name}');
  return <details className="latex-review-endorsement">
    <summary>
      <span className="latex-cloud-reply-stance" data-stance={entry.position}>
        {before}<AiCommentIdentity actor={target.actor} />{after} <bdi dir="ltr">#{formatNumber(target.id)}</bdi>
      </span>
      {earlier && <span className="latex-review-earlier">{t('较早的结论', 'Earlier conclusion')}</span>}
    </summary>
    <blockquote dir="auto">{target.conclusion}</blockquote>
  </details>;
}

function ReplyPoints({ points, revision, entry }) {
  if (!points?.length) return null;
  return <ul className="latex-cloud-reply-points">{points.map(({ stance, text, topic, option, evidence, sections }, index) => <li key={index}>
    <details className="latex-cloud-reply-rationale">
      <summary><span className="latex-cloud-reply-point-title">
        <ReplyPosition position={stance} entry={entry} />
        <strong dir="auto">{reviewText(topic || option || discussionPreview(text))}</strong>
      </span></summary>
      <div className="latex-cloud-reply-rationale-body">
        {topic && option && option !== text && <p dir="auto"><strong>{reviewText(option)}</strong></p>}
        <p dir="auto">{reviewText(text)}</p>
        <ReplyEvidence items={evidence} revision={revision} />
        <ReplySections sections={sections} revision={revision} />
      </div>
    </details>
  </li>)}</ul>;
}

export function DiscussionReply({ entry, endorsement, previewBody = entry.body }) {
  return <>
    <ReviewStance entry={entry} endorsement={endorsement} />
    <ReplyContent entry={entry} previewBody={previewBody} />
  </>;
}

function ReplyContent({ entry, previewBody }) {
  const { t } = useLanguage();
  const structured = entry.structuredReply;
  const summary = structured?.summary ?? entry.body;
  const preview = entry.conclusion ?? structured?.summary ?? previewBody;
  const extra = Boolean(structured?.points?.length || structured?.sections?.length);
  const collapsible = extra || summary !== preview || summary.length > 280 || summary.split(/\r\n?|\n/u, 4).length === 4;
  if (!collapsible) return <p className="latex-cloud-reply-text" dir="auto">{reviewText(summary)}</p>;
  return <div className="latex-cloud-reply-content">
    <p className="latex-cloud-reply-preview" dir="auto">{reviewText(discussionPreview(preview))}</p>
    <details className="latex-cloud-reply-details">
      <summary>{t('阅读完整回复', 'Read full reply')}</summary>
      <div className="latex-cloud-reply-full">
        <p className="latex-cloud-reply-text" dir="auto">{reviewText(summary)}</p>
        <ReplyPoints points={structured?.points} revision={entry.revision} entry={entry} />
        <ReplySections sections={structured?.sections} revision={entry.revision} />
      </div>
    </details>
  </div>;
}

export function TaskDiscussion({ threadIds, threads, openThread }) {
  const { t, formatNumber } = useLanguage();
  const available = useMemo(() => threadIds.map(id => threads.get(id)).filter(Boolean), [threadIds, threads]);
  const labels = useMemo(() => available.length > 1 ? discussionChoices(available, formatNumber) : [], [available, formatNumber]);
  const label = t('查看讨论', 'View discussion');
  if (!openThread || !available.length) return null;
  if (available.length === 1) return <Button icon={MessageSquareText} onClick={() => openThread(available[0].id)}>{label}</Button>;
  return <details className="latex-cloud-task-discussions">
    <summary className="button"><MessageSquareText size={16} aria-hidden="true" />{label}</summary>
    <ul role="list">{available.map(({ id, anchor, actor, assistantSuggestion }, index) => <li key={id}>
      <button type="button" className="latex-link-button" onClick={() => openThread(id)}>
        <bdi className="latex-cloud-task-discussion-preview">
          {labels[index]}
        </bdi>
        <span className="muted">
          {actor.kind === 'ai' ? <AiCommentIdentity actor={actor} assistantSuggestion={assistantSuggestion} />
            : actor.displayName && <bdi>{actor.guest ? t('访客', 'Guest') : actor.displayName}</bdi>}
          <span className="latex-cloud-discussion-path" dir="rtl" title={anchor.path}><bdi>{anchor.path}</bdi></span>
        </span>
      </button>
    </li>)}</ul>
  </details>;
}
