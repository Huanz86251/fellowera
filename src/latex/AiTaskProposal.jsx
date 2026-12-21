import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { proposalExcerpt } from './proposalExcerpt.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { OriginalTaskComments } from './OriginalTaskComments.jsx';
import { ReviewPanel } from './AccountReviewDialog.jsx';
import { AiReviewAuthorization, AiReviewIdentity } from './AiReviewIdentity.jsx';
import { AcceptedProposalReversal } from './AcceptedProposalReversal.jsx';
import { DeclinedProposalReconsideration, ProposalReopeningReceipt } from './DeclinedProposalReconsideration.jsx';
import { compilationMatchesDecision, reversalMatchesDecision, postAccountAiTaskProposalCompilation, postAccountAiTaskProposalDecision, preferCompilation,
  proposalAuthorship, readAccountAiTaskProposal, readAccountAiTaskProposalEvidence } from './accountAiTasks.js';
import { isFirstBibliographyEntryChange } from './bibliographyProposal.js';
import { acceptedCompileReportPaths, isolatedProposalCompileOutcome, savedCompileDiagnosticApplies,
  selectCompileReportDiagnostics } from './compileReportDiagnostics.js';
import { openProposalDraftStorage } from './proposalDraftStorage.js';
import { newId } from './project.js';
import { liveProposalConflict } from './liveProposal.js';
import { useLiveProposalConflicts } from './useLiveProposalConflicts.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';

const loading = { busy: true };
const emptyDraft = { acceptedChangeIds: [], pending: null, compilationPending: null };
const accessUnavailable = (error) => [401, 403, 404].includes(error?.status);
const uncertain = (error) => !error.status || [408, 429].includes(error.status) || error.status >= 500 && error.status !== 507;

function withCompilation(result, receipt) {
  if (!compilationMatchesDecision(receipt, result?.decision)) return result;
  const compilation = preferCompilation(result.compilation, receipt);
  return compilation === result.compilation ? result : { ...result, compilation };
}

function withReversal(result, receipt) {
  if (!reversalMatchesDecision(receipt, result?.decision) || result.reversal) return result;
  return { ...result, currentRevision: Math.max(result.currentRevision, receipt.revision), mayRevert: undefined, reversal: receipt };
}

function withReconsideration(result, receipt) {
  if (!receipt || result?.decision?.operationId !== receipt.decisionOperationId || result.reconsideration) return result;
  return { ...result, mayReconsider: undefined, reconsideration: receipt };
}

function compilationConfirms(receipt, operation, memberId) {
  return Boolean(receipt && operation && receipt.operationId === operation.id && receipt.actor.id === memberId &&
    receipt.decisionOperationId === operation.action.decisionOperationId && receipt.revision === operation.action.revision &&
    receipt.outcome === operation.action.outcome &&
    JSON.stringify(receipt.diagnostics) === JSON.stringify(operation.action.diagnostics));
}

function verifiedDraft(draft, { proposal, decision }) {
  if (!draft || !draft.acceptedChangeIds.every((id) => proposal.changes.some((change) => change.id === id))) return emptyDraft;
  const { acceptedChangeIds, autoUnchecked = [], pending, compilationPending } = draft;
  return { acceptedChangeIds, autoUnchecked: autoUnchecked.filter(id => proposal.changes.some(change => change.id === id)),
    pending: pending?.action.expectedRevision >= proposal.baseRevision ? pending : null,
    compilationPending: decision?.snapshotId ? compilationPending : null };
}

function decisionProblem(error, t, rejoined) {
  if (error.code === 'proposal-apply-conflict') return t('部分选中的修改与当前源码冲突。请取消选择冲突项后重试。',
    'Some selected changes conflict with the current source. Clear those changes before trying again.');
  if (error.code === 'revision-conflict') return t('云端版本已有更新。请刷新提案后再保存决定。',
    'The saved version changed. Refresh the proposal before saving decisions.');
  if (error.code === 'proposal-base-unavailable') return t('提案的云端基准版本已不可用。可取消选择修改并记录拒绝。',
    'The proposal’s base version is unavailable. Clear the selected changes to record a decline.');
  if (error.code === 'proposal-room-changed' && rejoined) {
    return t('协作房间已更新。请刷新提案，再保存新的决定。', 'The live room changed. Refresh the proposal before saving a new decision.');
  }
  if (error.code === 'proposal-room-changed' || error.code === 'snapshot-head-not-covered') {
    return t('协作房间已发生变化。重新加入后可继续审阅。',
    'The live room changed. Rejoin it to continue reviewing.');
  }
  if (error.code === 'working-draft-limit') return t('云端工作稿空间不足，无法同时保留工作稿和提案决定。',
    'Cloud working draft storage is full. There is not enough space to keep both the draft and the decision.');
  if (error.code === 'proposal-already-decided') return t('提案已有审阅结果。刷新后可查看决定。',
    'The proposal has already been reviewed. Refresh to see the decision.');
  if (accessUnavailable(error)) return t('当前账户无法保存提案决定。请核对项目权限。',
    'This account cannot save proposal decisions. Check your project access.');
  return t('未能保存提案决定。', 'Could not save the proposal decision.');
}

function compilationProblem(error, t) {
  if (['compilation-report-version', 'revision-changed', 'revision-conflict'].includes(error.code)) return t('云端已保存版本已更新。请刷新后再共享。',
    'The saved version changed. Refresh the shared result before trying again.');
  if (error.code === 'compilation-report-complete') return t('已有共享的编译结果。请刷新后查看。',
    'A shared compilation result is already available. Refresh to read it.');
  if (error.code === 'proposal-room-changed') return t('请重新加入协作房间后再共享编译结果。',
    'Rejoin the live room to share the compilation result.');
  if (error.code === 'operation-conflict') return t('无法核对此次共享请求。请刷新共享结果。',
    'Could not confirm this sharing request. Refresh the shared result.');
  if (accessUnavailable(error) || ['not-authorized', 'saved-selection-access-denied'].includes(error.code)) {
    return t('当前账户无法共享编译结果。请核对项目权限。',
      'This account cannot share the compilation result. Check your project access.');
  }
  return t('未能共享编译结果。', 'Could not share the compilation result.');
}

function OpenReviewThread({ id, open, shortcutRef }) {
  const { t, formatNumber } = useLanguage();
  return <Button ref={shortcutRef} onClick={() => open(id)}>
    {t('打开审阅线程 {number}', 'Open review thread {number}', { number: formatNumber(id) })}
  </Button>;
}

function DecisionReceipt({ decision, reversed, Actor, focus, threadIds, openThread }) {
  const { t, formatNumber } = useLanguage();
  const removedFocusedShortcut = useRef(false);
  const trackShortcut = useCallback((button) => {
    if (!button) return;
    return () => {
      if (button.ownerDocument.activeElement === button) removedFocusedShortcut.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!removedFocusedShortcut.current) return;
    removedFocusedShortcut.current = false;
    const receipt = focus.current;
    if (receipt?.isConnected && receipt.ownerDocument.activeElement === receipt.ownerDocument.body) {
      receipt.focus({ preventScroll: true });
    }
  });
  return <section className="latex-cloud-proposal-receipt" tabIndex={-1} ref={focus} data-superseded={reversed || undefined}
    aria-label={t('审阅决定', 'Review decision')}>
    <p role={reversed ? undefined : 'status'}>{decision.acceptedChangeIds.length > 0
      ? t('采纳的修改已保存为云端版本 {revision}。', 'Accepted changes were saved as cloud version {revision}.', {
        revision: formatNumber(decision.revision),
      }) : t('审阅决定已保存。', 'Review decision saved.')}</p>
    <Actor actor={decision.actor} committedAt={decision.decidedAt} />
    {threadIds.size > 0 && <div className="latex-cloud-proposal-threads">
      {[...threadIds].map((id) => <OpenReviewThread key={id} id={id} open={openThread} shortcutRef={trackShortcut} />)}
    </div>}
  </section>;
}

