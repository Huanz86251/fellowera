import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Download, FileDiff, RefreshCw, RotateCcw } from 'lucide-react';
import { watchAccountDelivery } from '../app/workspaceAccount.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { SavedVersionActivity } from './AccountSavedVersions.jsx';
import { normalizeRetainedVersionLabel, retainedVersionLabelLength } from './accountEndpoint.js';
import {
  prepareSavedVersionPdf, prepareSavedVersionZip, readAccountSavedVersions, readSavedVersionActors, readSavedVersionLabel,
  readSavedVersionLabels, readSavedVersionSource, recheckSavedVersion, recheckSavedVersionHead, saveSavedVersionLabel,
} from './accountSavedVersions.js';
import { VersionComparison } from './VersionComparison.jsx';
import './cloud-version-history.css';

const noFilters = { savedBy: '', label: '' };
const denied = ['saved-versions-access', 'review-session-changed', 'not-authorized'];

function matchesFilters(history, { savedBy, label }) {
  return history?.savedBy === savedBy && history.label === label;
}

function noticeIndex(versions, notice) {
  return notice ? versions.findIndex(version => version.revision === notice.revision && version.sha256 === notice.digest) : -1;
}

function mergeHistory(previous, incoming, before, filters, keepComparison, notice) {
  const append = before !== undefined && matchesFilters(previous, filters);
  let versions = incoming.versions;
  if (append) {
    const known = new Set(previous.versions.map(version => version.snapshotId));
    const reportedHead = incoming.versions.some(version => version.isHead);
    const existing = reportedHead
      ? previous.versions.map(version => version.isHead ? { ...version, isHead: false } : version)
      : previous.versions;
    versions = [...existing, ...incoming.versions.filter(version => !known.has(version.snapshotId))];
  }

  // Keep the two physical versions of a completed comparison when the timeline is filtered.
  const visible = new Set(versions.map(version => version.snapshotId));
  const pinned = previous && (append || keepComparison) ? [...previous.versions, ...previous.pinned].filter(version =>
    (version.snapshotId === previous.from || version.snapshotId === previous.to) && !visible.has(version.snapshotId)) : [];
  const choices = [...versions, ...pinned];
  // When a delayed notice first appears, compare that revision with its
  // nearest retained predecessor, not two unrelated newer saves.
  const index = noticeIndex(versions, notice);
  const initialPair = index >= 0 && noticeIndex(previous?.versions ?? [], notice) < 0;
  const from = initialPair ? versions[index + 1] ?? versions[index]
    : choices.find(version => version.snapshotId === previous?.from) ?? versions[1] ?? versions[0];
  const remaining = choices.filter(version => version !== from);
  const to = initialPair ? (from === versions[index] ? versions[index - 1] : versions[index])
    : remaining.find(version => version.snapshotId === previous?.to) ?? remaining[0];
  return {
    versions, pinned, from: from?.snapshotId, to: to?.snapshotId,
    nextBefore: incoming.nextBefore, timelineVersion: incoming.timelineVersion, labelsAvailable: incoming.labelsAvailable,
    ...filters,
  };
}

function updateVersionLabel(history, target, current, keepComparison) {
  if (!history) return history;
  const update = version => version.snapshotId === current.snapshotId && version.revision === current.revision &&
    version.labelVersion <= current.labelVersion ? { ...version, label: current.label, labelVersion: current.labelVersion } : version;
  const updated = { ...history, versions: history.versions.map(update), pinned: history.pinned.map(update) };
  const versions = updated.versions.filter(version => !history.label || version.label === history.label);
  if (history.label && current.label === history.label && (!history.savedBy || target.savedBy?.id === history.savedBy) &&
      !versions.some(version => version.snapshotId === target.snapshotId)) {
    // A conflicting label can hide the edited row until an explicit save puts it back in this filter.
    versions.push(update(target));
    versions.sort((left, right) => right.revision - left.revision);
    if (updated.to === target.snapshotId) updated.to = updated.from;
    updated.from = target.snapshotId;
  }
  return mergeHistory(updated, { ...updated, versions }, undefined, { savedBy: history.savedBy, label: history.label }, keepComparison);
}

