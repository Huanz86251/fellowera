import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Clock3, MessageSquare, ListChecks } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { locateReviewSelection } from './project.js';
import { sourcePoint } from './authoring.js';
import { sourceReviewAttribution } from './reviewIdentity.js';
import { watchRoomReviewNotices } from './roomReviewNotices.js';

const empty = { unread: [], notices: [] };

function enqueue(current, entry) {
  const prior = current.notices.find(item => item.kind === entry.kind);
  if (!prior) return [...current.notices, entry];
  return current.notices.map(item => item === prior ? { ...entry, count: prior.count + entry.count } : item);
}

export function useRoomActivity(room, { capability, arrivals, pending }) {
  const { t } = useLanguage();
  const connection = room?.connection;
  const owner = room?.project.role === 'owner';
  const seen = useRef(0);
  const decisions = useRef(null);
  useLayoutEffect(() => { decisions.current = pending; }, [pending]);
  const projectId = room?.project.id;
  const watch = useRef(null);
  const [activity, setActivity] = useState(empty);
  const scope = useMemo(() => capability && { connection, capability }, [connection, capability]);
  const current = scope && activity.scope === scope ? activity : empty;

  useLayoutEffect(() => {
    if (!scope) { setActivity(empty); return; }
    setActivity({ ...empty, scope });
    seen.current = 0;
    const watcher = watchRoomReviewNotices(connection, projectId, events => {
      // Direct suggestions emit both journal anchors and an inbox update.
      // A pending proposal is a single decision, even with several hunks.
      const comments = events.filter(event => event.id > seen.current && !(event.assistantSuggestion &&
        (owner || decisions.current?.has(event.assistantSuggestion.taskId))))
        .map(({ id, threadId, anchor, actor, assistantSuggestion }) => ({
          id, threadId, anchor, actor: assistantSuggestion?.actor ?? actor, taskId: assistantSuggestion?.taskId,
        }));
      if (!comments.length) return;
      setActivity(state => state.scope !== scope ? state : {
        ...state, unread: [...state.unread, ...comments],
        notices: enqueue(state, { kind: 'comment', count: comments.length, comment: comments.at(-1) }),
      });
    }, threadId => {
      setActivity(state => state.scope !== scope ? state : { ...state, unread: state.unread.map(comment =>
        comment.threadId === threadId ? { ...comment, anchor: null } : comment) });
    });
    watch.current = watcher;
    let revision = capability.revision;
    const unsubscribe = connection.checkpoint.subscribeSavedHead((head, proof) => {
      if (proof !== capability || head.revision <= revision || connection.getStatus() !== 'synced' ||
          connection.checkpoint.hasSessionChanged() || connection.checkpoint.getHistoryIssue()) return;
      revision = head.revision;
      if (head.ownSave) return;
      setActivity(state => state.scope !== scope ? state : { ...state,
        notices: enqueue(state, { kind: 'version', count: 1, head }) });
    });
    return () => { unsubscribe(); watcher(); watch.current = null; };
  }, [connection, projectId, capability, scope, owner]);

  useEffect(() => {
    if (!pending) return;
    setActivity(state => {
      if (state.scope !== scope) return state;
      // An editor may also have delegated decision rights. The authorized
      // inbox can arrive after the associated comment notification.
      const unread = state.unread.filter(item => !pending.has(item.taskId));
      const prior = state.notices.find(item => item.kind === 'proposal');
      const live = prior?.items.filter(item => pending.get(item.id) === item.round) ?? [];
      if (!arrivals.length && live.length === (prior?.count ?? 0) && unread.length === state.unread.length) return state;
      const items = [...live, ...arrivals];
      const notices = state.notices.filter(item => item !== prior && !pending.has(item.comment?.taskId));
      if (items.length) notices.push({ kind: 'proposal', count: items.length, items });
      return { ...state, notices, unread };
    });
  }, [pending, arrivals, scope]);

  const acceptFeed = useCallback((proof, viewer, events, visible) => {
    watch.current?.acceptFeed(proof, viewer, events);
    if (!visible || !events.length || !watch.current) return;
    const through = events.at(-1).id;
    seen.current = Math.max(seen.current, through);
    // Only acknowledge comments the verified discussion has actually loaded.
    setActivity(state => {
      if (state.scope?.capability !== proof || !state.unread.length || state.unread[0].id > through) return state;
      const unread = state.unread.filter(comment => comment.id > through);
      return { ...state, unread, notices: state.notices.filter(item => item.kind !== 'comment' || item.comment.id > through) };
    });
  }, []);
  const releaseFeed = useCallback(proof => watch.current?.releaseFeed(proof), []);
  const dismiss = useCallback(entry => setActivity(state => state.notices.includes(entry)
    ? { ...state, notices: state.notices.filter(item => item !== entry) } : state), []);
  // Before the first panel visit, project only newly verified anchors into the
  // same source decorations. The full review feed owns them once mounted.
  const marks = useMemo(() => {
    const byThread = new Map();
    for (const { id, threadId, anchor, actor } of current.unread) {
      const attribution = sourceReviewAttribution(actor, null, t);
      if (anchor) byThread.set(id, { id, anchor, attribution, participants: [] });
      else byThread.get(threadId)?.participants.push(attribution);
    }
    const threads = [...byThread.values()];
    if (!threads.length) return null;
    return { threads, isCurrentMark: () => true, isCurrent: () => connection.getStatus() === 'synced' &&
      connection.checkpoint.getCapability() === capability && !connection.checkpoint.hasSessionChanged() };
  }, [current.unread, connection, capability, t]);
  return { marks, unread: current.unread, notice: current.notices[0], acceptFeed, releaseFeed, dismiss };
}

