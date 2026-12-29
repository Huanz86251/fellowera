import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useId, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { describePublicationSource } from '../evidence/publication-sources.js';
import { useLanguage } from '../shared/locale.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { OriginalTaskComments } from './OriginalTaskComments.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { ReviewPanel } from './AccountReviewDialog.jsx';
import { readCloudTaskChartAnchor, readCloudTaskEvidence, readCloudTaskEvidenceList, revokeCloudTaskEvidence,
  shareCloudTaskEvidence } from './accountCloudTaskEvidence.js';
import { CalculationEvidenceValues, CloudEvidenceProposals } from './CloudEvidenceProposals.jsx';
import { CloudSavedTextEvidence } from './CloudSavedTextEvidence.jsx';
import { CloudSavedWorksheetEvidence } from './CloudSavedWorksheetEvidence.jsx';
import { CloudTeamWorksheetEvidence } from './CloudTeamWorksheetEvidence.jsx';
import { CloudSavedPdfEvidence } from './CloudSavedPdfEvidence.jsx';
import { maxLocalChartRecordBytes, projectCloudTaskChartSource } from './cloudTaskChartEvidence.js';
import { matchesCloudTaskEvidenceAnchor, normalizeCloudTaskEvidence, projectCloudTaskEvidence } from './cloudTaskEvidence.js';
import { newId, projectMaps, resolveCloudReviewAnchor, resolveSourceRange } from './project.js';
import { reviewEvidenceDigest } from './review-evidence-archive.js';
import { sourceLineRange } from './sourceSyntax.js';

const unconfirmed = (error) => !error.status || error.status === 408 || error.status === 429 || error.status >= 500 && error.status !== 507;
const scopeLost = (error) => error.status === 401 || error.status === 403 || error.code === 'review-session-changed' ||
  error.method === 'GET' && error.status === 404 && error.code === 'not-found';
const savedSourceChanged = (error) => ['revision-conflict', 'cloud-evidence-source-changed', 'review-source-unavailable'].includes(error.code);
const evidenceError = (code) => Object.assign(new Error(code), { code });

function threadChoiceQuote(quote) {
  const text = quote?.trim().replace(/\s+/gu, ' ') ?? '';
  const characters = [...text];
  return characters.length > 80 ? characters.slice(0, 79).join('') + '…' : text;
}

function ChartEvidenceFields({ source }) {
  const { t } = useLanguage();
  const { settings, sources } = source;
  const axis = settings.xKind === 'month' ? t('月份（YYYY-MM）', 'Month (YYYY-MM)') : t('有序数值', 'Ordered numbers');
  const missing = settings.interpolation === 'linear' ? t('区间内线性插值', 'Linear interpolation') : t('保留缺口', 'Keep gaps');
  return <>
    <ul>{sources.map(({ id, name, sheet, range, revision, keys }) => <li key={id} className="latex-cloud-task-instructions">
      <bdi>{name} · {sheet.name}!{range}</bdi><br /><code><bdi>{revision}</bdi></code>
      {keys.length > 0 && <>
        <div>{t('横轴类型', 'Horizontal axis')} · {axis} · <bdi>{keys[settings.xKey]}</bdi></div>
        {settings.seriesKey !== null && <div>{t('系列匹配列', 'Series key')} · <bdi>{keys[settings.seriesKey]}</bdi></div>}
      </>}
    </li>)}</ul>
    <ul className="latex-cloud-task-instructions">
      {settings.xLabel && <li>{t('横轴名称', 'Horizontal label')} · <bdi>{settings.xLabel}</bdi></li>}
      {settings.yLabel && <li>{t('纵轴名称', 'Vertical label')} · <bdi>{settings.yLabel}</bdi></li>}
      {settings.xKind === 'month' && settings.start && <li>{t('起始月', 'First month')} · <bdi>{settings.start}</bdi></li>}
      {settings.xKind === 'month' && settings.end && <li>{t('结束月', 'Last month')} · <bdi>{settings.end}</bdi></li>}
      <li>{t('缺测处理', 'Missing values')} · {missing}</li>
    </ul>
  </>;
}

