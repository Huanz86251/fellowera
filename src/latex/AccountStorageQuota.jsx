import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { AccountSavedVersions } from './AccountSavedVersions.jsx';
import { changeAccountStorageQuota, quotaUsageByPhase, readAccountStorageQuota } from './accountStorageQuota.js';

export function useAccountStorageQuota(checkpointOwner, storageChange, catalogRevision, roomRecoveryVersion = 0) {
  const [readback, setReadback] = useState(null);
  const latest = useRef(0);
  const reload = useCallback(async (signal) => {
    const request = ++latest.current;
    try {
      const usage = await readAccountStorageQuota(checkpointOwner, { signal });
      signal.throwIfAborted();
      if (request === latest.current) setReadback({ checkpointOwner, usage, roomRecoveryVersion });
      return usage;
    } catch (error) {
      if (!signal.aborted && request === latest.current) {
        setReadback(previous => ({ ...(previous?.checkpointOwner === checkpointOwner ? previous : { checkpointOwner }), readFailed: true }));
      }
      throw error;
    }
  }, [checkpointOwner, roomRecoveryVersion]);

  useEffect(() => {
    if (!isCheckpointOwner(checkpointOwner)) return;
    const controller = new AbortController();
    void reload(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [checkpointOwner, reload, storageChange, catalogRevision]);

  const current = isCheckpointOwner(checkpointOwner) && readback?.checkpointOwner === checkpointOwner ? readback : null;
  return {
    usage: current?.usage ?? null,
    readFailed: current?.readFailed === true,
    recoveryReadVersion: current?.roomRecoveryVersion ?? 0,
    reload,
    clear: () => setReadback(current => current?.checkpointOwner === checkpointOwner ? null : current),
  };
}

function phaseName(state, t) {
  switch (state) {
    case 'kept': return t('长期保留', 'Long-term');
    case 'temporary': return t('临时保留', 'Temporary');
    case 'recovery': return t('可恢复', 'In recovery');
    case 'purge-due': return t('恢复期已结束', 'Recovery ended');
    default: return t('尚无分配状态', 'No allocation status');
  }
}

function QuotaDate({ value, dates }) {
  const date = new Date(value);
  return <time dateTime={date.toISOString()}>{dates.format(date)}</time>;
}

function sameTemporaryCycle(left, right) {
  return left?.temporarySince === right?.temporarySince && left?.expiresAt === right?.expiresAt &&
    left?.recoveryUntil === right?.recoveryUntil;
}

function QuotaBreakdown({ usage, hidden }) {
  const { t, formatNumber } = useLanguage();
  const phases = quotaUsageByPhase(usage.projects);
  const rows = [
    [t('长期项目', 'Long-term projects'), phases.kept, usage.policyEnabled],
    [t('临时项目', 'Temporary projects'), phases.temporary, usage.policyEnabled],
    [t('恢复期内的项目', 'Projects in recovery'), phases.recovery, usage.policyEnabled],
    [t('已过恢复期的项目', 'Projects past recovery'), phases['purge-due']],
    [t('其他当前稿件', 'Other current manuscripts'), phases.unclassified],
    [t('旧版本', 'Version history'), usage.historyBytes, true],
    [t('工作草稿', 'Working drafts'), usage.workingBytes],
    [t('上传内容与预留', 'Uploads and reservations'), usage.unrootedBytes + usage.detachedPendingBytes],
    [t('已过期但仍计入的上传', 'Expired uploads still counted'), usage.detachedExpiredBytes],
    [t('待释放', 'Pending release'), usage.pendingReleaseBytes],
  ];
  return <dl className="latex-account-quota-usage" hidden={hidden}>
    {rows.filter(([, bytes, always]) => always || bytes > 0).map(([label, bytes]) => (
      <div key={label}><dt>{label}</dt><dd>{t('{bytes} 字节', '{bytes} bytes', { bytes: formatNumber(bytes) })}</dd></div>
    ))}
  </dl>;
}

function QuotaProject({ project, usage, title, dates, checkpointOwner, disabled, allocationPending, beginPreview }) {
  const { t, formatNumber } = useLanguage();
  const nameId = useId();
  const { id, state, ownerPriority, currentBytes, expiresAt, recoveryUntil } = project;
  const active = state === 'kept' || state === 'temporary';
  const large = currentBytes > usage.longTermLimitBytes;
  const nominated = usage.nominatedProjectId === id;
  const hasPriority = ownerPriority != null;
  const canChange = usage.policyEnabled && (active || state === 'recovery');
  return <li className="latex-account-project">
    <div className="latex-account-project-detail">
      <strong id={nameId}><bdi>{title}</bdi></strong>
      <p>{phaseName(state, t)}{' · '}{t('当前版本 {bytes} 字节', '{bytes} bytes in the current version', {
        bytes: formatNumber(currentBytes),
      })}{nominated && <> {' · '}{t('已指定为大型项目', 'Designated large project')}</>}
        {hasPriority && <> {' · '}{t('已设优先保留', 'Prioritized')}</>}</p>
      {state === 'temporary' && <p>{t('临时保留至', 'Temporary until')}{' '}<QuotaDate value={expiresAt} dates={dates} />{' · '}
        {t('可恢复至', 'Recovery available until')}{' '}<QuotaDate value={recoveryUntil} dates={dates} /></p>}
      {state === 'recovery' && <p>{t('可恢复至', 'Recovery available until')}{' '}<QuotaDate value={recoveryUntil} dates={dates} /></p>}
      {state === 'purge-due' && <p>{t('恢复期结束于', 'Recovery ended on')}{' '}<QuotaDate value={recoveryUntil} dates={dates} />{' · '}
        {t('已无法恢复', 'Restoration unavailable')}</p>}
    </div>
    {canChange && <div className="latex-account-project-actions">
      {active && !large && <Button aria-describedby={nameId} disabled={disabled || allocationPending}
        onClick={event => beginPreview({ type: 'priority', projectId: id, priority: hasPriority ? null : 0 }, event.currentTarget)}>
        {hasPriority ? t('查看恢复默认优先级的方案…', 'Review resetting priority…') : t('查看优先保留方案…', 'Review prioritizing…')}
      </Button>}
      {active && (large || nominated) && <Button aria-describedby={nameId} disabled={disabled || allocationPending}
        onClick={event => beginPreview({ type: 'nominate', projectId: nominated ? null : id }, event.currentTarget)}>
        {nominated ? t('查看取消大型项目指定的方案…', 'Review clearing large-project choice…')
          : t('查看指定为大型项目的方案…', 'Review designating as large project…')}
      </Button>}
      {state === 'recovery' && <Button aria-describedby={nameId} disabled={disabled || allocationPending}
        onClick={event => beginPreview({ type: 'restore', projectId: id, priority: 0, ...(large && { nominate: true }) }, event.currentTarget)}>
        {large ? t('查看按大型项目恢复的方案…', 'Review restoring as large project…')
          : t('查看恢复方案…', 'Review restoring…')}
      </Button>}
    </div>}
    {project.retainedDownloads && ['temporary', 'recovery'].includes(state) && <AccountSavedVersions projectId={id} checkpointOwner={checkpointOwner}
      dates={dates} disabled={disabled} />}
  </li>;
}

export function AccountStorageQuota({ checkpointOwner, quota, dates, projects = [], disabled, expanded = false, roomRecoveryVersion = 0 }) {
  const { t, formatNumber } = useLanguage();
  const [open, setOpen] = useState(expanded || quota.readFailed);
  const [pending, setPending] = useState(null);
  const [preview, setReview] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [reviewHeading, focusReview] = useFocusRequest();
  const [status, focusStatus] = useFocusRequest();
  const controller = useRef(null);
  const trigger = useRef(null);
  const returnFocus = useRef(false);
  const sectionId = useId();
  const headingId = useId();
  const { usage, readFailed, reload, clear, recoveryReadVersion = 0 } = quota;
  const unconfirmed = feedback === 'confirm-unavailable';
  const currentPreview = preview?.roomRecoveryVersion === roomRecoveryVersion;
  // A signed recovery refusal retires an unsubmitted preview. A submitted operation keeps its exact retry.
  const review = currentPreview || unconfirmed || pending === 'confirm' ? preview : null;
  const reviewOpen = Boolean(review);
  const shownFeedback = preview && !review ? 'preview-stale' : feedback || (readFailed ? 'refresh-unavailable' : '');
  const allocationPending = recoveryReadVersion < roomRecoveryVersion;
  useEffect(() => () => controller.current?.abort(), []);
  useLayoutEffect(() => {
    if (!review && returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [review]);
  if (!usage && !readFailed) return null;

  const busy = disabled || Boolean(pending);
  const titles = new Map(projects.map(project => [project.id, project.title]));
  const current = new Map(usage?.projects.map(project => [project.id, project]));
  const titleOf = id => current.get(id)?.title ?? titles.get(id) ?? id;
  const total = usage && { used: formatNumber(usage.totalBytes), limit: formatNumber(usage.totalLimitBytes) };
  const summary = usage && (usage.policyEnabled
    ? t('此账户已计入 {used} / {limit} 字节。', 'This account has {used} of {limit} bytes counted.', total)
    : t('此账户已计入 {used} 字节。', 'This account has {used} bytes counted.', total));

  async function run(phase, operation) {
    if (busy || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setPending(phase);
    try { await operation(request.signal); }
    catch {
      if (!request.signal.aborted) {
        setFeedback(phase === 'confirm' ? 'confirm-unavailable' : 'preview-unavailable');
        focusStatus();
      }
    } finally {
      if (controller.current === request) {
        controller.current = null;
        if (!request.signal.aborted) setPending(null);
      }
    }
  }

  async function refresh(signal, result = '') {
    try {
      await reload(signal);
      signal.throwIfAborted();
      setNeedsRefresh(false);
      setFeedback(result);
      if (result) focusStatus();
    } catch {
      if (signal.aborted) return;
      setNeedsRefresh(true);
      setFeedback(result === 'applied' ? 'applied-refresh-unavailable' : 'refresh-unavailable');
      focusStatus();
    }
  }

  function beginPreview(action, button) {
    if (allocationPending) return;
    trigger.current = button;
    void run('preview', async signal => {
      setReview(null);
      setFeedback('');
      const result = await changeAccountStorageQuota(checkpointOwner, { intent: 'preview', action }, { signal });
      signal.throwIfAborted();
      if (result.kind === 'session-changed' || result.kind === 'disabled') return clear();
      if (result.kind === 'inventory-stale' || result.kind === 'preview-stale') return refresh(signal, 'preview-stale');
      if (result.kind === 'refused') {
        setFeedback(result.reason === 'restore-needs-kept-space' ? result.reason : 'refused');
        focusStatus();
        return;
      }
      if (result.kind !== 'preview') throw new Error('Storage preview is unavailable.');
      const confirmation = {
        intent: 'confirm', action, operationId: crypto.randomUUID(),
        expectedGeneration: result.generation, previewToken: result.token,
      };
      setReview({ result, confirmation, roomRecoveryVersion });
      focusReview();
    });
  }

  function confirm() {
    if (!review || allocationPending && !unconfirmed) return;
    void run('confirm', async signal => {
      const result = await changeAccountStorageQuota(checkpointOwner, review.confirmation, { signal });
      signal.throwIfAborted();
      if (result.kind === 'session-changed' || result.kind === 'disabled') return clear();
      setReview(null);
      await refresh(signal, result.kind === 'applied' ? 'applied' : 'preview-stale');
    });
  }

  function dismissReview() {
    returnFocus.current = true;
    setReview(null);
    setFeedback('');
  }

  const messages = {
    'preview-unavailable': t('未能查看存储方案。请重试。', 'Could not preview the storage change. Try again.'),
    'confirm-unavailable': t('未能确认是否已更改存储设置。重试会核对同一笔请求。',
      'The storage change is unconfirmed. Retry to check the same request.'),
    'preview-stale': t('存储已发生变化。请重新查看方案后再确认。', 'Storage changed. Review a new preview before confirming.'),
    'applied': t('存储设置已更新。', 'Storage settings updated.'),
    'restore-needs-kept-space': t('长期存储没有足够空间恢复此项目。腾出空间后可重新查看恢复方案。',
      'There is not enough long-term storage to restore this project. Make room and review the restore again.'),
    'refused': t('此项存储设置目前无法更改。请刷新配额后重试。', 'This storage change is no longer available. Refresh usage and try again.'),
    'refresh-unavailable': usage ? t('未能读取当前用量。下方为上次成功读取的数据。',
      'Could not read current usage. The last verified usage is shown below.')
      : t('未能读取账户存储用量。', 'Could not read account storage usage.'),
    'applied-refresh-unavailable': t('存储设置已更新。未能读取最新用量，请刷新。',
      'Storage settings were updated. Refresh to see current usage.'),
  };
  const heading = t('账户存储计划', 'Account storage plan');
  const plan = review?.result;
  const before = plan?.before;
  const priorProjects = new Map(before?.projects.map(project => [project.id, project]));
  const nominationChanged = before ? before.nominatedProjectId !== plan.nominatedProjectId
    : Boolean(plan?.nominatedProjectId || review?.confirmation.action.projectId === null);
  // An older service gives only the resulting allocation. Show it in full when no baseline is available.
  const affected = plan?.projects.filter(project => {
    const previous = priorProjects.get(project.id);
    return !before || project.id === review.confirmation.action.projectId || project.state !== previous?.state ||
      !sameTemporaryCycle(previous?.temporaryCycle, project.temporaryCycle) ||
      (project.id === before.nominatedProjectId || project.id === plan.nominatedProjectId) && nominationChanged;
  });

  return <section className="latex-account-storage" aria-label={heading}>
    <div className="latex-account-project-actions">
      <Button aria-expanded={open} aria-controls={open ? sectionId : undefined} disabled={busy}
        onClick={() => setOpen(!open)}>{heading}</Button>
    </div>
    {open && <div className="latex-account-quota" id={sectionId}>
      {shownFeedback && <p ref={status} tabIndex={-1} role={shownFeedback === 'applied' ? 'status' : 'alert'}>{messages[shownFeedback]}</p>}
      {usage && <p hidden={reviewOpen}>{summary}</p>}
      {usage?.policyEnabled && <p className="muted" hidden={reviewOpen}>{t('常规长期额度为 {limit} 字节。指定一个超过此额度的大型项目时，其他项目可能转为临时保留。版本历史、工作草稿和待释放的数据也计入账户上限。',
        'The ordinary long-term allocation is {limit} bytes. Designating one larger manuscript can move other projects to temporary storage. Version history, working drafts, and storage awaiting release also count toward the account limit.',
        { limit: formatNumber(usage.longTermLimitBytes) })}</p>}
      {usage?.policyEnabled && usage.totalBytes >= usage.totalLimitBytes && <p role="status" hidden={reviewOpen}>
        {t('已达到存储总上限。增加用量前需腾出空间。', 'The account is at its storage limit. Make room before adding data.')}</p>}
      {usage?.releaseCoverage === 'legacy-unverified' && <p className="muted" hidden={reviewOpen}>{t('部分旧存储记录尚未核实，目前只能查看用量。',
        'Some older storage records remain unverified. Usage is available to view.')}</p>}
      {usage && <QuotaBreakdown usage={usage} hidden={reviewOpen} />}
      {pending && <Loader>{pending === 'preview' ? t('正在查看存储方案…', 'Reviewing storage change…')
        : pending === 'confirm' ? t('正在确认存储更改…', 'Confirming storage change…')
        : t('正在刷新用量…', 'Refreshing usage…')}</Loader>}
      {review && <section className="latex-account-storage" aria-labelledby={headingId}>
        <h3 id={headingId} ref={reviewHeading} tabIndex={-1}>{t('核对存储更改', 'Review storage change')}</h3>
        <ul className="latex-account-quota-preview">{affected.map(project => {
          const previous = priorProjects.get(project.id);
          const previousState = previous?.state;
          return <li key={project.id}>
            <bdi>{titleOf(project.id)}</bdi>{' · '}{t('{bytes} 字节', '{bytes} bytes', { bytes: formatNumber(project.headBytes) })}{' · '}
            {previousState && previousState !== project.state ? t('{before} → {after}', '{before} → {after}', {
              before: phaseName(previousState, t), after: phaseName(project.state, t),
            }) : phaseName(project.state, t)}
            {previousState === 'recovery' && <p>{t('可恢复至', 'Recovery available until')}{' '}
              <QuotaDate value={previous.temporaryCycle.recoveryUntil} dates={dates} /></p>}
            {project.state === 'temporary' && <p>{previousState === 'temporary' && sameTemporaryCycle(previous.temporaryCycle, project.temporaryCycle)
              ? t('临时保留至', 'Temporary until') : t('预计临时保留至', 'Estimated temporary expiry')}{' '}
              <QuotaDate value={project.temporaryCycle.expiresAt} dates={dates} /></p>}
          </li>;
        })}</ul>
        {nominationChanged && <p>{plan.nominatedProjectId
          ? <>{t('将指定此大型项目', 'Large project after confirmation')}{' · '}<bdi>{titleOf(plan.nominatedProjectId)}</bdi></>
          : t('将取消大型项目指定。', 'The large-project choice will be cleared.')}</p>}
        <div className="latex-account-project-actions">
          <Button disabled={busy || unconfirmed} onClick={dismissReview}>{t('取消', 'Cancel')}</Button>
          <Button variant="primary" disabled={busy || allocationPending && !unconfirmed} onClick={confirm}>{unconfirmed
            ? t('重试确认', 'Retry confirmation') : t('确认存储更改', 'Confirm storage change')}</Button>
        </div>
      </section>}
      {usage?.projects.length > 0 && <ul className="latex-account-projects" role="list" hidden={reviewOpen}>
        {usage.projects.map(project => <QuotaProject key={project.id} project={project} usage={usage} dates={dates}
          title={titleOf(project.id)} checkpointOwner={checkpointOwner}
          disabled={busy || reviewOpen || needsRefresh} allocationPending={allocationPending} beginPreview={beginPreview} />)}
      </ul>}
      <div className="latex-account-project-actions" hidden={reviewOpen}>
        <Button disabled={busy || reviewOpen} onClick={() => void run('refresh', signal => refresh(signal))}>
          {t('刷新用量', 'Refresh usage')}
        </Button>
      </div>
    </div>}
  </section>;
}