function ProposalCompilation({ decision, status, currentRevision, hasReportedOutcome, hasSharedPreview, available, busy, compile, children }) {
  const { t, formatNumber } = useLanguage();
  const label = t('浏览器编译', 'Browser compilation');
  const version = { revision: formatNumber(decision.revision) };
  const compiling = status === 'compiling';
  const message = compiling ? t('正在此浏览器中编译云端版本 {revision}…', 'Compiling cloud version {revision} in this browser…', version)
    : status === 'compiled' ? t('已在此浏览器中编译云端版本 {revision}。', 'Compiled cloud version {revision} in this browser.', version)
      : status === 'failed' ? t('此浏览器未能编译云端版本 {revision}。', 'Browser compilation failed for cloud version {revision}.', version)
        : status === 'interrupted' ? t('云端版本 {revision} 的浏览器编译已中断。', 'Browser compilation was interrupted for cloud version {revision}.', version) : '';
  const hasOutcome = hasReportedOutcome || status === 'compiled' || status === 'failed';
  const context = currentRevision > decision.revision && (hasOutcome || compile)
    ? t('当前已保存的云端版本是 {revision}。', 'The current saved cloud version is {revision}.', { revision: formatNumber(currentRevision) })
    : compile && !available && !compiling && !hasSharedPreview && t('当前协作稿仍需与云端版本 {revision} 核对。', 'The live draft still needs verification against cloud version {revision}.', version);

  return <section className="latex-cloud-proposal-build" aria-label={label}>
    <h3>{label}</h3>
    <div aria-live="polite" aria-atomic="true">
      {message && <p data-build-status={status}>{message}</p>}
      {context && <p className="muted">{context}</p>}
      {compile && !compiling && available && busy && <p className="muted">
        {t('此浏览器正在进行另一项编译。', 'Another browser compilation is running.')}
      </p>}
    </div>
    {compile && available && <Button variant="primary" disabled={busy || compiling} onClick={() => void compile(decision)}>
      {t('编译已保存的版本 {revision}', 'Compile saved version {revision}', version)}
    </Button>}
    {children}
  </section>;
}

function CompilationDiagnostics({ diagnostics, children }) {
  const { t, formatNumber } = useLanguage();
  return <details className="latex-cloud-compilation-diagnostics">
    <summary>{t('编译诊断', 'Compile diagnostics')}</summary>
    <ul>{diagnostics.map(({ severity, message, path, line }, index) => <li key={index}>
      {path && <div><bdi>{path}{line && ':' + formatNumber(line)}</bdi></div>}
      <div className={'latex-issue ' + severity}>{message}</div>
    </li>)}</ul>
    {children}
  </details>;
}

function CompilationSharing({ receipt, Actor, focus, busy, checking, pending, canShare, canRetry, error, preflightFailure, refresh, publish, diagnostics, children }) {
  const { t, formatNumber } = useLanguage();
  const revision = receipt && formatNumber(receipt.revision);
  const pendingVersion = pending && { revision: formatNumber(pending.revision) };
  const canShareDiagnostics = canShare && !pending && diagnostics?.length > 0;
  const message = receipt?.outcome === 'compiled'
    ? t('已记录云端版本 {revision} 在浏览器中编译成功。', 'Recorded successful browser compilation for cloud version {revision}.', { revision })
    : receipt && t('已记录云端版本 {revision} 在浏览器中编译失败。', 'Recorded failed browser compilation for cloud version {revision}.', { revision });
  return <div className="latex-cloud-compilation-sharing" role="group" aria-label={t('编译结果共享', 'Compilation sharing')}
    ref={focus} tabIndex={-1}>
    {receipt && <div className="latex-cloud-compilation-receipt">
      <p role="status">{message}</p>
      <Actor actor={receipt.actor} committedAt={receipt.reportedAt} />
      {receipt.diagnostics && <CompilationDiagnostics diagnostics={receipt.diagnostics} />}
    </div>}
    {children}
    {(canShare || pending) && <p className="muted">
      {canShareDiagnostics || pending?.diagnostics
        ? t('获此任务授权的 AI 助手和项目成员可以读取你选择共享的诊断。',
          'AI assistants authorized for this task and project members can read the diagnostics you share.')
        : t('获此任务授权的 AI 助手可读取编译结果、云端版本、你的项目成员身份和共享时间。',
          'An AI assistant authorized for this task can read the outcome and cloud version, with your project member identity and the time.')}
    </p>}
    {pending && !busy && <p className="muted">{pending.outcome === 'compiled'
      ? t('待确认的报告记录云端版本 {revision} 编译成功。', 'The pending report records a successful compilation of cloud version {revision}.', pendingVersion)
      : t('待确认的报告记录云端版本 {revision} 编译失败。', 'The pending report records a failed compilation of cloud version {revision}.', pendingVersion)}</p>}
    {pending?.diagnostics && !busy && <CompilationDiagnostics diagnostics={pending.diagnostics} />}
    {canShareDiagnostics && <CompilationDiagnostics diagnostics={diagnostics}>
      <Button disabled={busy || checking} onClick={() => void publish(diagnostics)}>{t('共享诊断', 'Share diagnostics')}</Button>
    </CompilationDiagnostics>}
    <div aria-live="polite" aria-atomic="true">
      {busy ? <p>{t('正在共享编译结果…', 'Sharing compilation result…')}</p>
        : pending && <p>{canRetry ? t('共享尚未确认。可重试同一次报告。', 'Sharing is unconfirmed. Retry the same report.')
          : t('共享尚未确认。', 'Sharing is unconfirmed.')}</p>}
    </div>
    {error && (preflightFailure || !uncertain(error)) && <p role="alert">{compilationProblem(error, t)}</p>}
    <div className="latex-inline-actions">
      {pending ? <Button disabled={busy || checking || !canRetry} onClick={() => void publish()}>
        {t('重试共享编译结果', 'Retry sharing compilation result')}
      </Button> : canShare && <Button disabled={busy || checking} onClick={() => void publish()}>
        {canShareDiagnostics ? t('仅共享结果', 'Share outcome only') : t('共享编译结果', 'Share compilation result')}
      </Button>}
      <Button disabled={busy || checking} onClick={refresh}>{t('刷新共享结果', 'Refresh shared result')}</Button>
    </div>
  </div>;
}

function ProposalText({ text, questionNumber }) {
  const { t, formatNumber } = useLanguage();
  const id = useId();
  const paragraph = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    if (expanded) return;
    const element = paragraph.current;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, text]);

  const label = expanded ? t('收起', 'Show less') : t('显示更多', 'Show more');
  const toggle = clipped && <button type="button" className="latex-proposal-toggle" aria-controls={id}
    aria-expanded={expanded} title={questionNumber ? label : undefined} aria-label={questionNumber ? label : undefined}
    aria-description={questionNumber ? t('待确认的问题', 'Open questions') + ' ' + formatNumber(questionNumber) : undefined}
    onClick={() => setExpanded(!expanded)}>
    {questionNumber ? <ChevronDown size={16} aria-hidden="true" /> : label}
  </button>;
  const content = <p ref={paragraph} id={id} dir="auto" className="latex-cloud-proposal-text"
    data-expanded={expanded}>{text}</p>;
  if (questionNumber) return <div className="latex-proposal-question">{content}{toggle}</div>;
  return <section className="latex-proposal-rationale">
    <div className="latex-proposal-rationale-heading">
      <h3>{t('理由', 'Rationale')}</h3>
      {toggle}
    </div>
    {content}
  </section>;
}

