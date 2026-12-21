import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileDiff, FolderOpen, Upload } from 'lucide-react';
import { Button, DiagnosticDetails, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { downloadBlob } from '../shared/io.js';
import { matchingReview, verifiedReviewReturn, verifyReviewBase } from './archive.js';
import { importArchive } from './importArchive.js';
import { folderReviewBaseline, folderReviewInputs } from './folderReview.js';
import { FolderReviewAccess, FolderReviewError, useFolderReviewAccess } from './FolderReviewAccess.jsx';
import { exportReviews, snapshot } from './project.js';
import { openReviewComparison } from './reviewProposalClient.js';
import { reviewDiscussionChanges, reviewProposalPlan } from './reviewProposal.js';
import { ReviewTrial, useReviewTrial } from './ReviewTrial.jsx';
import { reviewTrialLocations } from './reviewTrialLocations.js';
import { repairedReviewDecisions } from './reviewTrialRepairs.js';
import { RevisionAsset } from './VersionComparison.jsx';
import { sameRevision } from './versionRecovery.js';
import { publicFontVersion } from './publicFont.js';

function settingLabels(t) {
  return { title: t('项目名', 'Project name'), main: t('主文件', 'Main document'), engine: t('编译器', 'Engine'),
    regenerateBibliography: t('参考文献编译', 'Bibliography build'), publicFont: t('字体', 'Font') };
}

function readableValue(key, value, t) {
  if (key === 'regenerateBibliography') {
    return value ? t('从源文件重建', 'Rebuild from sources') : t('优先使用已有 .bbl', 'Prefer supplied .bbl');
  }
  return (key === 'publicFont' ? publicFontVersion(value)?.name ?? value : value) || t('未设置', 'Unset');
}

function fileAction(row, t, folder) {
  return row.proposed === undefined ? t('删除文件', 'Delete file')
    : (folder ? row.current : row.original) === undefined ? t('新增文件', 'Add file') : t('替换文件', 'Replace file');
}

function changeLabel(row, t, settings, folder, formatNumber) {
  if (row.kind === 'setting') return settings[row.key];
  if (row.kind === 'file') return fileAction(row, t, folder);
  if (row.kind === 'thread') return row.missingThread ? t('找回原讨论', 'Restore discussion') : t('新增批注', 'New comment');
  if (row.kind === 'reply') return t('新增回复', 'New reply');
  if (row.kind === 'status') return row.note.resolved ? t('标为已解决', 'Mark resolved') : t('重新打开批注', 'Reopen comment');
  return t('当前第 {line} 行', 'Current line {line}', { line: formatNumber(row.line) });
}

function Excerpt({ label, value, limit = 2_400, download, highlight }) {
  const { t } = useLanguage();
  const clipped = value?.length > limit;
  const visible = clipped ? value.slice(0, limit) + '…' : value;
  const [from, to] = highlight ?? [];
  const content = from < to && to <= limit && to <= value?.length
    ? <>{visible.slice(0, from)}<mark>{visible.slice(from, to)}</mark>{visible.slice(to)}</> : visible;
  return <section className="latex-proposal-excerpt">
    <h4>{label}</h4>
    {visible === undefined ? <p>{t('无此文件', 'No file')}</p>
      : visible === '' ? <p>{t('（空白）', '(empty)')}</p> : <pre tabIndex={0}>{content}</pre>}
    {clipped && download && <Button onClick={download}>{t('下载完整内容', 'Download full text')}</Button>}
  </section>;
}

function CommentProposal({ row }) {
  const { t, locale, formatNumber } = useLanguage();
  const note = row.kind === 'reply' ? row.reply : row.note;
  const replies = row.kind === 'thread' ? row.note.replies?.length ?? 0 : 0;
  const count = formatNumber(replies);
  return <>
    {row.line && <small>{row.path}:{row.line}</small>}
    {row.kind === 'status' && <div className="latex-proposal-note-ref">{row.note.body}</div>}
    {row.kind !== 'status' && <blockquote>{note.author && <strong>{note.author}</strong>}<p>{note.body}</p></blockquote>}
    {row.missingThread && <p className="latex-help">{t('当前稿里没有这条原始批注。可以连新增回复一起找回。',
      'This original comment is missing from your current draft. Restore it together with the new replies.')}</p>}
    {row.missingThread && row.proposedReplies.map((reply) => <blockquote key={reply.id}>
      <strong>{reply.author || t('审阅者回复', 'Reviewer reply')}</strong><p>{reply.body}</p>
    </blockquote>)}
    {row.missingThread && row.changedStatus && <small>{row.note.resolved
      ? t('审阅者将这条讨论标为已解决。', 'The reviewer marked this discussion resolved.')
      : t('审阅者重新打开了这条讨论。', 'The reviewer reopened this discussion.')}</small>}
    {replies > 0 && <small>
      {new Intl.PluralRules(locale).select(replies) === 'one'
        ? t('包含 {count} 条回复', 'Includes {count} reply', { count })
        : t('包含 {count} 条回复', 'Includes {count} replies', { count })}
    </small>}
  </>;
}

function ProposalValues({ row, folder }) {
  const { t } = useLanguage();
  const headings = [folder ? t('上次核对的目录', 'Previous folder snapshot') : t('发出时', 'Sent version'),
    t('我的当前稿', 'My current draft'), folder ? t('磁盘上的版本', 'On disk') : t('审阅稿', 'Reviewer draft')];
  const values = [row.original, row.current, row.proposed];
  const download = (index) => () => {
    const name = row.path.split('/').at(-1);
    downloadBlob(new Blob([values[index]]), ['original-', 'current-', 'reviewed-'][index] + name);
  };
  const shown = row.kind === 'setting' || row.conflict && (!folder || row.original !== undefined) ? [0, 1, 2] : [1, 2];
  if (row.kind === 'setting') {
    return <dl className="latex-proposal-setting">
      {shown.map((index) => <div key={index}><dt>{headings[index]}</dt><dd>{readableValue(row.key, values[index], t)}</dd></div>)}
    </dl>;
  }
  if (row.kind === 'file' && values.some((value) => value instanceof Uint8Array)) {
    return <div className="latex-proposal-values" data-three={shown.length === 3}>
      {shown.map((index) => <div className="latex-proposal-asset" key={index}>
        <RevisionAsset label={headings[index]} data={values[index]} path={row.path} />
        {values[index] !== undefined && <Button onClick={download(index)}>{t('下载文件', 'Download file')}</Button>}
      </div>)}
    </div>;
  }
  const whiteSpace = row.kind === 'text' && row.current?.trim() === row.proposed?.trim();
  const display = (value) => whiteSpace && value ? value.replace(/\r\n|\r|\n/g, '↵\n').replaceAll('\t', '⇥').replaceAll(' ', '·') : value;
  const highlights = whiteSpace ? [] : [undefined, row.lineEdits?.current, row.lineEdits?.proposed];
  return <>
    <div className="latex-proposal-values" data-three={shown.length === 3}>
      {shown.map((index) => <Excerpt label={headings[index]} value={display(values[index])} key={index}
        highlight={highlights[index]}
        download={row.path && values[index] !== undefined ? download(index) : undefined} />)}
    </div>
    {row.kind === 'text' && (row.before || row.after) && <details className="latex-proposal-context">
      <summary>{t('查看上下文', 'Show nearby source')}</summary>
      <Excerpt label={t('当前稿中的前后内容', 'Surrounding lines in my draft')}
        value={row.before + '⟦' + row.current + '⟧' + row.after} limit={1400} />
    </details>}
  </>;
}

function ProposalCard({ row, choice, decide, labels, folder }) {
  const { t, formatNumber } = useLanguage();
  const [mergeField, focusMerge] = useFocusRequest();
  const label = changeLabel(row, t, labels, folder, formatNumber);
  const discussion = ['thread', 'reply', 'status'].includes(row.kind);
  const mode = choice?.mode || (folder ? 'defer' : 'keep');
  return <article className="latex-proposal-card" aria-label={label} data-conflict={row.conflict}>
    <header>
      <h3>{label}</h3>
      <span className="latex-proposal-badge">{row.missingThread ? t('当前稿缺少原讨论', 'Original discussion missing')
        : row.conflict ? folder && row.original === undefined ? t('文件内容不同', 'Different file versions')
          : t('双方均有改动', 'Both sides changed') : discussion
        ? t('审阅批注', 'Discussion') : t('无冲突', 'No conflict')}</span>
    </header>
    {discussion ? <CommentProposal row={row} /> : <ProposalValues row={row} folder={folder} />}
    {(folder || row.conflict || mode === 'manual') ? <div className="latex-dialog-form">
      {row.lineEdits?.merged !== undefined && mode !== 'manual' && <Button className="latex-proposal-combine" onClick={() => {
        decide({ mode: 'manual', text: row.lineEdits.merged });
        focusMerge();
      }}>{t('合并两边的改动', 'Combine both changes')}</Button>}
      <label>{row.conflict ? t('如何处理这处冲突', 'Resolve this conflict') : t('如何采纳这处修改', 'Choose how to apply this change')}
        <select value={mode} onChange={(event) => decide({ mode: event.target.value, text: choice?.text ?? row.current })}>
          {folder && <option value="defer">{t('稍后再决定', 'Decide later')}</option>}
          <option value="keep">{row.missingThread ? t('保留当前稿的状态', 'Keep it out') : t('保留我的当前稿', 'Keep my draft')}</option>
          <option value="accept">{folder ? t('采用磁盘版本', 'Use disk version')
            : row.missingThread ? t('恢复讨论及回复', 'Restore thread and replies') : t('采用审阅稿', 'Use reviewer draft')}</option>
          {row.kind === 'text' && <option value="manual">{t('手动合并', 'Write merged text')}</option>}
        </select>
      </label>
      {mode === 'manual' && <label>{t('合并后的 LaTeX', 'Merged LaTeX')}
        <textarea ref={mergeField} rows={5} value={choice.text} spellCheck={false}
          onChange={(event) => decide({ ...choice, text: event.target.value })} /></label>}
    </div> : <label className="latex-version-check latex-version-whole">
      <input type="checkbox" checked={mode === 'accept'} onChange={(event) => decide({ ...choice, mode: event.target.checked ? 'accept' : 'keep' })} />
      {discussion ? t('纳入这条批注', 'Include this discussion change') : t('选择这一处变更', 'Select this change')}
    </label>}
    {row.kind === 'thread' && mode === 'accept' && <label className="latex-proposal-anchor">
      {t('附到结果中的行号（选填）', 'Line in the resulting file (optional)')}
      <input type="number" min={1} step={1} value={choice?.line ?? ''} placeholder={t('自动匹配', 'Match automatically')}
        onChange={(event) => decide({ ...choice, mode, line: event.target.value })} />
    </label>}
  </article>;
}

function ReviewChoiceCounts({ changes, conflicts, already = 0 }) {
  const { t, locale, formatNumber } = useLanguage();
  const plural = new Intl.PluralRules(locale);
  const changeLabel = t('{count} 项变更', plural.select(changes) === 'one' ? '{count} change' : '{count} changes',
    { count: formatNumber(changes) });
  const conflictLabel = t('{count} 项冲突', plural.select(conflicts) === 'one' ? '{count} conflict' : '{count} conflicts',
    { count: formatNumber(conflicts) });
  return <>
    <small><bdi>{changeLabel}</bdi> · <bdi>{conflictLabel}</bdi></small>
    {already > 0 && <small>{t('已有 {count} 项在当前稿中', '{count} already in your draft', {
      count: formatNumber(already),
    })}</small>}
  </>;
}

function ReviewChoiceActions({ folder, canSelectSafe, selectSafe, count, disabled, reviewChoices }) {
  const { t, formatNumber } = useLanguage();
  return <div className="dialog-actions">
    {canSelectSafe && <Button onClick={selectSafe}
      title={folder ? t('选中无冲突的新增和修改，删除可逐件确认。', 'Select non-conflicting additions and edits. Select removals individually.')
        : t('选择所有文件和讨论中的无冲突项', 'Select safe changes in every file and discussion')}>
      {folder ? t('选中可直接更新项', 'Select safe updates') : t('全选无冲突项', 'Select all safe')}</Button>}
    <Button onClick={reviewChoices} variant="primary" disabled={!count || disabled}>
      {count ? t('审阅选择 ({count})', 'Review choices ({count})', { count: formatNumber(count) }) : t('审阅选择', 'Review choices')}
    </Button>
  </div>;
}

function Confirmation({ plan, busy, error, labels, focus, back, apply, edit, revise, recompile, requireTrial, currentBuild, trialCompile, trialProof,
  compileTask, compileStage, compileProgress, folder, focusPrintedChange }) {
  const { t, formatNumber } = useLanguage();
  const trial = useReviewTrial(plan, trialCompile, currentBuild, trialProof);
  const proof = trial.review?.trial;
  const failedTrial = Boolean(trial.error || proof && !proof.result);
  const restarted = useRef(false);
  useEffect(() => {
    if (!recompile || compileTask || restarted.current || !trial.typesetting) return;
    restarted.current = true;
    void trial.run();
  }, [recompile, compileTask, trial]);
  const [request, setRequest] = useState(null);
  const [selectRef, focusSelect] = useFocusRequest();
  const locations = useMemo(() => proof?.result ? reviewTrialLocations(plan, trial.review.baseline, proof.result) : [],
    [plan, trial.review, proof]);
  const byId = new Map(locations.map((location) => [location.row.id, location]));
  const selected = byId.get(request?.id) || locations.find(({ current, trial }) => current?.pages.length || trial?.pages.length)
    || locations.find(({ current, trial }) => current?.literal || trial?.literal) || locations[0];
  useLayoutEffect(() => {
    if (request?.fromList) selectRef.current?.scrollIntoView({ block: 'start' });
  }, [request, selectRef]);
  function selectChange(id, fromList = false) {
    setRequest({ id, fromList });
    if (fromList) focusSelect();
  }
  return <div className="latex-version-confirm">
    <div className="latex-proposal-confirm-content">
      <div className="latex-review-confirm-summary">
        <h3 ref={focus} tabIndex={-1}>{folder ? t('确认目录更新', 'Confirm folder update') : t('确认采纳审阅修改', 'Confirm reviewed changes')}</h3>
        <p className="latex-help">{t('应用到项目 ', 'Apply to ')}<strong>{plan.current.title}</strong></p>
        {!plan.chosen.length && folder && <p className="latex-help">{t('保留当前稿。', 'Keep the current draft.')}</p>}
        {!!plan.chosen.length && <details open={!proof}>
          <summary>{t('将采纳的修改', 'Changes to apply')} <bdi dir="ltr">({formatNumber(plan.chosen.length)})</bdi></summary>
          <ul aria-label={t('将采纳的修改', 'Changes to apply')}>
            {plan.chosen.map(({ row, choice }) => {
              const note = plan.reviewActions.find(({ id }) => id === row.id);
              return <li key={row.id}>
                <strong>{row.path || labels[row.key]}</strong>
                <span>{changeLabel(row, t, labels, folder, formatNumber)}</span>
                {row.kind === 'text' && <Excerpt label={t('应用为', 'Apply as')} value={choice.mode === 'manual' ? choice.text : row.proposed} limit={360} />}
                {row.kind === 'setting' && <small>{readableValue(row.key, row.current, t)} → {readableValue(row.key, row.proposed, t)}</small>}
                {row.kind === 'thread' && <small>{t('将附到第 {line} 行', 'Attaches to line {line}', {
                  line: formatNumber(note.position),
                })}</small>}
                {byId.has(row.id) && <Button onClick={() => selectChange(row.id, true)}>{t('在 PDF 对照中查看', 'Show in PDF comparison')}</Button>}
              </li>;
            })}
          </ul>
        </details>}
      </div>
      <ReviewTrial trial={trial} plan={plan} task={compileTask} stage={compileStage} compileProgress={compileProgress} disabled={busy} edit={edit} revise={revise}
        navigation={{ locations, selected, request, selectChange, selectRef, labels, focusPrintedChange }} />
      {error && <p role="alert" className="error-text">{error}</p>}
    </div>
    <div className="dialog-actions latex-proposal-confirm-actions">
      <Button onClick={back} disabled={busy}>{t('返回选择', 'Back to choices')}</Button>
      <Button onClick={() => apply(trial.review)} disabled={busy || trial.pending || requireTrial && !proof?.result ||
        recompile && trial.typesetting && !proof} variant={failedTrial ? undefined : 'primary'}>
        {busy ? t('正在应用…', 'Applying…') : !requireTrial && failedTrial
          ? t('以未编译的草稿应用', 'Apply as uncompiled draft') : t('确认应用', 'Confirm apply')}</Button>
    </div>
  </div>;
}

export function ReviewProposalDialog({ session, initial, baseSnapshot, atomic = false, dismiss, apply, openCopy, currentBuild, trialCompile, trialProof,
  compileTask, compileStage, compileProgress, folder = false, focusPrintedChange = false, bibliographyCurrent }) {
  const { t, formatNumber } = useLanguage();
  const bibliography = Boolean(bibliographyCurrent);
  const [reviewReturn, setReviewReturn] = useState(initial ?? null);
  const folderAccess = useFolderReviewAccess(folder ? session : null);
  const diskSelection = folderAccess.selection;
  const returned = folder ? diskSelection?.data : reviewReturn;
  const [manageFolder, setManageFolder] = useState(false);
  const [manual, setManual] = useState(null);
  const [folderIdentity, identifyFolder] = useState(null);
  const [identityPrompt, setIdentityPrompt] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [decisions, setDecisions] = useState(() => new Map());
  const [generation, refresh] = useState(0);
  const [file, setFile] = useState('');
  const [filter, setFilter] = useState(false);
  const [reading, setReading] = useState(null);
  const [phase, setPhase] = useState(returned ? 'matching' : 'choose');
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [archiveDetail, setArchiveDetail] = useState('');
  const [plan, setPlan] = useState(null);
  const [confirmation, setConfirmation] = useState(0);
  const [recompile, setRecompile] = useState(false);
  const [choiceNotice, setChoiceNotice] = useState('');
  const [applying, setApplying] = useState(false);
  const [stale, setStale] = useState(false);
  const archiveInput = useRef(null);
  const originalInput = useRef(null);
  const reader = useRef(0);
  const applyingJob = useRef(null);
  const [focusConfirm, requestConfirmFocus] = useFocusRequest();
  const [focusReview, requestReviewFocus] = useFocusRequest();
  const labels = settingLabels(t);
  const markStale = useCallback(() => {
    setStale(true);
    setPlan(null);
    setError(bibliography ? t('书目核对后稿件已改变。请关闭预览，重新编译并核对书目。',
      'The manuscript changed after the bibliography review. Close this preview, compile, and audit the bibliography again.') :
      t('对照打开后，当前稿又有改动。刷新后可以查看并保留这些修改。',
        'The current draft changed during review. Refresh the comparison to include those edits.'));
    requestReviewFocus();
  }, [bibliography, t, requestReviewFocus]);

  useEffect(() => {
    const base = plan?.current || ((folder || bibliography) && comparison?.current);
    if (!base || stale) return;
    const { doc } = session;
    const check = () => {
      if (!applyingJob.current && (bibliographyCurrent?.() === false || !sameRevision(base, snapshot(doc)) ||
        folder && comparison.folder.baselineId !== session.folderBaselineId()
        || plan?.reviewActions.length && !reviewDiscussionChanges(doc, plan.reviewActions))) markStale();
    };
    doc.on('update', check);
    check();
    return () => doc.off('update', check);
  }, [plan, session, markStale, folder, bibliography, bibliographyCurrent, comparison, stale]);

  useEffect(() => {
    if (!returned) {
      if (folder) {
        setComparison(null);
        setPlan(null);
        setPhase('choose');
      }
      return;
    }
    const task = new AbortController();
    const { signal } = task;
    setPhase('matching');
    setProgress(null);
    setComparison(null);
    setIdentityPrompt(null);
    setStale(false);
    setChoiceNotice('');
    setPlan(null);
    setDecisions(new Map());
    setManageFolder(false);
    async function compare() {
      let base = manual ?? baseSnapshot;
      let incoming = returned;
      let disk = null;
      if (folder) {
        const baselineId = session.folderBaselineId();
        const previous = await session.readFolderBaseline(baselineId);
        signal.throwIfAborted();
        const confirmed = folderIdentity?.baselineId === baselineId && folderIdentity?.selection === diskSelection ? folderIdentity : null;
        const { linkId, expectedLinkId, external } = diskSelection;
        const choices = { usePrevious: confirmed?.usePrevious, linkId, external };
        disk = { ...folderReviewInputs(previous, returned, snapshot(session.doc), choices), baselineId, expectedLinkId };
        if (disk.needsIdentity && !confirmed) {
          setIdentityPrompt({ baselineId, previousName: previous.name, selectedName: returned.title });
          setPhase('folder-identity');
          requestReviewFocus();
          return;
        }
        base = disk.base;
        incoming = disk.incoming;
      } else {
        if (!base && session.persistent) {
          try { base = (await session.readReviewRequests()).find((entry) => matchingReview(entry, returned)); }
          catch { /* The author can locate the original request ZIP. */ }
        }
        if (signal.aborted) return;
        const verified = base && await verifiedReviewReturn(base, returned);
        if (!verified) {
          if (!signal.aborted) setPhase('original');
          return;
        }
        incoming = verified;
      }
      signal.throwIfAborted();
      setPhase('compare');
      const current = snapshot(session.doc);
      const notes = folder ? [] : exportReviews(session.doc, true);
      const proposal = await openReviewComparison({ base, reviewed: incoming, current, notes }, signal,
        (value) => { if (!signal.aborted) setProgress(value); });
      signal.throwIfAborted();
      setComparison({ current, proposal, incoming, folder: disk });
      setFile(proposal.rows.find((row) => row.path)?.path || '');
      setFilter(false);
      setPhase('ready');
      requestReviewFocus();
    }
    void compare().catch((failure) => {
      if (!signal.aborted) { setError(<FailureMessage failure={failure} />); setPhase('failed'); }
    });
    return () => task.abort();
  }, [returned, manual, generation, session, requestReviewFocus, folder, folderIdentity, diskSelection]);

  useEffect(() => () => {
    ++reader.current;
    applyingJob.current?.abort();
  }, []);

  async function chooseInput(input, original) {
    if (!input) return;
    const id = ++reader.current;
    setReading({ phase: 'scan' });
    setError('');
    setArchiveDetail('');
    try {
      const data = await importArchive(input, {
        onProgress: (progress) => { if (reader.current === id) setReading(progress); },
      });
      if (reader.current !== id) return;
      if (original) {
        const matches = await verifyReviewBase(data, returned);
        if (reader.current !== id) return;
        if (matches) setManual(data);
        else {
          setError(t('这份 ZIP 不是对应的原始送审包。请选当时发出的那一份。',
            'This ZIP does not match the original review request. Choose the exact ZIP you sent.'));
        }
      } else if (data.exchange?.kind === 'response') {
        setManual(null);
        setReviewReturn(data);
      } else setError(t('请选择从审阅副本下载的还稿 ZIP。', 'Choose the return ZIP downloaded from the review copy.'));
    } catch (failure) {
      if (reader.current === id) {
        setError(t('无法读取 ZIP。请选择其他文件，或索取一份新副本。',
          'Could not read the ZIP. Choose another file or ask for a new copy.'));
        if (failure instanceof Error) setArchiveDetail(failure.message);
      }
    } finally {
      if (reader.current === id) setReading(null);
    }
  }

  function decide(id, choice) {
    setChoiceNotice('');
    setError('');
    const { repairs, repairAnchor, ...manual } = choice;
    setDecisions((before) => {
      const next = new Map(before);
      if (manual.mode === 'defer') next.delete(id);
      else next.set(id, manual);
      return next;
    });
  }

  function reviewChoices() {
    try {
      const result = reviewProposalPlan(comparison.current, comparison.incoming, comparison.proposal, decisions);
      if (comparison.folder?.linkId && !comparison.proposal.rows.length) void accept(null, result);
      else confirmPlan(result, false);
    } catch (failure) { setError(<FailureMessage failure={failure} />); }
  }

  function requireComplete(next) {
    if (atomic && next.chosen.length !== comparison.proposal.rows.length) {
      throw new Error(bibliography ? t('请一并核对本次提案中的书目文件。', 'Review every bibliography file in this proposal together.') :
        t('请一并核对成稿文字、图表和出处。', 'Review the linked manuscript, figure and source files together.'));
    }
  }

  function confirmPlan(next, retry) {
    requireComplete(next);
    setConfirmation((key) => key + 1);
    setRecompile(retry);
    setPlan(next);
    setError('');
    setChoiceNotice('');
    requestConfirmFocus();
  }

  function revise(amendment) {
    if (applyingJob.current || !plan.chosen.some(({ row }) => row.id === amendment.id)) return;
    if (!sameRevision(plan.current, snapshot(session.doc))) { markStale(); return; }
    const next = repairedReviewDecisions(plan, decisions, amendment);
    try {
      const updated = reviewProposalPlan(comparison.current, comparison.incoming, comparison.proposal, next);
      if (updated.chosen.length) confirmPlan(updated, true);
      else {
        requireComplete(updated);
        back(amendment.path);
        setChoiceNotice(t('已保留当前稿。这次没有需要采纳的修改。',
          'Your current draft was kept. There are no selected changes to apply.'));
      }
      setDecisions(next);
    } catch (failure) { setError(<FailureMessage failure={failure} />); }
  }

  async function accept(trial, selectedPlan = plan) {
    if (applyingJob.current || baseSnapshot && !trial?.trial?.result) return;
    const job = new AbortController();
    applyingJob.current = job;
    setApplying(true);
    setError('');
    try {
      requireComplete(selectedPlan);
      const context = { trial, exchange: returned.exchange, rows: comparison.proposal.rows, decisions };
      if (folder) context.folder = {
        baselineId: comparison.folder.baselineId, expectedLinkId: comparison.folder.expectedLinkId,
        next: folderReviewBaseline(comparison.folder, comparison.proposal, decisions),
      };
      if (!await apply(selectedPlan, job.signal, context)) markStale();
    } catch (failure) {
      if (job.signal.aborted) return;
      if (folder && failure.code === 'folder-link-changed') {
        setStale(true);
        setPlan(null);
        setManageFolder(true);
        setError(t('目录连接已在另一个标签页更改。请重新核对。',
          'The folder connection changed in another tab. Check it again before applying changes.'));
        requestReviewFocus();
      } else setError(<FailureMessage failure={failure} />);
    } finally {
      if (applyingJob.current === job) applyingJob.current = null;
      if (!job.signal.aborted) setApplying(false);
    }
  }

  function close() { ++reader.current; folderAccess.cancel(); applyingJob.current?.abort(); dismiss(); }
  const all = comparison?.proposal.rows || [];
  const conflicts = all.filter(({ conflict }) => conflict).length;
  const safe = all.filter((row) => !row.conflict && (!folder || row.kind !== 'file' || row.proposed !== undefined));
  const count = folder ? decisions.size : [...decisions.values()].filter(({ mode }) => mode !== 'keep').length;
  function selectSafe() {
    setError('');
    setDecisions((previous) => {
      const next = new Map(previous);
      for (const row of safe) if (folder ? !next.has(row.id) : next.get(row.id)?.mode !== 'manual') {
        const { repairs, ...existing } = next.get(row.id) || {};
        next.set(row.id, { ...existing, mode: 'accept' });
      }
      return next;
    });
  }
  const allowed = filter ? all.filter(({ conflict }) => conflict) : all;
  const files = new Map();
  for (const row of allowed) {
    const key = row.path || '';
    files.set(key, (files.get(key) || 0) + 1);
  }
  const path = files.has(file) ? file : files.keys().next().value;
  const selected = allowed.filter((row) => (row.path || '') === path);
  const rememberFolder = folder && comparison?.folder && !all.length
    && folderReviewBaseline(comparison.folder, comparison.proposal, decisions);
  function back(path) {
    if (path) { setFile(path); setFilter(false); }
    setPlan(null);
    requestReviewFocus();
  }

  const chooseOnce = 'webkitdirectory' in HTMLInputElement.prototype ? () => archiveInput.current?.click() : undefined;
  const openFolderAccess = () => { setManageFolder(true); requestReviewFocus(); };
  const closeFolderAccess = () => { setManageFolder(false); requestReviewFocus(); };
  const canReturnToComparison = diskSelection && diskSelection.expectedLinkId === (folderAccess.record?.id ?? null);
  const folderTools = folderAccess.record || !chooseOnce
    ? <Button icon={FolderOpen} disabled={folderAccess.busy} onClick={openFolderAccess}>{t('目录连接', 'Folder connection')}</Button>
    : <Button icon={FolderOpen} disabled={folderAccess.busy} onClick={chooseOnce}>{t('重新选择目录', 'Choose another folder')}</Button>;

  return <Dialog wide className={'latex-history-dialog latex-proposal-dialog' + (folder ? ' latex-folder-review' : '')}
    title={folder ? t('核对项目目录变更', 'Review folder changes') : t('审阅返回的修改', 'Review returned changes')} dismiss={close}>
    {folder ? <input ref={archiveInput} type="file" webkitdirectory="" multiple className="sr-only" tabIndex={-1}
      aria-label={t('选择要核对的目录', 'Select directory to compare')}
      onChange={(event) => {
        const chosen = Array.from(event.currentTarget.files || []);
        event.currentTarget.value = '';
        if (chosen.length) void folderAccess.readOnce(chosen);
      }} /> : <>
      <input ref={archiveInput} type="file" accept=".zip" className="sr-only" tabIndex={-1} aria-label={t('选择还稿 ZIP', 'Choose return ZIP')}
        onChange={(event) => { void chooseInput(event.currentTarget.files?.[0], false); event.currentTarget.value = ''; }} />
      <input ref={originalInput} type="file" accept=".zip" className="sr-only" tabIndex={-1} aria-label={t('选择原始送审 ZIP', 'Choose original request ZIP')}
        onChange={(event) => { void chooseInput(event.currentTarget.files?.[0], true); event.currentTarget.value = ''; }} />
    </>}
    {folder && (manageFolder || !returned || phase === 'choose' || phase === 'failed') ?
      <FolderReviewAccess state={folderAccess} chooseOnce={chooseOnce} focus={focusReview} requestFocus={requestReviewFocus}
        comparisonError={error} back={manageFolder && !stale && canReturnToComparison ? closeFolderAccess : undefined} /> :
    plan ? <Confirmation key={confirmation} plan={plan} focus={focusConfirm} busy={applying} labels={labels} error={error}
      revise={revise} recompile={recompile} requireTrial={Boolean(baseSnapshot)} folder={folder} focusPrintedChange={focusPrintedChange}
      currentBuild={currentBuild} trialCompile={trialCompile} trialProof={trialProof} compileTask={compileTask} compileStage={compileStage}
      compileProgress={compileProgress}
      edit={(path) => all.some((row) => row.path === path) ? () => back(path) : undefined}
      back={() => back()} apply={accept} /> : <>
    {phase === 'choose' && <div className="latex-dialog-form">
      <p>{t('选择审阅者发回的 ZIP，之后可以逐项决定采纳哪些修改。', 'Choose the reviewer’s return ZIP, then decide which changes to use.')}</p>
      <div className="dialog-actions"><Button icon={Upload} variant="primary" onClick={() => archiveInput.current?.click()} disabled={Boolean(reading)}>
        {t('打开还稿 ZIP', 'Open return ZIP')}</Button></div>
    </div>}
    {phase === 'original' && <div className="latex-dialog-form">
      <p>{t('在当前项目里找不到发出去的版本。选择原始送审 ZIP，即可在这台电脑上继续对照。',
        'The original version is missing in this project. Choose the request ZIP you sent to compare it on this device.')}</p>
      <div className="dialog-actions">
        <Button onClick={() => openCopy({ ...returned, exchange: null })} disabled={Boolean(reading)}>{t('作为副本打开', 'Open as a copy')}</Button>
        <Button icon={Upload} variant="primary" onClick={() => originalInput.current?.click()} disabled={Boolean(reading)}>
          {t('打开原始送审 ZIP', 'Open original request ZIP')}</Button>
      </div>
    </div>}
    {phase === 'folder-identity' && identityPrompt && <div className="latex-dialog-form latex-folder-identity">
      <h3 ref={focusReview} tabIndex={-1}>{t('确认这次选择的目录', 'Identify the selected folder')}</h3>
      <dl className="latex-proposal-setting">
        <div><dt>{t('上次核对', 'Previously reviewed')}</dt><dd>{identityPrompt.previousName}</dd></div>
        <div><dt>{t('本次选择', 'Selected now')}</dt><dd>{identityPrompt.selectedName}</dd></div>
      </dl>
      <p>{t('不同位置的目录可能同名。请核对文件选择器里的位置，再决定是否沿用上次的目录快照。',
        'Different locations can have the same folder and file names. Check the location in the picker before using the previous snapshot.')}</p>
      <div className="dialog-actions">
        {folderTools}
        <Button aria-describedby="latex-other-folder" disabled={folderAccess.busy}
          onClick={() => identifyFolder({ selection: diskSelection, baselineId: identityPrompt.baselineId, usePrevious: false })}>
          {t('按另一个目录核对', 'Compare as a different folder')}</Button>
        <Button aria-describedby="latex-original-folder" variant="primary" disabled={folderAccess.busy}
          onClick={() => identifyFolder({ selection: diskSelection, baselineId: identityPrompt.baselineId, usePrevious: true })}>
          {t('这是原来的目录', 'Use previous folder snapshot')}</Button>
      </div>
      <dl className="latex-folder-identity-effects">
        <div><dt>{t('另一个目录', 'Different folder')}</dt><dd id="latex-other-folder">{t('同路径异稿逐项核对，草稿独有的文件保留。',
          'Review differing files at the same path and keep files unique to the draft.')}</dd></div>
        <div><dt>{t('原目录', 'Original folder')}</dt><dd id="latex-original-folder">{t('沿用上次快照，磁盘已删除的文件会列出供确认。',
          'Use the previous snapshot and list disk removals for review.')}</dd></div>
      </dl>
      <FolderReviewError error={folderAccess.error} />
    </div>}
    {(reading || ['matching', 'compare'].includes(phase)) && <Loader {...(reading || { phase, value: progress?.current, max: progress?.total })}>
      {!reading && phase === 'compare' && progress
      ? t('正在比较文件 ', 'Comparing files ') + formatNumber(progress.current) + ' / ' + formatNumber(progress.total)
      : folder ? t('正在读取项目目录…', 'Reading the project folder…') : t('正在读取审阅资料…', 'Reading the review package…')}</Loader>}
    {phase === 'failed' && <Button onClick={() => archiveInput.current?.click()}>{t('换一个还稿 ZIP', 'Choose a different return ZIP')}</Button>}
    {phase === 'ready' && <div className="latex-proposal-ready">
      <div className="latex-proposal-introduction">
        <div className="latex-proposal-heading" ref={focusReview} tabIndex={-1}
          role="group" aria-label={folder ? t('目录变更摘要', 'Folder changes summary') : t('还稿摘要', 'Review summary')}>
          <strong>{folder ? returned.title : returned.exchange.reviewer || t('返回的审阅稿', 'Returned review')}</strong>
          {folder && diskSelection.linkId && <small>{t('已连接 · 只读', 'Linked · Read only')}</small>}
          <ReviewChoiceCounts changes={all.length} conflicts={conflicts} already={comparison.proposal.already} />
        </div>
        {folder && !comparison.folder.tracked && <p className="latex-help">{t(
          '首次核对所选目录。本机草稿独有的文件会保留，同名异稿需要你选择。',
          'First comparison with this folder. Files only in the current draft stay in place. Choose how to handle differing files at the same path.',
        )}</p>}
        {folder && comparison.folder.heldMain && <p className="latex-help" role="status">{t(
          '当前主文档在磁盘上已移除。请先在编译设置中选好替代主文档，再处理移除。',
          'The current main document is missing on disk. Choose its replacement in Compiler settings before removing it.',
        )} <code>{comparison.folder.heldMain}</code></p>}
        {choiceNotice && <p role="status" className="latex-help">{choiceNotice}</p>}
        {!all.length && <p className="latex-help">{folder
          ? t('没有待应用的目录变更。', 'There are no folder changes to apply.')
          : t('当前稿已包含本次送审需要采纳的内容。', 'There are no remaining changes to apply.')}</p>}
        {folder && !!all.length && <div className="latex-reselect-folder">{folderTools}</div>}
        {folder && <FolderReviewError error={folderAccess.error} />}
      </div>
      {!!all.length && <div className="latex-proposal-panel">
        <div className="latex-proposal-filters latex-dialog-form">
          <label>{t('有变更的文件', 'Changed files')}
            <select value={path || ''} onChange={(event) => setFile(event.target.value)}>
              {[...files].map(([name, total]) => <option key={name} value={name}>
                {name || t('项目设置', 'Project settings')} · {formatNumber(total)}</option>)}
            </select>
          </label>
          {conflicts > 0 && <label className="latex-version-check">
            <input type="checkbox" checked={filter} onChange={(event) => setFilter(event.target.checked)} />{t('只看冲突', 'Only conflicts')}</label>}
        </div>
        {path && <code className="latex-proposal-path">{path}</code>}
        <div className="latex-proposal-items" key={path}>
          {selected.map((row) => <ProposalCard key={row.id} row={row} labels={labels} folder={folder} choice={decisions.get(row.id)}
            decide={(choice) => decide(row.id, choice)} />)}
        </div>
        <footer className="latex-version-actions">
          {error && <p role="alert" className="error-text">{error}</p>}
          {stale ? bibliography ? <Button onClick={close}>{t('关闭预览', 'Close preview')}</Button> :
            <Button onClick={() => { setError(''); refresh((value) => value + 1); }} icon={FileDiff}>
              {t('刷新对照', 'Refresh comparison')}</Button> : <ReviewChoiceActions folder={folder} canSelectSafe={safe.length > 0}
            selectSafe={selectSafe} count={count} disabled={folderAccess.busy} reviewChoices={reviewChoices} />}
        </footer>
      </div>}
      {folder && !all.length && <div className="dialog-actions">
        {error && <p role="alert" className="error-text">{error}</p>}
        {stale && <Button icon={FileDiff} onClick={() => { setError(''); refresh((value) => value + 1); }}>
          {t('刷新对照', 'Refresh comparison')}</Button>}
        {folderTools}
        {rememberFolder && !stale ? <Button variant="primary" onClick={reviewChoices} disabled={folderAccess.busy || applying}>
          {diskSelection.linkId ? t('保存核对基准', 'Save comparison baseline') : t('记住此目录', 'Remember this folder')}</Button>
          : <Button variant="primary" onClick={close}>{t('完成', 'Done')}</Button>}
      </div>}
    </div>}
    {error && phase !== 'ready' && <p role="alert" className="error-text">{error}</p>}
    {error && archiveDetail && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={archiveDetail} />}
    </>}
  </Dialog>;
}
