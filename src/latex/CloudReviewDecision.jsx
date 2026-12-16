import React, { useLayoutEffect, useRef, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { Button, IconButton, scrollItemIntoView } from '../shared/ui.jsx';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { proposalAuthorship } from './accountAiTasks.js';
import { AiReviewIdentity } from './AiReviewIdentity.jsx';
import { ReviewStance } from './CloudDiscussion.jsx';
import { legacyReviewReplyPreview } from './reviewIdentity.js';
import { normalizedClaim, unselectedReviewOptions, defaultReviewTopic, normalizeReviewDecision, reviewDecisionReasonLimit } from './cloudReviewDecision.js';
import './cloud-review-decision.css';

function Reviewer({ reply }) {
  const { actor } = reply;
  const authorship = proposalAuthorship({ submittedBy: actor, mcpClient: actor.mcpClient });
  return <AiReviewIdentity authorship={authorship} displayName={actor.displayName} />;
}

function focusReviewItem(item, target = item) {
  if (!item) return;
  target.focus({ preventScroll: true });
  revealReviewItem(item);
}

function revealReviewItem(item) {
  const panel = item.closest('.latex-cloud-review-dock') ?? item.closest('.latex-cloud-threads');
  if (!panel) return;
  scrollItemIntoView(panel, item);
  const header = panel.querySelector(':scope > .latex-cloud-panel-heading');
  const covered = header && header.getBoundingClientRect().bottom + 8 - item.getBoundingClientRect().top;
  if (covered > 0) panel.scrollTop -= covered;
}

export function UnselectedOptions({ entry, repliesById }) {
  const { t, formatNumber } = useLanguage();
  const other = unselectedReviewOptions(entry, repliesById);
  if (!other.length) return null;
  return <details className="latex-review-unselected">
    <summary>{t('未采用', 'Not selected')} · {formatNumber(other.length)}</summary>
    {other.map(({ reply, option }) => <div key={reply.id}>
      <Reviewer reply={reply} />
      <p dir="auto">{option}</p>
    </div>)}
  </details>;
}

function RecordedDecision({ entry, repliesById, focusRef, updated, label, children }) {
  const { t } = useLanguage();
  return <div className="latex-review-verdict" role="status" tabIndex={-1} ref={focusRef}>
    <div className="latex-review-receipt-heading"><strong>{t('已记录决定', 'Decision recorded')}</strong>
      {entry.actor.displayName && <span className="muted"><bdi>{entry.actor.displayName}</bdi></span>}
    </div>
    {label && <bdi>{label}</bdi>}
    <p dir="auto">{entry.body}</p>
    <UnselectedOptions entry={entry} repliesById={repliesById} />
    {updated && <span className="latex-review-new-replies">{t('该决定之后有新回复。', 'New replies since this decision.')}</span>}
    {children}
  </div>;
}

function DiscardNote({ disabled, onDiscard }) {
  const { t } = useLanguage();
  const [asking, setAsking] = useState(false);
  const control = useRef(null);
  const returning = useRef(false);
  const label = t('丢弃草稿', 'Discard draft');
  const prompt = t('丢弃这份决定草稿？', 'Discard decision draft?');
  useLayoutEffect(() => {
    if (asking || returning.current) focusReviewItem(control.current, control.current.lastElementChild);
    returning.current = false;
  }, [asking]);
  return <span ref={control} className="latex-inline-actions" role={asking ? 'group' : undefined} aria-label={asking ? prompt : undefined}>
    {asking ? <>
      <span>{prompt}</span>
      <Button disabled={disabled} onClick={onDiscard}>{label}</Button>
      <Button onClick={() => { returning.current = true; setAsking(false); }}>{t('取消', 'Cancel')}</Button>
    </> : <IconButton icon={Trash2} disabled={disabled} label={label} onClick={() => setAsking(true)} />}
  </span>;
}

function EarlierDecisionDraft({ note, pending, onDraft }) {
  const { t, formatNumber } = useLanguage();
  const [status, setStatus] = useState(null);
  const input = useRef(null);
  async function copy() {
    try {
      await copyText(note.reason, { allowFallback: () => Boolean(input.current) });
      setStatus(t('已复制', 'Copied'));
    } catch {
      input.current?.select();
      setStatus(t('复制失败。', 'Copy failed.'));
    }
  }
  const title = t('未提交的决定', 'Unsent decision');
  return <details className="latex-earlier-decision" onToggle={event => {
    if (event.currentTarget.open) revealReviewItem(event.currentTarget);
  }}>
    <summary>{title} · {t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(note.expectedRevision) })}
      {note.topic !== defaultReviewTopic && <> · <bdi>{note.topic}</bdi></>}</summary>
    <p>{t('这份草稿属于之前的审阅。可复制文字再次使用。', 'This draft belongs to an earlier review. Copy it to use it again.')}</p>
    <textarea readOnly ref={input} rows={3} dir="auto" aria-label={title} value={note.reason} />
    <div className="latex-inline-actions">
      <Button icon={Copy} onClick={copy}>{t('复制', 'Copy')}</Button>
      <DiscardNote disabled={pending} onDiscard={() => onDraft({ ...note, reason: '' })} />
      {status && <span role="status">{status}</span>}
    </div>
  </details>;
}