function ProposalComparison({ change, context, lines, firstEntry }) {
  const { t, formatNumber } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const excerpt = useMemo(() => proposalExcerpt(change.before, change.after), [change.before, change.after]);
  const compact = excerpt && !expanded;
  const { before, after } = compact ? excerpt : change;
  return <>
    {(lines || excerpt) && <div className="latex-proposal-comparison-heading">
      {lines && <p className="muted">{lines}</p>}
      {excerpt && <button type="button" className="latex-proposal-toggle" aria-expanded={expanded} aria-controls={id}
        aria-description={t('查看第 {number} 项修改', 'Review change {number}', { number: formatNumber(change.id) })}
        onClick={() => setExpanded(!expanded)}>
        {expanded ? t('收起', 'Show less') : t('显示更多', 'Show more')}
        <ChevronDown size={14} aria-hidden="true" />
      </button>}
    </div>}
    <div id={id}>
      <SourceChangePreview source={before} from={0} to={before.length} insert={after} inline wordDiff
        comparisonContext={compact ? undefined : context} emptyBefore={firstEntry} />
    </div>
  </>;
}

function ProposalContent({ result, task, currentRevision, choices, openThread, linkedThreads, receiptThreadIds, Actor, changeLocation, refreshProposal,
  openChangeSource, openChangePdf, savedProposalSource, liveOnly, children }) {
  const { t, locale, formatNumber } = useLanguage();
  const [unavailableChange, setUnavailableChange] = useState(null);
  const [savedView, setSavedView] = useState(null);
  const savedRequest = useRef(null);
  const savedViewId = useId();
  const { proposal, decision } = result;
  const roundKey = task.id + ':' + proposal.submittedAt;
  const { capability, revision, digest } = savedProposalSource ?? {};
  const selectedIds = choices?.accepted;
  const savedScope = useMemo(() => capability ? { capability, revision, digest, proposal, selectedIds } : null,
    [capability, revision, digest, proposal, selectedIds]);
  const visibleSavedView = savedView?.scope === savedScope ? savedView : null;
  const savedLocations = visibleSavedView?.locations;
  const expanded = Boolean(visibleSavedView?.busy || savedLocations);

  useLayoutEffect(() => {
    setSavedView((current) => current?.scope === savedScope ? current : null);
    return () => {
      savedRequest.current?.abort();
      savedRequest.current = null;
    };
  }, [savedScope]);

  async function toggleSavedSource() {
    if (!savedScope) return;
    if (savedRequest.current || expanded) {
      savedRequest.current?.abort();
      savedRequest.current = null;
      setSavedView(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    savedRequest.current = controller;
    setSavedView({ scope: savedScope, busy: true });
    try {
      const locations = await savedProposalSource.read(savedScope.proposal, signal);
      if (!signal.aborted) setSavedView({ scope: savedScope, locations });
    } catch (error) {
      if (!signal.aborted) setSavedView({ scope: savedScope, error: error.message });
    } finally {
      if (savedRequest.current === controller) savedRequest.current = null;
    }
  }

  const authorship = proposalAuthorship(proposal);
  const { submittingGrant, hostConnectionNumber, reportedHostClient } = proposal;
  const base = formatNumber(proposal.baseRevision);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const readableThreadIds = task.threadIds.filter((id) => linkedThreads.has(id));
  const otherThreadIds = task.threadIds.filter((id) => !receiptThreadIds.has(id));
  const stale = !decision && currentRevision > proposal.baseRevision;
  return <div className="latex-cloud-proposal-body">
    {(authorship || submittingGrant || reportedHostClient) && <AiReviewIdentity authorship={authorship}
      hostConnectionNumber={hostConnectionNumber} reportedHostClient={reportedHostClient} />}
    <div className="latex-cloud-proposal-meta muted">
      <time dateTime={proposal.submittedAt}>{t('提交于 {date}', 'Submitted on {date}', {
        date: date.format(new Date(proposal.submittedAt)),
      })}</time>
    </div>
    {stale && <p className="latex-cloud-proposal-stale" role="status">
      {t('云端版本已有更新。请刷新提案后再保存决定。', 'The cloud version changed. Refresh the proposal before saving the decision.')}
    </p>}
    {stale && refreshProposal && <Button type="button" onClick={refreshProposal}>{t('刷新提案', 'Refresh proposal')}</Button>}
    <ProposalText key={roundKey} text={proposal.rationale} />
    {readableThreadIds.length > 0 && <OriginalTaskComments
      threadIds={readableThreadIds} threads={linkedThreads} Actor={Actor}
      openThread={openThread} discussionLabel={t('查看讨论', 'View discussion')} />}

    {proposal.changes.length > 0 ? <section>
      <h3>{t('拟议修改', 'Proposed changes')}</h3>
      {choices?.canPreview && <p className="latex-help">{t('勾选修改后可试编译，点击应用前不会保存任何修改。',
        'Select changes to preview. Nothing is saved until you apply them.')}</p>}
      {savedScope && <>
        <div className="latex-inline-actions">
          <Button aria-expanded={expanded} aria-controls={savedViewId} onClick={() => void toggleSavedSource()}>
            {t('查看已保存的源码', 'View saved source')}</Button>
        </div>
        <div id={savedViewId} hidden={!visibleSavedView}>
          {visibleSavedView?.busy && <Loader>{t('正在加载…', 'Loading…')}</Loader>}
          {savedLocations && <p className="muted" role="status">{t('云端版本 {revision}', 'Cloud version {revision}', { revision: base })}</p>}
          {visibleSavedView?.error && <p role="alert"><FailureMessage failure={visibleSavedView.error} /></p>}
        </div>
      </>}
      <ul className="latex-cloud-proposal-changes">
        {proposal.changes.map((change) => {
          const reverted = result.reversal?.reversedChangeIds.includes(change.id);
          const appliedAnchor = !reverted && decision?.appliedAnchors?.[change.id];
          const pendingAnchor = liveOnly && change.kind === undefined && result.liveAnchors?.[change.id];
          const sourceAnchor = appliedAnchor ? { ...appliedAnchor, quote: change.after }
            : pendingAnchor && { ...pendingAnchor, quote: change.before };
          const canLocate = liveOnly ? Boolean(sourceAnchor) : !decision || appliedAnchor;
          const sourceRevision = decision?.revision ?? proposal.baseRevision;
          const target = canLocate && !savedLocations && changeLocation?.(change, sourceRevision, sourceAnchor, true);
          const savedTarget = savedLocations?.get(change.id);
          const location = savedLocations ? savedTarget : target;
          const displayedPath = target?.path ?? change.path;
          const firstEntry = isFirstBibliographyEntryChange(change);
          const conflict = choices?.liveConflicts.get(change.id);
          const showSourceFallback = !liveOnly && !target && !firstEntry;
          const showPdf = target && !firstEntry && openChangePdf;
          const lastLine = location && (location.endColumn === 1 && location.endLine > location.line ? location.endLine - 1 : location.endLine);
          const lines = location && (lastLine === location.line ? t('第 {line} 行', 'Line {line}', { line: formatNumber(location.line) })
            : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(location.line), to: formatNumber(lastLine) }));
          const openLabel = t('在源码中查看第 {number} 项修改', 'Open change {number} in source', { number: formatNumber(change.id) });
          const showSource = () => setUnavailableChange(openChangeSource(change, sourceRevision, sourceAnchor) ? null : change);
          return <li key={change.id} id={choices && choices.targetId(change.id)} tabIndex={choices ? -1 : undefined}>
            <h4 aria-label={displayedPath}>{target && openChangeSource
              ? <button type="button" className="latex-link-button" aria-label={openLabel} onClick={showSource}>
                <bdi>{displayedPath}:{formatNumber(target.line)}</bdi>
              </button>
              : <bdi>{change.path}</bdi>}</h4>
            {conflict && <div className="latex-cloud-proposal-stale" data-live-conflict="">
              <p role="status">{conflict.missing ? t('协作稿中已没有这个文件。', 'The file is no longer in the live draft.')
                : conflict.unlocated ? t('无法在已核对的草稿中定位这项修改。', 'Could not open this change in the verified draft.')
                : firstEntry ? t('提案针对的空参考文献库现在已有条目。', 'This proposal refers to an empty bibliography that now contains entries.')
                : t('这段原文在协作稿中已被修改。', 'The original text has changed in the live draft.')}</p>
              {conflict.line && <details>
                <summary>{t('对照当前协作稿', 'Compare with live draft')}</summary>
                <span>{t('第 {line} 行', 'Line {line}', { line: formatNumber(conflict.line) })}</span>
                <code dir="auto">{conflict.text}</code>
              </details>}
            </div>}
            <ProposalComparison key={roundKey} change={change} lines={lines}
              context={location?.context} firstEntry={firstEntry} />
            {savedLocations && !savedTarget && <p className="latex-cloud-change-conflict" role="status">
              {t('无法在已核对的草稿中定位这项修改。', 'Could not open this change in the verified draft.')}
            </p>}
            {canLocate && openChangeSource && <>
              {(showSourceFallback || showPdf) && <div className="latex-inline-actions">
                {showSourceFallback && <Button onClick={showSource}>{openLabel}</Button>}
                {showPdf && <Button onClick={() => openChangePdf(change, proposal.baseRevision)}>{t('定位到 PDF', 'Jump to PDF')}</Button>}
              </div>}
              {unavailableChange === change && <p className="latex-cloud-change-conflict" role="alert">
                {t('无法在已核对的草稿中定位这项修改。', 'Could not open this change in the verified draft.')}
              </p>}
            </>}
            {decision ? <span className="latex-cloud-change-result" data-accepted={!reverted && decision.acceptedChangeIds.includes(change.id)}>
              {reverted ? t('修改已撤回', 'Changes reverted')
                : decision.acceptedChangeIds.includes(change.id) ? t('已采纳', 'Accepted') : t('已拒绝', 'Declined')}
            </span> : choices && <label className="latex-cloud-change-choice">
              <input type="checkbox" checked={!conflict && choices.accepted.includes(change.id)} disabled={choices.disabled || Boolean(conflict)}
                onChange={() => choices.toggle(change.id)} />
              {t('选择第 {number} 项修改', 'Select change {number}', { number: formatNumber(change.id) })}
            </label>}
            {choices?.conflicts.includes(change.id) && <p className="latex-cloud-change-conflict">
              {t('与当前源码冲突', 'Conflicts with the current source')}
            </p>}
          </li>;
        })}
      </ul>
    </section> : <p className="muted">{t('提案没有建议修改源码。', 'No source changes proposed.')}</p>}

    <AiReviewAuthorization grant={submittingGrant} reportedHostClient={authorship ? reportedHostClient : undefined}
      hostConnectionNumber={hostConnectionNumber} taskId={task.id}>
      <p>{stale ? t('提案依据云端版本 {base}。当前已保存的云端版本为 {current}。',
        'This proposal is based on cloud version {base}. The current saved version is {current}.', { base, current: formatNumber(currentRevision) })
        : t('基于云端版本 {revision}', 'Based on cloud version {revision}', { revision: base })}</p>
      {task.threadIds.length > 0 && <p>{t('批注线程 {threads}', 'Review threads {threads}', { threads: task.threadIds.map(formatNumber).join(', ') })}</p>}
      {proposal.changes.length > 0 && <ol>{proposal.changes.map(({ id, path, threadId }) => <li key={id}>
        <bdi>{path}</bdi> · {t('线程 {number}', 'Thread {number}', { number: formatNumber(threadId) })}
      </li>)}</ol>}
      {otherThreadIds.length > 0 && <div className="latex-cloud-proposal-threads" role="group" aria-label={t('关联批注线程', 'Linked review threads')}>
        {otherThreadIds.map((id) => linkedThreads.has(id)
          ? <OpenReviewThread key={id} id={id} open={openThread} />
          : <span key={id}>{t('审阅线程 {number} 暂不可用', 'Review thread {number} unavailable', { number: formatNumber(id) })}</span>)}
      </div>}
    </AiReviewAuthorization>
    {proposal.questions.length > 0 && <section>
      <h3>{t('待确认的问题', 'Open questions')}</h3>
      <ul className="latex-cloud-proposal-questions">
        {proposal.questions.map((question, index) => <li key={roundKey + ':' + index}>
          <ProposalText questionNumber={index + 1} text={question} />
        </li>)}
      </ul>
    </section>}
    {children}
  </div>;
}

