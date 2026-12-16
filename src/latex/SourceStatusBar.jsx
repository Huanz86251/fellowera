import { useSyncExternalStore } from 'react';
import { BookOpen, CircleAlert, CloudCheck, MonitorCheck, Timer, Wifi, WifiOff, Zap } from 'lucide-react';
import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { accountRoomConnectionLabel, workingDraftLabel } from './accountRoomCopy.js';
import { localDraftState, useDraftState } from './DraftSaveNotice.jsx';
import { engineNames } from './project.js';
import { sourceStatusText } from './sourceStatusCopy.js';
import { useManuscriptCount } from './useManuscriptCount.js';
import './source-status-bar.css';

const subscribeNothing = () => () => {};
const noValue = () => null;

function cloudSavePresentation(cloud, saver, working, locale, t, formatNumber) {
  const revision = Number.isSafeInteger(cloud.revision) && cloud.revision > 0 ? formatNumber(cloud.revision) : null;
  if (cloud.available === false) return { label: t('核对云端中…', 'Checking cloud…'), state: 'connecting' };
  if (cloud.status === 'saving') return { label: t('保存云端中…', 'Saving to cloud…'), state: 'saving' };
  if (cloud.status === 'saved' || cloud.contentMatches) {
    const current = cloud.contentMatches ? saver.hasMatchingSavedContent(cloud.revision) : saver.getConfirmedSavedDigest();
    return revision && current
      ? { label: t('云端 · 实时同步 · v{revision}', 'Cloud · Synced · v{revision}', { revision }), state: 'saved' }
      : null;
  }
  // Working drafts and numbered versions have independent receipts. Surface the
  // draft without hiding a failed version save or claiming a new revision.
  if (cloud.status === 'idle' || cloud.status === 'changed') {
    if (working === 'stored' || working === 'unavailable') {
      const stored = working === 'stored';
      return {
        label: sourceStatusText(locale, stored ? 'draftAutosavedShort' : 'draftUnconfirmedShort'),
        state: stored ? 'synced' : 'unsaved',
        draftNote: workingDraftLabel(working, t),
      };
    }
    if (cloud.status === 'idle' && working === 'pending') return { label: workingDraftLabel(working, t), state: 'saving' };
  }
  if (cloud.status === 'idle' || cloud.status === 'closed') return null;
  const label = revision && cloud.status === 'changed' ? t('云端 v{revision} · 待保存', 'Cloud v{revision} · pending', { revision })
    : revision && cloud.status === 'historical' ? t('上次云端 v{revision} · 当前待保存', 'Prior cloud v{revision} · pending', { revision })
    : t('请核对云端保存', 'Check cloud save');
  return { label, state: 'unsaved' };
}

export function ProjectSyncStatus({ localDraft, persistent, relay, overlap, signed, open, header = false, versionsAvailable = false }) {
  const { t, locale, formatNumber } = useLanguage();
  const actionTooltip = useActionTooltip();
  const draft = useDraftState(localDraft ?? undefined);
  const connection = signed?.connection;
  const saver = header ? signed?.saver : undefined;
  const status = useSyncExternalStore(connection?.subscribe ?? subscribeNothing, connection?.getStatus ?? noValue);
  const issue = useSyncExternalStore(connection?.subscribe ?? subscribeNothing, connection?.getIssue ?? noValue);
  const retryState = useSyncExternalStore(connection?.subscribe ?? subscribeNothing, connection?.getRetryState ?? noValue);
  const working = useSyncExternalStore(header && connection ? connection.subscribeWorkingDraft : subscribeNothing,
    header && connection ? connection.getWorkingStatus : noValue);
  const cloud = useSyncExternalStore(saver?.subscribe ?? subscribeNothing, saver?.getState ?? noValue);
  let label;
  let state;
  let details;
  let saveState;
  let draftNote;
  let shortLabel;
  if (connection) {
    label = accountRoomConnectionLabel({ status, issue, retryState, compact: true }, t, locale);
    state = issue ? 'offline' : status;
    details = 'cloudSaveDetails';
    if (header && status === 'offline') {
      // The notice below gives the reason and the actual local write state.
      // Keep this button short without implying that either copy is saved.
      draftNote = accountRoomConnectionLabel({ status, issue, retryState }, t, locale);
      label = t('本机草稿', 'Local draft');
    }
    if (cloud && status === 'synced' && !issue) {
      const save = cloudSavePresentation(cloud, saver, working, locale, t, formatNumber);
      if (save) ({ label, state, draftNote } = save);
    }
  } else if (relay) {
    state = overlap ? 'review' : relay.status === 'disconnected' ? 'offline' : relay.synced ? 'synced' : 'connecting';
    label = {
      review: t('核对与离线修改重叠的房间更新', 'Review overlap with edits made offline'),
      offline: t('协作已离线', 'Room offline'),
      synced: t('协作已同步', 'Room synced'),
      connecting: t('连接协作中…', 'Connecting to room…'),
    }[state];
    details = 'liveSyncDetails';
  } else {
    saveState = localDraftState(draft, persistent);
    state = saveState === 'failed' || saveState === 'deleted' || saveState === 'unavailable' ? 'unsaved' :
      saveState === 'saved' ? 'saved' : 'saving';
    shortLabel = sourceStatusText(locale, state + 'Short');
    label = sourceStatusText(locale, 'localShort') + ' · ' + shortLabel;
    details = 'localSaveDetails';
  }
  const action = sourceStatusText(locale, details);
  const Signal = state === 'offline' || state === 'review' ? WifiOff : Wifi;
  if (header) {
    const useVersions = state === 'saved' && versionsAvailable;
    const destination = useVersions ? t('本机版本', 'Local versions') : action;
    const description = draftNote && draftNote !== label ? draftNote + ' · ' + destination : destination;
    const tooltip = (draftNote || label) + ' · ' + destination;
    const Icon = state === 'saved' || (draftNote && state === 'synced') ? connection ? CloudCheck : MonitorCheck
      : state === 'saving' || state === 'connecting' ? Timer : state === 'unsaved' ? CircleAlert : Signal;
    return <button type="button" className="latex-header-save-status" data-header-save-status="" data-state={state} data-cloud-status={connection ? true : undefined}
      data-save-state={saveState} aria-label={label} aria-description={description} aria-haspopup="dialog"
      title={tooltip} {...actionTooltip(tooltip)}
      onClick={({ currentTarget }) => open(currentTarget, useVersions)}>
      <Icon size={16} aria-hidden="true" />
      <span>{shortLabel && label.length > 17 ? shortLabel : label}</span>
    </button>;
  }
  return <button type="button" className="latex-source-status-sync" data-status-item="sync" data-state={state} data-save-state={saveState}
    aria-label={label} aria-description={action} title={action} aria-haspopup="dialog" {...actionTooltip({ label: action, scope: label })}
    onClick={({ currentTarget }) => open(currentTarget)}>
    <span className="latex-status-full-label">{label}</span>
    <span className="latex-status-compact-label" aria-hidden="true">{shortLabel || <Signal size={17} />}</span>
  </button>;
}