export function CloudReviewDecision({ thread, revision, overview, displayRevision, projectRole, notes = [], ...actions }) {
  const ownsDecision = projectRole === 'owner' && thread.state?.type !== 'resolve' && Boolean(actions.onDecide);
  const current = note => ownsDecision && note.expectedRevision === displayRevision && note.taskId === overview?.taskId;
  return <>
    {notes.filter(note => !current(note)).map(note =>
      <EarlierDecisionDraft key={JSON.stringify([note.taskId, note.expectedRevision, note.topic])}
        note={note} pending={actions.pending} onDraft={actions.onDraft} />)}
    {overview && <DecisionSummary key={displayRevision + ':' + overview.taskId} {...actions}
      overview={overview} threadId={thread.id} revision={revision} ownsDecision={ownsDecision} notes={notes.filter(current)} />}
  </>;
}

function DecisionSummary({ threadId, revision, ownsDecision, overview, canWrite, onDecide, pending, notes, onDraft, endorsements, repliesById }) {
  const { t, formatNumber } = useLanguage();
  const [draft, setDraft] = useState(null);
  const card = useRef(null);
  const form = useRef(null);
  const opening = useRef(false);
  const focusedReceipt = useRef(null);
  const opener = useRef(null);
  const canDecide = ownsDecision && canWrite && revision != null;
  const currentDecision = draft && overview.decisions.get(draft.topic);
  useLayoutEffect(() => {
    if (!opening.current || !form.current) return;
    opening.current = false;
    focusReviewItem(form.current, form.current.querySelector('textarea') ?? form.current);
  }, [draft]);
  // Keep an active draft in view when replies move it, without interrupting
  // someone who went back to the manuscript or is reading another comment.
  useLayoutEffect(() => {
    const item = form.current;
    if (item?.contains(item.ownerDocument.activeElement)) revealReviewItem(item);
  }, [overview.throughEventId, revision, currentDecision?.id, notes.length]);
  useLayoutEffect(() => {
    if (!draft?.submitted || !currentDecision) return;
    const selected = currentDecision.reviewDecision;
    if (selected.taskId === draft.taskId && currentDecision.revision === draft.expectedRevision &&
        selected.previousDecisionId === draft.previousDecisionId && selected.throughEventId === draft.throughEventId &&
        selected.outcome === draft.outcome && selected.selectedReplyId === draft.selectedReplyId &&
        selected.pointIndex === draft.pointIndex && selected.reason === draft.reason?.trim()) {
      if (form.current?.contains(form.current.ownerDocument.activeElement)) focusReviewItem(focusedReceipt.current);
      setDraft(null);
    }
  }, [currentDecision, draft]);
  const { taskId, throughEventId, reviewers, shared, choices, decisions, topicLabels } = overview;
  const attributed = new Set(choices.flatMap(choice => choice.options.flatMap(option => option.authors)));
  // Fold repeated conclusions, never votes. Each author keeps their own
  // explicit stance and a link to the exact statement they responded to.
  const recommendations = new Map();
  const sharedClaims = new Set(shared.map(item => normalizedClaim(item.text)));
  for (const reply of reviewers) {
    if (attributed.has(reply)) continue;
    const text = reply.conclusion ?? reply.structuredReply?.summary ?? legacyReviewReplyPreview(reply.body, reply.actor);
    const key = reply.conclusion ? normalizedClaim(text) : reply.id;
    const group = recommendations.get(key) ?? { text, authors: [] };
    group.authors.push(reply);
    recommendations.set(key, group);
  }
  const past = [...decisions].filter(([topic]) => !choices.some(choice => choice.topic === topic));
  const isCurrent = draft && draft.taskId === taskId && draft.expectedRevision === revision && draft.throughEventId === throughEventId &&
    (currentDecision?.id ?? 0) === draft.previousDecisionId;

  const extraTopics = new Set(notes.map(note => note.topic));
  if (draft?.outcome === 'custom') extraTopics.add(draft.topic);
  for (const { topic } of choices) extraTopics.delete(topic);
  for (const topic of decisions.keys()) extraTopics.delete(topic);
  if (!choices.length && !past.length && !extraTopics.size) extraTopics.add(defaultReviewTopic);

  function remember({ taskId, expectedRevision, topic, throughEventId, previousDecisionId, reason }) {
    onDraft({ threadId, taskId, expectedRevision, topic, throughEventId, previousDecisionId, reason });
  }

  function prepare(topic, option, trigger) {
    opener.current = trigger;
    opening.current = true;
    const saved = !option && notes.find(note => note.topic === topic);
    const rechecking = draft?.topic === topic && draft.outcome === 'custom';
    // Reopening an old note must not acknowledge replies the author hasn't seen.
    const restore = saved && !rechecking;
    const next = { topic, label: option?.option, taskId, expectedRevision: revision,
      throughEventId: restore ? saved.throughEventId : throughEventId,
      previousDecisionId: restore ? saved.previousDecisionId : decisions.get(topic)?.id ?? 0,
      outcome: option ? 'select' : 'custom',
      ...(option ? { selectedReplyId: option.reply.id, pointIndex: option.pointIndex }
        : { reason: rechecking ? draft.reason : saved?.reason ?? '' }) };
    if (saved && rechecking) remember(next);
    setDraft(next);
  }

  function cancel() {
    focusReviewItem(opener.current?.isConnected ? opener.current : card.current);
    setDraft(null);
  }

  function reviewUpdates() {
    if (draft.outcome !== 'custom') setDraft(null);
    focusReviewItem(card.current);
  }

  function writeButton(topic) {
    return ownsDecision && <span className="latex-inline-actions">
      <button type="button" className="latex-link-button" disabled={!canDecide}
        onClick={(event) => prepare(topic, null, event.currentTarget)}>
        {t('记录我的决定', 'Record my decision')}
      </button>
      {notes.some(note => note.topic === topic) && <small className="muted">{t('未提交的决定', 'Unsent decision')}</small>}
    </span>;
  }

  function recorded(topic, entry, label) {
    return <RecordedDecision key={topic} entry={entry} repliesById={repliesById} focusRef={draft?.topic === topic ? focusedReceipt : null}
      label={label} updated={entry.reviewDecision.throughEventId < throughEventId}>
      {writeButton(topic)}
    </RecordedDecision>;
  }

  function submit(event) {
    event.preventDefault();
    if (!isCurrent || !canDecide) return;
    const { label: _label, submitted: _submitted, ...fields } = draft;
    const action = normalizeReviewDecision({ type: 'decide', threadId, ...fields });
    if (!action) return;
    form.current.focus({ preventScroll: true });
    setDraft({ ...draft, submitted: true });
    onDecide(action);
  }

  const reviewersLabel = t('{count} 位 AI 审阅者', '{count} AI reviewers', { count: formatNumber(reviewers.length) });
  return <section ref={card} tabIndex={-1} className="latex-review-decision-card" aria-label={t('讨论摘要', 'Discussion summary')}>
    <div className="latex-review-decision-heading">{reviewersLabel}</div>
    {shared.length > 0 && <div className="latex-review-agreement">
      <strong>{t('一致意见', 'Shared conclusions')}</strong>
      <ul>{shared.map(({ topic, text }) => <li key={topic} dir="auto">{text}</li>)}</ul>
    </div>}
    {choices.length > 0 && <div className="latex-review-differences">
      {choices.map(({ topic, label, options }) => <div className="latex-review-choices" role="group" aria-label={label} key={topic}>
        <strong dir="auto">{label}</strong>
        <details className="latex-review-compare" open={decisions.get(topic)?.reviewDecision.throughEventId !== throughEventId}>
          <summary>{t('不同建议', 'Different recommendations')} · {formatNumber(options.length)}</summary>
          {options.map((option, index) => <div className="latex-review-choice" key={option.reply.id + ':' + option.pointIndex}>
            {!ownsDecision && <span className="latex-review-choice-letter" aria-hidden="true">{String.fromCharCode(65 + index)}</span>}
            {ownsDecision && <Button disabled={!canDecide} onClick={(event) => prepare(topic, option, event.currentTarget)}>
              {t('选择 {option}', 'Choose {option}', { option: String.fromCharCode(65 + index) })}
            </Button>}
            <div className="latex-review-choice-copy">
              <p dir="auto">{option.option}</p>
              {option.authors.map(author => <div className="latex-review-choice-author" key={author.id}>
                <Reviewer reply={author} />
                <ReviewStance entry={author} endorsement={endorsements.get(author.id)} />
                {decisions.get(topic)?.unselectedOptions?.some(item => item.replyId === author.id) &&
                  <small className="muted">{t('未采用', 'Not selected')}</small>}
              </div>)}
              {normalizedClaim(option.point.text) !== normalizedClaim(option.option) &&
                <p className="latex-review-reply-excerpt muted" dir="auto">{option.point.text}</p>}
            </div>
          </div>)}
        </details>
        {decisions.has(topic) ? recorded(topic, decisions.get(topic)) : writeButton(topic)}
      </div>)}
    </div>}
    {recommendations.size > 0 && <div className="latex-review-recommendations">
      {[...recommendations].map(([key, { text, authors }]) => <div key={key}>
        {!sharedClaims.has(normalizedClaim(text)) && <p className="latex-review-reply-excerpt" dir="auto">{text}</p>}
        {authors.map(reply => <div key={reply.id} className="latex-review-recommendation-author">
          <Reviewer reply={reply} />
          <ReviewStance entry={reply} endorsement={endorsements.get(reply.id)} />
        </div>)}
      </div>)}
    </div>}
    {past.map(([topic, entry]) => recorded(topic, entry, topicLabels.get(topic)))}
    {[...extraTopics].map(topic => <React.Fragment key={topic}>
      {topicLabels.has(topic) && <strong dir="auto">{topicLabels.get(topic)}</strong>}
      {writeButton(topic)}
    </React.Fragment>)}
    {ownsDecision && draft && <form className="latex-review-decision-form" tabIndex={-1} aria-label={t('确认决定', 'Confirm decision')}
      onSubmit={submit} ref={form}>
      <strong>{t('确认决定', 'Confirm decision')}</strong>
      {topicLabels.has(draft.topic) && <bdi>{topicLabels.get(draft.topic)}</bdi>}
      {draft.outcome === 'custom' ? <label>
        {t('写下你的决定', 'Write your decision')}
        <textarea rows={3} maxLength={reviewDecisionReasonLimit} value={draft.reason} readOnly={pending}
          onChange={(event) => {
            const next = { ...draft, reason: event.target.value, submitted: false };
            remember(next);
            setDraft(next);
          }} dir="auto" />
      </label> : <p dir="auto">{draft.label}</p>}
      <p className="muted">{draft.outcome === 'select'
        ? t('本题其他方案将记为未采用，正文不变。', 'Other options for this question will be marked as not selected. Your manuscript stays unchanged.')
        : t('决定会记录在讨论中。应用正文修改需另行确认。', 'This records your decision in the discussion. Manuscript changes require separate confirmation.')}</p>
      {!isCurrent && <>
        <p role="status">{t('讨论已更新，请核对最新回复后重新选择。', 'The discussion changed. Review the latest replies before choosing again.')}</p>
        <button type="button" className="latex-link-button" onClick={reviewUpdates}>
          {t('查看更新后的建议', 'Review updated suggestions')}
        </button>
      </>}
      <div className="latex-inline-actions">
        <Button type="submit" variant="primary"
          disabled={!canDecide || !isCurrent || draft.outcome === 'custom' && !draft.reason.trim()}>
          {t('确认决定', 'Confirm decision')}
        </Button>
        <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
        {draft.outcome === 'custom' && draft.reason.trim() && <DiscardNote key={draft.topic} disabled={pending}
          onDiscard={() => { remember({ ...draft, reason: '' }); cancel(); }} />}
      </div>
    </form>}
  </section>;
}