function EvidenceFields({ evidence, lines, excerpt, children, showLabel = true }) {
  const { t, formatNumber } = useLanguage();
  const { label, statement, anchor, source } = evidence;
  const findingLabel = t('核对意见', 'Findings');
  const sourceLabel = source.kind === 'workbook' ? t('工作表证据', 'Worksheet evidence') : t('出处文件', 'Source file');
  const locationLabel = t('位置', 'Location');
  return <div className="latex-cloud-evidence-fields">
    {showLabel && <strong dir="auto">{label}</strong>}
    {statement && <section aria-label={findingLabel} className="latex-cloud-evidence-finding">
      <h3>{findingLabel}</h3><p className="latex-cloud-task-instructions" dir="auto">{statement}</p>
    </section>}
    <section aria-label={sourceLabel}>
      <h3>{sourceLabel}</h3>
      {source.kind === 'chart' ? <ChartEvidenceFields source={source} /> :
        source.kind === 'calculation' ? <CalculationEvidenceValues data={source} /> :
        <ul>{describePublicationSource(source, t).lines.map((line, index) =>
          <li key={index} className="latex-cloud-task-instructions"><bdi>{line}</bdi></li>)}</ul>}
      {source.kind === 'calculation' && source.inputs.some(({ usedFormulaCache, originalFormula }) => usedFormulaCache && !originalFormula) && <p className="muted">
        {t('公式单元格以已记录的缓存值和出处表示。', 'Formula cells are represented by their recorded values and source locations.')}</p>}
    </section>
    <section aria-label={locationLabel}>
      <h3>{locationLabel}</h3>
      <p><bdi>{anchor.path}</bdi>{lines && ' · ' + (lines.fromLine === lines.toLine
        ? t('第 {line} 行', 'Line {line}', { line: formatNumber(lines.fromLine) })
        : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(lines.fromLine), to: formatNumber(lines.toLine) }))}</p>
      {excerpt && <blockquote className="latex-cloud-task-instructions"><bdi>{excerpt}</bdi></blockquote>}
      {children}
    </section>
    <details><summary>{t('证据字段', 'Evidence fields')}</summary>
      <pre dir="ltr" className="latex-cloud-task-instructions">{JSON.stringify(evidence, null, 2)}</pre>
    </details>
  </div>;
}

