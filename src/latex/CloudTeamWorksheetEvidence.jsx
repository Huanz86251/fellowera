import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { readTeamSavedWorksheetEvidence, readTeamSavedWorksheetEvidenceItem } from './accountCloudWorksheetEvidence.js';
import { WorksheetCells } from './SavedWorksheetCells.jsx';

function scopeLost(error) {
  return [401, 403].includes(error.status) || error.code === 'review-session-changed';
}

export function CloudTeamWorksheetEvidence({ projectId, task, owner, checkpoint, revision, Actor, locate, checkSession, onHasShared, restoreFocus }) {
  const { t, formatNumber } = useLanguage();
  const headingId = useId();
  const threadKey = task.threadIds.join(',');
  const scope = useMemo(() => ({ projectId, task: { id: task.id, threadIds: threadKey ? threadKey.split(',').map(Number) : [] },
    checkpointOwner: owner }), [projectId, task.id, threadKey, owner]);
  const capability = checkpoint.getCapability();
  const [listing, setListing] = useState(null);
  const [opened, setOpened] = useState(null);
  const [issue, setIssue] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  const heading = useRef(null);
  const current = useRef(null);
  current.current = { scope, capability, checkSession };

  function isCurrent() {
    return Boolean(owner && capability?.checkpointOwner === owner && !document.hidden &&
      current.current.scope === scope && current.current.capability === capability && checkpoint.getCapability() === capability &&
      !checkpoint.hasSessionChanged() && !checkpoint.getHistoryIssue());
  }

  useEffect(() => {
    let read;
    function retire() {
      read?.abort();
      active.current?.abort();
      active.current = null;
      if (heading.current?.parentElement.contains(document.activeElement)) restoreFocus();
      setListing(null);
      setOpened(null);
      setBusy(false);
      setIssue(null);
    }
    function refresh() {
      retire();
      if (!isCurrent()) return;
      read = new AbortController();
      const { signal } = read;
      void readTeamSavedWorksheetEvidence(scope, { signal }).then(({ attachments }) => {
        if (!signal.aborted && isCurrent()) setListing({ scope, capability, attachments });
      }).catch(error => {
        if (signal.aborted || !isCurrent()) return;
        if (scopeLost(error)) current.current.checkSession?.();
        else if (error.status !== 404 && error.status !== 405) setIssue('read');
      });
    }
    const unsubscribe = checkpoint.subscribe(() => { if (!isCurrent()) retire(); });
    const unsubscribeTask = checkpoint.subscribeAiTaskChange(id => { if (id === task.id) refresh(); });
    const unsubscribeAccount = watchWorkspaceAccountChanges(retire);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('offline', retire);
    window.addEventListener('online', refresh);
    refresh();
    return () => {
      unsubscribe();
      unsubscribeTask();
      unsubscribeAccount();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('offline', retire);
      window.removeEventListener('online', refresh);
      read?.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [scope, checkpoint, capability, task.id, restoreFocus]);

  const attachments = listing?.scope === scope && listing.capability === capability && isCurrent() ? listing.attachments : [];
  const hasShared = attachments.length > 0 || Boolean(issue);
  useEffect(() => {
    onHasShared(hasShared);
    return () => onHasShared(false);
  }, [hasShared, onHasShared]);

  async function run(action, record) {
    if (active.current || !isCurrent()) return;
    setIssue(null);
    if (action === 'read' && opened?.receipt.id === record.id) { setOpened(null); return; }
    const controller = new AbortController();
    active.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    setBusy(true);
    try {
      if (action === 'locate') {
        if (!await locate({ scope, record }, signal) && !controller.signal.aborted && isCurrent()) setIssue('location');
      } else {
        const detail = await readTeamSavedWorksheetEvidenceItem(scope, record.id, { signal });
        if (controller.signal.aborted || !isCurrent()) return;
        signal.throwIfAborted();
        if (detail.receipt.snapshotId === record.snapshotId && detail.receipt.projectionSha256 === record.projectionSha256) {
          setOpened(detail);
        }
      }
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
      if (scopeLost(error)) {
        setListing(null);
        setOpened(null);
        current.current.checkSession?.();
      } else if (error.status === 404) {
        heading.current?.focus({ preventScroll: true });
        setListing(previous => previous && ({ ...previous, attachments: previous.attachments.filter(entry => entry.id !== record.id) }));
        setOpened(previous => previous?.receipt.id === record.id ? null : previous);
        setIssue('missing');
      } else setIssue(action === 'locate' ? 'location' : 'read');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  if (!hasShared) return null;
  return <section aria-labelledby={headingId}>
    <h3 id={headingId} tabIndex={-1} ref={heading}>{t('与项目编辑者共享的工作表范围', 'Worksheet ranges shared with project editors')}</h3>
    {issue && <p role="status">{issue === 'location' ? t('无法在当前 PDF 中核对这条证据的位置。', 'Could not verify this evidence in the current PDF.') :
      issue === 'missing' ? t('这条证据已不再共享。', 'This evidence is no longer shared.') :
        t('无法读取此任务的共享证据。', 'Could not read shared evidence for this task.')}</p>}
    {attachments.map(record => <article className="latex-cloud-thread latex-cloud-evidence-record" key={record.id}
      aria-label={record.path + ' · ' + record.sheet.name + ' ' + record.range} data-shared-worksheet-id={record.id}>
      <strong dir="auto"><bdi>{record.path}</bdi></strong>
      <p><bdi>{record.sheet.name}</bdi> · <bdi dir="ltr">{record.range}</bdi> · {' '}
        {t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(record.revision) })}</p>
      <Actor actor={record.actor} committedAt={record.sharedAt} />
      <div className="latex-inline-actions">
        <Button type="button" aria-disabled={busy} aria-expanded={opened?.receipt.id === record.id} onClick={() => void run('read', record)}>
          {opened?.receipt.id === record.id ? t('收起证据', 'Hide evidence') : t('查看证据', 'View evidence')}</Button>
        {locate && record.revision === revision && <Button type="button" aria-disabled={busy} onClick={() => void run('locate', record)}>
          {t('在 PDF 上查看', 'Show on PDF')}</Button>}
      </div>
      {opened?.receipt.id === record.id && <WorksheetCells cells={opened.cells} title={t('已共享的单元格', 'Shared cells')} />}
    </article>)}
  </section>;
}