function SavedVersionLabelEditor({ projectId, checkpointOwner, target, versionText, onClose, onCurrent, onConfirmed, onUnavailable }) {
  const { t } = useLanguage();
  const [version, setVersion] = useState(target);
  const [value, setValue] = useState(target.label ?? '');
  const [feedback, setFeedback] = useState(null);
  const [pending, setPending] = useState(false);
  const input = useRef(null);
  const recoveryAction = useRef(null);
  const active = useRef(null);
  const editTitle = t('编辑版本标签', 'Edit version label');
  const labelTitle = t('版本标签', 'Version label');
  const label = value === '' ? null : normalizeRetainedVersionLabel(value);
  const retry = feedback?.attempt;
  const readback = feedback?.kind === 'refresh';
  const editable = !pending && !retry && !readback;

  useLayoutEffect(() => {
    input.current?.focus();
    return () => active.current?.abort();
  }, []);
  useLayoutEffect(() => {
    if (feedback && !pending) (recoveryAction.current ?? input.current)?.focus();
  }, [feedback, pending]);

  async function check(attempt, minimumVersion = version.labelVersion) {
    if (active.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const selected = attempt?.version ?? version;
    let confirmed = !attempt;
    active.current = controller;
    setPending(attempt ? 'save' : 'refresh');
    setFeedback(null);
    try {
      if (attempt) {
        const receipt = await saveSavedVersionLabel(projectId, checkpointOwner, selected, {
          label: attempt.label, operationId: attempt.operationId, signal,
        });
        minimumVersion = receipt.labelVersion;
        confirmed = true;
      }
      const current = await readSavedVersionLabel(projectId, checkpointOwner, selected, { signal });
      signal.throwIfAborted();
      if (current.labelVersion < minimumVersion) {
        setFeedback({ kind: 'refresh', minimumVersion });
        return;
      }
      onConfirmed(current);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (denied.includes(error?.code) || ['saved-version-unavailable', 'project-recovery-read-only'].includes(error?.code)) {
        onUnavailable(error);
      } else if (confirmed) {
        setFeedback({ kind: 'refresh', minimumVersion });
      } else if (error?.code === 'saved-version-label-changed' && error.current.labelVersion > selected.labelVersion) {
        setVersion(current => ({ ...current, label: error.current.label, labelVersion: error.current.labelVersion }));
        onCurrent(error.current);
        setFeedback({ kind: 'changed' });
      } else if (signal.aborted || error?.code === 'saved-version-label-unconfirmed') {
        setFeedback({ kind: 'unconfirmed', attempt });
      } else {
        setFeedback({ kind: 'invalid' });
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }

  function save(event) {
    event.preventDefault();
    if (!editable || label === version.label) return;
    if (label === undefined) {
      setFeedback({ kind: 'invalid' });
      return;
    }
    void check({ version, label, operationId: crypto.randomUUID() });
  }

  function changeLabel(value) {
    setValue(value);
    if (feedback?.kind === 'invalid') setFeedback(null);
  }

  return <form className="latex-cloud-history-label-editor" aria-label={editTitle} aria-busy={Boolean(pending)} onSubmit={save}>
    <strong>{versionText(version.revision)}</strong>
    <label>{labelTitle}
      <input ref={input} type="text" dir="auto" value={value} maxLength={retainedVersionLabelLength} disabled={!editable}
        aria-invalid={feedback?.kind === 'invalid' || undefined}
        onChange={event => changeLabel(event.target.value)} />
    </label>
    {feedback?.kind === 'changed' && <div role="alert" className="latex-cloud-history-label-feedback">
      <p className="error-text">{t('此版本标签已更改。请查看当前标签后再保存。',
        'This version label changed. Review its current value before saving again.')}</p>
      <dl><dt>{t('当前标签', 'Current label')}</dt>
        <dd>{version.label === null ? t('无标签', 'No label') : <bdi>{version.label}</bdi>}</dd></dl>
    </div>}
    {retry && <p className="error-text" role="alert">{t('无法确认此版本标签是否已保存。',
      'Could not confirm whether this version label was saved.')}</p>}
    {readback && <p className="error-text" role="alert">{t('无法刷新此版本标签。请重试。',
      'Could not refresh this version label. Try again.')}</p>}
    {feedback?.kind === 'invalid' && <p className="error-text" role="alert">{t('无法保存此版本标签。请检查标签后重试。',
      'Could not save this version label. Check the label and try again.')}</p>}
    <div className="latex-cloud-history-label-actions">
      {pending ? <span role="status">{pending === 'save' ? t('保存云端中…', 'Saving to cloud…')
        : t('正在读取保存版本…', 'Loading saved versions…')}</span>
        : retry ? <Button ref={recoveryAction} variant="primary" onClick={() => void check(retry)}>{t('重试保存标签', 'Retry saving label')}</Button>
          : readback ? <Button ref={recoveryAction} variant="primary" onClick={() => void check(undefined, feedback.minimumVersion)}>
            {t('刷新版本标签', 'Refresh version label')}</Button>
            : <>
              <Button type="submit" variant="primary" disabled={label === version.label}>{t('保存标签', 'Save label')}</Button>
              <Button disabled={!value} onClick={() => changeLabel('')}>{t('清除标签', 'Clear label')}</Button>
            </>}
      <Button disabled={pending} onClick={onClose}>{t('取消', 'Cancel')}</Button>
    </div>
  </form>;
}

export function CloudVersionHistory({ projectId, projectTitle, checkpointOwner, dismiss, compileSavedVersion, prepareDraftRestore, noticeVersion }) {
  const { t, locale, formatNumber, direction } = useLanguage();
  const timelineHeading = useId();
  const dates = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
  const [history, setHistory] = useState(null);
  const [noticeTarget, setNoticeTarget] = useState(noticeVersion);
  const [actorPage, setActorPage] = useState(null);
  const [labelPage, setLabelPage] = useState(null);
  const [filters, setFilters] = useState(noFilters);
  const [labelTarget, setLabelTarget] = useState(null);
  const [labelUpdated, setLabelUpdated] = useState(false);
  const [comparison, setComparison] = useState(null);
  const [restoration, setRestoration] = useState(null);
  const [working, setWorking] = useState(null);
  const [problem, setProblem] = useState(null);
  const [downloaded, setDownloaded] = useState(null);
  const active = useRef(null);
  const applying = useRef(null);
  const [comparisonHeading, focusComparison] = useFocusRequest();
  const [refreshButton, focusRefresh] = useFocusRequest();
  const [editLabelButton, focusEditLabel] = useFocusRequest();
  const [restoreButton, focusRestore] = useFocusRequest();
  const canRestore = Boolean(prepareDraftRestore);
  const timeline = matchesFilters(history, filters) ? history : null;
  const comparisonHistory = timeline ?? (comparison ? history : null);
  const choices = comparisonHistory ? [...comparisonHistory.versions, ...comparisonHistory.pinned] : [];
  const from = choices.find(version => version.snapshotId === comparisonHistory?.from);
  const to = choices.find(version => version.snapshotId === comparisonHistory?.to);
  // A save notice targets one specific revision. The comparison can still
  // start on an older version, even when a newer save arrived in the meantime.
  const selectedVersion = noticeTarget ? timeline?.versions[noticeIndex(timeline.versions, noticeTarget)]
    : timeline?.versions.find(version => version.snapshotId === timeline.from);
  const missingNotice = noticeTarget && timeline && !selectedVersion;

  const clearHistory = useCallback(() => {
    setHistory(null);
    setComparison(null);
    setRestoration(null);
    setActorPage(null);
    setLabelPage(null);
    setFilters(noFilters);
    setLabelTarget(null);
    setLabelUpdated(false);
  }, []);

  const run = useCallback(async (kind, phase, work) => {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const progress = step => { if (!signal.aborted) setWorking({ ...step, kind }); };
    progress({ phase });
    setProblem(null);
    setDownloaded(null);
    const delivery = watchAccountDelivery(checkpointOwner, signal, projectId);
    try {
      await work(signal, delivery.confirm, progress);
    } catch (error) {
      if (signal.aborted) return;
      if (denied.includes(error?.code)) clearHistory();
      if (error?.code === 'saved-version-unavailable' && kind !== 'restore') setComparison(null);
      if (kind === 'restore' && ['saved-version-unavailable', 'saved-version-restore-unavailable'].includes(error?.code)) {
        setRestoration(null);
        focusRefresh();
      }
      setProblem({ error, format: kind === 'restore' ? 'compare' : kind });
      controller.abort();
    } finally {
      delivery.stop();
      if (active.current === controller) {
        active.current = null;
        setWorking(null);
      }
    }
  }, [checkpointOwner, clearHistory, focusRefresh, projectId]);

  const load = useCallback(({ before, notice, filters: requested = noFilters, reloadDirectories = false, keepComparison = false } = {}) => {
    return run('versions', 'versions', async (signal, confirmSession) => {
      const page = await readAccountSavedVersions(projectId, checkpointOwner, {
        before, signal, timeline: true, savedBy: requested.savedBy || undefined, label: requested.label || undefined,
      });
      await confirmSession();
      const hasActors = page.timelineVersion === 1;
      const shown = { savedBy: hasActors ? requested.savedBy : '', label: page.labelsAvailable ? requested.label : '' };
      if (!hasActors) setActorPage(null);
      if (!page.labelsAvailable) setLabelPage(null);
      setFilters(shown);
      setHistory(previous => mergeHistory(previous, page, before, shown, keepComparison, notice));
      if (reloadDirectories) {
        const [actors, labels] = await Promise.all([
          hasActors ? readSavedVersionActors(projectId, checkpointOwner, { signal }) : null,
          page.labelsAvailable ? readSavedVersionLabels(projectId, checkpointOwner, { signal }) : null,
        ]);
        await confirmSession();
        setActorPage(actors);
        setLabelPage(labels);
      }
    });
  }, [checkpointOwner, projectId, run]);

  useLayoutEffect(() => {
    clearHistory();
    return () => {
      active.current?.abort();
      active.current = null;
      applying.current?.abort();
      applying.current = null;
    };
  }, [projectId, checkpointOwner, clearHistory]);
  useEffect(() => { void load({ reloadDirectories: true, notice: noticeVersion }); }, [load, noticeVersion]);

  useLayoutEffect(() => {
    if (canRestore) return;
    if (working?.kind === 'restore') {
      active.current?.abort();
      active.current = null;
      setWorking(null);
    }
    if (restoration) {
      applying.current?.abort();
      setRestoration(null);
      focusRefresh();
    }
  }, [canRestore, working?.kind, restoration, focusRefresh]);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setWorking(null);
  }

  function refresh() {
    cancel();
    setComparison(null);
    setLabelUpdated(false);
    void load({ filters, reloadDirectories: true, notice: noticeTarget });
  }

  function filterBy(field, value) {
    if (value === filters[field]) return;
    cancel();
    setNoticeTarget(null);
    const next = { ...filters, [field]: value };
    setFilters(next);
    setLabelUpdated(false);
    void load({ filters: next, reloadDirectories: !actorPage || (history?.labelsAvailable && !labelPage),
      keepComparison: Boolean(comparison) });
  }

  function loadMoreActors() {
    const before = actorPage?.nextBefore;
    if (before == null) return;
    void run('actors', 'versions', async (signal, confirmSession) => {
      const directory = await readSavedVersionActors(projectId, checkpointOwner, { before, signal });
      await confirmSession();
      setActorPage(previous => {
        const known = new Set(previous.actors.map(actor => actor.id));
        return { ...directory, actors: [...previous.actors, ...directory.actors.filter(actor => !known.has(actor.id))] };
      });
    });
  }

  function loadMoreLabels() {
    const before = labelPage?.nextBefore;
    if (before == null) return;
    void run('labels', 'versions', async (signal, confirmSession) => {
      const directory = await readSavedVersionLabels(projectId, checkpointOwner, { before, signal });
      await confirmSession();
      setLabelPage(previous => {
        const known = new Set(previous.labels.map(entry => entry.label));
        return { ...directory, labels: [...previous.labels, ...directory.labels.filter(entry => !known.has(entry.label))] };
      });
    });
  }

  function updateLabel(current) {
    setHistory(previous => updateVersionLabel(previous, labelTarget, current, Boolean(comparison)));
  }

  function closeLabel(current) {
    setLabelTarget(null);
    if (current ? !filters.label || current.label === filters.label : selectedVersion?.snapshotId === labelTarget.snapshotId) {
      focusEditLabel();
    } else {
      focusRefresh();
    }
  }

  function finishLabel(current) {
    updateLabel(current);
    closeLabel(current);
    setLabelUpdated(true);
    void run('labels', 'versions', async (signal, confirmSession) => {
      const directory = await readSavedVersionLabels(projectId, checkpointOwner, { signal });
      await confirmSession();
      setLabelPage(directory);
    });
  }

  function labelUnavailable(error) {
    if (denied.includes(error?.code)) clearHistory();
    else setLabelTarget(null);
    setProblem({ error, format: 'compare' });
    focusRefresh();
  }

  function choose(side, id, selectRow = false) {
    // Changing comparison controls alone must not retarget a notice download.
    if (selectRow) setNoticeTarget(null);
    if (history[side] === id && !(selectRow && noticeTarget)) return;
    if (working?.kind === 'compare') cancel();
    const other = side === 'from' ? 'to' : 'from';
    setHistory(previous => ({
      ...previous, [side]: id, [other]: previous[other] === id ? previous[side] : previous[other],
    }));
    setComparison(null);
    setProblem(null);
    setDownloaded(null);
    setLabelUpdated(false);
  }

  function compare(event) {
    event.preventDefault();
    if (!from || !to || from.snapshotId === to.snapshotId || active.current) return;
    setComparison(null);
    void run('compare', 'comparison', async (signal, confirmSession) => {
      const pair = [from, to];
      const [saved, current] = await Promise.all(pair.map(version => readSavedVersionSource(projectId, checkpointOwner, version, { signal })));
      await Promise.all(pair.map(version => recheckSavedVersion(projectId, checkpointOwner, version, { signal })));
      await confirmSession();
      setComparison({ saved, current, revisions: pair.map(version => version.revision), key: from.snapshotId + '/' + to.snapshotId });
      focusComparison();
    });
  }

  function download(format) {
    if (!selectedVersion) return;
    void run(format, 'snapshot', async (signal, confirmSession, onProgress) => {
      const options = { signal, onProgress };
      const result = format === 'pdf'
        ? await prepareSavedVersionPdf(projectId, checkpointOwner, selectedVersion, { ...options, compile: compileSavedVersion })
        : await prepareSavedVersionZip(projectId, checkpointOwner, selectedVersion, options);
      await confirmSession();
      downloadBlob(result.pdf ?? result.archive, result.name);
      setDownloaded({ format, revision: selectedVersion.revision });
    });
  }

  function prepareRestoration(version, previousView) {
    if (!version || !prepareDraftRestore) return;
    void run('restore', 'snapshot', async (signal, confirmSession) => {
      const saved = await readSavedVersionSource(projectId, checkpointOwner, version, { signal });
      await confirmSession();
      const recheck = signal => recheckSavedVersionHead(projectId, checkpointOwner, version, { signal });
      const prepared = await prepareDraftRestore({ version, recheck, signal });
      await confirmSession();
      if (!prepared) throw Object.assign(new Error(), { code: 'saved-version-restore-unavailable' });
      setRestoration(previous => ({ generation: (previous?.generation ?? 0) + 1, version, saved, previousView, ...prepared }));
      focusComparison();
    });
  }

  async function applyRestoration(plan, signal) {
    if (!canRestore || !restoration || active.current || applying.current) return false;
    const controller = new AbortController();
    applying.current = controller;
    try {
      return await restoration.restore(plan, AbortSignal.any([signal, controller.signal]));
    } finally {
      if (applying.current === controller) applying.current = null;
    }
  }

  function leaveRestoration() {
    if (working?.kind === 'restore') cancel();
    applying.current?.abort();
    setRestoration(null);
    setProblem(null);
    focusRestore();
  }

  function dismissHistory() {
    active.current?.abort();
    applying.current?.abort();
    dismiss();
  }

  const versionText = revision => t('版本 {version}', 'Version {version}', { version: formatNumber(revision) });
  const versionOptions = choices.map(version =>
    <option key={version.snapshotId} value={version.snapshotId}>{versionText(version.revision)}</option>);
  const saverName = actor => actor.kind === 'former' ? t('前成员', 'Former member')
    : actor.kind === 'guest' ? t('访客', 'Guest') : actor.displayName || t('项目成员', 'Project member');
  const actors = actorPage?.actors ?? [];
  const { savedBy, label } = filters;
  let selectedActor = null;
  if (savedBy && !actors.some(actor => actor.id === savedBy)) {
    const latest = timeline?.versions[0];
    selectedActor = latest?.savedBy ? { ...latest.savedBy, lastRevision: latest.revision }
      : { id: savedBy, kind: savedBy === 'guest' ? 'guest' : 'member' };
  }
  const actorOptions = selectedActor ? [...actors, selectedActor] : actors;
  const labels = new Set(labelPage?.labels.map(entry => entry.label));
  for (const version of timeline?.versions ?? []) if (version.label) labels.add(version.label);
  if (label) labels.add(label);
  const saverLabel = t('保存人', 'Saved by');
  const labelTitle = t('版本标签', 'Version label');
  const restoring = canRestore ? restoration : null;
  const editingSelection = Boolean(labelTarget || restoring);
  const filteringDisabled = editingSelection || ['zip', 'pdf', 'restore'].includes(working?.kind);
  const selectingDisabled = editingSelection || (working !== null && !['compare', 'labels'].includes(working.kind));
  const actionsDisabled = Boolean(working) || editingSelection;
  const downloadVersion = selectedVersion && { version: formatNumber(selectedVersion.revision) };
  const selectionHint = t('请选择两个保存版本进行比较。', 'Choose two saved versions to compare.');
  const comparisonTitle = t('版本比较', 'Version comparison');
  const restorationTitle = restoring && t('从版本 {version} 恢复内容', 'Restore changes from version {version}', {
    version: formatNumber(restoring.version.revision),
  });
  const restoreUnavailable = problem?.error?.code === 'saved-version-restore-unavailable';

  return <Dialog wide className="latex-cloud-version-history" title={t('版本历史', 'Version history')}
    description={projectTitle} dismiss={dismissHistory} dir={direction}>
    <SavedVersionActivity className="latex-cloud-history-feedback" {...{ working, downloaded, cancel }}
      problem={restoreUnavailable ? null : problem} />
    {restoreUnavailable && <div className="latex-cloud-history-feedback">
      <p className="error-text" role="alert">{t('无法开始恢复。请重新打开项目后重试。',
        'Could not start restoration. Reopen this project and try again.')}</p>
    </div>}
    <div className="latex-cloud-history-workspace">
      <section className="latex-cloud-history-timeline" aria-labelledby={timelineHeading}>
        <header>
          <h3 id={timelineHeading}>{t('已保存版本', 'Saved versions')}</h3>
          <Button ref={refreshButton} icon={RefreshCw} disabled={selectingDisabled} onClick={refresh}>
            {t('刷新版本列表', 'Refresh saved versions')}</Button>
        </header>
        {actorPage && history?.timelineVersion === 1 && actorOptions.length > 0 && <div className="latex-cloud-history-filter">
          <label>{saverLabel}
            <select value={savedBy} disabled={filteringDisabled} onChange={event => filterBy('savedBy', event.target.value)}>
              <option value="">{t('所有人', 'Everyone')}</option>
              {actorOptions.map(actor => {
                const name = saverName(actor);
                const label = direction === 'rtl' ? '\u2068' + name + '\u2069' : name;
                return <option key={actor.id} value={actor.id}>
                  {label}{actor.lastRevision && ' · ' + versionText(actor.lastRevision)}
                </option>;
              })}
            </select>
          </label>
          {actorPage.nextBefore && <Button disabled={actionsDisabled} onClick={loadMoreActors}>
            {t('加载更多保存人', 'Load more save actors')}</Button>}
        </div>}
        {history?.labelsAvailable && <div className="latex-cloud-history-filter">
          <label>{labelTitle}
            <select value={label} disabled={filteringDisabled} onChange={event => filterBy('label', event.target.value)}>
              <option value="">{t('所有版本标签', 'All version labels')}</option>
              {[...labels].map(name => <option key={name} value={name} dir="auto">{name}</option>)}
            </select>
          </label>
          {labelPage?.nextBefore && <Button disabled={actionsDisabled} onClick={loadMoreLabels}>
            {t('加载更多版本标签', 'Load more version labels')}</Button>}
        </div>}
        {missingNotice && !working && <p role="status" className="muted">
          {versionText(noticeTarget.revision)} · {timeline.nextBefore ? t('加载更早的版本', 'Load older versions')
            : t('此保存版本已不可用。请刷新已保存版本后重试。', 'This saved version is no longer available. Refresh saved versions and try again.')}
        </p>}
        <div className="latex-cloud-history-rows">
          {timeline && (timeline.versions.length === 0
            ? <p className="muted">{savedBy || label ? t('没有符合此筛选条件的保存版本。', 'No saved versions match this filter.')
              : t('没有可下载的已保存版本。', 'No saved versions are available to download.')}</p>
            : <ol>
              {timeline.versions.map(version => <li key={version.snapshotId}>
                <button type="button" aria-pressed={selectedVersion === version} disabled={selectingDisabled}
                  onClick={() => { if (selectedVersion !== version) choose('from', version.snapshotId, true); }}>
                  <span><strong>{versionText(version.revision)}</strong>
                    {version.isHead && <span className="latex-cloud-history-head">{t('当前保存版', 'Current saved version')}</span>}</span>
                  <time dateTime={version.committedAt}>{dates.format(new Date(version.committedAt))}</time>
                  {version.savedBy && <span className="latex-cloud-history-saver">
                    <span className="sr-only">{saverLabel} </span><bdi>{saverName(version.savedBy)}</bdi>
                  </span>}
                  {timeline.labelsAvailable && version.label && <span className="latex-cloud-history-version-label">
                    <span className="sr-only">{labelTitle} </span><bdi>{version.label}</bdi>
                  </span>}
                </button>
              </li>)}
            </ol>)}
          {timeline?.nextBefore && <Button disabled={actionsDisabled}
            onClick={() => void load({ before: timeline.nextBefore, filters, notice: noticeTarget })}>
            {t('加载更早的版本', 'Load older versions')}</Button>}
        </div>
        {labelTarget ? <SavedVersionLabelEditor key={labelTarget.snapshotId} projectId={projectId} checkpointOwner={checkpointOwner}
          target={labelTarget} versionText={versionText} onClose={() => closeLabel()} onCurrent={updateLabel}
          onConfirmed={finishLabel} onUnavailable={labelUnavailable} /> : selectedVersion && <div className="latex-cloud-history-downloads" role="group"
          aria-label={versionText(selectedVersion.revision)}>
          <strong>{versionText(selectedVersion.revision)}</strong>
          <Button icon={Download} disabled={actionsDisabled} onClick={() => download('zip')}
            aria-label={t('下载版本 {version} 的源码 ZIP', 'Download source ZIP for version {version}', downloadVersion)}>
            {t('下载源码 ZIP', 'Download source ZIP')}
          </Button>
          {compileSavedVersion && <Button icon={Download} disabled={actionsDisabled} onClick={() => download('pdf')}
            aria-label={t('下载版本 {version} 的 PDF', 'Download PDF for version {version}', downloadVersion)}>
            {t('下载 PDF', 'Download PDF')}
          </Button>}
          {canRestore && <Button ref={restoreButton} icon={RotateCcw} disabled={actionsDisabled}
            onClick={() => prepareRestoration(selectedVersion)}>{t('恢复选中的内容', 'Restore selected changes')}</Button>}
          {timeline.labelsAvailable && <Button ref={editLabelButton} disabled={editingSelection || Boolean(working && working.kind !== 'labels')}
            onClick={() => { cancel(); setLabelUpdated(false); setLabelTarget(selectedVersion); }}>
            {t('编辑版本标签', 'Edit version label')}</Button>}
        </div>}
        {labelUpdated && <p className="latex-cloud-history-label-status" role="status">{t('版本标签已更新。', 'Version label updated.')}</p>}
      </section>
      <section className="latex-cloud-history-content" aria-label={restorationTitle || comparisonTitle}>
        {restoring ? <VersionComparison key={'restore-' + restoring.generation} saved={restoring.saved} current={restoring.current}
          name={restorationTitle} savedRevisions={[restoring.version.revision]} shared sharedSourceRestore initialHeading={comparisonHeading}
          initialPath={restoring.previousView?.path} previousView={restoring.previousView}
          restore={applyRestoration} back={leaveRestoration} refresh={selection => prepareRestoration(restoring.version, selection)} /> : <>
          {from && !missingNotice && <form className="latex-cloud-history-options" onSubmit={compare}>
            <label>{t('起始版本', 'From version')}
              <select value={from.snapshotId} disabled={selectingDisabled}
                onChange={event => choose('from', event.target.value)}>{versionOptions}</select>
            </label>
            <label>{t('目标版本', 'To version')}
              <select value={to?.snapshotId ?? ''} disabled={selectingDisabled || !to}
                onChange={event => choose('to', event.target.value)}>
                {!to && <option value="">—</option>}{versionOptions}
              </select>
            </label>
            <Button type="submit" variant="primary" icon={FileDiff} disabled={actionsDisabled || !to}>
              {t('比较保存版本', 'Compare saved versions')}</Button>
          </form>}
          {comparison ? <VersionComparison key={comparison.key} saved={comparison.saved} current={comparison.current}
            savedRevisions={comparison.revisions} name={comparisonTitle} initialHeading={comparisonHeading} />
            : from && !to && !missingNotice && <p className="muted">{selectionHint}</p>}
        </>}
      </section>
    </div>
  </Dialog>;
}