export function CloudTaskEvidenceDialog({ projectId, task, owner, checkpoint, savedReview, mayManage, mayShare, revision, doc, notes, linkedThreads = [],
  readSavedSource, readSavedBinary, canManageSavedExcerpts, canReadTeamWorksheet, openEvidenceSource, openEvidencePreview,
  locateCloudEvidence, pending, rememberOperation, retainedOnReload, Actor, close, closeDock, checkSession, worksheetHandoff }) {
  const { t, direction, formatNumber } = useLanguage();
  const recordHeading = useId();
  const [records, setRecords] = useState(null);
  const [hasSharedWorksheet, setHasSharedWorksheet] = useState(false);
  const [hasTeamWorksheet, setHasTeamWorksheet] = useState(false);
  const [hasSharedPdf, setHasSharedPdf] = useState(false);
  const [selected, setSelected] = useState('');
  const [chart, setChart] = useState(null);
  const [thread, setThread] = useState(task.threadIds.length === 1 ? String(task.threadIds[0]) : '');
  const [preview, setPreview] = useState(null);
  const [opened, setOpened] = useState(null);
  const [confirmRevoke, setConfirmRevoke] = useState(null);
  const [running, setRunning] = useState('');
  const [problem, setProblem] = useState(null);
  const [sharedReceiptId, setSharedReceiptId] = useState(null);
  const [refreshButton, focusRefresh] = useFocusRequest();
  const [shareButton, focusShare] = useFocusRequest({ preventScroll: true });
  const worksheetHeading = useRef(null);
  const choosingWorksheet = Boolean(worksheetHandoff && closeDock);
  const [confirmedRows, setConfirmedRows] = useState(!savedReview);
  const restoringRows = useRef(false);
  const previousControl = useRef(null);
  const active = useRef(null);
  const listRequested = useRef(false);
  const latest = useRef(null);
  latest.current = { canShare: mayManage && mayShare, revision, notes, chart };
  const scope = { projectId, task, checkpointOwner: owner };
  const available = notes?.filter((note) => note.manuscript?.anchor && !note.historical &&
    ['workbook', 'calculation'].includes(note.evidence?.source?.kind)) ?? [];
  const manuscripts = Map.groupBy(available, ({ manuscript }) => manuscript.main);
  const options = (entries) => entries.map(({ id, label }) => <option value={id} key={id}>{label}</option>);
  const note = available.find(({ id }) => id === selected);
  const chartSelection = chart?.id === selected ? chart : null;
  const selectedEvidence = chartSelection ?? note;
  const currentPreview = preview?.record === selectedEvidence && preview?.revision === revision && preview?.threadId === Number(thread) ? preview : null;
  const pendingRequest = pending && JSON.parse(pending.body);
  const previewed = pendingRequest ? { ...pendingRequest, lines: pending.lines, excerpt: currentPreview?.excerpt } : currentPreview;
  const canShare = mayManage && mayShare && doc && readSavedSource && records;
  const threadById = new Map(linkedThreads.map((record) => [record.id, record]));
  const locateReceipt = locateCloudEvidence && ((request, signal) =>
    locateCloudEvidence({ ...request, thread: threadById.get(request.record.threadId) }, signal));
  const chosenThread = pendingRequest?.threadId ?? Number(thread);
  function choiceLabel(id, currentSelection = false) {
    const label = t('线程 {number}', 'Thread {number}', { number: formatNumber(id) });
    const anchor = threadById.get(id)?.anchor;
    const verified = !currentSelection || (revision && doc && anchor && resolveCloudReviewAnchor(doc, anchor));
    const selection = (verified && threadChoiceQuote(anchor?.quote)) || anchor?.path;
    return selection ? label + ' · ' + selection : label;
  }

  function run(action, operation, { background = false, recordId } = {}) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setRunning(action);
    if (!background) {
      setProblem((current) => action === 'list' && current?.action === 'locate' ? current : null);
      setSharedReceiptId(null);
    }
    return Promise.resolve().then(() => { signal.throwIfAborted(); return operation(signal); }).catch((error) => {
      if (signal.aborted) return;
      if (action === 'read' && error.status === 404 && error.code === 'cloud-evidence-missing') {
        const focusedRow = refreshButton.current?.ownerDocument.activeElement?.closest('[data-shared-evidence-id]');
        removeRecord(recordId, Number(focusedRow?.dataset.sharedEvidenceId) === recordId);
        setSharedReceiptId(recordId);
        return;
      }
      setProblem({ action, error, recordId });
      if (scopeLost(error)) {
        listRequested.current = false;
        setRecords(null);
        setOpened(null);
        setPreview(null);
        if (pending) rememberOperation(null, pending.id);
        checkSession?.();
      }
    }).finally(() => {
      if (active.current !== controller) return;
      active.current = null;
      if (signal.aborted) return;
      setRunning('');
      if (listRequested.current) void run('list', loadRecords, { background: true });
    });
  }

  async function loadRecords(signal) {
    listRequested.current = false;
    const result = await readCloudTaskEvidenceList(scope, { signal });
    signal.throwIfAborted();
    const ids = new Set(result.map(({ id }) => id));
    const focusedRow = refreshButton.current?.ownerDocument.activeElement?.closest('[data-shared-evidence-id]');
    if (focusedRow && !ids.has(Number(focusedRow.dataset.sharedEvidenceId))) focusRefresh();
    setRecords(result);
    if (savedReview) {
      restoringRows.current = false;
      setConfirmedRows(true);
    }
    setOpened((record) => ids.has(record?.id) ? record : null);
    setConfirmRevoke((id) => ids.has(id) ? id : null);
    setProblem((current) => {
      const retiredLocation = current?.action === 'locate' && !ids.has(current.recordId);
      return current?.action === 'list' || retiredLocation ? null : current;
    });
  }

  const refreshRecords = useEffectEvent(() => {
    if (active.current) listRequested.current = true;
    else void run('list', loadRecords, { background: true });
  });

  // React restores the saved review's native dialog on foreground return. Its task list has a separate permission check.
  useLayoutEffect(() => {
    if (!savedReview) return;
    restoringRows.current = true;
    const refresh = refreshButton.current;
    const focus = refresh?.ownerDocument.activeElement;
    previousControl.current = focus?.closest('[data-shared-evidence-id]') ? focus : null;
    if (previousControl.current) refresh.focus({ preventScroll: true });
    setConfirmedRows(false);
  }, [savedReview, checkpoint, task.id, refreshButton]);

  useLayoutEffect(() => {
    if (!confirmedRows || restoringRows.current) return;
    const focus = previousControl.current;
    previousControl.current = null;
    if (focus?.isConnected && focus.ownerDocument.activeElement === refreshButton.current) focus.focus({ preventScroll: true });
  }, [confirmedRows, refreshButton]);

  useEffect(() => {
    if (choosingWorksheet) return;
    const unsubscribe = checkpoint?.subscribeAiTaskChange?.((taskId) => {
      if (taskId === task.id) refreshRecords();
    });
    refreshRecords();
    return () => {
      unsubscribe?.();
      listRequested.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, [checkpoint, task.id, choosingWorksheet]);

  function chooseChart(event) {
    const [file] = event.currentTarget.files;
    event.currentTarget.value = '';
    if (!canShare || !revision || pending || !file) return;
    setChart(null);
    setSelected('');
    setPreview(null);
    run('chart', async (signal) => {
      if (file.size > maxLocalChartRecordBytes) throw new Error('The local chart record is too large.');
      const text = await file.text();
      signal.throwIfAborted();
      if (!latest.current.canShare) return;
      const source = projectCloudTaskChartSource(JSON.parse(text));
      const id = newId();
      setChart({ id, source, filename: file.name, label: source.settings.title || t('图表出处', 'Chart provenance') });
      setSelected(id);
    });
  }

  function prepare({ currentTarget: trigger }) {
    const threadId = Number(thread);
    if (!canShare || !revision || !selectedEvidence || !task.threadIds.includes(threadId) || active.current) return;
    setPreview(null);
    run('preview', async (signal) => {
      const comment = chartSelection && linkedThreads.find(({ id }) => id === threadId);
      const commentRange = comment && resolveCloudReviewAnchor(doc, comment.anchor);
      let chartAnchor;
      if (comment && !commentRange) {
        try { chartAnchor = await readCloudTaskChartAnchor(scope, { threadId, revision }, { signal }); }
        catch (error) {
          if (error.code === 'cloud-evidence-input' || error.code === 'cloud-evidence-source-changed') {
            throw evidenceError('cloud-chart-anchor');
          }
          throw error;
        }
      }
      const range = chartSelection ? chartAnchor ?? (commentRange && { path: comment.anchor.path, raw: comment.anchor.quote, ...commentRange })
        : resolveSourceRange(doc, projectMaps(doc).files, note.manuscript.anchor);
      if (!range) throw evidenceError(chartSelection ? 'cloud-chart-anchor' : 'cloud-evidence-source-changed');
      const { path, from, to } = range;
      const source = readSavedSource(path, revision);
      if (source === null || range.raw !== undefined && source.slice(from, to) !== range.raw) {
        throw evidenceError('cloud-evidence-source-changed');
      }
      const fileDigest = await reviewEvidenceDigest(source);
      signal.throwIfAborted();
      const current = latest.current;
      const sameRecord = chartSelection ? current.chart === chartSelection : current.notes?.includes(note);
      if (current.revision !== revision || !current.canShare || !sameRecord || readSavedSource(path, revision) !== source ||
          chartAnchor && !matchesCloudTaskEvidenceAnchor(chartAnchor, source, fileDigest)) {
        throw evidenceError('cloud-evidence-source-changed');
      }
      const anchor = { path, from, to, fileDigest };
      const evidence = chartSelection ? normalizeCloudTaskEvidence({ recordId: chartSelection.id, label: chartSelection.label,
        assessment: 'calculated', anchor, source: chartSelection.source }) : projectCloudTaskEvidence(note, anchor);
      setPreview({ record: selectedEvidence, revision, threadId, source, evidence,
        lines: sourceLineRange(source, from, to), excerpt: chartSelection ? source.slice(from, to) : null });
      if (trigger.ownerDocument.activeElement === trigger) focusShare();
    });
  }

  function clearSharePreview(trigger) {
    setPreview(null);
    if (trigger.ownerDocument.activeElement === trigger) focusRefresh();
  }

  function share({ currentTarget: trigger }) {
    if (!canShare || !previewed || active.current) return;
    const { threadId, revision: targetRevision, evidence, source, lines } = previewed;
    if (!pending && readSavedSource(evidence.anchor.path, targetRevision) !== source) {
      clearSharePreview(trigger);
      setProblem({ action: 'share', error: { code: 'cloud-evidence-source-changed' } });
      return;
    }
    // For a lost receipt, the service checks the exact original operation before testing the saved revision.
    const operation = pending ?? { id: newId(), lines,
      body: JSON.stringify({ type: 'share', threadId, revision: targetRevision, evidence }) };
    // Retain the exact request before sending. Closing the dialog can interrupt only the local receipt.
    if (!pending && !rememberOperation(operation)) return;
    run('share', async (signal) => {
      let receipt;
      try { receipt = await shareCloudTaskEvidence(scope, operation, { signal }); }
      catch (error) {
        if (!signal.aborted) {
          if (!unconfirmed(error)) rememberOperation(null, operation.id);
          if (savedSourceChanged(error)) clearSharePreview(trigger);
        }
        throw error;
      }
      signal.throwIfAborted();
      setSelected('');
      clearSharePreview(trigger);
      rememberOperation(null, operation.id);
      try {
        await loadRecords(signal);
        setSharedReceiptId(receipt.id);
      }
      catch (error) {
        if (scopeLost(error)) throw error;
        if (!signal.aborted) setProblem({ action: 'list', error });
      }
    });
  }

  function removeRecord(id, returnFocus) {
    setRecords((current) => current?.filter((record) => record.id !== id) ?? null);
    setOpened((current) => current?.id === id ? null : current);
    setConfirmRevoke((current) => current === id ? null : current);
    if (returnFocus) focusRefresh();
  }

  async function revoke(id, trigger) {
    const revoked = await run('revoke', async (signal) => {
      await revokeCloudTaskEvidence(scope, id, { signal });
      signal.throwIfAborted();
      return true;
    });
    if (!revoked) return;
    removeRecord(id, document.activeElement === trigger);
  }

  const issue = !problem ? '' : problem.error.code === 'project-recovery-read-only' ? accountQuotaMessage(problem.error.code, t)
    : savedSourceChanged(problem.error)
    ? t('已保存稿件发生变化。请核对当前保存版本后重新预览。', 'The saved manuscript changed. Confirm the current saved version and preview again.')
    : problem.error.code === 'cloud-evidence-size' ? t('这条证据超过 8 KiB。请缩小所选范围或选择其他记录。',
      'This evidence exceeds 8 KiB. Use a smaller selection or choose another record.')
    : problem.error.code === 'cloud-chart-anchor' ? t('所选批注与已保存稿件不符。请选择仍能定位到稿件的关联批注。',
      'The selected comment no longer matches the saved manuscript. Choose a linked comment that still matches.')
    : problem.action === 'chart' ? t('无法读取图表记录。请选用「下载数据与出处」保存的 JSON（最大 32 MiB）。',
      'Could not read the chart record. Choose the JSON from Download data and sources, up to 32 MiB.')
    : problem.action === 'preview' ? t('无法从当前稿件准备此证据。请选择有有效源码位置的记录。', 'Could not prepare this evidence from the current manuscript. Select a record with a valid source location.')
    : problem.error.code === 'cloud-evidence-limit' ? t('此任务的证据共享已达到限额。', 'Evidence sharing for this task reached a limit.')
    : problem.action === 'list' || problem.action === 'read' ? t('无法读取此任务的共享证据。', 'Could not read shared evidence for this task.')
    : problem.action === 'locate' ? t('无法在当前源码文件中核实这条证据的位置。', 'Could not verify this evidence in the current source file.')
    : t('无法确认此证据操作。', 'Could not confirm the evidence action.');

  const title = t('共享的稿件证据', 'Shared manuscript evidence');
  const taskLabel = t('任务 {number}', 'Task {number}', { number: formatNumber(task.id) });
  const heading = confirmedRows && records ? title + ' · ' + taskLabel : title;
  const audience = t('项目成员和此任务授权的 AI 助手可以查看已共享的证据。', 'Project members and this task’s authorized AI assistant can view shared evidence.');
  const savedWorksheet = canManageSavedExcerpts && !savedReview && <CloudSavedWorksheetEvidence projectId={projectId} task={task} owner={owner}
    checkpoint={checkpoint} mayShare={mayShare} revision={revision} doc={doc} readSavedBinary={readSavedBinary}
    Actor={Actor} checkSession={checkSession} onHasShared={setHasSharedWorksheet} worksheetHandoff={worksheetHandoff}
    entryHeading={choosingWorksheet ? worksheetHeading : undefined} />;
  if (choosingWorksheet) return <ReviewPanel back title={title + ' · ' + taskLabel} heading={worksheetHeading}
    dismiss={close} closeDock={closeDock} className="latex-cloud-evidence-pane">
    <p className="muted">{audience}</p><div className="latex-cloud-evidence-content">{savedWorksheet}</div>
  </ReviewPanel>;
  const content = <div className="latex-cloud-evidence-content">
    <Button ref={refreshButton} className="latex-cloud-evidence-action" aria-disabled={Boolean(running)}
      tabIndex={running ? -1 : undefined} onClick={() => run('list', loadRecords)}>{t('刷新共享证据', 'Refresh shared evidence')}</Button>
    {running && <Loader>{running === 'chart' ? t('正在读取图表记录…', 'Reading the chart record…') :
      t('正在处理共享证据…', 'Working on shared evidence…')}</Loader>}
    {issue && <p role="alert">{issue}</p>}
    {confirmedRows && sharedReceiptId !== null && records && <p role="status">{records.some(({ id }) => id === sharedReceiptId)
      ? t('已确认共享证据。', 'Evidence sharing confirmed.')
      : t('这条证据已不再共享。', 'This evidence is no longer shared.')}</p>}
    {confirmedRows && records?.length === 0 && !hasSharedWorksheet && !hasTeamWorksheet && !hasSharedPdf && <p className="muted">{t('此任务尚无直接共享的工作表、计算或图表。',
      'No worksheet, calculation, or chart records have been shared directly for this task.')}</p>}
    {records?.map((record) => <article className="latex-cloud-thread latex-cloud-evidence-record" key={record.id} hidden={!confirmedRows}
      data-shared-evidence-id={record.id} aria-labelledby={recordHeading + '-' + record.id}>
      <strong id={recordHeading + '-' + record.id} className="latex-cloud-task-instructions">
        <bdi>{t('证据 {number}', 'Evidence {number}', { number: formatNumber(record.id) })}</bdi> · <bdi>{record.label}</bdi>
      </strong>
      <span className="latex-cloud-evidence-version">{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(record.revision) })}</span>
      <Actor actor={record.actor} committedAt={record.sharedAt} />
      <OriginalTaskComments threadIds={[record.threadId]} threads={threadById} Actor={Actor} openThread={(id) => close({ threadId: id })}
        summary={<>{t('关联批注线程', 'Linked review thread')} · <bdi>{choiceLabel(record.threadId)}</bdi></>} />
      <div className="latex-inline-actions">
        <Button className="latex-cloud-evidence-action" aria-disabled={Boolean(running)} tabIndex={running ? -1 : undefined}
          aria-describedby={recordHeading + '-' + record.id} aria-expanded={opened?.id === record.id} onClick={() => {
          if (active.current) return;
          if (opened?.id === record.id) setOpened(null);
          else run('read', async (signal) => {
            const selected = await readCloudTaskEvidence(scope, record.id, { signal });
            signal.throwIfAborted();
            setOpened(selected);
          }, { recordId: record.id });
        }}>{opened?.id === record.id ? t('收起证据', 'Hide evidence') : t('查看证据', 'View evidence')}</Button>
        {mayManage && <Button aria-describedby={recordHeading + '-' + record.id} disabled={Boolean(running)}
          onClick={() => setConfirmRevoke(confirmRevoke === record.id ? null : record.id)}>
          {confirmRevoke === record.id ? t('取消', 'Cancel') : t('撤回证据共享', 'Revoke evidence sharing')}</Button>}
        {mayManage && confirmRevoke === record.id && <Button className="latex-cloud-evidence-action" variant="danger" aria-disabled={Boolean(running)}
          aria-describedby={recordHeading + '-' + record.id}
          onClick={(event) => { if (!active.current) void revoke(record.id, event.currentTarget); }}>
          {t('确认撤回', 'Confirm revocation')}</Button>}
      </div>
      {opened?.id === record.id && <EvidenceFields evidence={opened.evidence} showLabel={false}>
        {openEvidenceSource && <Button aria-disabled={Boolean(running)} onClick={() => run('locate', async (signal) => {
          const located = await openEvidenceSource(opened, threadById.get(opened.threadId), signal, () => close({ sourceOpened: true }));
          if (!located) throw evidenceError('cloud-evidence-location');
        }, { recordId: opened.id })}>{t('打开源码选区', 'Open source selection')}</Button>}
      </EvidenceFields>}
    </article>)}
    {confirmedRows && <CloudEvidenceProposals key={projectId + ':' + task.id + ':' + owner}
      projectId={projectId} task={task} owner={owner} checkpoint={checkpoint} checkSession={checkSession}
      locateCloudEvidence={locateReceipt} />}
    {mayManage && !savedReview && <CloudSavedTextEvidence projectId={projectId} task={task} owner={owner}
      checkpoint={checkpoint} mayShare={mayShare} revision={revision} doc={doc} readSavedSource={readSavedSource} readSavedBinary={readSavedBinary}
      locateCloudEvidence={locateReceipt} Actor={Actor} checkSession={checkSession} />}
    {canReadTeamWorksheet && <CloudTeamWorksheetEvidence projectId={projectId} task={task} owner={owner}
      checkpoint={checkpoint} revision={revision} Actor={Actor} locate={locateReceipt} checkSession={checkSession}
      onHasShared={setHasTeamWorksheet} restoreFocus={focusRefresh} />}
    {savedWorksheet}
    {canManageSavedExcerpts && !savedReview && <CloudSavedPdfEvidence projectId={projectId} task={task} owner={owner}
      checkpoint={checkpoint} mayShare={mayShare} revision={revision} doc={doc} readSavedBinary={readSavedBinary}
      Actor={Actor} checkSession={checkSession} onHasShared={setHasSharedPdf} />}
    {canShare && !pending && !revision && <p className="muted">
      {t('请先确认当前云端保存版本。', 'Confirm the current saved cloud version first.')}</p>}
    {canShare && (pending || revision) && <div className="latex-dialog-form">
      {!pending && <>
        {available.length > 0 || chart ? <label>{t('本机稿件证据', 'Local manuscript evidence')}<select value={selected} disabled={Boolean(running)} onChange={(event) => {
          setSelected(event.target.value);
          setPreview(null);
        }}>
          <option value="">{t('请选择一条记录', 'Choose one record')}</option>
          {manuscripts.size > 1 ? Array.from(manuscripts, ([main, entries]) =>
            <optgroup key={main} label={main}>{options(entries)}</optgroup>) : options(available)}
          {chart && <option value={chart.id}>{chart.label}</option>}
        </select></label> : <details className="latex-cloud-worksheet-guide">
          <summary>{t('如何添加工作表证据', 'How to add worksheet evidence')}</summary>
          <ol>
            <li>{t('如有需要，先编译稿件。在 PDF 中选中要核对的论述，再选择「{ask}」。',
              'Compile the manuscript if needed. Select the claim in its PDF and choose “{ask}”.',
              { ask: t('询问这部分', 'Ask about this selection') })}</li>
            <li>{t('输入问题并选择「{assistant}」。添加工作簿，选好工作表和单元格，再用本机中继的配对码连接。',
              'Enter a question and choose “{assistant}”. Add a workbook, select its sheet and cells, then connect with the local relay’s pairing code.',
              { assistant: t('交给本机助手', 'Ask a local assistant') })}</li>
            <li>{t('展开发现中的出处，选择「{include}」。回到这个任务，预览并共享工作表片段或计算结果。',
              'Open the source in the assistant’s finding and choose “{include}”. Return to this task to preview and share the worksheet excerpt or calculation.',
              { include: t('将发现与这份出处加入证据稿', 'Include finding and this source') })}</li>
          </ol>
          {openEvidencePreview && <Button disabled={Boolean(running)} onClick={openEvidencePreview}>
            {t('转到 PDF 预览', 'Go to PDF preview')}</Button>}
        </details>}
        <label>{t('选择图表记录', 'Choose a chart record')}
          <input type="file" accept=".json,application/json" disabled={Boolean(running)} onChange={chooseChart} />
        </label>
        {chart ? <p className="muted"><bdi>{chart.filename}</bdi></p> : <p className="muted">
          {t('使用「下载数据与出处」保存的 JSON。', 'Use the JSON saved by Download data and sources.')}</p>}
        <label>{t('关联批注线程', 'Linked review thread')}<select value={thread} disabled={Boolean(running)} onChange={(event) => {
          setThread(event.target.value);
          setPreview(null);
        }}>
          <option value="">{t('请选择批注线程', 'Choose a review thread')}</option>
          {task.threadIds.map((id) => <option key={id} value={String(id)}>{choiceLabel(id, true)}</option>)}
        </select></label>
      </>}
      {task.threadIds.includes(chosenThread) && <OriginalTaskComments threadIds={[chosenThread]} threads={threadById} Actor={Actor}
        openThread={(id) => close({ threadId: id })}
        summary={pending ? <>{t('关联批注线程', 'Linked review thread')} · <bdi>{choiceLabel(chosenThread)}</bdi></> : undefined} />}
      {!previewed && <Button className="latex-cloud-evidence-action" disabled={!selectedEvidence || !thread}
        aria-disabled={Boolean(running)} tabIndex={running ? -1 : undefined} onClick={prepare}>
        {t('预览将共享的字段', 'Preview fields to share')}</Button>}
      {previewed && <>
        <p className="muted">{t('此操作仅共享下列记录字段。', 'This action shares only the record fields below.')} · {
          t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(previewed.revision) })}</p>
        <EvidenceFields evidence={previewed.evidence} lines={previewed.lines} excerpt={previewed.excerpt} />
        {pending && !retainedOnReload && <p role="status">{t('请保持此标签页打开，以保留 AI 任务草稿和未确认的操作。',
          'Keep this tab open to preserve AI task drafts and unconfirmed actions.')}</p>}
        <Button ref={shareButton} className="latex-cloud-evidence-action" variant="primary" aria-disabled={Boolean(running)}
          tabIndex={running ? -1 : undefined} onClick={share}>{pending
          ? t('重试共享同一条证据', 'Retry sharing this evidence') : t('共享证据', 'Share evidence')}</Button>
      </>}
    </div>}
  </div>;
  if (closeDock) return <ReviewPanel back title={heading} dismiss={close} closeDock={closeDock} className="latex-cloud-evidence-pane">
    <p className="muted">{audience}</p>{content}
  </ReviewPanel>;
  return <Dialog wide dir={direction} title={heading} dismiss={close} className="latex-cloud-evidence-dialog"
    onKeyDown={(event) => {
      if (isCompositionKey(event)) return;
      if (event.key === 'Escape') event.stopPropagation();
    }} description={audience}>{content}</Dialog>;
}