function message(entry, doc, activePath, t, formatNumber) {
  const { kind, count, comment, head } = entry;
  const total = { count: formatNumber(count) };
  if (kind === 'proposal') return count > 1 ? t('新提案 · {count}', 'New proposals · {count}', total)
    : t('有新提案待审阅', 'New proposal for review');
  if (kind === 'version') {
    if (count > 1) return t('新云端版本 · {count}', 'New cloud versions · {count}', total);
    const revision = formatNumber(head.revision);
    const name = head.actor ? sourceReviewAttribution(head.actor, null, t).label :
      head.savedBy?.displayName && '\u2068' + head.savedBy.displayName + '\u2069';
    // A new saved head does not prove that it contains the current live draft.
    const version = t('新的云端版本 {revision}', 'New cloud version {revision}', { revision });
    return name ? version + ' · ' + name : version;
  }
  if (count > 1) return t('新批注 · {count}', 'New comments · {count}', total);
  const { label: name } = sourceReviewAttribution(comment.actor, null, t);
  const target = comment.anchor && locateReviewSelection(doc, comment.anchor);
  return target && target.path === activePath ? t('{name} 在第 {line} 行添加了批注。', '{name} added a comment on line {line}.',
    { name, line: formatNumber(sourcePoint(target.source, target.from).line) })
    : t('{name} 添加了批注。', '{name} added a comment.', { name });
}

export function RoomNotice({ panes, notice, dismiss, view, doc, activePath }) {
  const { t, formatNumber } = useLanguage();
  const [held, setHeld] = useState(false);
  useEffect(() => { if (!notice) setHeld(false); }, [notice]);
  useEffect(() => {
    if (!notice || held) return;
    const timer = setTimeout(() => dismiss(notice), 4000);
    return () => clearTimeout(timer);
  }, [notice, held, dismiss]);
  const Icon = notice?.kind === 'version' ? Clock3 : notice?.kind === 'proposal' ? ListChecks : MessageSquare;
  const position = panes.splitPanes ? { '--notice-preview': panes.pdf + 'px', '--notice-review': panes.review + 'px' } : undefined;
  return <div className="latex-room-notices" style={position} role="status" aria-live="polite" aria-atomic="true">
    {notice && <div data-room-notice={notice.kind} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Icon size={17} aria-hidden="true" />
      <span>{message(notice, doc, activePath, t, formatNumber)}</span>
      <button type="button" onClick={() => { setHeld(false); dismiss(notice); view(notice); }}>{t('查看', 'View')}</button>
    </div>}
  </div>;
}
