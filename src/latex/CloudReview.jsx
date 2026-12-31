import { reviewText } from './reviewText.js';
import { ChevronRight, History, Laptop, MessageSquareText, RefreshCw } from 'lucide-react';
import { Activity, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Y from 'yjs';
import { webLocale } from '../app/web-locales.js';
import { accountReadRetryMessage } from '../shared/account-retry.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, scrollItemIntoView, useFocusRequest } from '../shared/ui.jsx';
import { AiCommentIdentity, AiReviewAuthorization } from './AiReviewIdentity.jsx';
import { isRoomHistoryId, isSavedDigest } from './accountCheckpoint.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { isFirstBibliographyEntryChange } from './bibliographyProposal.js';
import { compileThreadMatches } from './compilationTaskDraft.js';
import { legacyReviewReplyPreview, sourceReviewAttribution } from './reviewIdentity.js';
import { CloudReviewTasks } from './CloudReviewTasks.jsx';
import { buildReviewOverview, remainingDecisionDrafts, reviewEndorsements, sameDecisionTopic } from './cloudReviewDecision.js';
import { CloudReviewDecision, UnselectedOptions } from './CloudReviewDecision.jsx';
import { CompileActivity } from './CompileActivity.jsx';
import { isReviewEventId, journalAudienceId } from './cloudReviewAudience.js';
import { DiscussionReply, discussionChoices, discussionPreview } from './CloudDiscussion.jsx';
import { MyAiMarks } from './MyAiMarks.jsx';
import { LocalReview, useLocalReviewDrafts } from './Review.jsx';
import SavedReviewSource from './SavedReviewSource.jsx';
import { proposalSourceContext } from './sourceChangeContext.js';
import { maxAiTaskThreads } from './accountAiTasks.js';
import { mergeCapacityResolutions, postAccountReview, readAccountReviewFeed, readReviewedThreadLocations } from './accountReview.js';
import { readLatestCommenterSavedDocument, readSavedAccountDocument, verifySavedAccountSession } from './accountSave.js';
import { materializeSavedPrivateAssets } from './accountPrivateAssets.js';
import { compileSharedSavedPreview, verifySavedCompilationProject } from './savedCompilationPreview.js';
import { openAiTaskDraftStorage } from './aiTaskDraftStorage.js';
import { sourcePoint } from './authoring.js';
import { matchesCloudTaskEvidenceAnchor } from './cloudTaskEvidence.js';
import { cloudReviewAnchorSourceId, currentReviewPath, indexCloudReviewThreads, locateReviewSelection, newId, projectMaps, resolveCloudReviewAnchor, snapshot, textReviewSourceId } from './project.js';
import { reviewEvidenceDigest } from './review-evidence-archive.js';
import { openReviewDraftStorage } from './reviewDraftStorage.js';
import { exactPreparedEvidenceText, maxPreparedSourceUnits, taskSourceExcerpt } from './preparedEvidence.js';
import { readTaskCitationEntry, scopedSourceCitationKeys, taskCitationDocumentScope } from './scopedBibliography.js';
import { sourceLineRange, sourceSpanForLines, splitsSurrogatePair } from './sourceSyntax.js';
import './cloud-review.css';
import './cloud-review-discussion.css';

const emptyRead = { status: 'idle', busy: false };
const idleSave = { status: 'idle' };
const emptyReviewSelection = { subscribe: () => () => {}, getAnchor: () => null };
const emptyDraft = { projectId: null, owner: null, entries: [], replyTo: null, pending: null, retainedOnReload: true };
const emptyTaskDraft = { projectId: null, owner: null, threadIds: [], instructions: '', sourceRange: null, evidenceOperations: [],
  decisionDelegateThreadId: undefined, pending: null, retainedOnReload: true };
const taskReadPreviewLimit = 2_048;

function taskDraftOccupied({ pending, threadIds, instructions, sourceRange, decisionDelegateThreadId, evidenceOperations }) {
  return Boolean(pending || threadIds.length || instructions || sourceRange || decisionDelegateThreadId !== undefined || evidenceOperations.length);
}

function canAskAboutThread({ threadIds, pending, compileThread }, id) {
  if (pending) return pending.action.type === 'create' && pending.action.threadIds.includes(id);
  return compileThread ? compileThread.threadId === id : threadIds.includes(id) || threadIds.length < maxAiTaskThreads;
}

function accessChanged(error) {
  return error.code === 'review-session-changed' || error.code === 'saved-selection-access-denied' ||
    [401, 403, 404].includes(error.status);
}

function mergeEvents(previous, incoming) {
  if (!incoming.length) return previous;
  const events = new Map(previous.map((event) => [event.id, event]));
  for (const event of incoming) events.set(event.id, event);
  return [...events.values()].sort((a, b) => a.id - b.id);
}

function mergeAiAccessWithdrawals(previous, incoming) {
  if (!incoming?.length) return previous;
  const withdrawals = new Map(previous?.map(entry => [entry.threadId, entry]));
  for (const entry of incoming) {
    if ((withdrawals.get(entry.threadId)?.aiAccessEventId ?? 0) < entry.aiAccessEventId) withdrawals.set(entry.threadId, entry);
  }
  return [...withdrawals.values()];
}

function useReviewFeed(projectId, connection, active, capability, readOnly, guestReview) {
  const checkpointOwner = capability?.checkpointOwner;
  const [events, setEvents] = useState([]);
  const [read, setRead] = useState(emptyRead);
  const cursor = useRef(0);
  const guestActor = useRef(null);
  const feedScope = useRef(null);
  const requestRead = useRef(null);
  const [foreground, setForeground] = useState(() => {
    // An explicit saved-copy review can finish opening after its window loses focus.
    const away = readOnly && typeof document !== 'undefined' && !document.hasFocus();
    return { state: away ? 'away' : 'ready', visit: away ? 1 : 0 };
  });
  const away = foreground.state === 'away';
  const visit = foreground.visit;

  useEffect(() => {
    if (!readOnly || !active || !checkpointOwner) return;
    function leftWindow() {
      if (!document.hidden) setForeground((current) => current.state === 'away' ? current : { state: 'away', visit: current.visit + 1 });
    }
    function returned() {
      if (!document.hidden) setForeground((current) => current.state === 'away' ? { ...current, state: 'checking' } : current);
    }
    window.addEventListener('blur', leftWindow);
    window.addEventListener('focus', returned);
    if (document.hasFocus()) returned(); else leftWindow();
    return () => {
      window.removeEventListener('blur', leftWindow);
      window.removeEventListener('focus', returned);
    };
  }, [readOnly, active, checkpointOwner]);

  useEffect(() => {
    // Keep the incremental cursor, but require a fresh confirmation after a disconnect.
    if (!checkpointOwner) {
      setRead(current => current.status === 'ready' ? { ...current, status: 'idle', busy: false } : current);
      return;
    }
    if (!active || away || (readOnly && !document.hasFocus())) return;
    if (feedScope.current?.projectId !== projectId || feedScope.current?.checkpointOwner !== checkpointOwner ||
        feedScope.current.guestReview !== guestReview) {
      cursor.current = 0;
      guestActor.current = null;
      feedScope.current = { projectId, checkpointOwner, guestReview };
      setEvents([]);
      setRead(emptyRead);
    }
    const controller = new AbortController();
    const { signal } = controller;
    let readingThrough = null;
    let queuedThrough = 0;
    let queuedRefresh = false;

    function finishForeground(state) {
      if (visit) setForeground((current) => current.visit === visit && current.state === 'checking' ? { ...current, state } : current);
    }

    async function refresh(through = 0) {
      if (signal.aborted || (through && (through <= cursor.current || through <= readingThrough))) return;
      if (readingThrough !== null) {
        if (through === 0) queuedRefresh = true;
        else queuedThrough = Math.max(through, queuedThrough);
        return;
      }
      readingThrough = through;
      setRead((value) => ({ ...value, busy: true, retrying: false }));
      let denied = false;
      try {
        const { events: incoming, commenterReviewEnabled, aiAccessSupported, viewerMemberId, aiAccessWithdrawals, capacityResolutions, discussionSlots,
          aiCompileActivity, aiReadActivity, aiActivity } =
          await readAccountReviewFeed(projectId, cursor.current, {
            signal, checkpointOwner, includeCapacityResolutions: true, guestReview, guestActorId: guestActor.current,
            onRetry: () => setRead(value => ({ ...value, retrying: true })),
          });
        if (!signal.aborted) {
          cursor.current = incoming.at(-1)?.id ?? cursor.current;
          if (guestReview && incoming.length) guestActor.current = incoming[0].actor.id;
          setEvents((current) => mergeEvents(current, incoming));
          setRead(current => ({ status: 'ready', busy: false, projectId, checkpointOwner, capability, connection, commenterReviewEnabled,
            aiAccessSupported, viewerMemberId, aiCompileActivity, aiReadActivity, aiActivity,
            aiAccessWithdrawals: mergeAiAccessWithdrawals(current.aiAccessWithdrawals, aiAccessWithdrawals),
            discussionSlots, capacityResolutionSupported: capacityResolutions !== undefined,
            capacityResolutions: mergeCapacityResolutions(current.capacityResolutions, capacityResolutions) }));
          finishForeground('ready');
        }
      } catch (error) {
        if (!signal.aborted) {
          denied = accessChanged(error);
          if (denied) { cursor.current = 0; setEvents([]); }
          setRead(current => ({ status: 'error', busy: false, error,
            ...(!denied && { aiAccessWithdrawals: current.aiAccessWithdrawals, capacityResolutions: current.capacityResolutions }) }));
          finishForeground(denied ? 'ready' : 'retry');
        }
      } finally {
        readingThrough = null;
        const newer = queuedThrough;
        const refreshAgain = queuedRefresh;
        queuedThrough = 0;
        queuedRefresh = false;
        if (!denied && (refreshAgain || newer > cursor.current)) void refresh(refreshAgain ? 0 : newer);
      }
    }

    requestRead.current = refresh;
    const unsubscribe = connection?.subscribeReviewChange((eventId) => { void refresh(eventId); });
    void refresh();
    return () => {
      controller.abort();
      unsubscribe?.();
      if (requestRead.current === refresh) requestRead.current = null;
    };
  }, [projectId, connection, active, capability, checkpointOwner, away, visit, readOnly, guestReview]);

  return {
    events, read, foreground: foreground.state,
    retryForeground() {
      if (!document.hidden && document.hasFocus()) setForeground((current) => ['away', 'retry'].includes(current.state)
        ? { state: 'checking', visit: current.visit + 1 } : current);
    },
    refresh: (id) => requestRead.current?.(id),
    confirm(event) {
      if (event.type === 'ai-access') setRead(current => ({ ...current,
        aiAccessWithdrawals: mergeAiAccessWithdrawals(current.aiAccessWithdrawals, [{ threadId: event.threadId, aiAccessEventId: event.id }]) }));
      else if (event.type === 'resolve-at-capacity') setRead(current => ({ ...current,
        capacityResolutions: mergeCapacityResolutions(current.capacityResolutions, [event]) }));
      else setEvents(current => mergeEvents(current, [event]));
    },
  };
}

function collectThreads(events, withdrawals = [], capacityResolutions = []) {
  const threads = new Map();
  for (const event of events) {
    if (event.type === 'thread') threads.set(event.id, { ...event, replies: [], state: null, aiAccessEventId: event.id });
    else {
      const thread = threads.get(event.threadId);
      if (!thread) continue;
      if (event.type !== 'reply') thread.state = event;
      else if (event.aiAccess === undefined) thread.replies.push(event);
      else {
        thread.aiAccess = event.aiAccess;
        thread.aiAccessEventId = event.id;
      }
    }
  }
  for (const { threadId, aiAccessEventId } of withdrawals) {
    const thread = threads.get(threadId);
    if (thread?.aiAccessEventId === journalAudienceId(aiAccessEventId)) {
      thread.aiAccess = false;
      thread.aiAccessEventId = aiAccessEventId;
    }
  }
  for (const entry of capacityResolutions) {
    const thread = threads.get(entry.threadId);
    if (thread) {
      thread.state = { ...entry, type: 'resolve' };
      thread.capacityResolved = true;
    }
  }
  return [...threads.values()].reverse();
}

function groupReviewThreads(threads) {
  const groups = new Map();
  for (const thread of threads) {
    const suggestion = thread.assistantSuggestion;
    const key = suggestion ? 'task-' + suggestion.taskId : 'thread-' + thread.id;
    if (!groups.has(key)) groups.set(key, { key, suggestion, threads: [] });
    groups.get(key).threads.push(thread);
  }
  return [...groups.values()];
}

function editorSelection(path, source, from, to) {
  // CodeMirror represents CR and CRLF as LF and cannot select half of a CRLF pair.
  if ([from, to].some((offset) => source[offset - 1] === '\r' && source[offset] === '\n')) return null;
  const through = source.slice(0, to).replace(/\r\n?/gu, '\n');
  const length = source.slice(from, to).replace(/\r\n?/gu, '\n').length;
  const begin = sourcePoint(through, through.length - length);
  const end = sourcePoint(through, through.length);
  return { path, ...begin, endLine: end.line, endColumn: end.column };
}

function proposalChangeLocation(source, change, includeContext) {
  const { path, from, to, before } = change;
  if (typeof source !== 'string' || from < 0 || from > to || to > source.length || source.slice(from, to) !== before ||
      from === to && (source !== '' || !isFirstBibliographyEntryChange(change)) ||
      splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) return null;
  const location = editorSelection(path, source, from, to);
  return location && includeContext ? { ...location, context: proposalSourceContext(source, from, to, location) } : location;
}

function sourceSelection(doc, anchor) {
  const target = locateReviewSelection(doc, anchor);
  return target && editorSelection(target.path, target.source, target.from, target.to);
}

function matchesCurrentSource(doc, anchor) {
  if (!anchor) return false;
  const file = projectMaps(doc).files.get(anchor.path);
  return file instanceof Y.Text && (!anchor.sourceId || textReviewSourceId(file) === anchor.sourceId) &&
    file.toString().slice(anchor.from, anchor.to) === anchor.quote;
}

function ReviewActor({ actor, assistantSuggestion, committedAt, reportedHostClient, hostConnectionNumber, compact = false }) {
  const { t, locale } = useLanguage();
  const assistant = actor.kind === 'ai';
  const at = new Date(committedAt);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
  const role = {
    owner: t('所有者', 'Owner'), editor: t('编辑者', 'Editor'), commenter: t('批注者', 'Commenter'),
  }[actor.role];
  return <span className="latex-cloud-review-actor">
    {assistant ? <AiCommentIdentity actor={actor} assistantSuggestion={assistantSuggestion}
      reportedHostClient={reportedHostClient} hostConnectionNumber={hostConnectionNumber} />
      : <strong><bdi>{actor.guest ? t('访客', 'Guest') : actor.displayName || (compact ? t('项目成员', 'Project member')
        : t('项目成员 {member}', 'Project member {member}', { member: actor.id.slice(0, 8) }))}</bdi></strong>}
    {!assistant && role && <span className="latex-cloud-review-role">{role}</span>}
    <time dateTime={committedAt} className="muted" title={when} aria-label={when}>
      {compact ? new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at) : when}
    </time>
  </span>;
}