export function AiTaskProposal({ liveDoc, task, taskStatus, proposalDecidedAt, taskReversal, taskCompilation, memberId, projectId, owner, roomEpoch, revision, mayDecide,
  mayUseThreadAuthorDecision, retainDraft, initialDraft, rememberDraft, refreshTask, dismiss, sessionChanged, retireTaskSession, Actor, confirmedSavedRevision, compileBusy,
  proposalBuild, compileSavedVersion, compileSharedPreview, trialCompiler,
  openThread, linkedThreads, locateProposalChange, openProposalSource, openProposalPdf, savedProposalSource, closeDock, renderPreparedEvidence,
  historical, showProposalRound, followReopened }) {
  const { t, formatNumber } = useLanguage();
  const [read, setRead] = useState(loading);
  const [attempt, setAttempt] = useState(0);
  const [readDecisionAt, setReadDecisionAt] = useState(task.proposalDecidedAt);
  const [draft, setDraft] = useState(emptyDraft);
  const [write, setWrite] = useState(null);
  const [share, setShare] = useState(null);
  const [isolatedCompilation, setIsolatedCompilation] = useState(null);
  const sharingProof = useRef(null);
  const [confirmation, setConfirmation] = useState(null);
  const writing = useRef(null);
  const sharing = useRef(null);
  const [reportedTrial, setReportedTrial] = useState(null);
  const reopeningRequest = useRef(null);
  const draftStorage = useRef(undefined);
  const targetedConfirmation = useRef(null);
  const proposalHeading = useRef(null);
  const [receiptFocus, focusReceipt] = useFocusRequest();
  const [sharingFocus, focusSharing] = useFocusRequest();
  const [decisionFocus, focusDecision] = useFocusRequest();
  const [confirmationFocus, focusConfirmation] = useFocusRequest();
  const [selectionNotice, focusSelectionNotice] = useFocusRequest();
  const noticeId = useId();
  const targetId = id => noticeId + '-change-' + id;
  const handleReadError = useEffectEvent((error) => {
    if (retireTaskSession?.(error)) return;
    if (error.code === 'review-session-changed') sessionChanged();
    else setRead((current) => ({ result: accessUnavailable(error) ? undefined : current.result, error }));
  });

  function canRememberDraft(result) {
    const decision = result?.decision;
    return Boolean(retainDraft && result && (mayDecide || mayUseThreadAuthorDecision &&
      (result.mayDecideAsThreadAuthor === true || task.decisionDelegateThreadId !== undefined &&
        decision?.actor.id === memberId && decision?.actor.role === 'editor')));
  }

  function confirmReopening(receipt) {
    if (!receipt || reopeningRequest.current?.id !== receipt.operationId ||
        reopeningRequest.current.memberId !== memberId || receipt.actor.id !== memberId) return;
    reopeningRequest.current = null;
    followReopened?.(receipt);
  }

  const canRestoreDraft = useEffectEvent(canRememberDraft);
  const confirmedRead = useEffectEvent((result, restoreDraft) => {
    const { decision, compilation } = result;
    const allowed = canRememberDraft(result);
    if (!allowed) draftStorage.current = undefined;
    const restore = restoreDraft && allowed;
    const current = restore ? verifiedDraft(initialDraft ?? draftStorage.current?.record, result) : draft;
    if (decision) {
      const operation = current.compilationPending;
      const retry = operation?.action.decisionOperationId === decision.operationId && operation.action.revision === decision.revision &&
        operation.action.outcome !== compilation?.outcome;
      updateDraft(retry ? { ...emptyDraft, compilationPending: operation } : emptyDraft, allowed);
      setWrite(null);
      if (!sharing.current) setShare(null);
      if (proposalHeading.current === document.activeElement) focusReceipt();
      if (!historical && decision.decidedAt !== proposalDecidedAt) refreshTask();
    } else if (restore) setDraft(current);
    setRead((current) => ({ result: withReconsideration(
      withReversal(withCompilation(result, current.result?.compilation), current.result?.reversal), current.result?.reconsideration) }));
    confirmReopening(result.reconsideration);
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const expectedTask = readDecisionAt && task.proposalDecidedAt !== readDecisionAt
      ? { ...task, status: 'reviewed', awaitingMyDecision: undefined, proposalDecidedAt: readDecisionAt } : task;
    void readAccountAiTaskProposal(projectId, expectedTask, { checkpointOwner: owner, signal }).then(async (result) => {
      if (signal.aborted) return;
      const restoreDraft = canRestoreDraft(result) && draftStorage.current === undefined;
      if (restoreDraft) {
        const storage = await openProposalDraftStorage(projectId, owner, expectedTask, signal);
        if (signal.aborted) return;
        draftStorage.current = storage;
      }
      confirmedRead(result, restoreDraft);
    }).catch((error) => {
      if (signal.aborted) return;
      handleReadError(error);
    });
    return () => controller.abort();
  }, [projectId, owner, task, attempt, readDecisionAt, retainDraft, mayDecide, mayUseThreadAuthorDecision, memberId]);
  useLayoutEffect(() => () => {
    sharingProof.current = null;
    if (sharing.current?.preflight) sharing.current.controller.abort();
  }, []);
  useEffect(() => () => {
    writing.current?.abort();
    sharing.current?.controller.abort();
  }, []);
  useEffect(() => {
    if (historical) {
      writing.current?.abort();
      sharing.current?.controller.abort();
    }
  }, [historical]);

  const confirmedDecisionAt = read.result?.decision?.decidedAt;
  useEffect(() => {
    if (!proposalDecidedAt || read.busy || write?.busy || share?.busy || proposalDecidedAt === readDecisionAt ||
        proposalDecidedAt === confirmedDecisionAt) return;
    // Keep an open review and any original decision request while the receipt is checked.
    setRead((current) => ({ ...current, busy: true, error: null }));
    setReadDecisionAt(proposalDecidedAt);
  }, [proposalDecidedAt, read.busy, write?.busy, share?.busy, readDecisionAt, confirmedDecisionAt]);

  const { acceptedChangeIds, autoUnchecked = [], pending, compilationPending } = draft;
  const result = withReversal(read.result, taskReversal);
  const count = result?.proposal.changes.length ?? 0;
  const decliningAll = count > 0 && acceptedChangeIds.length === 0;
  const error = write?.error;
  const delegatedDecision = !mayDecide && mayUseThreadAuthorDecision && memberId && !read.error && result?.mayDecideAsThreadAuthor === true;
  const delegateAccessDenied = delegatedDecision && accessUnavailable(error);
  const maySaveDecision = mayDecide || delegatedDecision;
  const confirmOtherAuthor = Boolean(maySaveDecision && memberId && task.actor.id !== memberId);
  const currentRevision = Math.max(result?.currentRevision ?? 0, result?.decision?.revision ?? 0, revision ?? 0,
    error?.currentRevision ?? 0, share?.error?.currentRevision ?? 0);
  const canReadSavedBaseline = result?.historicalEvidenceReadback && result.proposal.baseRevision < currentRevision && !read.busy && !read.error;
  const roomChanged = error?.code === 'proposal-room-changed';
  const rejoined = roomChanged && Boolean(roomEpoch && roomEpoch !== write.roomEpoch);
  const refreshNeeded = result && (currentRevision > result.currentRevision || error?.code === 'proposal-already-decided' ||
    error?.code === 'revision-conflict' || rejoined || delegateAccessDenied);
  const applyConflict = error?.code === 'proposal-apply-conflict';
  const reportedConflicts = applyConflict ? error.conflictingChangeIds : undefined;
  const conflicts = reportedConflicts ?? (applyConflict ? acceptedChangeIds : []);
  const selectedConflict = acceptedChangeIds.some((id) => conflicts.includes(id));
  const canChoose = maySaveDecision && taskStatus === 'review' && result && !result.decision;
  const liveConflicts = useLiveProposalConflicts(liveDoc, canChoose && !pending ? result.proposal.changes : null, result?.liveAnchors);
  const selectedLiveConflict = acceptedChangeIds.some(id => liveConflicts.has(id));
  useLayoutEffect(() => {
    if (!selectedLiveConflict || pending || writing.current) return;
    // A partial decision declines every unchecked item. Preserve which choices
    // changed automatically, even if the peer later undoes the edit.
    if (confirmation && document.activeElement === document.body) focusSelectionNotice();
    setConfirmation(null);
    updateDraft({ ...draft, acceptedChangeIds: acceptedChangeIds.filter(id => !liveConflicts.has(id)),
      autoUnchecked: [...autoUnchecked, ...acceptedChangeIds.filter(id => liveConflicts.has(id))] });
  }, [selectedLiveConflict, liveConflicts, pending, draft]);
  const choicesDisabled = Boolean(pending || read.busy || delegateAccessDenied);
  const canDeselectConflicts = canChoose && !choicesDisabled && !write?.busy && !read.error && !refreshNeeded &&
    reportedConflicts && selectedConflict;
  const deselectedConflicts = reportedConflicts?.length > 0 && !selectedConflict;
  const canSend = canChoose || maySaveDecision && Boolean(pending) && taskStatus !== 'canceled' && result && !result.decision;
  const blocked = Boolean(read.error) || refreshNeeded || roomChanged || error?.code === 'proposal-base-unavailable' && acceptedChangeIds.length > 0 ||
    selectedConflict || selectedLiveConflict;
  const selectionChanged = canChoose && !pending && autoUnchecked.length > 0;
  const trial = reportedTrial?.proposal === result?.proposal && reportedTrial?.selectedIds === acceptedChangeIds ? reportedTrial : null;
  const decisionBlocked = blocked || trial?.pending;
  const needsConfirmation = confirmOtherAuthor || decliningAll || selectionChanged || trial?.failed;
  const canConfirmDecision = needsConfirmation && canSend && confirmation?.acceptedChangeIds === acceptedChangeIds &&
    confirmation.proposal === result?.proposal && confirmation.revision === result?.currentRevision &&
    confirmation.roomEpoch === roomEpoch && confirmation.trial === trial && !pending && !decisionBlocked;
  const decision = result?.decision;
  const receiptThreadIds = new Set();
  if (decision?.snapshotId && !historical && !result.reversal && !pending && !compilationPending &&
      !read.busy && !read.error && !write?.busy && !share?.busy) {
    for (const { id, threadId } of result.proposal.changes) {
      const thread = linkedThreads.get(threadId);
      if (decision.acceptedChangeIds.includes(id) && thread && thread.state?.type !== 'resolve') receiptThreadIds.add(threadId);
    }
  }
  const canNavigate = result && typeof openProposalSource === 'function' && !pending && !write?.busy && !read.busy && !read.error;
  const sameProposalBase = canNavigate && !decision && taskStatus === 'review' && !refreshNeeded && !roomChanged &&
    currentRevision === result.proposal.baseRevision;
  const canOpenChange = sameProposalBase && confirmedSavedRevision === currentRevision;
  const TrialView = trialCompiler?.View;
  const SharedPreview = trialCompiler?.SharedPreview;
  const showTrial = TrialView && canChoose && sameProposalBase && !blocked && acceptedChangeIds.length > 0;
  const savedTrial = !canOpenChange && trialCompiler?.savedTrial?.revision === currentRevision ? trialCompiler.savedTrial : null;
  const canTrial = showTrial && (canOpenChange || savedTrial);
  const trialNeedsVerification = showTrial && !canTrial;
  // A moved file can have a different name in the room and in the saved
  // source. Only live Yjs positions can locate pending changes in that case.
  const liveOnly = !canOpenChange && canNavigate && canChoose && !historical && !refreshNeeded && !roomChanged;
  const canOpenAccepted = canNavigate && !result?.reversal && decision?.appliedAnchors;
  const buildStatus = decision && proposalBuild?.taskId === task.id && proposalBuild.operationId === decision.operationId &&
    proposalBuild.revision === decision.revision ? proposalBuild.status : null;
  const compileAvailable = decision && confirmedSavedRevision === decision.revision && currentRevision === decision.revision;
  const targetedCompilation = compilationMatchesDecision(taskCompilation, decision) ? taskCompilation : undefined;
  const shared = preferCompilation(result?.compilation, targetedCompilation);
  const canPreviewShared = !historical && SharedPreview && compileSharedPreview && !read.busy && !read.error &&
    shared?.outcome === 'compiled' && currentRevision === shared.revision && compilationMatchesDecision(shared, decision);
  const acceptedSavedTrial = !compileAvailable && !historical && !result?.reversal && !read.busy && !read.error &&
    decision?.snapshotId && decision.revision === currentRevision && trialCompiler?.savedTrial?.revision === currentRevision &&
    trialCompiler.savedTrial.digest && SharedPreview ? trialCompiler.savedTrial : null;
  const isolatedKey = acceptedSavedTrial && JSON.stringify([owner, projectId, task.id, roomEpoch, decision.operationId,
    decision.snapshotId, decision.revision, acceptedSavedTrial.digest]);
  const verifiedIsolated = isolatedKey && isolatedCompilation?.key === isolatedKey &&
    isolatedCompilation.capability === acceptedSavedTrial.capability ? isolatedCompilation : null;
  const showIsolatedPreview = acceptedSavedTrial && (!canPreviewShared || verifiedIsolated?.outcome === 'compiled');
  const sharingEnabled = result?.compilationSharing === true;
  const outcome = verifiedIsolated ? verifiedIsolated.outcome : buildStatus;
  const canRetryShare = sharingEnabled && mayDecide && compilationPending && !accessUnavailable(share?.error);
  const canShare = sharingEnabled && mayDecide && (compileAvailable || verifiedIsolated) && !compileBusy && !read.error && !share?.error &&
    (outcome === 'compiled' && shared?.outcome !== 'compiled' || outcome === 'failed' && !shared);
  sharingProof.current = canShare ? verifiedIsolated : null;
  const diagnostics = canShare && outcome === 'failed' && result.compilationDiagnostics
    ? verifiedIsolated?.diagnostics ?? (proposalBuild?.issues &&
      selectCompileReportDiagnostics(proposalBuild.issues, acceptedCompileReportPaths(result.proposal, decision))) : undefined;

  function updateDraft(next, remember = canRememberDraft(read.result)) {
    const record = next.pending || next.compilationPending || next.acceptedChangeIds.length || next.autoUnchecked?.length ? next : null;
    if (remember) {
      draftStorage.current?.save(record);
      rememberDraft(record);
    }
    setDraft(next);
  }

  function closeIsolatedCompilation() {
    sharingProof.current = null;
    const request = sharing.current;
    if (request?.preflight) {
      sharing.current = null;
      request.controller.abort();
      setShare(null);
    }
    setIsolatedCompilation(null);
  }

  async function compileAcceptedSavedPreview(revision, signal, onCompile) {
    setIsolatedCompilation(null);
    if (share?.preflightFailure) setShare(null);
    const draft = await acceptedSavedTrial.read(revision, signal);
    signal.throwIfAborted();
    onCompile(true);
    const build = await acceptedSavedTrial.compile(draft, revision, signal);
    signal.throwIfAborted();
    if (!build) return;
    onCompile(false);
    await acceptedSavedTrial.verify(revision, signal);
    signal.throwIfAborted();
    const outcome = isolatedProposalCompileOutcome(build, draft);
    if (outcome && acceptedSavedTrial.isCurrent(revision)) {
      const diagnostics = outcome === 'failed' ? selectCompileReportDiagnostics(
        build.issues.filter((issue) => !issue.index && savedCompileDiagnosticApplies(issue, draft.files)),
        acceptedCompileReportPaths(result.proposal, decision)) : [];
      setIsolatedCompilation({ key: isolatedKey, capability: acceptedSavedTrial.capability, outcome, diagnostics });
    }
    return build;
  }

  async function readSavedBaseline(kind, threadId, signal) {
    try {
      return await readAccountAiTaskProposalEvidence(projectId, task, result.proposal, kind, threadId, { checkpointOwner: owner, signal });
    } catch (error) {
      if (!signal.aborted && (error.code === 'review-session-changed' || [401, 403].includes(error.status) ||
          error.status === 404 && error.code === 'not-found')) sessionChanged();
      throw error;
    }
  }

  const confirmTargetedReport = useEffectEvent(() => {
    updateDraft(emptyDraft);
    setShare(null);
  });

  useEffect(() => {
    if (targetedCompilation) setRead((current) => {
      const result = withCompilation(current.result, targetedCompilation);
      return result === current.result ? current : { ...current, result };
    });
    if (!compilationPending) targetedConfirmation.current = null;
    else if (compilationConfirms(targetedCompilation, compilationPending, memberId)) targetedConfirmation.current = targetedCompilation;
    if (!share?.busy && !sharing.current && compilationConfirms(targetedConfirmation.current, compilationPending, memberId)) {
      targetedConfirmation.current = null;
      confirmTargetedReport();
    }
  }, [targetedCompilation, compilationPending, memberId, share?.busy]);

  function toggle(id) {
    if (!canChoose || choicesDisabled || writing.current || liveConflicts.has(id)) return;
    updateDraft({ pending: null, autoUnchecked: autoUnchecked.filter(entry => entry !== id),
      acceptedChangeIds: acceptedChangeIds.includes(id)
      ? acceptedChangeIds.filter((entry) => entry !== id) : [...acceptedChangeIds, id] });
  }

  function deselectConflicts() {
    if (!canDeselectConflicts || writing.current) return;
    updateDraft({ ...draft, acceptedChangeIds: acceptedChangeIds.filter((id) => !reportedConflicts.includes(id)) });
    focusDecision();
  }

  function refresh(event) {
    if (sharing.current) return;
    if (event?.currentTarget === document.activeElement) proposalHeading.current?.focus({ preventScroll: true });
    if (error?.code === 'proposal-already-decided') refreshTask();
    setReadDecisionAt(proposalDecidedAt);
    setRead((current) => ({ ...current, busy: true, error: null }));
    if (!pending || delegateAccessDenied) setWrite(null);
    setAttempt((value) => value + 1);
  }

  async function saveDecision({ confirmed = false, decline = false } = {}) {
    if (!canSend || read.busy || writing.current || delegateAccessDenied || (!pending && decisionBlocked)) return;
    if (!pending && decliningAll !== decline) return;
    if (!pending && liveDoc && (liveDoc.isDestroyed || result.proposal.changes.some(change =>
      acceptedChangeIds.includes(change.id) && liveProposalConflict(liveDoc, change, result.liveAnchors?.[change.id])))) return;
    if (needsConfirmation && !pending) {
      if (!confirmed) {
        setConfirmation({ acceptedChangeIds, proposal: result.proposal, revision: result.currentRevision, roomEpoch, trial });
        focusConfirmation();
        return;
      }
      if (!canConfirmDecision) return;
    }
    setConfirmation(null);
    const operation = pending ?? { id: newId(), action: {
      acceptedChangeIds: [...acceptedChangeIds].sort((a, b) => a - b), expectedRevision: result.currentRevision, roomEpoch,
      ...(result.proposal.round && { round: result.proposal.round }),
    } };
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    updateDraft({ acceptedChangeIds, autoUnchecked, pending: operation });
    setWrite({ busy: true });
    try {
      const decision = await postAccountAiTaskProposalDecision(projectId, task, result.proposal, operation, { checkpointOwner: owner, signal });
      if (signal.aborted) return;
      if (delegatedDecision && (decision.actor.id !== memberId || decision.actor.role !== 'editor')) {
        throw new Error('The thread author’s proposal decision could not be confirmed.');
      }
      updateDraft(emptyDraft);
      setRead({ result: { ...result, decision } });
      setReadDecisionAt(decision.decidedAt);
      setWrite(null);
      focusReceipt();
      refreshTask();
      if (!pending && decision.acceptedChangeIds.length) {
        const matchingTrial = trial?.build && trial.proposal.baseRevision + 1 === decision.revision;
        trialCompiler?.previewAccepted?.(decision, matchingTrial ? trial : undefined);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'review-session-changed') { sessionChanged(); return; }
      if (!uncertain(error) && !(pending && accessUnavailable(error))) updateDraft({ acceptedChangeIds, autoUnchecked, pending: null });
      setWrite({ error, roomEpoch: operation.action.roomEpoch });
    } finally {
      if (writing.current === controller) writing.current = null;
    }
  }

  async function shareCompilation(selectedDiagnostics) {
    if (!decision?.snapshotId || read.busy || sharing.current || !(compilationPending ? canRetryShare : canShare)) return;
    let operation = compilationPending;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { controller, preflight: !operation && Boolean(verifiedIsolated) };
    sharing.current = request;
    setShare({ busy: true });
    let readLatest = false;
    try {
      if (request.preflight) {
        await acceptedSavedTrial.verify(decision.revision, signal);
        signal.throwIfAborted();
        if (!acceptedSavedTrial.isCurrent(decision.revision)) {
          throw Object.assign(new Error('The saved version changed.'), { code: 'compilation-report-version' });
        }
        if (sharingProof.current !== verifiedIsolated) {
          setShare(null);
          return;
        }
      }
      request.preflight = false;
      operation ??= { id: newId(), action: {
        roomEpoch, decisionOperationId: decision.operationId, revision: decision.revision, outcome,
        ...(selectedDiagnostics && { diagnostics: selectedDiagnostics }),
      } };
      updateDraft({ ...emptyDraft, compilationPending: operation });
      const compilation = await postAccountAiTaskProposalCompilation(projectId, task, decision, operation, { checkpointOwner: owner, signal });
      if (signal.aborted) return;
      updateDraft(emptyDraft);
      setShare(null);
      if (compilation.outcome === 'failed' && compilationPending && shared?.outcome !== 'compiled') {
        // A historical retry may confirm a failure even after a peer recorded success.
        readLatest = true;
      } else setRead((current) => {
        const result = withCompilation(current.result, compilation);
        return result === current.result ? current : { ...current, result };
      });
      focusSharing();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'review-session-changed') { sessionChanged(); return; }
      if (!operation) {
        setIsolatedCompilation(null);
        setShare({ error, preflightFailure: true });
        return;
      }
      if (compilationConfirms(targetedConfirmation.current, operation, memberId)) {
        updateDraft(emptyDraft);
        setShare(null);
        return;
      }
      if (!uncertain(error) && !(compilationPending && accessUnavailable(error))) updateDraft(emptyDraft);
      setShare({ error });
      readLatest = error.code === 'compilation-report-complete';
    } finally {
      if (sharing.current === request) sharing.current = null;
      if (readLatest) refresh();
    }
  }

  const decisionLabel = count > 0 ? t('应用所选修改', 'Apply selected changes') : t('标为已审阅', 'Mark advice reviewed');
  const decisionReceipt = decision && <DecisionReceipt decision={decision} reversed={Boolean(result.reversal)}
    Actor={Actor} focus={receiptFocus} threadIds={receiptThreadIds} openThread={(id) => {
      if (!writing.current && !sharing.current) openThread(id, { requireOpen: true });
    }} />;
  const Surface = closeDock ? ReviewPanel : Dialog;
  return <Surface title={t('审阅提案', 'Review proposal')}
    wide back className="latex-cloud-proposal-dialog" dismiss={dismiss} closeDock={closeDock} heading={closeDock ? proposalHeading : undefined}>
    {(historical || result?.previousRounds?.length > 0) && <div className="latex-cloud-review-toolbar">
      <strong>{t('第 {number} 轮', 'Round {number}', { number: formatNumber(task.proposalRound ?? 1) })}</strong>
      {historical ? <Button onClick={() => showProposalRound()}>{t('查看最新一轮', 'View latest round')}</Button>
        : result.previousRounds.map((round) => <Button key={round.round} onClick={() => showProposalRound(round)}>
          {t('查看第 {number} 轮', 'View round {number}', { number: formatNumber(round.round) })}</Button>)}
    </div>}
    {read.busy && <Loader>{t('正在读取 AI 提案…', 'Loading AI proposal…')}</Loader>}
    {read.error && <>
      <p role="alert">{accessUnavailable(read.error) ? t('当前无法查看此提案。请核对项目权限。', 'This proposal is unavailable. Check your project access.')
        : t('未能读取 AI 提案。', 'Could not read the AI proposal.')}</p>
      {!accessUnavailable(read.error) && <Button disabled={share?.busy} onClick={refresh}>
        {t('重试读取提案', 'Retry reading proposal')}</Button>}
    </>}
    {!result?.reversal && decisionReceipt}
    {result?.reopenedFrom && <ProposalReopeningReceipt receipt={result.reopenedFrom} Actor={Actor} />}
    {result?.reconsideration ? <ProposalReopeningReceipt receipt={result.reconsideration} Actor={Actor} />
      : decision?.declinedChangeIds.length > 0 && !decision.acceptedChangeIds.length && <DeclinedProposalReconsideration
        key={JSON.stringify([memberId, decision.operationId])} projectId={projectId} task={task} memberId={memberId} owner={owner}
        roomEpoch={roomEpoch} currentRevision={currentRevision} result={result}
        canRequest={!read.busy && !read.error && (mayDecide || mayUseThreadAuthorDecision)}
        refresh={refresh} sessionChanged={sessionChanged} retireTaskSession={retireTaskSession}
        startReopening={(id) => { reopeningRequest.current = { id, memberId }; }} reopened={(receipt) => {
          setRead((current) => ({ ...current, result: withReconsideration(current.result, receipt) }));
          confirmReopening(receipt);
        }} />}
    {decision?.snapshotId && <AcceptedProposalReversal liveDoc={liveDoc} key={JSON.stringify([memberId, decision.operationId])}
      projectId={projectId} task={task} memberId={memberId} owner={owner} roomEpoch={roomEpoch} currentRevision={currentRevision}
      result={result} canRequest={!read.busy && !read.error && (mayDecide || mayUseThreadAuthorDecision)}
      Actor={Actor} refresh={refresh} sessionChanged={sessionChanged} retireTaskSession={retireTaskSession} onReversed={(receipt) => {
        setRead((current) => ({ ...current, result: withReversal(current.result, receipt) }));
        refreshTask();
        trialCompiler?.previewAccepted?.(receipt);
      }} />}
    {result?.reversal && decisionReceipt}
    {decision?.snapshotId && (shared || compileSavedVersion && (!result.reversal || buildStatus)) && <ProposalCompilation decision={decision} status={outcome} busy={compileBusy}
      currentRevision={currentRevision} hasReportedOutcome={Boolean(shared)} hasSharedPreview={canPreviewShared || Boolean(showIsolatedPreview)}
      available={compileAvailable} compile={compileSavedVersion}>
      {showIsolatedPreview && <SharedPreview key={isolatedKey}
        revision={decision.revision} compile={compileAcceptedSavedPreview}
        compileLabel={t('编译已保存的版本 {revision}', 'Compile saved version {revision}', { revision: formatNumber(decision.revision) })}
        downloadFilename={'accepted-cloud-version-' + decision.revision + '.pdf'} startDisabled={compileBusy || trialCompiler.busy || share?.busy}
        onClose={closeIsolatedCompilation} stage={trialCompiler.busy ? trialCompiler.stage : undefined} progress={trialCompiler.progress} />}
      {(sharingEnabled || shared) && <CompilationSharing receipt={shared} Actor={Actor} focus={sharingFocus}
        busy={share?.busy} checking={read.busy} pending={sharingEnabled && mayDecide && compilationPending?.action}
        canShare={canShare} canRetry={canRetryShare} error={share?.error} preflightFailure={share?.preflightFailure}
        refresh={refresh} publish={shareCompilation} diagnostics={diagnostics}>
        {canPreviewShared && !showIsolatedPreview && <SharedPreview key={JSON.stringify([roomEpoch, shared.operationId, shared.revision])}
          revision={shared.revision} compile={compileSharedPreview} stage={trialCompiler?.busy ? trialCompiler.stage : undefined}
          progress={trialCompiler?.busy ? trialCompiler.progress : undefined} />}
      </CompilationSharing>}
    </ProposalCompilation>}
    {result && <ProposalContent result={result} task={task} currentRevision={currentRevision} openThread={openThread}
      linkedThreads={linkedThreads} receiptThreadIds={receiptThreadIds} Actor={Actor}
      refreshProposal={!historical && !pending && !write?.busy && !read.busy && !refreshNeeded ? refresh : undefined}
      liveOnly={liveOnly} changeLocation={liveOnly || canOpenChange || canOpenAccepted ? locateProposalChange : null}
      openChangeSource={liveOnly || canOpenChange || canOpenAccepted ?
        (change, baseRevision, sourceAnchor) => !writing.current && openProposalSource(change, baseRevision, sourceAnchor) : null}
      openChangePdf={canOpenChange && openProposalPdf ? (change, baseRevision) => !writing.current && openProposalPdf(change, baseRevision) : null}
      savedProposalSource={sameProposalBase && !canOpenChange && !historical && savedProposalSource?.revision === currentRevision ? savedProposalSource : null}
      choices={canChoose ? { accepted: acceptedChangeIds, conflicts, liveConflicts, disabled: choicesDisabled, toggle, targetId,
        canPreview: TrialView && sameProposalBase && !blocked && !pending } : null}>
      {canTrial && <TrialView key={JSON.stringify([roomEpoch, currentRevision, Boolean(savedTrial), savedTrial?.digest, trialCompiler.externalPackages, result.proposal.round,
        result.proposal.submittedAt, acceptedChangeIds, result.proposal.changes])}
        proposal={result.proposal} selectedIds={acceptedChangeIds} compiler={trialCompiler} savedTrial={savedTrial}
        reportTrial={setReportedTrial} />}
      {trialNeedsVerification && <section className="latex-review-proof"
        aria-label={t('试编译所选修改', 'Trial compile selected changes')}>
        <Button disabled>{t('试编译所选修改', 'Compile selected changes')}</Button>
        <Button type="button" disabled={read.busy} onClick={refresh}>{t('刷新提案', 'Refresh proposal')}</Button>
        <p className="latex-help" role="status">{t('当前协作稿仍需与云端版本 {revision} 核对。',
          'The live draft still needs verification against cloud version {revision}.', { revision: formatNumber(currentRevision) })}</p>
      </section>}
      {renderPreparedEvidence?.(result.proposal, currentRevision, canReadSavedBaseline ? readSavedBaseline : null)}
    </ProposalContent>}
    {canSend && <div className="latex-cloud-decision-actions">
      {count > 0 && <p className="muted">{t('已选 {accepted} 项 · 应用时将拒绝 {declined} 项', '{accepted} selected · {declined} will be declined on apply', {
        accepted: formatNumber(acceptedChangeIds.length), declined: formatNumber(count - acceptedChangeIds.length),
      })}</p>}
      {selectionChanged && <div className="latex-cloud-proposal-stale latex-cloud-selection-notice">
        <p id={noticeId} role="status" tabIndex={-1} ref={selectionNotice}>
          {t('协作稿已变化，以下修改已自动取消勾选。确认后将拒绝这些修改。',
            'The draft changed. These changes were unchecked automatically and will be declined if you confirm.')}
        </p>
        <div className="latex-inline-actions">
          {result.proposal.changes.filter(change => autoUnchecked.includes(change.id)).map(({ id }) =>
            <button key={id} type="button" className="latex-link-button" aria-controls={targetId(id)}
              onClick={() => {
                setConfirmation(null);
                const target = document.getElementById(targetId(id));
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'start' });
              }}>{t('查看第 {number} 项修改', 'Review change {number}', { number: formatNumber(id) })}</button>)}
        </div>
      </div>}
      {write?.busy ? <Loader>{t('正在保存决定…', 'Saving decision…')}</Loader>
        : pending ? <p role="status">{t('决定尚未确认。可重试同一请求。', 'The decision is unconfirmed. Retry the same request.')}</p> : null}
      {deselectedConflicts ? <p role="status">{acceptedChangeIds.length > 0
        ? t('冲突项已取消勾选。请核对其余选择。', 'Conflicting changes are deselected. Review the remaining choices.')
        : t('未选中任何修改。若要重试冲突项，请先将当前稿保存到云端，再刷新提案并重新勾选。',
          'No changes are selected. To retry a conflicting change, save the draft to the cloud, refresh the proposal and select it again.')}</p>
        : error && <p role="alert">{decisionProblem(error, t, rejoined)}</p>}
      {trial?.failed && <p className="error-text" role="alert">{t('试编译失败', 'Trial compile failed')}</p>}
      {trial?.passed && <p role="status"><Check size={15} aria-hidden="true" /> {t('试编译完成', 'Trial compile complete')}</p>}
      {canConfirmDecision && confirmOtherAuthor && <p role="status">
        {t('这项任务由 {author} 发起。决定将记录为由你作出。', '{author} started this task. The decision will be attributed to you.', {
          author: task.actor.displayName || t('另一位成员', 'Another member'),
        })}
      </p>}
      {!write?.busy && <div className="dialog-actions">
        {canDeselectConflicts && <Button onClick={deselectConflicts}>{t('取消勾选冲突项', 'Deselect conflicting changes')}</Button>}
        {pending && delegateAccessDenied ? <Button variant="primary" disabled={read.busy} onClick={refresh}>
          {t('刷新提案', 'Refresh proposal')}</Button>
          : pending ? <Button variant={count && !pending.action.acceptedChangeIds.length ? 'danger' : 'primary'}
            disabled={read.busy || accessUnavailable(error)} onClick={() => void saveDecision()}>
          {t('重试保存决定', 'Retry saving decision')}</Button>
          : refreshNeeded ? <Button variant="primary" onClick={refresh}>{t('刷新提案', 'Refresh proposal')}</Button>
            : canConfirmDecision ? <>
              <Button key="cancelDecision" ref={confirmationFocus} onClick={() => { setConfirmation(null); focusDecision(); }}>{t('取消', 'Cancel')}</Button>
              <Button key="confirmDecision" variant={decliningAll || trial?.failed ? 'danger' : 'primary'} disabled={read.busy}
                aria-describedby={selectionChanged ? noticeId : undefined} onClick={() => void saveDecision({ confirmed: true, decline: decliningAll })}>
                {trial?.failed ? t('以未编译的草稿应用', 'Apply as uncompiled draft') : t('确认决定', 'Confirm decision')}
              </Button>
            </>
            : <>
              {decliningAll && <Button ref={decisionFocus} disabled={read.busy || blocked} onClick={() => void saveDecision({ decline: true })}>
                {t('拒绝所有修改', 'Decline all changes')}
              </Button>}
              <Button ref={decliningAll ? undefined : decisionFocus} variant={trial?.failed ? undefined : 'primary'} disabled={read.busy || decisionBlocked || decliningAll}
                onClick={() => void saveDecision()}>{decisionLabel}</Button>
            </>}
      </div>}
    </div>}
  </Surface>;
}