export function SourceStatusBar({
  project, identity, countEnabled, composing, position, onPosition, onCounts, sync, duration, onCompiler,
  diagnostics, auto, onAuto, children,
}) {
  const { t, locale, formatNumber } = useLanguage();
  const actionTooltip = useActionTooltip();
  const count = useManuscriptCount(project, countEnabled, identity, composing);
  const words = count && (count.words || !count.characters) ?
    sourceStatusText(locale, count.words === 1 ? 'wordsOne' : 'wordsMany', { count: formatNumber(count.words) }) : '';
  const characters = count?.characters ?
    sourceStatusText(locale, count.characters === 1 ? 'cjkOne' : 'cjkMany', { count: formatNumber(count.characters) }) : '';
  const countLabel = [words, characters].filter(Boolean).join(' · ') ||
    sourceStatusText(locale, !project.main || count === false ? 'countsUnavailable' : 'counting');
  const positionLabel = position ? t('第 {line} 行，第 {column} 列', 'Ln {line}, Col {column}',
    { line: formatNumber(position.line), column: formatNumber(position.column) }) : '—';
  const goTo = sourceStatusText(locale, 'documentPosition');
  const counts = sourceStatusText(locale, 'estimatedCounts');
  const settings = t('编译设置', 'Compiler settings');
  const engine = engineNames[project.engine];
  const engineLabel = duration ? engine + ' · ' + duration : engine;
  const autoLabel = sourceStatusText(locale, auto ? 'autoOn' : 'autoOff');
  return <div className="latex-editor-footer">
    <div className="latex-source-status-items" data-source-status="" role="group" aria-label={sourceStatusText(locale, 'sourceStatus')}>
      <button type="button" data-status-item="position" disabled={!position} title={goTo} aria-description={goTo}
        aria-label={positionLabel} {...actionTooltip({ label: goTo, scope: positionLabel })} onClick={onPosition}>
        <span className="latex-status-full-label">{positionLabel}</span>
        <bdi className="latex-status-compact-label" aria-hidden="true">
          {position ? formatNumber(position.line) + ':' + formatNumber(position.column) : '—'}
        </bdi>
      </button>
      <button type="button" data-status-item="count" disabled={!project.main} aria-label={countLabel} aria-description={counts}
        title={countLabel} aria-haspopup="dialog" {...actionTooltip({ label: counts, scope: countLabel })}
        onClick={({ currentTarget }) => onCounts(currentTarget)}>
        <span className="latex-status-full-label">{countLabel}</span>
        <BookOpen className="latex-status-compact-label" size={17} aria-hidden="true" />
      </button>
      <ProjectSyncStatus {...sync} />
      <button type="button" data-status-item="engine" data-compile-duration={duration || undefined} title={settings}
        aria-label={engineLabel} aria-description={settings} aria-haspopup="dialog" {...actionTooltip({ label: settings, scope: engineLabel })}
        onClick={({ currentTarget }) => onCompiler(currentTarget)}>
        <span className="latex-status-full-label"><bdi>{engine}</bdi>{duration && <> · {duration}</>}</span>
        <Timer className="latex-status-compact-label" size={17} aria-hidden="true" />
      </button>
      {diagnostics}
      <button type="button" data-status-item="auto" aria-label={autoLabel} title={autoLabel} aria-pressed={auto} {...actionTooltip(autoLabel)}
        onClick={() => onAuto(!auto)}>
        <span className="latex-status-full-label">{autoLabel}</span>
        <Zap className="latex-status-compact-label" size={17} aria-hidden="true" />
      </button>
    </div>
    {children}
  </div>;
}