function ReviewedThreadReplacement({ threadId, doc, receipt, load, forget, isCurrent, select, dismiss }) {
  const { t, formatNumber } = useLanguage();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(null);
  const findButton = useRef(null);
  const [firstSource, focusFirstSource] = useFocusRequest({ preventScroll: true });
  useEffect(() => () => running.current?.abort(), []);

  async function find() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError(null);
    try {
      const response = await load(threadId, signal);
      if (signal.aborted) return;
      const trigger = findButton.current;
      if (trigger && trigger.ownerDocument.activeElement === trigger &&
          response.replacements.some(anchor => sourceSelection(doc, anchor))) focusFirstSource();
    } catch (error) {
      if (!signal.aborted) setError(error);
    } finally {
      running.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  const result = busy || error ? null : receipt;
  const locations = result?.replacements.flatMap((anchor, index) => {
    const target = sourceSelection(doc, anchor);
    return target ? [{ anchor, target, index }] : [];
  }) ?? [];
  return <>
    {!locations.length && <button type="button" className="latex-link-button" aria-disabled={busy} ref={findButton} onClick={() => void find()}>
      {busy ? t('正在加载…', 'Loading…') : t('查找已采纳的改动', 'Find accepted replacement')}
    </button>}
    {error && <p className="muted" role="status">{reviewProblem(error, t)}</p>}
    {result && !locations.length && <p className="muted" role="status">
      {t('当前稿件中没有可核验的已采纳改动。', 'No accepted replacement could be verified in the current draft.')}
    </p>}
    {locations.length > 0 && <div>
      <span className="muted">{t('已采纳的改动已保存为云端版本 {revision}。', 'Accepted changes were saved as cloud version {revision}.', {
        revision: formatNumber(result.acceptedRevision),
      })}</span>
      {locations.map(({ anchor, target, index }, visibleIndex) => <div key={index}>
        <blockquote dir="ltr"><code>{anchor.quote}</code></blockquote>
        <button type="button" className="latex-link-button" ref={visibleIndex === 0 ? firstSource : undefined}
          aria-label={t('打开已采纳的源码 {path}:{line}', 'Open accepted source {path}:{line}', {
            path: target.path, line: formatNumber(target.line),
          })} onClick={() => {
            const latest = isCurrent(result.revision) && sourceSelection(doc, anchor);
            if (!latest) {
              forget(threadId, result);
              return;
            }
            select({ ...latest, reviewedAnchor: anchor });
            dismiss?.();
          }}><bdi>{target.path}:{formatNumber(target.line)}</bdi></button>
      </div>)}
    </div>}
  </>;
}

function SuggestionThreadGroup({ suggestion, threads, renderThread, openTask }) {
  const { t, formatNumber } = useLanguage();
  const { taskId, actor } = suggestion;
  const { committedAt, body } = threads[0];
  const labels = discussionChoices(threads, formatNumber);
  return <article className="latex-cloud-thread latex-cloud-suggestion"
    data-review-suggestion-task={taskId} aria-label={discussionPreview(body)}>
    <header><ReviewActor actor={actor} committedAt={committedAt} compact />
      {openTask && <button type="button" className="latex-link-button" onClick={() => openTask(taskId)}>{t('查看 AI 任务', 'View AI task')}</button>}
    </header>
    <details className="latex-cloud-suggestion-details">
      <summary><ChevronRight size={14} aria-hidden="true" />
        <span dir="auto" className="latex-cloud-suggestion-rationale">{reviewText(body)}</span>
        <span className="latex-cloud-suggestion-disclosure">{t('查看原批注', 'Read original comments')} · {formatNumber(threads.length)}</span>
      </summary>
      <div className="latex-cloud-suggestion-threads">{threads.map((thread, index) => renderThread(thread, labels[index]))}</div>
      <AiReviewAuthorization taskId={taskId} />
    </details>
  </article>;
}

function longReviewDiscussion(thread, grouped) {
  if (grouped || thread.assistantSuggestion) return false;
  if (thread.replies.length > 4) return true;
  const passages = [thread.body, thread.anchor.quote, ...thread.replies.map(({ body }) => body)];
  return passages.reduce((units, passage) => units + passage.length, 0) > 400 ||
    passages.some((passage) => passage.split(/\r\n?|\n/u, 5).length === 5);
}

function standaloneAiComment(thread) {
  return thread.actor.kind === 'ai' && Boolean(thread.actor.mcpClient) && !thread.assistantSuggestion;
}

function EarlierCommentDrafts({ entries, threads }) {
  const { t, formatNumber } = useLanguage();
  const [result, setResult] = useState(null);
  const labelId = useId();
  const clipboard = useScopedCopy(entries);
  const drafts = entries.filter(([id, text]) => (id === 'new' || isReviewEventId(id)) && text.trim());
  if (!drafts.length) return null;

  async function copy(entry) {
    setResult(null);
    try {
      if (await clipboard.copy(entry[1], true)) setResult({ entry, copied: true });
    } catch {
      setResult({ entry, copied: false });
    }
  }

  return <details className="latex-cloud-earlier-drafts" onToggle={event => {
    if (!event.currentTarget.open) {
      clipboard.cancel();
      setResult(null);
    }
  }}>
    <summary>{t('较早的批注草稿', 'Earlier comment drafts')} · {formatNumber(drafts.length)}</summary>
    <ul>{drafts.map(entry => {
      const [id, text] = entry;
      const original = threads.find(thread => thread.id === id);
      const label = id === 'new' ? t('新建云端批注', 'New cloud comment')
        : original ? discussionPreview(original.body) : t('回复批注', 'Reply to comment');
      return <li key={id}>
        <strong id={labelId + id}><bdi>{label}</bdi></strong>
        <p dir="auto">{text}</p>
        <Button type="button" aria-describedby={labelId + id} onClick={() => copy(entry)}>{t('复制', 'Copy')}</Button>
        {result?.entry === entry && <p role="status">{result.copied ? t('已复制。', 'Copied.')
          : t('未能复制原文。请选择文字并手动复制。', 'Could not copy the original text. Select and copy it manually.')}</p>}
      </li>;
    })}</ul>
  </details>;
}

function CommentAiAccess({ allowed, change, disabled, hasReplies, fullJournalNotice }) {
  const { t } = useLanguage();
  const people = t('仅人类', 'People only');
  const ai = t('允许 AI', 'Allow AI');
  if (!change) return <span className="latex-cloud-review-state latex-cloud-ai-access">{allowed ? ai : people}</span>;
  const explanation = !allowed && hasReplies ? t('允许已获授权的 AI 连接读取这条讨论，包括先前的回复。',
    'Allow authorized AI connections to read this discussion, including earlier replies.') : undefined;
  return <div className="segmented latex-cloud-ai-access" role="group" dir="ltr" aria-label={t('AI 访问权限', 'AI access')}>
    {[[false, people], [true, ai]].map(([value, label]) => {
      const blocked = disabled || Boolean(value && fullJournalNotice);
      return <button key={String(value)} type="button" dir="auto"
        aria-pressed={allowed === value} aria-disabled={blocked || undefined}
        aria-describedby={value ? fullJournalNotice : undefined}
        title={value ? explanation : undefined} aria-description={value ? explanation : undefined} onClick={() => {
          if (!blocked && allowed !== value) change(value);
        }}>{label}</button>;
    })}
  </div>;
}

// Start at the recent conversation. Once a reader inspects a message or
// requests history, incoming replies must not displace the item in focus.
const recentReplyCount = 20;

function DiscussionHistory({ thread, repliesById, endorsements, openTask, resolved }) {
  const { t, formatNumber } = useLanguage();
  const { replies } = thread;
  const [firstReadId, setFirstReadId] = useState(null);
  const first = firstReadId === null ? Math.max(0, replies.length - recentReplyCount)
    : Math.max(0, replies.findIndex(reply => reply.id >= firstReadId));
  const requested = useRef(null);
  const firstRow = useRef(null);
  useLayoutEffect(() => {
    if (requested.current !== firstReadId || firstReadId === null) return;
    requested.current = null;
    const row = firstRow.current;
    if (!row) return;
    row.focus({ preventScroll: true });
    const panel = row.closest('.latex-cloud-review-dock') ?? row.closest('.latex-cloud-threads');
    if (panel) scrollItemIntoView(panel, row);
  }, [firstReadId]);

  function reveal(index) {
    requested.current = replies[index].id;
    setFirstReadId(requested.current);
  }

  return <>
    {first > 0 && <div className="latex-inline-actions latex-cloud-earlier-replies">
      <Button onClick={() => reveal(Math.max(0, first - recentReplyCount))}>
        {t('显示更多回复', 'Show more replies')} · {formatNumber(Math.min(first, recentReplyCount))}
      </Button>
      {first > recentReplyCount && <Button onClick={() => reveal(0)}>
        {t('全部', 'All')} · {formatNumber(replies.length)}
      </Button>}
    </div>}
    {replies.slice(first).map((entry, index) => <div className="latex-cloud-reply" key={entry.id}
      ref={index === 0 ? firstRow : null} tabIndex={-1}
      onFocus={firstReadId === null ? () => setFirstReadId(replies[first].id) : undefined}
      style={{ '--review-tint': sourceReviewAttribution(entry.actor, null, t).color }}>
      <ReviewActor {...entry} compact />
      {entry.reviewDecision && <strong>{t('已记录决定', 'Decision recorded')}</strong>}
      <DiscussionReply entry={entry} endorsement={endorsements.get(entry.id)} previewBody={legacyReviewReplyPreview(entry.body, entry.actor)} />
      {entry.unselectedOptions && <UnselectedOptions entry={entry} repliesById={repliesById} />}
      {entry.actor.kind === 'ai' && <AiReviewAuthorization grant={entry.submittingGrant}
        reportedHostClient={entry.reportedHostClient} hostConnectionNumber={entry.hostConnectionNumber}
        taskId={entry.assistantTaskId} threadId={thread.id} revision={entry.revision} openTask={openTask} />}
    </div>)}
    {thread.state && <div className="latex-cloud-review-latest"><span>{resolved ? t('已标为解决', 'Marked resolved') : t('已重开', 'Reopened')}</span>
      <ReviewActor {...thread.state} compact /></div>}
  </>;
}

function ReviewThread({ thread, location, groupLabel, guestReview, doc, select, dismiss, reply, changeState, canWrite, taskChoice, openTask, focus,
  findReplacement, forgetReplacement, replacementReceipt, savedRevision, isCurrent, verifiedOwner, decisionCard, endorsements, showAiAccess, changeAiAccess,
  openSavedSource, fullJournalNotice, noOpeningNotice, hasReplyDraft, canResolveAtCapacity }) {
  const { t, formatNumber } = useLanguage();
  const resolved = thread.state?.type === 'resolve';
  const blockedReply = fullJournalNotice && !hasReplyDraft;
  const blockedState = resolved ? noOpeningNotice : fullJournalNotice && !canResolveAtCapacity;
  const target = location === undefined && doc ? sourceSelection(doc, thread.anchor) : location;
  const grouped = Boolean(groupLabel);
  const displayRevision = savedRevision ?? thread.replies.findLast(({ actor }) => actor.kind === 'ai')?.revision;
  const overview = useMemo(() => verifiedOwner && buildReviewOverview(thread, displayRevision), [verifiedOwner, thread, displayRevision]);
  const repliesById = useMemo(() => thread.replies.some(reply => reply.unselectedOptions?.length)
    ? new Map(thread.replies.map(reply => [reply.id, reply])) : null, [thread]);
  const long = Boolean(overview) || longReviewDiscussion(thread, grouped);
  const [compact, setCompact] = useState(long);
  const article = useRef(null);
  const attach = useCallback((node) => {
    article.current = node;
    focus?.(node);
  }, [focus]);
  useLayoutEffect(() => {
    const node = article.current;
    // A live reply may make a short thread long without moving the member's current focus.
    if (long && !compact && node && !node.contains(node.ownerDocument.activeElement)) setCompact(true);
  }, [long, compact]);

  const preview = compact ? discussionPreview(thread.body) : thread.body;
  const tint = sourceReviewAttribution(thread.actor, thread.assistantSuggestion?.actor, t).color;
  const citation = <>
    <span><bdi>{target?.path ?? thread.anchor.path}{target && ':' + formatNumber(target.line)}</bdi></span>
    <blockquote dir="auto"><code>{thread.anchor.quote}</code></blockquote>
  </>;
  const openSource = openSavedSource ? <button type="button" className="latex-link-button" onClick={() => openSavedSource(thread)}>
    {t('查看已保存的源码', 'View saved source')}</button> : doc && (target ? <button type="button" className="latex-link-button" onClick={() => {
    const location = sourceSelection(doc, thread.anchor);
    if (location) { select({ ...location, reviewedAnchor: thread.anchor }); dismiss?.(); }
  }}>{t('打开源码选区', 'Open source selection')}</button>
    : <>
      <span className="muted">{t('原批注位置不可用', 'Original comment location unavailable')}</span>
      {findReplacement && <ReviewedThreadReplacement key={savedRevision} threadId={thread.id} doc={doc} load={findReplacement}
        receipt={replacementReceipt} forget={forgetReplacement} isCurrent={isCurrent} select={select} dismiss={dismiss} />}
    </>);
  const ask = !grouped && taskChoice && thread.aiAccess !== false && <Button className="latex-cloud-ask" icon={MessageSquareText}
    disabled={taskChoice.askDisabled} onClick={() => taskChoice.ask(thread.id)}>{t('向 AI 提问', 'Ask AI')}</Button>;
  const picker = reply && taskChoice && <label className="latex-cloud-task-picker">
    <input type="checkbox" checked={taskChoice.checked} disabled={taskChoice.disabled}
      onChange={() => taskChoice.toggle(thread.id)} />{t('用于 AI 任务', 'Use in AI task')}
  </label>;
  const recent = thread.replies.at(-1);
  const technical = !guestReview && <AiReviewAuthorization threadId={thread.id} revision={thread.revision} />;
  const replies = <DiscussionHistory thread={thread} repliesById={repliesById} endorsements={endorsements} openTask={openTask} resolved={resolved} />;
  return <article className="latex-cloud-thread" tabIndex={-1} ref={attach}
    onBlur={long && !compact ? ({ currentTarget, relatedTarget }) => {
      if (!currentTarget.contains(relatedTarget)) setCompact(true);
    } : undefined}
    data-review-thread={thread.id} data-has-overview={overview ? true : undefined} style={{ '--review-tint': tint }} aria-label={groupLabel || discussionPreview(thread.body)}>
    <header><ReviewActor {...thread} compact />
      {standaloneAiComment(thread) && <span className="latex-cloud-review-role">AI</span>}
      {!guestReview && <span className="latex-cloud-review-state" data-resolved={resolved}>{resolved ? t('已解决', 'Resolved') : t('未解决', 'Open')}</span>}
      {showAiAccess && <CommentAiAccess allowed={thread.aiAccess !== false} disabled={!canWrite} hasReplies={thread.replies.length > 0}
        fullJournalNotice={fullJournalNotice}
        change={changeAiAccess && ((allowed) => changeAiAccess(thread, allowed))} />}</header>
    <div className="latex-cloud-review-citation">
      {compact ? <span className="latex-cloud-discussion-preview" dir="auto">{discussionPreview(thread.anchor.quote)}</span> : citation}
    </div>
    {!grouped && <div className="latex-cloud-thread-message">
      <p className={compact ? 'latex-cloud-discussion-preview' : undefined} dir="auto">{reviewText(preview)}</p>
    </div>}
    <div className="latex-cloud-thread-links">
      {!overview && ask}
      {openSource}
    </div>
    {decisionCard?.({ overview, displayRevision, repliesById })}
    {overview && compact && recent && !recent.actor.kind && !recent.reviewDecision &&
      <div className="latex-review-recent-comment"><ReviewActor {...recent} compact />
        <p className="latex-cloud-discussion-preview" dir="auto">{reviewText(discussionPreview(recent.body))}</p>
      </div>}
    {!compact && replies}
    {reply && <div className="latex-inline-actions">
      <Button disabled={!canWrite || Boolean(blockedReply)} aria-describedby={blockedReply ? fullJournalNotice : undefined}
        onClick={() => reply(thread.id)}>{t('回复', 'Reply')}</Button>
      {changeState && !thread.capacityResolved && <Button disabled={!canWrite || Boolean(blockedState)}
        aria-describedby={blockedState ? noOpeningNotice : undefined} onClick={() => changeState({ type: resolved ? 'reopen' : 'resolve', threadId: thread.id })}>
        {resolved ? t('重新打开批注', 'Reopen comment') : t('标为已解决', 'Resolve comment')}</Button>}
      {!overview && picker}
    </div>}
    {compact && <details className="latex-cloud-discussion-details">
      <summary>{overview ? <>{t('讨论记录', 'Discussion history')} · {formatNumber(thread.replies.length)}</> : t('详情', 'Details')}</summary>
      <div className="latex-cloud-discussion-history">
        <p dir="auto">{reviewText(thread.body)}</p>
        <div className="latex-cloud-review-citation">{citation}</div>
        {replies}
      </div>
    </details>}
    {overview && (ask || picker) ? <details className="latex-review-task-actions">
      <summary>{t('更多操作', 'More actions')}</summary>
      <div className="latex-inline-actions">{ask}{picker}</div>
      {technical}
    </details> : technical}
  </article>;
}

function reviewProblem(error, t, readOnly = false) {
  if (error.code === 'project-recovery-read-only') return accountQuotaMessage(error.code, t);
  if (error.code === 'review-session-changed') return readOnly
    ? t('账户会话已变化。请重新打开在线项目。', 'The account session changed. Open online projects again.')
    : t('账户会话已变化。请重新加入协作后重试。', 'The account session changed. Join the room again to review.');
  if (accessChanged(error)) return t('当前账户无法访问此云端审阅。请核对项目权限。', 'Cloud review is unavailable for this account. Check your project access.');
  if (error.code === 'revision-conflict' || error.code === 'revision-changed') return readOnly
    ? t('保存的版本有变化。请从「在线项目」重新打开项目。', 'The saved version changed. Reopen the project from Online projects.')
    : t('云端稿件版本已变化。请核对已保存的稿件，再选择源码。', 'The saved cloud version changed. Check the saved draft and select the source again.');
  if (error.code === 'saved-comment-selection-unmatched') return t('此选区在已保存的版本中不可用。请保存云端版本后重试。',
    'This selection is unavailable in the saved version. Save a cloud version and try again.');
  if (error.code === 'review-source-unavailable' || error.code === 'review-anchor-mismatch') {
    return readOnly ? t('文本选区已变化。请重新选择。', 'The text selection changed. Select it again.')
      : t('当前选区与已保存的源码不符。请保存当前稿，再选择源码。', 'The selection does not match the saved source. Save the current draft and select the source again.');
  }
  if (error.code === 'review-state-conflict') return t('批注状态已变化。请刷新云端审阅后重试。', 'This comment’s status changed. Refresh cloud review before trying again.');
  if (error.code === 'review-ai-access-conflict' || error.code === 'review-client-update-required') return t('AI 访问权限已变化。请核对批注后重试。',
    'AI access changed. Check the comment before trying again.');
  if (error.code === 'guest-reply-unavailable') return t('无法继续回复。请在已保存的源码中选择一段文字，添加新批注。',
    'You can no longer reply here. Select a passage in the saved source to leave a new comment.');
  if (error.code === 'guest-review-limit') return t('此链接的批注额度已用完。请向项目所有者索取邮箱邀请。',
    'This link has reached its comment limit. Ask the owner for an email invitation.');
  if (error.code === 'review-project-limit') return t('此项目已达到云端审阅限额。', 'This project has reached its cloud review limit.');
  if (error.code === 'review-owner-limit') return t('项目所有者已达到云端审阅存储限额。', 'The project owner has reached their cloud review storage limit.');
  if (error.code === 'review-service-limit') return t('云端审阅服务已达到存储限额。', 'The cloud review service has reached its storage limit.');
  if (error.status === 507) return t('云端审阅已达到存储限额。', 'Cloud review has reached its storage limit.');
  if (error.status === 413) return t('云端批注太长。请缩短正文或源码选区。', 'The cloud comment is too large. Shorten the comment or the selected text.');
  return t('未能完成云端审阅请求。', 'Could not complete the cloud review request.');
}

export function CloudReview({ room: { connection, saver, project }, ...props }) {
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const { checkpoint } = connection;
  const capability = useSyncExternalStore(checkpoint.subscribe, checkpoint.getCapability);
  const saved = useSyncExternalStore(saver.subscribe, saver.getState);
  return <ProjectReview {...props} project={project} connection={connection} checkpoint={checkpoint} saver={saver}
    settled={status === 'synced' ? capability : null} saved={saved} sessionChanged={checkpoint.hasSessionChanged()} />;
}

export function SavedProjectReview(props) {
  return <SavedReviewSession key={props.project.id + ':' + props.checkpointOwner} {...props} />;
}

function SavedReviewSession({ active, project: initialProject, checkpointOwner, onAccessLost, onSavedReviewOpened }) {
  const { t } = useLanguage();
  const [sessionLost, setSessionLost] = useState(false);
  const [loadedSavedVersion, setLoadedSavedVersion] = useState(null);
  const [versionStatus, setVersionStatus] = useState('idle');
  const loadedDocument = useRef(null);
  const loadingVersion = useRef(null);
  const project = loadedSavedVersion?.project ?? initialProject;
  const retireSavedSourceSession = useCallback(() => {
    loadingVersion.current?.abort();
    loadedDocument.current?.destroy();
    loadedDocument.current = null;
    setLoadedSavedVersion(null);
    setSessionLost(true);
  }, []);
  const retireTaskSession = useCallback((error) => {
    // A missing task or proposal can share its 404 with a missing project.
    const refused = error.status === 401 && error.code === 'sign-in-required' ||
      error.status === 409 && error.code === 'review-session-changed';
    if (refused) retireSavedSourceSession();
    return refused;
  }, [retireSavedSourceSession]);

  const settled = useMemo(() => ({ checkpointOwner, revision: project.revision }), [checkpointOwner, project.revision]);
  useEffect(() => () => {
    loadingVersion.current?.abort();
    loadedDocument.current?.destroy();
    loadedDocument.current = null;
  }, []);
  useEffect(() => {
    if (sessionLost) onAccessLost?.();
  }, [sessionLost, onAccessLost]);

  async function loadLatestSavedVersion() {
    if (!active || document.hidden || loadingVersion.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadingVersion.current = controller;
    setVersionStatus('loading');
    try {
      const loaded = await readLatestCommenterSavedDocument(project, { checkpointOwner, signal });
      if (signal.aborted) { loaded.doc.destroy(); return; }
      loadedDocument.current?.destroy();
      loadedDocument.current = loaded.doc;
      setLoadedSavedVersion(loaded);
      setVersionStatus('idle');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (accessChanged(error) || error.code === 'not-authorized') retireSavedSourceSession();
      else setVersionStatus('failed');
    } finally {
      if (loadingVersion.current === controller) loadingVersion.current = null;
    }
  }

  if (sessionLost && initialProject.sharedAccess) return null;
  if (sessionLost) return <p role="alert">{t('账户会话已变化。请重新打开在线项目。', 'The account session changed. Open online projects again.')}</p>;
  const commenter = project.role === 'commenter';
  return <ProjectReview active={active} project={project} settled={settled} saved={idleSave} readOnly onSavedReviewOpened={onSavedReviewOpened}
    onAccessLost={commenter ? retireSavedSourceSession : onAccessLost} retireTaskSession={retireTaskSession}
    onSavedSourceAccessLost={retireSavedSourceSession} loadedSavedVersion={loadedSavedVersion}
    loadLatestSavedVersion={commenter ? loadLatestSavedVersion : undefined} versionStatus={versionStatus} />;
}

function ProjectReview({ active, project, connection, checkpoint, saver, settled, saved, sessionChanged, readOnly, onAccessLost, retireTaskSession, onSavedSourceAccessLost, onSavedReviewOpened,
  loadedSavedVersion, loadLatestSavedVersion, versionStatus, doc, reviewPath, reviewFiles, reviewSelection, newComment, cloudCommentBlock, selection, author, localEvidence, select, dismiss, docked, openEvidencePreview, showCloudEvidenceInPdf, showProposalPdf, compileProposal, compileBusy, proposalBuild,
  trialCompiler, focusMcp, focusPending, reviewQueue, directEditList, onSourceReviewComments, worksheetSelection, isWorksheetSelectionCurrent, onWorksheetSelectionClose,
  leaveDiagnosticComment, onReviewStripInfo, onRoomFeed, releaseRoomFeed, readingDiscussion, modeRequest, onReselectStripMode }) {
  const { t, locale, formatNumber } = useLanguage();
  const savedCommenter = readOnly && project.role === 'commenter';
  const guestReview = savedCommenter && project.sharedAccess === true;
  const [reviewMode, setMode] = useState('cloud');
  const diagnosticSelection = reviewSelection?.fromCompilation ? reviewSelection : null;
  const [diagnosticDraft, setDiagnosticDraft] = useState(null);
  const [compileReceipt, setCompileReceipt] = useState(null);
  const mode = diagnosticSelection ? 'cloud' : worksheetSelection ? 'tasks' : reviewMode;
  const clearWorksheetSelection = useRef(null);
  clearWorksheetSelection.current = worksheetSelection ? onWorksheetSelectionClose : null;
  const selectReviewMode = useCallback((next) => {
    if (next !== 'tasks') clearWorksheetSelection.current?.({ restoreFocus: false });
    setMode(next);
  }, []);
  const [taskTarget, setTaskTarget] = useState(null);
  const [acceptedPreview, setAcceptedPreview] = useState(null);
  const [reviewedLocations, setReviewedLocations] = useState(null);
  useEffect(() => { if (focusMcp || focusPending) setMode('tasks'); }, [focusMcp, focusPending]);
  useEffect(() => {
    if (!modeRequest) return;
    if (modeRequest.mode !== 'tasks') clearWorksheetSelection.current?.({ restoreFocus: false });
    setMode(modeRequest.mode);
  }, [modeRequest]);
  const [draft, setDraft] = useState(emptyDraft);
  const [taskDraft, setTaskDraft] = useState(emptyTaskDraft);
  const taskDraftRef = useRef(emptyTaskDraft);
  const taskStorage = useRef(null);
  const draftRef = useRef(emptyDraft);
  const draftStorage = useRef(null);
  const [write, setWrite] = useState({ status: 'idle' });
  const [newThreadAiScope, setNewThreadAiScope] = useState(null);
  const [savedSelection, setSavedSelection] = useState(null);
  const [staleSavedRevision, setStaleSavedRevision] = useState(null);
  const [savedSourceOpen, setSavedSourceOpen] = useState(guestReview);
  const [savedSourceTarget, setSavedSourceTarget] = useState(null);
  const savedSourceSummary = useRef(null);
  const focusedSavedRevision = useRef(null);
  const [composer, focusComposer] = useFocusRequest();
  const handledNewComment = useRef(null);
  const savedCommentDescription = useId();
  const reviewTextId = useId();
  const fullJournalDescription = useId();
  const savedCommentCheck = useRef(null);
  const [reviewThreadsFocus, focusReviewThreads] = useFocusRequest();
  const [focusedThreadId, setFocusedThreadId] = useState(null);
  const [threadFocus, focusThread] = useFocusRequest({ preventScroll: true });
  const [taskComposerFocus, focusTaskComposer] = useFocusRequest();
  const [taskInstructionFocus, setTaskInstructionFocus] = useState(null);
  const writing = useRef(null);
  const checkpointOwner = settled?.checkpointOwner;
  // Once the workbench has opened the review feed, keep source marks in sync while its drawer is closed.
  const feed = useReviewFeed(project.id, connection, (active && mode !== 'local' || Boolean(onSourceReviewComments)) && !sessionChanged, settled, readOnly, guestReview);
  const { read } = feed;
  useEffect(() => {
    if (read.error && accessChanged(read.error)) onAccessLost?.();
  }, [read.error, onAccessLost]);
  const sessionMismatch = sessionChanged || read.error?.code === 'review-session-changed' || write.error?.code === 'review-session-changed';
  // A transient disconnect clears the capability, not the author of local notes.
  const [lastOwner, setLastOwner] = useState(checkpointOwner);
  const localOwner = sessionMismatch ? null : checkpointOwner ?? lastOwner;
  if (localOwner !== lastOwner) setLastOwner(localOwner);
  const localReviewDrafts = useLocalReviewDrafts(doc, author, localOwner);
  const verifiedOwner = !sessionMismatch && read.status === 'ready' && read.projectId === project.id && read.capability === settled && read.connection === connection &&
    read.checkpointOwner === checkpointOwner ? checkpointOwner : null;
  const openedSavedReview = useRef(false);
  useEffect(() => {
    if (!onSavedReviewOpened || !active || !verifiedOwner || openedSavedReview.current) return;
    openedSavedReview.current = true;
    void onSavedReviewOpened();
  }, [active, verifiedOwner, onSavedReviewOpened]);
  const showAiAccess = Boolean(verifiedOwner && read.aiAccessSupported);
  // The negotiated field is accepted only on a verified, complete feed at the exact event limit.
  const reviewJournalFull = Boolean(verifiedOwner && read.capacityResolutionSupported);
  const canResolveAtCapacity = Boolean(reviewJournalFull && !readOnly && !project.sharedAccess &&
    (project.role === 'owner' || project.role === 'editor'));
  const showCompileActivity = Boolean(verifiedOwner && read.aiCompileActivity);
  const signedMcpActivity = verifiedOwner && !savedCommenter && !project.sharedAccess;
  const showMcpActivity = Boolean(signedMcpActivity && read.aiActivity);
  const showReadActivity = Boolean(signedMcpActivity && read.aiReadActivity && !showMcpActivity);
  const showSummaryActivity = Boolean(signedMcpActivity && settled?.automaticCompilation);
  const showActivity = showCompileActivity || showMcpActivity || showReadActivity || showSummaryActivity;
  const savedVersionChanged = savedCommenter && staleSavedRevision === project.revision;
  const markSavedVersionChanged = useCallback(() => {
    setSavedSelection(null);
    setSavedSourceTarget(null);
    setStaleSavedRevision(project.revision);
  }, [project.revision]);
  useLayoutEffect(() => {
    if (!loadedSavedVersion || !verifiedOwner || !savedSourceSummary.current || focusedSavedRevision.current === project.revision) return;
    focusedSavedRevision.current = project.revision;
    savedSourceSummary.current.focus({ preventScroll: true });
  }, [loadedSavedVersion, verifiedOwner, project.revision]);
  const canDiscussSaved = savedCommenter && read.commenterReviewEnabled === true;
  const canCompose = !readOnly || canDiscussSaved;
  const slots = verifiedOwner ? read.discussionSlots : undefined;
  const noReplies = reviewJournalFull || slots === 0;
  const noOpenings = noReplies || slots === 1;
  const noOpeningNotice = canCompose && noOpenings ? fullJournalDescription : undefined;
  const fullJournalNotice = noReplies ? noOpeningNotice : undefined;
  useEffect(() => {
    if (!active || mode !== 'tasks' || !verifiedOwner || taskTarget?.capability !== settled) setTaskTarget(null);
  }, [active, mode, verifiedOwner, taskTarget, settled]);
  const currentDraft = !sessionMismatch && draft.projectId === project.id && (!checkpointOwner || draft.owner === checkpointOwner) ? draft : emptyDraft;
  const { entries, replyTo, pending, decisionDrafts = [] } = currentDraft;
  const threads = useMemo(() => verifiedOwner ? collectThreads(feed.events, read.aiAccessWithdrawals, read.capacityResolutions) : [],
    [verifiedOwner, feed.events, read.aiAccessWithdrawals, read.capacityResolutions]);
  const [currentOnly, setCurrentOnly] = useState(false);
  const reviewIndex = useMemo(() => active && mode === 'cloud' && !diagnosticSelection && doc && reviewFiles && threads.length
    ? indexCloudReviewThreads(doc, threads, reviewFiles) : null, [active, mode, diagnosticSelection, doc, reviewFiles, threads]);
  const currentFile = reviewIndex?.files.find(file => file.path === reviewPath);
  const byFile = reviewIndex && (!currentFile || reviewIndex.files.length > 1 ||
    Object.keys(reviewFiles).some(path => path !== reviewPath && typeof reviewFiles[path] === 'string'));
  const currentTaskDraft = verifiedOwner && taskDraft.owner === verifiedOwner && taskDraft.projectId === project.id ? taskDraft : emptyTaskDraft;
  const { threadIds: selectedTaskThreads, pending: pendingTask } = currentTaskDraft;
  const activeReply = !pending || pending.action.type === 'ai-access' ? replyTo : pending.action.type === 'reply' && pending.action.threadId;
  // An unsent reply stays attached to its thread while the room is being verified.
  const replying = Boolean(activeReply);
  const replyThread = threads.find(({ id }) => id === activeReply);
  const canSeeAiAudience = (thread) => Boolean(showAiAccess && thread);
  const knownReplyAudience = canSeeAiAudience(replyThread);
  const replyAudienceChanged = knownReplyAudience && !pending && !noReplies &&
    replyThread.aiAccessEventId !== currentDraft.replyAiAccessEventId;
  const pendingState = ['resolve', 'reopen', 'resolve-at-capacity'].includes(pending?.action.type) ? pending.action : null;
  const key = pending?.draftKey ?? (pending && pending.action.type !== 'ai-access' ? undefined : replyTo ?? 'new');
  const body = entries.find(([entry]) => entry === key)?.[1] ?? pending?.action.body ?? '';
  const revision = saved.status === 'saved' ? saved.revision : saved.status === 'idle' ? settled?.revision : null;
  const confirmedSavedRevision = saved.status === 'saved' && saved.available !== false ? saved.revision : null;
  const cloudRevision = Math.max(saved.revision ?? 0, settled?.revision ?? 0);
  const detachedSavedRevision = !readOnly && !project.sharedAccess && verifiedOwner && saved.status === 'changed' &&
    saved.available !== false && Number.isSafeInteger(saved.revision) && saved.revision > 0 &&
    saved.revision === cloudRevision ? saved.revision : null;
  const detachedSavedDigest = detachedSavedRevision !== null && project.format === 'yjs-v1' &&
    (project.role === 'owner' || project.role === 'editor') ? saver.getSavedVersionDigest(detachedSavedRevision) : undefined;
  // A newly joined room can know the cloud revision without having a
  // byte-identical Yjs checkpoint. Read that saved version in isolation for
  // trial compilation. Do not claim the live draft was saved or write it.
  const detachedTrialRevision = !readOnly && !project.sharedAccess && verifiedOwner && saved.available !== false &&
    (project.role === 'owner' || project.role === 'editor') && cloudRevision > 0 &&
    (saved.status === 'idle' && settled?.revision === cloudRevision || detachedSavedRevision === cloudRevision)
    ? cloudRevision : null;
  const { subscribe, getAnchor } = reviewSelection ?? emptyReviewSelection;
  const selectedAnchor = useSyncExternalStore(subscribe, getAnchor);
  const roomAnchor = reviewSelection?.isCurrentRoom(project.id, doc, connection, verifiedOwner, settled) ? selectedAnchor : null;
  const confirmedSelection = readOnly
    ? (canDiscussSaved && verifiedOwner && !savedVersionChanged && savedSelection?.revision === settled.revision ? savedSelection : null)
    : roomAnchor && reviewSelection.confirmed(project.id, doc, connection, verifiedOwner, settled, saver);
  const anchor = readOnly ? confirmedSelection?.anchor : roomAnchor;
  const aiSelectionScope = readOnly ? confirmedSelection : roomAnchor && reviewSelection;
  const newThreadAllowsAi = Boolean(showAiAccess && aiSelectionScope && newThreadAiScope?.owner === verifiedOwner &&
    newThreadAiScope.projectId === project.id && newThreadAiScope.selection === aiSelectionScope);
  const savedCommentRevision = !diagnosticSelection && !confirmedSelection && roomAnchor ? detachedSavedRevision : null;
  const checkingSavedComment = write.status === 'checking-saved';
  const canWrite = canCompose && Boolean(verifiedOwner) && currentDraft.owner === verifiedOwner &&
    !pending && !(write.error && accessChanged(write.error));
  const canSubmitComment = canWrite && (replying ? !noReplies && Boolean(replyThread) : !noOpenings);
  const currentDiagnostic = diagnosticDraft && diagnosticDraft.selection === diagnosticSelection &&
    diagnosticDraft.owner === verifiedOwner && (project.role === 'owner' || project.role === 'editor') ? diagnosticDraft : null;
  const diagnosticAdmitted = currentDiagnostic?.ready === true;
  const diagnosticBlocked = currentDiagnostic?.ready === false;
  const deniedCapability = write.deniedCapability;

  useLayoutEffect(() => {
    if (!cloudCommentBlock || !(pending || checkingSavedComment)) return;
    const block = { connection };
    cloudCommentBlock.current = block;
    return () => { if (cloudCommentBlock.current === block) cloudCommentBlock.current = null; };
  }, [cloudCommentBlock, connection, pending, checkingSavedComment]);

  useLayoutEffect(() => {
    if (!diagnosticSelection) {
      if (diagnosticDraft) setDiagnosticDraft(null);
      return;
    }
    if (diagnosticDraft?.selection === diagnosticSelection || !verifiedOwner || currentDraft.owner !== verifiedOwner) return;
    const ready = !pending && !replyTo && !entries.length;
    setDiagnosticDraft({ selection: diagnosticSelection, owner: verifiedOwner, ready });
    if (ready) focusComposer();
  }, [diagnosticSelection, diagnosticDraft, verifiedOwner, currentDraft.owner, entries, pending, replyTo, focusComposer]);

  useEffect(() => {
    if (!verifiedOwner || deniedCapability?.checkpointOwner !== verifiedOwner || deniedCapability === settled) return;
    setWrite((current) => current.deniedCapability === deniedCapability ? { status: 'idle' } : current);
  }, [deniedCapability, settled, verifiedOwner]);

  useEffect(() => {
    if (!canCompose || !verifiedOwner || (draftRef.current.projectId === project.id && draftRef.current.owner === verifiedOwner)) return;
    let current = true;
    void openReviewDraftStorage(project.id, verifiedOwner, { saved: readOnly }).then((storage) => {
      if (!current) return;
      const record = storage?.record ?? emptyDraft;
      const recovered = record.pending && { ...record.pending, owner: verifiedOwner };
      const next = { ...record, projectId: project.id, owner: verifiedOwner, pending: recovered, retainedOnReload: storage?.retainedOnReload };
      draftStorage.current = storage;
      draftRef.current = next;
      setDraft(next);
      setWrite({ status: recovered ? 'retry' : 'idle' });
    });
    return () => { current = false; };
  }, [project.id, verifiedOwner, readOnly, canCompose]);

  useEffect(() => {
    if (readOnly || !verifiedOwner || taskDraftRef.current.projectId === project.id && taskDraftRef.current.owner === verifiedOwner) return;
    let current = true;
    void openAiTaskDraftStorage(project.id, verifiedOwner).then((storage) => {
      if (!current) return;
      const next = { ...(storage?.record ?? emptyTaskDraft), projectId: project.id, owner: verifiedOwner,
        retainedOnReload: storage?.retainedOnReload ?? false };
      taskStorage.current = storage;
      taskDraftRef.current = next;
      setTaskDraft(next);
    });
    return () => { current = false; };
  }, [project.id, verifiedOwner, readOnly]);

  function updateTaskDraft(owner, change) {
    const current = taskDraftRef.current;
    if (!owner || current.owner !== owner || current.projectId !== project.id) return false;
    const patch = change(current);
    if (!patch) return false;
    const next = { ...current, ...patch };
    next.retainedOnReload = taskStorage.current?.save(next) ?? false;
    taskDraftRef.current = next;
    setTaskDraft(next);
    return true;
  }

  useEffect(() => () => writing.current?.abort(), []);
  useLayoutEffect(() => () => savedCommentCheck.current?.abort(),
    [active, mode, reviewSelection, settled, detachedSavedRevision, noOpenings]);
  useEffect(() => {
    if (!sessionMismatch || !writing.current) return;
    writing.current.abort();
    setWrite((value) => value.status === 'saving' ? { status: 'retry' } : value);
  }, [sessionMismatch]);

  const updateDraft = useCallback((patch) => {
    savedCommentCheck.current?.abort();
    const next = { ...draftRef.current, ...patch };
    // Keep the pending action and its input together before starting an HTTP write.
    next.retainedOnReload = draftStorage.current?.save(next) ?? false;
    draftRef.current = next;
    setDraft(next);
  }, []);

  function updateDecisionDraft(item) {
    const current = draftRef.current;
    if (!verifiedOwner || verifiedOwner !== current.owner || project.id !== current.projectId ||
        readOnly || project.role !== 'owner' || current.pending) return;
    const remaining = (current.decisionDrafts ?? []).filter(entry => !sameDecisionTopic(entry, item));
    if (item.reason.trim()) remaining.push(item);
    updateDraft({ decisionDrafts: remaining });
  }

  useEffect(() => {
    if (readOnly || !active || !newComment || handledNewComment.current === newComment || newComment.anchor !== reviewSelection) return;
    if (!newComment.hasFocus()) {
      handledNewComment.current = newComment;
      return;
    }
    if (mode !== 'cloud') {
      selectReviewMode('cloud');
      return;
    }
    if (!verifiedOwner || currentDraft.owner !== verifiedOwner) return;
    handledNewComment.current = newComment;
    if (!canWrite || !roomAnchor || checkingSavedComment) return;
    if (replyTo) updateDraft({ replyTo: null, replyAiAccessEventId: undefined });
    focusComposer();
  }, [active, readOnly, newComment, reviewSelection, mode, selectReviewMode, verifiedOwner, currentDraft.owner,
    canWrite, roomAnchor, checkingSavedComment, replyTo, updateDraft, focusComposer]);

  async function send(operation) {
    if (!canCompose || !operation || writing.current || !verifiedOwner || currentDraft.owner !== verifiedOwner || operation.owner !== verifiedOwner ||
        (readOnly && operation.action.type !== 'thread' && operation.action.type !== 'reply' && operation.action.type !== 'ai-access')) return;
    const checking = draftRef.current.pending?.id === operation.id;
    const capacityResolution = operation.action.type === 'resolve-at-capacity';
    if (capacityResolution && !canResolveAtCapacity) {
      if (checking) void feed.refresh();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    updateDraft({ pending: operation });
    setWrite({ status: 'saving' });
    if (operation.action.type !== 'ai-access') setCompileReceipt(null);
    try {
      const event = await postAccountReview(project.id, operation.id, operation.action, {
        signal, checkpointOwner: operation.owner, guestReview, guestActorId: guestReview ? feed.events[0]?.actor.id : undefined,
      });
      if (signal.aborted || draftRef.current.owner !== operation.owner || draftRef.current.projectId !== project.id) return;
      feed.confirm(event);
      if (operation.compileHistoryId && event.type === 'thread') setCompileReceipt({ projectId: project.id, owner: operation.owner,
        marker: { threadId: event.threadId, revision: event.revision, historyId: operation.compileHistoryId } });
      updateDraft({ pending: null, entries: draftRef.current.entries.filter(([entry]) => entry !== operation.draftKey),
        decisionDrafts: remainingDecisionDrafts(draftRef.current.decisionDrafts, operation.action, event) });
      if (operation.action.type === 'thread') {
        setNewThreadAiScope(null);
        if (readOnly) setSavedSelection(null);
      }
      setWrite({ status: 'saved' });
      void feed.refresh(event.type === 'ai-access' ? undefined : event.id);
    } catch (error) {
      if (signal.aborted || draftRef.current.owner !== operation.owner || draftRef.current.projectId !== project.id) return;
      const busy = error.code === 'snapshot-writes-busy';
      const unconfirmed = !error.status || error.status === 408 || error.status === 429 ||
        error.status >= 500 && error.status !== 507;
      const missingCapacityProfile = capacityResolution && ['review-input', 'review-client-update-required'].includes(error.code);
      if (busy || unconfirmed || checking && missingCapacityProfile) {
        setWrite({ status: busy ? 'busy' : 'retry' });
        if (missingCapacityProfile) void feed.refresh();
      } else {
        const denied = accessChanged(error);
        const savedConflict = savedCommenter && operation.action.type === 'thread' && error.code === 'revision-conflict';
        const newerSavedRevision = savedConflict && (error.currentRevision === undefined
          ? operation.action.revision === project.revision : error.currentRevision > project.revision);
        const guestReplyBlocked = guestReview && operation.action.type === 'reply' &&
          ['review-state-conflict', 'review-ai-access-conflict', 'review-client-update-required'].includes(error.code);
        const problem = guestReplyBlocked ? { code: 'guest-reply-unavailable' }
          : savedConflict && !newerSavedRevision ? { code: 'review-anchor-mismatch' } : error;
        // A permission failure on a replay says nothing about the earlier write.
        if (checking && denied) setWrite({ status: 'retry', error });
        else {
          if (error.code !== 'review-session-changed') updateDraft({ pending: null });
          const admitted = denied && checkpoint?.getCapability();
          // A late refusal scopes to the current verified admission when it belongs to the same session.
          setWrite({ status: 'rejected', error: problem, ...(denied && error.code !== 'review-session-changed' && {
            deniedCapability: admitted?.checkpointOwner === operation.owner ? admitted : settled,
          }) });
        }
        if (savedCommenter && denied) onSavedSourceAccessLost?.();
        else if (missingCapacityProfile || ['review-state-conflict', 'review-ai-access-conflict', 'review-client-update-required',
          'review-project-limit'].includes(error.code) || denied) void feed.refresh();
        if (newerSavedRevision) markSavedVersionChanged();
        else if (readOnly && error.code === 'revision-conflict') setSavedSelection(null);
      }
    } finally { if (writing.current === controller) writing.current = null; }
  }

  function begin(action, draftKey) {
    if (!canWrite) return;
    if (noOpenings && (action.type === 'thread' || action.type === 'reopen')) return;
    if (noReplies && !(action.type === 'resolve' && (!reviewJournalFull || canResolveAtCapacity) ||
        action.type === 'ai-access' && action.aiAccess === false)) return;
    if (action.type === 'thread' && showAiAccess) action = { ...action, aiAccess: newThreadAllowsAi };
    if (action.type === 'resolve' && canResolveAtCapacity) action = { ...action, type: 'resolve-at-capacity' };
    const compileHistoryId = action.type === 'thread' && diagnosticSelection && isRoomHistoryId(settled?.historyId) ? settled.historyId : undefined;
    void send({ id: newId(), owner: checkpointOwner, action, draftKey, ...(compileHistoryId && { compileHistoryId }) });
  }

  async function beginSavedComment(message, draftKey, targetRevision) {
    if (!canSubmitComment || writing.current || savedCommentCheck.current) return;
    const originalDraft = draftRef.current;
    const controller = new AbortController();
    const { signal } = controller;
    savedCommentCheck.current = controller;
    const stop = reviewSelection.subscribe(() => {
      if (!reviewSelection.getAnchor()) controller.abort();
    });
    setWrite({ status: 'checking-saved' });
    try {
      const target = await withVerifiedSavedDocument(targetRevision, signal, (savedDoc) =>
        reviewSelection.confirmedOnSavedDocument(savedDoc, targetRevision, verifiedOwner, settled));
      signal.throwIfAborted();
      if (draftRef.current !== originalDraft) return;
      if (!target) {
        throw Object.assign(new Error('The selection is not in the saved source.'), { code: 'saved-comment-selection-unmatched' });
      }
      savedCommentCheck.current = null;
      begin({ type: 'thread', ...target, body: message }, draftKey);
    } catch (error) {
      if (!signal.aborted) {
        const problem = error.code === 'not-authorized' ? { code: 'saved-selection-access-denied' } : error;
        const denied = accessChanged(problem);
        setWrite({ status: 'rejected', error: problem, ...(denied && { deniedCapability: settled }) });
        if (denied) void feed.refresh();
      }
    } finally {
      stop();
      if (savedCommentCheck.current === controller) {
        savedCommentCheck.current = null;
        setWrite((current) => current.status === 'checking-saved' ? { status: 'idle' } : current);
      }
    }
  }

  function submit(event) {
    event.preventDefault();
    if (!canSubmitComment || savedCommentCheck.current) return;
    const message = body.trim();
    if (!message || !message.isWellFormed() || diagnosticSelection && (!diagnosticAdmitted || replyThread)) return;
    if (replyThread) {
      if (replyAudienceChanged) {
        updateDraft({ replyAiAccessEventId: replyThread.aiAccessEventId });
        setWrite({ status: 'idle' });
        return;
      }
      begin({ type: 'reply', threadId: replyThread.id, body: message,
        ...(knownReplyAudience && { expectedAiAccessEventId: currentDraft.replyAiAccessEventId }) }, key);
    } else {
      const target = readOnly ? confirmedSelection : reviewSelection?.confirmed(project.id, doc, connection, verifiedOwner, settled, saver);
      if (target) begin({ type: 'thread', ...target, body: message }, key);
      else if (savedCommentRevision) void beginSavedComment(message, key, savedCommentRevision);
    }
  }

  function mayChangeAiAccess(thread) {
    return showAiAccess && thread && (!readOnly && project.role === 'owner' ||
      (thread.actor.kind !== 'ai' || standaloneAiComment(thread)) &&
      thread.actor.id === read.viewerMemberId);
  }

  function changeAiAccess(thread, aiAccess) {
    if (!mayChangeAiAccess(thread) || (thread.aiAccess !== false) === aiAccess) return;
    begin({ type: 'ai-access', threadId: thread.id, aiAccess, expectedAiAccessEventId: thread.aiAccessEventId });
  }

  function composeReply(threadId) {
    const current = draftRef.current;
    if (current.replyTo !== threadId) {
      const fresh = !current.entries.some(([id, text]) => id === threadId && text.trim());
      const thread = fresh && threads.find(({ id }) => id === threadId);
      updateDraft({ replyTo: threadId, replyAiAccessEventId: canSeeAiAudience(thread) ? thread.aiAccessEventId : undefined });
    }
    focusComposer();
  }

  function toggleTaskThread(id) {
    updateTaskDraft(verifiedOwner, ({ threadIds, pending, decisionDelegateThreadId, compileThread }) => {
      if (pending || compileThread) return null;
      if (threadIds.includes(id)) return { threadIds: threadIds.filter((entry) => entry !== id),
        ...(decisionDelegateThreadId === id && { decisionDelegateThreadId: undefined }) };
      const thread = threads.find((entry) => entry.id === id);
      return thread && thread.aiAccess !== false && threadIds.length < maxAiTaskThreads ? { threadIds: [...threadIds, id] } : null;
    });
  }

  function openTasks(instructionFocus = null) {
    setTaskInstructionFocus(instructionFocus);
    setMode('tasks');
    focusTaskComposer();
  }

  function askAboutThread(id) {
    const current = taskDraftRef.current;
    const thread = threads.find((entry) => entry.id === id);
    if (!thread || thread.aiAccess === false || !verifiedOwner || current.owner !== verifiedOwner || current.projectId !== project.id ||
        !canAskAboutThread(current, id)) return;
    const fresh = !taskDraftOccupied(current);
    if (!current.pending && !current.threadIds.includes(id)) {
      updateTaskDraft(verifiedOwner, ({ threadIds }) => ({ threadIds: [...threadIds, id] }));
    }
    openTasks(fresh ? { capability: settled, role: project.role, draft: taskDraftRef.current } : null);
  }

  function compileThreadCurrent(marker) {
    if (!isVerifiedReviewRoom() || project.sharedAccess || !(project.role === 'owner' || project.role === 'editor') ||
        !hasVerifiedSavedRevision(marker.revision) || !isSavedDigest(saver.getConfirmedSavedDigest())) return false;
    return compileThreadMatches(marker, threads.find(({ id }) => id === marker.threadId), settled.historyId, marker.revision, doc);
  }

  const currentCompileReceipt = compileReceipt?.projectId === project.id && compileReceipt.owner === verifiedOwner ? compileReceipt.marker : null;
  const currentCompileThread = currentCompileReceipt && threads.find(({ id }) => id === currentCompileReceipt.threadId);
  function prepareCompileTask() {
    const current = taskDraftRef.current;
    if (!currentCompileReceipt || currentCompileThread?.aiAccess === false || current.owner !== verifiedOwner || current.projectId !== project.id ||
        !compileThreadCurrent(currentCompileReceipt)) return;
    if (taskDraftOccupied(current)) {
      leaveDiagnosticComment?.({ restoreFocus: false });
      openTasks();
      return;
    }
    if (!updateTaskDraft(verifiedOwner, () => ({ compileThread: currentCompileReceipt, threadIds: [currentCompileReceipt.threadId] }))) return;
    leaveDiagnosticComment?.({ restoreFocus: false });
    setCompileReceipt(null);
    openTasks({ capability: settled, role: project.role, draft: taskDraftRef.current });
  }

  function openTaskThreads() {
    selectReviewMode('cloud');
    focusReviewThreads();
  }

  const attachThreadFocus = useCallback((node) => {
    const file = node?.closest('.latex-review-file');
    if (file) file.open = true;
    const disclosure = node?.closest('.latex-cloud-suggestion-details');
    if (disclosure) disclosure.open = true;
    const discussion = node?.querySelector(':scope > .latex-cloud-discussion-details');
    if (discussion && !node.hasAttribute('data-has-overview')) discussion.open = true;
    threadFocus.current = node;
  }, [threadFocus]);

  const openThread = useCallback((id, { requireOpen = false } = {}) => {
    const target = verifiedOwner && threads.find(thread => thread.id === id);
    if (!target || (requireOpen && target.state?.type === 'resolve')) return false;
    if (currentOnly && currentReviewPath(doc, target.anchor) !== reviewPath) setCurrentOnly(false);
    if (focusedThreadId === id) attachThreadFocus(threadFocus.current);
    setFocusedThreadId(id);
    selectReviewMode('cloud');
    focusThread();
    return true;
  }, [verifiedOwner, threads, currentOnly, doc, reviewPath, focusedThreadId, attachThreadFocus, threadFocus, focusThread, selectReviewMode]);

  useLayoutEffect(() => {
    if (!active || mode !== 'cloud') return;
    const thread = threadFocus.current;
    const panel = thread?.closest(docked ? '.latex-cloud-review-dock' : '.latex-cloud-threads');
    if (panel) {
      scrollItemIntoView(panel, thread);
      if (docked) {
        const heading = panel.querySelector(':scope > .latex-cloud-panel-heading');
        const covered = heading && heading.getBoundingClientRect().bottom + 8 - thread.getBoundingClientRect().top;
        if (covered > 0) panel.scrollTop -= covered;
      }
    }
  }, [active, mode, docked, focusedThreadId, threadFocus]);

  function openReplyTask(id) {
    if (!verifiedOwner) return;
    setTaskTarget({ id, capability: settled });
    setMode('tasks');
  }

  const isVerifiedReviewRoom = useCallback(() => {
    return Boolean(verifiedOwner) && connection.getStatus() === 'synced' && !checkpoint.hasSessionChanged() &&
      checkpoint.getCapability() === settled && !doc.isDestroyed;
  }, [verifiedOwner, connection, checkpoint, settled, doc]);

  // The mounted feed keeps source marks current even while the drawer is closed.
  // Share its verified events with the workbench, but only mark visible discussions read.
  useEffect(() => {
    if (!verifiedOwner || !onRoomFeed) return;
    const visible = readingDiscussion && mode === 'cloud';
    const share = () => onRoomFeed(settled, read.viewerMemberId, feed.events, visible && !document.hidden);
    share();
    if (!visible) return;
    document.addEventListener('visibilitychange', share);
    return () => document.removeEventListener('visibilitychange', share);
  }, [onRoomFeed, verifiedOwner, settled, read.viewerMemberId, feed.events, readingDiscussion, mode]);
  useEffect(() => () => releaseRoomFeed?.(settled), [settled, releaseRoomFeed]);

  const openedNotice = useRef(null);
  useEffect(() => {
    if (active && modeRequest?.threadId && modeRequest !== openedNotice.current && openThread(modeRequest.threadId)) {
      openedNotice.current = modeRequest;
    }
  }, [active, modeRequest, openThread]);

  const unresolved = useMemo(() => threads.filter(thread => thread.state?.type !== 'resolve').length, [threads]);
  const lastAiReply = useMemo(() => feed.events.findLast(event => event.type === 'reply' && event.actor.kind === 'ai')?.id ?? 0, [feed.events]);
  useLayoutEffect(() => {
    if (!onReviewStripInfo) return;
    onReviewStripInfo(isVerifiedReviewRoom() ? {
      connection, checkpointOwner: verifiedOwner, isCurrent: isVerifiedReviewRoom, unresolved, lastAiReply,
    } : null);
    return () => onReviewStripInfo(null);
  }, [connection, isVerifiedReviewRoom, lastAiReply, onReviewStripInfo, unresolved, verifiedOwner]);

  const hasVerifiedSavedRevision = useCallback((targetRevision) => {
    if (!isVerifiedReviewRoom() || settled.revision > targetRevision) return false;
    const current = saver.getState();
    return current.status === 'saved' && current.available !== false && current.revision === targetRevision;
  }, [isVerifiedReviewRoom, settled, saver]);

  async function withVerifiedSavedDocument(targetRevision, signal, inspect, confirmProject) {
    const knownDigest = () => saver.getSavedVersionDigest(targetRevision);
    const expectedDigest = knownDigest();
    function check() {
      signal.throwIfAborted();
      const current = saver.getState();
      if (!isVerifiedReviewRoom() || checkpoint.getHistoryIssue?.()) {
        throw Object.assign(new Error('The account room changed.'), { code: 'review-session-changed' });
      }
      if (targetRevision !== detachedSavedRevision || current.revision !== targetRevision || current.available === false ||
          (current.status !== 'saved' && current.status !== 'changed') || knownDigest() !== expectedDigest) {
        throw Object.assign(new Error('The saved version changed.'), { code: 'revision-conflict' });
      }
    }

    check();
    const { doc: savedDoc, draft } = await readSavedAccountDocument({ id: project.id, revision: targetRevision }, {
      checkpointOwner: verifiedOwner, expectedDigest, signal,
    }, confirmProject);
    try {
      check();
      return inspect(savedDoc, draft);
    } finally { savedDoc.destroy(); }
  }

  function verifySavedTaskThreads(targetRevision, selectedThreads, signal) {
    return withVerifiedSavedDocument(targetRevision, signal, (savedDoc) => {
      if (!selectedThreads.every(({ revision, anchor }) => revision <= targetRevision && resolveCloudReviewAnchor(savedDoc, anchor))) {
        throw Object.assign(new Error('A selected comment no longer matches the saved source.'), { code: 'review-anchor-mismatch' });
      }
    });
  }

  const currentTrialRevision = useCallback((targetRevision) =>
    hasVerifiedSavedRevision(targetRevision) && !doc.store.pendingStructs && !doc.store.pendingDs,
  [hasVerifiedSavedRevision, doc]);

  const previewSharedCompilation = useCallback((targetRevision, signal, onCompile, onReadProgress) => compileSharedSavedPreview({
    project, connection, checkpoint, saver, capability: settled,
    compile: trialCompiler.compile, onCompile, onReadProgress,
  }, targetRevision, signal), [project, connection, checkpoint, saver, settled, trialCompiler]);

  const replacementScope = useMemo(() => verifiedOwner && confirmedSavedRevision && {
    projectId: project.id, connection, doc, settled, revision: confirmedSavedRevision,
  }, [verifiedOwner, confirmedSavedRevision, project.id, connection, doc, settled]);
  useEffect(() => {
    setReviewedLocations((current) => current?.scope === replacementScope ? current : null);
  }, [replacementScope]);
  const replacementReceipts = useMemo(() => {
    const receipts = new Map();
    if (!replacementScope || reviewedLocations?.scope !== replacementScope) return receipts;
    for (const thread of threads) {
      const entry = reviewedLocations.entries.get(thread.id);
      if (entry && entry.original === thread.anchor && entry.stateId === thread.state?.id) receipts.set(thread.id, entry.result);
    }
    return receipts;
  }, [replacementScope, reviewedLocations, threads]);
  const sourceThreads = useMemo(() => threads.flatMap(({ id, anchor, state, actor, assistantSuggestion, replies }) => {
    if (state?.type === 'resolve') return [];
    const receipt = replacementReceipts.get(id);
    const replacements = receipt?.sourceMarksVerified ? receipt.replacements : [];
    const attribution = sourceReviewAttribution(actor, assistantSuggestion?.actor, t, formatNumber);
    const participants = replies.map(entry => sourceReviewAttribution(entry.actor, null, t));
    return [{ id, anchor, attribution, participants }, ...replacements.map((replacement) => ({
      id, anchor: replacement, revision: receipt.revision, attribution, participants,
    }))];
  }), [threads, replacementReceipts, t, formatNumber]);
  useLayoutEffect(() => {
    if (!onSourceReviewComments) return;
    if (!isVerifiedReviewRoom() || !sourceThreads.length) {
      onSourceReviewComments(null);
      return;
    }
    const isCurrentMark = ({ revision }) => revision === undefined || currentTrialRevision(revision);
    onSourceReviewComments({ connection, threads: sourceThreads, isCurrent: isVerifiedReviewRoom, isCurrentMark,
      openThread(id, replacement) {
        const target = sourceThreads.find((thread) => thread.id === id &&
          (replacement ? thread.anchor === replacement : thread.revision === undefined));
        return Boolean(target && isVerifiedReviewRoom() && isCurrentMark(target) &&
          sourceSelection(doc, target.anchor) && openThread(id));
      },
    });
    return () => onSourceReviewComments(null);
  }, [onSourceReviewComments, connection, doc, sourceThreads, isVerifiedReviewRoom, currentTrialRevision, openThread]);

  const verifiedSavedSource = useCallback((path, targetRevision) => {
    if (!hasVerifiedSavedRevision(targetRevision)) return null;
    const file = projectMaps(doc).files.get(path);
    return file instanceof Y.Text ? file.toString() : null;
  }, [hasVerifiedSavedRevision, doc]);

  const readSavedBinary = useCallback((path, targetRevision) => {
    if (!hasVerifiedSavedRevision(targetRevision) || doc.store.pendingStructs || doc.store.pendingDs) return null;
    const file = projectMaps(doc).files.get(path);
    return file instanceof Uint8Array ? file : null;
  }, [hasVerifiedSavedRevision, doc]);

  const worksheetHandoff = worksheetSelection && {
    selection: worksheetSelection,
    isCurrent(targetRevision) {
      return active && !readOnly && project.role === 'owner' && Number.isSafeInteger(targetRevision) && targetRevision > 0 &&
        targetRevision === cloudRevision && hasVerifiedSavedRevision(targetRevision) && !doc.store.pendingStructs && !doc.store.pendingDs &&
        isWorksheetSelectionCurrent?.() && matchesCurrentSource(doc, worksheetSelection);
    },
    matchesThread(thread) {
      const { path, from, to, quote } = worksheetSelection;
      if (thread?.anchor?.path !== path || thread.anchor.quote !== quote) return false;
      const resolved = resolveCloudReviewAnchor(doc, thread.anchor);
      return resolved?.from === from && resolved.to === to;
    },
    close(options) {
      if (!options.restoreFocus) setMode('tasks');
      onWorksheetSelectionClose?.(options);
    },
  };

  async function findReviewedReplacement(threadId, signal) {
    const thread = threads.find(({ id }) => id === threadId);
    const scope = replacementScope;
    const requireCurrent = () => {
      signal.throwIfAborted();
      if (!scope || !thread || !currentTrialRevision(scope.revision)) {
        throw Object.assign(new Error('Saved review source changed.'), { code: 'revision-conflict' });
      }
    };
    requireCurrent();
    try {
      const response = await readReviewedThreadLocations(project.id, {
        threadId, expectedRevision: scope.revision, checkpointOwner: verifiedOwner, signal,
      });
      requireCurrent();
      const sourceId = cloudReviewAnchorSourceId(thread.anchor);
      const replacements = response.replacements.filter((anchor) => {
        if (anchor.path !== currentReviewPath(doc, thread.anchor) || anchor.sourceId !== sourceId) return false;
        const location = resolveCloudReviewAnchor(doc, anchor);
        return Boolean(location && location.from === anchor.from && location.to === anchor.to);
      });
      const result = { ...response, replacements };
      setReviewedLocations((current) => {
        const entries = new Map(current?.scope === scope ? current.entries : []);
        entries.set(threadId, { original: thread.anchor, stateId: thread.state?.id, result });
        return { scope, entries };
      });
      return result;
    } catch (error) {
      if (!signal.aborted && accessChanged(error)) {
        setReviewedLocations((current) => current?.scope === scope ? null : current);
        void feed.refresh();
      }
      throw error;
    }
  }

  function forgetReviewedReplacement(threadId, result) {
    setReviewedLocations((current) => {
      if (current?.scope !== replacementScope || current?.entries.get(threadId)?.result !== result) return current;
      const entries = new Map(current.entries);
      entries.delete(threadId);
      return { scope: current.scope, entries };
    });
  }

  async function withReviewScope(isCurrent, signal, work) {
    const retired = new AbortController();
    const scoped = AbortSignal.any([signal, retired.signal]);
    const check = () => { if (!isCurrent()) retired.abort(); };
    check();
    scoped.throwIfAborted();
    const unsubscribe = [connection.subscribe(check), checkpoint.subscribe(check), saver.subscribe(check)];
    try {
      const result = await work(scoped);
      check();
      scoped.throwIfAborted();
      return result;
    } finally {
      for (const stop of unsubscribe) stop();
    }
  }

  function compileTrial(candidate, targetRevision, signal) {
    return withReviewScope(() => currentTrialRevision(targetRevision), signal,
      (current) => trialCompiler.compile(candidate, current, true));
  }

  function currentDetachedSavedRevision(targetRevision) {
    if (targetRevision !== detachedTrialRevision || !isVerifiedReviewRoom() || checkpoint.getHistoryIssue?.() ||
        settled.revision > targetRevision) return false;
    const current = saver.getState();
    if (current.available === false) return false;
    if (current.status === 'idle') return settled.revision === targetRevision && !detachedSavedDigest;
    return current.revision === targetRevision && (current.status === 'saved' || current.status === 'changed') &&
      saver.getSavedVersionDigest(targetRevision) === detachedSavedDigest;
  }

  async function withDetachedSavedReview(targetRevision, signal, work) {
    try {
      return await withReviewScope(() => currentDetachedSavedRevision(targetRevision), signal, work);
    } catch (error) {
      const problem = error.code === 'not-authorized' ? { code: 'saved-selection-access-denied' } : error;
      if (!signal.aborted && accessChanged(problem)) void feed.refresh();
      throw Object.assign(new Error(reviewProblem(problem, t)), { code: problem.code });
    }
  }

  function verifyDetachedTrialAccess(targetRevision, signal, readSource) {
    return withDetachedSavedReview(targetRevision, signal, async (current) => {
      const checking = AbortSignal.any([current, AbortSignal.timeout(15_000)]);
      await verifySavedCompilationProject(project.id, targetRevision, checking);
      checking.throwIfAborted();
      if (readSource) {
        const { doc: savedDoc, draft } = await readSavedAccountDocument({ id: project.id, revision: targetRevision }, {
          checkpointOwner: verifiedOwner, expectedDigest: detachedSavedDigest, signal: current,
        });
        savedDoc.destroy();
        return draft;
      }
      await verifySavedAccountSession(project.id, verifiedOwner, { signal: checking });
    });
  }

  function readSavedProposalSource(proposal, signal) {
    const { baseRevision, changes } = proposal;
    return withDetachedSavedReview(baseRevision, signal, (current) => withVerifiedSavedDocument(baseRevision, current, (_doc, draft) => {
      const locations = new Map();
      for (const change of changes) {
        const location = proposalChangeLocation(draft.files[change.path], change, true);
        if (location) locations.set(change.id, location);
      }
      return locations;
    }, (checking) => verifySavedCompilationProject(project.id, baseRevision, checking)));
  }

  function previewAccepted(decision, trial) {
    if (!isVerifiedReviewRoom()) return;
    setAcceptedPreview({ revision: decision.revision, trial, capability: settled, expires: performance.now() + 10_000 });
  }

  useEffect(() => {
    if (!acceptedPreview) return;
    const { revision, trial, capability, expires } = acceptedPreview;
    const clear = () => setAcceptedPreview((request) => request === acceptedPreview ? null : request);
    const ownsRoom = () => connection.getStatus() === 'synced' && !checkpoint.hasSessionChanged() &&
      checkpoint.getCapability() === capability && !doc.isDestroyed;
    const current = () => {
      const state = saver.getState();
      return ownsRoom() && !doc.store.pendingStructs && !doc.store.pendingDs && state.available !== false &&
        state.revision === revision && (state.status === 'saved' || state.status === 'changed');
    };
    const remaining = expires - performance.now();
    if (!trialCompiler || !ownsRoom() || capability !== settled || sessionMismatch || saved.revision > revision || remaining <= 0) {
      clear();
    } else if (current()) {
      clear();
      // The room applies the Yjs patch before announcing the saved head. Other live edits may still be pending.
      trialCompiler.showAcceptedPreview({ current, trial });
    } else {
      const timer = setTimeout(clear, remaining);
      return () => clearTimeout(timer);
    }
  }, [acceptedPreview, checkpoint, connection, doc, saved, saver, sessionMismatch, settled, trialCompiler]);

  const previewTaskContext = useCallback((thread, revision, citationScope, key) => {
    const { path } = thread.anchor;
    const source = verifiedSavedSource(path, revision);
    if (source === null) return null;
    const span = resolveCloudReviewAnchor(doc, thread.anchor);
    if (span?.source !== source) return null;

    const excerpt = taskSourceExcerpt(source, span.from, span.to);
    const context = { prefix: source.slice(excerpt.from, span.from), suffix: source.slice(span.to, excerpt.to),
      ...sourceLineRange(source, excerpt.from, excerpt.to) };
    if (citationScope !== taskCitationDocumentScope) return { ...context, keys: [] };

    const citations = new Map();
    for (const item of scopedSourceCitationKeys(source, path, excerpt)) {
      // The MCP citation tool accepts keys of up to 128 UTF-16 units and resolves their first scoped occurrence.
      if (item.key.length <= 128 && !citations.has(item.key)) citations.set(item.key, item.citation.to);
    }
    let entry;
    if (citations.has(key)) {
      try { entry = readTaskCitationEntry(snapshot(doc), { path, to: citations.get(key) }, key); }
      catch (error) { if (!error.code?.startsWith('citation-')) throw error; }
    }
    return { ...context, keys: [...citations.keys()], entry };
  }, [verifiedSavedSource, doc]);

  async function openEvidenceSource({ evidence, revision, chartAnchorVerified }, thread, signal, closeEvidence) {
    if (!isVerifiedReviewRoom()) return false;
    const { anchor } = evidence;
    const { path, from, to } = anchor;
    const files = projectMaps(doc).files;
    const file = files.get(path);
    if (!(file instanceof Y.Text)) return false;
    const source = file.toString();
    const digest = await reviewEvidenceDigest(source);
    signal.throwIfAborted();
    const isCurrent = () => {
      if (!isVerifiedReviewRoom() || files.get(path) !== file || file.toString() !== source) return false;
      if (evidence.source.kind !== 'chart') return true;
      if (chartAnchorVerified && currentTrialRevision(revision)) return true;
      const original = thread?.anchor;
      const selected = original?.path === path && resolveCloudReviewAnchor(doc, original);
      return selected?.from === from && selected.to === to;
    };
    if (!isCurrent() || !matchesCloudTaskEvidenceAnchor(anchor, source, digest)) return false;
    const target = editorSelection(path, source, from, to);
    if (!target) return false;
    // Retire the native modal before the workbench moves editor focus.
    closeEvidence();
    select({ ...target, evidenceNavigation: { connection, isCurrent } });
    return true;
  }

  function locateCloudEvidence(request, signal) {
    return hasVerifiedSavedRevision(request.record.revision) &&
      showCloudEvidenceInPdf({ ...request, capability: settled }, signal);
  }

  function locateTaskRead({ path, revision, fromLine, toLine }) {
    const source = verifiedSavedSource(path, revision);
    const range = sourceSpanForLines(source, fromLine, toLine);
    return range && { source, ...range };
  }

  function previewTaskSourceRange(thread, { revision, fromLine, toLine }) {
    const path = thread.anchor.path;
    const source = verifiedSavedSource(path, revision);
    if (source === null || resolveCloudReviewAnchor(doc, thread.anchor)?.source !== source) return { problem: 'anchor' };
    const span = sourceSpanForLines(source, fromLine, toLine);
    if (!span || span.to <= span.from) return { problem: 'lines' };
    if (span.to - span.from > maxPreparedSourceUnits) return { problem: 'length' };
    return { path, text: source.slice(span.from, span.to) };
  }

  function openTaskRead(read) {
    if (!currentTrialRevision(read.revision)) return false;
    const target = locateTaskRead(read);
    if (!target) return false;

    const files = projectMaps(doc).files;
    const file = files.get(read.path);
    const isCurrent = () => currentTrialRevision(read.revision) &&
      files.get(read.path) === file && file.toString() === target.source;
    select({ path: read.path, line: read.fromLine, endLine: read.toLine, endColumn: target.endColumn,
      evidenceNavigation: { connection, isCurrent } });
    if (!docked) dismiss();
    return true;
  }

  function previewTaskRead(read, span) {
    if (span) {
      const text = exactPreparedEvidenceText(verifiedSavedSource(read.path, read.revision), read, span);
      return text === null ? null : { text, truncated: false };
    }

    const target = locateTaskRead(read);
    if (!target) return null;
    const { source, from, to } = target;
    let end = Math.min(to, from + taskReadPreviewLimit);
    if (end < to && (splitsSurrogatePair(source, end) || (source[end - 1] === '\r' && source[end] === '\n'))) end--;
    return { text: source.slice(from, end).replace(/\r\n?/gu, '\n'), truncated: end < to };
  }

  function locateProposalChange(change, baseRevision, sourceAnchor, includeContext = false) {
    const { path } = change;
    if (sourceAnchor) {
      const reviewedAnchor = { ...sourceAnchor, path };
      const location = sourceSelection(doc, reviewedAnchor);
      return location && { ...location, reviewedAnchor };
    }
    if (isFirstBibliographyEntryChange(change) && !currentTrialRevision(baseRevision)) return null;
    return proposalChangeLocation(verifiedSavedSource(path, baseRevision), change, includeContext);
  }

  function openProposalSource(change, baseRevision, sourceAnchor) {
    const target = locateProposalChange(change, baseRevision, sourceAnchor);
    if (!target) return false;
    select(target);
    if (!docked) dismiss();
    return true;
  }

  function openProposalPdf(change, baseRevision) {
    const target = locateProposalChange(change, baseRevision);
    if (target) showProposalPdf(target);
  }

  const unavailable = sessionMismatch || (read.error && accessChanged(read.error));
  const showSavedSource = active && readOnly && !unavailable && verifiedOwner && feed.foreground === 'ready' &&
    project.format === 'yjs-v1' && project.revision > 0 && (mode === 'cloud' || mode === 'activity' && !showActivity);
  useLayoutEffect(() => {
    setSavedSourceTarget(current =>
      showSavedSource && !savedVersionChanged && current?.revision === project.revision ? current : null);
  }, [showSavedSource, savedVersionChanged, project.revision]);
  const savedSourceTargetHandled = useCallback(target => {
    setSavedSourceTarget(current => current === target ? null : current);
  }, []);

  function openSavedCommentSource(thread) {
    if (!showSavedSource || savedVersionChanged || thread.revision > project.revision) return;
    setSavedSourceTarget({ anchor: thread.anchor, revision: project.revision });
    setSavedSourceOpen(true);
  }

  function changeSavedSourceOpen(open) {
    setSavedSourceOpen(open);
    if (!open) setSavedSourceTarget(null);
  }

  const writeStatus = currentDraft.owner ? write.status : 'idle';
  const retrying = pending && (writeStatus === 'retry' || writeStatus === 'busy');
  const pendingAnchor = pending?.action.type === 'thread' ? pending.action.anchor : null;
  const shownAnchor = pending ? pendingAnchor : !replying && anchor;
  const shownRevision = pendingAnchor ? pending.action.revision : confirmedSelection?.revision ?? null;
  const selectionNotice = savedCommenter
    ? t('在已保存的源码中选择一段文字来添加云端批注。', 'Select a passage in the saved source to add a cloud comment.') : anchor
    ? t('请先确认当前已保存的云端版本。', 'Confirm the current saved cloud version first.')
    : verifiedOwner && reviewSelection ? t('文本选区已变化。请重新选择。', 'The text selection changed. Select it again.')
      : t('请在编辑器中选择一段源码来添加云端批注。', 'Select a source passage in the editor to add a cloud comment.');
  const taskSelectionNotice = pendingTask
    ? t('请先在 AI 任务中核对待确认的请求，再选择其他批注。', 'Check the pending request in AI tasks before choosing other comments.')
    : selectedTaskThreads.length >= maxAiTaskThreads ? t('请取消选择一个批注，以添加其他批注。', 'Deselect a comment to add another.') : '';
  const notice = checkingSavedComment ? t('正在加载…', 'Loading…')
    : writeStatus === 'saving' ? t('正在保存云端审阅…', 'Saving cloud review…')
    : writeStatus === 'saved' ? t('云端审阅已保存。', 'Cloud review saved.')
      : writeStatus === 'retry' ? t('未收到云端保存确认。可核对同一笔审阅。', 'Cloud review unconfirmed. Retry the same operation.')
        : writeStatus === 'busy' ? t('云端审阅服务繁忙。请重试同一笔审阅。', 'Cloud review is busy. Retry the same operation.') : '';

  function renderReviewThread(thread, groupLabel) {
    const endorsements = reviewEndorsements(thread);
    return <ReviewThread key={thread.id} thread={thread} location={reviewIndex?.locations.get(thread.id)} endorsements={endorsements} groupLabel={groupLabel} guestReview={guestReview} doc={doc} select={select} dismiss={docked ? undefined : dismiss}
      canWrite={canWrite} reply={canCompose ? composeReply : undefined} changeState={readOnly ? undefined : begin}
      fullJournalNotice={fullJournalNotice} noOpeningNotice={noOpeningNotice}
      canResolveAtCapacity={slots === 0 || canResolveAtCapacity}
      hasReplyDraft={fullJournalNotice ? entries.some(([entry]) => entry === thread.id) : false}
      focus={thread.id === focusedThreadId ? attachThreadFocus : undefined}
      verifiedOwner={verifiedOwner}
      decisionCard={verifiedOwner ? context => <CloudReviewDecision {...context} key={JSON.stringify([project.id, verifiedOwner, thread.id])}
        thread={thread} endorsements={endorsements} revision={confirmedSavedRevision} pending={Boolean(pending)} onDraft={updateDecisionDraft}
        notes={currentDraft.owner === verifiedOwner && project.role === 'owner' && !readOnly
          ? decisionDrafts.filter(item => item.threadId === thread.id) : []}
        projectRole={readOnly ? null : project.role} canWrite={canWrite && !readOnly && !noReplies} onDecide={begin} /> : null}
      findReplacement={verifiedOwner && confirmedSavedRevision && select ? findReviewedReplacement : undefined}
      forgetReplacement={forgetReviewedReplacement} replacementReceipt={replacementReceipts.get(thread.id)}
      savedRevision={confirmedSavedRevision} isCurrent={hasVerifiedSavedRevision}
      openTask={verifiedOwner && !savedCommenter ? openReplyTask : undefined}
      openSavedSource={showSavedSource && !savedVersionChanged && thread.revision <= project.revision ? openSavedCommentSource : undefined}
      showAiAccess={showAiAccess} changeAiAccess={mayChangeAiAccess(thread) ? changeAiAccess : undefined}
      taskChoice={currentTaskDraft.owner && thread.actor.kind !== 'ai' && (thread.aiAccess !== false || selectedTaskThreads.includes(thread.id)) ? {
        checked: selectedTaskThreads.includes(thread.id),
        disabled: Boolean(pendingTask || currentTaskDraft.compileThread) ||
          selectedTaskThreads.length >= maxAiTaskThreads && !selectedTaskThreads.includes(thread.id),
        toggle: toggleTaskThread,
        ask: askAboutThread,
        askDisabled: !canAskAboutThread(currentTaskDraft, thread.id),
      } : null} />;
  }

  function renderGroups(items) {
    return groupReviewThreads(items).map(({ key, suggestion, threads: entries }) => suggestion
      ? <SuggestionThreadGroup key={key} suggestion={suggestion} threads={entries} renderThread={renderReviewThread}
        openTask={verifiedOwner && !savedCommenter ? openReplyTask : undefined} />
      : renderReviewThread(entries[0]));
  }

  const content = <>
    {readOnly && verifiedOwner && <p className="muted"><bdi>{project.title || project.id}</bdi> · {savedCommenter ? t('批注者', 'Commenter') : t('查看者', 'Viewer')}</p>}
    {guestReview && verifiedOwner && <p className="muted">{t('你的批注将发送给项目团队。你只能看到本次会话中自己留下的批注。',
      'Your comments go to the project team. You can only see comments you leave in this session.')}</p>}
    {savedCommenter && verifiedOwner && !canDiscussSaved && <p role="status">{t('暂时无法添加批注。', 'Commenting is temporarily unavailable.')}</p>}
    {active && !savedCommenter && !diagnosticSelection &&
      <div className="segmented latex-review-nav" role="group" aria-label={t('审阅类型', 'Review type')}>
        {[
          { id: 'cloud', label: t('云端审阅', 'Cloud review') }, { id: 'tasks', label: t('AI 任务', 'AI tasks') },
          ...(showActivity ? [{ id: 'activity', label: t('AI 活动', 'AI activity'), icon: History }] : []),
          ...(!readOnly ? [{ id: 'local', label: t('本机审阅', 'Local review'), icon: Laptop }] : []),
        ].map(({ id, label, icon: Icon }) => <button key={id} type="button"
          aria-pressed={(mode === 'activity' && !showActivity ? 'cloud' : mode) === id}
          onClick={() => { if (!onReselectStripMode?.(id)) selectReviewMode(id); }}
          aria-label={Icon && label} title={Icon && label}>{Icon ? <Icon size={16} aria-hidden="true" /> : label}</button>)}
      </div>}
    {active && (mode === 'local' ? <>
      <p className="muted">{t('本机审阅包含工作台和审阅 ZIP 的批注。', 'Local review includes workbench and Review ZIP comments.')}</p>
      <LocalReview doc={doc} drafts={localReviewDrafts} selection={selection} author={author} select={select} dismiss={dismiss} />
    </> : mode === 'activity' && showActivity ? <CompileActivity
      key={`${project.id}:${verifiedOwner}:${showCompileActivity}:${showReadActivity}:${showMcpActivity}:${showSummaryActivity}`}
      projectId={project.id} checkpointOwner={verifiedOwner} compileEnabled={showCompileActivity} readEnabled={showReadActivity}
      mcpEnabled={showMcpActivity} summaryEnabled={showSummaryActivity} openReportedLines={readOnly ? undefined : openTaskRead}
      verifiedSourceRevision={!readOnly && currentTrialRevision(revision) ? revision : null} /> :
      (mode === 'cloud' || mode === 'activity') && <>
      <div className="latex-cloud-review-toolbar">
        {!checkpointOwner && !unavailable && <p role="status">{t('连接已核对的协作房间后可使用云端审阅。', 'Connect to a verified live room to use cloud review.')}</p>}
        {sessionChanged && <p role="alert">{reviewProblem({ code: 'review-session-changed' }, t)}</p>}
        {read.error && <p role="alert">{reviewProblem(read.error, t, readOnly)}</p>}
        {checkpointOwner && <IconButton icon={RefreshCw} label={t('刷新云端审阅', 'Refresh cloud review')}
          disabled={read.busy || sessionChanged} onClick={() => void feed.refresh()} />}
        {checkpointOwner && read.busy && <Loader>{read.retrying
          ? accountReadRetryMessage(webLocale(locale).id) : t('正在读取云端审阅…', 'Loading cloud review…')}</Loader>}
        {!diagnosticSelection && selectedTaskThreads.length > 0 && verifiedOwner && <Button onClick={() => openTasks()}>
          {t('准备 AI 任务（{count}）', 'Prepare AI task ({count})', { count: formatNumber(selectedTaskThreads.length) })}</Button>}
        {!diagnosticSelection && taskSelectionNotice && <p className="muted">{taskSelectionNotice}</p>}
      </div>
      {!diagnosticSelection && !readOnly && verifiedOwner && ['owner', 'editor'].includes(project.role) && <MyAiMarks
        key={project.id + ':' + verifiedOwner} projectId={project.id} checkpointOwner={verifiedOwner}
        isCurrentRoom={isVerifiedReviewRoom} hasVerifiedSavedRevision={hasVerifiedSavedRevision}
        getConfirmedSavedDigest={saver.getConfirmedSavedDigest} doc={doc} anchor={confirmedSelection?.anchor} revision={confirmedSavedRevision} />}
      {savedVersionChanged && verifiedOwner && <div className="latex-cloud-review-toolbar">
        <p role="alert">{body
          ? t('保存的版本已变化。你的批注草稿已保留。', 'The saved version changed. Your comment is still here.')
          : t('保存的版本已变化。', 'The saved version changed.')}</p>
        <Button disabled={versionStatus === 'loading' || writeStatus === 'saving'} onClick={loadLatestSavedVersion}>
          {t('加载最新保存版本', 'Load latest saved version')}</Button>
        {versionStatus === 'loading' && <Loader>{t('正在加载…', 'Loading…')}</Loader>}
        {versionStatus === 'failed' && <p role="alert">{t('未能加载已保存的源码。', 'Could not load the saved source.')}</p>}
      </div>}
      {showSavedSource && <SavedReviewSource key={project.id + ':' + project.revision} project={project} checkpointOwner={verifiedOwner}
        onAccessLost={onSavedSourceAccessLost} onSelection={canDiscussSaved ? setSavedSelection : undefined}
        expanded={savedSourceOpen} onExpandedChange={changeSavedSourceOpen}
        onVersionChanged={savedCommenter ? markSavedVersionChanged : undefined} stale={savedVersionChanged}
        loadedVersion={loadedSavedVersion} summaryRef={savedSourceSummary}
        target={savedSourceTarget?.revision === project.revision ? savedSourceTarget : null}
        onTargetHandled={savedSourceTargetHandled} />}
      <div className={canCompose && !diagnosticSelection ? 'latex-cloud-review-grid' : undefined}>
        {!diagnosticSelection && <section ref={reviewThreadsFocus} tabIndex={-1} className="latex-comments latex-cloud-threads" aria-label={t('云端批注', 'Cloud comments')}>
          {!unavailable && directEditList}
          {!unavailable && (byFile ? <>
            <div className="latex-review-file-filter" role="group" aria-label={t('按文件筛选', 'Filter by file')}>
              <button type="button" aria-pressed={!currentOnly} aria-label={t('所有文件', 'All files')} onClick={() => setCurrentOnly(false)}>
                {t('所有文件', 'All files')} <span>{formatNumber(threads.length)}</span>
              </button>
              <button type="button" aria-pressed={currentOnly} aria-label={t('当前文件', 'Current file')} onClick={() => setCurrentOnly(true)}>
                {t('当前文件', 'Current file')} <span>{formatNumber(currentFile?.threads.length ?? 0)}</span>
              </button>
            </div>
            {currentOnly && !currentFile && <p className="muted" role="status"><bdi>{reviewPath}</bdi> · {t('还没有云端批注。', 'No cloud comments yet.')}</p>}
            {reviewIndex.files.map(file => (!currentOnly || file === currentFile) &&
              <details className="latex-review-file" key={file.path ?? ''} open>
                <summary><ChevronRight size={14} aria-hidden="true" />
                  <bdi>{file.path ?? t('不可用', 'Unavailable')}</bdi>
                  <span>{formatNumber(file.threads.length)}</span>
                </summary>
                <div>{renderGroups(file.threads)}</div>
              </details>)}
          </> : renderGroups(threads))}
          {verifiedOwner && !threads.length && !unavailable && <p className="muted">{t('还没有云端批注。', 'No cloud comments yet.')}</p>}
        </section>}
        {diagnosticBlocked && <div className="latex-cloud-compose">
          <p role="status">{t('请先处理当前的批注草稿。', 'Finish your current comment draft first.')}</p>
          <Button type="button" onClick={leaveDiagnosticComment}>{t('返回云端批注', 'Back to cloud comments')}</Button>
        </div>}
        {canCompose && (!diagnosticSelection || diagnosticAdmitted) && <form className="latex-dialog-form latex-cloud-compose" onSubmit={submit}>
          {pendingState ? <div className="latex-cloud-review-citation">
            <span>{pendingState.type === 'reopen' ? t('重新打开批注', 'Reopen comment') : t('标为已解决', 'Resolve comment')}</span>
            <blockquote dir="auto">{reviewText(threads.find(({ id }) => id === pendingState.threadId)?.body)}</blockquote>
          </div> : replyThread ? <div className="latex-cloud-review-citation">
            <span>{t('回复云端批注', 'Reply to cloud comment')}</span><blockquote dir="auto">{reviewText(replyThread.body)}</blockquote>
            {!guestReview && replyThread.actor.guest && <p role="status">{t('只有项目成员能看到这条回复。', 'Only project members can see this reply.')}</p>}
          </div> : shownAnchor && <div className="latex-cloud-review-citation">
            <span><bdi>{shownAnchor.path}</bdi>{shownRevision !== null && ' · ' + t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(shownRevision) })}</span>
            <blockquote dir="auto"><code>{shownAnchor.quote}</code></blockquote>
          </div>}
          {!noOpenings && !pending && !replying && !confirmedSelection && (savedCommentRevision ?
            <p className="muted" id={savedCommentDescription}>{t('添加批注前，会按已保存的版本 {revision} 核对这段选区。',
              'This selection will be checked against saved version {revision} before your comment is added.',
              { revision: formatNumber(savedCommentRevision) })}</p> :
            <p className="muted" role="status">{diagnosticSelection
              ? t('已保存的版本发生了变化。请重新编译后为此错误添加批注。',
                'The saved version changed. Compile it again to comment on this error.') : selectionNotice}</p>)}
          {noReplies && canWrite && !guestReview && !diagnosticSelection &&
            <EarlierCommentDrafts key={JSON.stringify([project.id, verifiedOwner, readOnly])} entries={entries} threads={threads} />}
          <div className="latex-cloud-compose-heading">
            <label htmlFor={reviewTextId}>{replying ? t('回复批注', 'Reply to comment') : t('新建云端批注', 'New cloud comment')}</label>
            {knownReplyAudience && <CommentAiAccess allowed={replyThread.aiAccess !== false} />}
            {showAiAccess && !pendingState && !replying && <CommentAiAccess
              allowed={pending?.action.type === 'thread' ? pending.action.aiAccess === true : newThreadAllowsAi}
              disabled={!currentDraft.owner || !aiSelectionScope || Boolean(pending) || checkingSavedComment}
              change={(allowed) => setNewThreadAiScope(allowed ? { owner: verifiedOwner, projectId: project.id, selection: aiSelectionScope } : null)} />}
          </div>
          {noOpeningNotice && <p id={noOpeningNotice} className="muted" role="status">
            {slots === 1 ? t('还可以回复，已无法新建或重开讨论。', 'You can still reply, but there is no room to start or reopen discussions.')
              : slots === 0 ? t('剩余空间已留给解决批注。仍可阅读和复制草稿。', 'The remaining space is reserved for resolving comments. You can still read and copy drafts.')
                : t('此项目的云端审阅记录已满，无法保存新批注、回复或重开的批注。',
                  'This project’s cloud review history is full. New comments, replies, and reopenings cannot be saved.')}</p>}
          <textarea dir="auto" id={reviewTextId} ref={composer} aria-describedby={noOpeningNotice} rows={4} maxLength={4000} value={body} disabled={!currentDraft.owner || Boolean(pending)}
            placeholder={t('写一条云端批注…', 'Write a cloud comment…')}
            onChange={(event) => {
              if (write.status === 'saved') {
                setWrite({ status: 'idle' });
                setCompileReceipt(null);
              }
              const value = event.target.value;
              const entries = draftRef.current.entries.filter(([entry]) => entry !== key);
              if (value) entries.push([key, value]);
              updateDraft({ entries });
            }} />
          {replyAudienceChanged && currentDraft.replyAiAccessEventId !== undefined && write.error?.code !== 'review-ai-access-conflict' && <p role="status">
            {t('AI 访问权限已变化。请核对批注后重试。', 'AI access changed. Check the comment before trying again.')}</p>}
          <div className="dialog-actions">
            {diagnosticSelection && <Button type="button" onClick={leaveDiagnosticComment}>{t('返回云端批注', 'Back to cloud comments')}</Button>}
            {replying && <Button disabled={Boolean(pending)} onClick={() => updateDraft({ replyTo: null, replyAiAccessEventId: undefined })}>{t('取消回复', 'Cancel reply')}</Button>}
            {!diagnosticSelection && retrying ? <Button variant="primary" disabled={!verifiedOwner || pending.owner !== verifiedOwner}
              onClick={() => void send(pending)}>{t('重试云端审阅', 'Retry cloud review')}</Button>
              : <Button type="submit" variant="primary" aria-describedby={(replying ? fullJournalNotice : noOpeningNotice) ??
                (savedCommentRevision && !replyThread && !pending ? savedCommentDescription : undefined)}
                aria-disabled={checkingSavedComment || undefined} style={checkingSavedComment ? { opacity: .44 } : undefined}
                disabled={!canSubmitComment || !body.trim() || (!replyThread && !confirmedSelection && !savedCommentRevision)}>
                {replyAudienceChanged ? t('确认回复可见范围', 'Confirm reply audience')
                  : replying ? t('发送回复', 'Add reply') : t('添加云端批注', 'Add cloud comment')}</Button>}
          </div>
          {notice && <p role="status">{notice}</p>}
          {currentCompileReceipt && (compileThreadCurrent(currentCompileReceipt)
            ? currentCompileThread?.aiAccess !== false && <Button type="button" disabled={currentTaskDraft.owner !== verifiedOwner} onClick={prepareCompileTask}>{taskDraftOccupied(currentTaskDraft)
              ? t('打开现有 AI 任务草稿', 'Open existing AI task draft') : t('准备 AI 任务', 'Prepare an AI task')}</Button>
            : <p role="status">{t('此批注对应的保存版本已变化。请重新编译后再准备任务。',
              'The saved version for this comment changed. Compile again to prepare a task.')}</p>)}
          {!currentDraft.retainedOnReload && (entries.length > 0 || decisionDrafts.length > 0 || pending) && <p role="status">
            {t('请保持此标签页打开，以保留未发送的文字和未确认的云端审阅操作。', 'Keep this tab open to preserve unsent text and unconfirmed cloud review actions.')}</p>}
          {write.error && (!savedCommenter || write.error.code !== 'revision-conflict') &&
            <p role="alert">{reviewProblem(write.error, t, readOnly)}</p>}
        </form>}
      </div>
    </>)}
    <CloudReviewTasks key={project.id} active={active && mode === 'tasks' && !savedCommenter} projectId={project.id} readOnly={readOnly} retireTaskSession={retireTaskSession}
      closeDock={docked ? dismiss : undefined} focusMcp={focusMcp} focusPending={focusPending} reviewQueue={reviewQueue} taskTarget={taskTarget}
      worksheetHandoff={worksheetHandoff}
      localEvidence={localEvidence} evidenceDoc={doc} readSavedSource={readOnly ? undefined : verifiedSavedSource}
      readSavedBinary={readOnly ? undefined : readSavedBinary} canManageSavedExcerpts={project.role === 'owner' && !readOnly}
      canReadTeamWorksheet={!readOnly && !project.sharedAccess}
      openEvidenceSource={readOnly ? undefined : openEvidenceSource} openEvidencePreview={openEvidencePreview}
      locateCloudEvidence={!readOnly && showCloudEvidenceInPdf ? locateCloudEvidence : undefined}
      checkpoint={checkpoint} capability={verifiedOwner ? settled : null} revision={revision} threads={threads} draft={currentTaskDraft}
      savedTaskRevision={detachedSavedRevision} verifySavedTaskThreads={verifySavedTaskThreads}
      compileThreadCurrent={compileThreadCurrent} cloudRevision={cloudRevision} openTaskRead={readOnly ? undefined : openTaskRead}
      previewTaskRead={readOnly ? undefined : previewTaskRead} openProposalSource={readOnly ? undefined : openProposalSource}
      previewTaskContext={readOnly ? undefined : previewTaskContext} previewTaskSourceRange={readOnly ? undefined : previewTaskSourceRange}
      locateProposalChange={readOnly ? undefined : locateProposalChange} openProposalPdf={showProposalPdf && openProposalPdf}
      savedProposalSource={isSavedDigest(detachedSavedDigest) ? {
        capability: settled, revision: detachedSavedRevision, digest: detachedSavedDigest, read: readSavedProposalSource,
      } : null}
      confirmedSavedRevision={confirmedSavedRevision} compileProposal={compileProposal} compileBusy={compileBusy} proposalBuild={proposalBuild}
      compileSharedPreview={active && mode === 'tasks' && verifiedOwner && !readOnly && !project.sharedAccess &&
        trialCompiler ? previewSharedCompilation : undefined}
      trialCompiler={active && mode === 'tasks' && verifiedOwner && !readOnly && trialCompiler ? {
        ...trialCompiler, compile: compileTrial, isCurrent: currentTrialRevision, previewAccepted,
        readSavedProject: (targetRevision) => currentTrialRevision(targetRevision) ? snapshot(doc) : null,
        savedTrial: detachedTrialRevision !== null ? {
          revision: detachedTrialRevision, digest: detachedSavedDigest, capability: settled, isCurrent: currentDetachedSavedRevision,
          read: (targetRevision, signal) => verifyDetachedTrialAccess(targetRevision, signal, true),
          verify: (targetRevision, signal) => verifyDetachedTrialAccess(targetRevision, signal, false),
          compile: (candidate, targetRevision, signal) => withReviewScope(() => currentDetachedSavedRevision(targetRevision), signal,
            (current) => trialCompiler.compile(candidate, current, true, {
              retryPackages: true,
              ...(settled.privateAssets && { materializeProject: (source, { signal }) => materializeSavedPrivateAssets(
                { id: project.id, revision: targetRevision }, source, { checkpointOwner: settled.checkpointOwner, signal }) }),
            })),
        } : null,
      } : null}
      openThread={openThread}
      openThreads={openTaskThreads} composerFocus={taskComposerFocus} instructionFocus={taskInstructionFocus}
      projectRole={project.role} updateDraft={updateTaskDraft} Actor={ReviewActor}
      reviewIssue={sessionMismatch ? reviewProblem({ code: 'review-session-changed' }, t, readOnly) : read.error && reviewProblem(read.error, t, readOnly)}
      checkReview={checkpointOwner && !sessionMismatch ? () => void feed.refresh() : null} checkingReview={read.busy} reviewRetrying={read.retrying} />
  </>;
  if (!readOnly) return content;
  return <>
    {feed.foreground === 'away' && <Button onClick={feed.retryForeground}>{t('查看云端审阅', 'View cloud review')}</Button>}
    {feed.foreground === 'checking' && <Loader>{t('正在读取云端审阅…', 'Loading cloud review…')}</Loader>}
    {feed.foreground === 'retry' && <>
      <p role="alert">{t('未能打开云端审阅。', 'Could not open cloud review.')}</p>
      <Button onClick={feed.retryForeground}>{t('重试', 'Retry')}</Button>
    </>}
    <Activity mode={feed.foreground === 'ready' ? 'visible' : 'hidden'}>{content}</Activity>
  </>;
}
